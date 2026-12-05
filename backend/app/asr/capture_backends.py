"""Offline CPU and OpenAI-compatible backends for captured audio files."""

from __future__ import annotations

import importlib.util
import json
import os
import re
import shutil
import subprocess
import urllib.error
import urllib.request
import uuid
from pathlib import Path

from ..storage.fsutil import scratch_directory
from ..vlm.local_vlm import VLMUnavailable, normalize_endpoint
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
        base = (endpoint or os.environ.get("CORTEX_ASR_ENDPOINT") or
                "http://127.0.0.1:8080/v1").rstrip("/")
        base = base.removesuffix("/audio/transcriptions")
        try:
            self.endpoint = normalize_endpoint(base).removesuffix("/chat/completions") + "/audio/transcriptions"
        except VLMUnavailable as exc:
            raise ASRDeviceUnavailable(str(exc)) from exc
        self.model = model or os.environ.get("CORTEX_ASR_SERVER_MODEL") or "whisper-1"
        self.api_key = os.environ.get("CORTEX_ASR_API_KEY")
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


def configured_capture_asr_backend() -> str | None:
    return os.environ.get("CORTEX_ASR_BACKEND") or (
        "whisper" if os.environ.get("CORTEX_ASR_MODEL") else None
    )


def create_capture_asr_backend(name: str, root: Path, session_id: str, *,
                               model: str | None = None, endpoint: str | None = None,
                               ffmpeg: str = "ffmpeg"):
    if name == "fake":
        return FakeASRBackend()
    if name == "whisper":
        return WhisperASRBackend(model, ffmpeg=ffmpeg)
    if name == "openai":
        return OpenAICompatASRBackend(model, endpoint=endpoint, ffmpeg=ffmpeg)
    if name == "qwen3":
        return CaptureQwenBackend(root, session_id, model, ffmpeg=ffmpeg)
    raise ValueError(f"unknown capture ASR backend: {name}")
