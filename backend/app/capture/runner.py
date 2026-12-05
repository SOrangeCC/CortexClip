"""One capture run: screen keyframes, audio chunks and the unified timeline.

The runner owns the session folder and the order of operations:

1. resolve the session id and create ``sessions/<id>/{frames,audio}``;
2. open ``memory.db`` (WAL) and record the run's settings;
3. start audio first, so the first screenshot already has a chunk to point at;
4. sample the screen, logging one timeline row per tick -- duplicates included;
5. stop audio, record the closing counters, and close the database.

Every step that can be unavailable without being a bug (no ``mss``, no FFmpeg,
no audio device) is reported as a warning or as :class:`CaptureUnavailable`;
the caller decides whether that is fatal.  All clocks and factories are
injectable so the offline tests can run the whole sequence with no hardware.
"""

from __future__ import annotations

import time
from threading import Event
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence

from ..storage import paths
from .audio_recorder import (
    DEFAULT_SEGMENT_SECONDS,
    AudioRecorder,
    ffmpeg_available,
)
from .errors import CaptureUnavailable
from .screen_sampler import (
    DEFAULT_DUPLICATE_THRESHOLD,
    DEFAULT_INTERVAL_SECONDS,
    DEFAULT_JPEG_QUALITY,
    ScreenSampler,
    WindowInfo,
    ensure_screen_backend,
    foreground_window,
)
from .session_store import SCHEMA_VERSION, TimelineStore

#: How long one idle sleep may be when only audio is captured, so Ctrl+C is
#: noticed promptly instead of after the whole duration.
_IDLE_CHUNK_SECONDS = 0.25

_INVALID_SESSION_CHARS = set('\\/:*?"<>|')


@dataclass
class CaptureSummary:
    """What one capture run did, as the CLI prints it and tests assert on it."""

    session_id: str
    session_dir: str
    memory_db: str
    frames_dir: str
    audio_dir: str
    status: str
    requested_duration_seconds: float
    elapsed_seconds: float
    started_at_ms: int
    ended_at_ms: int
    ticks: int = 0
    keyframes: int = 0
    duplicates: int = 0
    events: int = 0
    audio_segments: int = 0
    screen: bool = True
    audio: bool = True
    warnings: List[str] = field(default_factory=list)
    excluded_ticks: int = 0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "session_id": self.session_id,
            "session_dir": self.session_dir,
            "memory_db": self.memory_db,
            "frames_dir": self.frames_dir,
            "audio_dir": self.audio_dir,
            "status": self.status,
            "requested_duration_seconds": round(self.requested_duration_seconds, 3),
            "elapsed_seconds": round(self.elapsed_seconds, 3),
            "started_at_ms": self.started_at_ms,
            "ended_at_ms": self.ended_at_ms,
            "ticks": self.ticks,
            "keyframes": self.keyframes,
            "duplicates": self.duplicates,
            "events": self.events,
            "audio_segments": self.audio_segments,
            "screen": self.screen,
            "audio": self.audio,
            "warnings": list(self.warnings),
            "excluded_ticks": self.excluded_ticks,
        }


def _valid_session_id(session_id: str) -> str:
    value = str(session_id).strip()
    if not value or value in {".", ".."}:
        raise ValueError("session_id must not be empty")
    if any(character in _INVALID_SESSION_CHARS for character in value):
        raise ValueError(f"session_id contains a path separator or reserved character: {value!r}")
    return value


def new_session_id(root: Path, clock: Callable[[], float] = time.time) -> str:
    """A timestamped session id that does not collide with an existing folder."""
    stamp = datetime.fromtimestamp(float(clock())).strftime("%Y%m%d-%H%M%S")
    base = f"capture-{stamp}"
    candidate = base
    suffix = 1
    while paths.session_dir(root, candidate).exists():
        suffix += 1
        candidate = f"{base}-{suffix}"
    return candidate


def _idle_for(seconds: float, sleep: Callable[[float], None], stop_event: Optional[Event] = None) -> None:
    remaining = max(0.0, float(seconds))
    while remaining > 0:
        chunk = min(_IDLE_CHUNK_SECONDS, remaining)
        if stop_event is None:
            sleep(chunk)
        elif stop_event.wait(chunk):
            break
        remaining -= chunk


def _window_filter(processes: Sequence[str], titles: Sequence[str]) -> Optional[Callable[[WindowInfo], bool]]:
    process_names = {name.strip().casefold().removesuffix(".exe") for name in processes if name.strip()}
    title_terms = tuple(name.strip().casefold() for name in titles if name.strip())
    if not process_names and not title_terms:
        return None

    def allowed(window: WindowInfo) -> bool:
        process = window.process_name.casefold().removesuffix(".exe")
        title = window.title.casefold()
        process_ok = not process_names or (bool(process) and process not in process_names)
        title_ok = not title_terms or (bool(title) and not any(term in title for term in title_terms))
        return process_ok and title_ok

    return allowed


def run_capture(
    root: Path,
    session_id: Optional[str] = None,
    *,
    duration: Optional[float] = 60.0,
    interval: float = DEFAULT_INTERVAL_SECONDS,
    segment_seconds: float = DEFAULT_SEGMENT_SECONDS,
    screen: bool = True,
    audio: bool = True,
    monitor: int = 1,
    jpeg_quality: int = DEFAULT_JPEG_QUALITY,
    duplicate_threshold: float = DEFAULT_DUPLICATE_THRESHOLD,
    ffmpeg: str = "ffmpeg",
    grabber: Optional[Any] = None,
    window_provider: Optional[Callable[[], WindowInfo]] = None,
    recorder_factory: Optional[Callable[..., Any]] = None,
    clock: Callable[[], float] = time.time,
    monotonic: Callable[[], float] = time.monotonic,
    sleep: Callable[[float], None] = time.sleep,
    stop_event: Optional[Event] = None,
    exclude_processes: Sequence[str] = (),
    exclude_window_titles: Sequence[str] = (),
    adaptive_window: bool = False,
    window_poll_seconds: float = 0.25,
    same_window_diff_threshold: float = 0.018,
    same_window_min_gap_seconds: float = 1.5,
) -> CaptureSummary:
    """Capture for ``duration`` seconds and return a summary of the session."""
    root = Path(root)
    if not screen and not audio:
        raise ValueError("capture needs at least one of screen or audio")
    if duration is None and stop_event is None:
        raise ValueError("unbounded capture requires a stop event")
    if duration is not None and float(duration) < 0:
        raise ValueError("duration must not be negative")
    if float(interval) <= 0:
        raise ValueError("interval must be greater than zero")
    if float(segment_seconds) <= 0:
        raise ValueError("segment_seconds must be greater than zero")
    if not 1 <= int(jpeg_quality) <= 100:
        raise ValueError("jpeg_quality must be between 1 and 100")
    if int(monitor) < 0:
        raise ValueError("monitor must be zero (all displays) or positive")

    if session_id is None:
        session_id = new_session_id(root, clock)
    session_id = _valid_session_id(session_id)

    warnings: List[str] = []
    allow_window = _window_filter(exclude_processes, exclude_window_titles)
    if allow_window is not None:
        if not screen:
            raise ValueError("window exclusions require screen capture")
        if audio:
            # Audio is continuous between screenshots, so it cannot follow a
            # periodically checked foreground-window rule.
            warnings.append("Audio capture is disabled for sessions with window exclusions")
            audio = False
    if screen and grabber is None:
        # Fail before a session folder is created, not halfway through a run.
        ensure_screen_backend()

    if audio and recorder_factory is None and not ffmpeg_available(ffmpeg):
        warnings.append("FFmpeg was not found; audio capture is disabled")
        audio = False
    if not screen and not audio:
        raise CaptureUnavailable("audio capture is unavailable and screen capture was disabled")

    session = paths.ensure_session_dir(root, session_id)
    frames = paths.frames_dir(root, session_id)
    audio_path_dir = paths.audio_dir(root, session_id)
    frames.mkdir(parents=True, exist_ok=True)
    if audio:
        audio_path_dir.mkdir(parents=True, exist_ok=True)
    db_path = paths.memory_db_path(root, session_id)

    started_ms = int(round(float(clock()) * 1000.0))
    store = TimelineStore.open(db_path)
    session_start = store.get_meta("started_at_ms") or started_ms
    store.set_meta({
        "schema_version": SCHEMA_VERSION,
        "session_id": session_id,
        "started_at_ms": session_start,
        "interval_ms": int(round(float(interval) * 1000.0)),
        "segment_ms": int(round(float(segment_seconds) * 1000.0)),
        "requested_duration_ms": None if duration is None else int(round(float(duration) * 1000.0)),
        "screen": screen,
        "audio": audio,
        "status": "recording",
    })

    recorder: Optional[Any] = None
    sampler: Optional[ScreenSampler] = None
    keyframes = 0
    duplicates = 0
    status = "stopped"

    def record_tick(sample: Any) -> None:
        nonlocal keyframes, duplicates
        reference = (recorder.segment_at(sample.timestamp_ms / 1000.0)
                     if recorder is not None else None)
        store.log_event(
            timestamp_ms=sample.timestamp_ms,
            window_title=sample.window.title,
            frame_path=sample.frame_path,
            frame_diff_score=sample.frame_diff_score,
            audio_segment_path=(reference[0] if reference else None),
            audio_offset_ms=(reference[1] if reference else None),
            process_name=sample.window.process_name,
            is_duplicate=sample.is_duplicate,
            fingerprint=sample.fingerprint,
            created_at_ms=int(round(float(clock()) * 1000.0)),
        )
        if sample.is_duplicate:
            duplicates += 1
        else:
            keyframes += 1

    try:
        if audio:
            try:
                if recorder_factory is not None:
                    recorder = recorder_factory(
                        audio_dir=audio_path_dir,
                        segment_seconds=float(segment_seconds),
                        ffmpeg=ffmpeg,
                    )
                else:
                    recorder = AudioRecorder(
                        audio_path_dir,
                        segment_seconds=float(segment_seconds),
                        ffmpeg=ffmpeg,
                    )
                recorder.start()
            except CaptureUnavailable as exc:
                warnings.append(f"audio capture is unavailable: {exc}")
                recorder = None
                audio = False
                if not screen:
                    raise

        if screen:
            sampler = ScreenSampler(
                frames,
                interval_seconds=float(interval),
                jpeg_quality=int(jpeg_quality),
                monitor=int(monitor),
                duplicate_threshold=float(duplicate_threshold),
                grabber=grabber,
                window_provider=window_provider or foreground_window,
                clock=clock,
                monotonic=monotonic,
                sleep=sleep,
                window_allowed=allow_window,
                adaptive_window=bool(adaptive_window),
                window_poll_seconds=float(window_poll_seconds),
                same_window_diff_threshold=float(same_window_diff_threshold),
                same_window_min_gap_seconds=float(same_window_min_gap_seconds),
            )
            sampler.run(float("inf") if duration is None else duration,
                        record_tick, stop_event=stop_event)
        else:
            _idle_for(float("inf") if duration is None else duration, sleep, stop_event)
    except KeyboardInterrupt:
        status = "interrupted"
    except BaseException:
        status = "failed"
        raise
    finally:
        ticks = sampler.ticks if sampler is not None else 0
        final_error = None
        audio_segments = 0
        if recorder is not None:
            try:
                recorder.stop()
                segments = recorder.segments()
                audio_segments = len(segments)
                if not screen and not any(segment.status == "complete" for segment in segments):
                    raise CaptureUnavailable("audio capture produced no usable audio segments")
            except Exception as exc:
                warnings.append(str(exc))
                if status != "failed":
                    final_error = exc
                status = "failed"
        ended_ms = int(round(float(clock()) * 1000.0))
        events = 0
        try:
            try:
                events = store.count()
            except Exception:  # noqa: BLE001 - closing still has to happen
                events = 0
            store.set_meta({
                "ended_at_ms": ended_ms,
                "status": status,
                "screen": screen,
                "audio": audio,
                "ticks": ticks,
                "keyframes": keyframes,
                "duplicates": duplicates,
                "excluded_ticks": ticks - keyframes - duplicates,
                "events": events,
                "audio_segments": audio_segments,
                "warnings": warnings,
            })
        finally:
            store.close()
        if final_error is not None:
            raise final_error

    return CaptureSummary(
        session_id=session_id,
        session_dir=str(session),
        memory_db=str(db_path),
        frames_dir=str(frames),
        audio_dir=str(audio_path_dir),
        status=status,
        requested_duration_seconds=((ended_ms - started_ms) / 1000.0
                                    if duration is None else float(duration)),
        elapsed_seconds=max(0.0, (ended_ms - started_ms) / 1000.0),
        started_at_ms=started_ms,
        ended_at_ms=ended_ms,
        ticks=ticks,
        keyframes=keyframes,
        duplicates=duplicates,
        events=events,
        audio_segments=audio_segments,
        screen=screen,
        audio=audio,
        warnings=warnings,
        excluded_ticks=ticks - keyframes - duplicates,
    )
