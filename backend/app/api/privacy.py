"""Remove recent capture evidence and invalidate derived memory packs."""

import math
import os
import re
import time
import wave
from pathlib import Path

from .store import SessionReader, media_file
from ..clips.extract import ffprobe_duration

CHUNK_NAME = re.compile(r"seg_\d+_(\d+)\.(?:mkv|wav)", re.I)
FRAME_NAME = re.compile(r"frame_\d+_(\d+)\.(?:jpg|jpeg|png)", re.I)


def chunk_start(path: Path) -> int | None:
    match = CHUNK_NAME.fullmatch(path.name)
    return int(match[1]) if match else None


def _chunk_length(path: Path) -> int | None:
    if path.suffix.lower() == ".wav":
        try:
            with wave.open(str(path), "rb") as audio:
                return math.ceil(audio.getnframes() / audio.getframerate() * 1000)
        except (OSError, EOFError, ValueError, ZeroDivisionError, wave.Error):
            return None
    seconds = ffprobe_duration(path, os.environ.get("CORTEX_FFPROBE") or "ffprobe")
    if seconds is not None and math.isfinite(seconds) and seconds > 0:
        return math.ceil(seconds * 1000)
    return None


def delete_recent(reader: SessionReader, pack_path: Path, since_ms: int | None, minutes: float) -> dict:
    with reader.lock:
        db = reader.db
        db.execute("PRAGMA secure_delete=ON")
        db.execute("BEGIN IMMEDIATE")
        try:
            db.execute("CREATE TABLE IF NOT EXISTS capture_purge_pending(path TEXT PRIMARY KEY)")
            rows = db.execute("SELECT * FROM timeline_events ORDER BY timestamp_ms").fetchall()
            latest_tick = rows[-1]["timestamp_ms"] if rows else 0
            session_start = reader.index._session_start_ms() or 0
            audio = {p for p in (reader.directory / "audio").glob("seg_*")
                     if media_file(reader.directory, f"audio/{p.name}", "audio") == p}
            chunks = sorted((start, p) for p in audio if (start := chunk_start(p)) is not None)
            ended_at = int(_meta(db, "ended_at_ms") or 0)
            lengths = {}
            latest_audio = chunks[-1][0] if chunks else 0
            if chunks and not ended_at and since_ms is None:
                last = chunks[-1][1]
                lengths[last] = _chunk_length(last)
                latest_audio += lengths[last] or 0
            latest = max(latest_tick, latest_audio, session_start, ended_at)
            # An explicit small cutoff is session-relative. Minutes are relative
            # to the latest captured evidence and work on archived sessions.
            duration_ms = round(min(minutes, latest / 60_000) * 60_000)
            cutoff = (max(0, latest - duration_ms) if since_ms is None
                      else since_ms + session_start if since_ms < 100_000_000_000 <= session_start
                      else since_ms)
            removed = [row for row in rows if row["timestamp_ms"] >= cutoff]
            frames = {p for row in removed
                      if (p := media_file(reader.directory, row["frame_path"], "frames"))}
            for path in (reader.directory / "frames").glob("frame_*"):
                match = FRAME_NAME.fullmatch(path.name)
                if match and int(match[1]) >= cutoff and media_file(
                    reader.directory, f"frames/{path.name}", "frames",
                ) == path:
                    frames.add(path)
            audio_to_delete = set()
            for index, (start, path) in enumerate(chunks):
                # The capture recorder closes a chunk before starting its successor.
                # Probe the boundary chunk when its configured length may have changed.
                if index + 1 < len(chunks) and chunks[index + 1][0] <= cutoff:
                    continue
                if start < cutoff:
                    if path not in lengths:
                        lengths[path] = _chunk_length(path)
                    length = lengths[path]
                    if length is not None and start + length <= cutoff:
                        continue
                audio_to_delete.add(path)
            audio_to_delete.update(p for row in removed
                                   if (p := media_file(reader.directory, row["audio_segment_path"], "audio")))
            paths = {row["audio_segment_path"] for row in rows
                     if media_file(reader.directory, row["audio_segment_path"], "audio") in audio_to_delete}
            paths.update(p.relative_to(reader.directory).as_posix() for p in audio_to_delete)
            removed_ids = [row["event_id"] for row in removed]
            db.executemany("DELETE FROM episodic_index WHERE event_id = ?", [(i,) for i in removed_ids])
            db.executemany("DELETE FROM episodic_index WHERE event_id IN ("
                           "SELECT event_id FROM timeline_events WHERE audio_segment_path = ?)",
                           [(p,) for p in paths])
            db.execute("DELETE FROM memory_state WHERE event_id IN ("
                       "SELECT event_id FROM timeline_events WHERE timestamp_ms >= ?)", (cutoff,))
            db.execute("DELETE FROM timeline_events WHERE timestamp_ms >= ?", (cutoff,))
            asr_deleted = 0
            columns = reader.index._table_columns("asr_segments")
            audio_column = next((name for name in ("audio_segment_path", "segment_path",
                                                   "audio_path", "chunk_path") if name in columns), None)
            if audio_column:
                asr_deleted += db.executemany(
                    f"DELETE FROM asr_segments WHERE {audio_column} = ?", [(p,) for p in paths],
                ).rowcount
            end_column = next((name for name in ("end_ms", "finish_ms") if name in columns), None)
            derived_deleted = 0
            if end_column:
                relative_cutoff = max(0, cutoff - session_start)
                # A legacy transcript may match distant keyframes through a
                # custom lookahead. Invalidate speech-derived rows in exactly
                # the audio-path group the indexer would have read.
                scope = f" RETURNING {audio_column}" if audio_column else ""
                removed_speech = db.execute(f"""
                    DELETE FROM asr_segments WHERE {end_column} >= ?
                    OR ({end_column} < 100000000000 AND {end_column} >= ?)
                    {scope}
                """, (cutoff, relative_cutoff))
                groups = {r[0] for r in removed_speech.fetchall()} if audio_column else set()
                asr_deleted += removed_speech.rowcount
                if removed_speech.rowcount:
                    if audio_column:
                        db.executemany("DELETE FROM episodic_index WHERE asr_text <> '' AND event_id IN ("
                                       "SELECT event_id FROM timeline_events WHERE audio_segment_path IS ?)",
                                       [(p,) for p in groups])
                    else:
                        db.execute("DELETE FROM episodic_index WHERE asr_text <> ''")
            # Untagged speech can be matched to distant keyframes. Its source
            # rows may already have been replaced by a later transcription.
            if cutoff <= latest:
                query = "DELETE FROM episodic_index WHERE asr_text <> ''"
                if audio_column:
                    query += (" AND event_id IN (SELECT event_id FROM timeline_events"
                              " WHERE audio_segment_path IS NULL OR audio_segment_path = '')")
                derived_deleted = db.execute(query).rowcount
            if reader.index._table_exists("capture_asr_done"):
                db.executemany("DELETE FROM capture_asr_done WHERE audio_segment_path = ?",
                               [(p,) for p in paths])
            db.executemany("""
                UPDATE timeline_events SET audio_segment_path = NULL, audio_offset_ms = NULL
                WHERE audio_segment_path = ?
            """, [(p,) for p in paths])
            for key, query in {
                "events": "SELECT COUNT(*) FROM timeline_events",
                "keyframes": "SELECT COUNT(*) FROM timeline_events WHERE is_duplicate=0",
                "duplicates": "SELECT COUNT(*) FROM timeline_events WHERE is_duplicate=1",
            }.items():
                db.execute("UPDATE capture_meta SET value = (" + query + ") WHERE key = ?", (key,))
            files = frames | audio_to_delete
            if files or removed or asr_deleted or derived_deleted:
                files.add(pack_path)
                db.execute("""
                    INSERT INTO capture_meta VALUES ('purge_revision', '1')
                    ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1
                """)
            db.executemany("INSERT OR IGNORE INTO capture_purge_pending VALUES (?)",
                           [(str(p),) for p in sorted(files)])
            db.commit()
        except BaseException:
            db.rollback()
            raise

        deleted_files = 0
        for (stored,) in db.execute("SELECT path FROM capture_purge_pending").fetchall():
            path = Path(stored)
            allowed = path == pack_path or any(
                media_file(reader.directory, stored, folder) == path for folder in ("frames", "audio")
            )
            if not allowed:
                raise ValueError("invalid path in pending purge")
            existed = path.is_file()
            for attempt in range(4):
                try:
                    path.unlink(missing_ok=True)
                    break
                except PermissionError:
                    if attempt == 3:
                        raise
                    time.sleep(0.025 * (attempt + 1))
            db.execute("DELETE FROM capture_purge_pending WHERE path = ?", (stored,))
            deleted_files += int(existed)
        # An external SQLite reader can hold the WAL even after normal files
        # are gone. Keep the write API prompt and surface the result.
        busy_timeout = db.execute("PRAGMA busy_timeout").fetchone()[0]
        try:
            db.execute("PRAGMA busy_timeout=200")
            checkpoint = db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        finally:
            db.execute(f"PRAGMA busy_timeout={busy_timeout}")
        return dict(deleted_event_ids=removed_ids, deleted_events=len(removed_ids),
                    deleted_asr_segments=asr_deleted, deleted_files=deleted_files,
                    since_ms=cutoff, wal_truncated=not bool(checkpoint[0]))


def _meta(db, key: str) -> str | None:
    row = db.execute("SELECT value FROM capture_meta WHERE key=?", (key,)).fetchone()
    return row[0] if row else None
