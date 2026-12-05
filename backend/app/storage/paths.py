"""Where a session's artifacts live.

Every pipeline stage writes below ``<root>/processed/<session_id>/`` so a
session can be copied, backed up or removed as one folder.  The helpers here
are the only place that spells that layout out; a stage that needs a path asks
for it instead of joining strings by hand.
"""

from __future__ import annotations

from pathlib import Path


def processed_root(root: Path) -> Path:
    """The folder holding every processed session."""
    return Path(root) / "processed"


def processed_dir(root: Path, session_id: str) -> Path:
    """The artifact folder for one session."""
    return processed_root(root) / str(session_id)


def ensure_processed_dir(root: Path, session_id: str) -> Path:
    """Create (if needed) and return a session's artifact folder."""
    path = processed_dir(root, session_id)
    path.mkdir(parents=True, exist_ok=True)
    return path


# --- capture layout ----------------------------------------------------------
#
# A capture session is raw material, not a derived artifact: screenshots,
# audio chunks and the timeline database.  It therefore lives in its own
# ``sessions/`` tree instead of ``processed/``, and can be backed up, moved or
# deleted as one folder without touching anything the pipeline produced.

CAPTURE_DIRNAME = "sessions"
FRAMES_DIRNAME = "frames"
AUDIO_DIRNAME = "audio"
MEMORY_DB_FILENAME = "memory.db"


def sessions_root(root: Path) -> Path:
    """The folder holding every captured session."""
    return Path(root) / CAPTURE_DIRNAME


def session_dir(root: Path, session_id: str) -> Path:
    """The folder for one capture session."""
    return sessions_root(root) / str(session_id)


def ensure_session_dir(root: Path, session_id: str) -> Path:
    """Create (if needed) and return one capture session's folder."""
    path = session_dir(root, session_id)
    path.mkdir(parents=True, exist_ok=True)
    return path


def frames_dir(root: Path, session_id: str) -> Path:
    """Where a session's non-duplicate JPEG keyframes live."""
    return session_dir(root, session_id) / FRAMES_DIRNAME


def audio_dir(root: Path, session_id: str) -> Path:
    """Where a session's segmented audio chunks live."""
    return session_dir(root, session_id) / AUDIO_DIRNAME


def memory_db_path(root: Path, session_id: str) -> Path:
    """The session's unified episodic timeline (SQLite, WAL mode)."""
    return session_dir(root, session_id) / MEMORY_DB_FILENAME
