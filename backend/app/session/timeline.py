"""The session timeline: one canonical clock for a session's media.

``session_time`` counts seconds from the moment a session's media started:
every closed segment is stacked in order, and a segment's own file clock
restarts at zero (muxers reset timestamps per file).  The one figure that is
known for certain is how much media exists and in which file it sits, and that
is what this module exposes.

Nothing here invents an offset between session time and wall-clock or broadcast
time.  :data:`OFFSET_POLICY` mirrors that rule, and the mapping is deliberately
limited to session seconds <-> segment file position.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Tuple

from .manifest import SessionManifest

#: An offset to broadcast time is never applied silently.
OFFSET_POLICY = "no_silent_offset"

#: A position inside a segment is derived from that segment's own start.
SEGMENT_LOCAL_BASE = "file_seconds_from_segment_start"


@dataclass(frozen=True)
class SegmentWindow:
    """One segment's place on the session timeline, ``[start, end)``."""

    index: int
    path: Path
    start: float
    end: float
    duration_seconds: Optional[float]
    basis: str = "measured"

    @property
    def length(self) -> float:
        return round(self.end - self.start, 3)

    def contains(self, session_time: float) -> bool:
        """Half-open, because two neighbours share a boundary second exactly."""
        return self.start <= float(session_time) < self.end


@dataclass
class SessionTimeline:
    """Read-only view of a manifest's segments as one continuous clock."""

    folder: Path
    windows: Tuple[SegmentWindow, ...]
    recorded_seconds: float

    def window(self, index: int) -> Optional[SegmentWindow]:
        for window in self.windows:
            if window.index == index:
                return window
        return None

    def contains(self, session_time: float) -> bool:
        return any(window.contains(session_time) for window in self.windows)

    def uncovered(self) -> List[Tuple[float, float]]:
        """Gaps between recorded segments, in session seconds."""
        gaps: List[Tuple[float, float]] = []
        cursor = 0.0
        for window in self.windows:
            if window.start > cursor:
                gaps.append((round(cursor, 3), round(window.start, 3)))
            cursor = max(cursor, window.end)
        return gaps

    def session_time_to_video_position(
        self, session_time: float
    ) -> Optional[Tuple[int, float]]:
        """Map a session second to ``(segment_index, local_seconds)``.

        A second inside a known gap returns ``None``: the application never
        slides a request onto a neighbouring segment and calls it close enough.
        """
        value = float(session_time)
        for window in self.windows:
            if window.contains(value) or (
                window is self.windows[-1] and value == window.end
            ):
                return window.index, round(value - window.start, 3)
        return None


def timeline_of(manifest: SessionManifest) -> SessionTimeline:
    """Build the session clock from a manifest's closed segment rows.

    Rows with an explicit ``session_start`` / ``session_end`` are authoritative.
    A row without boundaries is stacked after its predecessor using its measured
    duration; a row with neither is skipped rather than placed at an invented
    second.
    """
    windows: List[SegmentWindow] = []
    cursor = 0.0
    for row in sorted(manifest.segments, key=lambda item: item.index):
        start = row.session_start if row.session_start is not None else cursor
        if row.session_end is not None:
            end = float(row.session_end)
        elif row.duration_seconds is not None:
            end = float(start) + float(row.duration_seconds)
        else:
            continue
        if end <= start:
            continue
        windows.append(
            SegmentWindow(
                index=int(row.index),
                path=Path(row.path),
                start=float(start),
                end=float(end),
                duration_seconds=(None if row.duration_seconds is None
                                  else float(row.duration_seconds)),
                basis=str(row.session_time_basis or "measured"),
            )
        )
        cursor = max(cursor, float(end))
    recorded = windows[-1].end if windows else 0.0
    return SessionTimeline(folder=manifest.folder, windows=tuple(windows),
                           recorded_seconds=round(recorded, 3))
