"""Tests for Global Privacy Mode (local Gemma 4 takeover) and upgraded Privacy Shield."""

from __future__ import annotations

import io
import json
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from types import SimpleNamespace

import pytest
import uvicorn

from app.api import jobs as jobs_mod, search
from app.api.server import create_app
from app.asr.capture_backends import GeminiChatASRBackend, OpenAICompatASRBackend
from app.asr.device import ASRDeviceUnavailable
from app.privacy_mode import discover_mmproj, get_privacy_manager
from app.vlm.indexer import _resolve_max_workers
from app.vlm.local_vlm import (
    OpenAICompatVLMBackend,
    VLMUnavailable,
    configured_vlm_backend,
    create_vlm_backend,
    normalize_endpoint,
)


@pytest.fixture(autouse=True)
def _clean_privacy_manager():
    mgr = get_privacy_manager()
    mgr.reset_for_tests()
    yield
    mgr.reset_for_tests()


def test_discover_mmproj_matches_gemma4_12b_header(tmp_path, monkeypatch):
    monkeypatch.delenv("CORTEX_LOCAL_MMPROJ", raising=False)
    model = tmp_path / "gemma-4-12B-it-qat-UD-Q4_K_XL.gguf"
    model.write_bytes(b"GGUF")
    sub = tmp_path / "proj"
    sub.mkdir()
    wrong = sub / "mmproj-F16.gguf"
    wrong.write_bytes(b"GGUF Qwen3.8-27B clip.has_vision_encoder")
    wrong2 = sub / "mmproj-F16 (1).gguf"
    wrong2.write_bytes(b"GGUF Gemma-4-26B-A4B-It clip.has_vision_encoder")
    right = sub / "mmproj-F16 (2).gguf"
    right.write_bytes(b"GGUF Gemma-4-12B-It clip.has_vision_encoder clip.has_audio_encoder")

    found, has_vision, has_audio = discover_mmproj(model)
    assert found == right
    assert has_vision is True
    assert has_audio is True


def test_global_privacy_mode_blocks_cloud_and_reroutes_vlm_asr_recall(tmp_path, monkeypatch):
    monkeypatch.setenv("CORTEX_VLM_BACKEND", "openai")
    monkeypatch.setenv("CORTEX_VLM_BASE_URL", "https://api.openai-next.com")
    monkeypatch.setenv("CORTEX_VLM_API_KEY", "sk-secret-cloud-key")
    monkeypatch.setenv("CORTEX_VLM_MODEL", "gemini-4-hydrogen")
    monkeypatch.setenv("CORTEX_VLM_ALLOW_REMOTE", "1")
    monkeypatch.setenv("CORTEX_VLM_CONCURRENCY", "6")
    monkeypatch.setenv("CORTEX_LOCAL_ENDPOINT", "http://127.0.0.1:8088/v1/chat/completions")

    mgr = get_privacy_manager()
    st = mgr.set_enabled(True, auto_start=False)
    assert st["enabled"] is True
    assert st["cloud_blocked"] is True
    assert st["active_provider"] == "local-gemma4"

    # Privacy shield defaults all 4 presets (including QQ) ON under Global Privacy Mode.
    presets = {p["key"]: p["enabled"] for p in st["privacy_shield"]["presets"]}
    assert presets == {
        "wechat": True,
        "qq": True,
        "password_manager": True,
        "banking": True,
    }
    assert "QQ.exe" in st["privacy_shield"]["effective_exclude_processes"]
    assert "QQ" in st["privacy_shield"]["effective_exclude_window_titles"]

    # External endpoints are strictly refused even with allow_remote=True / env override.
    with pytest.raises(VLMUnavailable):
        normalize_endpoint("https://api.openai-next.com/v1", allow_remote=True)

    # VLM routes strictly to local loopback without cloud API key, and caps concurrency to 2.
    assert configured_vlm_backend() == "openai"
    vlm = create_vlm_backend()
    assert isinstance(vlm, OpenAICompatVLMBackend)
    assert vlm.endpoint == "http://127.0.0.1:8088/v1/chat/completions"
    assert vlm.model == "gemma-4-12b-local"
    assert vlm.api_key is None
    assert _resolve_max_workers(None) == 2

    # ASR backends also pin strictly to local loopback and use input_audio for Gemma 4.
    gemini_asr = GeminiChatASRBackend()
    assert gemini_asr.endpoint == "http://127.0.0.1:8088/v1/chat/completions"
    assert gemini_asr.api_key is None
    assert gemini_asr._use_input_audio is True

    openai_asr = OpenAICompatASRBackend()
    assert openai_asr.endpoint == "http://127.0.0.1:8088/v1/audio/transcriptions"
    assert openai_asr.api_key is None

    # Disabling restores normal cloud routing.
    monkeypatch.setenv("CORTEX_LOCAL_ENDPOINT", "https://api.openai-next.com")
    with pytest.raises(ASRDeviceUnavailable):
        GeminiChatASRBackend()
    monkeypatch.setenv("CORTEX_LOCAL_ENDPOINT", "http://127.0.0.1:8088/v1/chat/completions")

    # Recall uses local Gemma 4 endpoint without Authorization header and reports provider='local-gemma4'.
    seen = []

    class _Resp:
        def read(self):
            return json.dumps({
                "choices": [{
                    "message": {
                        "content": json.dumps({
                            "answer": "已在本地 Gemma 4 中定位到 10:04 的 CUDA OOM 事件。",
                            "hits": [{"event_id": 1, "score": 0.92, "reason": "匹配显存报错"}],
                        })
                    }
                }]
            }).encode("utf-8")

        def close(self):
            pass

    def fake_urlopen(req, timeout=None):
        if req.get_method() == "GET":
            raise urllib.error.URLError("no local llama-server in unit test")
        seen.append((req.full_url, req.get_header("Authorization"), json.loads(req.data.decode("utf-8"))))
        return _Resp()

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    events = [{
        "event_id": 1, "time": "10:04:00", "app": "VS Code", "window_title": "train.py",
        "kind": "traceback", "summary": "CUDA OOM", "keywords": ["CUDA", "OOM"],
        "salience_score": 0.9, "memory_strength": 0.9, "is_starred": True, "asr": [],
    }]
    res = search.recall_smart("刚才报错", events)
    assert res["provider"] == "local-gemma4"
    assert seen[0][0] == "http://127.0.0.1:8088/v1/chat/completions"
    assert seen[0][1] is None
    assert seen[0][2]["model"] == "gemma-4-12b-local"

    # Empty session greetings still route to local Gemma 4 or cloud Gemini rather than bailing out.
    empty_res = search.recall_smart("你好", [])
    assert empty_res["provider"] == "local-gemma4"
    assert empty_res["hits"] == []

    # Disabling privacy mode restores cloud Gemini provider routing.
    mgr.set_enabled(False, stop_server_on_disable=False)
    res_cloud = search.recall_smart("刚才报错", events)
    assert res_cloud["provider"] == "gemini"
    assert seen[-1][0] == "https://api.openai-next.com/v1/chat/completions"
    assert seen[-1][1] == "Bearer sk-secret-cloud-key"


def test_privacy_endpoints_and_custom_shield_exclusions_flow_into_capture(tmp_path, monkeypatch):
    captured_options = []

    def fake_capture(root, session_id, *, duration, interval, stop_event, **options):
        captured_options.append(options)
        assert stop_event.wait(2)
        return SimpleNamespace(to_dict=lambda: {"events": 0})

    monkeypatch.setattr(jobs_mod, "run_capture", fake_capture)
    monkeypatch.setenv("CORTEX_VLM_BACKEND", "mock")

    app = create_app(tmp_path)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="error"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 4
    try:
        while not server.started and thread.is_alive() and time.monotonic() < deadline:
            time.sleep(0.01)
        assert server.started
        port = server.servers[0].sockets[0].getsockname()[1]

        def call(method: str, path: str, body=None):
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}{path}",
                method=method,
                data=None if body is None else json.dumps(body).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=3) as resp:
                return resp.status, json.load(resp)

        # Turn ON Global Privacy Mode (without auto_start) -> QQ preset auto-enabled.
        status, pm = call("POST", "/api/privacy-mode", {"enabled": True, "auto_start": False})
        assert status == 200 and pm["enabled"] is True

        # Add custom excluded apps: an ASCII executable and a Chinese app title.
        _, sh = call("POST", "/api/privacy-shield/custom", {"app": "Feishu.exe"})
        _, sh = call("POST", "/api/privacy-shield/custom", {"app": "Telegram"})
        _, sh = call("POST", "/api/privacy-shield/custom", {"app": "钉钉"})
        assert sh["custom_apps"] == ["Feishu.exe", "Telegram", "钉钉"]
        assert "Feishu.exe" in sh["effective_exclude_processes"]
        assert "Telegram.exe" in sh["effective_exclude_processes"]
        assert "QQ.exe" in sh["effective_exclude_processes"]
        assert "钉钉" in sh["effective_exclude_window_titles"]

        # Remove one custom app cleanly.
        _, sh = call("DELETE", "/api/privacy-shield/custom?app=Telegram")
        assert sh["custom_apps"] == ["Feishu.exe", "钉钉"]

        # Start recording with no frontend exclusions -> backend merges active shield + custom apps!
        status, rec = call("POST", "/api/sessions/priv-rec-test/record/start", {"duration": None, "interval": 1.0})
        assert status == 200 and rec["state"] == "recording"
        call("POST", "/api/sessions/priv-rec-test/record/stop")
        deadline_stop = time.monotonic() + 3
        while time.monotonic() < deadline_stop:
            _, st = call("GET", "/api/sessions/priv-rec-test/record/status")
            if st["state"] in {"stopped", "failed"}:
                break
            time.sleep(0.05)

        assert captured_options, "fake_capture should have been invoked"
        opts = captured_options[0]
        assert "QQ.exe" in opts["exclude_processes"]
        assert "Feishu.exe" in opts["exclude_processes"]
        assert "钉钉" in opts["exclude_window_titles"]

        # Verify bidirectional sync between /api/privacy-mode and /api/privacy/global-shield
        _, gs = call("GET", "/api/privacy/global-shield")
        assert gs["enabled"] is True

        _, gs = call("POST", "/api/privacy/global-shield", {"enabled": False})
        assert gs["enabled"] is False
        _, pm = call("GET", "/api/privacy-mode")
        assert pm["enabled"] is False
        assert pm["cloud_blocked"] is False

        _, gs = call("POST", "/api/privacy/global-shield", {"enabled": True})
        assert gs["enabled"] is True
        _, pm = call("GET", "/api/privacy-mode")
        assert pm["enabled"] is True
        assert pm["cloud_blocked"] is True
        qq_preset = next(p for p in pm["privacy_shield"]["presets"] if p["key"] == "qq")
        assert qq_preset["enabled"] is True
    finally:
        server.should_exit = True
        thread.join(4)
