"""Transcribe captured audio directly into the session's memory.db."""

from __future__ import annotations

import math
import re
import sqlite3
import subprocess
import time
import wave
from contextlib import closing
from dataclasses import asdict, dataclass, field
from pathlib import Path

from ..capture.session_store import TimelineStore, resolve_media_path
from ..clips.extract import ffprobe_duration
from ..storage.paths import memory_db_path
from ..vlm.indexer import EpisodicIndexStore, _validate_session_id
from .backend import ASRBackend, AudioRef, FakeASRBackend
from .device import ASRDeviceUnavailable


@dataclass
class CaptureASRResult:
    session_id: str
    backend: str
    processed: int = 0
    skipped: int = 0
    segments_written: int = 0
    errors: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)


def _duration(path: Path, ffprobe: str) -> float:
    if path.suffix.lower() == ".wav":
        with wave.open(str(path), "rb") as audio:
            return audio.getnframes() / audio.getframerate()
    return ffprobe_duration(path, ffprobe) or 0


def run_asr_for_capture(
    root: Path,
    session_id: str,
    backend: ASRBackend,
    *,
    force: bool = False,
    ffprobe: str = "ffprobe",
) -> CaptureASRResult:
    session_id = _validate_session_id(session_id)
    path = memory_db_path(root, session_id)
    if not path.is_file():
        raise FileNotFoundError(f"memory.db not found: {path}")
    result = CaptureASRResult(session_id, backend.name)
    with TimelineStore.open(path) as timeline:
        revision = timeline.get_meta("purge_revision", "0")
        # Capture uses epoch milliseconds. Subtract the per-tick offset to
        # recover the chunk's origin without rounding the filename timestamp.
        chunks: dict[str, tuple[int, int]] = {}
        for event in timeline.events():
            if event.audio_segment_path:
                origin = event.timestamp_ms - (event.audio_offset_ms or 0)
                previous = chunks.get(event.audio_segment_path, (origin, 0))
                chunks[event.audio_segment_path] = (previous[0], max(previous[1], event.audio_offset_ms or 0))
        # Short, closed chunks can fall between screenshots. Capture names
        # those files with their absolute start, including for audio-only runs.
        referenced = {resolve_media_path(path.parent, stored).resolve() for stored in chunks}
        for candidate in (path.parent / "audio").glob("seg_*"):
            match = re.fullmatch(r"seg_\d+_(\d+)\.(?:wav|mkv)", candidate.name, re.I)
            if match and candidate.resolve() not in referenced:
                chunks.setdefault(f"audio/{candidate.name}", (int(match[1]), 0))

    with EpisodicIndexStore.open(path), closing(sqlite3.connect(path)) as db:
        if not {"audio_segment_path", "begin_ms", "end_ms", "text",
                "language", "source", "created_at_ms"} <= {
                    row[1] for row in db.execute("PRAGMA table_info(asr_segments)")
                }:
            raise ValueError("capture ASR requires the canonical asr_segments schema")
        db.execute("""
            CREATE TABLE IF NOT EXISTS capture_asr_done (
                audio_segment_path TEXT PRIMARY KEY
            )
        """)
        for stored, (origin, recorded_offset) in sorted(chunks.items(), key=lambda item: item[1]):
            if not force and _done(db, stored, backend.name):
                result.skipped += 1
                continue
            try:
                media = resolve_media_path(path.parent, stored)
                audio_dir = (path.parent / "audio").resolve()
                if not media or audio_dir.parent != path.parent.resolve() or media.resolve().parent != audio_dir:
                    raise ValueError("audio path is outside the capture audio directory")
                if _purge_pending(db, media.resolve()):
                    result.skipped += 1
                    continue
                if not media.is_file():
                    raise ValueError("audio file is missing")
                if media.stat().st_size:
                    duration = _duration(media, ffprobe)
                elif type(backend) is FakeASRBackend and recorded_offset:
                    # Offline smoke tests can exercise alignment against the
                    # timeline of a failed recorder without claiming real ASR.
                    duration = recorded_offset / 1000
                else:
                    raise ValueError("audio file is missing or empty")
                if not math.isfinite(duration) or duration <= 0:
                    raise ValueError("cannot determine audio duration")
                raw = backend.transcribe(AudioRef(str(media.resolve()), 0, duration))
                rows = []
                for segment in backend.normalize(raw):
                    text = str(segment["text"]).strip()
                    begin = round(max(0.0, float(segment["start"])) * 1000)
                    end = round(min(duration, float(segment["end"])) * 1000)
                    if text and end > begin:
                        rows.append((stored, origin + begin, origin + end, text,
                                     str(segment.get("language") or raw.get("language") or ""),
                                     backend.name, time.time_ns() // 1_000_000))
                with db:
                    db.execute("BEGIN IMMEDIATE")
                    row = db.execute("SELECT value FROM capture_meta WHERE key='purge_revision'").fetchone()
                    if (row[0] if row else "0") != revision:
                        result.errors.append("Recent data was deleted during ASR; rerun for the remaining audio.")
                        break
                    if _purge_pending(db, media.resolve()):
                        result.skipped += 1
                        continue
                    # Another indexer may have finished while the model ran.
                    if not media.is_file() or (not force and _done(db, stored, backend.name)):
                        result.skipped += 1
                        continue
                    db.execute("DELETE FROM asr_segments WHERE audio_segment_path = ?", (stored,))
                    db.executemany("""
                        INSERT INTO asr_segments
                        (audio_segment_path, begin_ms, end_ms, text, language, source, created_at_ms)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                    """, rows)
                    db.execute("INSERT OR IGNORE INTO capture_asr_done VALUES (?)", (stored,))
                result.processed += 1
                result.segments_written += len(rows)
            except ASRDeviceUnavailable:
                raise
            except (OSError, RuntimeError, ValueError, TypeError, KeyError, EOFError, wave.Error,
                    subprocess.SubprocessError) as exc:
                result.errors.append(f"{stored}: {exc}")
    return result


def _done(db: sqlite3.Connection, path: str, backend: str) -> bool:
    # Older CLI versions could leave fake transcripts marked complete even
    # when the operator had configured a speech model.
    if backend != FakeASRBackend.name and db.execute(
        "SELECT 1 FROM asr_segments WHERE audio_segment_path = ? AND source = ? LIMIT 1",
        (path, FakeASRBackend.name),
    ).fetchone():
        return False
    return db.execute("""
        SELECT 1 FROM capture_asr_done WHERE audio_segment_path = ?
        UNION ALL SELECT 1 FROM asr_segments WHERE audio_segment_path = ? LIMIT 1
    """, (path, path)).fetchone() is not None


def _purge_pending(db: sqlite3.Connection, path: Path) -> bool:
    if not db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='capture_purge_pending'"
    ).fetchone():
        return False
    return db.execute(
        "SELECT 1 FROM capture_purge_pending WHERE path = ?", (str(path),),
    ).fetchone() is not None
