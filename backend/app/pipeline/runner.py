"""Pipeline orchestration for local sessions.

The runner walks a contiguous range of :data:`app.pipeline.stages.STAGE_NAMES`,
asks each stage whether it can run, executes it, and records the outcome in
``pipeline.json`` after every stage.  A blocked or failed stage stops the run;
later stages are recorded as skipped with the upstream reason, so the document
never implies work that did not happen.

No stage writes outside ``processed/<session_id>/`` and the source video is
only read.
"""

from __future__ import annotations

import logging
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from . import stages as stage_registry
from . import timebase
from .status import (
    EXIT_OK,
    EXIT_PREREQUISITE,
    finalize,
    new_state,
    pipeline_status_path,
    read_state,
    stage_record,
    write_state,
)

logger = logging.getLogger(__name__)

STAGE_NAMES = stage_registry.STAGE_NAMES


def resolve_range(
    from_stage: Optional[str] = None,
    to_stage: Optional[str] = None,
) -> tuple:
    """Return the inclusive ``(start, end)`` slice of stage names.

    ``from_stage=None`` starts at the first stage; ``to_stage=None`` ends at the
    last.  Unknown or inverted ranges raise ``ValueError`` rather than silently
    running a different subset.
    """
    start = 0 if from_stage is None else _index(from_stage)
    end = len(STAGE_NAMES) - 1 if to_stage is None else _index(to_stage)
    if start > end:
        raise ValueError(
            f"from_stage {from_stage!r} comes after to_stage {to_stage!r}"
        )
    return start, end


def _index(name: str) -> int:
    try:
        return STAGE_NAMES.index(name)
    except ValueError as exc:
        raise ValueError(
            f"unknown stage {name!r}; expected one of {STAGE_NAMES}"
        ) from exc


def run_pipeline(
    root: Path,
    session_id: str,
    *,
    video: Optional[Path] = None,
    from_stage: Optional[str] = None,
    to_stage: Optional[str] = None,
    dry_run: bool = False,
    force: bool = False,
    asr_backend: str = "fake",
    asr_device: Optional[str] = None,
    **options: Any,
) -> Dict[str, Any]:
    """Run (or plan) the local pipeline for one session.

    Args:
        root: output root containing ``processed/``.
        session_id: the session to process.
        video: source media; required by ``asr-audio`` and ``cut-clips``.
        from_stage / to_stage: inclusive stage range (default: all stages).
        dry_run: plan the run without executing or writing anything.
        force: re-run stages even when their outputs already exist.
        asr_backend: ``fake``, ``reference`` or ``qwen3-asr``.
        asr_device: optional device string for the Qwen backend.
        **options: stage knobs (``pre_roll``, ``post_roll``, ``max_clips``,
            ``context_before``, ``sample_rate`` ...).

    Returns the run document plus ``state_path``.
    """
    root = Path(root)
    video_path = None if video is None else Path(video)
    start, end = resolve_range(from_stage, to_stage)
    selected = STAGE_NAMES[start:end + 1]

    if asr_backend not in stage_registry.ASR_BACKENDS:
        raise ValueError(
            f"unknown ASR backend {asr_backend!r}; expected one of "
            f"{stage_registry.ASR_BACKENDS}"
        )

    ctx = stage_registry.StageContext(
        root=root,
        session_id=session_id,
        selected=selected,
        video=video_path,
        force=force,
        asr_backend=asr_backend,
        asr_device=asr_device,
        options=dict(options),
    )

    request = {
        "video": None if video_path is None else str(video_path),
        "from_stage": selected[0],
        "to_stage": selected[-1],
        "dry_run": bool(dry_run),
        "force": bool(force),
        "asr_backend": asr_backend,
        "asr_device": asr_device,
        "options": {k: v for k, v in options.items() if _jsonable(v)},
        "timebase": timebase.describe(options.get("duration")),
    }

    if dry_run:
        return _plan(ctx, selected, request)

    state = new_state(session_id, request)
    state_path = pipeline_status_path(root, session_id)
    write_state(state_path, state)

    stopped_by: Optional[str] = None
    for index, name in enumerate(selected):
        if stopped_by is not None:
            state["stages"].append(stage_record(
                name, "skipped", reason=f"upstream_{stopped_by}",
            ))
            continue

        decision = stage_registry.plan_stage(ctx, name)
        if decision.action == "blocked":
            state["stages"].append(stage_record(
                name, "blocked", reason=decision.reason, error_class="prerequisite",
            ))
            stopped_by = "blocked"
            write_state(state_path, state)
            continue

        executor = stage_registry.EXECUTORS[name]
        started_at = time.monotonic()
        try:
            outcome = executor(ctx)
        except Exception as exc:  # a stage error is recorded, never swallowed
            logger.exception("pipeline stage %s failed", name)
            elapsed = round(time.monotonic() - started_at, 3)
            state["stages"].append(stage_record(
                name, "failed",
                reason=str(exc) or exc.__class__.__name__,
                error_class=exc.__class__.__name__,
                elapsed_seconds=elapsed,
            ))
            stopped_by = "failed"
            write_state(state_path, state)
            continue

        elapsed = round(time.monotonic() - started_at, 3)
        state["stages"].append(stage_record(
            name,
            outcome.status,
            reason=outcome.reason,
            error_class=outcome.error_class,
            warnings=outcome.warnings,
            outputs=outcome.artifacts,
            summary=outcome.summary,
            elapsed_seconds=elapsed,
        ))
        if outcome.status in ("failed", "blocked"):
            stopped_by = outcome.status
        write_state(state_path, state)

    finalize(state, artifacts=stage_registry.artifact_index(ctx))
    write_state(state_path, state)

    result = dict(state)
    result["state_path"] = str(state_path)
    return result


def _plan(ctx: stage_registry.StageContext,
          selected: tuple,
          request: Dict[str, Any]) -> Dict[str, Any]:
    """Describe what a real run would do, without touching the workspace."""
    entries: List[Dict[str, Any]] = []
    blocked_by: Optional[str] = None
    ranges_available = None
    for name in selected:
        if blocked_by is not None:
            entries.append(stage_record(
                name, "skipped", reason=f"upstream_blocked_by_{blocked_by}",
            ))
            continue
        decision = stage_registry.plan_stage(ctx, name, ranges_available=ranges_available)
        if decision.action == "blocked":
            entries.append(stage_record(
                name, "blocked", reason=decision.reason, error_class="prerequisite",
            ))
            blocked_by = name
            continue
        if name == stage_registry.ASR_RANGES:
            _, planned_ranges, _ = stage_registry.candidate_ranges(ctx)
            ranges_available = bool(planned_ranges)
        entries.append(stage_record(name, "skipped", reason="dry_run"))

    state = new_state(ctx.session_id, request)
    state["stages"] = entries
    state["status"] = "dry_run"
    state["exit_code"] = (
        EXIT_PREREQUISITE if blocked_by is not None else EXIT_OK
    )
    state["counts"] = {
        status: sum(1 for entry in entries if entry["status"] == status)
        for status in ("ok", "skipped", "disabled", "blocked", "failed", "degraded")
    }
    state["counts"]["total"] = len(entries)
    state["artifacts"] = stage_registry.artifact_index(ctx)
    return state


def _jsonable(value: Any) -> bool:
    return isinstance(value, (str, int, float, bool)) or value is None


def last_run(root: Path, session_id: str) -> Dict[str, Any]:
    """Read the last recorded run for a session (``{}`` when none exists)."""
    return read_state(pipeline_status_path(root, session_id))
