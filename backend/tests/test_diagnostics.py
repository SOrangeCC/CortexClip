"""Local preflight behavior with no hardware, processes or network."""

import json
import subprocess
from types import SimpleNamespace

from app import diagnostics
from app.capture.audio_recorder import AudioInputSpec
from app.cli.main import main


def test_doctor_reports_usable_microphone_fallback(tmp_path, monkeypatch, capsys):
    model = tmp_path / "whisper.bin"
    model.write_bytes(b"lmgg")
    monkeypatch.setenv("CORTEX_ASR_MODEL", str(model))
    monkeypatch.setenv("CORTEX_ASR_BACKEND", "whisper")
    monkeypatch.setenv("CORTEX_VLM_BACKEND", "mock")
    monkeypatch.setenv("CORTEX_FFMPEG", "custom-ffmpeg")
    monkeypatch.setattr(diagnostics.shutil, "which", lambda binary: binary)
    monkeypatch.setattr(diagnostics, "_missing_packages", lambda *names: [])
    monkeypatch.setattr(diagnostics.platform, "system", lambda: "Windows")
    monkeypatch.setattr(diagnostics, "ensure_screen_backend", lambda: None)
    image = SimpleNamespace(size=(1200, 800), close=lambda: None)
    monkeypatch.setattr(diagnostics, "MssGrabber",
                        lambda: SimpleNamespace(grab=lambda monitor: image))
    monkeypatch.setattr(diagnostics, "resolve_input_specs", lambda binary: [
        AudioInputSpec("system-loopback", device="Loopback"),
        AudioInputSpec("microphone", device="Microphone"),
    ])

    def run(args, **kwargs):
        if "-version" in args:
            stdout = b"version 9\n"
        elif "-filters" in args:
            stdout = b" .. whisper A->A With whisper.cpp\n"
        elif "audio=Loopback" in args:
            raise subprocess.TimeoutExpired(args, kwargs["timeout"])
        else:
            assert "audio=Microphone" in args and args[-1] == "pipe:1"
            stdout = b"RIFF" + bytes(200)
        return subprocess.CompletedProcess(args, 0, stdout=stdout)

    monkeypatch.setattr(diagnostics, "_run", run)
    assert main(["doctor", "--probe"]) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["status"] == "degraded"
    assert result["checks"]["ffmpeg"]["path"] == "custom-ffmpeg"
    assert result["checks"]["audio"]["verified"] is True
    assert result["checks"]["audio"]["source"] == "microphone"
    assert result["checks"]["screen"]["width"] == 1200
    assert result["checks"]["asr"]["status"] == "configured"


def test_doctor_probes_only_loopback_model_lists(monkeypatch):
    calls = []

    class LocalResponse:
        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def read(self, _):
            return b'{"data": [{"id": "vision-model"}]}'

    def open_request(request, *, timeout):
        calls.append((request.get_full_url(), request.get_method(), request.data, timeout))
        return LocalResponse()

    monkeypatch.setattr(diagnostics.urllib.request, "build_opener",
                        lambda *handlers: SimpleNamespace(open=open_request))
    local = "http://127.0.0.1:11434/v1/chat/completions"
    assert diagnostics._model_endpoint(local, "vision-model", None, False)["status"] == "configured"
    assert diagnostics._model_endpoint(local, "vision-model", None, True)["status"] == "ready"
    assert diagnostics._model_endpoint("https://service.example/v1/audio/transcriptions",
                                       "speech-model", None, True)["status"] == "configured"
    assert calls == [("http://127.0.0.1:11434/v1/models", "GET", None, 2)]
