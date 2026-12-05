"""Pipeline run state: the ``pipeline.json`` document.

The document records orchestration facts only -- stage statuses, inputs,
outputs, timings and errors.  Business artifacts stay in their own files
(``candidates.json``, ``asr_ranges.json``, ``transcripts.jsonl``,
``clips.json``); a stage record references them by path.

Writes are atomic, so an interruption always leaves a valid, truthful document.
"""

from __future__ import annotations

from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

from ..storage import fsutil
from ..storage.paths import processed_dir

STATUS_FILE = "pipeline.json"
PIPELINE_VERSION = 1

#: Closed set of per-stage statuses.
STAGE_STATUSES = ("ok", "skipped", "disabled", "blocked", "failed", "degraded")
#: Closed set of run-level statuses.
RUN_STATUSES = ("ok", "partial", "failed", "blocked", "interrupted", "dry_run")

EXIT_OK = 0
EXIT_PREREQUISITE = 2
EXIT_STAGE_FAILURE = 3
EXIT_HARDWARE = 4


def pipeline_status_path(root: Path, session_id: str) -> Path:
    return processed_dir(root, session_id) / STATUS_FILE


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def new_state(session_id: str, request: Dict[str, Any]) -> Dict[str, Any]:
    """Return a fresh, empty run document for one pipeline invocation."""
    return {
        "session_id": session_id,
        "pipeline_version": PIPELINE_VERSION,
        "started_at": now_iso(),
        "finished_at": None,
        "status": "running",
        "exit_code": None,
        "request": request,
        "warnings": [],
        "counts": {},
        "stages": [],
        "artifacts": {},
    }


def stage_record(
    name: str,
    status: str,
    *,
    reason: Optional[str] = None,
    error_class: Optional[str] = None,
    warnings: Optional[Iterable[str]] = None,
    inputs: Optional[Dict[str, Any]] = None,
    outputs: Optional[Dict[str, Any]] = None,
    summary: Optional[Dict[str, Any]] = None,
    started_at: Optional[str] = None,
    finished_at: Optional[str] = None,
    elapsed_seconds: Optional[float] = None,
) -> Dict[str, Any]:
    """Build one stage entry. ``status`` must come from :data:`STAGE_STATUSES`."""
    if status not in STAGE_STATUSES:
        raise ValueError(f"unknown stage status {status!r}; expected one of {STAGE_STATUSES}")
    return {
        "name": name,
        "status": status,
        "reason": reason,
        "error_class": error_class,
        "warnings": list(warnings or ()),
        "inputs": dict(inputs or {}),
        "outputs": dict(outputs or {}),
        "summary": dict(summary or {}),
        "started_at": started_at,
        "finished_at": finished_at,
        "elapsed_seconds": elapsed_seconds,
    }


def compute_counts(stages: List[Dict[str, Any]]) -> Dict[str, int]:
    counts = {status: 0 for status in STAGE_STATUSES}
    for stage in stages:
        counts[stage.get("status", "failed")] = counts.get(stage.get("status", "failed"), 0) + 1
    counts["total"] = len(stages)
    return counts


#: Error classes that mean "the machine cannot provide the requested backend",
#: not "the work itself failed".  They keep their own exit code so a caller can
#: tell a missing GPU from a bad input file.
_HARDWARE_ERROR_CLASSES = frozenset({
    "ASRDeviceUnavailable",
    "VLMDeviceUnavailable",
    "VLMUnavailable",
})


def derive_exit_code(state: Dict[str, Any]) -> int:
    stages = state.get("stages", [])
    if any(stage.get("error_class") in _HARDWARE_ERROR_CLASSES for stage in stages):
        return EXIT_HARDWARE
    statuses = [stage.get("status") for stage in stages]
    if "failed" in statuses:
        return EXIT_STAGE_FAILURE
    if "blocked" in statuses:
        return EXIT_PREREQUISITE
    return EXIT_OK


def finalize(state: Dict[str, Any],
             artifacts: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Close a run document: derive its status, counts and exit code."""
    statuses = [stage.get("status") for stage in state.get("stages", [])]
    if not statuses or all(status in ("ok", "skipped", "disabled") for status in statuses):
        status = "ok"
    elif "failed" in statuses:
        status = "partial" if any(s in ("ok", "skipped") for s in statuses) else "failed"
    elif "blocked" in statuses:
        status = "blocked"
    else:
        status = "partial"
    state["status"] = status
    state["exit_code"] = derive_exit_code(state)
    if artifacts:
        state["artifacts"] = dict(artifacts)
    state["finished_at"] = now_iso()
    state["counts"] = compute_counts(state["stages"])
    state["warnings"] = sorted(
        {warning for stage in state["stages"] for warning in stage.get("warnings", ())}
        | set(state.get("warnings", ()))
    )
    return state


def write_state(path: Path, state: Dict[str, Any]) -> Path:
    """Atomically persist the run document."""
    fsutil.write_json(Path(path), state)
    return Path(path)


def read_state(path: Path) -> Dict[str, Any]:
    """Read a previously written run document (``{}`` when absent/unreadable)."""
    p = Path(path)
    if not p.exists():
        return {}
    try:
        return fsutil.read_json_dict(p)
    except (ValueError, OSError):
        return {}
