"""Offline CPU and OpenAI-compatible backends for captured audio files."""

from __future__ import annotations

import base64
import importlib.util
import json
import math
import os
import re
import shutil
import subprocess
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

from ..privacy_mode import is_global_privacy_enabled, local_privacy_endpoint, local_privacy_model
from ..storage.fsutil import scratch_directory
from ..vlm.local_vlm import (
    API_KEY_ENV_VAR,
    DEFAULT_MAX_RETRIES,
    DEFAULT_RETRY_BACKOFF_SECONDS,
    ENDPOINT_ENV_VARS,
    MAX_RETRY_BACKOFF_SECONDS,
    MODEL_ENV_VAR,
    SERVER_MODEL_ENV_VAR,
    VLMResponseError,
    VLMUnavailable,
    _extract_openai_content,
    normalize_endpoint,
)
from .backend import ASRBackend, AudioRef, FakeASRBackend
from .device import ASRDeviceUnavailable
from .qwen_backend import Qwen3ASRBackend

_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _normalize(raw: dict) -> list:
    return [{"start": row["begin_ms"] / 1000, "end": row["end_ms"] / 1000,
             "text": row["text"], "language": row.get("language", "")}
            for row in raw["segments"]]


def _audio_wav(audio: AudioRef, wav: Path, ffmpeg: str):
    subprocess.run([
        ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error",
        "-ss", str(audio.start), "-i", audio.source, "-t", str(audio.end - audio.start),
        "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(wav),
    ], check=True, capture_output=True, timeout=60, creationflags=_NO_WINDOW)


class WhisperASRBackend(ASRBackend):
    """Whisper.cpp through FFmpeg's whisper filter, using the CPU."""

    name = "whisper-cpu"

    def __init__(self, model: str | None = None, *, ffmpeg: str = "ffmpeg"):
        self.model = Path(model or os.environ.get("CORTEX_ASR_MODEL", "")).resolve()
        self.ffmpeg = shutil.which(ffmpeg)
        if not self.model.is_file() or not self.ffmpeg:
            raise ASRDeviceUnavailable(
                "Whisper CPU requires a GGML model (--model or CORTEX_ASR_MODEL) "
                "and FFmpeg built with the whisper filter."
            )

    def transcribe(self, audio: AudioRef) -> dict:
        with scratch_directory(Path(audio.source).parent, ".whisper-") as folder:
            try:
                # A relative filter filename avoids FFmpeg's Windows drive-letter escaping.
                os.link(self.model, folder / "model.bin")
            except OSError:
                shutil.copyfile(self.model, folder / "model.bin")
            proc = subprocess.run([
                self.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
                "-ss", str(audio.start), "-i", audio.source, "-t", str(audio.end - audio.start),
                "-af", "whisper=model=model.bin:use_gpu=false:queue=30:format=json:destination=asr.jsonl",
                "-f", "null", "-",
            ], cwd=folder, capture_output=True, text=True, encoding="utf-8", errors="replace",
                timeout=180, creationflags=_NO_WINDOW)
            if proc.returncode:
                raise RuntimeError(proc.stderr.strip())
            output = folder / "asr.jsonl"
            segments = []
            if output.is_file():
                for line in output.read_text(encoding="utf-8").splitlines():
                    row = json.loads(line)
                    value = row["text"].strip()
                    if value and not re.fullmatch(r"[\[\(【].+[\]\)】]", value):
                        segments.append({"begin_ms": row["start"], "end_ms": row["end"],
                                         "text": value, "language": row.get("language", "")})
        return {"segments": segments}

    normalize = staticmethod(_normalize)


class OpenAICompatASRBackend(ASRBackend):
    """POST a complete audio chunk to /v1/audio/transcriptions."""

    name = "openai-compat-asr"

    def __init__(self, model: str | None = None, *, endpoint: str | None = None,
                 ffmpeg: str = "ffmpeg"):
        if is_global_privacy_enabled():
            self.api_key = None
            base = local_privacy_endpoint()
        else:
            base = (endpoint or os.environ.get("CORTEX_ASR_ENDPOINT") or
                    "http://127.0.0.1:8080/v1").rstrip("/")
            base = base.removesuffix("/audio/transcriptions")
            self.api_key = (os.environ.get("CORTEX_ASR_API_KEY") or "").strip() or None
        try:
            self.endpoint = (
                normalize_endpoint(base, allow_remote=False if is_global_privacy_enabled() else bool(self.api_key)).removesuffix("/chat/completions")
                + "/audio/transcriptions"
            )
        except (VLMUnavailable, ValueError) as exc:
            raise ASRDeviceUnavailable(str(exc)) from exc
        self.model = (
            local_privacy_model() if is_global_privacy_enabled()
            else (model or os.environ.get("CORTEX_ASR_SERVER_MODEL") or "whisper-1")
        )
        self.ffmpeg = ffmpeg

    def transcribe(self, audio: AudioRef) -> dict:
        media = Path(audio.source)
        if media.suffix.lower() == ".wav" and audio.start == 0:
            data = media.read_bytes()
        else:
            with scratch_directory(media.parent, ".asr-upload-") as folder:
                wav = folder / "capture.wav"
                _audio_wav(audio, wav, self.ffmpeg)
                data = wav.read_bytes()
        boundary = uuid.uuid4().hex
        body = bytearray()
        for key, value in (("model", self.model), ("response_format", "verbose_json")):
            body.extend(f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode())
        body.extend(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\n'
                    "Content-Type: audio/wav\r\n\r\n".encode())
        body.extend(data)
        body.extend(f"\r\n--{boundary}--\r\n".encode())
        headers = {"Content-Type": f"multipart/form-data; boundary={boundary}"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        request = urllib.request.Request(self.endpoint, bytes(body), headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=180) as response:
                payload = json.load(response)
        except urllib.error.URLError as exc:
            raise ASRDeviceUnavailable(f"OpenAI-compatible ASR unavailable at {self.endpoint}: {exc}") from exc
        if not isinstance(payload, dict):
            raise ValueError("ASR endpoint returned an invalid transcription")
        segments = payload.get("segments")
        if segments is None and payload.get("text"):
            segments = [{"start": 0, "end": audio.end - audio.start, "text": payload["text"]}]
        return {"language": payload.get("language"), "segments": [
            {"begin_ms": round(float(row["start"]) * 1000),
             "end_ms": round(float(row["end"]) * 1000), "text": row["text"]}
            for row in segments or []
        ]}

    normalize = staticmethod(_normalize)


def _read_wav_bytes(audio: AudioRef, ffmpeg: str) -> bytes:
    media = Path(audio.source)
    if media.suffix.lower() == ".wav" and audio.start == 0:
        return media.read_bytes()
    with scratch_directory(media.parent, ".asr-upload-") as folder:
        wav = folder / "capture.wav"
        _audio_wav(audio, wav, ffmpeg)
        return wav.read_bytes()


def _parse_chat_transcription(raw_text: str, duration_s: float) -> dict:
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.IGNORECASE | re.DOTALL).strip()
    duration_ms = max(100, round(duration_s * 1000))
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError:
        parsed = None

    if isinstance(parsed, dict):
        language = str(parsed.get("language") or "").strip() or None
        raw_segments = parsed.get("segments")
        if isinstance(raw_segments, list):
            segments = []
            for row in raw_segments:
                if not isinstance(row, dict):
                    continue
                text = str(row.get("text") or "").strip()
                if not text:
                    continue
                try:
                    begin_ms = max(0, min(duration_ms, round(float(row.get("start", 0.0)) * 1000)))
                    end_ms = max(begin_ms, min(duration_ms, round(float(row.get("end", duration_s)) * 1000)))
                except (TypeError, ValueError):
                    begin_ms, end_ms = 0, duration_ms
                segments.append({"begin_ms": begin_ms, "end_ms": end_ms, "text": text})
            return {"language": language, "segments": segments}
        text = str(parsed.get("text") or "").strip()
        if text:
            return {"language": language, "segments": [{"begin_ms": 0, "end_ms": duration_ms, "text": text}]}
        return {"language": language, "segments": []}

    if cleaned and not re.fullmatch(r"(?:\[?\s*(?:silence|no speech|无语音|静音)\s*\]?)", cleaned, re.IGNORECASE):
        return {"language": None, "segments": [{"begin_ms": 0, "end_ms": duration_ms, "text": cleaned}]}
    return {"language": None, "segments": []}


class GeminiChatASRBackend(ASRBackend):
    """Transcribe captured audio via an OpenAI-compatible multimodal chat endpoint."""

    name = "gemini-chat-asr"

    def __init__(
        self,
        model: str | None = None,
        *,
        endpoint: str | None = None,
        api_key: str | None = None,
        ffmpeg: str = "ffmpeg",
        timeout: float = 120.0,
        max_retries: int = DEFAULT_MAX_RETRIES,
        retry_backoff: float = DEFAULT_RETRY_BACKOFF_SECONDS,
        sleep=time.sleep,
    ):
        if is_global_privacy_enabled():
            self.api_key = None
            try:
                self.endpoint = normalize_endpoint(local_privacy_endpoint(), allow_remote=False)
            except (VLMUnavailable, ValueError) as exc:
                raise ASRDeviceUnavailable(str(exc)) from exc
            self.model = local_privacy_model()
            self._use_input_audio = True
        else:
            raw_key = api_key if api_key is not None else (
                os.environ.get("CORTEX_ASR_API_KEY") or os.environ.get(API_KEY_ENV_VAR)
            )
            self.api_key = (raw_key or "").strip() or None

            base = (endpoint or "").strip()
            if not base:
                for env_name in ("CORTEX_ASR_ENDPOINT", "CORTEX_ASR_BASE_URL", *ENDPOINT_ENV_VARS):
                    candidate = (os.environ.get(env_name) or "").strip()
                    if candidate:
                        base = candidate
                        break
            try:
                self.endpoint = normalize_endpoint(base or "http://127.0.0.1:8080/v1", allow_remote=bool(self.api_key))
            except VLMUnavailable as exc:
                raise ASRDeviceUnavailable(str(exc)) from exc

            resolved_model = ""
            for candidate in (
                model,
                os.environ.get("CORTEX_ASR_SERVER_MODEL"),
                os.environ.get("CORTEX_ASR_MODEL"),
                os.environ.get(SERVER_MODEL_ENV_VAR),
                os.environ.get(MODEL_ENV_VAR),
            ):
                text = str(candidate or "").strip()
                if text:
                    resolved_model = text
                    break
            self.model = resolved_model or "gemini-4-hydrogen"
            self._use_input_audio = False
        self.ffmpeg = ffmpeg
        self.timeout = max(1e-3, float(timeout))
        self.max_retries = max(0, int(max_retries))
        self.retry_backoff = max(0.0, float(retry_backoff))
        self._sleep = sleep

    def transcribe(self, audio: AudioRef) -> dict:
        data = _read_wav_bytes(audio, self.ffmpeg)
        duration_s = max(0.1, float(audio.end) - float(audio.start))
        prompt = (
            "Transcribe all spoken speech in this audio clip accurately in its original language. "
            "Return strict JSON only (no markdown explanation): "
            '{"language":"zh","segments":[{"start":0.0,"end":'
            f"{duration_s:.2f}"
            ',"text":"..."}]}. '
            'If there is only silence or non-speech noise, return {"language":"","segments":[]}.'
        )
        audio_b64 = base64.b64encode(data).decode("ascii")
        audio_part = (
            {"type": "input_audio", "input_audio": {"data": audio_b64, "format": "wav"}}
            if self._use_input_audio
            else {"type": "image_url", "image_url": {"url": f"data:audio/wav;base64,{audio_b64}"}}
        )
        payload = {
            "model": self.model,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        audio_part,
                    ],
                }
            ],
            "temperature": 0.0,
            "max_tokens": 2048,
        }
        headers = {
            "Content-Type": "application/json",
            "User-Agent": "CortexClip/1.0",
        }
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        request = urllib.request.Request(
            self.endpoint,
            json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers,
            method="POST",
        )
        response = None
        for attempt in range(self.max_retries + 1):
            try:
                response = urllib.request.urlopen(request, timeout=self.timeout)
                break
            except urllib.error.HTTPError as exc:
                if (exc.code == 429 or 500 <= exc.code < 600) and attempt < self.max_retries:
                    delay = min(MAX_RETRY_BACKOFF_SECONDS, self.retry_backoff * (2 ** attempt))
                    retry_after_raw = exc.headers.get("Retry-After") if exc.headers is not None else None
                    if retry_after_raw is not None:
                        try:
                            retry_after = float(str(retry_after_raw).strip())
                        except (TypeError, ValueError):
                            retry_after = 0.0
                        if math.isfinite(retry_after) and retry_after > 0:
                            delay = min(MAX_RETRY_BACKOFF_SECONDS, max(delay, retry_after))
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
                    detail = exc.read().decode("utf-8", "replace")[:300]
                except Exception:  # noqa: BLE001
                    pass
                finally:
                    close_exc = getattr(exc, "close", None)
                    if callable(close_exc):
                        try:
                            close_exc()
                        except Exception:  # noqa: BLE001
                            pass
                suffix = f": {detail}" if detail else ""
                raise ASRDeviceUnavailable(
                    f"Gemini chat ASR returned HTTP {exc.code} at {self.endpoint}{suffix}"
                ) from exc
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                raise ASRDeviceUnavailable(f"Gemini chat ASR unavailable at {self.endpoint}: {exc}") from exc

        try:
            body = json.load(response)
        except (ValueError, UnicodeDecodeError) as exc:
            raise ValueError("Gemini chat ASR returned invalid JSON") from exc
        finally:
            close_resp = getattr(response, "close", None)
            if callable(close_resp):
                try:
                    close_resp()
                except Exception:  # noqa: BLE001
                    pass

        try:
            content = _extract_openai_content(body)
        except VLMResponseError as exc:
            raise ValueError(str(exc)) from exc
        return _parse_chat_transcription(content, duration_s)

    normalize = staticmethod(_normalize)


class CaptureQwenBackend(Qwen3ASRBackend):
    """Decode capture's source container to the PCM input Qwen expects."""

    def __init__(self, root: Path, session_id: str, model: str | None, *, ffmpeg: str):
        if any(importlib.util.find_spec(package) is None
               for package in ("torch", "transformers", "numpy")):
            raise ASRDeviceUnavailable("Qwen3-ASR needs torch, transformers and numpy. Use the offline Whisper backend without torch.")
        super().__init__(root, session_id, model=model, device="cpu")
        self.ffmpeg = ffmpeg

    def transcribe(self, audio: AudioRef) -> dict:
        with scratch_directory(Path(audio.source).parent, ".qwen-") as folder:
            wav = folder / "capture.wav"
            _audio_wav(audio, wav, self.ffmpeg)
            return self.transcribe_wav(wav, audio)


_ASR_DISABLED_VALUES = {"off", "none", "false", "0", "disabled"}


def configured_capture_asr_backend() -> str | None:
    explicit = os.environ.get("CORTEX_ASR_BACKEND")
    if explicit is not None:
        cleaned = explicit.strip()
        if not cleaned or cleaned.lower() in _ASR_DISABLED_VALUES:
            return None
        return cleaned
    return "whisper" if (os.environ.get("CORTEX_ASR_MODEL") or "").strip() else None


def create_capture_asr_backend(name: str, root: Path, session_id: str, *,
                               model: str | None = None, endpoint: str | None = None,
                               ffmpeg: str = "ffmpeg"):
    if name == "fake":
        return FakeASRBackend()
    if name == "whisper":
        return WhisperASRBackend(model, ffmpeg=ffmpeg)
    if name == "openai":
        return OpenAICompatASRBackend(model, endpoint=endpoint, ffmpeg=ffmpeg)
    if name in {"gemini", "gemini-audio", "chat-audio"}:
        return GeminiChatASRBackend(model, endpoint=endpoint, ffmpeg=ffmpeg)
    if name == "qwen3":
        return CaptureQwenBackend(root, session_id, model, ffmpeg=ffmpeg)
    raise ValueError(f"unknown capture ASR backend: {name}")
