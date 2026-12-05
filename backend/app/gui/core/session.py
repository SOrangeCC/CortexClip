"""Read-only session snapshots for the GUI.

A snapshot gathers the artifacts a page needs -- manifest, timeline, candidate
windows, clip rows and the last pipeline run -- without importing Qt.  Pages
render a snapshot; they never re-derive paths or parse JSON themselves.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

from ...candidates import CANDIDATES_FILE, candidate_windows, read_candidates
from ...clips.manifest import FILENAME as CLIPS_FILE, read_manifest
from ...pipeline import pipeline_status_path, read_state
from ...session.manifest import MANIFEST_NAME, SessionManifest, load_manifest
from ...session.timeline import SessionTimeline, timeline_of
from ...storage.paths import processed_dir
from .review_store import review_path


@dataclass
class SessionSnapshot:
    """One session's artifacts, already parsed."""

    session_id: str
    directory: Path
    manifest: Optional[SessionManifest] = None
    timeline: Optional[SessionTimeline] = None
    candidates: List[Dict[str, Any]] = field(default_factory=list)
    clips: List[Dict[str, Any]] = field(default_factory=list)
    pipeline: Dict[str, Any] = field(default_factory=dict)
    review_path: Optional[Path] = None
    errors: List[str] = field(default_factory=list)

    @property
    def source_video(self) -> Optional[Path]:
        """The first segment file that still exists, if any."""
        if self.manifest is None:
            return None
        for segment in self.manifest.segments:
            path = self.manifest.resolved_segment(segment)
            if path.exists():
                return path
        return None

    @property
    def candidate_count(self) -> int:
        return len(self.candidates)

    @property
    def clip_count(self) -> int:
        return len(self.clips)

    @property
    def duration(self) -> Optional[float]:
        if self.timeline is not None:
            return self.timeline.recorded_seconds
        return None

    @property
    def status(self) -> str:
        return str(self.pipeline.get("status") or "not started")


def load_session(root: Path, session_id: str) -> SessionSnapshot:
    """Load one session, tolerating absent optional artifacts."""
    root = Path(root)
    directory = processed_dir(root, session_id)
    snapshot = SessionSnapshot(session_id=session_id, directory=directory)

    manifest_path = directory / MANIFEST_NAME
    if manifest_path.exists():
        try:
            snapshot.manifest = load_manifest(manifest_path)
            snapshot.timeline = timeline_of(snapshot.manifest)
        except (ValueError, OSError) as error:
            snapshot.errors.append(f"manifest: {error}")

    if (directory / CANDIDATES_FILE).exists():
        try:
            payload = read_candidates(root, session_id)
            snapshot.candidates = [window.to_dict() for window in candidate_windows(payload)]
        except (ValueError, OSError) as error:
            snapshot.errors.append(f"candidates: {error}")

    if (directory / CLIPS_FILE).exists():
        try:
            payload = read_manifest(directory / CLIPS_FILE)
            snapshot.clips = [row for row in payload.get("clips") or []
                              if isinstance(row, dict)]
        except (ValueError, OSError) as error:
            snapshot.errors.append(f"clips: {error}")

    snapshot.pipeline = read_state(pipeline_status_path(root, session_id))
    review = review_path(root, session_id)
    legacy_review = directory / review.name
    snapshot.review_path = next((p for p in (review, legacy_review) if p.is_file()), None)
    return snapshot


def discover_session_ids(root: Path) -> List[str]:
    """Session ids that have a directory under ``processed/``, newest first."""
    processed = Path(root) / "processed"
    if not processed.is_dir():
        return []
    folders = [entry for entry in processed.iterdir() if entry.is_dir()]
    folders.sort(key=lambda entry: entry.stat().st_mtime, reverse=True)
    return [entry.name for entry in folders]
