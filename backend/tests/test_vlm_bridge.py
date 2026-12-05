"""Offline tests for the local VLM bridge (``app/vlm``).

The suite is deliberately tiered so a CPU-only laptop can run all of it:

* pure JSON/schema tests and the deterministic mock backend need no model;
* the OpenAI-compatible backend is exercised with a fake ``urlopen``, so no
  socket is opened;
* ``index-session --mock-vlm --skip-asr`` is run end to end against a real
  ``memory.db``, including a full ``capture -> index -> SQLite`` loop with an
  injected screen grabber;
* the CUDA contract uses a fake ``torch`` module, so it asserts the exit code
  even on a workstation where a GPU is present.

Temporary folders are created under ``tests/.test-tmp`` with default
permissions, for the same Windows-sandbox reason documented in
``test_capture_pipeline.py``.
"""

from __future__ import annotations

import itertools
import json
import os
import shutil
import sqlite3
import sys
import threading
import time
import types
import urllib.error
import urllib.request
from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image

from app.asr.device import ASRDeviceUnavailable, ensure_device_available
from app.capture.runner import run_capture
from app.capture.screen_sampler import WindowInfo
from app.capture.session_store import TimelineStore
from app.cli.main import build_parser, main
from app.pipeline import run_pipeline
from app.storage.paths import memory_db_path, processed_dir
from app.vlm.indexer import (
    ASR_SEGMENTS_TABLE,
    EPISODIC_INDEX_TABLE,
    EpisodicIndexStore,
    index_session,
    read_episodic_index,
)
from app.vlm.local_vlm import (
    DEFAULT_ENDPOINT,
    EpisodicSummary,
    MockVLMBackend,
    OFFLINE_ENV_VALUES,
    OpenAICompatVLMBackend,
    VLMResponseError,
    VLMUnavailable,
    create_vlm_backend,
    enforce_offline_env,
    mock_episodic_summary,
    normalize_endpoint,
    parse_episodic_summary,
)

_TMP_ROOT = Path(__file__).resolve().parent / ".test-tmp"
_COUNTER = itertools.count(1)


@pytest.fixture()
def workdir():
    _TMP_ROOT.mkdir(parents=True, exist_ok=True)
    path = _TMP_ROOT / f"vlm-{os.getpid()}-{next(_COUNTER)}"
    path.mkdir()
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)


@pytest.fixture(autouse=True)
def _restore_vlm_environment():
    """The adapters write ``os.environ`` directly; keep tests isolated."""
    keys = list(OFFLINE_ENV_VALUES) + [
        "CORTEX_VLM_MODEL", "CORTEX_VLM_BACKEND", "CORTEX_VLM_ENDPOINT",
        "CORTEX_VLM_BASE_URL", "CORTEX_VLM_URL", "CORTEX_VLM_ALLOW_REMOTE",
        "CORTEX_VLM_DEVICE", "CORTEX_VLM_API_KEY", "CORTEX_VLM_SERVER_MODEL",
        "CORTEX_VLM_CONCURRENCY", "CORTEX_VLM_MAX_RETRIES", "CORTEX_VLM_TIMEOUT",
    ]
    before = {key: os.environ.get(key) for key in keys}
    yield
    for key, value in before.items():
        if value is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = value


# --- fixtures ----------------------------------------------------------------

class FakeClock:
    def __init__(self, wall: float = 1_700_000_000.0) -> None:
        self.wall = float(wall)
        self.mono = 0.0

    def time(self) -> float:
        return self.wall

    def monotonic(self) -> float:
        return self.mono

    def sleep(self, seconds: float) -> None:
        self.wall += float(seconds)
        self.mono += float(seconds)


class FakeGrabber:
    def __init__(self, images) -> None:
        self.images = list(images)
        self.calls = 0

    def grab(self, monitor: int = 1):
        image = self.images[min(self.calls, len(self.images) - 1)]
        self.calls += 1
        return image


def _solid(color: int = 0, size=(32, 24)) -> Image.Image:
    return Image.new("RGB", size, (color, color, color))


def _window(title: str = "notes.txt - Notepad", process: str = "notepad.exe"):
    return lambda: WindowInfo(title=title, process_name=process, pid=1234, hwnd=42)


def _write_jpeg(path: Path, color: int = 0) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    _solid(color).save(path, format="JPEG")
    return path


def _seed_session(root: Path, session_id: str = "s1", events=()) -> Path:
    """Create a capture-shaped ``memory.db`` with the given timeline events.

    ``events`` are ``(window_title, frame_diff_score, is_duplicate,
    audio_segment_path, audio_offset_ms)`` tuples.  A real JPEG is written for
    every non-duplicate row so the indexer's file check passes.
    """
    frames = root / "sessions" / session_id / "frames"
    frames.mkdir(parents=True, exist_ok=True)
    store = TimelineStore.open(memory_db_path(root, session_id))
    try:
        for index, event in enumerate(events):
            title, diff, duplicate, audio_path, audio_offset = event
            frame_rel = None
            if not duplicate:
                name = f"frame_{index:06d}.jpg"
                _write_jpeg(frames / name, color=index * 17 % 255)
                frame_rel = f"frames/{name}"
            store.log_event(
                timestamp_ms=1_700_000_000_000 + index * 1_000,
                window_title=title,
                frame_path=frame_rel,
                frame_diff_score=diff,
                is_duplicate=duplicate,
                audio_segment_path=audio_path,
                audio_offset_ms=audio_offset,
            )
    finally:
        store.close()
    return memory_db_path(root, session_id)


def _create_asr_table(db_path: Path, rows) -> None:
    connection = sqlite3.connect(str(db_path))
    try:
        connection.execute(
            f"""
            CREATE TABLE IF NOT EXISTS {ASR_SEGMENTS_TABLE} (
                segment_id INTEGER PRIMARY KEY AUTOINCREMENT,
                audio_segment_path TEXT,
                begin_ms INTEGER,
                end_ms INTEGER,
                text TEXT NOT NULL DEFAULT '',
                language TEXT NOT NULL DEFAULT '',
                source TEXT NOT NULL DEFAULT '',
                created_at_ms INTEGER NOT NULL DEFAULT 0
            )
            """
        )
        connection.executemany(
            f"INSERT INTO {ASR_SEGMENTS_TABLE} "
            "(audio_segment_path, begin_ms, end_ms, text) VALUES (?, ?, ?, ?)",
            rows,
        )
        connection.commit()
    finally:
        connection.close()


def _index_rows(db_path: Path):
    connection = sqlite3.connect(str(db_path))
    connection.row_factory = sqlite3.Row
    try:
        return connection.execute(
            f"SELECT * FROM {EPISODIC_INDEX_TABLE} ORDER BY event_id"
        ).fetchall()
    finally:
        connection.close()


# --- schema parsing ----------------------------------------------------------

def test_episodic_summary_normalizes_and_round_trips():
    summary = EpisodicSummary(
        summary="  A code diff is open.  ",
        keywords=["git", "diff", "code", "git"],
        salience_hint="0.7",
    )
    assert summary.summary == "A code diff is open."
    assert summary.keywords == ["git", "diff", "code"]
    assert summary.salience_hint == 0.7
    assert summary.to_dict() == {
        "summary": "A code diff is open.",
        "keywords": ["git", "diff", "code"],
        "salience_hint": 0.7,
    }
    assert EpisodicSummary.from_dict(summary.to_dict()) == summary


def test_episodic_summary_truncates_extra_keywords():
    summary = EpisodicSummary(
        summary="A screen.",
        keywords=["a", "b", "c", "d", "e", "f"],
        salience_hint=0.1,
    )
    assert summary.keywords == ["a", "b", "c", "d", "e"]


@pytest.mark.parametrize(
    "kwargs",
    [
        {"summary": "", "keywords": ["a", "b", "c"], "salience_hint": 0.1},
        {"summary": "A screen.", "keywords": ["a", "b"], "salience_hint": 0.1},
        {"summary": "A screen.", "keywords": ["a", "b", "c"], "salience_hint": 1.5},
        {"summary": "A screen.", "keywords": ["a", "b", "c"], "salience_hint": True},
        {"summary": "A screen.", "keywords": "a", "salience_hint": 0.1},
    ],
)
def test_episodic_summary_rejects_bad_shapes(kwargs):
    with pytest.raises(ValueError):
        EpisodicSummary(**kwargs)


def test_parse_episodic_summary_accepts_fenced_json_and_percentage():
    payload = (
        "Here is the index entry:\n"
        "```json\n"
        '{"summary": "The parser fails on an empty file.", '
        '"keywords": ["python", "parser", "traceback"], '
        '"salience_hint": "85%"}\n'
        "```\n"
        "That is all."
    )
    summary = parse_episodic_summary(payload)
    assert summary.summary == "The parser fails on an empty file."
    assert summary.keywords == ["python", "parser", "traceback"]
    assert summary.salience_hint == 0.85


def test_parse_episodic_summary_accepts_small_field_aliases():
    summary = parse_episodic_summary({
        "description": "A diagram of the capture pipeline.",
        "tags": ["diagram", "capture", "pipeline"],
        "salience": 0.4,
        "extra": "ignored",
    })
    assert summary.summary.startswith("A diagram")
    assert summary.keywords == ["diagram", "capture", "pipeline"]
    assert summary.salience_hint == 0.4


@pytest.mark.parametrize(
    "payload",
    [
        "not json at all",
        "{}",
        '{"summary": "x", "keywords": ["a", "b"], "salience_hint": 0.2}',
        '{"summary": "x", "keywords": ["a", "b", "c"], "salience_hint": 1.5}',
        '{"summary": 12, "keywords": ["a", "b", "c"], "salience_hint": 0.2}',
    ],
)
def test_parse_episodic_summary_rejects_invalid_payloads(payload):
    with pytest.raises(VLMResponseError):
        parse_episodic_summary(payload)


# --- deterministic mock ------------------------------------------------------

def test_mock_summary_is_deterministic_and_salience_is_sensible():
    first = mock_episodic_summary(
        "Traceback (most recent call last): main.py",
        "we should fix the parser bug",
        0.7,
    )
    second = mock_episodic_summary(
        "Traceback (most recent call last): main.py",
        "we should fix the parser bug",
        0.7,
    )
    assert first == second
    assert 3 <= len(first.keywords) <= 5
    assert "error" in [keyword.lower() for keyword in first.keywords]
    assert first.summary.startswith("Screen shows")
    assert "fix the parser bug" in first.summary

    idle = mock_episodic_summary("Desktop", "", 0.0)
    changed = mock_episodic_summary("Desktop", "", 1.0)
    assert idle.salience_hint == 0.0
    assert first.salience_hint > changed.salience_hint > idle.salience_hint
    assert 0.0 <= idle.salience_hint <= 1.0
    assert 0.0 <= first.salience_hint <= 1.0


def test_mock_backend_never_opens_a_socket_or_a_frame(monkeypatch):
    def boom(*args, **kwargs):
        raise AssertionError("the mock backend must not use the network")

    monkeypatch.setattr(urllib.request, "urlopen", boom)
    summary = MockVLMBackend(frame_diff_score=0.5).describe_episodic_moment(
        Path("does-not-exist.jpg"), "main.py - Visual Studio Code", "",
    )
    assert isinstance(summary, EpisodicSummary)
    assert 3 <= len(summary.keywords) <= 5


# --- offline enforcement -----------------------------------------------------

def test_enforce_offline_env_forces_the_huggingface_switches(monkeypatch):
    for key in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE",
                "CORTEX_VLM_OFFLINE"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("HF_HUB_OFFLINE", "0")

    values = enforce_offline_env()

    assert values["HF_HUB_OFFLINE"] == "1"
    assert values["TRANSFORMERS_OFFLINE"] == "1"
    assert values["HF_DATASETS_OFFLINE"] == "1"
    assert values["CORTEX_VLM_OFFLINE"] == "1"
    assert os.environ["HF_HUB_OFFLINE"] == "1"
    assert os.environ["TRANSFORMERS_OFFLINE"] == "1"


def test_transformers_backend_requires_a_model_and_sets_offline_env(monkeypatch, workdir):
    monkeypatch.delenv("CORTEX_VLM_MODEL", raising=False)
    with pytest.raises(VLMUnavailable):
        create_vlm_backend(backend="transformers")

    model_dir = workdir / "model"
    model_dir.mkdir()
    monkeypatch.setenv("CORTEX_VLM_MODEL", str(model_dir))
    backend = create_vlm_backend(backend="transformers", device="cpu")
    assert backend.offline is True
    assert backend._model is None  # construction is lazy
    assert os.environ["HF_HUB_OFFLINE"] == "1"


# --- OpenAI-compatible endpoint ----------------------------------------------

class _FakeResponse:
    def __init__(self, body: bytes) -> None:
        self._body = body
        self.closed = False

    def read(self) -> bytes:
        return self._body

    def close(self) -> None:
        self.closed = True


def test_openai_backend_sends_an_image_and_parses_the_answer(monkeypatch, workdir):
    captured = {}

    def fake_urlopen(request, timeout=None):
        captured["url"] = request.full_url
        captured["payload"] = json.loads(request.data.decode("utf-8"))
        content = json.dumps({
            "summary": "The editor shows a failing parser test while the bug is discussed.",
            "keywords": ["python", "pytest", "traceback", "parser"],
            "salience_hint": 0.82,
        })
        return _FakeResponse(json.dumps({
            "choices": [{"message": {"content": content}}],
        }).encode("utf-8"))

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    frame = _write_jpeg(workdir / "frame.jpg")
    backend = create_vlm_backend(
        backend="openai",
        endpoint="http://127.0.0.1:8080/v1",
        model="qwen2.5-vl",
        timeout=3.0,
    )

    summary = backend.describe_episodic_moment(
        frame, "test_parser.py - Visual Studio Code", "the parser rejects empty input", 0.8,
    )

    assert summary.summary.startswith("The editor shows")
    assert summary.keywords == ["python", "pytest", "traceback", "parser"]
    assert summary.salience_hint == 0.82
    assert captured["url"].endswith("/v1/chat/completions")
    assert captured["payload"]["model"] == "qwen2.5-vl"
    parts = captured["payload"]["messages"][0]["content"]
    assert any(
        part.get("type") == "image_url"
        and part["image_url"]["url"].startswith("data:image/jpeg;base64,")
        for part in parts
    )
    assert "test_parser.py" in parts[0]["text"]
    assert "the parser rejects empty input" in parts[0]["text"]


def test_openai_backend_reports_an_unreachable_endpoint(monkeypatch, workdir):
    def refuse(request, timeout=None):
        raise urllib.error.URLError("connection refused")

    monkeypatch.setattr(urllib.request, "urlopen", refuse)
    frame = _write_jpeg(workdir / "frame.jpg")
    backend = create_vlm_backend(
        backend="openai", endpoint="http://127.0.0.1:9/v1",
    )
    with pytest.raises(VLMUnavailable):
        backend.describe_episodic_moment(frame, "Editor", "")


def test_openai_backend_refuses_a_non_loopback_endpoint(monkeypatch):
    monkeypatch.delenv("CORTEX_VLM_ALLOW_REMOTE", raising=False)
    monkeypatch.delenv("CORTEX_VLM_API_KEY", raising=False)
    with pytest.raises(VLMUnavailable):
        create_vlm_backend(backend="openai", endpoint="http://example.com/v1")


@pytest.mark.parametrize(
    ("raw_url", "expected"),
    [
        (
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        ),
        (
            "https://api.openai.com/v1/",
            "https://api.openai.com/v1/chat/completions",
        ),
        (
            "https://openrouter.ai/api/v1",
            "https://openrouter.ai/api/v1/chat/completions",
        ),
        (
            "https://example.com/v2alpha",
            "https://example.com/v2alpha/chat/completions",
        ),
    ],
)
def test_normalize_endpoint_supports_cloud_relay_paths(raw_url, expected):
    assert normalize_endpoint(raw_url, allow_remote=True) == expected


def test_cloud_openai_compat_config_auto_selects_and_sends_bearer(monkeypatch, workdir):
    captured = {}

    def fake_urlopen(request, timeout=None):
        captured["url"] = request.full_url
        captured["headers"] = {k.lower(): v for k, v in request.header_items()}
        captured["payload"] = json.loads(request.data.decode("utf-8"))
        content = json.dumps({
            "summary": "Cloud relay inspected the code editor.",
            "keywords": ["cloud", "editor", "python"],
            "salience_hint": 0.65,
        })
        return _FakeResponse(json.dumps({
            "choices": [{"message": {"content": content}}],
        }).encode("utf-8"))

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    monkeypatch.delenv("CORTEX_VLM_ALLOW_REMOTE", raising=False)
    monkeypatch.delenv("CORTEX_VLM_BACKEND", raising=False)
    monkeypatch.setenv("CORTEX_VLM_BASE_URL", "https://generativelanguage.googleapis.com/v1beta/openai")
    monkeypatch.setenv("CORTEX_VLM_API_KEY", "  test-fake-key-123  ")
    monkeypatch.setenv("CORTEX_VLM_MODEL", "gemini-2.5-flash")

    backend = create_vlm_backend()
    assert isinstance(backend, OpenAICompatVLMBackend)
    assert backend.endpoint == "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
    assert backend.model == "gemini-2.5-flash"

    frame = _write_jpeg(workdir / "frame.jpg")
    summary = backend.describe_episodic_moment(frame, "main.py", "testing cloud relay", 0.5)

    assert summary.summary == "Cloud relay inspected the code editor."
    assert captured["url"] == "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
    assert captured["headers"]["authorization"] == "Bearer test-fake-key-123"
    assert captured["headers"]["user-agent"] == "CortexClip/1.0"
    assert captured["payload"]["model"] == "gemini-2.5-flash"


def test_openai_backend_graceful_local_fallback_without_api_key(monkeypatch, workdir):
    captured = {}

    def fake_urlopen(request, timeout=None):
        captured["url"] = request.full_url
        captured["headers"] = {k.lower(): v for k, v in request.header_items()}
        content = json.dumps({
            "summary": "Local llama-server processed the frame.",
            "keywords": ["local", "llama", "frame"],
            "salience_hint": 0.4,
        })
        return _FakeResponse(json.dumps({
            "choices": [{"message": {"content": content}}],
        }).encode("utf-8"))

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    monkeypatch.delenv("CORTEX_VLM_API_KEY", raising=False)
    monkeypatch.delenv("CORTEX_VLM_BASE_URL", raising=False)
    monkeypatch.delenv("CORTEX_VLM_ENDPOINT", raising=False)
    monkeypatch.delenv("CORTEX_VLM_URL", raising=False)
    monkeypatch.delenv("CORTEX_VLM_ALLOW_REMOTE", raising=False)

    backend = create_vlm_backend()
    assert isinstance(backend, OpenAICompatVLMBackend)
    assert backend.endpoint == DEFAULT_ENDPOINT
    assert backend.api_key is None

    frame = _write_jpeg(workdir / "frame.jpg")
    backend.describe_episodic_moment(frame, "Desktop", "")
    assert captured["url"] == "http://127.0.0.1:8080/v1/chat/completions"
    assert "authorization" not in captured["headers"]

    # Remote URL without API key and without ALLOW_REMOTE is still rejected.
    monkeypatch.setenv("CORTEX_VLM_BASE_URL", "https://api.openai.com/v1")
    with pytest.raises(VLMUnavailable):
        create_vlm_backend()


def test_openai_backend_retries_429_and_503_with_exponential_backoff(monkeypatch, workdir):
    sleeps = []
    attempts = {"count": 0}

    def fake_urlopen(request, timeout=None):
        attempts["count"] += 1
        if attempts["count"] == 1:
            raise urllib.error.HTTPError(
                request.full_url, 429, "Too Many Requests", {}, BytesIO(b"rate limited"),
            )
        if attempts["count"] == 2:
            raise urllib.error.HTTPError(
                request.full_url, 503, "Service Unavailable", {}, BytesIO(b"busy"),
            )
        content = json.dumps({
            "summary": "Succeeded after retries.",
            "keywords": ["retry", "backoff", "success"],
            "salience_hint": 0.5,
        })
        return _FakeResponse(json.dumps({
            "choices": [{"message": {"content": content}}],
        }).encode("utf-8"))

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    frame = _write_jpeg(workdir / "frame.jpg")
    backend = OpenAICompatVLMBackend(
        endpoint="http://127.0.0.1:8080/v1",
        max_retries=3,
        retry_backoff=0.5,
        sleep=sleeps.append,
    )

    summary = backend.describe_episodic_moment(frame, "Editor", "")
    assert summary.summary == "Succeeded after retries."
    assert attempts["count"] == 3
    assert sleeps == [0.5, 1.0]


def test_openai_backend_honors_retry_after_and_caps_backoff(monkeypatch, workdir):
    sleeps = []

    def fake_urlopen(request, timeout=None):
        raise urllib.error.HTTPError(
            request.full_url, 429, "Too Many Requests",
            {"Retry-After": "4.5"}, BytesIO(b"slow down"),
        )

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setenv("CORTEX_VLM_MAX_RETRIES", "2")
    frame = _write_jpeg(workdir / "frame.jpg")
    backend = OpenAICompatVLMBackend(
        endpoint="http://127.0.0.1:8080/v1",
        retry_backoff=1.0,
        sleep=sleeps.append,
    )

    with pytest.raises(VLMUnavailable, match="HTTP 429: slow down"):
        backend.describe_episodic_moment(frame, "Editor", "")
    assert sleeps == [4.5, 4.5]


def test_openai_backend_does_not_retry_401_or_exhausted_503(monkeypatch, workdir):
    sleeps = []
    calls = {"count": 0}

    def fail_401(request, timeout=None):
        calls["count"] += 1
        raise urllib.error.HTTPError(
            request.full_url, 401, "Unauthorized", {}, BytesIO(b"bad key"),
        )

    monkeypatch.setattr(urllib.request, "urlopen", fail_401)
    frame = _write_jpeg(workdir / "frame.jpg")
    backend = OpenAICompatVLMBackend(
        endpoint="https://api.openai.com/v1",
        api_key="test-fake-key",
        max_retries=3,
        retry_backoff=1.0,
        sleep=sleeps.append,
    )

    with pytest.raises(VLMUnavailable, match="HTTP 401: bad key"):
        backend.describe_episodic_moment(frame, "Editor", "")
    assert calls["count"] == 1
    assert sleeps == []

    # Exhausting retries on 503 raises VLMUnavailable after max_retries + 1 attempts.
    calls["count"] = 0

    def fail_503(request, timeout=None):
        calls["count"] += 1
        raise urllib.error.HTTPError(
            request.full_url, 503, "Service Unavailable", {}, BytesIO(b"still down"),
        )

    monkeypatch.setattr(urllib.request, "urlopen", fail_503)
    backend2 = OpenAICompatVLMBackend(
        endpoint="http://127.0.0.1:8080/v1",
        max_retries=2,
        retry_backoff=0.25,
        sleep=sleeps.append,
    )
    with pytest.raises(VLMUnavailable, match="HTTP 503: still down"):
        backend2.describe_episodic_moment(frame, "Editor", "")
    assert calls["count"] == 3
    assert sleeps == [0.25, 0.5]


# --- index-session / SQLite writeback ----------------------------------------

def test_index_session_mock_writes_episodic_index(workdir, capsys):
    db_path = _seed_session(workdir, "s1", [
        ("Traceback in main.py", 0.9, False, None, None),
        ("Traceback in main.py", 0.0, True, None, None),
        ("Desktop", 0.0, False, None, None),
    ])

    code = main([
        "--root", str(workdir), "index-session", "s1",
        "--mock-vlm", "--skip-asr",
    ])

    assert code == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["indexed"] == 2
    assert payload["failed"] == 0
    assert payload["remaining"] == 0

    rows = _index_rows(db_path)
    assert len(rows) == 2
    assert {row["event_id"] for row in rows} == {1, 3}  # duplicate row skipped
    assert rows[0]["summary"].startswith("Screen shows")
    assert 3 <= len(json.loads(rows[0]["keywords"])) <= 5
    assert rows[0]["salience_hint"] > rows[1]["salience_hint"]
    assert rows[0]["backend"] == "mock"

    with sqlite3.connect(str(db_path)) as connection:
        assert connection.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"
        raw_keywords = connection.execute(
            f"SELECT keywords FROM {EPISODIC_INDEX_TABLE} ORDER BY event_id LIMIT 1"
        ).fetchone()[0]
    assert isinstance(raw_keywords, str)
    assert 3 <= len(json.loads(raw_keywords)) <= 5


def test_index_session_is_idempotent_and_force_reindexes(workdir, capsys):
    _seed_session(workdir, "s1", [
        ("Editor", 0.2, False, None, None),
        ("Desktop", 0.0, False, None, None),
    ])

    assert main(["--root", str(workdir), "index-session", "s1",
                 "--mock-vlm", "--skip-asr"]) == 0
    first = json.loads(capsys.readouterr().out)
    assert first["indexed"] == 2

    assert main(["--root", str(workdir), "index-session", "s1",
                 "--mock-vlm", "--skip-asr"]) == 0
    second = json.loads(capsys.readouterr().out)
    assert second["indexed"] == 0
    assert second["skipped"] == 2
    assert second["remaining"] == 0

    assert main(["--root", str(workdir), "index-session", "s1",
                 "--mock-vlm", "--skip-asr", "--force"]) == 0
    forced = json.loads(capsys.readouterr().out)
    assert forced["indexed"] == 2


def test_index_session_fuses_aligned_asr_segments(workdir, capsys):
    db_path = _seed_session(workdir, "s1", [
        ("main.py - Visual Studio Code", 0.4, False, "audio/chunk_1.mkv", 1_000),
    ])
    _create_asr_table(db_path, [
        ("audio/chunk_1.mkv", 0, 2_000, "the parser rejects empty input"),
        ("audio/chunk_1.mkv", 8_000, 10_000, "unrelated later speech"),
    ])

    assert main(["--root", str(workdir), "index-session", "s1",
                 "--mock-vlm"]) == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["asr_segments_used"] == 1

    rows = _index_rows(db_path)
    assert len(rows) == 1
    assert rows[0]["asr_text"] == "the parser rejects empty input"
    assert "parser rejects empty input" in rows[0]["summary"]


def test_index_session_skip_asr_leaves_the_transcript_empty(workdir, capsys):
    db_path = _seed_session(workdir, "s1", [
        ("main.py - Visual Studio Code", 0.4, False, "audio/chunk_1.mkv", 1_000),
    ])
    _create_asr_table(db_path, [
        ("audio/chunk_1.mkv", 0, 2_000, "the parser rejects empty input"),
    ])

    assert main(["--root", str(workdir), "index-session", "s1",
                 "--mock-vlm", "--skip-asr"]) == 0
    rows = _index_rows(db_path)
    assert rows[0]["asr_text"] == ""
    assert "parser rejects empty input" not in rows[0]["summary"]


def test_index_session_missing_database_is_a_prerequisite(workdir, capsys):
    code = main(["--root", str(workdir), "index-session", "missing",
                 "--mock-vlm", "--skip-asr"])
    assert code == 2
    assert "memory.db" in capsys.readouterr().err


def test_index_session_missing_frame_is_counted_not_fatal(workdir, capsys):
    db_path = _seed_session(workdir, "s1", [
        ("Editor", 0.3, False, None, None),
    ])
    (workdir / "sessions" / "s1" / "frames" / "frame_000000.jpg").unlink()

    code = main(["--root", str(workdir), "index-session", "s1",
                 "--mock-vlm", "--skip-asr"])

    assert code == 3
    payload = json.loads(capsys.readouterr().out)
    assert payload["failed"] == 1
    assert payload["remaining"] == 1
    assert _index_rows(db_path) == []


def test_index_session_accepts_the_session_id_option(workdir, capsys):
    _seed_session(workdir, "s1", [("Editor", 0.2, False, None, None)])
    code = main(["--root", str(workdir), "index-session",
                 "--session-id", "s1", "--mock-vlm", "--skip-asr"])
    assert code == 0
    assert json.loads(capsys.readouterr().out)["indexed"] == 1


def test_index_session_parser_accepts_positional_and_flag():
    parser = build_parser()
    positional = parser.parse_args(["index-session", "s1", "--mock-vlm"])
    assert positional.session_id == "s1"
    assert positional.mock_vlm is True
    assert positional.max_workers is None
    flagged = parser.parse_args([
        "index-session", "--session-id", "s2", "--skip-asr", "--max-workers", "6",
    ])
    assert flagged.session_id_option == "s2"
    assert flagged.skip_asr is True
    assert flagged.max_workers == 6


def test_index_session_concurrent_execution_preserves_order_and_overlaps(monkeypatch, workdir):
    events = [(f"Window {i}", 0.1 * (i + 1), False, None, None) for i in range(6)]
    db_path = _seed_session(workdir, "s1", events)

    lock = threading.Lock()
    state = {"active": 0, "peak": 0}

    class _ConcurrentBackend:
        name = "concurrent-test"
        model = "test-model"

        def describe_episodic_moment(
            self, frame_path, window_title, asr_transcript="", frame_diff_score=0.0,
        ):
            with lock:
                state["active"] += 1
                state["peak"] = max(state["peak"], state["active"])
            try:
                time.sleep(0.05)
                return EpisodicSummary(
                    summary=f"Described {window_title}",
                    keywords=["alpha", "beta", "gamma"],
                    salience_hint=0.5,
                )
            finally:
                with lock:
                    state["active"] -= 1

    result = index_session(
        workdir, "s1", _ConcurrentBackend(), skip_asr=True, max_workers=4,
    )
    assert result.ok
    assert result.indexed == 6
    assert state["peak"] >= 2

    rows = _index_rows(db_path)
    assert [row["window_title"] for row in rows] == [f"Window {i}" for i in range(6)]
    assert [row["summary"] for row in rows] == [f"Described Window {i}" for i in range(6)]

    # Also verify CORTEX_VLM_CONCURRENCY env var drives concurrency.
    monkeypatch.setenv("CORTEX_VLM_CONCURRENCY", "3")
    state["active"] = 0
    state["peak"] = 0
    result_env = index_session(
        workdir, "s1", _ConcurrentBackend(), skip_asr=True, force=True,
    )
    assert result_env.indexed == 6
    assert state["peak"] >= 2


def test_index_session_concurrent_isolates_item_errors_and_propagates_unavailable(workdir):
    db_path = _seed_session(workdir, "s1", [
        ("Ok zero", 0.2, False, None, None),
        ("Bad one", 0.2, False, None, None),
        ("Ok two", 0.2, False, None, None),
        ("Bad three", 0.2, False, None, None),
    ])

    class _PartialFailBackend:
        name = "partial"
        model = "test-model"

        def describe_episodic_moment(
            self, frame_path, window_title, asr_transcript="", frame_diff_score=0.0,
        ):
            if window_title == "Bad one":
                raise VLMResponseError("malformed JSON")
            if window_title == "Bad three":
                raise RuntimeError("decode boom")
            return EpisodicSummary(
                summary=f"Described {window_title}",
                keywords=["one", "two", "three"],
                salience_hint=0.4,
            )

    result = index_session(
        workdir, "s1", _PartialFailBackend(), skip_asr=True, max_workers=4,
    )
    assert not result.ok
    assert result.indexed == 2
    assert result.failed == 2
    assert result.remaining == 2
    assert result.errors == [
        "event 2: malformed JSON",
        "event 4: RuntimeError: decode boom",
    ]
    rows = _index_rows(db_path)
    assert [row["window_title"] for row in rows] == ["Ok zero", "Ok two"]

    class _UnavailableBackend:
        name = "down"
        model = "test-model"

        def describe_episodic_moment(
            self, frame_path, window_title, asr_transcript="", frame_diff_score=0.0,
        ):
            raise VLMUnavailable("endpoint down")

    with pytest.raises(VLMUnavailable, match="endpoint down"):
        index_session(
            workdir, "s1", _UnavailableBackend(), skip_asr=True, force=True, max_workers=4,
        )


def test_capture_then_index_session_loop(workdir, capsys):
    clock = FakeClock()
    summary = run_capture(
        workdir,
        "s1",
        duration=3.0,
        interval=1.0,
        audio=False,
        grabber=FakeGrabber([_solid(0), _solid(255), _solid(0)]),
        window_provider=_window("Traceback in main.py"),
        clock=clock.time,
        monotonic=clock.monotonic,
        sleep=clock.sleep,
    )
    assert summary.keyframes >= 1

    code = main(["--root", str(workdir), "index-session", "s1",
                 "--mock-vlm", "--skip-asr"])

    assert code == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["indexed"] == summary.keyframes
    rows = read_episodic_index(workdir, "s1")
    assert len(rows) == summary.keyframes
    assert all(isinstance(row["keywords"], list) for row in rows)
    assert all(3 <= len(row["keywords"]) <= 5 for row in rows)


# --- CUDA exit-code contract -------------------------------------------------

class _FakeCuda:
    @staticmethod
    def is_available() -> bool:
        return False

    @staticmethod
    def device_count() -> int:
        return 0


def _install_cpu_only_torch(monkeypatch):
    fake_torch = types.SimpleNamespace(cuda=_FakeCuda())
    monkeypatch.setitem(sys.modules, "torch", fake_torch)


def test_ensure_device_available_never_falls_back(monkeypatch):
    _install_cpu_only_torch(monkeypatch)
    assert ensure_device_available("cpu") == "cpu"
    assert ensure_device_available(None) is None
    with pytest.raises(ASRDeviceUnavailable) as excinfo:
        ensure_device_available("cuda")
    message = str(excinfo.value)
    assert "CUDA" in message
    assert "not available" in message
    assert "no silent fallback" in message


def test_transcribe_cuda_unavailable_exits_4(monkeypatch, workdir, capsys):
    _install_cpu_only_torch(monkeypatch)
    code = main([
        "--root", str(workdir), "transcribe", "--session-id", "s1",
        "--backend", "qwen3-asr", "--asr-device", "cuda",
    ])
    assert code == 4
    error = capsys.readouterr().err
    assert "CUDA" in error
    assert "not available" in error


def test_run_pipeline_cuda_unavailable_exits_4(monkeypatch, workdir):
    _install_cpu_only_torch(monkeypatch)
    # The transcribe stage needs an existing ranges artifact to be planned; it
    # must not need candidates or audio because the device check comes first.
    processed = processed_dir(workdir, "s1")
    processed.mkdir(parents=True, exist_ok=True)
    (processed / "asr_ranges.json").write_text(json.dumps({
        "session_id": "s1",
        "range_count": 1,
        "ranges": [{"id": "r0000", "start": 0.0, "end": 1.0}],
    }), encoding="utf-8")

    result = run_pipeline(
        workdir, "s1",
        from_stage="asr-transcribe", to_stage="asr-transcribe",
        asr_backend="qwen3-asr", asr_device="cuda",
    )

    assert result["exit_code"] == 4
    assert result["stages"][0]["error_class"] == "ASRDeviceUnavailable"
