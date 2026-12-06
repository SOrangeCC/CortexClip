"""Local multimodal VLM adapter for episodic moments.

CortexClip records a screen keyframe every few seconds together with the focused
window title and, when available, the speech that was being transcribed around
that moment.  This module turns one such moment into a small, structured
:class:`EpisodicSummary` that later stages can rank and search:

* ``summary`` -- one sentence describing the screen and the discussion;
* ``keywords`` -- three to five technical or semantic tags;
* ``salience_hint`` -- ``0.0`` .. ``1.0``, where an error traceback, a code diff
  or a key diagram scores higher than an idle desktop.

Two real local backends are supported, and neither requires a cloud service:

``openai``
    Any OpenAI-compatible multimodal chat endpoint, typically ``llama-server``
    running Qwen2.5-VL/Qwen-VL with an ``mmproj`` file::

        http://127.0.0.1:8080/v1/chat/completions

``transformers``
    A direct local HuggingFace checkpoint (``CORTEX_VLM_MODEL``), loaded with
    ``transformers`` on CUDA or CPU.  ``HF_HUB_OFFLINE=1`` (plus the other
    offline switches) is enforced before the model is touched so an offline
    workstation can never silently reach the Hub.

A deterministic :class:`MockVLMBackend` is always available.  It needs no
network, no GPU and no model, and it does not even open the frame; it derives a
valid summary from the window title and the frame-difference score.  That is the
backend the CPU-only verification loop uses::

    cortex-clip capture --no-audio ...
    cortex-clip index-session <session_id> --mock-vlm --skip-asr

Only the standard library is imported at module scope.  ``torch``,
``transformers`` and Pillow are imported lazily inside the backend that needs
them, so the CLI and the rest of the core stay importable on a machine without
the ML stack.
"""

from __future__ import annotations

import base64
import json
import math
import mimetypes
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Protocol, Sequence, Tuple, Union

from ..privacy_mode import is_global_privacy_enabled, local_privacy_endpoint, local_privacy_model

# --- environment -------------------------------------------------------------

#: Base URL used when no endpoint is configured.  ``llama-server`` serves this
#: path by default when started with ``--host 127.0.0.1 --port 8080``.
DEFAULT_ENDPOINT = "http://127.0.0.1:8080/v1/chat/completions"

MODEL_ENV_VAR = "CORTEX_VLM_MODEL"
BACKEND_ENV_VAR = "CORTEX_VLM_BACKEND"
ENDPOINT_ENV_VARS: Tuple[str, ...] = (
    "CORTEX_VLM_ENDPOINT",
    "CORTEX_VLM_BASE_URL",
    "CORTEX_VLM_URL",
)
SERVER_MODEL_ENV_VAR = "CORTEX_VLM_SERVER_MODEL"
API_KEY_ENV_VAR = "CORTEX_VLM_API_KEY"
DEVICE_ENV_VAR = "CORTEX_VLM_DEVICE"
TIMEOUT_ENV_VAR = "CORTEX_VLM_TIMEOUT"
ALLOW_REMOTE_ENV_VAR = "CORTEX_VLM_ALLOW_REMOTE"

#: The switches that make the HuggingFace stack refuse to download.  They are
#: set before any ``transformers`` import, not after the first failed request.
OFFLINE_ENV_VALUES: Dict[str, str] = {
    "HF_HUB_OFFLINE": "1",
    "TRANSFORMERS_OFFLINE": "1",
    "HF_DATASETS_OFFLINE": "1",
    "HF_HUB_DISABLE_TELEMETRY": "1",
    "HF_HUB_DISABLE_IMPLICIT_TOKEN": "1",
    "CORTEX_VLM_OFFLINE": "1",
}

MIN_KEYWORDS = 3
MAX_KEYWORDS = 5
DEFAULT_TIMEOUT_SECONDS = 60.0
DEFAULT_MAX_NEW_TOKENS = 256
MAX_RETRIES_ENV_VAR = "CORTEX_VLM_MAX_RETRIES"
DEFAULT_MAX_RETRIES = 3
DEFAULT_RETRY_BACKOFF_SECONDS = 1.0
MAX_RETRY_BACKOFF_SECONDS = 30.0


# --- errors ------------------------------------------------------------------

class VLMError(RuntimeError):
    """A VLM call or response could not be completed."""


class VLMUnavailable(VLMError):
    """No usable VLM backend is configured or reachable.

    The CLI maps this to its hardware/backend-unavailable exit code (``4``),
    because the right answer is "start llama-server / set CORTEX_VLM_MODEL /
    pass --mock-vlm", not "the session is corrupt".
    """


class VLMDeviceUnavailable(VLMUnavailable):
    """A CUDA (or other) device was requested explicitly but is not usable."""


class VLMResponseError(VLMError):
    """The backend answered, but not with a valid episodic-summary object."""


# --- the value object --------------------------------------------------------

def _clamp01(value: Any) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    if not math.isfinite(number):
        return 0.0
    return max(0.0, min(1.0, number))


def _coerce_salience(value: Any) -> float:
    """Parse ``0.0`` .. ``1.0``, accepting a numeric string or a percentage."""
    if isinstance(value, bool):
        raise ValueError("salience_hint must be a number, not a boolean")
    if isinstance(value, str):
        text = value.strip()
        if text.endswith("%"):
            try:
                value = float(text[:-1]) / 100.0
            except ValueError as exc:
                raise ValueError(f"salience_hint is not a number: {value!r}") from exc
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"salience_hint is not a number: {value!r}") from exc
    if not math.isfinite(number):
        raise ValueError("salience_hint must be finite")
    if not 0.0 <= number <= 1.0:
        raise ValueError(
            f"salience_hint must be between 0.0 and 1.0 (got {number!r})"
        )
    return round(number, 3)


def _normalize_keywords(value: Any) -> List[str]:
    """Trim, de-duplicate and bound a keyword list to 3-5 entries."""
    if isinstance(value, str):
        # A model occasionally returns "a, b, c" instead of an array.  Accept
        # that small deviation, then enforce the same schema.
        value = [part for part in re.split(r"[,;]", value)]
    if not isinstance(value, (list, tuple)):
        raise ValueError("keywords must be a JSON array of strings")
    keywords: List[str] = []
    seen = set()
    for item in value:
        if not isinstance(item, str):
            raise ValueError(f"keyword {item!r} is not a string")
        text = " ".join(item.split()).strip(" ,;")
        if not text:
            continue
        key = text.casefold()
        if key in seen:
            continue
        seen.add(key)
        keywords.append(text[:48])
    if len(keywords) < MIN_KEYWORDS:
        raise ValueError(
            f"keywords must contain at least {MIN_KEYWORDS} distinct tags "
            f"(got {len(keywords)})"
        )
    return keywords[:MAX_KEYWORDS]


@dataclass(frozen=True)
class EpisodicSummary:
    """The structured result of describing one keyframe + its speech.

    Constructing an instance validates the contract: a non-empty one-line
    summary, 3-5 distinct keywords, and a salience in ``[0.0, 1.0]``.  More than
    five keywords are truncated rather than rejected (models tend to over-tag);
    fewer than three are rejected because the value would not be searchable.
    """

    summary: str
    keywords: List[str] = field(default_factory=list)
    salience_hint: float = 0.0

    def __post_init__(self) -> None:
        summary = " ".join(str(self.summary or "").split())
        if not summary:
            raise ValueError("summary must be a non-empty string")
        object.__setattr__(self, "summary", summary)
        object.__setattr__(self, "keywords", _normalize_keywords(self.keywords))
        object.__setattr__(self, "salience_hint", _coerce_salience(self.salience_hint))

    def to_dict(self) -> Dict[str, Any]:
        """The exact JSON shape persisted in ``episodic_index``."""
        return {
            "summary": self.summary,
            "keywords": list(self.keywords),
            "salience_hint": float(self.salience_hint),
        }

    @classmethod
    def from_dict(cls, payload: Union[Mapping[str, Any], str]) -> "EpisodicSummary":
        return parse_episodic_summary(payload)


# --- prompt ------------------------------------------------------------------

def build_prompt(
    window_title: str,
    asr_transcript: str,
    frame_diff_score: float = 0.0,
) -> str:
    """The instruction sent to either backend (kept deterministic for tests)."""
    title = " ".join(str(window_title or "").split()) or "(no focused window)"
    transcript = " ".join(str(asr_transcript or "").split())
    if len(transcript) > 2000:
        transcript = transcript[:1997].rstrip() + "..."
    if not transcript:
        transcript = "(no speech aligned with this moment)"
    return (
        "You are indexing one moment from a local screen recording for an "
        "episodic-memory system. Look at the screenshot and use the context "
        "below.\n\n"
        f"Window title: {title}\n"
        f"Frame difference score: {_clamp01(frame_diff_score):.3f} "
        "(0.0 = unchanged screen, 1.0 = completely different)\n"
        f"Aligned speech transcript: {transcript}\n\n"
        "Return ONLY one JSON object with exactly these keys:\n"
        '  "summary": ONE tight, high-signal Chinese sentence (<= 45 Chinese characters) '
        "capturing the concrete user action, topic, error, or conclusion on screen. "
        'Never write generic UI filler such as "屏幕显示一个窗口/顶部有菜单栏";\n'
        '  "keywords": an array of 3 to 5 short technical or semantic tags;\n'
        '  "salience_hint": a number from 0.0 to 1.0 estimating how '
        "cognitively important this moment is. Errors/tracebacks/key code edits/"
        "conclusions/diagrams score high (0.78-0.98); routine reading or minor scrolling "
        "scores medium (0.40-0.68); static/idle/repetitive views score low (0.10-0.32).\n"
        "Do not wrap the JSON in Markdown and do not add any other text."
    )


# --- JSON parsing ------------------------------------------------------------

_FENCE_RE = re.compile(
    r"^\s*```(?:json|JSON)?\s*(.*?)\s*```\s*$", re.DOTALL,
)


def _decode_first_object(text: str) -> Any:
    """Decode the first JSON object embedded in a model response."""
    decoder = json.JSONDecoder()
    start = text.find("{")
    while start != -1:
        try:
            value, _end = decoder.raw_decode(text, start)
        except json.JSONDecodeError:
            start = text.find("{", start + 1)
            continue
        return value
    raise VLMResponseError("the VLM response contained no JSON object")


def parse_episodic_summary(
    payload: Union[EpisodicSummary, Mapping[str, Any], str, bytes],
) -> EpisodicSummary:
    """Parse and validate a VLM response into an :class:`EpisodicSummary`.

    Accepts an already-built object, a mapping, or the raw model text (including
    the common `````json`` fenced form and text around the object).  The three
    contract fields are required; unknown fields are ignored.  Small aliases
    (``description``, ``tags``, ``salience``) are accepted so a local model's
    harmless naming drift does not throw away an otherwise good moment.
    """
    if isinstance(payload, EpisodicSummary):
        return payload
    if isinstance(payload, bytes):
        payload = payload.decode("utf-8", "replace")

    if isinstance(payload, str):
        text = payload.strip()
        fenced = _FENCE_RE.match(text)
        if fenced:
            text = fenced.group(1).strip()
        try:
            data: Any = json.loads(text)
        except json.JSONDecodeError:
            data = _decode_first_object(text)
    elif isinstance(payload, Mapping):
        data = payload
    else:
        raise VLMResponseError(
            f"expected a JSON object for an episodic summary, got "
            f"{type(payload).__name__}"
        )

    if not isinstance(data, Mapping):
        raise VLMResponseError(
            f"expected a JSON object for an episodic summary, got "
            f"{type(data).__name__}"
        )

    # Some servers wrap the object (e.g. {"result": {...}}).  Unwrap one level.
    if "summary" not in data:
        for key in ("episodic_summary", "result", "data", "output"):
            nested = data.get(key)
            if isinstance(nested, Mapping) and "summary" in nested:
                data = nested
                break

    summary = data.get("summary", data.get("description"))
    keywords = data.get("keywords", data.get("tags"))
    salience = data.get("salience_hint", data.get("salience"))

    if summary is None:
        raise VLMResponseError("the VLM response is missing 'summary'")
    if not isinstance(summary, str):
        raise VLMResponseError("'summary' must be a string")
    if keywords is None:
        raise VLMResponseError("the VLM response is missing 'keywords'")
    if salience is None:
        raise VLMResponseError("the VLM response is missing 'salience_hint'")

    try:
        return EpisodicSummary(
            summary=summary,
            keywords=keywords,
            salience_hint=salience,
        )
    except ValueError as exc:
        raise VLMResponseError(str(exc)) from exc


# --- mock backend ------------------------------------------------------------

_STOPWORDS = frozenset({
    "the", "and", "for", "with", "from", "this", "that", "you", "your",
    "are", "was", "were", "have", "has", "had", "not", "but", "what", "when",
    "where", "which", "while", "into", "over", "under", "then", "than", "also",
    "just", "can", "will", "would", "could", "should", "there", "here", "its",
    "it's", "about", "after", "before", "during", "screen", "moment", "session",
})

_TOKEN_RE = re.compile(
    r"[A-Za-z][A-Za-z0-9_+#.-]{2,}|[\u4e00-\u9fff]{2,}",
)

#: ``(pattern, tag, salience weight)``.  The tag is what a mock summary exposes;
#: the weight is what the deterministic salience estimate adds.
_TAG_PATTERNS: Tuple[Tuple[str, str, float], ...] = (
    (r"\b(traceback|stack ?trace|exception|error|failed|failure|panic|fatal)\b",
     "error", 0.42),
    (r"\b(diff|patch|merge|commit|rebase|pull request|git)\b",
     "code-diff", 0.25),
    (r"\b(diagram|architecture|flowchart|schema|uml|graph|chart|wireframe)\b",
     "diagram", 0.30),
    (r"\b(terminal|console|powershell|cmd|bash|shell|command line)\b",
     "terminal", 0.14),
    (r"\b(test|pytest|unittest|build|compile|ci|pipeline)\b",
     "build-test", 0.16),
    (r"\b(code|editor|ide|vscode|visual studio|pycharm|sublime|notepad)\b",
     "code", 0.12),
    (r"\b(browser|chrome|edge|firefox|docs|documentation|readme|wiki)\b",
     "browser-docs", 0.04),
    (r"\b(meeting|call|zoom|teams|discuss|conversation|standup)\b",
     "discussion", 0.06),
    (r"\b(desktop|idle|explorer|wallpaper|screensaver)\b",
     "desktop", -0.12),
)


def _tokens(text: str) -> List[str]:
    found: List[str] = []
    for match in _TOKEN_RE.finditer(str(text or "")):
        token = match.group(0).strip("._-+#")
        if len(token) < 3:
            continue
        if token.casefold() in _STOPWORDS:
            continue
        found.append(token)
    return found


def _mock_keywords(window_title: str, asr_transcript: str) -> List[str]:
    tags: List[str] = []
    seen = set()

    def add(tag: str) -> None:
        text = " ".join(str(tag or "").split()).strip(" ,;")
        if not text:
            return
        key = text.casefold()
        if key in seen:
            return
        seen.add(key)
        tags.append(text[:48])

    title = str(window_title or "")
    title_lower = title.casefold()
    for pattern, tag, _weight in _TAG_PATTERNS:
        if re.search(pattern, title_lower):
            add(tag)
        if len(tags) >= 3:
            break

    for token in _tokens(title):
        add(token.casefold())
        if len(tags) >= 4:
            break

    for token in _tokens(asr_transcript):
        add(token.casefold())
        if len(tags) >= MAX_KEYWORDS:
            break

    for fallback in ("screen", "episodic-memory", "desktop", "work-session"):
        if len(tags) >= MIN_KEYWORDS:
            break
        add(fallback)

    return tags[:MAX_KEYWORDS]


def _mock_summary(window_title: str, asr_transcript: str) -> str:
    title = " ".join(str(window_title or "").split())
    transcript = " ".join(str(asr_transcript or "").split())
    label = title.rstrip(" .;:!?") or "the desktop"
    if len(label) > 120:
        label = label[:117].rstrip() + "..."
    if transcript:
        snippet = transcript[:140].rstrip(" .,;:!?")
        return f"Screen shows {label} while the speaker discusses {snippet}."
    return f"Screen shows {label} with no speech in this moment."


def _mock_salience(
    window_title: str,
    asr_transcript: str,
    frame_diff_score: float,
) -> float:
    title_lower = str(window_title or "").casefold()
    transcript_lower = str(asr_transcript or "").casefold()
    score = 0.12 + 0.45 * _clamp01(frame_diff_score)
    for pattern, _tag, weight in _TAG_PATTERNS:
        if re.search(pattern, title_lower):
            score += weight
    if transcript_lower:
        score += 0.08
        if re.search(
            r"\b(why|how|decide|decision|should|because|plan|next|fix|bug|"
            r"problem|issue)\b",
            transcript_lower,
        ):
            score += 0.06
    if not title_lower:
        score -= 0.04
    return round(_clamp01(score), 3)


def mock_episodic_summary(
    window_title: str,
    asr_transcript: str = "",
    frame_diff_score: float = 0.0,
) -> EpisodicSummary:
    """Build a deterministic, schema-valid summary without any model.

    This is the function behind :class:`MockVLMBackend`; it is public so tests
    and offline tooling can reason about the exact values.
    """
    return EpisodicSummary(
        summary=_mock_summary(window_title, asr_transcript),
        keywords=_mock_keywords(window_title, asr_transcript),
        salience_hint=_mock_salience(window_title, asr_transcript, frame_diff_score),
    )


class MockVLMBackend:
    """Deterministic, dependency-free VLM used for offline verification.

    It derives the summary from ``window_title`` and ``frame_diff_score`` (and
    folds in the aligned transcript when present).  It never opens the image,
    opens a socket, imports torch, or uses a random number generator, so the
    same inputs always produce byte-identical JSON.
    """

    name = "mock"
    model = "mock-vlm"

    def __init__(self, *, frame_diff_score: float = 0.0) -> None:
        self._default_diff = _clamp01(frame_diff_score)

    def describe_episodic_moment(
        self,
        frame_path: Union[str, Path],
        window_title: str,
        asr_transcript: str = "",
        frame_diff_score: Optional[float] = None,
    ) -> EpisodicSummary:
        diff = self._default_diff if frame_diff_score is None else _clamp01(frame_diff_score)
        # frame_path is intentionally not read: the mock must work on a machine
        # with no Pillow and no frames (and must never touch the network/GPU).
        return mock_episodic_summary(window_title, asr_transcript, diff)


# --- protocol ----------------------------------------------------------------

class VLMBackend(Protocol):
    """The tiny contract the indexer relies on."""

    name: str
    model: str

    def describe_episodic_moment(
        self,
        frame_path: Union[str, Path],
        window_title: str,
        asr_transcript: str = "",
        frame_diff_score: float = 0.0,
    ) -> EpisodicSummary:
        ...


# --- offline / device helpers ------------------------------------------------

def enforce_offline_env(*, enabled: bool = True) -> Dict[str, str]:
    """Force the HuggingFace stack offline; return the variables that were set.

    Called before any ``transformers`` import.  ``HF_HUB_OFFLINE=1`` is the
    switch that turns an attempted download into an immediate error, which is
    exactly what a local-only workstation needs.
    """
    values = dict(OFFLINE_ENV_VALUES)
    if not enabled:
        for key in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE",
                    "CORTEX_VLM_OFFLINE"):
            values[key] = "0"
    for key, value in values.items():
        os.environ[key] = value
    return values


def _normalize_device(device: Optional[str]) -> Optional[str]:
    if device is None:
        return None
    text = str(device).strip().lower()
    if not text or text == "auto":
        return None
    if text in {"cpu", "cuda", "mps"}:
        return text
    if text.startswith(("cuda:", "mps:")):
        kind, _, index = text.partition(":")
        if not index.isdigit():
            raise VLMDeviceUnavailable(
                f"invalid device {device!r}; expected {kind} or {kind}:<index>"
            )
        return text
    raise VLMDeviceUnavailable(
        f"unknown device {device!r}; expected cpu, cuda, cuda:N, mps or auto"
    )


def ensure_vlm_device_available(device: Optional[str]) -> Optional[str]:
    """Validate an explicit CUDA/MPS request; never fall back silently."""
    normalized = _normalize_device(device)
    if normalized is None or normalized == "cpu":
        return normalized

    try:
        import torch  # lazy
    except ImportError as exc:
        raise VLMDeviceUnavailable(
            f"device {normalized!r} was requested but PyTorch is not installed; "
            "install the VLM stack (pip install -e '.[vlm]') or use device='cpu'"
        ) from exc

    if normalized.startswith("cuda"):
        try:
            available = bool(torch.cuda.is_available())
        except Exception as exc:  # noqa: BLE001
            raise VLMDeviceUnavailable(
                f"device {normalized!r} was requested but CUDA could not be "
                f"queried ({exc}); use device='cpu'"
            ) from exc
        if not available:
            raise VLMDeviceUnavailable(
                f"device {normalized!r} was requested but CUDA is not available "
                "on this machine; use device='cpu' (there is no silent fallback)"
            )
        _, _, index_text = normalized.partition(":")
        if index_text:
            index = int(index_text)
            try:
                count = int(torch.cuda.device_count())
            except Exception:  # noqa: BLE001
                count = 0
            if count and index >= count:
                raise VLMDeviceUnavailable(
                    f"device {normalized!r} was requested but only {count} CUDA "
                    f"device(s) are visible (valid indexes: 0..{count - 1})"
                )
        return normalized

    if normalized.startswith("mps"):
        backend = getattr(getattr(torch, "backends", None), "mps", None)
        try:
            available = bool(backend is not None and backend.is_available())
        except Exception:  # noqa: BLE001
            available = False
        if not available:
            raise VLMDeviceUnavailable(
                f"device {normalized!r} was requested but MPS is not available; "
                "use device='cpu'"
            )
        return normalized

    return normalized


# --- OpenAI-compatible endpoint ---------------------------------------------

def _is_loopback_host(host: str) -> bool:
    normalized = (host or "").strip().lower().strip("[]")
    return (
        normalized == "localhost"
        or normalized == "::1"
        or normalized.startswith("127.")
    )


def normalize_endpoint(endpoint: Optional[str], *, allow_remote: bool = False) -> str:
    """Turn a base URL or a full chat URL into the chat-completions URL.

    Only loopback endpoints are accepted unless ``allow_remote=True`` or
    ``CORTEX_VLM_ALLOW_REMOTE=1`` is set: the project is local-only by design,
    and accidentally pointing it at a cloud host would be both slow and a
    privacy leak.
    """
    raw = "" if endpoint is None else str(endpoint).strip().rstrip("/")
    text = raw or DEFAULT_ENDPOINT
    if "://" not in text:
        text = "http://" + text
    parsed = urllib.parse.urlparse(text)
    if parsed.scheme not in ("http", "https"):
        raise VLMUnavailable(
            f"unsupported VLM endpoint scheme {parsed.scheme!r}: {text}"
        )
    host = parsed.hostname or ""
    effective_allow_remote = False if is_global_privacy_enabled() else (
        allow_remote or os.environ.get(ALLOW_REMOTE_ENV_VAR) == "1"
    )
    if not effective_allow_remote and not _is_loopback_host(host):
        if is_global_privacy_enabled():
            raise VLMUnavailable(
                f"Global Privacy Mode is enabled: refusing non-loopback endpoint {text!r}."
            )
        raise VLMUnavailable(
            f"refusing non-loopback VLM endpoint {text!r}; this project is "
            "local-only. Set CORTEX_VLM_ALLOW_REMOTE=1 only if you really mean "
            "to send frames to a remote host."
        )
    if text.endswith("/chat/completions"):
        return text
    path = parsed.path.rstrip("/")
    if path.lower().endswith("/openai") or re.search(
        r"/v\d+(?:beta|alpha)?$", path, re.IGNORECASE
    ):
        return text + "/chat/completions"
    return text + "/v1/chat/completions"


def _extract_openai_content(payload: Any) -> str:
    """Pull the assistant text out of the common OpenAI/llama-server shapes."""
    if isinstance(payload, str):
        return payload
    if not isinstance(payload, Mapping):
        raise VLMResponseError(
            f"the VLM endpoint returned {type(payload).__name__}, expected an object"
        )
    choices = payload.get("choices")
    if isinstance(choices, list) and choices:
        choice = choices[0] if isinstance(choices[0], Mapping) else {}
        message = choice.get("message")
        content = message.get("content") if isinstance(message, Mapping) else None
        if content is None:
            content = choice.get("text")
        if isinstance(content, list):
            parts: List[str] = []
            for part in content:
                if isinstance(part, Mapping) and isinstance(part.get("text"), str):
                    parts.append(part["text"])
                elif isinstance(part, str):
                    parts.append(part)
            content = "".join(parts)
        if isinstance(content, str) and content.strip():
            return content
    for key in ("response", "text", "content", "output"):
        value = payload.get(key)
        if isinstance(value, str) and value.strip():
            return value
        if isinstance(value, Mapping) and isinstance(value.get("text"), str):
            return value["text"]
    raise VLMResponseError(
        "the VLM endpoint returned no assistant content "
        f"(keys: {sorted(str(key) for key in payload)})"
    )


class OpenAICompatVLMBackend:
    """Talk to a local ``llama-server`` / OpenAI-compatible vision endpoint."""

    name = "openai-compat"

    def __init__(
        self,
        *,
        endpoint: Optional[str] = None,
        model: Optional[str] = None,
        api_key: Optional[str] = None,
        timeout: Optional[float] = None,
        max_tokens: int = DEFAULT_MAX_NEW_TOKENS,
        max_retries: Optional[int] = None,
        retry_backoff: float = DEFAULT_RETRY_BACKOFF_SECONDS,
        sleep=time.sleep,
        prompt_builder=build_prompt,
    ) -> None:
        if is_global_privacy_enabled():
            self.api_key: Optional[str] = None
            try:
                self.endpoint = normalize_endpoint(local_privacy_endpoint(), allow_remote=False)
            except ValueError as exc:
                raise VLMUnavailable(str(exc)) from exc
            self.model = local_privacy_model()
        else:
            raw_key = api_key if api_key is not None else os.environ.get(API_KEY_ENV_VAR)
            stripped_key = str(raw_key).strip() if raw_key is not None else ""
            self.api_key: Optional[str] = stripped_key or None

            configured = str(endpoint).strip() if endpoint is not None else ""
            if not configured:
                for name in ENDPOINT_ENV_VARS:
                    candidate = (os.environ.get(name) or "").strip()
                    if candidate:
                        configured = candidate
                        break
            self.endpoint = normalize_endpoint(
                configured or None,
                allow_remote=bool(self.api_key),
            )

            resolved_model = ""
            for candidate in (
                model,
                os.environ.get(SERVER_MODEL_ENV_VAR),
                os.environ.get(MODEL_ENV_VAR),
            ):
                text = str(candidate or "").strip()
                if text:
                    resolved_model = text
                    break
            self.model = resolved_model or "local-vlm"

        if timeout is None:
            raw_timeout = (os.environ.get(TIMEOUT_ENV_VAR) or "").strip()
            try:
                timeout = float(raw_timeout) if raw_timeout else DEFAULT_TIMEOUT_SECONDS
            except ValueError:
                timeout = DEFAULT_TIMEOUT_SECONDS
        parsed_timeout = float(timeout)
        if not math.isfinite(parsed_timeout):
            parsed_timeout = DEFAULT_TIMEOUT_SECONDS
        self.timeout = max(1e-3, parsed_timeout)

        if max_retries is None:
            raw_retries = (os.environ.get(MAX_RETRIES_ENV_VAR) or "").strip()
            try:
                max_retries = int(raw_retries) if raw_retries else DEFAULT_MAX_RETRIES
            except ValueError:
                max_retries = DEFAULT_MAX_RETRIES
        self.max_retries = max(0, int(max_retries))
        self.retry_backoff = max(0.0, float(retry_backoff))
        self._sleep = sleep
        self.max_tokens = int(max_tokens)
        self._prompt_builder = prompt_builder

    def _image_data_url(self, frame_path: Path) -> str:
        mime = mimetypes.guess_type(frame_path.name)[0] or "image/jpeg"
        if not mime.startswith("image/"):
            mime = "image/jpeg"
        try:
            data = frame_path.read_bytes()
        except OSError as exc:
            raise VLMUnavailable(f"cannot read keyframe {frame_path}: {exc}") from exc
        if not data:
            raise VLMUnavailable(f"keyframe is empty: {frame_path}")
        # Fit desktop screenshots into small inference servers' context windows.
        # Pillow is part of the capture extra and optional for existing callers.
        try:
            from io import BytesIO
            from PIL import Image
            with Image.open(BytesIO(data)) as frame:
                if max(frame.size) > 768:
                    frame.thumbnail((768, 768))
                    buffer = BytesIO()
                    frame.convert("RGB").save(buffer, format="JPEG", quality=85)
                    data, mime = buffer.getvalue(), "image/jpeg"
        except (ImportError, OSError):
            pass
        encoded = base64.b64encode(data).decode("ascii")
        return f"data:{mime};base64,{encoded}"

    def describe_episodic_moment(
        self,
        frame_path: Union[str, Path],
        window_title: str,
        asr_transcript: str = "",
        frame_diff_score: float = 0.0,
    ) -> EpisodicSummary:
        frame = Path(frame_path)
        if not frame.is_file():
            raise VLMUnavailable(f"keyframe not found: {frame}")
        prompt = self._prompt_builder(
            window_title, asr_transcript, float(frame_diff_score),
        )
        payload = {
            "model": self.model,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {
                            "type": "image_url",
                            "image_url": {"url": self._image_data_url(frame)},
                        },
                    ],
                }
            ],
            "temperature": 0.1,
            "max_tokens": self.max_tokens,
        }
        if urllib.parse.urlparse(self.endpoint).port == 11434:
            payload["reasoning_effort"] = "none"
        headers = {
            "Content-Type": "application/json",
            "User-Agent": "CortexClip/1.0",
        }
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        request = urllib.request.Request(
            self.endpoint,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        response = None
        for attempt in range(self.max_retries + 1):
            try:
                response = urllib.request.urlopen(request, timeout=self.timeout)
                break
            except urllib.error.HTTPError as exc:
                is_retryable = exc.code == 429 or 500 <= exc.code < 600
                if is_retryable and attempt < self.max_retries:
                    delay = min(
                        MAX_RETRY_BACKOFF_SECONDS,
                        self.retry_backoff * (2 ** attempt),
                    )
                    retry_after_raw = (
                        exc.headers.get("Retry-After")
                        if exc.headers is not None
                        else None
                    )
                    if retry_after_raw is not None:
                        try:
                            retry_after = float(str(retry_after_raw).strip())
                        except (TypeError, ValueError):
                            retry_after = 0.0
                        if math.isfinite(retry_after) and retry_after > 0:
                            delay = min(
                                MAX_RETRY_BACKOFF_SECONDS,
                                max(delay, retry_after),
                            )
                    close_exc = getattr(exc, "close", None)
                    if callable(close_exc):
                        try:
                            close_exc()
                        except Exception:  # noqa: BLE001
                            pass
                    self._sleep(delay)
                    continue

                detail = ""
                try:
                    detail = exc.read().decode("utf-8", "replace")[:500]
                except Exception:  # noqa: BLE001 - the status is the useful part
                    detail = ""
                finally:
                    close_exc = getattr(exc, "close", None)
                    if callable(close_exc):
                        try:
                            close_exc()
                        except Exception:  # noqa: BLE001
                            pass
                suffix = f": {detail}" if detail else ""
                raise VLMUnavailable(
                    f"the local VLM endpoint returned HTTP {exc.code}{suffix}"
                ) from exc
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                raise VLMUnavailable(
                    f"cannot reach the local VLM endpoint {self.endpoint}: {exc}. "
                    "Start llama-server (with the Qwen-VL mmproj) or pass --mock-vlm."
                ) from exc

        try:
            raw = response.read()
        except Exception as exc:  # noqa: BLE001
            raise VLMUnavailable(
                f"the local VLM endpoint dropped the response: {exc}"
            ) from exc
        finally:
            close = getattr(response, "close", None)
            if callable(close):
                try:
                    close()
                except Exception:  # noqa: BLE001
                    pass

        try:
            body = json.loads(raw.decode("utf-8", "replace"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise VLMResponseError(
                f"the local VLM endpoint returned non-JSON data: {exc}"
            ) from exc
        content = _extract_openai_content(body)
        return parse_episodic_summary(content)


# --- direct HuggingFace transformers backend ---------------------------------

def _resolve_transformers_model_class(transformers_module: Any) -> Any:
    for name in (
        "Qwen2_5_VLForConditionalGeneration",
        "Qwen2VLForConditionalGeneration",
        "QwenVLForConditionalGeneration",
        "AutoModelForVision2Seq",
        "AutoModelForImageTextToText",
        "AutoModelForCausalLM",
    ):
        candidate = getattr(transformers_module, name, None)
        if candidate is not None:
            return candidate
    raise VLMUnavailable(
        "the installed transformers build has no Qwen-VL / vision-to-sequence "
        "model class; install a current transformers release"
    )


class TransformersVLMBackend:
    """Run a local Qwen2.5-VL/Qwen-VL checkpoint directly on CUDA or CPU.

    The checkpoint comes from ``CORTEX_VLM_MODEL`` (a local directory or a Hub
    id that is already cached).  ``HF_HUB_OFFLINE=1`` is set before the import,
    and ``local_files_only=True`` is passed to ``from_pretrained``, so a missing
    checkpoint is a clear error rather than a silent download.
    """

    name = "transformers"

    def __init__(
        self,
        model: Optional[str] = None,
        *,
        device: Optional[str] = None,
        dtype: Optional[str] = None,
        max_new_tokens: int = DEFAULT_MAX_NEW_TOKENS,
        offline: bool = True,
        prompt_builder=build_prompt,
        **gen_kwargs: Any,
    ) -> None:
        self.model = str(model or os.environ.get(MODEL_ENV_VAR) or "").strip()
        if not self.model:
            raise VLMUnavailable(
                "no local VLM checkpoint configured: set CORTEX_VLM_MODEL to a "
                "Qwen2.5-VL/Qwen-VL directory (or use the OpenAI-compatible "
                "endpoint / --mock-vlm)"
            )
        self.offline = bool(offline)
        if self.offline:
            enforce_offline_env()
        self.device = ensure_vlm_device_available(
            device if device is not None else os.environ.get(DEVICE_ENV_VAR)
        )
        self.dtype = dtype
        self.max_new_tokens = int(max_new_tokens)
        self._prompt_builder = prompt_builder
        self._gen_kwargs = dict(gen_kwargs)
        self._processor = None
        self._model = None

    def _effective_device(self) -> str:
        if self.device:
            return ensure_vlm_device_available(self.device) or "cpu"
        import torch  # lazy

        return "cuda" if torch.cuda.is_available() else "cpu"

    def _effective_dtype(self, device: str) -> Any:
        import torch  # lazy

        if self.dtype:
            return getattr(torch, str(self.dtype))
        return torch.float16 if device.startswith("cuda") else torch.float32

    def _load(self) -> Tuple[Any, Any]:
        if self._model is not None:
            return self._processor, self._model
        device = self._effective_device()
        if self.offline:
            enforce_offline_env()
        try:
            import transformers
            from transformers import AutoProcessor
        except ImportError as exc:
            raise VLMUnavailable(
                "the transformers VLM backend requires the VLM stack "
                "(transformers + torch + Pillow); install it with "
                "pip install -e '.[vlm]'"
            ) from exc

        model_class = _resolve_transformers_model_class(transformers)
        dtype = self._effective_dtype(device)
        try:
            processor = AutoProcessor.from_pretrained(
                self.model, local_files_only=self.offline,
            )
        except Exception as exc:
            raise VLMUnavailable(
                f"cannot load the VLM processor from {self.model!r} offline: {exc}"
            ) from exc

        load_kwargs = {"local_files_only": self.offline}
        try:
            model = model_class.from_pretrained(self.model, dtype=dtype, **load_kwargs)
        except TypeError:
            # Older transformers releases spell the argument torch_dtype.
            model = model_class.from_pretrained(
                self.model, torch_dtype=dtype, **load_kwargs,
            )
        except Exception as exc:
            raise VLMUnavailable(
                f"cannot load the VLM checkpoint from {self.model!r} offline: {exc}"
            ) from exc

        try:
            model.to(device)
        except Exception as exc:
            raise VLMDeviceUnavailable(
                f"cannot move the VLM to {device}: {exc}"
            ) from exc
        model.eval()
        self._processor = processor
        self._model = model
        return processor, model

    def _build_inputs(self, processor: Any, prompt: str, frame: Path) -> Dict[str, Any]:
        messages = [
            {
                "role": "user",
                "content": [
                    {"type": "image", "image": str(frame)},
                    {"type": "text", "text": prompt},
                ],
            }
        ]
        try:
            text = processor.apply_chat_template(
                messages, tokenize=False, add_generation_prompt=True,
            )
        except Exception:  # noqa: BLE001 - fall back to the raw prompt
            text = prompt

        try:
            from qwen_vl_utils import process_vision_info

            image_inputs, video_inputs = process_vision_info(messages)
            return processor(
                text=[text],
                images=image_inputs,
                videos=video_inputs,
                padding=True,
                return_tensors="pt",
            )
        except ImportError:
            try:
                from PIL import Image
            except ImportError as exc:
                raise VLMUnavailable(
                    "the transformers VLM backend needs Pillow to read keyframes; "
                    "install it with pip install Pillow"
                ) from exc
            try:
                with Image.open(frame) as image:
                    rgb = image.convert("RGB")
            except OSError as exc:
                raise VLMUnavailable(f"cannot open keyframe {frame}: {exc}") from exc
            return processor(
                text=[text],
                images=[rgb],
                padding=True,
                return_tensors="pt",
            )

    def describe_episodic_moment(
        self,
        frame_path: Union[str, Path],
        window_title: str,
        asr_transcript: str = "",
        frame_diff_score: float = 0.0,
    ) -> EpisodicSummary:
        frame = Path(frame_path)
        if not frame.is_file():
            raise VLMUnavailable(f"keyframe not found: {frame}")
        processor, model = self._load()
        prompt = self._prompt_builder(
            window_title, asr_transcript, float(frame_diff_score),
        )
        inputs = self._build_inputs(processor, prompt, frame)

        import torch  # lazy

        def _to_model(value: Any) -> Any:
            if not hasattr(value, "to"):
                return value
            if torch.is_tensor(value) and value.is_floating_point():
                return value.to(model.device, dtype=model.dtype)
            return value.to(model.device)

        model_inputs = {key: _to_model(value) for key, value in inputs.items()}
        generation = {
            "max_new_tokens": self.max_new_tokens,
            "do_sample": False,
            **self._gen_kwargs,
        }
        with torch.no_grad():
            output = model.generate(**model_inputs, **generation)
        if hasattr(output, "sequences"):
            output = output.sequences
        input_len = int(model_inputs["input_ids"].shape[1])
        decoded = processor.batch_decode(
            output[:, input_len:], skip_special_tokens=True,
        )
        text = decoded[0] if decoded else ""
        return parse_episodic_summary(text)


# --- facade / factory --------------------------------------------------------

_OPENAI_ALIASES = frozenset({
    "openai", "openai-compat", "openai-compatible", "llama", "llama-server",
    "llamacpp", "llama.cpp", "http", "endpoint", "server",
})
_TRANSFORMERS_ALIASES = frozenset({
    "transformers", "hf", "huggingface", "local", "cuda", "torch",
})
_MOCK_ALIASES = frozenset({"mock", "fake", "offline"})


def configured_vlm_backend() -> str | None:
    """Return the explicit mode or enable auto mode for a model, endpoint or key."""
    if is_global_privacy_enabled():
        return "openai"
    if mode := (os.environ.get(BACKEND_ENV_VAR) or "").strip():
        return mode
    config_keys = (MODEL_ENV_VAR, API_KEY_ENV_VAR, *ENDPOINT_ENV_VARS)
    if any((os.environ.get(key) or "").strip() for key in config_keys):
        return "auto"
    return None


def create_vlm_backend(
    *,
    mock: bool = False,
    backend: Optional[str] = None,
    model: Optional[str] = None,
    endpoint: Optional[str] = None,
    api_key: Optional[str] = None,
    device: Optional[str] = None,
    timeout: Optional[float] = None,
    max_new_tokens: int = DEFAULT_MAX_NEW_TOKENS,
    offline: bool = True,
    frame_diff_score: float = 0.0,
    prompt_builder=build_prompt,
) -> Any:
    """Build the backend selected by the flag, the environment, or auto-detect.

    Priority: ``mock=True`` > ``CORTEX_VLM_BACKEND`` / ``backend`` > auto.
    Auto picks the direct transformers backend when ``CORTEX_VLM_MODEL`` is set,
    otherwise the local OpenAI-compatible endpoint (the default llama-server
    address), which gives the most useful error if nothing is running.
    """
    if mock:
        return MockVLMBackend(frame_diff_score=frame_diff_score)

    if is_global_privacy_enabled():
        return OpenAICompatVLMBackend(
            timeout=timeout,
            max_tokens=max_new_tokens,
            prompt_builder=prompt_builder,
        )

    mode = str(backend or os.environ.get(BACKEND_ENV_VAR) or "auto").strip().lower()
    if mode in _MOCK_ALIASES:
        return MockVLMBackend(frame_diff_score=frame_diff_score)

    if mode in ("", "auto"):
        if (
            (endpoint and str(endpoint).strip())
            or (api_key and str(api_key).strip())
            or any((os.environ.get(name) or "").strip() for name in ENDPOINT_ENV_VARS)
            or (os.environ.get(API_KEY_ENV_VAR) or "").strip()
        ):
            mode = "openai"
        elif (model and str(model).strip()) or (os.environ.get(MODEL_ENV_VAR) or "").strip():
            mode = "transformers"
        else:
            mode = "openai"

    if mode in _OPENAI_ALIASES:
        return OpenAICompatVLMBackend(
            endpoint=endpoint,
            model=model,
            api_key=api_key,
            timeout=timeout,
            max_tokens=max_new_tokens,
            prompt_builder=prompt_builder,
        )
    if mode in _TRANSFORMERS_ALIASES:
        return TransformersVLMBackend(
            model=model,
            device=device,
            max_new_tokens=max_new_tokens,
            offline=offline,
            prompt_builder=prompt_builder,
        )
    raise VLMUnavailable(
        f"unknown VLM backend {mode!r}; expected auto, mock, openai or "
        "transformers"
    )


class LocalVLMBackend:
    """Facade that owns one selected backend and exposes the VLM contract."""

    def __init__(
        self,
        *,
        mock: bool = False,
        backend: Optional[str] = None,
        model: Optional[str] = None,
        endpoint: Optional[str] = None,
        api_key: Optional[str] = None,
        device: Optional[str] = None,
        timeout: Optional[float] = None,
        max_new_tokens: int = DEFAULT_MAX_NEW_TOKENS,
        offline: bool = True,
        frame_diff_score: float = 0.0,
        prompt_builder=build_prompt,
    ) -> None:
        self._impl = create_vlm_backend(
            mock=mock,
            backend=backend,
            model=model,
            endpoint=endpoint,
            api_key=api_key,
            device=device,
            timeout=timeout,
            max_new_tokens=max_new_tokens,
            offline=offline,
            frame_diff_score=frame_diff_score,
            prompt_builder=prompt_builder,
        )

    @property
    def name(self) -> str:
        return str(getattr(self._impl, "name", "unknown"))

    @property
    def model(self) -> str:
        return str(getattr(self._impl, "model", ""))

    def describe_episodic_moment(
        self,
        frame_path: Union[str, Path],
        window_title: str,
        asr_transcript: str = "",
        frame_diff_score: float = 0.0,
    ) -> EpisodicSummary:
        return self._impl.describe_episodic_moment(
            Path(frame_path),
            window_title,
            asr_transcript,
            frame_diff_score=frame_diff_score,
        )


#: Short alias for callers that prefer the module's product name.
LocalVLM = LocalVLMBackend


def _call_backend(
    backend: Any,
    frame_path: Path,
    window_title: str,
    asr_transcript: str,
    frame_diff_score: float,
) -> EpisodicSummary:
    """Call a backend, tolerating a third-party implementation without the hint."""
    try:
        result = backend.describe_episodic_moment(
            frame_path,
            window_title,
            asr_transcript,
            frame_diff_score=frame_diff_score,
        )
    except TypeError as exc:
        if "frame_diff_score" not in str(exc):
            raise
        result = backend.describe_episodic_moment(
            frame_path, window_title, asr_transcript,
        )
    if isinstance(result, EpisodicSummary):
        return result
    return parse_episodic_summary(result)


def describe_episodic_moment(
    frame_path: Union[str, Path],
    window_title: str,
    asr_transcript: str = "",
    frame_diff_score: float = 0.0,
    *,
    backend: Optional[Any] = None,
    **backend_kwargs: Any,
) -> EpisodicSummary:
    """Describe one moment using ``backend`` or the configured local backend.

    This is the convenience entry point named by the integration contract.  Pass
    ``backend=MockVLMBackend()`` (or ``backend="mock"``) for the offline path;
    otherwise the backend is selected from ``CORTEX_VLM_MODEL`` /
    ``CORTEX_VLM_ENDPOINT`` / ``CORTEX_VLM_BACKEND``.
    """
    if backend is None:
        impl: Any = create_vlm_backend(
            frame_diff_score=frame_diff_score, **backend_kwargs,
        )
    elif isinstance(backend, str):
        impl = create_vlm_backend(
            backend=backend,
            frame_diff_score=frame_diff_score,
            **backend_kwargs,
        )
    else:
        impl = backend
    return _call_backend(
        impl, Path(frame_path), window_title, asr_transcript,
        float(frame_diff_score),
    )


__all__ = [
    "DEFAULT_ENDPOINT",
    "MODEL_ENV_VAR",
    "BACKEND_ENV_VAR",
    "ENDPOINT_ENV_VARS",
    "SERVER_MODEL_ENV_VAR",
    "API_KEY_ENV_VAR",
    "TIMEOUT_ENV_VAR",
    "ALLOW_REMOTE_ENV_VAR",
    "MAX_RETRIES_ENV_VAR",
    "DEFAULT_MAX_RETRIES",
    "DEFAULT_RETRY_BACKOFF_SECONDS",
    "MAX_RETRY_BACKOFF_SECONDS",
    "OFFLINE_ENV_VALUES",
    "EpisodicSummary",
    "VLMError",
    "VLMUnavailable",
    "VLMDeviceUnavailable",
    "VLMResponseError",
    "VLMBackend",
    "MockVLMBackend",
    "OpenAICompatVLMBackend",
    "TransformersVLMBackend",
    "LocalVLMBackend",
    "LocalVLM",
    "create_vlm_backend",
    "describe_episodic_moment",
    "mock_episodic_summary",
    "parse_episodic_summary",
    "build_prompt",
    "enforce_offline_env",
    "ensure_vlm_device_available",
    "normalize_endpoint",
]
