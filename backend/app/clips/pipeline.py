"""Clip generation: plan candidate windows, extract them, write a manifest.

Input::

    processed/<session_id>/candidates.json   -- candidate windows

Output::

    processed/<session_id>/clips.json        -- clip manifest
    processed/<session_id>/clips/*.mp4       -- clip files

The source video is only ever read.  Extraction is atomic (temp file then
replace), and a failed clip is recorded in the manifest instead of aborting the
rest of the session.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..candidates import candidate_windows, candidates_path, read_candidates, stream_duration
from ..storage.paths import processed_dir
from .extract import extract_clip, ffmpeg_available, ffprobe_duration
from .manifest import clips_manifest_path, write_manifest
from .plan import ClipPlan, clip_filename, plan_clips

logger = logging.getLogger(__name__)


def _source_duration(
    root: Path,
    session_id: str,
    video: Path,
    cli_override: Optional[float],
) -> tuple[Optional[float], str]:
    """Determine source duration and its provenance.

    The file passed as ``video`` is what gets cut, so probing it is
    authoritative.  The candidate document's ``stream_duration`` describes the
    whole session and can exceed a partial recording; it is only a fallback.
    """
    if cli_override is not None:
        return (float(cli_override), "cli")

    probed = ffprobe_duration(video)
    if probed is not None:
        return (probed, "ffprobe")

    try:
        fallback = stream_duration(read_candidates(root, session_id))
    except (OSError, ValueError):
        fallback = None
    if fallback is not None:
        return (float(fallback), "candidates.json")
    return (None, "unknown")


def _load_candidates(root: Path, session_id: str) -> List[Dict[str, Any]]:
    payload = read_candidates(root, session_id)
    rows: List[Dict[str, Any]] = []
    for position, window in enumerate(candidate_windows(payload)):
        row = window.to_dict()
        if row.get("rank") is None:
            row["rank"] = position + 1
        rows.append(row)
    rows.sort(key=lambda row: (int(row.get("rank") or 0), float(row["start"])))
    return rows


def _already_done(plan: ClipPlan, out_path: Path) -> bool:
    """Check whether a valid output file already exists for this plan."""
    return plan.status == "planned" and out_path.exists() and out_path.stat().st_size > 0


def run_clips(
    root: Path,
    session_id: str,
    video: Path,
    *,
    pre_roll: float = 2.0,
    post_roll: float = 2.0,
    max_clips: int = 10,
    min_duration: float = 1.0,
    duration: Optional[float] = None,
    accurate: bool = False,
    force: bool = False,
) -> Dict[str, Any]:
    """Plan and extract clips for one session.

    Returns a summary dict with ``session_id``, ``clip_count``, ``planned``,
    ``done``, ``failed``, ``error``, ``duplicate``, ``skipped`` and
    ``manifest_path``.  Every candidate is accounted for exactly once.
    """
    root = Path(root)
    video = Path(video)

    if not video.exists():
        raise FileNotFoundError(f"source video not found: {video}")
    candidates = _load_candidates(root, session_id)
    if not ffmpeg_available():
        raise FileNotFoundError("ffmpeg not found on PATH (required for clip extraction)")

    source_duration, duration_source = _source_duration(root, session_id, video, duration)

    plans = plan_clips(
        candidates,
        source_duration,
        pre_roll=pre_roll,
        post_roll=post_roll,
        max_clips=max_clips,
        min_duration=min_duration,
    )

    clips_dir = processed_dir(root, session_id) / "clips"
    clips_dir.mkdir(parents=True, exist_ok=True)

    mode = "reencode" if accurate else "copy"
    manifest_clips: List[Dict[str, Any]] = []
    counts = {"planned": 0, "done": 0, "failed": 0, "duplicate": 0,
              "skipped": 0, "error": 0}

    for plan in plans:
        if plan.status == "planned":
            fname = clip_filename(plan.rank, plan.clip_start, plan.clip_end)
            out_path = clips_dir / fname

            if not force and _already_done(plan, out_path):
                plan.status = "done"
                plan.output = str(out_path)
                counts["done"] += 1
            else:
                counts["planned"] += 1
                try:
                    extract_clip(video, plan.clip_start, plan.clip_end, out_path,
                                 mode=mode)
                    plan.status = "done"
                    plan.output = str(out_path)
                    counts["done"] += 1
                except Exception as exc:  # per-clip failure is recorded, not raised
                    plan.status = "error"
                    plan.error = str(exc)
                    counts["failed"] += 1
                    logger.warning(
                        "clip extraction failed rank=%d [%.3f-%.3f]: %s",
                        plan.rank, plan.clip_start, plan.clip_end, exc,
                    )

            if plan.status == "done":
                # Stream-copy boundaries are keyframe-aligned, so record the
                # measured length rather than the planned one.
                plan.actual_duration = ffprobe_duration(out_path)

        status = plan.status
        if status == "error":
            counts["error"] += 1
        elif status == "duplicate":
            counts["duplicate"] += 1
        elif status == "skipped":
            counts["skipped"] += 1

        entry: Dict[str, Any] = {
            "candidate_id": f"r{plan.rank:02d}",
            "rank": plan.rank,
            "score": plan.candidate.get("score", 0.0),
            "requested_start": plan.requested_start,
            "requested_end": plan.requested_end,
            "clip_start": plan.clip_start,
            "clip_end": plan.clip_end,
            "duration": plan.duration,
            "actual_duration": plan.actual_duration,
            "status": status,
            "mode": mode,
            "output": plan.output,
            "error": plan.error,
        }
        for key in ("label", "transcript_text", "word_count", "unique_word_count"):
            if key in plan.candidate:
                entry[key] = plan.candidate[key]
        manifest_clips.append(entry)

    meta = {
        "source_video": str(video),
        "source_duration": source_duration,
        "duration_source": duration_source,
        "pre_roll": pre_roll,
        "post_roll": post_roll,
        "min_duration": min_duration,
        "max_clips": max_clips,
        "mode": mode,
        "candidates_path": str(candidates_path(root, session_id)),
    }

    manifest = {
        "session_id": session_id,
        "clip_count": len(manifest_clips),
        "meta": meta,
        "clips": manifest_clips,
    }
    mpath = clips_manifest_path(root, session_id)
    write_manifest(mpath, manifest)
    logger.info("wrote manifest %s (%d clips)", mpath, len(manifest_clips))

    return {
        "session_id": session_id,
        "clip_count": len(manifest_clips),
        "planned": counts.get("planned", 0),
        "done": counts["done"],
        "failed": counts["failed"],
        "error": counts["error"],
        "duplicate": counts["duplicate"],
        "skipped": counts["skipped"],
        "manifest_path": str(mpath),
    }
