"""Tests for adaptive window keyframe capture, lossless memory compression, and Gemini recall."""

from __future__ import annotations

import io
import json
import threading
import time
import urllib.error
import urllib.request

import uvicorn
from PIL import Image

from app.api import search
from app.api.server import create_app
from app.capture.screen_sampler import ScreenSampler, WindowInfo
from app.capture.session_store import TimelineStore
from app.vlm.indexer import index_session
from app.vlm.local_vlm import MockVLMBackend


class _FakeClock:
    def __init__(self, wall: float = 1_796_440_000.0) -> None:
        self.wall = float(wall)
        self.mono = 0.0

    def time(self) -> float:
        return self.wall

    def monotonic(self) -> float:
        return self.mono

    def sleep(self, seconds: float) -> None:
        dt = float(seconds)
        self.wall += dt
        self.mono += dt


def _img(val: int) -> Image.Image:
    return Image.new("RGB", (32, 24), (val, val, val))


def test_adaptive_sampler_captures_window_switch_and_throttles_same_window(tmp_path):
    clock = _FakeClock()
    frames_dir = tmp_path / "frames"

    timeline = [
        (0.0, WindowInfo("main.py - VS Code", "Code.exe", 1, 100), _img(20)),
        (0.25, WindowInfo("main.py - VS Code", "Code.exe", 1, 100), _img(22)),  # tiny diff & <1.5s gap -> dup
        (0.50, WindowInfo("Issue #4127 - Edge", "msedge.exe", 2, 200), _img(22)),  # window switch -> instant keyframe!
        (1.00, WindowInfo("Issue #4127 - Edge", "msedge.exe", 2, 200), _img(90)),  # inside 1.5s cooldown -> dup
        (2.10, WindowInfo("Issue #4127 - Edge", "msedge.exe", 2, 200), _img(90)),  # after 1.5s cooldown & big diff -> keyframe!
    ]

    state = {"idx": 0}

    def pick_window() -> WindowInfo:
        t = clock.mono
        chosen = timeline[0][1]
        for ts, win, _ in timeline:
            if t + 1e-6 >= ts:
                chosen = win
        return chosen

    class _Grabber:
        def grab(self, monitor: int = 1):
            t = clock.mono
            chosen = timeline[0][2]
            for ts, _, im in timeline:
                if t + 1e-6 >= ts:
                    chosen = im
            return chosen

    samples = []
    sampler = ScreenSampler(
        frames_dir,
        interval_seconds=0.75,
        grabber=_Grabber(),
        window_provider=pick_window,
        clock=clock.time,
        monotonic=clock.monotonic,
        sleep=clock.sleep,
        adaptive_window=True,
        window_poll_seconds=0.25,
        same_window_diff_threshold=0.018,
        same_window_min_gap_seconds=1.5,
    )
    sampler.run(2.3, samples.append)

    keyframes = [s for s in samples if not s.is_duplicate]
    assert len(keyframes) == 3
    assert keyframes[0].window.process_name == "Code.exe"
    assert keyframes[1].window.process_name == "msedge.exe"
    # Window switch happened at t=0.50 during the wait loop before the 0.75s tick!
    assert keyframes[1].timestamp_ms == int(round((1_796_440_000.0 + 0.50) * 1000.0))
    # An early sample on a switch must leave the regular 0.75 s deadline intact.
    assert any(s.timestamp_ms == int(round((1_796_440_000.0 + 0.75) * 1000.0)) for s in samples)
    assert keyframes[2].window.process_name == "msedge.exe"
    assert keyframes[2].timestamp_ms >= int(round((1_796_440_000.0 + 2.00) * 1000.0))


def test_compress_events_merges_low_strength_and_similar_but_preserves_anchors():
    events = [
        {
            "event_id": 1,
            "time": "10:00:00",
            "recorded_at": 1_700_000_000_000,
            "app": "Edge",
            "window_title": "Docs - PyTorch",
            "kind": "docs",
            "summary": "浏览 PyTorch 官方文档页面",
            "keywords": ["PyTorch", "文档"],
            "salience_score": 0.30,
            "memory_strength": 0.50,
            "base_strength": 0.50,
            "is_starred": False,
            "duration": 5,
            "frame_path": "f1.jpg",
            "asr": [{"t": 0, "text": "先看下文档"}],
            "breakdown": {"visual": 0.1, "speech": 0.2, "semantic": 0.3},
            "category": "doc",
        },
        {
            "event_id": 2,
            "time": "10:00:05",
            "recorded_at": 1_700_000_005_000,
            "app": "Edge",
            "window_title": "Docs - PyTorch",
            "kind": "docs",
            "summary": "继续向下浏览 PyTorch 官方文档",
            "keywords": ["PyTorch", "文档"],
            "salience_score": 0.35,
            "memory_strength": 0.52,
            "base_strength": 0.52,
            "is_starred": False,
            "duration": 6,
            "frame_path": "f2.jpg",
            "asr": [{"t": 1, "text": "先看下文档"}, {"t": 2, "text": "关注显存参数"}],
            "breakdown": {"visual": 0.1, "speech": 0.2, "semantic": 0.35},
            "category": "doc",
        },
        {
            "event_id": 3,
            "time": "10:00:12",
            "recorded_at": 1_700_000_012_000,
            "app": "VS Code",
            "window_title": "train.py - OOM",
            "kind": "traceback",
            "summary": "训练抛出 CUDA OutOfMemoryError",
            "keywords": ["CUDA", "OOM"],
            "salience_score": 0.92,
            "memory_strength": 0.90,
            "base_strength": 0.90,
            "is_starred": False,
            "duration": 10,
            "frame_path": "f3.jpg",
            "asr": [],
            "breakdown": {"visual": 0.8, "speech": 0.0, "semantic": 0.92},
            "category": "code",
        },
        {
            "event_id": 4,
            "time": "10:00:20",
            "recorded_at": 1_700_000_020_000,
            "app": "桌面",
            "window_title": "Desktop",
            "kind": "idle",
            "summary": "桌面空白状态",
            "keywords": ["桌面"],
            "salience_score": 0.15,
            "memory_strength": 0.40,
            "base_strength": 0.40,
            "is_starred": True,  # Starred must never merge!
            "duration": 4,
            "frame_path": "f4.jpg",
            "asr": [],
            "breakdown": {"visual": 0.05, "speech": 0.0, "semantic": 0.15},
            "category": "idle",
        },
        {
            "event_id": 5,
            "time": "10:00:25",
            "recorded_at": 1_700_000_025_000,
            "app": "桌面",
            "window_title": "Desktop",
            "kind": "idle",
            "summary": "桌面空白状态",
            "keywords": ["桌面"],
            "salience_score": 0.15,
            "memory_strength": 0.40,
            "base_strength": 0.40,
            "is_starred": False,
            "duration": 4,
            "frame_path": "f5.jpg",
            "asr": [],
            "breakdown": {"visual": 0.05, "speech": 0.0, "semantic": 0.15},
            "category": "idle",
        },
    ]

    compressed = search.compress_events(events)
    assert len(compressed) == 4
    first = compressed[0]
    assert first["event_id"] == 2  # Higher salience kept as representative
    assert first["merged_count"] == 2
    assert first["summary"].startswith("（已合并 2 条相似/低强度片段 · 10:00:00–10:00:05）")
    assert [row["text"] for row in first["asr"]] == ["先看下文档", "关注显存参数"]
    assert compressed[1]["event_id"] == 3  # High-salience anchor preserved
    assert compressed[2]["event_id"] == 4 and compressed[2]["is_starred"] is True
    assert compressed[3]["event_id"] == 5
    # Idempotence: compressing already-compressed events does not double-prefix.
    assert search.compress_events(compressed)[0]["summary"].count("已合并 2 条") == 1


def test_timeline_and_graph_compact_query_parameter(tmp_path):
    sid = "compact-api-session"
    session_dir = tmp_path / "sessions" / sid
    (session_dir / "frames").mkdir(parents=True)
    for idx in (1, 2, 3):
        (session_dir / "frames" / f"f{idx}.jpg").write_bytes(b"jpg")

    base_ms = 1_796_440_000_000
    with TimelineStore.open(session_dir / "memory.db") as store:
        store.set_meta({"started_at_ms": base_ms, "interval_ms": "1000", "status": "stopped"})
        store.log_event(timestamp_ms=base_ms, frame_path="frames/f1.jpg", window_title="notes.txt - Notepad", frame_diff_score=0.05)
        store.log_event(timestamp_ms=base_ms + 3000, frame_path="frames/f2.jpg", window_title="notes.txt - Notepad", frame_diff_score=0.06)
        store.log_event(timestamp_ms=base_ms + 6000, frame_path="frames/f3.jpg", window_title="Traceback CUDA OOM", frame_diff_score=0.90)

    index_session(tmp_path, sid, MockVLMBackend())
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

        def get_json(path: str):
            with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=3) as resp:
                assert resp.status == 200
                return json.load(resp)

        raw_rows = get_json(f"/api/sessions/{sid}/timeline")
        assert len(raw_rows) == 3

        compact_rows = get_json(f"/api/sessions/{sid}/timeline?compact=1")
        assert len(compact_rows) == 2
        assert compact_rows[0]["merged_count"] == 2

        compact_graph = get_json(f"/api/sessions/{sid}/graph?compact=1")
        assert len(compact_graph["nodes"]) == 2
    finally:
        server.should_exit = True
        thread.join(4)


def test_recall_smart_uses_gemini_config_retries_429_filters_bad_ids_and_falls_back(monkeypatch):
    events = [
        {
            "event_id": 11,
            "time": "10:04:00",
            "app": "VS Code",
            "window_title": "train.py",
            "kind": "traceback",
            "summary": "第 1 步训练触发 CUDA OOM，显存不足",
            "keywords": ["CUDA", "OOM", "batch_size"],
            "salience_score": 0.92,
            "memory_strength": 0.90,
            "is_starred": True,
            "asr": [],
        },
        {
            "event_id": 12,
            "time": "10:06:00",
            "app": "Edge",
            "window_title": "Issue #4127",
            "kind": "issue",
            "summary": "查看 GitHub Issue #4127 减小 batch_size",
            "keywords": ["Issue #4127", "batch_size"],
            "salience_score": 0.80,
            "memory_strength": 0.83,
            "is_starred": False,
            "asr": [],
        },
    ]

    monkeypatch.setenv("CORTEX_VLM_BACKEND", "openai")
    monkeypatch.setenv("CORTEX_VLM_BASE_URL", "https://api.openai-next.com")
    monkeypatch.setenv("CORTEX_VLM_API_KEY", "test-fake-key")
    monkeypatch.setenv("CORTEX_VLM_MODEL", "gemini-4-hydrogen")

    attempts = []

    class _FakeResp:
        def __init__(self, payload: bytes) -> None:
            self._payload = payload

        def read(self) -> bytes:
            return self._payload

        def close(self) -> None:
            pass

    def fake_urlopen(request, timeout=None):
        attempts.append((request.full_url, request.get_header("Authorization"), json.loads(request.data.decode("utf-8"))))
        if len(attempts) == 1:
            raise urllib.error.HTTPError(
                request.full_url, 429, "Too Many Requests", {}, io.BytesIO(b"rate limited")
            )
        content = json.dumps({
            "answer": "10:06 你在 Edge 查看了 Issue #4127，建议减小 batch_size 来解决 10:04 的 CUDA OOM。",
            "hits": [
                {"event_id": 9999, "score": 0.99, "reason": "不存在的 ID 应被过滤"},
                {"event_id": 12, "score": 0.91, "reason": "对应 Issue #4127 方案"},
            ],
        })
        return _FakeResp(json.dumps({"choices": [{"message": {"content": content}}]}).encode("utf-8"))

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    res = search.recall_with_llm("刚才 CUDA 报错后查了什么方案？", events, sleep=lambda _s: None)
    assert res is not None
    assert res["provider"] == "gemini"
    assert len(attempts) == 2
    assert attempts[0][0] == "https://api.openai-next.com/v1/chat/completions"
    assert attempts[0][1] == "Bearer test-fake-key"
    assert attempts[0][2]["model"] == "gemini-4-hydrogen"
    assert [h["event_id"] for h in res["hits"]] == [12]

    # Network failure falls back gracefully to local recall().
    monkeypatch.setattr(urllib.request, "urlopen", lambda *_a, **_kw: (_ for _ in ()).throw(urllib.error.URLError("down")))
    fallback = search.recall_smart("CUDA OOM", events)
    assert "hits" in fallback and len(fallback["hits"]) >= 1
    assert fallback.get("provider") is None
