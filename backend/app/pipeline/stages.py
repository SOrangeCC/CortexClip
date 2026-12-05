"""The local pipeline stage registry.

CortexClip's offline workflow is four stages, in order::

    asr-ranges -> asr-audio -> asr-transcribe -> cut-clips

``asr-ranges`` reads ``candidates.json`` and writes ``asr_ranges.json``;
``asr-audio`` cuts one WAV per range; ``asr-transcribe`` runs the selected
backend; ``cut-clips`` cuts the candidate windows out of the source video.

Each stage is a plain function of a :class:`StageContext`.  The registry is the
single source of truth shared by the runner and ``--dry-run``; nothing here
imports Qt.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from ..asr import ASRRange, audio, build_ranges, transcript
from ..asr.backend import ASRBackend, FakeASRBackend
from ..asr.device import ensure_device_available
from ..candidates import (
    candidate_windows,
    candidates_path,
    read_candidates,
    stream_duration,
)
from ..clips.manifest import clips_manifest_path
from ..clips.pipeline import run_clips
from ..storage import fsutil

STAGE_NAMES: Tuple[str, ...] = ("asr-ranges", "asr-audio", "asr-transcribe", "cut-clips")

#: Backends a caller may select by name.
ASR_BACKENDS: Tuple[str, ...] = ("fake", "reference", "qwen3-asr")

ASR_RANGES, ASR_AUDIO, ASR_TRANSCRIBE, CUT_CLIPS = STAGE_NAMES


@dataclass(frozen=True)
class StageSpec:
    name: str
    needs_video: bool = False
    needs_candidates: bool = False
    needs_ranges: bool = False


SPECS: Tuple[StageSpec, ...] = (
    StageSpec(ASR_RANGES, needs_candidates=True),
    StageSpec(ASR_AUDIO, needs_video=True, needs_ranges=True),
    StageSpec(ASR_TRANSCRIBE, needs_ranges=True),
    StageSpec(CUT_CLIPS, needs_video=True, needs_candidates=True),
)
SPEC_BY_NAME: Dict[str, StageSpec] = {spec.name: spec for spec in SPECS}


@dataclass
class StageContext:
    root: Path
    session_id: str
    selected: Tuple[str, ...] = STAGE_NAMES
    video: Optional[Path] = None
    force: bool = False
    asr_backend: str = "fake"
    asr_device: Optional[str] = None
    options: Dict[str, Any] = field(default_factory=dict)


@dataclass
class StageOutcome:
    status: str = "ok"
    reason: Optional[str] = None
    error_class: Optional[str] = None
    summary: Dict[str, Any] = field(default_factory=dict)
    artifacts: Dict[str, Any] = field(default_factory=dict)
    warnings: List[str] = field(default_factory=list)


@dataclass(frozen=True)
class StageDecision:
    action: str          # run | skip | blocked
    reason: str = ""


# --- helpers -----------------------------------------------------------------

def _ranges(ctx: StageContext) -> List[ASRRange]:
    return transcript.read_ranges(ctx.root, ctx.session_id)


def _option(ctx: StageContext, key: str, default: Any) -> Any:
    return ctx.options.get(key, default)


def _build_backend(ctx: StageContext) -> ASRBackend:
    name = str(ctx.asr_backend or "fake")
    if name == "fake":
        return FakeASRBackend()
    if name == "reference":
        from ..asr.reference_backend import ReferenceWavBackend
        return ReferenceWavBackend(ctx.root, ctx.session_id)
    if name == "qwen3-asr":
        # Check the device before constructing the backend: the CLI must be able
        # to report "CUDA requested but unavailable" (exit 4) without the model
        # ever being loaded, and without a per-range error being mistaken for a
        # normal transcription failure.
        ensure_device_available(ctx.asr_device)
        from ..asr.qwen_backend import Qwen3ASRBackend
        return Qwen3ASRBackend(
            ctx.root,
            ctx.session_id,
            model=_option(ctx, "asr_model", None),
            device=ctx.asr_device,
            language=_option(ctx, "asr_language", None),
        )
    raise ValueError(f"unknown ASR backend {name!r}; expected one of {ASR_BACKENDS}")


# --- planning ----------------------------------------------------------------

def plan_stage(ctx: StageContext, name: str, *, ranges_available: Optional[bool] = None) -> StageDecision:
    """Decide whether one stage can run, before any work starts."""
    spec = SPEC_BY_NAME.get(name)
    if spec is None:
        raise ValueError(f"unknown stage {name!r}")
    if spec.needs_candidates and not candidates_path(ctx.root, ctx.session_id).exists():
        return StageDecision("blocked", "missing_candidates")
    if spec.needs_ranges:
        if ranges_available is None:
            ranges_available = bool(_ranges(ctx))
        if not ranges_available:
            return StageDecision("blocked", "missing_asr_ranges")
    if spec.needs_video and ctx.video is None:
        return StageDecision("blocked", "missing_video")
    if spec.needs_video and not Path(ctx.video).exists():
        return StageDecision("blocked", "video_not_found")
    return StageDecision("run")


# --- executors ---------------------------------------------------------------

def candidate_ranges(ctx: StageContext) -> tuple[int, List[ASRRange], Optional[float]]:
    payload = read_candidates(ctx.root, ctx.session_id)
    windows = candidate_windows(payload)
    duration = stream_duration(payload)
    ranges = build_ranges(
        [window.to_dict() for window in windows],
        duration,
        float(_option(ctx, "context_before", 60.0)),
        float(_option(ctx, "context_after", 60.0)),
        float(_option(ctx, "merge_gap", 0.0)),
    )
    return len(windows), ranges, duration


def run_asr_ranges(ctx: StageContext) -> StageOutcome:
    count, ranges, duration = candidate_ranges(ctx)
    transcript.write_ranges(
        ctx.root,
        ctx.session_id,
        ranges,
        meta={
            "parameters": {
                "context_before": float(_option(ctx, "context_before", 60.0)),
                "context_after": float(_option(ctx, "context_after", 60.0)),
                "merge_gap": float(_option(ctx, "merge_gap", 0.0)),
                "backend": None,
            },
            "candidate_count": count,
            "stream_duration": duration,
        },
    )
    return StageOutcome(
        summary={"candidates": count, "ranges": len(ranges)},
        artifacts={"asr_ranges": str(transcript.ranges_path(ctx.root, ctx.session_id))},
    )


def run_asr_audio(ctx: StageContext) -> StageOutcome:
    if ctx.video is None:
        return StageOutcome("blocked", reason="missing_video")
    result = audio.run_extract_audio(
        ctx.root,
        ctx.session_id,
        str(ctx.video),
        force=ctx.force,
        sample_rate=int(_option(ctx, "sample_rate", audio.DEFAULT_SAMPLE_RATE)),
        channels=int(_option(ctx, "channels", audio.DEFAULT_CHANNELS)),
        fmt=str(_option(ctx, "audio_format", audio.DEFAULT_FORMAT)),
    )
    status = "ok" if result.ok else "failed"
    return StageOutcome(
        status=status,
        reason=None if result.ok else "audio_extraction_failed",
        error_class=None if result.ok else "media",
        summary={
            "ranges": result.range_count,
            "extracted": result.extracted,
            "skipped": result.skipped_done,
            "failed": result.failed,
        },
        artifacts={"audio_dir": str(audio.audio_dir(ctx.root, ctx.session_id))},
        warnings=list(result.errors),
    )


def run_asr_transcribe(ctx: StageContext) -> StageOutcome:
    from ..asr.runner import run_asr

    backend = _build_backend(ctx)
    result = run_asr(
        ctx.root,
        ctx.session_id,
        backend,
        context_before=float(_option(ctx, "context_before", 60.0)),
        context_after=float(_option(ctx, "context_after", 60.0)),
        merge_gap=float(_option(ctx, "merge_gap", 0.0)),
        audio_source=(str(ctx.video) if ctx.video is not None
                      else f"processed/{ctx.session_id}"),
        force=ctx.force,
    )
    return StageOutcome(
        status="ok" if result.ok else "failed",
        reason=None if result.ok else "transcription_failed",
        error_class=None if result.ok else "asr",
        summary={
            "ranges": result.range_count,
            "transcribed": result.transcribed,
            "reused_raw": result.reused_raw,
            "skipped": result.skipped_done,
            "failed": result.failed,
            "transcript_segments": result.transcript_segments,
        },
        artifacts={
            "transcripts": str(transcript.transcripts_path(ctx.root, ctx.session_id))
        },
        warnings=list(result.errors),
    )


def run_cut_clips(ctx: StageContext) -> StageOutcome:
    if ctx.video is None:
        return StageOutcome("blocked", reason="missing_video")
    result = run_clips(
        ctx.root,
        ctx.session_id,
        ctx.video,
        pre_roll=float(_option(ctx, "pre_roll", 2.0)),
        post_roll=float(_option(ctx, "post_roll", 2.0)),
        max_clips=int(_option(ctx, "max_clips", 10)),
        min_duration=float(_option(ctx, "min_duration", 1.0)),
        duration=_option(ctx, "duration", None),
        accurate=bool(_option(ctx, "accurate", False)),
        force=ctx.force,
    )
    failed = int(result.get("failed", 0))
    return StageOutcome(
        status="ok" if failed == 0 else "degraded",
        reason=None if failed == 0 else "some_clips_failed",
        summary={
            "clips": result.get("clip_count", 0),
            "done": result.get("done", 0),
            "failed": failed,
            "error": result.get("error", 0),
            "duplicate": result.get("duplicate", 0),
            "skipped": result.get("skipped", 0),
        },
        artifacts={"clips_manifest": str(clips_manifest_path(ctx.root, ctx.session_id))},
    )


EXECUTORS: Dict[str, Callable[[StageContext], StageOutcome]] = {
    ASR_RANGES: run_asr_ranges,
    ASR_AUDIO: run_asr_audio,
    ASR_TRANSCRIBE: run_asr_transcribe,
    CUT_CLIPS: run_cut_clips,
}


def artifact_index(ctx: StageContext) -> Dict[str, str]:
    """Every artifact a completed run should point at."""
    return {
        "candidates": str(candidates_path(ctx.root, ctx.session_id)),
        "asr_ranges": str(transcript.ranges_path(ctx.root, ctx.session_id)),
        "audio_dir": str(audio.audio_dir(ctx.root, ctx.session_id)),
        "transcripts": str(transcript.transcripts_path(ctx.root, ctx.session_id)),
        "clips_manifest": str(clips_manifest_path(ctx.root, ctx.session_id)),
    }


def artifact_path(ctx: StageContext, key: str) -> Optional[Path]:
    """Resolve one artifact key, or ``None`` when the key is unknown."""
    value = artifact_index(ctx).get(key)
    return None if value is None else Path(value)


def _touch(path: Path) -> None:
    """Create an empty artifact placeholder (used by dry-run tests)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        fsutil.atomic_write_text(path, "")
