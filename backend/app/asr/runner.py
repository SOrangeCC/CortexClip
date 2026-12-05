"""Run the candidate-driven ASR pipeline.

Wires: read a session's candidates -> build ASR ranges (persisted) -> for each
range, transcribe (or reuse a saved raw output) -> normalize -> update the
normalized transcript -> record per-range status.

This module is the only place that knows about resume semantics; the individual
steps live in :mod:`app.asr.ranges`, :mod:`app.asr.backend` and
:mod:`app.asr.transcript`.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..candidates import candidate_windows, read_candidates, stream_duration
from ..storage import fsutil
from . import audio, transcript
from .backend import ASRBackend, AudioRef
from .ranges import (
    DEFAULT_CONTEXT_AFTER,
    DEFAULT_CONTEXT_BEFORE,
    DEFAULT_MERGE_GAP,
    build_ranges,
)

logger = logging.getLogger(__name__)


@dataclass
class ASRRunResult:
    session_id: str
    range_count: int
    transcribed: int = 0     # ranges where the model actually ran this pass
    skipped_done: int = 0    # ranges already done before this pass (resume)
    reused_raw: int = 0      # ranges whose saved raw output was re-normalized
    failed: int = 0          # ranges that errored this pass (retryable next run)
    transcript_segments: int = 0  # total segments in the transcript after this pass
    errors: List[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return self.failed == 0


def _candidate_intervals(root: Path, session_id: str) -> tuple[List[Dict[str, Any]], Optional[float]]:
    payload = read_candidates(root, session_id)
    windows = candidate_windows(payload)
    return [window.to_dict() for window in windows], stream_duration(payload)


def run_asr(
    root: Path,
    session_id: str,
    backend: ASRBackend,
    context_before: float = DEFAULT_CONTEXT_BEFORE,
    context_after: float = DEFAULT_CONTEXT_AFTER,
    merge_gap: float = DEFAULT_MERGE_GAP,
    audio_source: Optional[str] = None,
    force: bool = False,
) -> ASRRunResult:
    """Run (or resume) the ASR pipeline for one session.

    Args:
        root: output root (the dir that contains ``processed/``).
        session_id: the session whose ``candidates.json`` to read.
        backend: the :class:`~app.asr.backend.ASRBackend` to use.
        context_before / context_after / merge_gap: range-building knobs
            (defaults 60 / 60 / 0.0 -- see :func:`app.asr.ranges.build_ranges`).
        audio_source: opaque string handed to the backend to locate audio.
        force: if True, reprocess every range from scratch (clears saved
            state and re-transcribes). Default False = resume.

    Resume / interruption semantics (force=False):
      * a range whose status is ``done`` is skipped;
      * a range with a saved valid raw output but not yet ``done`` is
        re-normalized from the raw output -- the model is NOT re-run;
      * a range that failed last time is retried;
      * after every range the status file is rewritten atomically, so an
        interruption always leaves a consistent, resumable state.
    """
    root = Path(root)
    with fsutil.advisory_lock(transcript.status_path(root, session_id)):
        return _run_locked(root, session_id, backend, context_before, context_after,
                           merge_gap, audio_source, force)


def _run_locked(root: Path, session_id: str, backend: ASRBackend,
                context_before: float, context_after: float, merge_gap: float,
                audio_source: Optional[str], force: bool) -> ASRRunResult:
    intervals, stream_end = _candidate_intervals(root, session_id)
    source = audio_source if audio_source is not None else f"processed/{session_id}"

    # 1) Build + persist the ASR ranges artifact (deterministic, model-free).
    ranges = build_ranges(intervals, stream_end, context_before, context_after, merge_gap)
    transcript.write_ranges(
        root,
        session_id,
        ranges,
        meta={
            "parameters": {
                "context_before": context_before,
                "context_after": context_after,
                "merge_gap": merge_gap,
                "backend": backend.name,
                "audio_source": source,
            },
            "candidate_count": len(intervals),
            "stream_duration": stream_end,
        },
    )

    source_key = audio.source_identity(source)
    parameters = backend.cache_parameters()
    extracted = audio.read_audio_status(root, session_id)
    identities = {}
    invalid_audio = set()
    for r in ranges:
        identity = {"start": r.start, "end": r.end, "source": source_key, **parameters}
        wav = backend.range_wav_path(r.id)
        if wav is not None:
            identity["wav"] = audio.source_identity(str(wav))
            entry = extracted.get(r.id)
            if entry is not None and wav == audio.audio_path(root, session_id, r.id):
                if (entry.get("status") != "done" or entry.get("start") != round(r.start, 3)
                        or entry.get("end") != round(r.end, 3)
                        or (audio_source and Path(source).is_file()
                            and entry.get("source") != source_key)):
                    invalid_audio.add(r.id)
        identities[r.id] = identity

    previous = transcript.read_status(root, session_id)
    status = {rid: entry for rid, entry in previous.items()
              if not force and rid in identities and rid not in invalid_audio
              and entry.get("input") == identities[rid]}
    for path in transcript.raw_dir(root, session_id).glob("r*.json"):
        if path.stem not in status:
            path.unlink()
    old_rows = transcript.read_transcripts(root, session_id)
    counts: Dict[str, int] = {}
    for row in old_rows:
        rid = row.get("range_id")
        counts[rid] = counts.get(rid, 0) + 1
    completed = {
        rid for rid, entry in status.items()
        if entry.get("status") == "done" and entry.get("segments") == counts.get(rid, 0)
        and transcript.raw_path(root, session_id, rid).is_file()
    }
    rows = [row for row in old_rows if row.get("range_id") in completed]
    if rows != old_rows:
        transcript.write_transcripts(root, session_id, rows)
    if status != previous:
        transcript.write_status(root, session_id, status)
    result = ASRRunResult(session_id=session_id, range_count=len(ranges))

    for r in ranges:
        checkpoint = status.get(r.id, {})
        if r.id in completed:
            result.skipped_done += 1
            continue

        raw_path = transcript.raw_path(root, session_id, r.id)
        raw: Optional[dict] = None
        if checkpoint.get("input") == identities[r.id] and raw_path.exists():
            try:
                maybe = transcript.read_raw(root, session_id, r.id)
                if isinstance(maybe, dict):
                    raw = maybe
                    result.reused_raw += 1
            except (ValueError, OSError):
                raw = None  # corrupt raw -> fall through and re-run

        status[r.id] = {"status": "pending", "input": identities[r.id], "backend": backend.name}
        transcript.write_status(root, session_id, status)
        try:
            if r.id in invalid_audio:
                raise ValueError(f"{r.id}: extracted WAV does not match the requested input; rerun extract-asr-audio")
            if raw is None:
                raw = backend.transcribe(
                    AudioRef(source=source, start=r.start, end=r.end, range_id=r.id)
                )
                transcript.write_raw(root, session_id, r.id, raw)
                result.transcribed += 1
            normalized = [
                {"range_id": r.id, "index": i, "text": seg.get("text", ""),
                 "start": round(r.start + float(seg.get("start", 0.0)), 3),
                 "end": round(r.start + float(seg.get("end", 0.0)), 3)}
                for i, seg in enumerate(backend.normalize(raw))
            ]
        except Exception as exc:
            # A normalization error can signal corrupt or incompatible raw data.
            # Retry recognition on the next run instead of reusing the same failure.
            raw_path.unlink(missing_ok=True)
            status[r.id].update(status="error", error=repr(exc))
            transcript.write_status(root, session_id, status)
            result.failed += 1
            result.errors.append(f"{r.id}: {exc!r}")
            continue

        rows = [row for row in rows if row["range_id"] != r.id] + normalized
        rows.sort(key=lambda row: (row["start"], row["end"], row["range_id"], row["index"]))
        transcript.write_transcripts(root, session_id, rows)
        status[r.id].update(status="done", segments=len(normalized), raw=raw_path.name)
        transcript.write_status(root, session_id, status)

    result.transcript_segments = len(rows)
    return result
