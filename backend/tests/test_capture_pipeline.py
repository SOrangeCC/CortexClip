"""Offline tests for the multimodal capture foundation.

No screen, no audio device and no FFmpeg is touched.  The screen is a fake
grabber (plus a fake ``mss`` module for the real BGRA conversion path) and
FFmpeg is a fake process factory that writes a placeholder chunk.  The full
runner is exercised end to end with injected clocks, so the tests are
deterministic and pass on a headless machine.

Temporary folders are created under ``tests/.tmp`` with default permissions
rather than through pytest's ``tmp_path``: pytest creates its basetemp with
``mode=0o700``, which the Windows sandbox this workspace runs under turns into
a folder the same process cannot list afterwards.
"""

from __future__ import annotations

import importlib
import itertools
import json
import os
import shutil
import sqlite3
import sys
import types
from pathlib import Path

import pytest
from PIL import Image

from app.capture import screen_sampler
from app.capture.audio_recorder import (
    AudioInputSpec,
    AudioRecorder,
    build_segment_args,
    list_dshow_audio_devices,
    parse_dshow_devices,
    resolve_input_specs,
    segment_filename,
)
from app.capture.errors import CaptureUnavailable
from app.capture.runner import new_session_id, run_capture
from app.capture.screen_sampler import (
    ScreenSampler,
    WindowInfo,
    frame_fingerprint,
    grid_difference,
    is_duplicate_frame,
    MssGrabber,
)
from app.capture.session_store import (
    REQUIRED_COLUMNS,
    TimelineStore,
    resolve_media_path,
)
from app.cli.main import main
from app.storage import paths

_TMP_ROOT = Path(__file__).resolve().parent / ".test-tmp"
_COUNTER = itertools.count(1)


@pytest.fixture()
def workdir():
    """A scratch folder with default permissions (see the module docstring)."""
    _TMP_ROOT.mkdir(parents=True, exist_ok=True)
    path = _TMP_ROOT / f"capture-{os.getpid()}-{next(_COUNTER)}"
    path.mkdir()
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)


# --- fixtures and fakes ------------------------------------------------------

class FakeClock:
    """One clock for wall time and the monotonic schedule; sleeping advances it."""

    def __init__(self, wall: float = 1_700_000_000.0) -> None:
        self.wall = float(wall)
        self.mono = 0.0

    def time(self) -> float:
        return self.wall

    def monotonic(self) -> float:
        return self.mono

    def sleep(self, seconds: float) -> None:
        seconds = float(seconds)
        self.wall += seconds
        self.mono += seconds


class FakeGrabber:
    """Returns the next queued image, then repeats the last one."""

    def __init__(self, images) -> None:
        self.images = list(images)
        self.calls = 0

    def grab(self, monitor: int = 1):
        image = self.images[min(self.calls, len(self.images) - 1)]
        self.calls += 1
        return image


def _solid(color: int = 0, size=(64, 48)) -> Image.Image:
    return Image.new("RGB", size, (color, color, color))


def _window(title: str = "notes.txt - Notepad", process: str = "notepad.exe"):
    return lambda: WindowInfo(title=title, process_name=process, pid=1234, hwnd=42)


def _sampler(workdir: Path, clock: FakeClock, images, **overrides) -> ScreenSampler:
    options = dict(
        interval_seconds=1.0,
        grabber=FakeGrabber(images),
        window_provider=_window(),
        clock=clock.time,
        monotonic=clock.monotonic,
        sleep=clock.sleep,
    )
    options.update(overrides)
    return ScreenSampler(workdir / "frames", **options)


# --- fingerprints and sampler ------------------------------------------------

def test_identical_frames_have_no_difference():
    first = frame_fingerprint(_solid(0))
    second = frame_fingerprint(_solid(0))
    assert first.dhash == second.dhash
    assert first.hex == second.hex
    assert grid_difference(first.grid, second.grid) == 0.0
    assert is_duplicate_frame(first, second) is True
    assert is_duplicate_frame(None, first) is False


def test_different_frames_are_not_duplicates():
    black = frame_fingerprint(_solid(0))
    white = frame_fingerprint(_solid(255))
    assert grid_difference(black.grid, white.grid) == pytest.approx(1.0)
    assert is_duplicate_frame(black, white) is False


def test_sampler_keeps_the_heartbeat_but_writes_one_keyframe(workdir):
    clock = FakeClock()
    sampler = _sampler(workdir, clock, [_solid(0)])
    samples = []

    ticks = sampler.run(3.0, samples.append)

    assert ticks == 3
    assert len(samples) == 3
    assert [sample.is_duplicate for sample in samples] == [False, True, True]
    assert [sample.frame_path is None for sample in samples] == [False, True, True]
    assert samples[0].window.title == "notes.txt - Notepad"
    assert samples[0].window.process_name == "notepad.exe"
    assert samples[0].frame_path.startswith("frames/")
    assert len(list((workdir / "frames").glob("*.jpg"))) == 1


def test_sampler_writes_a_changed_frame(workdir):
    clock = FakeClock()
    sampler = _sampler(workdir, clock, [_solid(0), _solid(0), _solid(255)])
    samples = []

    sampler.run(3.0, samples.append)

    assert [sample.is_duplicate for sample in samples] == [False, True, False]
    assert samples[2].frame_diff_score == pytest.approx(1.0)
    assert len(list((workdir / "frames").glob("*.jpg"))) == 2


def test_sampler_encodes_jpeg_at_the_configured_quality(workdir, monkeypatch):
    saved = {}
    real_save = Image.Image.save

    def spy(self, fp, format=None, **params):
        saved.update(params)
        return real_save(self, fp, format, **params)

    monkeypatch.setattr(Image.Image, "save", spy)
    clock = FakeClock()
    sampler = _sampler(workdir, clock, [_solid(0)], jpeg_quality=85)

    sample = sampler.capture()

    assert saved.get("quality") == 85
    path = workdir / "frames" / Path(sample.frame_path).name
    with Image.open(path) as image:
        assert image.format == "JPEG"
        assert image.size == (64, 48)


def test_mss_grabber_converts_bgra_to_rgb(workdir, monkeypatch):
    width = height = 8
    shot = types.SimpleNamespace(
        size=(width, height),
        bgra=bytes([0, 0, 0, 255]) * (width * height),  # opaque black, BGRA order
    )

    class FakeSession:
        monitors = [
            {"left": 0, "top": 0, "width": width, "height": height},
            {"left": 0, "top": 0, "width": width, "height": height},
        ]

        def __enter__(self):
            return self

        def __exit__(self, *exc_info):
            return False

        def grab(self, monitor):
            return shot

    monkeypatch.setitem(sys.modules, "mss", types.SimpleNamespace(mss=FakeSession))
    sampler = ScreenSampler(
        workdir / "frames", grabber=MssGrabber(), window_provider=_window(),
    )

    sample = sampler.capture()

    assert sample.frame_path is not None
    with Image.open(workdir / "frames" / Path(sample.frame_path).name) as image:
        assert image.getpixel((0, 0)) == (0, 0, 0)


def test_missing_screen_backend_is_a_prerequisite_error(monkeypatch):
    monkeypatch.setitem(sys.modules, "mss", None)
    with pytest.raises(CaptureUnavailable):
        screen_sampler.ensure_screen_backend()


def test_sampler_rejects_a_nonpositive_interval(workdir):
    with pytest.raises(ValueError):
        ScreenSampler(workdir / "frames", interval_seconds=0)


# --- session store -----------------------------------------------------------

def test_timeline_store_is_wal_and_round_trips(workdir):
    db_path = workdir / "sessions" / "s1" / "memory.db"
    store = TimelineStore.open(db_path)
    try:
        assert store.journal_mode() == "wal"
        event_id = store.log_event(
            timestamp_ms=1_700_000_000_000,
            window_title="Editor",
            frame_path="frames/a.jpg",
            frame_diff_score=0.0,
            audio_segment_path="audio/seg_000001_0.mkv",
            audio_offset_ms=500,
            process_name="notepad.exe",
            fingerprint="deadbeef",
        )
        assert event_id == 1
        event = store.last_event()
        assert event is not None
        assert event.event_id == event_id
        assert event.window_title == "Editor"
        assert event.frame_path == "frames/a.jpg"
        assert event.audio_segment_path == "audio/seg_000001_0.mkv"
        assert event.audio_offset_ms == 500
        assert event.process_name == "notepad.exe"
        assert event.is_duplicate is False
        assert store.count() == 1
    finally:
        store.close()

    with sqlite3.connect(db_path) as connection:
        columns = {
            row[1] for row in connection.execute("PRAGMA table_info(timeline_events)")
        }
    assert set(REQUIRED_COLUMNS) <= columns


def test_timeline_store_orders_filters_and_keeps_meta(workdir):
    store = TimelineStore.open(workdir / "memory.db")
    try:
        for index in range(4):
            store.log_event(
                timestamp_ms=1_000 + index * 1_000,
                window_title=f"window-{index}",
                frame_path=None if index % 2 else f"frames/{index}.jpg",
                is_duplicate=bool(index % 2),
            )
        assert [event.timestamp_ms for event in store.events()] == [
            1_000, 2_000, 3_000, 4_000,
        ]
        assert [event.event_id for event in store.events(after_id=2)] == [3, 4]
        assert [event.event_id for event in store.events(since_ms=3_000)] == [3, 4]
        assert [event.event_id for event in store.events(only_keyframes=True)] == [1, 3]
        assert [event.event_id for event in store.events(limit=2)] == [1, 2]
        assert store.count(only_keyframes=True) == 2

        store.set_meta({"session_id": "s1", "warnings": ["no audio"], "ticks": 4})
        assert store.get_meta("session_id") == "s1"
        assert store.get_meta("ticks") == "4"
        assert json.loads(store.get_meta("warnings")) == ["no audio"]
        assert store.meta()["session_id"] == "s1"
    finally:
        store.close()


def test_media_paths_resolve_against_the_session(workdir):
    session = workdir / "sessions" / "s1"
    assert resolve_media_path(session, "frames/a.jpg") == session / "frames" / "a.jpg"
    assert resolve_media_path(session, None) is None
    absolute = workdir / "elsewhere.jpg"
    assert resolve_media_path(session, str(absolute)) == absolute


# --- audio -------------------------------------------------------------------

_DshowOutput = (
    b'[dshow @ 000001] "Stereo Mix (Realtek(R) Audio)" (audio)\n'
    b'[dshow @ 000001] "Microphone (USB Audio Device)" (audio)\n'
    b'[dshow @ 000001] "HD Webcam" (video)\n'
)


def test_build_segment_args_pins_duration_format_and_device(workdir):
    spec = AudioInputSpec("system-loopback", "dshow", "virtual-audio-capturer")
    out = workdir / "audio" / "seg_000001.mkv"

    args = build_segment_args(spec, out, 30.0)

    assert args[0] == "ffmpeg"
    assert args[args.index("-f") + 1] == "dshow"
    assert "audio=virtual-audio-capturer" in args
    assert args[args.index("-t") + 1] == "30.000"
    assert "aac" in args
    assert args[-1] == str(out)

    wav = build_segment_args(spec, out.with_suffix(".wav"), 5, fmt="wav")
    assert "pcm_s16le" in wav
    assert wav[-1].endswith(".wav")


def test_parse_and_rank_dshow_devices():
    assert parse_dshow_devices(_DshowOutput.decode()) == [
        "Stereo Mix (Realtek(R) Audio)",
        "Microphone (USB Audio Device)",
    ]

    def fake_run(args, **kwargs):
        assert "-list_devices" in args
        return types.SimpleNamespace(stderr=_DshowOutput, returncode=1)

    specs = resolve_input_specs("ffmpeg", run=fake_run)
    assert [spec.name for spec in specs] == ["system-loopback", "microphone"]
    assert specs[0].device.startswith("Stereo Mix")
    assert list_dshow_audio_devices("ffmpeg", run=fake_run) == [
        "Stereo Mix (Realtek(R) Audio)",
        "Microphone (USB Audio Device)",
    ]


def test_segment_filename_is_ordered_and_carries_the_epoch():
    assert segment_filename(1, 1_700_000_000_000) == "seg_000001_1700000000000.mkv"
    assert segment_filename(12, 5, "wav") == "seg_000012_5.wav"


class FakeProcess:
    """A stand-in for ``subprocess.Popen`` that writes a placeholder chunk."""

    def __init__(self, args, clock: FakeClock, seconds: float,
                 returncode: int = 0, write: bool = True) -> None:
        self.args = list(args)
        self.returncode = returncode
        self.terminated = False
        self.killed = False
        self._clock = clock
        self._seconds = seconds
        self._write = write

    def wait(self, timeout=None):
        self._clock.sleep(self._seconds)
        if self._write and self.returncode == 0:
            target = Path(self.args[-1])
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"fake-audio")
        return self.returncode

    def poll(self):
        return self.returncode

    def terminate(self):
        self.terminated = True
        self.returncode = 1

    def kill(self):
        self.killed = True
        self.returncode = 1


def _device_of(args):
    for argument in args:
        if argument.startswith("audio="):
            return argument[len("audio="):]
    return ""


def _make_spawn(clock: FakeClock, *, seconds: float = 30.0, fail_devices=()):
    calls = []

    def spawn(args, **kwargs):
        calls.append(list(args))
        returncode = 1 if _device_of(args) in fail_devices else 0
        return FakeProcess(args, clock, seconds, returncode=returncode)

    spawn.calls = calls
    return spawn


def test_audio_recorder_segments_and_aligns_to_wall_clock(workdir):
    clock = FakeClock(1_700_000_000.0)
    spawn = _make_spawn(clock)
    recorder = AudioRecorder(
        workdir / "audio",
        segment_seconds=30.0,
        specs=[AudioInputSpec("system-loopback", "dshow", "virtual-audio-capturer")],
        spawn=spawn,
        clock=clock.time,
    )

    first = recorder.record_segment()

    assert first.status == "complete"
    assert first.path.exists()
    assert first.path.name == "seg_000001_1700000000000.mkv"
    assert first.duration_seconds == 30.0
    assert first.relative_path == "audio/seg_000001_1700000000000.mkv"
    assert recorder.segment_at(1_700_000_012.0) == (
        "audio/seg_000001_1700000000000.mkv", 12_000,
    )
    assert recorder.segment_at(1_700_000_030.0) is None  # half-open end
    assert recorder.segment_at(1_699_999_999.0) is None  # before the session

    second = recorder.record_segment()
    assert second.index == 2
    assert recorder.segment_at(1_700_000_040.0) == (second.relative_path, 10_000)


def test_audio_recorder_falls_back_from_loopback_to_microphone(workdir):
    clock = FakeClock()
    loopback = AudioInputSpec("system-loopback", "dshow", "virtual-audio-capturer")
    microphone = AudioInputSpec("microphone", "dshow", "Microphone (USB Audio Device)")
    spawn = _make_spawn(clock, fail_devices={"virtual-audio-capturer"})
    recorder = AudioRecorder(
        workdir / "audio",
        segment_seconds=30.0,
        specs=[loopback, microphone],
        spawn=spawn,
        clock=clock.time,
    )

    segment = recorder.record_segment()

    assert segment.status == "complete"
    assert segment.device == microphone.device
    assert recorder.active_spec == microphone
    assert len(spawn.calls) == 2
    assert _device_of(spawn.calls[0]) == "virtual-audio-capturer"


def test_audio_recorder_reports_every_device_failing(workdir):
    clock = FakeClock()
    specs = [
        AudioInputSpec("system-loopback", "dshow", "a"),
        AudioInputSpec("microphone", "dshow", "b"),
    ]
    recorder = AudioRecorder(
        workdir / "audio",
        segment_seconds=30.0,
        specs=specs,
        spawn=_make_spawn(clock, fail_devices={"a", "b"}),
        clock=clock.time,
    )

    segment = recorder.record_segment()

    assert segment.status == "failed"
    assert "FFmpeg exited 1" in segment.error
    assert recorder.segment_at(segment.started_at) is None


# --- runner ------------------------------------------------------------------

def test_run_capture_writes_timeline_and_keyframes(workdir):
    clock = FakeClock()
    summary = run_capture(
        workdir,
        "s1",
        duration=3.0,
        interval=1.0,
        audio=False,
        grabber=FakeGrabber([_solid(0)]),
        window_provider=_window(),
        clock=clock.time,
        monotonic=clock.monotonic,
        sleep=clock.sleep,
    )

    assert summary.status == "stopped"
    assert summary.ticks == 3
    assert summary.keyframes == 1
    assert summary.duplicates == 2
    assert summary.events == 3
    assert summary.audio is False
    assert summary.elapsed_seconds == 3.0
    assert summary.session_dir == str(workdir / "sessions" / "s1")

    frames = Path(summary.frames_dir)
    assert [path.name for path in frames.glob("*.jpg")] == [
        "frame_000001_1700000000000.jpg",
    ]

    store = TimelineStore.open(summary.memory_db)
    try:
        assert store.journal_mode() == "wal"
        events = store.events()
        assert [event.is_duplicate for event in events] == [False, True, True]
        assert events[0].frame_path == "frames/frame_000001_1700000000000.jpg"
        assert events[1].frame_path is None
        assert events[0].window_title == "notes.txt - Notepad"
        assert events[0].process_name == "notepad.exe"
        assert store.get_meta("session_id") == "s1"
        assert store.get_meta("status") == "stopped"
        assert store.get_meta("ticks") == "3"
    finally:
        store.close()


class FakeRecorder:
    """A recorder that reports one open chunk for every instant."""

    instances = []

    def __init__(self, audio_dir, segment_seconds=30.0, ffmpeg="ffmpeg"):
        self.audio_dir = Path(audio_dir)
        self.segment_seconds = segment_seconds
        self.started = False
        self.stopped = False
        FakeRecorder.instances.append(self)

    def start(self):
        self.started = True

    def stop(self):
        self.stopped = True

    def segments(self):
        return [{"index": 1}]

    def segment_at(self, epoch_seconds):
        return "audio/seg_000001_0.mkv", 0


def test_run_capture_aligns_events_to_audio_chunks(workdir):
    FakeRecorder.instances.clear()
    clock = FakeClock()
    summary = run_capture(
        workdir,
        "s-audio",
        duration=2.0,
        interval=1.0,
        audio=True,
        grabber=FakeGrabber([_solid(0)]),
        window_provider=_window(),
        recorder_factory=FakeRecorder,
        clock=clock.time,
        monotonic=clock.monotonic,
        sleep=clock.sleep,
    )

    assert summary.audio is True
    assert summary.audio_segments == 1
    recorder = FakeRecorder.instances[0]
    assert recorder.started is True
    assert recorder.stopped is True

    store = TimelineStore.open(summary.memory_db)
    try:
        events = store.events()
    finally:
        store.close()
    assert len(events) == 2
    assert all(event.audio_segment_path == "audio/seg_000001_0.mkv" for event in events)
    assert all(event.audio_offset_ms == 0 for event in events)


def test_run_capture_suffixes_a_colliding_timestamp(workdir):
    clock = FakeClock()
    options = dict(
        duration=0,
        audio=False,
        grabber=FakeGrabber([_solid(0)]),
        clock=clock.time,
        monotonic=clock.monotonic,
        sleep=clock.sleep,
    )

    first = run_capture(workdir, **options)
    second = run_capture(workdir, **options)

    assert first.session_id.startswith("capture-")
    assert second.session_id == f"{first.session_id}-2"
    assert new_session_id(workdir, clock.time).endswith("-3")


# --- CLI ---------------------------------------------------------------------

class _FakeSummary:
    def to_dict(self):
        return {"session_id": "s1", "status": "stopped"}


def test_cli_capture_passes_every_option(monkeypatch, workdir, capsys):
    cli = importlib.import_module("app.cli.main")
    captured = {}

    def fake_run_capture(root, session_id=None, **kwargs):
        captured["root"] = root
        captured["session_id"] = session_id
        captured.update(kwargs)
        return _FakeSummary()

    monkeypatch.setattr(cli, "run_capture", fake_run_capture)

    code = main([
        "--root", str(workdir), "capture",
        "--session-id", "s9",
        "--duration", "12.5",
        "--interval", "0.5",
        "--segment-seconds", "10",
        "--quality", "80",
        "--no-audio",
    ])

    assert code == 0
    assert captured["root"] == workdir
    assert captured["session_id"] == "s9"
    assert captured["duration"] == 12.5
    assert captured["interval"] == 0.5
    assert captured["segment_seconds"] == 10.0
    assert captured["jpeg_quality"] == 80
    assert captured["audio"] is False
    assert captured["screen"] is True
    assert json.loads(capsys.readouterr().out) == {
        "session_id": "s1", "status": "stopped",
    }


def test_cli_capture_reports_a_missing_prerequisite(monkeypatch, workdir, capsys):
    cli = importlib.import_module("app.cli.main")

    def boom(*args, **kwargs):
        raise CaptureUnavailable("mss is required for screen capture")

    monkeypatch.setattr(cli, "run_capture", boom)

    code = main(["--root", str(workdir), "capture", "--duration", "1"])

    assert code == 2
    assert "mss is required" in capsys.readouterr().err


def test_cli_capture_refuses_nothing_to_capture(workdir, capsys):
    code = main([
        "--root", str(workdir), "capture", "--no-screen", "--no-audio",
    ])
    assert code == 2
    assert "at least one" in capsys.readouterr().err


# --- layout ------------------------------------------------------------------

def test_capture_layout_lives_under_sessions(workdir):
    assert paths.session_dir(workdir, "s1") == workdir / "sessions" / "s1"
    assert paths.frames_dir(workdir, "s1") == workdir / "sessions" / "s1" / "frames"
    assert paths.audio_dir(workdir, "s1") == workdir / "sessions" / "s1" / "audio"
    assert paths.memory_db_path(workdir, "s1") == (
        workdir / "sessions" / "s1" / "memory.db"
    )
