"""Bridge the VLM adapter into a capture session's ``memory.db``.

``cortex-clip index-session`` reads the *unindexed, non-duplicate* keyframes
from ``sessions/<session_id>/memory.db``, aligns whatever ASR segments the
session has to each keyframe, asks the configured VLM for an
:class:`~app.vlm.local_vlm.EpisodicSummary`, and persists the result in a new
``episodic_index`` table.

The database is opened in WAL mode and the whole batch is written inside one
``BEGIN IMMEDIATE`` transaction, so a crash cannot leave half an index behind and
a reader (the GUI) never blocks the writer for long.

ASR alignment
-------------
A capture session records audio in chunks.  Each timeline event points at the
chunk that was active when the frame was taken (``audio_segment_path``) and the
offset into it (``audio_offset_ms``).  The canonical ``asr_segments`` shape is::

    audio_segment_path TEXT, begin_ms INTEGER, end_ms INTEGER, text TEXT

where begin_ms/end_ms share the timeline's millisecond clock. The keyframe
uses segments from the same chunk within a small time window. A simpler table with
``start_ms``/``end_ms`` (absolute session-timeline milliseconds) is also
understood, as is a table that only has a path and text.  The table is optional:
if no ASR is available, ``--skip-asr`` (or simply an absent table) leaves the
transcript empty and the VLM still describes the frame.
"""

from __future__ import annotations

import concurrent.futures
import json
import os
import re
import sqlite3
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

from ..capture.session_store import resolve_media_path
from ..privacy_mode import is_global_privacy_enabled
from ..storage.paths import memory_db_path
from .local_vlm import (
    EpisodicSummary,
    MockVLMBackend,
    VLMError,
    VLMUnavailable,
    create_vlm_backend,
    parse_episodic_summary,
)

EPISODIC_INDEX_TABLE = "episodic_index"
ASR_SEGMENTS_TABLE = "asr_segments"
TIMELINE_TABLE = "timeline_events"

#: How far around a keyframe to look for speech, by default.
DEFAULT_ASR_LOOKBACK_MS = 5_000
DEFAULT_ASR_LOOKAHEAD_MS = 5_000
CONCURRENCY_ENV_VAR = "CORTEX_VLM_CONCURRENCY"
DEFAULT_MAX_WORKERS = 4

_INVALID_SESSION_CHARS = set('\\/:*?"<>|')

SALIENCE_FLOOR = 0.15
SALIENCE_WEIGHTS = (
    (re.compile(r"\b(?:traceback|error|oom|cuda)\b|报错|失败|异常", re.I), 0.88),
    (re.compile(r"\b(?:def|pip|successfully|passed|git|npm)\b|参数", re.I), 0.62),
    (re.compile(r"\bdocs\b|如何|文档|搜索|论文", re.I), 0.50),
    (re.compile(r"\bbilibili\b|B站|音乐|视频", re.I), 0.35),
)

_EPISODIC_SCHEMA = """
CREATE TABLE IF NOT EXISTS episodic_index (
    event_id          INTEGER PRIMARY KEY,
    session_id        TEXT    NOT NULL,
    timestamp_ms      INTEGER NOT NULL,
    frame_path        TEXT,
    window_title      TEXT    NOT NULL DEFAULT '',
    frame_diff_score  REAL    NOT NULL DEFAULT 0.0,
    asr_text          TEXT    NOT NULL DEFAULT '',
    summary           TEXT    NOT NULL,
    keywords          TEXT    NOT NULL,
    salience_hint     REAL    NOT NULL CHECK (salience_hint >= 0.0 AND salience_hint <= 1.0),
    backend           TEXT    NOT NULL DEFAULT '',
    model             TEXT    NOT NULL DEFAULT '',
    indexed_at_ms     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS episodic_index_timestamp
    ON episodic_index (timestamp_ms);
CREATE INDEX IF NOT EXISTS episodic_index_salience
    ON episodic_index (salience_hint DESC);

CREATE TABLE IF NOT EXISTS memory_state (
    event_id INTEGER PRIMARY KEY,
    is_starred INTEGER NOT NULL DEFAULT 0 CHECK (is_starred IN (0, 1)),
    starred_at_ms INTEGER NOT NULL DEFAULT 0,
    last_reviewed_at_ms INTEGER,
    review_count INTEGER NOT NULL DEFAULT 0
);
"""

#: Created only when absent, so an existing ASR writer with a slightly different
#: column set keeps ownership of its table.
_ASR_SCHEMA = """
CREATE TABLE IF NOT EXISTS asr_segments (
    segment_id         INTEGER PRIMARY KEY AUTOINCREMENT,
    audio_segment_path TEXT,
    begin_ms           INTEGER,
    end_ms             INTEGER,
    text               TEXT    NOT NULL DEFAULT '',
    language           TEXT    NOT NULL DEFAULT '',
    source             TEXT    NOT NULL DEFAULT '',
    created_at_ms      INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS asr_segments_audio
    ON asr_segments (audio_segment_path, begin_ms);
"""

_INDEX_UPSERT = """
INSERT INTO episodic_index (
    event_id, session_id, timestamp_ms, frame_path, window_title,
    frame_diff_score, asr_text, summary, keywords, salience_hint,
    backend, model, indexed_at_ms
) SELECT
    :event_id, :session_id, :timestamp_ms, :frame_path, :window_title,
    :frame_diff_score, :asr_text, :summary, :keywords, :salience_hint,
    :backend, :model, :indexed_at_ms
WHERE EXISTS (SELECT 1 FROM timeline_events WHERE event_id = :event_id)
ON CONFLICT(event_id) DO UPDATE SET
    session_id       = excluded.session_id,
    timestamp_ms     = excluded.timestamp_ms,
    frame_path       = excluded.frame_path,
    window_title     = excluded.window_title,
    frame_diff_score = excluded.frame_diff_score,
    asr_text         = excluded.asr_text,
    summary          = excluded.summary,
    keywords         = excluded.keywords,
    salience_hint    = excluded.salience_hint,
    backend          = excluded.backend,
    model            = excluded.model,
    indexed_at_ms    = excluded.indexed_at_ms
"""


def _validate_session_id(session_id: Any) -> str:
    text = str(session_id or "").strip()
    if not text or text in {".", ".."}:
        raise ValueError("session_id must not be empty")
    if any(character in _INVALID_SESSION_CHARS for character in text):
        raise ValueError(
            f"session_id contains a path separator or reserved character: {text!r}"
        )
    return text


def _quote_identifier(name: str) -> str:
    return '"' + str(name).replace('"', '""') + '"'


def _first_column(columns: Iterable[str], candidates: Sequence[str]) -> Optional[str]:
    available = set(columns)
    for candidate in candidates:
        if candidate in available:
            return candidate
    return None


@dataclass(frozen=True)
class Keyframe:
    """One non-duplicate timeline row that has a frame to describe."""

    event_id: int
    timestamp_ms: int
    window_title: str
    frame_path: str
    frame_diff_score: float
    audio_segment_path: Optional[str] = None
    audio_offset_ms: Optional[int] = None


@dataclass
class IndexResult:
    """What one ``index-session`` run did, as the CLI prints it."""

    session_id: str
    memory_db: str
    backend: str = ""
    model: str = ""
    considered: int = 0
    indexed: int = 0
    skipped: int = 0
    failed: int = 0
    remaining: int = 0
    asr_segments_used: int = 0
    warnings: List[str] = field(default_factory=list)
    errors: List[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return self.failed == 0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "session_id": self.session_id,
            "memory_db": self.memory_db,
            "backend": self.backend,
            "model": self.model,
            "considered": self.considered,
            "indexed": self.indexed,
            "skipped": self.skipped,
            "failed": self.failed,
            "remaining": self.remaining,
            "asr_segments_used": self.asr_segments_used,
            "warnings": list(self.warnings),
            "errors": list(self.errors),
        }


class EpisodicIndexStore:
    """Reader/writer for the ``episodic_index`` table of one session."""

    def __init__(self, path: Path, connection: sqlite3.Connection) -> None:
        self.path = Path(path)
        self._conn = connection

    # --- lifecycle -----------------------------------------------------------

    @classmethod
    def open(cls, path: Path, *, create_asr_table: bool = True) -> "EpisodicIndexStore":
        path = Path(path)
        if not path.is_file():
            raise FileNotFoundError(f"memory.db not found: {path}")
        connection = sqlite3.connect(
            str(path), timeout=5.0, check_same_thread=False, isolation_level=None,
        )
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA synchronous=NORMAL")
        connection.execute("PRAGMA busy_timeout=5000")
        connection.executescript(_EPISODIC_SCHEMA)
        # Older sessions stored only star state. Recheck under the SQLite write
        # lock in case the indexer and the API open the same old session at once.
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            columns = {row["name"] for row in connection.execute("PRAGMA table_info(memory_state)")}
            if "last_reviewed_at_ms" not in columns:
                connection.execute("ALTER TABLE memory_state ADD COLUMN last_reviewed_at_ms INTEGER")
            if "review_count" not in columns:
                connection.execute("ALTER TABLE memory_state ADD COLUMN review_count INTEGER NOT NULL DEFAULT 0")
        if create_asr_table and not connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='asr_segments'"
        ).fetchone():
            connection.executescript(_ASR_SCHEMA)
        return cls(path, connection)

    @property
    def session_dir(self) -> Path:
        return self.path.parent

    def journal_mode(self) -> str:
        row = self._conn.execute("PRAGMA journal_mode").fetchone()
        return str(row[0]).lower() if row else ""

    def close(self) -> None:
        connection = self._conn
        self._conn = None  # type: ignore[assignment]
        if connection is not None:
            connection.close()

    def __enter__(self) -> "EpisodicIndexStore":
        return self

    def __exit__(self, *exc_info: Any) -> None:
        self.close()

    # --- schema introspection ------------------------------------------------

    def _table_exists(self, name: str) -> bool:
        row = self._conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
            (str(name),),
        ).fetchone()
        return row is not None

    def _table_columns(self, name: str) -> List[str]:
        if not self._table_exists(name):
            return []
        rows = self._conn.execute(
            f"PRAGMA table_info({_quote_identifier(name)})"
        ).fetchall()
        return [str(row["name"]) for row in rows]

    # --- keyframes -----------------------------------------------------------

    def _timeline_select(self) -> str:
        columns = self._table_columns(TIMELINE_TABLE)
        if not columns:
            raise ValueError(
                f"{self.path} has no {TIMELINE_TABLE} table; is this a capture session?"
            )
        required = {"event_id", "timestamp_ms", "window_title", "frame_path",
                    "frame_diff_score", "is_duplicate"}
        missing = sorted(required - set(columns))
        if missing:
            raise ValueError(
                f"{TIMELINE_TABLE} is missing required column(s): {', '.join(missing)}"
            )
        audio_path = (
            "audio_segment_path" if "audio_segment_path" in columns
            else "NULL AS audio_segment_path"
        )
        audio_offset = (
            "audio_offset_ms" if "audio_offset_ms" in columns
            else "NULL AS audio_offset_ms"
        )
        return (
            "SELECT event_id, timestamp_ms, window_title, frame_path, "
            f"frame_diff_score, {audio_path}, {audio_offset} "
            f"FROM {TIMELINE_TABLE}"
        )

    def _keyframes(self, sql: str, params: Sequence[Any]) -> List[Keyframe]:
        rows = self._conn.execute(sql, list(params)).fetchall()
        return [
            Keyframe(
                event_id=int(row["event_id"]),
                timestamp_ms=int(row["timestamp_ms"]),
                window_title=str(row["window_title"] or ""),
                frame_path=str(row["frame_path"]),
                frame_diff_score=float(row["frame_diff_score"] or 0.0),
                audio_segment_path=row["audio_segment_path"],
                audio_offset_ms=(
                    None if row["audio_offset_ms"] is None
                    else int(row["audio_offset_ms"])
                ),
            )
            for row in rows
        ]

    def pending_keyframes(
        self,
        *,
        force: bool = False,
        limit: Optional[int] = None,
        replace_mock: bool = False,
    ) -> List[Keyframe]:
        """Keyframes needing an index row or a real replacement for a mock row."""
        sql = self._timeline_select()
        sql += " WHERE is_duplicate = 0 AND frame_path IS NOT NULL AND frame_path <> ''"
        params: List[Any] = []
        if not force:
            sql += (f" AND NOT EXISTS (SELECT 1 FROM {EPISODIC_INDEX_TABLE} e "
                    "WHERE e.event_id = timeline_events.event_id")
            if replace_mock:
                sql += " AND e.backend <> ?"
                params.append(MockVLMBackend.name)
            sql += ")"
        sql += " ORDER BY timestamp_ms, event_id"
        if limit is not None:
            sql += " LIMIT ?"
            params.append(int(limit))
        return self._keyframes(sql, params)

    def count_keyframes(self) -> int:
        """Every non-duplicate timeline row that has a frame."""
        sql = (
            f"SELECT COUNT(*) FROM {TIMELINE_TABLE} "
            "WHERE is_duplicate = 0 AND frame_path IS NOT NULL AND frame_path <> ''"
        )
        row = self._conn.execute(sql).fetchone()
        return int(row[0]) if row else 0

    def count_indexed(self, *, exclude_mock: bool = False) -> int:
        sql = f"SELECT COUNT(*) FROM {EPISODIC_INDEX_TABLE}"
        params = ()
        if exclude_mock:
            sql += " WHERE backend <> ?"
            params = (MockVLMBackend.name,)
        row = self._conn.execute(sql, params).fetchone()
        return int(row[0]) if row else 0

    def count_unindexed_keyframes(self) -> int:
        sql = (
            f"SELECT COUNT(*) FROM {TIMELINE_TABLE} t "
            "WHERE t.is_duplicate = 0 AND t.frame_path IS NOT NULL "
            "AND t.frame_path <> '' AND NOT EXISTS ("
            f"SELECT 1 FROM {EPISODIC_INDEX_TABLE} e WHERE e.event_id = t.event_id)"
        )
        row = self._conn.execute(sql).fetchone()
        return int(row[0]) if row else 0

    # --- ASR alignment -------------------------------------------------------

    def _session_start_ms(self) -> Optional[int]:
        if not self._table_exists("capture_meta"):
            return None
        try:
            row = self._conn.execute(
                "SELECT value FROM capture_meta WHERE key = 'started_at_ms'"
            ).fetchone()
        except sqlite3.Error:
            return None
        if row is None:
            return None
        try:
            return int(str(row[0]))
        except (TypeError, ValueError):
            return None

    def purge_revision(self) -> str:
        if not self._table_exists("capture_meta"):
            return "0"
        row = self._conn.execute(
            "SELECT value FROM capture_meta WHERE key = 'purge_revision'"
        ).fetchone()
        return row[0] if row else "0"

    def asr_segments_for(
        self,
        event: Keyframe,
        *,
        lookback_ms: int = DEFAULT_ASR_LOOKBACK_MS,
        lookahead_ms: int = DEFAULT_ASR_LOOKAHEAD_MS,
        columns: Optional[Sequence[str]] = None,
        session_start_ms: Optional[int] = None,
        exclude_fake: bool = False,
    ) -> List[Tuple[int, str]]:
        """Return aligned (timeline milliseconds, text) pairs, including legacy ASR."""
        if columns is None:
            columns = self._table_columns(ASR_SEGMENTS_TABLE)
            session_start_ms = self._session_start_ms()
        if not columns:
            return []
        text_col = _first_column(
            columns, ("text", "transcript", "content", "asr_text"),
        )
        if text_col is None:
            return []
        path_col = _first_column(
            columns,
            ("audio_segment_path", "segment_path", "audio_path", "chunk_path"),
        )
        begin_col = _first_column(columns, ("begin_ms", "start_ms", "offset_ms"))
        end_col = _first_column(columns, ("end_ms", "finish_ms"))
        begin = _quote_identifier(begin_col) if begin_col else "NULL"
        end = _quote_identifier(end_col) if end_col else "NULL"
        text = _quote_identifier(text_col)
        order = begin if begin_col else "rowid"
        filters = [f"trim({text}) <> ''"]
        if exclude_fake and "source" in columns:
            filters.append("COALESCE(source, '') <> 'fake'")
        params: list[Any] = []
        offsets = [0]
        if path_col:
            if event.audio_segment_path:
                filters.append(f"{_quote_identifier(path_col)} = ?")
                params.append(event.audio_segment_path)
                if event.audio_offset_ms is not None:
                    offsets.append(event.timestamp_ms - event.audio_offset_ms)
            else:
                filters.append(f"{_quote_identifier(path_col)} IS NULL")
        if session_start_ms is not None and session_start_ms not in offsets:
            offsets.insert(1, session_start_ms)

        select = (f"SELECT {begin}, {text} FROM {ASR_SEGMENTS_TABLE} "
                  f"WHERE {' AND '.join(filters)}")
        if not (begin_col and end_col):
            return [(event.timestamp_ms, " ".join(row[1].split())) for row in
                    self._conn.execute(f"{select} ORDER BY {order} LIMIT 5", params)]
        for offset in offsets:
            center = event.timestamp_ms - offset
            rows = self._conn.execute(
                f"{select} AND {end} >= ? AND {begin} <= ? ORDER BY {order} LIMIT 8",
                [*params, center - lookback_ms, center + lookahead_ms],
            ).fetchall()
            if rows:
                return [(row[0] + offset, " ".join(row[1].split())) for row in rows]
        if path_col and event.audio_segment_path and event.audio_offset_ms is not None:
            # Earlier ASR importers wrote chunk-relative times and could omit
            # speech within the frame window. Preserve their nearby fallback.
            origin = event.timestamp_ms - event.audio_offset_ms
            row = self._conn.execute(
                f"{select} AND {begin} BETWEEN 0 AND ? ORDER BY {order} DESC LIMIT 1",
                [*params, event.audio_offset_ms + lookahead_ms],
            ).fetchone()
            if row and event.timestamp_ms >= 100_000_000_000:
                return [(row[0] + origin, " ".join(row[1].split()))]
        return []

    def asr_text_for(self, event: Keyframe, **window: int) -> str:
        return " ".join(text for _, text in self.asr_segments_for(event, **window))[:4000]

    # --- writes --------------------------------------------------------------

    def write_entries(
        self,
        entries: Sequence[Mapping[str, Any]],
        *,
        expected_purge_revision: str | None = None,
    ) -> int:
        """Upsert a batch of index rows atomically (one transaction)."""
        if not entries:
            return 0
        self._conn.execute("BEGIN IMMEDIATE")
        try:
            if expected_purge_revision is not None and self.purge_revision() != expected_purge_revision:
                self._conn.rollback()
                return 0
            cursor = self._conn.executemany(_INDEX_UPSERT, entries)
            self._conn.execute("COMMIT")
        except BaseException:
            self._conn.execute("ROLLBACK")
            raise
        return cursor.rowcount

    def rows(self, *, limit: Optional[int] = None) -> List[Dict[str, Any]]:
        sql = f"SELECT * FROM {EPISODIC_INDEX_TABLE} ORDER BY timestamp_ms, event_id"
        params: List[Any] = []
        if limit is not None:
            sql += " LIMIT ?"
            params.append(int(limit))
        rows = self._conn.execute(sql, params).fetchall()
        return [dict(row) for row in rows]


def _backend_identity(backend: Any) -> Tuple[str, str]:
    return (
        str(getattr(backend, "name", backend.__class__.__name__)),
        str(getattr(backend, "model", "") or ""),
    )


def _describe(
    backend: Any,
    frame: Path,
    window_title: str,
    asr_text: str,
    frame_diff_score: float,
) -> EpisodicSummary:
    try:
        result = backend.describe_episodic_moment(
            frame, window_title, asr_text, frame_diff_score=float(frame_diff_score),
        )
    except TypeError as exc:
        # A third-party backend written against the three-argument form is
        # still useful; the frame-difference hint is optional.
        if "frame_diff_score" not in str(exc):
            raise
        result = backend.describe_episodic_moment(frame, window_title, asr_text)
    if isinstance(result, EpisodicSummary):
        return result
    return parse_episodic_summary(result)


def _resolve_max_workers(max_workers: Optional[int]) -> int:
    if max_workers is not None:
        return max(1, int(max_workers))
    if is_global_privacy_enabled():
        return 2
    raw = (os.environ.get(CONCURRENCY_ENV_VAR) or "").strip()
    if raw:
        try:
            parsed = int(raw)
        except ValueError:
            return DEFAULT_MAX_WORKERS
        if parsed >= 1:
            return parsed
    return DEFAULT_MAX_WORKERS


def index_session(
    root: Path,
    session_id: str,
    backend: Any,
    *,
    skip_asr: bool = False,
    force: bool = False,
    limit: Optional[int] = None,
    asr_lookback_ms: int = DEFAULT_ASR_LOOKBACK_MS,
    asr_lookahead_ms: int = DEFAULT_ASR_LOOKAHEAD_MS,
    max_workers: Optional[int] = None,
) -> IndexResult:
    """Index the pending keyframes of one capture session.

    Args:
        root: workspace root containing ``sessions/``.
        session_id: the capture session to index.
        backend: a VLM backend (or a backend name accepted by
            :func:`create_vlm_backend`).
        skip_asr: ignore any ``asr_segments`` table (useful when a session has
            no audio or its ASR has not been run yet).
        force: re-index keyframes that already have a row (upsert).
        limit: stop after this many pending keyframes (a smoke-test knob).
        asr_lookback_ms / asr_lookahead_ms: the speech window around a frame.

    Raises:
        FileNotFoundError: no ``memory.db`` for the session.
        VLMUnavailable: no backend is reachable/configured.  Per-frame response
            failures are collected in the result instead of aborting the run.
    """
    root = Path(root)
    session_id = _validate_session_id(session_id)
    if isinstance(backend, str):
        backend = create_vlm_backend(backend=backend)

    db_path = memory_db_path(root, session_id)
    if not db_path.is_file():
        raise FileNotFoundError(
            f"memory.db not found for session {session_id!r}: {db_path}"
        )

    backend_name, backend_model = _backend_identity(backend)
    result = IndexResult(
        session_id=session_id,
        memory_db=str(db_path),
        backend=backend_name,
        model=backend_model,
    )

    store = EpisodicIndexStore.open(db_path)
    try:
        revision = store.purge_revision()
        replace_mock = backend_name != MockVLMBackend.name
        keyframes = store.pending_keyframes(force=force, limit=limit, replace_mock=replace_mock)
        result.considered = len(keyframes)
        result.skipped = 0 if force else store.count_indexed(exclude_mock=replace_mock)

        # Phase 1 (Main thread): resolve frames and read aligned ASR from SQLite.
        work_items: List[Tuple[int, Keyframe, Path, str]] = []
        for event in keyframes:
            frame = resolve_media_path(store.session_dir, event.frame_path)
            if frame is None or not frame.is_file():
                result.failed += 1
                result.warnings.append(
                    f"event {event.event_id}: keyframe not found: "
                    f"{event.frame_path!r}"
                )
                continue

            asr_text = (
                "" if skip_asr
                else store.asr_text_for(
                    event,
                    lookback_ms=asr_lookback_ms,
                    lookahead_ms=asr_lookahead_ms,
                    exclude_fake=backend_name != MockVLMBackend.name,
                )
            )
            if asr_text:
                result.asr_segments_used += 1

            work_items.append((len(work_items), event, frame, asr_text))

        # Phase 2: execute VLM inference sequentially or in a thread pool.
        summaries: List[Optional[EpisodicSummary]] = [None] * len(work_items)
        item_errors: List[Optional[str]] = [None] * len(work_items)

        if work_items:
            workers = min(_resolve_max_workers(max_workers), len(work_items))
            if workers <= 1:
                for idx, event, frame, asr_text in work_items:
                    try:
                        summaries[idx] = _describe(
                            backend,
                            frame,
                            event.window_title,
                            asr_text,
                            event.frame_diff_score,
                        )
                    except VLMUnavailable:
                        # The backend itself is down; every later frame would fail the
                        # same way, so let the CLI report the hardware/backend exit code.
                        raise
                    except VLMError as exc:
                        item_errors[idx] = f"event {event.event_id}: {exc}"
                    except Exception as exc:  # noqa: BLE001 - one bad frame is not fatal
                        item_errors[idx] = (
                            f"event {event.event_id}: {exc.__class__.__name__}: {exc}"
                        )
            else:
                executor = concurrent.futures.ThreadPoolExecutor(max_workers=workers)
                try:
                    future_to_item = {
                        executor.submit(
                            _describe,
                            backend,
                            frame,
                            event.window_title,
                            asr_text,
                            event.frame_diff_score,
                        ): (idx, event)
                        for idx, event, frame, asr_text in work_items
                    }
                    for future in concurrent.futures.as_completed(future_to_item):
                        idx, event = future_to_item[future]
                        try:
                            summaries[idx] = future.result()
                        except VLMUnavailable:
                            for pending in future_to_item:
                                pending.cancel()
                            raise
                        except VLMError as exc:
                            item_errors[idx] = f"event {event.event_id}: {exc}"
                        except Exception as exc:  # noqa: BLE001 - one bad frame is not fatal
                            item_errors[idx] = (
                                f"event {event.event_id}: {exc.__class__.__name__}: {exc}"
                            )
                finally:
                    executor.shutdown(wait=True, cancel_futures=True)

        # Phase 3 (Main thread): assemble rows in original order and commit atomically.
        entries: List[Dict[str, Any]] = []
        indexed_at_ms = int(round(time.time() * 1000.0))
        for idx, event, _frame, asr_text in work_items:
            error = item_errors[idx]
            if error is not None:
                result.failed += 1
                result.errors.append(error)
                continue
            summary = summaries[idx]
            if summary is None:
                continue
            entries.append({
                "event_id": event.event_id,
                "session_id": session_id,
                "timestamp_ms": event.timestamp_ms,
                "frame_path": event.frame_path,
                "window_title": event.window_title,
                "frame_diff_score": float(event.frame_diff_score),
                "asr_text": asr_text,
                "summary": summary.summary,
                "keywords": json.dumps(summary.keywords, ensure_ascii=False),
                "salience_hint": weighted_salience(
                    summary.salience_hint, event.window_title, summary.summary, *summary.keywords,
                ),
                "backend": backend_name,
                "model": backend_model,
                "indexed_at_ms": indexed_at_ms,
            })

        result.indexed = store.write_entries(entries, expected_purge_revision=revision)
        if entries and revision != store.purge_revision():
            result.warnings.append("Recent data was deleted during indexing; refresh the remaining keyframes.")
        result.remaining = (store.count_keyframes() - store.count_indexed(exclude_mock=True)
                            if replace_mock else store.count_unindexed_keyframes())
        return result
    finally:
        store.close()


def weighted_salience(base: float, *texts: str) -> float:
    text = " ".join(texts)
    return max([base, SALIENCE_FLOOR, *(weight for pattern, weight in SALIENCE_WEIGHTS
                                       if pattern.search(text))])


def read_episodic_index(root: Path, session_id: str) -> List[Dict[str, Any]]:
    """Read one session's index rows, decoding ``keywords`` to a list."""
    session_id = _validate_session_id(session_id)
    path = memory_db_path(Path(root), session_id)
    if not path.is_file():
        return []
    connection = sqlite3.connect(str(path), timeout=5.0)
    connection.row_factory = sqlite3.Row
    try:
        try:
            rows = connection.execute(
                f"SELECT * FROM {EPISODIC_INDEX_TABLE} "
                "ORDER BY timestamp_ms, event_id"
            ).fetchall()
        except sqlite3.OperationalError:
            return []
    finally:
        connection.close()

    output: List[Dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        raw = item.get("keywords")
        if isinstance(raw, str):
            try:
                item["keywords"] = json.loads(raw)
            except json.JSONDecodeError:
                item["keywords"] = []
        output.append(item)
    return output


__all__ = [
    "EPISODIC_INDEX_TABLE",
    "ASR_SEGMENTS_TABLE",
    "DEFAULT_ASR_LOOKBACK_MS",
    "DEFAULT_ASR_LOOKAHEAD_MS",
    "CONCURRENCY_ENV_VAR",
    "DEFAULT_MAX_WORKERS",
    "Keyframe",
    "IndexResult",
    "EpisodicIndexStore",
    "index_session",
    "read_episodic_index",
]
