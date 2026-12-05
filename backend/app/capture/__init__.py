"""Multimodal capture: screen keyframes, wall-clock audio, one SQLite timeline.

The capture layer records raw material under ``sessions/<session_id>/`` and
leaves analysis to the rest of CortexClip.  It is deliberately Qt-free, and
``mss``/Pillow are imported lazily, so importing this package (and running the
offline tests) needs neither a desktop nor a capture backend.

Typical use::

    from app.capture import run_capture

    summary = run_capture(Path.cwd(), duration=60)
"""

from __future__ import annotations

from .audio_recorder import (
    DEFAULT_SEGMENT_SECONDS,
    AudioInputSpec,
    AudioRecorder,
    AudioSegment,
)
from .errors import CaptureError, CaptureUnavailable
from .runner import CaptureSummary, new_session_id, run_capture
from .screen_sampler import (
    DEFAULT_DUPLICATE_THRESHOLD,
    DEFAULT_INTERVAL_SECONDS,
    DEFAULT_JPEG_QUALITY,
    FrameSample,
    ScreenSampler,
    WindowInfo,
    foreground_window,
)
from .session_store import (
    MEMORY_DB_NAME,
    SCHEMA_VERSION,
    TimelineEvent,
    TimelineStore,
    resolve_media_path,
)

__all__ = [
    "CaptureError",
    "CaptureUnavailable",
    "CaptureSummary",
    "run_capture",
    "new_session_id",
    "ScreenSampler",
    "FrameSample",
    "WindowInfo",
    "foreground_window",
    "DEFAULT_INTERVAL_SECONDS",
    "DEFAULT_JPEG_QUALITY",
    "DEFAULT_DUPLICATE_THRESHOLD",
    "AudioRecorder",
    "AudioInputSpec",
    "AudioSegment",
    "DEFAULT_SEGMENT_SECONDS",
    "TimelineStore",
    "TimelineEvent",
    "resolve_media_path",
    "MEMORY_DB_NAME",
    "SCHEMA_VERSION",
]
