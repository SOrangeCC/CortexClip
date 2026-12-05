"""Tests for ``hardware/ble_bridge.py`` against the real FastAPI backend."""

from __future__ import annotations

import asyncio
import importlib.util
import json
import sqlite3
import sys
import threading
import time
import types
import urllib.error
import urllib.request
from contextlib import closing
from pathlib import Path

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("uvicorn")

from app.api import jobs
from app.api.server import create_app
from app.asr.backend import FakeASRBackend
from app.asr.capture_asr import run_asr_for_capture
from app.capture.session_store import TimelineStore
from app.vlm.indexer import index_session
from app.vlm.local_vlm import MockVLMBackend

from test_capture_asr import _write_wav

_BRIDGE_PATH = Path(__file__).resolve().parents[2] / "hardware" / "ble_bridge.py"
ORIGIN = 1_796_440_000_000


def _load_ble_bridge():
    inserted_stubs = []
    if "bleak" not in sys.modules:
        bleak_mod = types.ModuleType("bleak")
        bleak_mod.BleakClient = object
        bleak_mod.BleakScanner = object
        bleak_exc = types.ModuleType("bleak.exc")
        bleak_exc.BleakError = Exception
        sys.modules["bleak"] = bleak_mod
        sys.modules["bleak.exc"] = bleak_exc
        inserted_stubs.extend(["bleak", "bleak.exc"])
    try:
        spec = importlib.util.spec_from_file_location("cortexclip_ble_bridge", _BRIDGE_PATH)
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        for name in inserted_stubs:
            sys.modules.pop(name, None)


@pytest.fixture
def backend_url(tmp_path):
    import uvicorn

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
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        thread.join(4)
        assert not thread.is_alive()


def _seed(root: Path, session_id: str = "ble-sync-session") -> Path:
    directory = root / "sessions" / session_id
    (directory / "audio").mkdir(parents=True)
    (directory / "frames").mkdir()
    with TimelineStore.open(directory / "memory.db") as store:
        store.set_meta({"started_at_ms": ORIGIN, "interval_ms": "3000", "segment_ms": "30000"})
        for number, offset, title in [
            (1, 0, "GitHub Issue #7 CUDA"),
            (2, 309_000, "CUDA error traceback"),
        ]:
            frame = f"frames/frame_{number:06d}_{ORIGIN + offset}.jpg"
            audio = f"audio/seg_{number:06d}_{ORIGIN + offset}.wav"
            (directory / frame).write_bytes(b"\xff\xd8offline fixture\xff\xd9")
            _write_wav(directory / audio)
            store.log_event(
                timestamp_ms=ORIGIN + offset,
                frame_path=frame,
                window_title=title,
                audio_segment_path=audio,
                audio_offset_ms=0,
                frame_diff_score=0.25,
            )
    run_asr_for_capture(root, session_id, FakeASRBackend())
    index_session(root, session_id, MockVLMBackend())
    return directory


def test_compact_status_accepts_both_compact_and_legacy_payloads_and_caps_bytes():
    bridge = _load_ble_bridge()

    compact = bridge.compact_status({
        "m": "REC",
        "s": 88,
        "n": 15,
        "sim": 0,
        "msg": "VS Code",
        "p": 72,
        "decay_step": 3,
    })
    assert json.loads(compact) == {
        "m": "REC",
        "s": 88,
        "n": 15,
        "sim": 0,
        "msg": "VS Code",
        "p": 72,
    }

    legacy = bridge.compact_status({
        "mode": "DEJA_VU",
        "salience": 140,
        "mem_count": 7,
        "similarity": 91,
        "msg": "测" * 80,
        "progress": -5,
    })
    assert len(legacy) <= bridge.MAX_PACKET
    decoded = json.loads(legacy.decode("utf-8"))
    assert decoded["m"] == "DEJA_VU"
    assert decoded["s"] == 100
    assert decoded["n"] == 7
    assert decoded["sim"] == 91
    assert decoded["p"] == 0

    with pytest.raises(ValueError):
        bridge.compact_status({"m": "UNKNOWN"})
    with pytest.raises(ValueError):
        bridge.compact_status({"m": "REC", "s": True})


def test_resolve_session_id_auto_picks_latest_and_falls_back(tmp_path, backend_url):
    bridge = _load_ble_bridge()

    assert bridge.resolve_session_id(backend_url, "explicit-id") == "explicit-id"
    assert bridge.resolve_session_id(backend_url, None) == "demo-session-001"

    _seed(tmp_path, "older-session")
    latest = _seed(tmp_path, "newer-session")
    with TimelineStore.open(latest / "memory.db") as store:
        store.log_event(timestamp_ms=ORIGIN + 500_000, frame_path="frames/frame_000001_1796440000000.jpg")

    assert bridge.resolve_session_id(backend_url, None) == "newer-session"
    assert bridge.resolve_session_id("http://127.0.0.1:9", None) == "demo-session-001"


def test_ble_bridge_actions_end_to_end_against_real_fastapi(tmp_path, backend_url):
    bridge = _load_ble_bridge()
    directory = _seed(tmp_path, "ble-sync-session")
    session_id = bridge.resolve_session_id(backend_url, None)
    assert session_id == "ble-sync-session"

    initial_status = json.loads(bridge.get_status(backend_url, session_id).decode("utf-8"))
    assert initial_status["m"] in {"REC", "DEJA_VU"}
    assert initial_status["n"] == 2

    assert bridge.post_action(backend_url, session_id, "STAR") == 200
    with closing(sqlite3.connect(directory / "memory.db")) as db:
        starred = db.execute(
            "SELECT is_starred FROM memory_state WHERE event_id = 2"
        ).fetchone()
    assert starred == (1,)

    assert bridge.post_action(backend_url, session_id, "DECAY:+1") == 200
    assert bridge.post_action(backend_url, session_id, "DECAY:+1") == 200
    assert bridge.post_action(backend_url, session_id, "DECAY:-1") == 200
    with urllib.request.urlopen(backend_url + "/api/hardware/status", timeout=2) as resp:
        assert json.loads(resp.read())["decay_step"] == 1

    assert bridge.post_action(backend_url, session_id, "SLEEP") == 200
    sleep_status = json.loads(bridge.get_status(backend_url, session_id).decode("utf-8"))
    assert sleep_status["m"] == "SLEEP"

    assert bridge.post_action(backend_url, session_id, "FORGET_5M") == 200
    privacy_status = json.loads(bridge.get_status(backend_url, session_id).decode("utf-8"))
    assert privacy_status["m"] == "PRIVACY"
    assert privacy_status["n"] == 1


def test_forward_actions_tracks_latest_session_when_unpinned_and_keeps_pinned(tmp_path, backend_url):
    bridge = _load_ble_bridge()
    old_dir = _seed(tmp_path, "session-old")
    new_dir = _seed(tmp_path, "session-new")
    with TimelineStore.open(new_dir / "memory.db") as store:
        store.log_event(
            timestamp_ms=ORIGIN + 600_000,
            frame_path="frames/frame_000001_1796440000000.jpg",
            window_title="Latest session event",
        )

    async def dispatch_once(initial_session: str, *, pinned: bool):
        queue: asyncio.Queue[str] = asyncio.Queue()
        task = asyncio.create_task(
            bridge.forward_actions(queue, backend_url, initial_session, pinned=pinned)
        )
        try:
            await queue.put("STAR")
            await asyncio.wait_for(queue.join(), timeout=4)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    # Unpinned bridge started on session-old switches to session-new on dispatch.
    asyncio.run(dispatch_once("session-old", pinned=False))
    with closing(sqlite3.connect(new_dir / "memory.db")) as db:
        assert db.execute("SELECT is_starred FROM memory_state WHERE event_id = 3").fetchone() == (1,)
    with closing(sqlite3.connect(old_dir / "memory.db")) as db:
        assert db.execute("SELECT COUNT(*) FROM memory_state").fetchone() == (0,)

    # Pinned bridge started on session-old stays strictly bound to session-old.
    asyncio.run(dispatch_once("session-old", pinned=True))
    with closing(sqlite3.connect(old_dir / "memory.db")) as db:
        assert db.execute("SELECT is_starred FROM memory_state WHERE event_id = 2").fetchone() == (1,)


def test_ble_bridge_follows_ui_selected_session(tmp_path, backend_url):
    bridge = _load_ble_bridge()
    old_dir = _seed(tmp_path, "session-old")
    new_dir = _seed(tmp_path, "session-new")
    with TimelineStore.open(new_dir / "memory.db") as store:
        store.log_event(
            timestamp_ms=ORIGIN + 700_000,
            frame_path="frames/frame_000001_1796440000000.jpg",
            window_title="Newer Session",
        )

    req = urllib.request.Request(
        backend_url + "/api/hardware/session",
        data=json.dumps({"session_id": "session-old"}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=2) as resp:
        assert resp.status == 200

    assert bridge.resolve_session_id(backend_url, None) == "session-old"

    async def dispatch_once():
        queue: asyncio.Queue[str] = asyncio.Queue()
        task = asyncio.create_task(
            bridge.forward_actions(queue, backend_url, "session-new", pinned=False)
        )
        try:
            await queue.put("STAR")
            await asyncio.wait_for(queue.join(), timeout=4)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    asyncio.run(dispatch_once())
    with closing(sqlite3.connect(old_dir / "memory.db")) as db:
        assert db.execute("SELECT is_starred FROM memory_state WHERE event_id = 2").fetchone() == (1,)
    with closing(sqlite3.connect(new_dir / "memory.db")) as db:
        assert db.execute("SELECT COUNT(*) FROM memory_state").fetchone() == (0,)


def test_ble_bridge_forget_5m_cooperatively_stops_active_recording(tmp_path, monkeypatch, backend_url):
    bridge = _load_ble_bridge()
    monkeypatch.delenv("CORTEX_VLM_ENDPOINT", raising=False)
    monkeypatch.setenv("CORTEX_VLM_BACKEND", "mock")
    monkeypatch.setenv("CORTEX_ASR_BACKEND", "fake")

    def fake_capture(root, session_id, *, duration, interval, stop_event, **options):
        assert stop_event.wait(3)
        _seed(root, session_id)
        return types.SimpleNamespace(to_dict=lambda: {"events": 2})

    monkeypatch.setattr(jobs, "run_capture", fake_capture)
    start_req = urllib.request.Request(
        backend_url + "/api/sessions/rec-forget-test/record/start",
        data=json.dumps({"duration": None, "interval": 1.0}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(start_req, timeout=2) as resp:
        assert resp.status == 200
        assert json.loads(resp.read())["state"] == "recording"

    assert bridge.post_action(backend_url, "rec-forget-test", "FORGET_5M") == 200
    status_payload = json.loads(bridge.get_status(backend_url, "rec-forget-test").decode("utf-8"))
    assert status_payload["m"] == "PRIVACY"
    assert status_payload["n"] == 1
