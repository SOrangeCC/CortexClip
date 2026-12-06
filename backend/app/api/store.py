"""Session resolution, cached SQLite access and timeline presentation."""

from __future__ import annotations

import json
import math
import os
import re
import time
from datetime import datetime
from pathlib import Path
from threading import RLock
from urllib.parse import quote

from ..capture.session_store import resolve_media_path
from ..vlm.indexer import ASR_SEGMENTS_TABLE, EpisodicIndexStore, Keyframe, _validate_session_id

CATEGORIES = dict(paper="doc", traceback="code", issue="code", docs="doc", video="video",
                  music="video", idle="idle", edit="code", run="code", success="code")
ACTIVITY_KIND = (
    (r"bilibili|b站", "video"),
    (r"音乐|spotify|网易云|qqmusic", "music"),
    (r"\bpdf\b|论文|acrord", "paper"),
    (r"visual studio code|vs code|^code\.exe", "edit"),
    (r"powershell|terminal|终端|cmd\.exe|conhost", "run"),
)
PROCESS_LABELS = {
    "msedge": "Edge", "chrome": "Chrome", "firefox": "Firefox", "brave": "Brave",
    "code": "VS Code", "windowsterminal": "Windows Terminal", "powershell": "PowerShell",
    "pwsh": "PowerShell", "cmd": "命令提示符", "explorer": "文件资源管理器",
}
CONTENT_KIND = (
    (r"\b(?:oom|traceback|error)\b|报错|显存不足|异常", "traceback"),
    (r"\b\d+\s+passed\b|successfully|测试通过", "success"),
    (r"github issue|github.*issues/|\bissue\s*#\d+", "issue"),
)


def local_time(milliseconds: int) -> str:
    return datetime.fromtimestamp(milliseconds / 1000).strftime("%H:%M:%S")


def _now_ms() -> int:
    return time.time_ns() // 1_000_000


def _memory_state(row, now_ms: int) -> dict:
    salience = row["salience_hint"]
    if salience is None:
        salience = max(0.15, min(1.0, row["frame_diff_score"]))
    recorded_at = int(row["timestamp_ms"])
    reviewed_at = row["last_reviewed_at_ms"]
    count = row["review_count"] or 0
    starred = bool(row["is_starred"])
    stability = (24 + 150 * salience ** 2) * (1 + min(count, 8))
    base = 1.0 if count else 0.35 + 0.6 * salience
    anchor = recorded_at if reviewed_at is None else reviewed_at
    age_hours = max(0, now_ms - anchor) / 3_600_000
    return dict(event_id=row["event_id"], recorded_at=recorded_at, salience_score=salience,
                last_reviewed_at=reviewed_at, review_count=count, is_starred=starred,
                stability_hours=stability, base_strength=base,
                memory_strength=1.0 if starred else base * math.exp(-age_hours / stability))


def session_name(requested: str) -> str:
    name = _validate_session_id(requested)
    if name.endswith(".") or any(ord(char) < 32 for char in name):
        raise ValueError("Invalid session folder name")
    if getattr(os.path, "isreserved", lambda _: False)(name):
        raise ValueError("Reserved session folder name")
    return name


def _app_and_kind(process: str, title: str, summary: str, keywords: list[str]) -> tuple[str, str]:
    executable = Path(process.strip().replace("\\", "/")).name
    name = re.sub(r"\.exe$", "", executable, flags=re.I)
    app = PROCESS_LABELS.get(name.casefold(), name or "未知应用")
    for pattern, classification in CONTENT_KIND:
        if re.search(pattern, " ".join([title, summary, *keywords]), re.I):
            return app, classification
    for pattern, kind in ACTIVITY_KIND:
        if re.search(pattern, f"{process} {title}".strip(), re.I):
            return app, kind
    return app, "docs" if title or process else "idle"


def media_file(session_dir: Path, stored: str | None, folder: str) -> Path | None:
    path = resolve_media_path(session_dir, stored)
    if path is None:
        return None
    directory = (session_dir / folder).resolve()
    resolved = path.resolve()
    if directory.parent != session_dir.resolve() or resolved.parent != directory:
        return None
    return resolved


class SessionReader:
    def __init__(self, path: Path):
        self.index = EpisodicIndexStore.open(path)
        if not self.index._table_exists("timeline_events"):
            self.index.close()
            raise FileNotFoundError("Capture database is initializing")
        self.db = self.index._conn
        self.directory = path.parent
        self.session_id = self.directory.name
        self.lock = RLock()

    def stats(self) -> dict:
        with self.lock:
            row = self.db.execute(
                "SELECT COUNT(*), MIN(timestamp_ms), MAX(timestamp_ms) FROM timeline_events"
            ).fetchone()
            return dict(session_id=self.session_id, events=row[0], start_ms=row[1], end_ms=row[2])

    def purge_pending(self, path: Path | None = None) -> bool:
        with self.lock:
            if not self.index._table_exists("capture_purge_pending"):
                return False
            if path is None:
                row = self.db.execute("SELECT 1 FROM capture_purge_pending LIMIT 1").fetchone()
            else:
                row = self.db.execute(
                    "SELECT 1 FROM capture_purge_pending WHERE path = ?", (str(path),),
                ).fetchone()
            return row is not None

    def _interval_ms(self) -> int:
        row = self.db.execute("SELECT value FROM capture_meta WHERE key = 'interval_ms'").fetchone()
        try:
            return max(1, int(row[0]))
        except (TypeError, ValueError):
            return 3000

    def timeline(self, origin: str = "", *, player_offsets: bool = False) -> list[dict]:
        with self.lock:
            rows = self.db.execute("""
                SELECT t.*, e.summary, e.salience_hint, e.keywords,
                       s.is_starred, s.last_reviewed_at_ms, s.review_count,
                       LEAD(t.timestamp_ms) OVER (ORDER BY t.timestamp_ms, t.event_id) AS next_ms
                FROM timeline_events t
                LEFT JOIN episodic_index e ON e.event_id = t.event_id AND e.backend <> 'mock'
                LEFT JOIN memory_state s ON s.event_id = t.event_id
                WHERE t.is_duplicate = 0 AND t.frame_path <> ''
                ORDER BY t.timestamp_ms, t.event_id
            """).fetchall()
            if not rows:
                return []
            interval = self._interval_ms()
            end = self.db.execute("SELECT MAX(timestamp_ms) FROM timeline_events").fetchone()[0]
            columns = self.index._table_columns(ASR_SEGMENTS_TABLE)
            start = self.index._session_start_ms()
            now_ms = _now_ms()
            return [self._event(row, row["next_ms"] or end + interval, columns, start, origin, player_offsets, now_ms)
                    for row in rows]

    def _event(self, row, next_ms: int, asr_columns: list[str],
               start_ms: int | None, origin: str, player_offsets: bool, now_ms: int) -> dict:
        title = row["window_title"] or ""
        summary = row["summary"] or title or "桌面截图"
        try:
            values = json.loads(row["keywords"] or "[]")
            keywords = [word for word in values if isinstance(word, str)] if isinstance(values, list) else []
        except (TypeError, ValueError):
            keywords = []
        app, kind = _app_and_kind(row["process_name"] or "", title, summary, keywords)
        state = _memory_state(row, now_ms)
        timestamp = state["recorded_at"]
        visual = max(0.0, min(1.0, float(row["frame_diff_score"])))
        frame = media_file(self.directory, row["frame_path"], "frames")
        frame_url = (f"{origin}/api/sessions/{quote(self.session_id, safe='')}/frames/{quote(frame.name)}"
                     if frame else None)
        keyframe = Keyframe(row["event_id"], timestamp, title, row["frame_path"], visual,
                            row["audio_segment_path"], row["audio_offset_ms"])
        speech = self.index.asr_segments_for(keyframe, columns=asr_columns, session_start_ms=start_ms,
                                              exclude_fake=True)
        asr = [{"t": max(0, (milliseconds - timestamp) / 1000) if player_offsets else local_time(milliseconds),
                "text": text} for milliseconds, text in speech]
        return dict(**state, time=local_time(timestamp),
                    app=app, process_name=row["process_name"] or "", window_title=title,
                    kind=kind, summary=summary, keywords=keywords,
                    duration=max(3, min(120, round((next_ms - timestamp) / 1000))), frame_path=frame_url,
                    asr=asr, breakdown=dict(visual=visual, speech=min(1.0, len(asr) / 3), semantic=state["salience_score"]),
                    category=CATEGORIES[kind])

    def _memory_row(self, event_id: int):
        if not 0 < event_id <= 2**63 - 1:
            raise KeyError(event_id)
        row = self.db.execute("""
            SELECT t.event_id, t.timestamp_ms, t.frame_diff_score, e.salience_hint,
                   s.is_starred, s.last_reviewed_at_ms, s.review_count
            FROM timeline_events t
            LEFT JOIN episodic_index e ON e.event_id = t.event_id AND e.backend <> 'mock'
            LEFT JOIN memory_state s ON s.event_id = t.event_id
            WHERE t.event_id = ? AND t.is_duplicate = 0 AND t.frame_path <> ''
        """, (event_id,)).fetchone()
        if row is None:
            raise KeyError(event_id)
        return row

    def star(self, event_id: int, starred: bool) -> dict:
        with self.lock, self.db:
            self.db.execute("BEGIN IMMEDIATE")
            now_ms = _now_ms()
            self._memory_row(event_id)
            self.db.execute("""
                INSERT INTO memory_state (event_id, is_starred, starred_at_ms) VALUES (?, ?, ?)
                ON CONFLICT(event_id) DO UPDATE SET is_starred = excluded.is_starred,
                    starred_at_ms = excluded.starred_at_ms
            """, (event_id, int(starred), now_ms if starred else 0))
            return _memory_state(self._memory_row(event_id), now_ms)

    def review(self, event_id: int, reviewed_at: int) -> dict:
        with self.lock, self.db:
            self.db.execute("BEGIN IMMEDIATE")
            now_ms = _now_ms()
            row = self._memory_row(event_id)
            if reviewed_at < row["timestamp_ms"]:
                raise ValueError("Review time precedes capture")
            if reviewed_at > now_ms + 300_000:
                raise ValueError("Review time is more than five minutes in the future")
            previous = row["last_reviewed_at_ms"]
            # A repeated request or double click represents the same review.
            if previous is None or reviewed_at - previous >= 2000:
                self.db.execute("""
                    INSERT INTO memory_state (event_id, last_reviewed_at_ms, review_count) VALUES (?, ?, 1)
                    ON CONFLICT(event_id) DO UPDATE SET last_reviewed_at_ms = excluded.last_reviewed_at_ms,
                        review_count = memory_state.review_count + 1
                """, (event_id, reviewed_at))
                row = self._memory_row(event_id)
            return _memory_state(row, now_ms)

    def latest_event_id(self) -> int:
        with self.lock:
            row = self.db.execute("""
                SELECT event_id FROM timeline_events
                WHERE is_duplicate = 0 AND frame_path <> ''
                ORDER BY timestamp_ms DESC, event_id DESC
                LIMIT 1
            """).fetchone()
            if row is None:
                raise KeyError("latest")
            return int(row[0])


class Sessions:
    def __init__(self, root: Path):
        self.root = Path(root).resolve()
        self.directory = self.root / "sessions"
        self.lock = RLock()
        self.readers: dict[str, SessionReader] = {}
        self.demo_session_id: str | None = None

    def open(self, session_id: str) -> SessionReader:
        session_id = session_name(session_id)
        directory = self.directory / session_id
        path = directory / "memory.db"
        if not path.is_file() or not self.writable(session_id):
            raise FileNotFoundError(session_id)
        with self.lock:
            if session_id not in self.readers:
                self.readers[session_id] = SessionReader(path)
            return self.readers[session_id]

    def available(self) -> list[dict]:
        if not self.directory.is_dir():
            return []
        stats = []
        for path in self.directory.glob("*/memory.db"):
            try:
                stats.append(self.open(path.parent.name).stats())
            except (FileNotFoundError, ValueError):
                continue
        return sorted(stats, key=lambda entry: (entry["end_ms"] or -1, entry["session_id"]), reverse=True)

    def resolve(self, requested: str, *, fallback: bool = True) -> SessionReader:
        if requested == "demo-session-001" and self.demo_session_id is not None:
            return self.open(self.demo_session_id)
        try:
            return self.open(requested)
        except FileNotFoundError:
            if not fallback or requested != "demo-session-001":
                raise
            with self.lock:
                if self.demo_session_id is not None:
                    return self.open(self.demo_session_id)
                if available := self.available():
                    reader = self.open(available[0]["session_id"])
                    # The old frontend identifies events only by ID.
                    self.demo_session_id = reader.session_id
                    return reader
                raise

    def close(self):
        with self.lock:
            for reader in self.readers.values():
                reader.index.close()
            self.readers.clear()

    def writable(self, session_id: str) -> bool:
        directory = self.directory / session_id
        return directory.resolve() == self.directory.resolve() / session_id and all(
            (directory / name).resolve() == directory.resolve() / name
            for name in ("memory.db", "frames", "audio")
        )
