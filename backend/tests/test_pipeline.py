"""Pipeline runner and run document (offline, no Qt)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.candidates import write_candidates
from app.pipeline import (
    EXIT_OK,
    EXIT_PREREQUISITE,
    STAGE_NAMES,
    last_run,
    pipeline_status_path,
    read_state,
    resolve_range,
    run_pipeline,
)
from app.storage.paths import processed_dir


def _candidates(root: Path) -> None:
    write_candidates(root, "s1", {
        "stream_duration": 200.0,
        "candidates": [{"start": 10.0, "end": 20.0, "rank": 1, "score": 0.8}],
    })


def test_stage_order_and_range_resolution():
    assert STAGE_NAMES == ("asr-ranges", "asr-audio", "asr-transcribe", "cut-clips")
    assert resolve_range(None, None) == (0, 3)
    assert resolve_range("asr-audio", "asr-transcribe") == (1, 2)
    with pytest.raises(ValueError):
        resolve_range("cut-clips", "asr-ranges")
    with pytest.raises(ValueError):
        resolve_range("nope", None)


def test_dry_run_plans_without_writing(tmp_path):
    _candidates(tmp_path)
    result = run_pipeline(tmp_path, "s1", dry_run=True)
    assert result["status"] == "dry_run"
    assert result["exit_code"] == EXIT_PREREQUISITE
    assert [stage["status"] for stage in result["stages"]][:2] == ["skipped", "blocked"]
    assert not pipeline_status_path(tmp_path, "s1").exists()


def test_missing_candidates_blocks_first_stage(tmp_path):
    result = run_pipeline(tmp_path, "missing")
    assert result["status"] == "blocked"
    assert result["exit_code"] == EXIT_PREREQUISITE
    assert result["stages"][0]["reason"] == "missing_candidates"
    assert result["stages"][1]["status"] == "skipped"


def test_dry_run_uses_ranges_planned_in_this_run(tmp_path):
    video = tmp_path / "source.mp4"
    video.touch()
    _candidates(tmp_path)
    result = run_pipeline(tmp_path, "s1", video=video, dry_run=True)
    assert result["exit_code"] == EXIT_OK
    assert all(stage["reason"] == "dry_run" for stage in result["stages"])
    assert not (processed_dir(tmp_path, "s1") / "asr_ranges.json").exists()
    partial = run_pipeline(tmp_path, "s1", video=video, from_stage="asr-audio", dry_run=True)
    assert partial["stages"][0]["reason"] == "missing_asr_ranges"


def test_ranges_and_transcribe_with_fake_backend(tmp_path):
    _candidates(tmp_path)
    first = run_pipeline(tmp_path, "s1", from_stage="asr-ranges", to_stage="asr-ranges")
    assert first["status"] == "ok"
    assert first["stages"][0]["summary"]["ranges"] == 1
    assert (processed_dir(tmp_path, "s1") / "asr_ranges.json").exists()

    second = run_pipeline(tmp_path, "s1", from_stage="asr-transcribe",
                          to_stage="asr-transcribe")
    assert second["status"] == "ok"
    assert second["stages"][0]["summary"]["transcribed"] == 1
    assert (processed_dir(tmp_path, "s1") / "transcripts.jsonl").exists()

    state = read_state(pipeline_status_path(tmp_path, "s1"))
    assert state["status"] == "ok"
    assert state["session_id"] == "s1"
    assert last_run(tmp_path, "s1")["exit_code"] == EXIT_OK


def test_status_file_is_valid_json(tmp_path):
    _candidates(tmp_path)
    run_pipeline(tmp_path, "s1", from_stage="asr-ranges", to_stage="asr-ranges")
    payload = json.loads(pipeline_status_path(tmp_path, "s1").read_text(encoding="utf-8"))
    assert payload["pipeline_version"] == 1
    assert payload["request"]["timebase"]["policy"] == "no_silent_offset"
