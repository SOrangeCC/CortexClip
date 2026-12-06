"""Preflight checks for local capture, inference, and the HTTP service."""

from __future__ import annotations

import importlib.util
import ipaddress
import json
import os
import platform
import shutil
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from .asr.capture_backends import GeminiChatASRBackend, OpenAICompatASRBackend, configured_capture_asr_backend
from .asr.device import ASRDeviceUnavailable
from .capture.audio_recorder import AudioInputSpec, build_segment_args, resolve_input_specs
from .capture.screen_sampler import MssGrabber, ensure_screen_backend
from .privacy_mode import get_privacy_manager
from .vlm.local_vlm import (
    configured_vlm_backend,
    OpenAICompatVLMBackend,
    TransformersVLMBackend,
    VLMUnavailable,
    create_vlm_backend,
    ensure_vlm_device_available,
)

_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _check(status: str, message: str, **details) -> dict:
    return {"status": status, "message": message, **details}


def _missing_packages(*names: str) -> list[str]:
    return [name for name in names if importlib.util.find_spec(name) is None]


def _run(args: list[str], *, timeout: float = 3.0) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, stdin=subprocess.DEVNULL,
                          timeout=timeout, creationflags=_NO_WINDOW)


def _tool(tool: str) -> tuple[dict, str | None]:
    variable = f"CORTEX_{tool.upper()}"
    path = shutil.which(os.environ.get(variable, tool))
    if not path:
        return _check("unavailable", f"Add {tool} to PATH or set {variable}."), None
    try:
        output = _run([path, "-version"])
        if output.returncode == 0 and output.stdout:
            version = output.stdout.decode("utf-8", "replace").splitlines()[0]
            return _check("ready", version, path=path), path
    except (OSError, subprocess.SubprocessError):
        pass
    return _check("unavailable", f"{tool} is installed but failed to start.", path=path), None


def _screen(probe: bool, monitor: int) -> dict:
    try:
        ensure_screen_backend()
        if probe:
            image = MssGrabber().grab(monitor)
            try:
                width, height = image.size
            finally:
                image.close()
            return _check("ready", "Captured one frame in memory.", width=width, height=height)
    except Exception as exc:
        return _check("unavailable", f"Screen capture failed: {exc}")
    return _check("configured", "Capture packages available; use --probe to check desktop access.")


def _probe_audio(specs: list[AudioInputSpec], ffmpeg: str) -> AudioInputSpec | None:
    deadline = time.monotonic() + 8
    for spec in specs:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        args = build_segment_args(spec, Path("pipe:1"), 0.4, fmt="wav", ffmpeg=ffmpeg)
        try:
            result = _run([args[0], "-nostdin", *args[1:]], timeout=min(3, remaining))
        except (OSError, subprocess.SubprocessError):
            continue
        if result.returncode == 0 and result.stdout.startswith(b"RIFF") and len(result.stdout) > 128:
            return spec
    return None


def _audio(ffmpeg: str | None, probe: bool) -> dict:
    if not ffmpeg:
        return _check("unavailable", "Screen-only capture is available when FFmpeg is missing.", devices=[])
    if platform.system() != "Windows":
        return _check("unavailable", "System audio capture requires Windows DirectShow.", devices=[])
    specs = resolve_input_specs(ffmpeg)
    devices = [{"source": spec.name, "name": spec.device} for spec in specs]
    if not specs:
        return _check("unavailable", "No DirectShow device detected; capture falls back to screen only.", devices=[])
    active = _probe_audio(specs, ffmpeg) if probe else specs[0]
    if active is None:
        return _check("unavailable", "DirectShow found inputs but none produced audio.", devices=devices)
    if active.name == "microphone":
        message = "Microphone input opened; system playback needs loopback." if probe else (
            "Microphone is the first detected input; system playback needs loopback."
        )
        status = "degraded"
    else:
        message = "Audio input opened in memory." if probe else "System loopback input detected."
        status = "ready" if probe else "configured"
    return _check(status, message, source=active.name, device=active.device,
                  devices=devices, verified=probe)


def _whisper(ffmpeg: str | None, model: str) -> dict:
    if not ffmpeg:
        return _check("unavailable", "Whisper CPU needs FFmpeg with the whisper filter.")
    try:
        with Path(model).open("rb") as stream:
            magic = stream.read(4)
    except OSError:
        magic = b""
    if magic != b"lmgg":
        return _check("unavailable", "Set CORTEX_ASR_MODEL to a readable whisper.cpp GGML model.")
    try:
        filters = _run([ffmpeg, "-hide_banner", "-filters"])
        available = filters.returncode == 0 and any(
            b"whisper" in line.split()[:2] for line in filters.stdout.splitlines()
        )
    except (OSError, subprocess.SubprocessError):
        available = False
    if not available:
        return _check("unavailable", "The selected FFmpeg build has no whisper filter.")
    return _check("configured", "Whisper filter and a local GGML model are available.", backend="whisper")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _model_endpoint(endpoint: str, model: str, key: str | None, probe: bool) -> dict:
    parsed = urllib.parse.urlsplit(endpoint)
    host = parsed.hostname or ""
    try:
        loopback = ipaddress.ip_address(host).is_loopback
    except ValueError:
        loopback = host.lower() == "localhost"
    if not probe or not loopback:
        message = ("OpenAI-compatible endpoint configured; use --probe to check the model list."
                   if loopback else "Remote endpoint configured. Diagnostics only contact loopback endpoints.")
        return _check("configured", message, model=model)
    base = parsed.path.removesuffix("/chat/completions").removesuffix("/audio/transcriptions")
    url = urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, base + "/models", "", ""))
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())
    try:
        with opener.open(urllib.request.Request(url, headers=headers), timeout=2) as response:
            payload = json.loads(response.read(256 * 1024))
    except urllib.error.HTTPError as exc:
        status = "unavailable" if exc.code in (401, 403) else "degraded"
        return _check(status, f"The local server returned HTTP {exc.code} for the model list.", model=model)
    except (OSError, ValueError):
        return _check("unavailable", "Could not read the local server's model list.", model=model)
    entries = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(entries, list) or not any(isinstance(row, dict) and row.get("id") == model
                                                for row in entries):
        return _check("degraded", "Server responded but did not list the configured model.", model=model)
    return _check("ready", "Configured model is listed by the local server.", model=model)


def _asr(ffmpeg: str | None, ffprobe: str | None, probe: bool) -> dict:
    model = os.environ.get("CORTEX_ASR_MODEL", "")
    mode = configured_capture_asr_backend()
    if not mode:
        return _check("degraded", "Speech recognition is optional and disabled by default; enable ASR in UI or set CORTEX_ASR_BACKEND.")
    if mode == "fake":
        return _check("degraded", "The fake ASR backend produces test text.", backend=mode)
    if mode == "whisper":
        return (_whisper(ffmpeg, model) if ffprobe else
                _check("unavailable", "Whisper capture indexing also needs ffprobe for MKV audio."))
    if mode == "qwen3":
        missing = _missing_packages("torch", "transformers", "numpy")
        if missing or not (ffmpeg and ffprobe):
            return _check("unavailable", "Qwen3-ASR needs .[asr], FFmpeg and ffprobe.", missing=missing)
        return _check("configured", "Qwen3-ASR packages are available; the checkpoint has not been loaded.",
                      backend=mode)
    if mode == "openai":
        if not (ffmpeg and ffprobe):
            return _check("unavailable", "OpenAI-compatible capture ASR needs FFmpeg and ffprobe for MKV audio.")
        try:
            backend = OpenAICompatASRBackend(ffmpeg=ffmpeg)
        except (ASRDeviceUnavailable, ValueError):
            return _check("unavailable", "Check CORTEX_ASR_ENDPOINT and its remote access setting.")
        return _model_endpoint(backend.endpoint, backend.model, backend.api_key, probe)
    if mode in {"gemini", "gemini-audio", "chat-audio"}:
        if not (ffmpeg and ffprobe):
            return _check("unavailable", "Gemini capture ASR needs FFmpeg and ffprobe for MKV audio.")
        try:
            backend = GeminiChatASRBackend(ffmpeg=ffmpeg)
        except (ASRDeviceUnavailable, ValueError):
            return _check("unavailable", "Check CORTEX_ASR_ENDPOINT / CORTEX_VLM_BASE_URL and API key settings.")
        return _model_endpoint(backend.endpoint, backend.model, backend.api_key, probe)
    return _check("unavailable", "Set CORTEX_ASR_BACKEND to whisper, openai, gemini, qwen3, or fake.")


def _vlm(probe: bool) -> dict:
    mode = configured_vlm_backend()
    if not mode:
        return _check("degraded", "Vision uses mock summaries until a local model is configured.")
    try:
        # Avoid loading the checkpoint or changing process-wide Hugging Face settings.
        backend = create_vlm_backend(backend=mode, offline=False, device="cpu")
        if isinstance(backend, OpenAICompatVLMBackend):
            return _model_endpoint(backend.endpoint, backend.model, backend.api_key, probe)
        if isinstance(backend, TransformersVLMBackend):
            missing = _missing_packages("torch", "transformers", "PIL")
            if missing:
                return _check("unavailable", "Install .[vlm] for the Transformers backend.", missing=missing)
            if probe:
                ensure_vlm_device_available(os.environ.get("CORTEX_VLM_DEVICE"))
            return _check("configured", "Transformers packages are available; the checkpoint has not been loaded.",
                          model=backend.model)
    except (VLMUnavailable, ValueError):
        return _check("unavailable", "Check the configured VLM backend, endpoint, model and device.")
    return _check("degraded", "The mock VLM backend generates summaries without a vision model.")


def diagnose(*, probe: bool = False, monitor: int = 1) -> dict:
    """Gather a preflight report; an explicit probe tests local hardware in memory."""
    ffmpeg_check, ffmpeg = _tool("ffmpeg")
    ffprobe_check, ffprobe = _tool("ffprobe")
    api_missing = _missing_packages("fastapi", "uvicorn")
    checks = {
        "api": (_check("unavailable", "Install .[api] for the Live service.", missing=api_missing)
                if api_missing else _check("ready", "FastAPI and Uvicorn packages are available.")),
        "ffmpeg": ffmpeg_check,
        "ffprobe": ffprobe_check,
        "screen": _screen(probe, monitor),
        "audio": _audio(ffmpeg, probe),
        "asr": _asr(ffmpeg, ffprobe, probe),
        "vlm": _vlm(probe),
    }
    if any(checks[name]["status"] == "unavailable" for name in ("screen", "api")):
        status = "unavailable"
    elif any(check["status"] in {"unavailable", "degraded"} for check in checks.values()):
        status = "degraded"
    elif any(check["status"] == "configured" for check in checks.values()) and not probe:
        status = "configured"
    else:
        status = "ready"
    return {"status": status, "platform": platform.platform(), "python": platform.python_version(),
            "probed": probe, "checks": checks, "privacy_mode": get_privacy_manager().status()}
