"""``cortex-clip`` command line interface.

The CLI reads and writes local session artifacts. Configured inference backends
may use an HTTP endpoint. The CLI never imports Qt or opens a window.

Exit codes: ``0`` success, ``2`` a prerequisite is missing, ``3`` a stage failed,
``4`` a requested hardware backend (CUDA, a local VLM endpoint) is unavailable.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from ..asr.device import ASRDeviceUnavailable
from ..capture.errors import CaptureUnavailable
from ..capture.runner import run_capture
from ..clips import run_clips
from ..pipeline import STAGE_NAMES, pipeline_status_path, read_state, run_pipeline
from ..pipeline import stages
from ..review import apply_review, open_package, prepare_review
from ..storage.paths import processed_dir
from ..vlm.indexer import index_session as run_index_session
from ..vlm.local_vlm import VLMError, VLMUnavailable, create_vlm_backend

EXIT_OK = 0
EXIT_PREREQUISITE = 2
EXIT_FAILED = 3
EXIT_HARDWARE = 4


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="cortex-clip",
        description="Local multimodal episodic memory terminal.",
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=Path.cwd(),
        help="workspace root containing processed/ (default: current directory)",
    )
    parser.add_argument(
        "--version", action="version", version="cortex-clip 0.1.0-alpha",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    def add_session(p: argparse.ArgumentParser) -> None:
        p.add_argument("--session-id", required=True, help="session identifier")
        p.add_argument("--force", action="store_true", help="ignore existing outputs")

    p = sub.add_parser("cut-clips", help="cut candidate windows out of a video")
    add_session(p)
    p.add_argument("--video", required=True, type=Path, help="source video")
    p.add_argument("--pre-roll", type=float, default=2.0)
    p.add_argument("--post-roll", type=float, default=2.0)
    p.add_argument("--max-clips", type=int, default=10)
    p.add_argument("--min-duration", type=float, default=1.0)
    p.add_argument("--duration", type=float, default=None,
                   help="explicit source duration override (seconds)")
    p.add_argument("--accurate", action="store_true",
                   help="re-encode for frame-accurate boundaries")

    p = sub.add_parser("build-asr-ranges", help="build ASR ranges from candidates")
    add_session(p)
    p.add_argument("--context-before", type=float, default=60.0)
    p.add_argument("--context-after", type=float, default=60.0)
    p.add_argument("--merge-gap", type=float, default=0.0)

    p = sub.add_parser("extract-asr-audio", help="extract one WAV per ASR range")
    add_session(p)
    p.add_argument("--video", required=True, type=Path, help="source media")
    p.add_argument("--sample-rate", type=int, default=16000)
    p.add_argument("--channels", type=int, default=1)

    p = sub.add_parser("transcribe", help="transcribe the extracted ASR audio")
    add_session(p)
    p.add_argument("--video", type=Path, default=None,
                   help="source media (optional for some backends)")
    p.add_argument("--backend", choices=stages.ASR_BACKENDS, default="fake")
    p.add_argument("--device", "--asr-device", dest="device", default=None,
                   help="ASR device: cpu, cuda, cuda:N or auto (no silent fallback)")
    p.add_argument("--context-before", type=float, default=60.0)
    p.add_argument("--context-after", type=float, default=60.0)
    p.add_argument("--merge-gap", type=float, default=0.0)

    p = sub.add_parser("run-pipeline", help="run several stages in order")
    add_session(p)
    p.add_argument("--video", type=Path, default=None)
    p.add_argument("--from-stage", choices=STAGE_NAMES, default=None)
    p.add_argument("--to-stage", choices=STAGE_NAMES, default=None)
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--asr-backend", choices=stages.ASR_BACKENDS, default="fake")
    p.add_argument("--asr-device", default=None)
    p.add_argument("--pre-roll", type=float, default=2.0)
    p.add_argument("--post-roll", type=float, default=2.0)
    p.add_argument("--max-clips", type=int, default=10)
    p.add_argument("--min-duration", type=float, default=1.0)
    p.add_argument("--context-before", type=float, default=60.0)
    p.add_argument("--context-after", type=float, default=60.0)
    p.add_argument("--merge-gap", type=float, default=0.0)

    p = sub.add_parser("prepare-review", help="build review.json + review.md")
    add_session(p)
    p.add_argument("--out", type=Path, default=None,
                   help="review directory (default: processed/<session>/review)")
    p.add_argument("--transcripts", type=Path, default=None)
    p.add_argument("--source-duration", type=float, default=None)

    p = sub.add_parser("apply-review", help="write reviewed_candidates.json")
    add_session(p)
    p.add_argument("--review", type=Path, required=True, help="path to review.json")
    p.add_argument("--out", type=Path, default=None)

    p = sub.add_parser("capture", help="record screen keyframes and system audio")
    p.add_argument("--session-id", default=None,
                   help="session folder name (default: timestamped)")
    p.add_argument("--duration", type=float, default=60.0,
                   help="capture length in seconds (default: 60)")
    p.add_argument("--interval", type=float, default=3.0,
                   help="seconds between screenshots (default: 3.0)")
    p.add_argument("--segment-seconds", type=float, default=30.0,
                   help="audio chunk length in seconds (default: 30)")
    p.add_argument("--monitor", type=int, default=1,
                   help="mss monitor index: 0 is all displays, 1 the primary")
    p.add_argument("--quality", type=int, default=85,
                   help="JPEG quality for keyframes (default: 85)")
    p.add_argument("--no-screen", action="store_true", help="record audio only")
    p.add_argument("--no-audio", action="store_true", help="record screen only")
    p.add_argument("--exclude-process", action="append", default=[],
                   help="skip a foreground executable name, ignoring case (repeatable)")
    p.add_argument("--exclude-window-title", action="append", default=[],
                   help="skip a literal substring of a foreground title (repeatable)")
    p.add_argument("--ffmpeg", default="ffmpeg", help="FFmpeg executable")

    p = sub.add_parser("asr-session", help="transcribe captured audio into memory.db")
    p.add_argument("session_id")
    p.add_argument("--backend", choices=("fake", "whisper", "openai", "gemini", "qwen3"),
                   help="override CORTEX_ASR_BACKEND (local model: whisper; no configuration: fake)")
    p.add_argument("--model", default=None, help="local model path or ASR server model name")
    p.add_argument("--endpoint", default=None, help="OpenAI-compatible ASR base URL")
    p.add_argument("--ffmpeg", default=os.environ.get("CORTEX_FFMPEG") or "ffmpeg")
    p.add_argument("--ffprobe", default=os.environ.get("CORTEX_FFPROBE") or "ffprobe")
    p.add_argument("--force", action="store_true", help="refresh existing transcripts")

    p = sub.add_parser(
        "index-session",
        help="describe unindexed keyframes and write episodic_index",
    )
    p.add_argument("session_id", nargs="?", default=None,
                   help="session identifier (or use --session-id)")
    p.add_argument("--session-id", dest="session_id_option", default=None,
                   help="session identifier")
    p.add_argument("--mock-vlm", action="store_true",
                   help="use the deterministic mock backend (no network or GPU)")
    p.add_argument("--skip-asr", action="store_true",
                   help="ignore aligned ASR segments (no audio / ASR not run)")
    p.add_argument("--force", action="store_true",
                   help="re-index keyframes that already have an index row")
    p.add_argument("--limit", type=int, default=None,
                   help="index at most this many pending keyframes")
    p.add_argument("--vlm-backend", default=None,
                   help="auto, openai, transformers or mock")
    p.add_argument("--model", default=None,
                   help="local HF checkpoint (transformers) or server model name")
    p.add_argument("--endpoint", default=None,
                   help="OpenAI-compatible endpoint (default: llama-server :8080)")
    p.add_argument("--device", default=None,
                   help="VLM device for the transformers backend, e.g. cuda or cpu")
    p.add_argument("--timeout", type=float, default=None,
                   help="HTTP timeout in seconds for the local VLM endpoint")
    p.add_argument("--asr-lookback-ms", type=int, default=5000,
                   help="speech window before a keyframe (default: 5000 ms)")
    p.add_argument("--asr-lookahead-ms", type=int, default=5000,
                   help="speech window after a keyframe (default: 5000 ms)")
    p.add_argument("--max-workers", type=int, default=None,
                   help="maximum concurrent VLM inference workers")

    p = sub.add_parser("status", help="print the last pipeline run")
    p.add_argument("--session-id", required=True)

    p = sub.add_parser("doctor", help="check local capture, inference and Live API prerequisites")
    p.add_argument("--probe", action="store_true",
                   help="test screen/audio in memory and check configured loopback model lists")
    p.add_argument("--monitor", type=int, default=1,
                   help="monitor to test with --probe (0 is all displays, 1 the primary)")

    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.command is None:
        parser.print_help()
        return EXIT_OK

    root = Path(args.root)
    handlers = {
        "cut-clips": _cut_clips,
        "build-asr-ranges": _build_asr_ranges,
        "extract-asr-audio": _extract_asr_audio,
        "transcribe": _transcribe,
        "run-pipeline": _run_pipeline,
        "prepare-review": _prepare_review,
        "apply-review": _apply_review,
        "capture": _capture,
        "asr-session": _asr_session,
        "index-session": _index_session,
        "status": _status,
        "doctor": _doctor,
    }
    try:
        return handlers[args.command](args)
    except ASRDeviceUnavailable as exc:
        print(f"cortex-clip: {exc}", file=sys.stderr)
        return EXIT_HARDWARE
    except VLMUnavailable as exc:
        print(f"cortex-clip: {exc}", file=sys.stderr)
        return EXIT_HARDWARE
    except VLMError as exc:
        print(f"cortex-clip: {exc}", file=sys.stderr)
        return EXIT_FAILED
    except CaptureUnavailable as exc:
        print(f"cortex-clip: {exc}", file=sys.stderr)
        return EXIT_PREREQUISITE
    except FileNotFoundError as exc:
        print(f"cortex-clip: {exc}", file=sys.stderr)
        return EXIT_PREREQUISITE
    except ValueError as exc:
        print(f"cortex-clip: {exc}", file=sys.stderr)
        return EXIT_PREREQUISITE


# --- handlers ----------------------------------------------------------------

def _cut_clips(args: argparse.Namespace) -> int:
    summary = run_clips(
        Path(args.root),
        args.session_id,
        Path(args.video),
        pre_roll=args.pre_roll,
        post_roll=args.post_roll,
        max_clips=args.max_clips,
        min_duration=args.min_duration,
        duration=args.duration,
        accurate=args.accurate,
        force=args.force,
    )
    _print(summary)
    return EXIT_OK if int(summary.get("failed", 0)) == 0 else EXIT_FAILED


def _build_asr_ranges(args: argparse.Namespace) -> int:
    ctx = stages.StageContext(
        root=Path(args.root),
        session_id=args.session_id,
        selected=(stages.ASR_RANGES,),
        force=args.force,
        options={
            "context_before": args.context_before,
            "context_after": args.context_after,
            "merge_gap": args.merge_gap,
        },
    )
    outcome = stages.run_asr_ranges(ctx)
    _print(_outcome_dict(outcome))
    return EXIT_OK


def _extract_asr_audio(args: argparse.Namespace) -> int:
    ctx = stages.StageContext(
        root=Path(args.root),
        session_id=args.session_id,
        selected=(stages.ASR_AUDIO,),
        video=Path(args.video),
        force=args.force,
        options={"sample_rate": args.sample_rate, "channels": args.channels},
    )
    outcome = stages.run_asr_audio(ctx)
    _print(_outcome_dict(outcome))
    return _outcome_exit(outcome)


def _transcribe(args: argparse.Namespace) -> int:
    ctx = stages.StageContext(
        root=Path(args.root),
        session_id=args.session_id,
        selected=(stages.ASR_TRANSCRIBE,),
        video=None if args.video is None else Path(args.video),
        force=args.force,
        asr_backend=args.backend,
        asr_device=args.device,
        options={
            "context_before": args.context_before,
            "context_after": args.context_after,
            "merge_gap": args.merge_gap,
        },
    )
    outcome = stages.run_asr_transcribe(ctx)
    _print(_outcome_dict(outcome))
    return _outcome_exit(outcome)


def _run_pipeline(args: argparse.Namespace) -> int:
    result = run_pipeline(
        Path(args.root),
        args.session_id,
        video=None if args.video is None else Path(args.video),
        from_stage=args.from_stage,
        to_stage=args.to_stage,
        dry_run=args.dry_run,
        force=args.force,
        asr_backend=args.asr_backend,
        asr_device=args.asr_device,
        pre_roll=args.pre_roll,
        post_roll=args.post_roll,
        max_clips=args.max_clips,
        min_duration=args.min_duration,
        context_before=args.context_before,
        context_after=args.context_after,
        merge_gap=args.merge_gap,
    )
    _print(result)
    return int(result.get("exit_code") or EXIT_OK)


def _prepare_review(args: argparse.Namespace) -> int:
    root = Path(args.root)
    session_dir = processed_dir(root, args.session_id)
    candidates = session_dir / "candidates.json"
    if not candidates.exists():
        raise FileNotFoundError(f"candidates.json not found: {candidates}")
    transcripts = args.transcripts
    if transcripts is None:
        default_transcript = session_dir / "transcripts.jsonl"
        transcripts = default_transcript if default_transcript.exists() else None
    out_dir = args.out if args.out is not None else session_dir / "review"
    package = prepare_review(
        candidates,
        out_dir,
        transcripts_path=transcripts,
        source_duration=args.source_duration,
    )
    _print({
        "review_json": str(package.path),
        "items": len(package.items),
        "selected": len(package.selected()),
    })
    return EXIT_OK


def _apply_review(args: argparse.Namespace) -> int:
    package = open_package(Path(args.review))
    payload = apply_review(package, args.out)
    _print({
        "reviewed_json": str(args.out or package.reviewed_json_path),
        "selected": payload.get("summary", {}).get("selected", 0),
    })
    return EXIT_OK


def _asr_session(args: argparse.Namespace) -> int:
    from ..asr.capture_asr import run_asr_for_capture
    from ..asr.capture_backends import configured_capture_asr_backend, create_capture_asr_backend

    name = args.backend or configured_capture_asr_backend() or ("whisper" if args.model else "fake")
    backend = create_capture_asr_backend(
        name, args.root, args.session_id, model=args.model,
        endpoint=args.endpoint, ffmpeg=args.ffmpeg,
    )
    result = run_asr_for_capture(
        args.root, args.session_id, backend, force=args.force, ffprobe=args.ffprobe,
    )
    _print(result.to_dict())
    return EXIT_FAILED if result.errors else EXIT_OK


def _index_session(args: argparse.Namespace) -> int:
    session_id = _index_session_id(args)
    if args.mock_vlm:
        backend = create_vlm_backend(mock=True)
    else:
        backend = create_vlm_backend(
            backend=args.vlm_backend,
            model=args.model,
            endpoint=args.endpoint,
            device=args.device,
            timeout=args.timeout,
        )
    result = run_index_session(
        Path(args.root),
        session_id,
        backend,
        skip_asr=args.skip_asr,
        force=args.force,
        limit=args.limit,
        asr_lookback_ms=args.asr_lookback_ms,
        asr_lookahead_ms=args.asr_lookahead_ms,
        max_workers=args.max_workers,
    )
    _print(result.to_dict())
    return EXIT_OK if result.ok else EXIT_FAILED


def _index_session_id(args: argparse.Namespace) -> str:
    positional = getattr(args, "session_id", None)
    option = getattr(args, "session_id_option", None)
    if positional and option and positional != option:
        raise ValueError(
            "index-session received two different session ids: "
            f"{positional!r} and {option!r}"
        )
    session_id = option or positional
    if not session_id:
        raise ValueError(
            "index-session requires a session id (positional or --session-id)"
        )
    return str(session_id)


def _status(args: argparse.Namespace) -> int:
    state = read_state(pipeline_status_path(Path(args.root), args.session_id))
    _print(state or {"status": "none", "session_id": args.session_id})
    return EXIT_OK


def _doctor(args: argparse.Namespace) -> int:
    from ..diagnostics import diagnose

    if args.monitor < 0:
        raise ValueError("--monitor must be a nonnegative integer")
    report = diagnose(probe=args.probe, monitor=args.monitor)
    _print(report)
    return EXIT_PREREQUISITE if report["status"] == "unavailable" else EXIT_OK


def _capture(args: argparse.Namespace) -> int:
    summary = run_capture(
        Path(args.root),
        args.session_id,
        duration=args.duration,
        interval=args.interval,
        segment_seconds=args.segment_seconds,
        screen=not args.no_screen,
        audio=not args.no_audio,
        monitor=args.monitor,
        jpeg_quality=args.quality,
        ffmpeg=args.ffmpeg,
        exclude_processes=args.exclude_process,
        exclude_window_titles=args.exclude_window_title,
    )
    _print(summary.to_dict())
    return EXIT_OK


# --- output ------------------------------------------------------------------

def _print(payload: Dict[str, Any]) -> None:
    print(json.dumps(payload, indent=2, ensure_ascii=False, sort_keys=True))


def _outcome_dict(outcome: stages.StageOutcome) -> Dict[str, Any]:
    return {
        "status": outcome.status,
        "reason": outcome.reason,
        "summary": outcome.summary,
        "artifacts": outcome.artifacts,
        "warnings": outcome.warnings,
    }


def _outcome_exit(outcome: stages.StageOutcome) -> int:
    if outcome.status == "blocked":
        return EXIT_PREREQUISITE
    if outcome.status == "failed":
        return EXIT_FAILED
    return EXIT_OK


if __name__ == "__main__":  # pragma: no cover - module entry point
    raise SystemExit(main())
