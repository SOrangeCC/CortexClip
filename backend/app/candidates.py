"""Candidate windows: the moments a session may want to remember.

A detector -- a local model, an editor, or a person with a text file -- writes
one ``candidates.json`` per session.  CortexClip does not care how the windows
were produced; it only needs stable, non-overlapping spans it can transcribe,
review and cut.  Keeping this artifact separate from any detector is what lets
the rest of the pipeline stay offline and deterministic.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional

from .storage import fsutil
from .storage.paths import processed_dir

CANDIDATES_FILE = "candidates.json"


def candidates_path(root: Path, session_id: str) -> Path:
    return processed_dir(root, session_id) / CANDIDATES_FILE


def read_candidates(root: Path, session_id: str) -> Dict[str, Any]:
    """Read a session's candidate document; a missing file is an error."""
    path = candidates_path(root, session_id)
    if not path.exists():
        raise FileNotFoundError(f"candidates.json not found: {path}")
    return fsutil.read_json_dict(path)


def write_candidates(root: Path, session_id: str, payload: Dict[str, Any]) -> Path:
    path = candidates_path(root, session_id)
    payload = dict(payload)
    payload["session_id"] = session_id
    fsutil.write_json(path, payload)
    return path


def stream_duration(payload: Dict[str, Any]) -> Optional[float]:
    value = payload.get("stream_duration")
    return None if value is None else float(value)


@dataclass(frozen=True)
class CandidateWindow:
    """One candidate span, normalized from the artifact's loose JSON."""

    start: float
    end: float
    rank: Optional[int] = None
    score: Optional[float] = None
    label: str = ""

    @property
    def duration(self) -> float:
        return round(self.end - self.start, 3)

    @property
    def candidate_id(self) -> str:
        return f"{self.start:.3f}-{self.end:.3f}"

    def to_dict(self) -> Dict[str, Any]:
        return {
            "start": round(self.start, 3),
            "end": round(self.end, 3),
            "duration": self.duration,
            "rank": self.rank,
            "score": self.score,
            "label": self.label,
        }


def normalize_window(raw: Dict[str, Any]) -> Optional[CandidateWindow]:
    """Turn one JSON row into a window, or ``None`` for a degenerate span."""
    try:
        start = float(raw["start"])
        end = float(raw["end"])
    except (KeyError, TypeError, ValueError):
        return None
    if end < start:
        start, end = end, start
    if end <= start:
        return None
    rank = raw.get("rank")
    score = raw.get("score")
    try:
        rank_value = None if rank is None else int(rank)
    except (TypeError, ValueError):
        rank_value = None
    try:
        score_value = None if score is None else float(score)
    except (TypeError, ValueError):
        score_value = None
    return CandidateWindow(start=start, end=end, rank=rank_value, score=score_value,
                           label=str(raw.get("label") or ""))


def candidate_windows(payload: Dict[str, Any]) -> List[CandidateWindow]:
    """All usable windows in a candidate document, sorted chronologically."""
    windows: List[CandidateWindow] = []
    for row in payload.get("candidates") or []:
        if not isinstance(row, dict):
            continue
        window = normalize_window(row)
        if window is not None:
            windows.append(window)
    windows.sort(key=lambda item: (item.start, item.end))
    return windows
