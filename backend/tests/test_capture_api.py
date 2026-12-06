import json
import math
import sqlite3
import time
from contextlib import closing
from datetime import datetime
from types import SimpleNamespace
from zipfile import ZipFile

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("uvicorn")

from app.api import jobs
from app.api import store as api_store
from app.api.server import create_app
from app.asr.capture_asr import run_asr_for_capture
from app.capture.session_store import TimelineStore
from app.vlm.indexer import index_session
from app.vlm.local_vlm import MockVLMBackend

from test_capture_asr import FixtureTranscriber, FixtureVision, _write_wav

ORIGIN = 1_796_440_000_000
PREFIX = "/api/sessions"


@pytest.fixture
def client(tmp_path):
    # Public ASGI surface, stdlib HTTP, no outbound access or real model.
    import threading
    import urllib.error
    import urllib.request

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

        def call(method, path, body=None, headers=None):
            request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method=method,
                                             data=None if body is None else json.dumps(body).encode(),
                                             headers={"Content-Type": "application/json", **(headers or {})})
            try:
                response = urllib.request.urlopen(request, timeout=3)
            except urllib.error.HTTPError as exc:
                response = exc
            with response:
                data = response.read()
                if response.headers.get_content_type() == "application/json":
                    data = json.loads(data)
                return response.status, response.headers, data

        yield call
    finally:
        server.should_exit = True
        thread.join(4)
        assert not thread.is_alive()


def test_global_privacy_shield_preference(client):
    route = "/api/privacy/global-shield"
    assert client("GET", route)[2] == {"enabled": False}
    for enabled in (True, True, False):
        status, _, saved = client("POST", route, {"enabled": enabled})
        assert status == 200 and saved == {"enabled": enabled}
        assert client("GET", route)[2] == saved
    assert client("POST", route, {"enabled": "yes"})[0] == 422
    assert client("GET", PREFIX)[2] == []


def _seed(root):
    directory = root / "sessions" / "capture-api-test"
    (directory / "audio").mkdir(parents=True)
    (directory / "frames").mkdir()
    with TimelineStore.open(directory / "memory.db") as store:
        store.set_meta({"started_at_ms": ORIGIN, "interval_ms": "3000", "segment_ms": "30000"})
        for number, offset, title in [(1, 0, "GitHub Issue #7 CUDA"),
                                      (2, 309_000, "CUDA error traceback 待办检查参数")]:
            frame = f"frames/frame_{number:06d}_{ORIGIN + offset}.jpg"
            audio = f"audio/seg_{number:06d}_{ORIGIN + offset}.wav"
            (directory / frame).write_bytes(b"\xff\xd8offline fixture\xff\xd9")
            _write_wav(directory / audio)
            store.log_event(timestamp_ms=ORIGIN + offset, frame_path=frame, window_title=title,
                            audio_segment_path=audio, audio_offset_ms=0, frame_diff_score=0.2)
        store.log_event(timestamp_ms=ORIGIN + 312_000, is_duplicate=True)
    run_asr_for_capture(root, directory.name, FixtureTranscriber())
    assert index_session(root, directory.name, FixtureVision()).asr_segments_used == 2
    return directory


def test_real_session_contract_and_privacy(tmp_path, client, monkeypatch):
    from app.api import memory_pack
    monkeypatch.setattr(memory_pack, "_clips", lambda *args: ([], "stub FFmpeg"))
    monkeypatch.setattr(api_store, "_now_ms", lambda: ORIGIN + 86_400_000)
    directory = _seed(tmp_path)
    route = f"{PREFIX}/demo-session-001"
    status, headers, events = client("GET", route + "/timeline")
    assert status == 200
    assert headers["X-Cortex-Session"] == directory.name
    old, recent = events
    assert set(recent) == {"event_id", "time", "recorded_at", "app", "process_name", "window_title", "kind", "summary",
                          "keywords", "salience_score", "memory_strength", "base_strength",
                          "is_starred", "last_reviewed_at", "review_count", "stability_hours",
                          "duration", "frame_path", "asr", "breakdown", "category"}
    assert recent["asr"][0]["t"] == recent["time"]
    assert old["recorded_at"] == ORIGIN
    assert recent["recorded_at"] == ORIGIN + 309_000
    _, browser_headers, browser_events = client("GET", route + "/timeline",
                                              headers={"Origin": "http://127.0.0.1:5173"})
    assert browser_headers["Access-Control-Allow-Origin"] == "http://127.0.0.1:5173"
    assert browser_events[1]["asr"][0]["t"] == 0
    assert recent["salience_score"] >= 0.85 and old["duration"] == 120
    assert client("GET", PREFIX)[2][0]["events"] == 3
    frame_route = "/api/" + recent["frame_path"].split("/api/", 1)[1]
    assert client("GET", frame_route)[1].get_content_type() == "image/jpeg"
    assert client("GET", route + "/frames/memory.db")[0] == 404
    recall = client("POST", route + "/recall", {"query": "CUDA error"})[2]
    assert recall["hits"][0]["event_id"] == 2
    actual_time = datetime.fromtimestamp(recent["recorded_at"] / 1000).strftime("%Y-%m-%d %H:%M:%S")
    assert actual_time in recall["answer"]
    assert {node["id"] for node in client("GET", route + "/graph")[2]["nodes"]} == {1, 2}
    stats = client("POST", route + "/consolidate", {})[2]["compression_stats"]
    assert stats == {"raw_frames": 3, "memories": 2, "ratio": 2 / 3, "redundancy_percent": 33.3}
    browser_stats = client("POST", route + "/consolidate", {},
                           headers={"Origin": "http://127.0.0.1:5173"})[2]["compression_stats"]
    assert browser_stats["ratio"] == 33.3
    assert client("GET", route + "/proactive-hint?current_event_id=2")[0] == 200

    star = route + "/events/2/star"
    assert client("POST", star, {"starred": True})[2]["memory_strength"] == 1
    with closing(sqlite3.connect(directory / "memory.db")) as db:
        assert db.execute("SELECT is_starred FROM memory_state").fetchone() == (1,)
    assert 0 < recent["memory_strength"] < recent["base_strength"]
    assert client("POST", star, {"starred": False})[2]["memory_strength"] == recent["memory_strength"]
    assert client("POST", star, {"starred": True})[0] == 200

    exact = f"{PREFIX}/{directory.name}"
    assert client("GET", exact + "/export")[0] == 202
    exported = _wait(client, exact + "/export/status", "ready")
    with ZipFile(exported["path"]) as archive:
        assert {"manifest.json", "timeline.json"} <= set(archive.namelist())
    status, _, deleted = client("DELETE", exact + "/recent?minutes=5")
    assert status == 200
    assert deleted["deleted_event_ids"] == [2, 3]
    assert deleted["deleted_asr_segments"] == 1
    assert client("GET", frame_route)[0] == 404
    assert len(list((directory / "frames").glob("*.jpg"))) == 1
    assert len(list((directory / "audio").glob("*.wav"))) == 1
    assert not (tmp_path / "processed" / directory.name / "memory-pack.zip").exists()
    with closing(sqlite3.connect(directory / "memory.db")) as db:
        assert db.execute("SELECT event_id FROM episodic_index").fetchall() == [(1,)]
        assert db.execute("SELECT COUNT(*) FROM memory_state").fetchone() == (0,)
    assert client("DELETE", exact + "/recent", {"since_ms": 309_000})[2]["deleted_events"] == 0


def test_real_time_decay_and_persistent_review(tmp_path, client, monkeypatch):
    directory = _seed(tmp_path)
    route = f"{PREFIX}/{directory.name}"
    review = route + "/events/2/review"
    star = route + "/events/2/star"
    path = directory / "memory.db"
    # Simulate a pre-review database containing an existing star.
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("DROP TABLE memory_state")
        db.execute("""CREATE TABLE memory_state (event_id INTEGER PRIMARY KEY,
                      is_starred INTEGER NOT NULL DEFAULT 0, starred_at_ms INTEGER NOT NULL DEFAULT 0)""")
        db.execute("INSERT INTO memory_state VALUES (1, 1, ?)", (ORIGIN,))
    hour = 3_600_000
    captured = ORIGIN + 309_000
    now = captured + 48 * hour
    monkeypatch.setattr(api_store, "_now_ms", lambda: now)
    old, initial = client("GET", route + "/timeline")[2]
    assert old["is_starred"] and old["memory_strength"] == 1
    assert initial["review_count"] == 0 and initial["last_reviewed_at"] is None
    assert initial["stability_hours"] == 24 + 150 * initial["salience_score"] ** 2
    assert initial["memory_strength"] == pytest.approx(
        initial["base_strength"] * math.exp(-48 / initial["stability_hours"]))
    assert client("POST", review, {"reviewed_at": captured - 1})[0] == 422
    assert client("POST", review, {"reviewed_at": now + 300_001})[0] == 422
    assert client("POST", route + "/events/3/review", {"reviewed_at": now})[0] == 404

    reviewed = client("POST", review, {"reviewed_at": now})[2]
    assert reviewed["review_count"] == 1 and reviewed["last_reviewed_at"] == now
    assert reviewed["memory_strength"] == reviewed["base_strength"] == 1
    assert reviewed["stability_hours"] == 2 * initial["stability_hours"]
    for duplicate in [now, now + 100, now - 5_000]:
        assert client("POST", review, {"reviewed_at": duplicate})[2] == reviewed

    now += 48 * hour
    expected = math.exp(-48 / reviewed["stability_hours"])
    reopened = api_store.SessionReader(path)
    try:
        event = reopened.timeline()[1]
        assert event["last_reviewed_at"] == reviewed["last_reviewed_at"]
        assert event["review_count"] == 1 and event["memory_strength"] == pytest.approx(expected)
    finally:
        reopened.index.close()
    assert client("POST", star, {"starred": True})[2]["memory_strength"] == 1
    assert client("POST", star, {"starred": False})[2]["memory_strength"] == pytest.approx(expected)
    second = client("POST", review, {"reviewed_at": now})[2]
    assert second["review_count"] == 2 and second["stability_hours"] == 3 * initial["stability_hours"]
    assert client("DELETE", route + "/recent")[0] == 200
    with closing(sqlite3.connect(path)) as db:
        assert db.execute("SELECT event_id FROM memory_state").fetchall() == [(1,)]


def test_write_requests_do_not_follow_latest_session(tmp_path, client):
    first = _seed(tmp_path)
    demo = f"{PREFIX}/demo-session-001"
    assert client("POST", demo + "/events/2/star", {"starred": True})[0] == 404
    assert client("GET", demo + "/timeline")[1]["X-Cortex-Session"] == first.name
    with TimelineStore.open(tmp_path / "sessions" / "newer" / "memory.db") as store:
        store.log_event(timestamp_ms=ORIGIN + 330_000, frame_path="frames/next.jpg")
    assert client("GET", demo + "/timeline")[1]["X-Cortex-Session"] == first.name
    assert client("POST", demo + "/events/2/star", {"starred": True})[1]["X-Cortex-Session"] == first.name
    bad = f"{PREFIX}/misspelled"
    assert client("GET", bad + "/timeline")[0] == 404
    assert client("POST", bad + "/events/1/star", {"starred": True})[0] == 404
    assert client("DELETE", bad + "/recent")[0] == 404
    assert client("DELETE", demo + "/recent")[0] == 404
    assert client("POST", bad + "/record/stop")[0] == 404


def test_foreign_web_pages_cannot_call_local_controls(client):
    requested = f"{PREFIX}/capture-test"
    assert client("POST", requested + "/record/start", {"duration": 1},
                  headers={"Origin": "https://example.com"})[0] == 403
    assert client("GET", requested + "/export", headers={"Sec-Fetch-Site": "cross-site"})[0] == 403
    assert client("POST", requested + "/record/stop", headers={"Referer": "https://example.com/a"})[0] == 403
    assert client("GET", PREFIX, headers={"Host": "example.com"})[0] == 403


def test_interrupted_purge_hides_files_and_retries(tmp_path, client, monkeypatch):
    from pathlib import Path

    directory = _seed(tmp_path)
    route = f"{PREFIX}/{directory.name}"
    frame = next((directory / "frames").glob("frame_000002_*"))
    audio = next((directory / "audio").glob("seg_000002_*"))
    unlink = Path.unlink

    def locked(path, *args, **kwargs):
        if path == audio:
            raise PermissionError("simulated open audio handle")
        return unlink(path, *args, **kwargs)

    with monkeypatch.context() as scoped:
        scoped.setattr(Path, "unlink", locked)
        assert client("DELETE", route + "/recent?minutes=5")[0] == 503
        assert frame.is_file() and audio.is_file()
        assert client("GET", route + f"/frames/{frame.name}")[0] == 404
        assert client("POST", route + "/record/start", {"duration": 1})[0] == 409
        result = run_asr_for_capture(tmp_path, directory.name, FixtureTranscriber(), force=True)
        assert result.segments_written == 1
        with closing(sqlite3.connect(directory / "memory.db")) as db:
            assert db.execute("SELECT COUNT(*) FROM asr_segments").fetchone() == (1,)

    assert client("DELETE", route + "/recent?minutes=5")[0] == 200
    assert not frame.exists() and not audio.exists()


def _wait(client, path, state):
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        result = client("GET", path)[2]
        if result["state"] == state:
            return result
        assert result["state"] != "failed", result
        time.sleep(0.025)
    pytest.fail(f"Timed out waiting for {state}: {result}")


def test_recording_start_is_nonblocking_and_stop_is_cooperative(tmp_path, client, monkeypatch):
    monkeypatch.delenv("CORTEX_VLM_ENDPOINT", raising=False)
    monkeypatch.setenv("CORTEX_VLM_BACKEND", "mock")
    monkeypatch.setenv("CORTEX_ASR_BACKEND", "fake")

    def capture(root, session_id, *, duration, interval, stop_event, **options):
        assert duration is None
        assert interval == 0.25
        assert options["exclude_processes"] == ("Private.exe",)
        assert options["exclude_window_titles"] == ("Personal Vault",)
        assert stop_event.wait(2)
        _seed(root)
        assert session_id == "capture-api-test"
        return SimpleNamespace(to_dict=lambda: {"events": 3})

    monkeypatch.setattr(jobs, "run_capture", capture)
    route = f"{PREFIX}/capture-api-test/record"
    request = {"duration": None, "interval": 0.25, "exclude_processes": [" Private.exe "],
               "exclude_window_titles": ["Personal Vault"]}
    assert client("POST", route + "/start", request)[2]["state"] == "recording"
    status = client("GET", route + "/status")[2]
    assert status["state"] == "recording" and status["started_at_ms"] > 0
    assert client("GET", PREFIX)[2] == [dict(session_id="capture-api-test", events=0, start_ms=None,
                                            end_ms=None, record_state="recording")]
    assert client("GET", f"{PREFIX}/capture-api-test/timeline")[2] == []
    assert client("POST", route + "/stop")[2]["state"] == "stopping"
    assert _wait(client, route + "/status", "stopped")["capture"]["events"] == 3


def test_timeline_reads_committed_frames_while_recording(tmp_path, client, monkeypatch):
    from threading import Event

    committed = Event()
    session_id = "live-foreground"
    route = f"{PREFIX}/{session_id}"

    def capture(root, session_id, *, stop_event, **_):
        with TimelineStore.open(root / "sessions" / session_id / "memory.db") as store:
            store.log_event(timestamp_ms=ORIGIN, window_title="PDF - Firefox", process_name="firefox.exe",
                            frame_path="frames/1.jpg")
            store.log_event(timestamp_ms=ORIGIN + 250, window_title="My notes", process_name="Writer.exe",
                            frame_path="frames/2.jpg")
            committed.set()
            assert stop_event.wait(5)
        return SimpleNamespace(to_dict=lambda: {"events": 2})

    monkeypatch.setattr(jobs, "run_capture", capture)
    monkeypatch.setattr(jobs, "configured_vlm_backend", lambda: None)
    assert client("POST", route + "/record/start", {})[2]["state"] == "recording"
    try:
        assert committed.wait(2)
        events = client("GET", route + "/timeline")[2]
        assert [(row["recorded_at"], row["app"], row["process_name"], row["window_title"]) for row in events] == [
            (ORIGIN, "Firefox", "firefox.exe", "PDF - Firefox"),
            (ORIGIN + 250, "Writer", "Writer.exe", "My notes"),
        ]
    finally:
        client("POST", route + "/record/stop")
    assert _wait(client, route + "/record/status", "stopped")["index"] is None


def _assert_hardware_shape(status_payload):
    assert set(status_payload) == {"m", "s", "n", "sim", "msg", "p", "decay_step"}
    assert isinstance(status_payload["msg"], str)
    assert len(status_payload["msg"]) <= 20
    assert all(0x20 <= ord(ch) <= 0x7E for ch in status_payload["msg"])
    assert 0 <= status_payload["s"] <= 100
    assert 0 <= status_payload["sim"] <= 100
    assert 0 <= status_payload["p"] <= 100


def test_hardware_status_empty_workspace(client):
    status, _, data = client("GET", "/api/hardware/status")
    assert status == 200
    _assert_hardware_shape(data)
    assert data["m"] == "REC"
    assert data["n"] == 0
    assert data["s"] == 0
    assert data["sim"] == 0
    assert data["p"] == 0
    assert data["msg"] == "CORTEX READY"
    assert data["decay_step"] == 0


def test_hardware_status_seeded_session_and_deja_vu(tmp_path, client):
    directory = _seed(tmp_path)

    status, _, auto_data = client("GET", "/api/hardware/status")
    assert status == 200
    _assert_hardware_shape(auto_data)
    assert auto_data["n"] == 2

    status, _, explicit_data = client("GET", f"/api/hardware/status?session_id={directory.name}")
    assert status == 200
    assert explicit_data == auto_data

    assert client("GET", "/api/hardware/status?session_id=..")[0] == 400

    with closing(sqlite3.connect(directory / "memory.db")) as db:
        db.execute("UPDATE episodic_index SET keywords = ? WHERE event_id IN (1, 2)",
                   (json.dumps(["CUDA", "OOM"]),))
        db.commit()

    status, _, deja_data = client("GET", "/api/hardware/status")
    assert status == 200
    _assert_hardware_shape(deja_data)
    assert deja_data["m"] == "DEJA_VU"
    assert deja_data["sim"] == 100
    assert deja_data["p"] == 100
    assert deja_data["msg"] == "DEJA VU 100%"


def test_hardware_status_temporary_modes_and_expiration(tmp_path, monkeypatch, client):
    from app.api import server as server_module

    directory = _seed(tmp_path)
    real_monotonic = time.monotonic
    offset = 0.0
    monkeypatch.setattr(server_module.time, "monotonic", lambda: real_monotonic() + offset)

    assert client("POST", f"{PREFIX}/{directory.name}/consolidate", {})[0] == 200
    status, _, sleep_data = client("GET", "/api/hardware/status")
    assert status == 200
    _assert_hardware_shape(sleep_data)
    assert sleep_data["m"] == "SLEEP"
    assert sleep_data["msg"] == "SLEEP CONSOLIDATE"

    offset += 4.5
    status, _, after_sleep = client("GET", "/api/hardware/status")
    assert status == 200
    assert after_sleep["m"] != "SLEEP"

    assert client("DELETE", f"{PREFIX}/{directory.name}/recent?minutes=5")[0] == 200
    status, _, privacy_data = client("GET", "/api/hardware/status")
    assert status == 200
    _assert_hardware_shape(privacy_data)
    assert privacy_data["m"] == "PRIVACY"
    assert privacy_data["msg"] == "PRIVACY PURGE"

    offset += 4.5
    status, _, after_privacy = client("GET", "/api/hardware/status")
    assert status == 200
    assert after_privacy["m"] == "REC"


def test_hardware_decay_clamping_and_validation(client):
    status, _, res = client("POST", "/api/hardware/decay", {"delta": -1})
    assert status == 200 and res == {"decay_step": 0}

    for expected in range(1, 11):
        status, _, res = client("POST", "/api/hardware/decay", {"delta": 1})
        assert status == 200 and res == {"decay_step": expected}

    status, _, res = client("POST", "/api/hardware/decay", {"delta": 1})
    assert status == 200 and res == {"decay_step": 10}
    assert client("GET", "/api/hardware/status")[2]["decay_step"] == 10

    status, _, res = client("POST", "/api/hardware/decay", {"delta": -1})
    assert status == 200 and res == {"decay_step": 9}
    assert client("GET", "/api/hardware/status")[2]["decay_step"] == 9

    assert client("POST", "/api/hardware/decay", {"delta": 0})[0] == 422
    assert client("POST", "/api/hardware/decay", {"delta": 2})[0] == 422


def test_star_latest_event_endpoint(tmp_path, client):
    empty_dir = tmp_path / "sessions" / "empty-sess"
    empty_dir.mkdir(parents=True)
    with TimelineStore.open(empty_dir / "memory.db"):
        pass

    assert client("POST", f"{PREFIX}/empty-sess/events/latest/star", {"starred": True})[0] == 404

    directory = _seed(tmp_path)
    assert client("POST", f"{PREFIX}/{directory.name}/events/not-an-int/star", {"starred": True})[0] == 422

    status, _, starred = client("POST", f"{PREFIX}/{directory.name}/events/latest/star", {"starred": True})
    assert status == 200
    assert starred["event_id"] == 2
    assert starred["is_starred"] is True
    assert starred["memory_strength"] == 1.0

    status, _, unstarred = client("POST", f"{PREFIX}/{directory.name}/events/latest/star", {"starred": False})
    assert status == 200
    assert unstarred["event_id"] == 2
    assert unstarred["is_starred"] is False
    assert unstarred["memory_strength"] < 1.0


def test_hardware_session_selection_and_action_headers(tmp_path, client):
    _seed(tmp_path)
    newer = tmp_path / "sessions" / "newer-session"
    (newer / "frames").mkdir(parents=True)
    with TimelineStore.open(newer / "memory.db") as store:
        frame = "frames/frame_000001.jpg"
        (newer / frame).write_bytes(b"\xff\xd8offline fixture\xff\xd9")
        store.log_event(timestamp_ms=ORIGIN + 500_000, frame_path=frame, window_title="Newer Window")
    index_session(tmp_path, "newer-session", MockVLMBackend())

    assert client("GET", "/api/hardware/session")[2] == {"session_id": "newer-session"}
    assert client("POST", "/api/hardware/session", {"session_id": ".."})[0] == 400
    assert client("POST", "/api/hardware/session", {"session_id": "capture-api-test"})[2] == {
        "session_id": "capture-api-test"
    }
    assert client("GET", "/api/hardware/session")[2] == {"session_id": "capture-api-test"}
    status, headers, payload = client("GET", "/api/hardware/status")
    assert status == 200
    _assert_hardware_shape(payload)
    assert payload["n"] == 2
    assert headers["X-Cortex-Session"] == "capture-api-test"
    assert headers["X-Cortex-Hardware-Seq"] == "0"

    # Browser-originated writes do NOT advance X-Cortex-Hardware-Seq.
    browser = {"Origin": "http://127.0.0.1:5173"}
    assert client("POST", f"{PREFIX}/capture-api-test/events/latest/star", {"starred": True}, headers=browser)[0] == 200
    assert client("POST", f"{PREFIX}/capture-api-test/consolidate", {}, headers=browser)[0] == 200
    _, headers, _ = client("GET", "/api/hardware/status", headers=browser)
    assert headers["X-Cortex-Hardware-Seq"] == "0"

    # Non-browser (hardware bridge) writes increment seq and record action.
    assert client("POST", f"{PREFIX}/capture-api-test/events/latest/star", {"starred": True})[0] == 200
    _, headers, _ = client("GET", "/api/hardware/status")
    assert headers["X-Cortex-Hardware-Seq"] == "1"
    assert headers["X-Cortex-Hardware-Action"] == "star:capture-api-test:2"

    assert client("POST", f"{PREFIX}/capture-api-test/consolidate", {})[0] == 200
    _, headers, _ = client("GET", "/api/hardware/status")
    assert headers["X-Cortex-Hardware-Seq"] == "2"
    assert headers["X-Cortex-Hardware-Action"] == "sleep:capture-api-test"

    assert client("DELETE", f"{PREFIX}/capture-api-test/recent?minutes=5")[0] == 200
    _, headers, _ = client("GET", "/api/hardware/status")
    assert headers["X-Cortex-Hardware-Seq"] == "3"
    assert headers["X-Cortex-Hardware-Action"] == "privacy:capture-api-test"


def test_builtin_ui_routes_and_same_origin_referer(tmp_path, client):
    html = (
        '<!doctype html><html><body>'
        '<script id="terminal-document" type="application/json">'
        + json.dumps("<!doctype html><html><body><div>Terminal OK</div></body></html>")
        + "</script></body></html>"
    )
    (tmp_path / "index.html").write_text(html, encoding="utf-8")

    status, headers, body = client("GET", "/")
    assert status == 200
    assert "text/html" in headers.get("Content-Type", "")
    assert b"terminal-document" in body

    status, headers, body = client("GET", "/terminal")
    assert status == 200
    assert "text/html" in headers.get("Content-Type", "")
    assert b"Terminal OK" in body

    _seed(tmp_path)
    same_origin = {"Referer": "http://127.0.0.1:8000/terminal"}
    status, _, events = client("GET", f"{PREFIX}/capture-api-test/timeline", headers=same_origin)
    assert status == 200
    assert events[1]["asr"][0]["t"] == 0

    status, _, consolidated = client("POST", f"{PREFIX}/capture-api-test/consolidate", {}, headers=same_origin)
    assert status == 200
    assert consolidated["compression_stats"]["ratio"] == consolidated["compression_stats"]["redundancy_percent"]
    _, hw_headers, _ = client("GET", "/api/hardware/status")
    assert hw_headers["X-Cortex-Hardware-Seq"] == "0"
