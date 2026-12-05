import hashlib
import hmac
import json
import threading
import time
import urllib.error
import urllib.request
from io import BytesIO
from urllib.parse import parse_qs, urlsplit

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("uvicorn")
Image = pytest.importorskip("PIL.Image")

import uvicorn

from app.api.server import create_app
from app.asr.backend import FakeASRBackend
from app.asr.capture_asr import run_asr_for_capture
from app.capture.session_store import TimelineStore
from app.vlm.indexer import index_session
from app.vlm.local_vlm import MockVLMBackend

from test_capture_asr import _write_wav

ORIGIN = 1_796_440_000_000
PREFIX = "/api/sessions"
TOKEN = "showcase-secret-token-123"


def _make_jpeg_bytes(width: int = 1280, height: int = 720) -> bytes:
    img = Image.new("RGB", (width, height), color=(32, 96, 160))
    buf = BytesIO()
    img.save(buf, format="JPEG", quality=90)
    return buf.getvalue()


def _seed_with_real_images(root):
    directory = root / "sessions" / "showcase-sess"
    (directory / "audio").mkdir(parents=True)
    (directory / "frames").mkdir()
    jpeg_bytes = _make_jpeg_bytes(1280, 720)
    with TimelineStore.open(directory / "memory.db") as store:
        store.set_meta({"started_at_ms": ORIGIN, "interval_ms": "3000", "segment_ms": "30000"})
        for number, offset, title in [
            (1, 0, "GitHub Issue #7 CUDA"),
            (2, 309_000, "CUDA error traceback"),
        ]:
            frame = f"frames/frame_{number:06d}_{ORIGIN + offset}.jpg"
            audio = f"audio/seg_{number:06d}_{ORIGIN + offset}.wav"
            (directory / frame).write_bytes(jpeg_bytes)
            _write_wav(directory / audio)
            store.log_event(
                timestamp_ms=ORIGIN + offset,
                frame_path=frame,
                window_title=title,
                audio_segment_path=audio,
                audio_offset_ms=0,
                frame_diff_score=0.2,
            )
        store.log_event(timestamp_ms=ORIGIN + 312_000, is_duplicate=True)
    run_asr_for_capture(root, directory.name, FakeASRBackend())
    assert index_session(root, directory.name, MockVLMBackend()).asr_segments_used == 2
    return directory


def _start_server(tmp_path):
    app = create_app(tmp_path)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="error"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 4
    while not server.started and thread.is_alive() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert server.started
    port = server.servers[0].sockets[0].getsockname()[1]

    def call(method, path, body=None, headers=None):
        req_headers = dict(headers or {})
        if body is not None and "Content-Type" not in req_headers:
            req_headers["Content-Type"] = "application/json"
        request = urllib.request.Request(
            f"http://127.0.0.1:{port}{path}",
            method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers=req_headers,
        )
        try:
            response = urllib.request.urlopen(request, timeout=3)
        except urllib.error.HTTPError as exc:
            response = exc
        with response:
            data = response.read()
            if response.headers.get_content_type() == "application/json":
                data = json.loads(data)
            return response.status, response.headers, data

    return server, thread, port, call


@pytest.fixture
def disabled_client(tmp_path, monkeypatch):
    monkeypatch.delenv("CORTEX_SHOWCASE_ENABLE", raising=False)
    monkeypatch.delenv("CORTEX_SHOWCASE_TOKEN", raising=False)
    monkeypatch.delenv("CORTEX_SHOWCASE_HOSTS", raising=False)
    monkeypatch.delenv("CORTEX_SHOWCASE_PUBLIC_ORIGIN", raising=False)
    server, thread, _, call = _start_server(tmp_path)
    try:
        yield call
    finally:
        server.should_exit = True
        thread.join(4)
        assert not thread.is_alive()


@pytest.fixture
def showcase_client(tmp_path, monkeypatch):
    monkeypatch.setenv("CORTEX_SHOWCASE_ENABLE", "1")
    monkeypatch.setenv("CORTEX_SHOWCASE_TOKEN", TOKEN)
    monkeypatch.setenv("CORTEX_SHOWCASE_HOSTS", "demo.cortexclip.test")
    monkeypatch.setenv("CORTEX_SHOWCASE_PUBLIC_ORIGIN", "https://api.cortexclip.test")
    server, thread, _, call = _start_server(tmp_path)
    try:
        yield call
    finally:
        server.should_exit = True
        thread.join(4)
        assert not thread.is_alive()


def test_showcase_disabled_by_default(tmp_path, disabled_client):
    _seed_with_real_images(tmp_path)
    assert disabled_client("GET", PREFIX)[0] == 200
    assert disabled_client("GET", PREFIX, headers={"Host": "demo.cortexclip.test"})[0] == 403
    assert disabled_client("GET", PREFIX, headers={"Authorization": f"Bearer {TOKEN}"})[0] == 403
    assert disabled_client("GET", PREFIX, headers={"X-Cortex-Showcase-Token": TOKEN})[0] == 403
    assert disabled_client("GET", f"{PREFIX}/showcase-sess/frames/x.jpg?exp=9999999999&sig=abc")[0] == 403


def test_showcase_readonly_routes_and_signed_resized_frames(tmp_path, showcase_client):
    directory = _seed_with_real_images(tmp_path)
    sid = directory.name
    bearer = {"Host": "demo.cortexclip.test", "Authorization": f"Bearer {TOKEN}"}
    alt_header = {"Host": "demo.cortexclip.test", "X-Cortex-Showcase-Token": TOKEN}

    # 1. GET /api/sessions
    status, _, sessions_list = showcase_client("GET", PREFIX, headers=bearer)
    assert status == 200
    assert sessions_list[0]["session_id"] == sid

    # 2. GET /api/sessions/{id}/timeline -> signed URLs with public origin, w=480, player offsets
    status, _, events = showcase_client("GET", f"{PREFIX}/demo-session-001/timeline", headers=alt_header)
    assert status == 200
    assert len(events) == 2
    assert events[1]["asr"][0]["t"] == 0
    frame_url = events[1]["frame_path"]
    assert frame_url.startswith(f"https://api.cortexclip.test{PREFIX}/{sid}/frames/")
    parsed = urlsplit(frame_url)
    qs = parse_qs(parsed.query)
    assert set(qs) == {"exp", "sig", "w"}
    assert qs["w"] == ["480"]

    # 3. GET /api/sessions/{id}/graph
    status, _, graph_data = showcase_client("GET", f"{PREFIX}/{sid}/graph", headers=bearer)
    assert status == 200
    assert {n["id"] for n in graph_data["nodes"]} == {1, 2}

    # 4. GET /api/sessions/{id}/proactive-hint
    status, _, hint_data = showcase_client("GET", f"{PREFIX}/{sid}/proactive-hint?current_event_id=2", headers=bearer)
    assert status == 200
    assert "triggered" in hint_data

    # 5. GET /api/sessions/{id}/consolidate (pure read-only: no SLEEP mode or hardware seq bump)
    status, _, consolidate_data = showcase_client("GET", f"{PREFIX}/{sid}/consolidate", headers=bearer)
    assert status == 200
    cstats = consolidate_data["compression_stats"]
    assert cstats["ratio"] == cstats["redundancy_percent"]

    # 6. POST /api/sessions/{id}/recall
    status, _, recall_data = showcase_client("POST", f"{PREFIX}/{sid}/recall", {"query": "CUDA error"}, headers=bearer)
    assert status == 200
    assert recall_data["hits"][0]["event_id"] == 2

    # OPTIONS on /api/... is allowed without token
    opt_status, _, _ = showcase_client("OPTIONS", PREFIX, headers={"Host": "demo.cortexclip.test"})
    assert opt_status != 401 and opt_status != 403

    # 7. GET /api/hardware/status (unchanged mode and seq == 0 after GET /consolidate)
    status, hw_headers, hw_status = showcase_client("GET", "/api/hardware/status", headers=bearer)
    assert status == 200
    assert hw_status["m"] != "SLEEP"
    assert hw_headers["X-Cortex-Hardware-Seq"] == "0"

    # 8. GET /api/hardware/session
    status, _, hw_sess = showcase_client("GET", "/api/hardware/session", headers=bearer)
    assert status == 200
    assert hw_sess["session_id"] == sid

    # 9. Signed GET (and HEAD) /api/sessions/{id}/frames/{file} WITHOUT Authorization header -> resized JPEG
    signed_path = f"{parsed.path}?{parsed.query}"
    status, frame_headers, frame_body = showcase_client(
        "GET", signed_path, headers={"Host": "demo.cortexclip.test"}
    )
    assert status == 200
    assert frame_headers.get_content_type() == "image/jpeg"
    assert frame_headers.get("Cache-Control") == "private, max-age=300"
    with Image.open(BytesIO(frame_body)) as img:
        assert max(img.size) <= 480
        assert img.size == (480, 270)

    head_status, _, _ = showcase_client("HEAD", signed_path, headers={"Host": "demo.cortexclip.test"})
    assert head_status == 200


def test_showcase_auth_errors_and_frame_signature_checks(tmp_path, showcase_client):
    directory = _seed_with_real_images(tmp_path)
    sid = directory.name
    frame_name = next((directory / "frames").glob("*.jpg")).name
    host_only = {"Host": "demo.cortexclip.test"}

    # Missing or wrong token -> 401
    assert showcase_client("GET", PREFIX, headers=host_only)[0] == 401
    assert showcase_client("GET", PREFIX, headers={**host_only, "Authorization": "Bearer wrong"})[0] == 401
    assert showcase_client("GET", PREFIX, headers={**host_only, "X-Cortex-Showcase-Token": "wrong"})[0] == 401

    # Unlisted host -> 403 even with valid token
    assert showcase_client("GET", PREFIX, headers={"Host": "evil.example.com", "Authorization": f"Bearer {TOKEN}"})[0] == 403

    # Expired frame sig -> 401
    expired_exp = int(time.time()) - 10
    expired_sig = hmac.new(
        TOKEN.encode("utf-8"),
        f"{sid}:{frame_name}:{expired_exp}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()[:32]
    assert showcase_client(
        "GET", f"{PREFIX}/{sid}/frames/{frame_name}?exp={expired_exp}&sig={expired_sig}", headers=host_only
    )[0] == 401

    # Tampered frame sig -> 401
    future_exp = int(time.time()) + 600
    assert showcase_client(
        "GET", f"{PREFIX}/{sid}/frames/{frame_name}?exp={future_exp}&sig=00000000000000000000000000000000", headers=host_only
    )[0] == 401

    # Non-int exp -> 401
    assert showcase_client(
        "GET", f"{PREFIX}/{sid}/frames/{frame_name}?exp=notanint&sig=abcdef", headers=host_only
    )[0] == 401


def test_showcase_denies_all_mutating_and_ui_routes(tmp_path, showcase_client):
    directory = _seed_with_real_images(tmp_path)
    sid = directory.name
    (tmp_path / "index.html").write_text("<html></html>", encoding="utf-8")

    headers_variants = [
        {"Host": "demo.cortexclip.test", "Authorization": f"Bearer {TOKEN}"},
        {"Authorization": f"Bearer {TOKEN}"},
        {"X-Cortex-Showcase-Token": TOKEN},
    ]

    for headers in headers_variants:
        assert showcase_client("POST", f"{PREFIX}/{sid}/record/start", {"duration": 5}, headers=headers)[0] == 403
        assert showcase_client("POST", f"{PREFIX}/{sid}/record/stop", headers=headers)[0] == 403
        assert showcase_client("GET", f"{PREFIX}/{sid}/record/status", headers=headers)[0] == 403
        assert showcase_client("POST", f"{PREFIX}/{sid}/events/latest/star", {"starred": True}, headers=headers)[0] == 403
        assert showcase_client("DELETE", f"{PREFIX}/{sid}/recent?minutes=5", headers=headers)[0] == 403
        assert showcase_client("GET", f"{PREFIX}/{sid}/export", headers=headers)[0] == 403
        assert showcase_client("GET", f"{PREFIX}/{sid}/export/status", headers=headers)[0] == 403
        assert showcase_client("GET", f"{PREFIX}/{sid}/export/download", headers=headers)[0] == 403
        assert showcase_client("POST", "/api/hardware/decay", {"delta": 1}, headers=headers)[0] == 403
        assert showcase_client("POST", "/api/hardware/session", {"session_id": sid}, headers=headers)[0] == 403
        assert showcase_client("POST", f"{PREFIX}/{sid}/consolidate", {}, headers=headers)[0] == 403
        assert showcase_client("GET", "/", headers=headers)[0] == 403
        assert showcase_client("GET", "/terminal", headers=headers)[0] == 403
