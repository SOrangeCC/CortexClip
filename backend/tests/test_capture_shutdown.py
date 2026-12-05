"""Shutdown and failure paths with synthetic capture devices."""

import subprocess
from threading import Event, RLock, Thread, current_thread
from types import SimpleNamespace

import pytest

from app.capture.audio_recorder import AudioInputSpec, AudioRecorder
from app.capture.errors import CaptureUnavailable
from app.capture.runner import run_capture
from app.capture.screen_sampler import WindowInfo
from app.capture.session_store import TimelineStore
from test_capture_pipeline import FakeClock, FakeGrabber, _solid


def test_stop_during_spawn_waits_until_the_child_exits(tmp_path):
    spawning, allow_spawn, exited = (Event() for _ in range(3))

    class ObservedLock:
        def __init__(self):
            self.lock = RLock()

        def __enter__(self):
            if current_thread().name == "stop-during-spawn":
                allow_spawn.set()
            return self.lock.__enter__()

        def __exit__(self, *args):
            return self.lock.__exit__(*args)

    class Child:
        stdin = None

        def wait(self, timeout=None):
            if not exited.wait(3 if timeout is None else timeout):
                raise subprocess.TimeoutExpired("fake ffmpeg", timeout)
            return 0

        def terminate(self):
            exited.set()

    def spawn(*args, **kwargs):
        spawning.set()
        assert allow_spawn.wait(3)
        return Child()

    recorder = AudioRecorder(tmp_path, specs=[AudioInputSpec("test")], spawn=spawn, stop_timeout=0.3)
    recorder._lock = ObservedLock()
    recorder.start()
    assert spawning.wait(3)
    worker = recorder._thread
    errors = []

    def stop():
        try:
            recorder.stop()
        except Exception as exc:
            errors.append(exc)

    closer = Thread(target=stop, name="stop-during-spawn")
    closer.start()
    try:
        closer.join(3)
        assert not closer.is_alive() and not worker.is_alive()
        assert exited.is_set()
        assert not errors
        assert recorder._thread is None
    finally:
        allow_spawn.set()
        exited.set()
        closer.join(3)
        worker.join(3)


def test_audio_only_capture_fails_without_device(tmp_path):
    def recorder_factory(**kwargs):
        return AudioRecorder(**kwargs, spec_resolver=lambda: [])

    with pytest.raises(CaptureUnavailable, match="no DirectShow"):
        run_capture(tmp_path, "empty", screen=False, recorder_factory=recorder_factory,
                    duration=60, sleep=lambda _: pytest.fail("waited after startup failed"))
    with TimelineStore.open(tmp_path / "sessions/empty/memory.db") as store:
        assert store.get_meta("status") == "failed"


@pytest.mark.parametrize("stop_fails", [False, True])
def test_audio_only_capture_surfaces_finalization_failures(tmp_path, stop_fails):
    def stop():
        if stop_fails:
            raise CaptureUnavailable("did not stop")

    recorder = SimpleNamespace(start=lambda: None, stop=stop, segments=lambda: [])
    with pytest.raises(CaptureUnavailable, match="did not stop" if stop_fails else "no usable audio"):
        run_capture(tmp_path, "empty", screen=False, duration=1, sleep=lambda _: None,
                    recorder_factory=lambda **_: recorder)
    with TimelineStore.open(tmp_path / "sessions/empty/memory.db") as store:
        assert store.get_meta("status") == "failed"


def test_interrupted_capture_keeps_completed_and_excluded_tick_counts(tmp_path):
    clock = FakeClock()
    safe = WindowInfo(title="Notes", process_name="writer")
    windows = iter([WindowInfo(title="Private", process_name="private"), safe, safe])

    def sleep(seconds):
        clock.sleep(seconds)
        if clock.monotonic() >= 2:
            raise KeyboardInterrupt

    summary = run_capture(
        tmp_path, "interrupted", duration=12, interval=1, audio=False,
        exclude_processes=["private"], window_provider=lambda: next(windows),
        grabber=FakeGrabber([_solid()]), clock=clock.time, monotonic=clock.monotonic, sleep=sleep,
    )
    assert (summary.status, summary.ticks, summary.excluded_ticks, summary.events) == ("interrupted", 2, 1, 1)
    with TimelineStore.open(summary.memory_db) as store:
        assert (store.get_meta("ticks"), store.get_meta("excluded_ticks")) == ("2", "1")
