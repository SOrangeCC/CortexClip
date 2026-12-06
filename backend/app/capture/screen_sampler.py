"""Periodic desktop capture with duplicate-frame suppression.

A sampler takes one screenshot per interval (3 s by default), records which
window had focus, and decides whether the picture actually changed.  The
decision uses a 16x16 grayscale grid: the mean absolute difference against the
previous frame is a cheap, stable "how much moved" score, and a 64-bit dhash is
kept beside it as a compact identity for a frame.  A frame whose score is at or
below ``duplicate_threshold`` is reported as a duplicate and is *not* encoded to
JPEG, which is the expensive part of a tick; the caller still records the tick,
so the timeline keeps its heartbeat.

``mss`` and Pillow are imported lazily.  The rest of CortexClip -- the CLI,
storage, review and pipeline layers -- stays importable on a machine with no
desktop and no capture packages, and the offline tests inject their own grabber
and window provider instead of touching a real screen.
"""

from __future__ import annotations

import ctypes
import os
import time
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable, Optional, Protocol, Tuple

from .errors import CaptureUnavailable

#: One tick every three seconds: fine enough to follow a working session,
#: coarse enough that a day of capture stays small.
DEFAULT_INTERVAL_SECONDS = 3.0
DEFAULT_JPEG_QUALITY = 85

#: Mean absolute grayscale difference (0..1) at or below which two frames are
#: the same picture.  ~0.5 of one 8-bit level averaged over the grid; a blinking
#: caret or a ticking clock moves more than this, a static window does not.
DEFAULT_DUPLICATE_THRESHOLD = 0.002

#: The comparison grid and the dhash grid are independent: the former scores
#: change, the latter identifies a frame.
GRID_SIZE = 16
DHASH_SIZE = 8

#: ``PROCESS_QUERY_LIMITED_INFORMATION``: enough to read the image name of a
#: process we do not own, and the least privilege that answers the question.
_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000


# --- window --------------------------------------------------------------

@dataclass(frozen=True)
class WindowInfo:
    """The foreground window at the moment a frame was taken."""

    title: str = ""
    process_name: str = ""
    pid: int = 0
    hwnd: int = 0

    @property
    def label(self) -> str:
        """A human-readable label: the app, then the window title."""
        if self.process_name and self.title:
            return f"{self.process_name}: {self.title}"
        return self.process_name or self.title


@lru_cache(maxsize=1)
def _win32() -> Tuple[Any, Any]:
    """``user32`` and ``kernel32`` with explicit signatures.

    Without ``restype`` on ``OpenProcess`` ctypes assumes a 32-bit ``int`` and
    truncates the handle on 64-bit Windows, which then fails every query.
    """
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    user32.GetForegroundWindow.restype = ctypes.c_void_p
    user32.GetWindowTextLengthW.argtypes = [ctypes.c_void_p]
    user32.GetWindowTextLengthW.restype = ctypes.c_int
    user32.GetWindowTextW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]
    user32.GetWindowTextW.restype = ctypes.c_int
    user32.GetWindowThreadProcessId.argtypes = [
        ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong),
    ]
    user32.GetWindowThreadProcessId.restype = ctypes.c_ulong

    kernel32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
    kernel32.OpenProcess.restype = ctypes.c_void_p
    kernel32.QueryFullProcessImageNameW.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong, ctypes.c_wchar_p,
        ctypes.POINTER(ctypes.c_ulong),
    ]
    kernel32.QueryFullProcessImageNameW.restype = ctypes.c_int
    kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
    kernel32.CloseHandle.restype = ctypes.c_int
    return user32, kernel32


def _process_image_name(kernel32: Any, pid: int) -> str:
    """The executable's file name for ``pid``, or ``""`` if it is protected."""
    if pid <= 0:
        return ""
    handle = kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
    if not handle:
        return ""
    try:
        size = ctypes.c_ulong(32768)
        buffer = ctypes.create_unicode_buffer(size.value)
        if not kernel32.QueryFullProcessImageNameW(
            handle, 0, buffer, ctypes.byref(size)
        ):
            return ""
        return Path(buffer.value).name
    finally:
        kernel32.CloseHandle(handle)


def foreground_window() -> WindowInfo:
    """The active window's title, process name and pid.

    Best effort by design: a protected or closing window, a non-Windows host or
    a failed API call yields an empty :class:`WindowInfo` rather than stopping a
    capture run.
    """
    if os.name != "nt":
        return WindowInfo()
    try:
        user32, kernel32 = _win32()
        hwnd = int(user32.GetForegroundWindow() or 0)
        if not hwnd:
            return WindowInfo()
        length = int(user32.GetWindowTextLengthW(hwnd) or 0)
        buffer = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buffer, length + 1)
        pid = ctypes.c_ulong(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        return WindowInfo(
            title=buffer.value.strip(),
            process_name=_process_image_name(kernel32, int(pid.value)),
            pid=int(pid.value),
            hwnd=hwnd,
        )
    except Exception:  # noqa: BLE001 - window metadata must never stop capture
        return WindowInfo()


# --- fingerprints --------------------------------------------------------

@dataclass(frozen=True)
class FrameFingerprint:
    """A frame's cheap identity: a 64-bit dhash plus the 16x16 gray grid."""

    dhash: int
    grid: Tuple[int, ...]

    @property
    def hex(self) -> str:
        return f"{self.dhash:016x}"


def _require_pillow() -> Any:
    try:
        from PIL import Image
    except ImportError as exc:  # pragma: no cover - exercised by a missing extra
        raise CaptureUnavailable(
            "Pillow is required for screen capture: pip install Pillow"
        ) from exc
    return Image


def frame_fingerprint(image: Any) -> FrameFingerprint:
    """Downsample ``image`` once and derive both the grid and the dhash."""
    Image = _require_pillow()
    gray = image.convert("L")

    grid_image = gray.resize((GRID_SIZE, GRID_SIZE), Image.Resampling.BOX)
    grid = tuple(grid_image.tobytes())

    # dhash compares each pixel with its right neighbour on a 9x8 grid.
    hash_image = gray.resize((DHASH_SIZE + 1, DHASH_SIZE), Image.Resampling.BOX)
    pixels = hash_image.tobytes()
    stride = DHASH_SIZE + 1
    bits = 0
    for row in range(DHASH_SIZE):
        base = row * stride
        for column in range(DHASH_SIZE):
            bits = (bits << 1) | (1 if pixels[base + column] > pixels[base + column + 1] else 0)
    return FrameFingerprint(dhash=bits, grid=grid)


def grid_difference(left: Tuple[int, ...], right: Tuple[int, ...]) -> float:
    """Normalized mean absolute difference between two grids, ``0.0``..``1.0``."""
    if not left or not right or len(left) != len(right):
        return 1.0
    total = sum(abs(a - b) for a, b in zip(left, right))
    return total / (len(left) * 255.0)


def is_duplicate_frame(
    previous: Optional[FrameFingerprint],
    current: FrameFingerprint,
    threshold: float = DEFAULT_DUPLICATE_THRESHOLD,
) -> bool:
    """True when the picture is unchanged within ``threshold``.

    The first frame of a session has no predecessor and is never a duplicate.
    """
    if previous is None:
        return False
    return grid_difference(previous.grid, current.grid) <= float(threshold)


# --- grabbing ------------------------------------------------------------

class Grabber(Protocol):
    """The seam the tests use in place of a real desktop."""

    def grab(self, monitor: int = 1) -> Any:
        ...


def _import_mss() -> Any:
    try:
        import mss
    except ImportError as exc:  # pragma: no cover - exercised by a missing extra
        raise CaptureUnavailable(
            "mss is required for screen capture: pip install mss"
        ) from exc
    return mss


def ensure_screen_backend() -> None:
    """Raise :class:`CaptureUnavailable` unless a screen can be captured.

    Called before a session folder is created so a machine without ``mss`` (or
    without Pillow) fails fast with a prerequisite error instead of leaving a
    half-made session behind.
    """
    _import_mss()
    _require_pillow()


def image_from_shot(shot: Any) -> Any:
    """Convert one ``mss`` BGRA screenshot into a Pillow RGB image."""
    Image = _require_pillow()
    data = getattr(shot, "bgra", None)
    if data is None:
        raise CaptureUnavailable("the screen backend returned no BGRA pixels")
    size = tuple(int(value) for value in shot.size)
    return Image.frombytes("RGB", size, bytes(data), "raw", "BGRX")


class MssGrabber:
    """The real grabber: one screenshot from an ``mss`` monitor.

    ``monitors[0]`` is the union of every display and ``monitors[1]`` is the
    primary one, which is what ``monitor=1`` selects by default.
    """

    def __init__(self, mss_module: Optional[Any] = None) -> None:
        self._module = mss_module

    def grab(self, monitor: int = 1) -> Any:
        module = self._module or _import_mss()
        with module.mss() as sct:
            monitors = list(getattr(sct, "monitors", []) or [])
            if not monitors:
                raise CaptureUnavailable("mss reported no monitors")
            index = int(monitor)
            if index < 0 or index >= len(monitors):
                index = 1 if len(monitors) > 1 else 0
            shot = sct.grab(monitors[index])
        return image_from_shot(shot)


# --- sampler -------------------------------------------------------------

def frame_filename(sequence: int, timestamp_ms: int) -> str:
    """``frame_000001_1700000000000.jpg``: ordered by capture, epoch in the name."""
    return f"frame_{int(sequence):06d}_{int(timestamp_ms)}.jpg"


def save_jpeg(image: Any, path: Path, *, quality: int = DEFAULT_JPEG_QUALITY) -> Path:
    """Encode ``image`` as JPEG and replace ``path`` atomically."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".part")
    rgb = image if getattr(image, "mode", "") == "RGB" else image.convert("RGB")
    try:
        # The suffix is not an image extension, so the format is pinned.
        rgb.save(temporary, format="JPEG", quality=int(quality), optimize=True)
        os.replace(temporary, path)
    except BaseException:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    return path


@dataclass(frozen=True)
class FrameSample:
    """One tick: when it happened, what was focused, and what was written."""

    timestamp_ms: int
    window: WindowInfo
    frame_path: Optional[str]
    frame_diff_score: float
    is_duplicate: bool
    fingerprint: str

    @property
    def wrote_frame(self) -> bool:
        return self.frame_path is not None


DEFAULT_SAME_WINDOW_DIFF_THRESHOLD = 0.018
DEFAULT_SAME_WINDOW_MIN_GAP_SECONDS = 1.5
DEFAULT_WINDOW_POLL_SECONDS = 0.25


def _window_key(window: WindowInfo) -> Tuple[int, str, str]:
    """Stable identity of the foreground window for switch detection."""
    return (int(window.hwnd), window.process_name.strip().casefold(), window.title.strip())


class ScreenSampler:
    """Takes one screenshot per interval and suppresses duplicate frames."""

    def __init__(
        self,
        frames_dir: Path,
        *,
        interval_seconds: float = DEFAULT_INTERVAL_SECONDS,
        jpeg_quality: int = DEFAULT_JPEG_QUALITY,
        monitor: int = 1,
        duplicate_threshold: float = DEFAULT_DUPLICATE_THRESHOLD,
        grabber: Optional[Grabber] = None,
        window_provider: Optional[Callable[[], WindowInfo]] = None,
        clock: Callable[[], float] = time.time,
        monotonic: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
        sequence_start: int = 0,
        window_allowed: Optional[Callable[[WindowInfo], bool]] = None,
        adaptive_window: bool = False,
        window_poll_seconds: float = DEFAULT_WINDOW_POLL_SECONDS,
        same_window_diff_threshold: float = DEFAULT_SAME_WINDOW_DIFF_THRESHOLD,
        same_window_min_gap_seconds: float = DEFAULT_SAME_WINDOW_MIN_GAP_SECONDS,
    ) -> None:
        if float(interval_seconds) <= 0:
            raise ValueError("interval_seconds must be greater than zero")
        if not 1 <= int(jpeg_quality) <= 100:
            raise ValueError("jpeg_quality must be between 1 and 100")
        if int(monitor) < 0:
            raise ValueError("monitor must be zero (all displays) or positive")
        if float(duplicate_threshold) < 0:
            raise ValueError("duplicate_threshold must not be negative")

        self.frames_dir = Path(frames_dir)
        self.frames_dir.mkdir(parents=True, exist_ok=True)
        self.interval_seconds = float(interval_seconds)
        self.jpeg_quality = int(jpeg_quality)
        self.monitor = int(monitor)
        self.duplicate_threshold = float(duplicate_threshold)
        self.adaptive_window = bool(adaptive_window)
        self.window_poll_seconds = max(0.05, float(window_poll_seconds))
        self.same_window_diff_threshold = max(0.0, float(same_window_diff_threshold))
        self.same_window_min_gap_seconds = max(0.0, float(same_window_min_gap_seconds))
        self._grabber = grabber if grabber is not None else MssGrabber()
        self._window_provider = window_provider or foreground_window
        self._window_allowed = window_allowed
        self._clock = clock
        self._monotonic = monotonic
        self._sleep = sleep
        self._sequence = int(sequence_start)
        self.ticks = 0
        self._previous: Optional[FrameFingerprint] = None
        self._last_window_key: Optional[Tuple[int, str, str]] = None
        self._last_saved_monotonic: Optional[float] = None

    def capture(self, *, force_window_change: bool = False) -> Optional[FrameSample]:
        """Grab one frame, decide whether it changed, and persist it if it did."""
        window = self._window_provider()
        if self._window_allowed is not None and not self._window_allowed(window):
            self._previous = None
            self._last_window_key = None
            return None
        image = self._grabber.grab(self.monitor)
        if self._window_allowed is not None:
            after = self._window_provider()
            if after != window or not self._window_allowed(after):
                image.close()
                self._previous = None
                self._last_window_key = None
                return None
        fingerprint = frame_fingerprint(image)
        diff = (0.0 if self._previous is None
                else grid_difference(self._previous.grid, fingerprint.grid))

        if self.adaptive_window:
            now_mono = float(self._monotonic())
            win_key = _window_key(window)
            window_changed = force_window_change or (
                self._last_window_key is not None and win_key != self._last_window_key
            )
            if self._previous is None or window_changed:
                duplicate = False
                if window_changed:
                    diff = max(diff, 0.35)
            else:
                eff_threshold = max(self.duplicate_threshold, self.same_window_diff_threshold)
                within_cooldown = (
                    self._last_saved_monotonic is not None
                    and (now_mono - self._last_saved_monotonic) < self.same_window_min_gap_seconds
                )
                duplicate = within_cooldown or (diff <= eff_threshold)
            self._last_window_key = win_key
        else:
            duplicate = is_duplicate_frame(
                self._previous, fingerprint, self.duplicate_threshold,
            )

        timestamp_ms = int(round(float(self._clock()) * 1000.0))

        frame_path: Optional[str] = None
        if not duplicate:
            self._sequence += 1
            name = frame_filename(self._sequence, timestamp_ms)
            save_jpeg(
                image, self.frames_dir / name, quality=self.jpeg_quality,
            )
            frame_path = f"{self.frames_dir.name}/{name}"
            if self.adaptive_window:
                self._last_saved_monotonic = float(self._monotonic())

        if not self.adaptive_window or not duplicate:
            self._previous = fingerprint
        return FrameSample(
            timestamp_ms=timestamp_ms,
            window=window,
            frame_path=frame_path,
            frame_diff_score=diff,
            is_duplicate=duplicate,
            fingerprint=fingerprint.hex,
        )

    def run(
        self,
        duration_seconds: float,
        sink: Callable[[FrameSample], None],
        *,
        stop_event: Optional[Any] = None,
    ) -> int:
        """Sample until ``duration_seconds`` elapse, handing each tick to ``sink``.

        The schedule is anchored to the start time, so a slow JPEG write does
        not make every later tick late.  Returns the number of ticks taken.
        """
        duration = float(duration_seconds)
        if duration < 0:
            raise ValueError("duration_seconds must not be negative")

        started = self._monotonic()
        deadline = started
        self.ticks = 0
        pending_window_change = False
        while True:
            if stop_event is not None and stop_event.is_set():
                break
            if self._monotonic() - started >= duration:
                break
            sample = self.capture(force_window_change=pending_window_change)
            pending_window_change = False
            self.ticks += 1
            if sample is not None:
                sink(sample)
            # Extra samples on window switches must not postpone the next
            # scheduled desktop check. Skip missed deadlines after slow grabs.
            now = self._monotonic()
            if deadline <= now:
                intervals = int((now - deadline) / self.interval_seconds) + 1
                deadline += intervals * self.interval_seconds
            end_wait = min(deadline, started + duration)
            while True:
                if stop_event is not None and stop_event.is_set():
                    return self.ticks
                remaining = end_wait - self._monotonic()
                if remaining <= 0:
                    break
                step = min(remaining, self.window_poll_seconds) if self.adaptive_window else remaining
                if stop_event is not None:
                    if stop_event.wait(step):
                        return self.ticks
                else:
                    self._sleep(step)
                if self.adaptive_window and self._last_window_key is not None:
                    win = self._window_provider()
                    if (self._window_allowed is None or self._window_allowed(win)) and _window_key(win) != self._last_window_key:
                        pending_window_change = True
                        break
        return self.ticks
