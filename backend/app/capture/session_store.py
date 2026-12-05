"""The unified episodic timeline for one capture session, in SQLite.

Every sampled moment becomes exactly one row, whether or not a new keyframe was
written: ``frame_path`` is ``NULL`` for a duplicate frame while
``is_duplicate`` says why, so a query can tell "nothing changed on screen" apart
from "capture was not running".  That heartbeat is the point of the table -- a
session's silence is recorded as silence rather than inferred from a gap.

The database lives at ``sessions/<session_id>/memory.db`` and runs in WAL mode:
a reader (the GUI, an analysis job) never blocks the recorder's insert, and a
crash leaves the committed rows intact.  Media paths are stored relative to the
session folder (``frames/...``, ``audio/...``) so a session can be copied or
renamed as one directory; :func:`resolve_media_path` turns one back into a path.

Only the standard library is used.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterator, List, Mapping, Optional

SCHEMA_VERSION = 1
MEMORY_DB_NAME = "memory.db"

#: The columns the timeline contract promises.  Extra columns (``process_name``,
#: ``is_duplicate``, ``fingerprint``) carry what the recorder knows and a reader
#: would otherwise have to re-derive.
REQUIRED_COLUMNS = (
    "event_id",
    "timestamp_ms",
    "window_title",
    "frame_path",
    "frame_diff_score",
    "audio_segment_path",
    "audio_offset_ms",
)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS timeline_events (
    event_id          INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp_ms      INTEGER NOT NULL,
    window_title      TEXT    NOT NULL DEFAULT '',
    frame_path        TEXT,
    frame_diff_score  REAL    NOT NULL DEFAULT 0.0,
    audio_segment_path TEXT,
    audio_offset_ms   INTEGER,
    process_name      TEXT    NOT NULL DEFAULT '',
    is_duplicate      INTEGER NOT NULL DEFAULT 0 CHECK (is_duplicate IN (0, 1)),
    fingerprint       TEXT    NOT NULL DEFAULT '',
    created_at_ms     INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS timeline_events_timestamp
    ON timeline_events (timestamp_ms);
CREATE INDEX IF NOT EXISTS timeline_events_keyframes
    ON timeline_events (is_duplicate, timestamp_ms);

CREATE TABLE IF NOT EXISTS capture_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


@dataclass(frozen=True)
class TimelineEvent:
    """One row of the unified timeline."""

    event_id: int
    timestamp_ms: int
    window_title: str = ""
    frame_path: Optional[str] = None
    frame_diff_score: float = 0.0
    audio_segment_path: Optional[str] = None
    audio_offset_ms: Optional[int] = None
    process_name: str = ""
    is_duplicate: bool = False
    fingerprint: str = ""
    created_at_ms: int = 0

    @classmethod
    def from_row(cls, row: sqlite3.Row) -> "TimelineEvent":
        return cls(
            event_id=int(row["event_id"]),
            timestamp_ms=int(row["timestamp_ms"]),
            window_title=str(row["window_title"] or ""),
            frame_path=row["frame_path"],
            frame_diff_score=float(row["frame_diff_score"] or 0.0),
            audio_segment_path=row["audio_segment_path"],
            audio_offset_ms=(None if row["audio_offset_ms"] is None
                             else int(row["audio_offset_ms"])),
            process_name=str(row["process_name"] or ""),
            is_duplicate=bool(row["is_duplicate"]),
            fingerprint=str(row["fingerprint"] or ""),
            created_at_ms=int(row["created_at_ms"] or 0),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "event_id": self.event_id,
            "timestamp_ms": self.timestamp_ms,
            "window_title": self.window_title,
            "process_name": self.process_name,
            "frame_path": self.frame_path,
            "frame_diff_score": self.frame_diff_score,
            "is_duplicate": self.is_duplicate,
            "fingerprint": self.fingerprint,
            "audio_segment_path": self.audio_segment_path,
            "audio_offset_ms": self.audio_offset_ms,
            "created_at_ms": self.created_at_ms,
        }


def resolve_media_path(session_dir: Path, stored: Optional[str]) -> Optional[Path]:
    """Resolve a stored relative media path against the session folder."""
    if not stored:
        return None
    candidate = Path(str(stored).replace("\\", "/"))
    return candidate if candidate.is_absolute() else Path(session_dir) / candidate


def _meta_text(value: Any) -> str:
    """A meta value as text; lists/dicts survive as JSON, ``None`` as empty."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (list, tuple, dict)):
        return json.dumps(value, ensure_ascii=False)
    return str(value)


class TimelineStore:
    """The writer/reader for one session's ``memory.db``.

    The connection is opened with ``check_same_thread=False`` and guarded by a
    lock: the audio recorder never writes here, but the GUI may read the same
    database from another thread, and a future capture loop may log from more
    than one.
    """

    def __init__(self, path: Path, connection: sqlite3.Connection) -> None:
        self.path = Path(path)
        self._conn = connection
        self._lock = threading.RLock()

    # --- lifecycle -----------------------------------------------------------

    @classmethod
    def open(cls, path: Path, *, timeout: float = 5.0) -> "TimelineStore":
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(
            str(path), timeout=float(timeout), check_same_thread=False,
        )
        connection.row_factory = sqlite3.Row
        # WAL: one writer, many readers, and a committed row survives a crash.
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA synchronous=NORMAL")
        connection.execute("PRAGMA busy_timeout=5000")
        connection.executescript(_SCHEMA)
        connection.commit()
        return cls(path, connection)

    @property
    def session_dir(self) -> Path:
        return self.path.parent

    def journal_mode(self) -> str:
        """The database's current journal mode (``"wal"`` for a capture DB)."""
        with self._lock:
            row = self._conn.execute("PRAGMA journal_mode").fetchone()
        return str(row[0]).lower() if row else ""

    def close(self) -> None:
        with self._lock:
            connection = self._conn
            self._conn = None  # type: ignore[assignment]
        if connection is not None:
            connection.close()

    def __enter__(self) -> "TimelineStore":
        return self

    def __exit__(self, *exc_info: Any) -> None:
        self.close()

    # --- events --------------------------------------------------------------

    def log_event(
        self,
        *,
        timestamp_ms: int,
        window_title: str = "",
        frame_path: Optional[str] = None,
        frame_diff_score: float = 0.0,
        audio_segment_path: Optional[str] = None,
        audio_offset_ms: Optional[int] = None,
        process_name: str = "",
        is_duplicate: bool = False,
        fingerprint: str = "",
        created_at_ms: Optional[int] = None,
    ) -> int:
        """Insert one timeline row atomically and return its ``event_id``."""
        created = (int(round(time.time() * 1000.0)) if created_at_ms is None
                   else int(created_at_ms))
        with self._lock:
            with self._conn:
                cursor = self._conn.execute(
                    """
                    INSERT INTO timeline_events (
                        timestamp_ms, window_title, frame_path, frame_diff_score,
                        audio_segment_path, audio_offset_ms, process_name,
                        is_duplicate, fingerprint, created_at_ms
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        int(timestamp_ms),
                        str(window_title or ""),
                        frame_path,
                        float(frame_diff_score),
                        audio_segment_path,
                        (None if audio_offset_ms is None else int(audio_offset_ms)),
                        str(process_name or ""),
                        1 if is_duplicate else 0,
                        str(fingerprint or ""),
                        created,
                    ),
                )
                return int(cursor.lastrowid or 0)

    def events(
        self,
        *,
        limit: Optional[int] = None,
        after_id: Optional[int] = None,
        since_ms: Optional[int] = None,
        only_keyframes: bool = False,
    ) -> List[TimelineEvent]:
        """Timeline rows in chronological order, optionally filtered."""
        sql = "SELECT * FROM timeline_events"
        clauses: List[str] = []
        params: List[Any] = []
        if after_id is not None:
            clauses.append("event_id > ?")
            params.append(int(after_id))
        if since_ms is not None:
            clauses.append("timestamp_ms >= ?")
            params.append(int(since_ms))
        if only_keyframes:
            clauses.append("is_duplicate = 0")
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        sql += " ORDER BY event_id"
        if limit is not None:
            sql += " LIMIT ?"
            params.append(int(limit))
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
        return [TimelineEvent.from_row(row) for row in rows]

    def iter_events(self, **kwargs: Any) -> Iterator[TimelineEvent]:
        yield from self.events(**kwargs)

    def last_event(self) -> Optional[TimelineEvent]:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM timeline_events ORDER BY event_id DESC LIMIT 1"
            ).fetchone()
        return None if row is None else TimelineEvent.from_row(row)

    def count(self, *, only_keyframes: bool = False) -> int:
        sql = "SELECT COUNT(*) FROM timeline_events"
        if only_keyframes:
            sql += " WHERE is_duplicate = 0"
        with self._lock:
            row = self._conn.execute(sql).fetchone()
        return int(row[0]) if row else 0

    # --- session metadata ----------------------------------------------------

    def set_meta(self, values: Mapping[str, Any]) -> None:
        """Upsert session-level facts (id, interval, counters, status)."""
        rows = [(str(key), _meta_text(value)) for key, value in values.items()]
        if not rows:
            return
        with self._lock:
            with self._conn:
                self._conn.executemany(
                    """
                    INSERT INTO capture_meta (key, value) VALUES (?, ?)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value
                    """,
                    rows,
                )

    def get_meta(self, key: str, default: Optional[str] = None) -> Optional[str]:
        with self._lock:
            row = self._conn.execute(
                "SELECT value FROM capture_meta WHERE key = ?", (str(key),)
            ).fetchone()
        return default if row is None else str(row[0])

    def meta(self) -> Dict[str, str]:
        with self._lock:
            rows = self._conn.execute("SELECT key, value FROM capture_meta").fetchall()
        return {str(row["key"]): str(row["value"]) for row in rows}
