"""CLI parsing and file-based subcommands (offline)."""

from __future__ import annotations

from pathlib import Path

from app.cli.main import build_parser, main
from app.candidates import write_candidates
from app.storage.paths import processed_dir


def test_parser_has_all_subcommands():
    parser = build_parser()
    commands = {
        "cut-clips": ["--video", "v.mp4"],
        "build-asr-ranges": [],
        "extract-asr-audio": ["--video", "v.mp4"],
        "transcribe": [],
        "run-pipeline": [],
        "prepare-review": [],
        "apply-review": ["--review", "review.json"],
        "status": [],
    }
    for command, extra in commands.items():
        args = parser.parse_args([command, "--session-id", "s1", *extra])
        assert args.command == command
        assert args.session_id == "s1"


def test_run_pipeline_args_are_wired():
    parser = build_parser()
    args = parser.parse_args([
        "--root", "data", "run-pipeline", "--session-id", "s1",
        "--video", "v.mp4", "--from-stage", "asr-ranges",
        "--to-stage", "asr-ranges", "--dry-run", "--asr-backend", "fake",
    ])
    assert args.root == Path("data")
    assert args.video == Path("v.mp4")
    assert args.from_stage == "asr-ranges"
    assert args.dry_run is True


def test_status_without_a_run_is_ok(tmp_path, capsys):
    assert main(["--root", str(tmp_path), "status", "--session-id", "s1"]) == 0
    assert '"none"' in capsys.readouterr().out


def test_build_asr_ranges_writes_artifact(tmp_path):
    write_candidates(tmp_path, "s1", {
        "stream_duration": 100.0,
        "candidates": [{"start": 10.0, "end": 20.0}],
    })
    code = main(["--root", str(tmp_path), "build-asr-ranges", "--session-id", "s1"])
    assert code == 0
    assert (processed_dir(tmp_path, "s1") / "asr_ranges.json").exists()


def test_cut_clips_missing_candidates_returns_prerequisite(tmp_path):
    video = tmp_path / "v.mp4"
    video.write_bytes(b"x")
    code = main(["--root", str(tmp_path), "cut-clips", "--session-id", "missing",
                 "--video", str(video)])
    assert code == 2


def test_cut_clips_missing_ffmpeg_returns_prerequisite(tmp_path, monkeypatch, capsys):
    from app.clips import pipeline

    write_candidates(tmp_path, "s1", {"candidates": [{"start": 1, "end": 3}]})
    video = tmp_path / "v.mp4"
    video.touch()
    monkeypatch.setattr(pipeline, "ffmpeg_available", lambda: False)
    assert main(["--root", str(tmp_path), "cut-clips", "--session-id", "s1", "--video", str(video)]) == 2
    assert "ffmpeg not found" in capsys.readouterr().err


def test_prepare_review_writes_package(tmp_path):
    write_candidates(tmp_path, "s1", {
        "stream_duration": 100.0,
        "candidates": [{"start": 10.0, "end": 20.0}],
    })
    code = main(["--root", str(tmp_path), "prepare-review", "--session-id", "s1"])
    assert code == 0
    assert (processed_dir(tmp_path, "s1") / "review" / "review.json").exists()
