from app.capture.runner import run_capture
from app.capture.screen_sampler import WindowInfo
from app.capture.session_store import TimelineStore

from test_capture_pipeline import FakeClock, FakeGrabber, _solid


def test_window_exclusions_skip_before_grab_and_disable_audio(tmp_path):
    clock = FakeClock()
    safe = WindowInfo(title="Notes", process_name="editor.exe")
    windows = iter([
        safe, safe,
        WindowInfo(title="Messages", process_name="Private.EXE"),
        WindowInfo(title="Open PERSONAL VAULT", process_name="browser.exe"),
        WindowInfo(title="Unidentified"),
        safe, safe,
    ])
    grabber = FakeGrabber([_solid(20)])

    def recorder_factory(**kwargs):
        raise AssertionError("window exclusions must prevent audio capture")

    summary = run_capture(
        tmp_path, "filtered", duration=5, interval=1,
        exclude_processes=["private"], exclude_window_titles=["Personal Vault"],
        window_provider=lambda: next(windows), recorder_factory=recorder_factory,
        grabber=grabber, clock=clock.time, monotonic=clock.monotonic, sleep=clock.sleep,
    )

    assert (summary.ticks, summary.excluded_ticks, summary.keyframes) == (5, 3, 2)
    assert grabber.calls == 2
    assert not summary.audio
    assert "disabled" in summary.warnings[0]
    with TimelineStore.open(summary.memory_db) as store:
        assert [event.window_title for event in store.events()] == ["Notes", "Notes"]
        assert store.get_meta("excluded_ticks") == "3"


def test_focus_change_after_grab_cannot_write_a_frame(tmp_path):
    clock = FakeClock()
    windows = iter([WindowInfo(title="Notes", process_name="editor.exe"),
                    WindowInfo(title="Passwords", process_name="private.exe")])
    summary = run_capture(
        tmp_path, "changed", duration=1, interval=1, audio=False,
        exclude_processes=["private.exe"], window_provider=lambda: next(windows),
        grabber=FakeGrabber([_solid()]), clock=clock.time,
        monotonic=clock.monotonic, sleep=clock.sleep,
    )
    assert (summary.events, summary.keyframes, summary.excluded_ticks) == (0, 0, 1)
    assert not list((tmp_path / "sessions" / "changed" / "frames").glob("*.jpg"))
