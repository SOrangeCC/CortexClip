"""Local pipeline: stage registry, runner and run document.

The pipeline is deliberately plain Python -- no Qt, no network, no model import
at package import time.  It turns a session's candidate windows into ASR ranges,
audio, a transcript and finally clips.
"""

from __future__ import annotations

from .runner import STAGE_NAMES, last_run, resolve_range, run_pipeline
from .status import (
    EXIT_HARDWARE,
    EXIT_OK,
    EXIT_PREREQUISITE,
    EXIT_STAGE_FAILURE,
    PIPELINE_VERSION,
    pipeline_status_path,
    read_state,
)
from .stages import ASR_BACKENDS, StageContext, StageOutcome, plan_stage

__all__ = [
    "STAGE_NAMES",
    "ASR_BACKENDS",
    "StageContext",
    "StageOutcome",
    "plan_stage",
    "resolve_range",
    "run_pipeline",
    "last_run",
    "pipeline_status_path",
    "read_state",
    "PIPELINE_VERSION",
    "EXIT_OK",
    "EXIT_PREREQUISITE",
    "EXIT_STAGE_FAILURE",
    "EXIT_HARDWARE",
]
