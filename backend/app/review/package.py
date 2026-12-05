"""Review package: the human decision layer over candidate windows.

The machine's evidence and the person's decision are kept apart.  ``candidate``
and ``machine`` fields are copied from the candidate artifact and never
rewritten; ``review`` fields are written by the reviewer.  A human-adjusted
window is stored *beside* the machine window, so a later re-run can still see
what the detector proposed.

Artifacts (inside a review directory)::

    review.json              -- machine evidence + human decisions
    review.md                -- the same package, readable without a viewer
    reviewed_candidates.json -- selected windows, in priority order

Every write is atomic through :mod:`app.storage.fsutil`.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

from ..candidates import candidate_windows, read_candidates, stream_duration
from ..storage import fsutil

SCHEMA_VERSION = "1.0"
REVIEW_JSON_NAME = "review.json"
REVIEW_MD_NAME = "review.md"
REVIEWED_JSON_NAME = "reviewed_candidates.json"

REVIEW_STATUSES = ("unreviewed", "selected", "maybe", "rejected")
UNREVIEWED = "unreviewed"
SELECTED = "selected"

TRANSCRIPT_GRANULARITY = "range-level"


class ReviewError(ValueError):
    """A review package that cannot be read, written or trusted."""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def review_paths(directory: Path) -> Dict[str, Path]:
    """The three artifact paths for a review directory."""
    folder = Path(directory)
    return {
        "review_json": folder / REVIEW_JSON_NAME,
        "review_md": folder / REVIEW_MD_NAME,
        "reviewed_json": folder / REVIEWED_JSON_NAME,
    }


def normalize_window(window: Dict[str, Any]) -> Dict[str, Any]:
    """Validate and round a human-adjusted window."""
    try:
        start = float(window["start"])
        end = float(window["end"])
    except (KeyError, TypeError, ValueError):
        raise ReviewError("a review window needs numeric start and end") from None
    if start < 0:
        raise ReviewError(f"review window starts before zero: {start}")
    if end <= start:
        raise ReviewError(f"review window ends before it starts: {start}-{end}")
    return {"start": round(start, 3), "end": round(end, 3),
            "edited_at": window.get("edited_at") or _now_iso()}


def effective_interval(item: Any) -> Dict[str, Any]:
    """The window a clip would actually cut, with its provenance.

    Accepts a :class:`Candidate` or the review document's item shape.  The
    machine window is never lost: it is returned beside the effective one.
    """
    if isinstance(item, Candidate):
        machine_start, machine_end = item.machine_start, item.machine_end
        start, end = item.start, item.end
        source = item.interval_source
    else:
        candidate = item.get("candidate") or {}
        review = item.get("review") or {}
        window = review.get("window") or {}
        machine_start = float(candidate["start"])
        machine_end = float(candidate["end"])
        if window.get("start") is not None and window.get("end") is not None:
            start, end, source = float(window["start"]), float(window["end"]), "human_adjusted"
        else:
            start, end, source = machine_start, machine_end, "machine"
    return {
        "start": round(start, 3),
        "end": round(end, 3),
        "duration": round(end - start, 3),
        "interval_source": source,
        "machine_start": round(machine_start, 3),
        "machine_end": round(machine_end, 3),
    }


@dataclass
class Candidate:
    """One reviewable candidate, with the machine window and human edit apart."""

    review_id: str
    candidate_id: str
    machine_start: float
    machine_end: float
    machine_duration: float
    machine_rank: Optional[int] = None
    machine_rank_source: str = "none"
    machine_score: Optional[float] = None
    status: str = UNREVIEWED
    priority: Optional[int] = None
    notes: str = ""
    human_start: Optional[float] = None
    human_end: Optional[float] = None
    edited_at: Optional[str] = None
    evidence: Dict[str, Any] = field(default_factory=dict)
    transcript: Dict[str, Any] = field(default_factory=dict)
    within_source: bool = True

    @property
    def is_edited(self) -> bool:
        return self.human_start is not None and self.human_end is not None

    @property
    def start(self) -> float:
        return self.machine_start if self.human_start is None else self.human_start

    @property
    def end(self) -> float:
        return self.machine_end if self.human_end is None else self.human_end

    @property
    def duration(self) -> float:
        return round(self.end - self.start, 3)

    @property
    def interval_source(self) -> str:
        return "human_adjusted" if self.is_edited else "machine"

    def to_item(self) -> Dict[str, Any]:
        """The ``review`` block this candidate writes back."""
        window = None if not self.is_edited else {
            "start": self.human_start,
            "end": self.human_end,
            "edited_at": self.edited_at,
        }
        return {"status": self.status, "priority": self.priority,
                "notes": self.notes, "window": window}


@dataclass
class ReviewPackage:
    """A loaded review document plus its resolved view models."""

    path: Path
    doc: Dict[str, Any]
    items: List[Candidate]
    schema_version: str
    session_id: str
    timebase: Dict[str, Any]
    transcript_sources: Dict[str, Dict[str, Any]]
    dirty_ids: set = field(default_factory=set)

    @property
    def source_duration(self) -> Optional[float]:
        value = (self.timebase or {}).get("source_duration")
        return None if value is None else float(value)

    @property
    def reviewed_json_path(self) -> Path:
        return review_paths(self.path.parent)["reviewed_json"]

    def get(self, candidate_id: str) -> Optional[Candidate]:
        for item in self.items:
            if item.candidate_id == candidate_id:
                return item
        return None

    def by_review_id(self, review_id: str) -> Optional[Candidate]:
        for item in self.items:
            if item.review_id == review_id:
                return item
        return None

    def transcript_source(self, candidate: Candidate) -> Optional[Dict[str, Any]]:
        """The shared transcript this candidate references -- resolved, never copied."""
        ref = candidate.transcript.get("transcript_ref")
        if not ref:
            return None
        return self.transcript_sources.get(ref)

    def counts(self) -> Dict[str, int]:
        counts = {status: 0 for status in REVIEW_STATUSES}
        for item in self.items:
            counts[item.status] = counts.get(item.status, 0) + 1
        return counts

    def selected(self) -> List[Candidate]:
        """Human-selected candidates in human priority order."""
        chosen = [item for item in self.items if item.status == SELECTED]
        return sorted(chosen, key=lambda item: (
            item.priority if item.priority is not None else 10 ** 6,
            item.candidate_id,
        ))


# --- document <-> model ------------------------------------------------------

def _candidate_from_item(item: Dict[str, Any]) -> Candidate:
    candidate = item.get("candidate") or {}
    review = item.get("review") or {}
    window = review.get("window") or {}
    machine = item.get("machine") or {}
    evidence = item.get("evidence") or {}
    return Candidate(
        review_id=str(item.get("review_id") or ""),
        candidate_id=str(item.get("candidate_id") or ""),
        machine_start=float(candidate["start"]),
        machine_end=float(candidate["end"]),
        machine_duration=float(candidate.get("duration") or
                               (float(candidate["end"]) - float(candidate["start"]))),
        machine_rank=machine.get("rank"),
        machine_rank_source=str(machine.get("rank_source") or "none"),
        machine_score=machine.get("score"),
        status=str(review.get("status") or UNREVIEWED),
        priority=review.get("priority"),
        notes=review.get("notes") or "",
        human_start=window.get("start"),
        human_end=window.get("end"),
        edited_at=window.get("edited_at"),
        evidence=dict(evidence),
        transcript=dict(evidence.get("transcript") or {}),
        within_source=bool((item.get("media") or {}).get("within_source", True)),
    )


def open_package(review_json_path: Path) -> ReviewPackage:
    """Read a review package for display or editing."""
    path = Path(review_json_path)
    if not path.exists():
        raise ReviewError(f"no review.json at {path}")
    try:
        doc = fsutil.read_json_dict(path)
    except (ValueError, OSError) as error:
        raise ReviewError(f"{path} could not be read: {error}") from error
    if not isinstance(doc.get("items"), list):
        raise ReviewError(f"{path} has no items list -- it is not a review package")
    sources = {str(source.get("transcript_id")): source
               for source in doc.get("transcript_sources") or []
               if isinstance(source, dict) and source.get("transcript_id")}
    items = [_candidate_from_item(item) for item in doc["items"]
             if isinstance(item, dict) and item.get("candidate")]
    return ReviewPackage(
        path=path,
        doc=doc,
        items=items,
        schema_version=str(doc.get("schema_version") or SCHEMA_VERSION),
        session_id=str((doc.get("source") or {}).get("session_id") or ""),
        timebase=dict(doc.get("timebase") or {}),
        transcript_sources=sources,
    )


# --- building ----------------------------------------------------------------

def _read_transcript_rows(path: Optional[Path]) -> List[Dict[str, Any]]:
    if path is None or not Path(path).exists():
        return []
    rows: List[Dict[str, Any]] = []
    with Path(path).open("r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                import json
                row = json.loads(line)
            except (ValueError, TypeError):
                continue
            if isinstance(row, dict) and row.get("start") is not None and row.get("end") is not None:
                rows.append(row)
    rows.sort(key=lambda row: (float(row["start"]), float(row["end"])))
    return rows


def _transcript_sources(rows: List[Dict[str, Any]], provenance: str
                        ) -> List[Dict[str, Any]]:
    """Group range-level transcript rows into shared, deduplicated sources."""
    grouped: Dict[str, Dict[str, Any]] = {}
    for row in rows:
        range_id = str(row.get("range_id") or "r0000")
        source = grouped.get(range_id)
        if source is None:
            source = {
                "transcript_id": f"T{len(grouped) + 1:03d}",
                "range_id": range_id,
                "start": float(row["start"]),
                "end": float(row["end"]),
                "text": "",
                "granularity": TRANSCRIPT_GRANULARITY,
                "provenance": provenance,
                "source_ranges": [],
            }
            grouped[range_id] = source
        source["start"] = min(source["start"], float(row["start"]))
        source["end"] = max(source["end"], float(row["end"]))
        text = str(row.get("text") or "").strip()
        if text:
            source["text"] = (source["text"] + " " + text).strip()
        source["source_ranges"].append({"start": round(float(row["start"]), 3),
                                        "end": round(float(row["end"]), 3)})
    return list(grouped.values())


def _overlap(start: float, end: float, other_start: float, other_end: float) -> float:
    return max(0.0, min(end, other_end) - max(start, other_start))


def _transcript_ref(window_start: float, window_end: float,
                    sources: Iterable[Dict[str, Any]]) -> Optional[str]:
    best: Optional[Dict[str, Any]] = None
    best_overlap = 0.0
    for source in sources:
        overlap = _overlap(window_start, window_end, source["start"], source["end"])
        if overlap > best_overlap:
            best, best_overlap = source, overlap
    return None if best is None else str(best["transcript_id"])


def prepare_review(
    candidates_path: Path,
    out_dir: Path,
    *,
    transcripts_path: Optional[Path] = None,
    source_duration: Optional[float] = None,
    transcript_provenance: str = "model",
) -> ReviewPackage:
    """Build ``review.json`` + ``review.md`` from a session's candidates."""
    payload = fsutil.read_json_dict(Path(candidates_path))
    windows = candidate_windows(payload)
    duration = (float(source_duration) if source_duration is not None
                else stream_duration(payload))
    rows = _read_transcript_rows(transcripts_path)
    sources = _transcript_sources(rows, transcript_provenance)

    items: List[Dict[str, Any]] = []
    for position, window in enumerate(windows):
        ref = _transcript_ref(window.start, window.end, sources)
        items.append({
            "review_id": f"R{position + 1:03d}",
            "candidate_id": window.candidate_id,
            "candidate": window.to_dict(),
            "machine": {
                "rank": window.rank,
                "rank_source": "candidates" if window.rank is not None else "none",
                "score": window.score,
            },
            "review": {"status": UNREVIEWED, "priority": None, "notes": "",
                       "window": None},
            "evidence": {
                "transcript": ({"transcript_ref": ref} if ref else {}),
            },
            "media": {
                "within_source": bool(
                    window.start >= 0 and (duration is None or window.end <= duration)
                ),
            },
        })

    doc = {
        "schema_version": SCHEMA_VERSION,
        "created_at": _now_iso(),
        "source": {
            "session_id": str(payload.get("session_id") or ""),
            "candidates": str(Path(candidates_path)),
            "transcripts": (None if transcripts_path is None
                            else str(Path(transcripts_path))),
        },
        "timebase": {
            "name": "session_relative_seconds",
            "source_duration": duration,
        },
        "transcript_sources": sources,
        "items": items,
    }
    folder = Path(out_dir)
    folder.mkdir(parents=True, exist_ok=True)
    paths = review_paths(folder)
    with fsutil.advisory_lock(paths["review_json"]):
        if paths["review_json"].exists():
            previous = open_package(paths["review_json"])
            if previous.session_id != doc["source"]["session_id"]:
                raise ReviewError("review directory already belongs to a different session")
            decisions = {item["candidate_id"]: item["review"] for item in previous.doc["items"]
                         if isinstance(item, dict) and item.get("candidate_id") and item.get("review")}
            for item in items:
                if item["candidate_id"] in decisions:
                    item["review"] = decisions[item["candidate_id"]]
        fsutil.write_json(paths["review_json"], doc)
        fsutil.atomic_write_text(paths["review_md"], render_markdown(doc))
    return open_package(paths["review_json"])


# --- editing -----------------------------------------------------------------

def set_decision(package: ReviewPackage, candidate_id: str, *,
                 status: Optional[str] = None, priority: Optional[int] = None,
                 notes: Optional[str] = None) -> Candidate:
    item = package.get(candidate_id)
    if item is None:
        raise ReviewError(f"no candidate {candidate_id!r} in this package")
    if status is not None:
        if status not in REVIEW_STATUSES:
            raise ReviewError(f"unknown review status {status!r}")
        item.status = status
    if priority is not None:
        item.priority = int(priority)
    if notes is not None:
        item.notes = str(notes)
    package.dirty_ids.add(candidate_id)
    return item


def set_window(package: ReviewPackage, candidate_id: str,
               start: float, end: float) -> Candidate:
    item = package.get(candidate_id)
    if item is None:
        raise ReviewError(f"no candidate {candidate_id!r} in this package")
    window = normalize_window({"start": start, "end": end})
    item.human_start, item.human_end = window["start"], window["end"]
    item.edited_at = window["edited_at"]
    package.dirty_ids.add(candidate_id)
    return item


def reset_window(package: ReviewPackage, candidate_id: str) -> Candidate:
    item = package.get(candidate_id)
    if item is None:
        raise ReviewError(f"no candidate {candidate_id!r} in this package")
    item.human_start = item.human_end = item.edited_at = None
    package.dirty_ids.add(candidate_id)
    return item


def save(package: ReviewPackage) -> Path:
    """Write the human blocks back, preserving machine fields verbatim."""
    original = {item["candidate_id"]: item for item in package.doc["items"] if item.get("candidate_id")}
    edits = {item.candidate_id: item.to_item() for item in package.items
             if item.candidate_id in package.dirty_ids
             or item.to_item() != _candidate_from_item(original[item.candidate_id]).to_item()}
    with fsutil.advisory_lock(package.path):
        doc = fsutil.read_json_dict(package.path)
        for item in doc["items"]:
            if item["candidate_id"] in edits:
                item["review"] = edits[item["candidate_id"]]
        doc["updated_at"] = _now_iso()
        fsutil.write_json(package.path, doc)
        fsutil.atomic_write_text(review_paths(package.path.parent)["review_md"], render_markdown(doc))
        refreshed = open_package(package.path)
        package.doc = refreshed.doc
        package.items = refreshed.items
        package.transcript_sources = refreshed.transcript_sources
        package.timebase = refreshed.timebase
    package.dirty_ids.clear()
    return package.path


def effective_windows(package: ReviewPackage) -> List[Dict[str, Any]]:
    """Selected candidates with the interval a cutter would use."""
    rows = []
    for item in package.selected():
        interval = effective_interval(item)
        rows.append({
            "review_id": item.review_id,
            "candidate_id": item.candidate_id,
            "priority": item.priority,
            "start": interval["start"],
            "end": interval["end"],
            "duration": interval["duration"],
            "interval_source": interval["interval_source"],
            "machine_start": interval["machine_start"],
            "machine_end": interval["machine_end"],
            "notes": item.notes,
        })
    return rows


def apply_review(package: ReviewPackage,
                 out_path: Optional[Path] = None) -> Dict[str, Any]:
    """Write the selected windows in priority order; reject a missing priority."""
    rows = effective_windows(package)
    for row in rows:
        if row["priority"] is None:
            raise ReviewError(
                f"selected candidate {row['candidate_id']!r} has no priority"
            )
    payload = {
        "schema_version": SCHEMA_VERSION,
        "created_at": _now_iso(),
        "source": dict(package.doc.get("source") or {}),
        "timebase": dict(package.timebase),
        "summary": {"selected": len(rows), "counts": package.counts()},
        "items": rows,
    }
    target = Path(out_path) if out_path is not None else package.reviewed_json_path
    fsutil.write_json(target, payload)
    return payload


# --- rendering ---------------------------------------------------------------

def render_markdown(doc: Dict[str, Any]) -> str:
    """A plain-text rendering a reviewer can read without opening the app."""
    lines = ["# Review package", ""]
    source = doc.get("source") or {}
    lines.append(f"Session: {source.get('session_id') or '(unknown)'}")
    duration = (doc.get("timebase") or {}).get("source_duration")
    if duration is not None:
        lines.append(f"Source duration: {float(duration):.3f} s")
    lines.append("")
    lines.append("| id | window | status | priority | notes |")
    lines.append("| --- | --- | --- | --- | --- |")
    for item in doc.get("items") or []:
        candidate = item.get("candidate") or {}
        review = item.get("review") or {}
        window = review.get("window") or {}
        machine = (f"{float(candidate.get('start', 0)):.3f} -> "
                   f"{float(candidate.get('end', 0)):.3f}")
        if window.get("start") is not None:
            machine += (f" (human {float(window['start']):.3f} -> "
                        f"{float(window['end']):.3f})")
        lines.append(
            f"| {item.get('review_id', '')} | {machine} | "
            f"{review.get('status', UNREVIEWED)} | "
            f"{review.get('priority') if review.get('priority') is not None else ''} | "
            f"{review.get('notes', '')} |"
        )
    lines.append("")
    return "\n".join(lines)
