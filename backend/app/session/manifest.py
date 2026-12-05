"""Session manifest: one JSON document describing a local media session.

A session is a contiguous piece of media that CortexClip treats as one memory.
The manifest records its identity, when it was captured, and which segment
files hold which seconds.  It is a *read model* for the rest of the application:
the CLI, the timeline and the exporters all resolve media through it instead of
guessing filenames.

Segments are keyed by index, so a resumed capture updates the same row rather
than appending a duplicate.  Every write goes through
:func:`app.storage.fsutil.write_json`, which is atomic: a crash leaves the
previous valid document, never a half-written one.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..storage import fsutil

SCHEMA_VERSION = "1.0"
MANIFEST_NAME = "session.json"

#: A segment is ``recording`` while a writer owns it, ``complete`` once closed,
#: ``incomplete`` if the process died holding it, and ``missing`` if the file
#: named by the row is gone.
SEGMENT_STATUSES = ("recording", "complete", "incomplete", "missing")
SESSION_STATUSES = ("recording", "stopped", "failed")

#: The one time base the application counts in: seconds of *this session's*
#: media, stacked from measured segment durations.
SESSION_TIME_BASE = "session_seconds_since_media_start"


def _iso_now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def to_epoch_seconds(value: Optional[str]) -> Optional[float]:
    """Parse an ISO timestamp into epoch seconds, or return ``None``."""
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.astimezone()
    return parsed.timestamp()


@dataclass
class Segment:
    """One closed (or still open) media file and its place on the session clock."""

    index: int
    path: str
    started_at: Optional[str] = None
    ended_at: Optional[str] = None
    duration_seconds: Optional[float] = None
    size_bytes: Optional[int] = None
    status: str = "complete"
    session_start: Optional[float] = None
    session_end: Optional[float] = None
    session_time_basis: str = "measured"

    @property
    def duration(self) -> Optional[float]:
        if self.duration_seconds is not None:
            return float(self.duration_seconds)
        if self.session_start is not None and self.session_end is not None:
            return round(float(self.session_end) - float(self.session_start), 3)
        return None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "index": int(self.index),
            "path": str(self.path),
            "started_at": self.started_at,
            "ended_at": self.ended_at,
            "duration_seconds": self.duration_seconds,
            "size_bytes": self.size_bytes,
            "status": self.status,
            "session_start": self.session_start,
            "session_end": self.session_end,
            "session_time_basis": self.session_time_basis,
        }

    @classmethod
    def from_dict(cls, raw: Dict[str, Any]) -> "Segment":
        return cls(
            index=int(raw["index"]),
            path=str(raw["path"]),
            started_at=raw.get("started_at"),
            ended_at=raw.get("ended_at"),
            duration_seconds=(None if raw.get("duration_seconds") is None
                              else float(raw["duration_seconds"])),
            size_bytes=(None if raw.get("size_bytes") is None
                        else int(raw["size_bytes"])),
            status=str(raw.get("status") or "complete"),
            session_start=(None if raw.get("session_start") is None
                           else float(raw["session_start"])),
            session_end=(None if raw.get("session_end") is None
                         else float(raw["session_end"])),
            session_time_basis=str(raw.get("session_time_basis") or "measured"),
        )


@dataclass
class SessionManifest:
    """The document that makes a session resumable and reviewable."""

    path: Path
    source_id: str = ""
    session_id: str = ""
    segment_seconds: float = 1200.0
    started_at: Optional[str] = None
    media_started_at: Optional[str] = None
    stopped_at: Optional[str] = None
    status: str = "stopped"
    stop_reason: str = ""
    source_url: Optional[str] = None
    source_label: str = ""
    source_resolver: str = ""
    schema_version: str = SCHEMA_VERSION
    segments: List[Segment] = field(default_factory=list)
    runs: List[Dict[str, Any]] = field(default_factory=list)

    # --- paths ---------------------------------------------------------------

    @property
    def folder(self) -> Path:
        return Path(self.path).parent

    def resolved_segment(self, segment: Segment) -> Path:
        """A segment's file, resolved against the manifest's own folder."""
        candidate = Path(segment.path)
        return candidate if candidate.is_absolute() else self.folder / candidate

    # --- rows ----------------------------------------------------------------

    def segment(self, index: int) -> Optional[Segment]:
        for row in self.segments:
            if row.index == index:
                return row
        return None

    def upsert(self, segment: Segment) -> Segment:
        for position, row in enumerate(self.segments):
            if row.index == segment.index:
                self.segments[position] = segment
                return segment
        self.segments.append(segment)
        self.segments.sort(key=lambda row: row.index)
        return segment

    # --- persistence ---------------------------------------------------------

    def to_dict(self) -> Dict[str, Any]:
        return {
            "schema_version": self.schema_version,
            "session_id": self.session_id,
            "source_id": self.source_id,
            "source_label": self.source_label,
            "source_url": self.source_url,
            "source_resolver": self.source_resolver,
            "segment_seconds": float(self.segment_seconds),
            "started_at": self.started_at,
            "media_started_at": self.media_started_at,
            "stopped_at": self.stopped_at,
            "status": self.status,
            "stop_reason": self.stop_reason,
            "session_time_base": SESSION_TIME_BASE,
            "segments": [row.to_dict() for row in self.segments],
            "runs": [dict(run) for run in self.runs],
        }

    @classmethod
    def from_dict(cls, path: Path, raw: Dict[str, Any]) -> "SessionManifest":
        return cls(
            path=Path(path),
            source_id=str(raw.get("source_id") or ""),
            session_id=str(raw.get("session_id") or ""),
            segment_seconds=float(raw.get("segment_seconds") or 1200.0),
            started_at=raw.get("started_at"),
            media_started_at=raw.get("media_started_at"),
            stopped_at=raw.get("stopped_at"),
            status=str(raw.get("status") or "stopped"),
            stop_reason=str(raw.get("stop_reason") or ""),
            source_url=raw.get("source_url"),
            source_label=str(raw.get("source_label") or ""),
            source_resolver=str(raw.get("source_resolver") or ""),
            schema_version=str(raw.get("schema_version") or SCHEMA_VERSION),
            segments=[Segment.from_dict(row) for row in raw.get("segments") or []
                      if isinstance(row, dict)],
            runs=[dict(run) for run in raw.get("runs") or [] if isinstance(run, dict)],
        )

    def save(self) -> Path:
        fsutil.write_json(Path(self.path), self.to_dict())
        return Path(self.path)


def load_manifest(path: Path) -> SessionManifest:
    """Read a manifest from disk; structural problems raise ``ValueError``."""
    raw = fsutil.read_json_dict(Path(path))
    if not isinstance(raw.get("segments"), list):
        raise ValueError(f"{path} is not a session manifest: no segments list")
    return SessionManifest.from_dict(Path(path), raw)


def new_manifest(folder: Path, *, source_id: str, session_id: str,
                 segment_seconds: float = 1200.0,
                 source_label: str = "") -> SessionManifest:
    """A fresh manifest for a session that has not written any media yet."""
    return SessionManifest(
        path=Path(folder) / MANIFEST_NAME,
        source_id=str(source_id),
        session_id=str(session_id),
        segment_seconds=float(segment_seconds),
        started_at=_iso_now(),
        media_started_at=_iso_now(),
        status="recording",
        source_label=source_label,
    )
