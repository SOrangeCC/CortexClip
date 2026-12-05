"""Clip planning and extraction bookkeeping (no real FFmpeg)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.clips import ClipPlan, clip_filename, plan_clips, run_clips
from app.clips import pipeline as clip_pipeline
from app.clips.manifest import clips_manifest_path, read_manifest
from app.storage.paths import processed_dir


def _candidate(start: float, end: float, rank: int, score: float = 1.0) -> dict:
    return {"start": start, "end": end, "rank": rank, "score": score}


def test_plan_pads_and_clamps_to_source():
    plans = plan_clips([_candidate(1.0, 5.0, 1)], 100.0, pre_roll=2.0, post_roll=2.0)
    assert len(plans) == 1
    plan = plans[0]
    assert isinstance(plan, ClipPlan)
    assert plan.clip_start == 0.0
    assert plan.clip_end == 7.0
    assert plan.status == "planned"


def test_plan_records_invalid_and_duplicate_windows():
    plans = plan_clips(
        [_candidate(10.0, 20.0, 1), _candidate(10.0, 20.0, 2),
         _candidate(200.0, 210.0, 3)],
        100.0,
        pre_roll=0.0, post_roll=0.0,
    )
    assert [p.status for p in plans] == ["planned", "duplicate", "error"]
    assert plans[1].error == "duplicate_window"
    assert plans[2].error == "starts_after_end"


def test_plan_honours_max_clips_and_min_duration():
    plans = plan_clips(
        [_candidate(0.0, 1.0, 1), _candidate(10.0, 20.0, 2), _candidate(30.0, 40.0, 3)],
        100.0, pre_roll=0.0, post_roll=0.0, max_clips=2, min_duration=2.0,
    )
    assert [p.status for p in plans] == ["error", "planned", "planned"]
    assert plans[0].error == "too_short"


def test_clip_filename_is_deterministic():
    assert clip_filename(2, 10.7, 20.9) == "r02_s000010_e000020.mp4"


def test_run_clips_writes_manifest_without_ffmpeg(tmp_path, monkeypatch):
    root = tmp_path
    video = root / "video.mp4"
    video.write_bytes(b"not real media")
    payload = {"stream_duration": 60.0,
               "candidates": [_candidate(10.0, 20.0, 1, 0.8)]}
    processed_dir(root, "s1").mkdir(parents=True)
    (processed_dir(root, "s1") / "candidates.json").write_text(
        json.dumps(payload), encoding="utf-8")

    monkeypatch.setattr(clip_pipeline, "ffmpeg_available", lambda: True)
    monkeypatch.setattr(clip_pipeline, "ffprobe_duration", lambda path: 60.0)

    def fake_extract(source, start, end, out_path, mode="copy", ffmpeg="ffmpeg"):
        Path(out_path).write_bytes(b"clip")

    monkeypatch.setattr(clip_pipeline, "extract_clip", fake_extract)

    summary = run_clips(root, "s1", video, pre_roll=0.0, post_roll=0.0)
    assert summary["clip_count"] == 1
    assert summary["done"] == 1
    assert summary["failed"] == 0
    manifest = read_manifest(clips_manifest_path(root, "s1"))
    assert manifest["session_id"] == "s1"
    assert manifest["clips"][0]["actual_duration"] == 60.0
    assert manifest["meta"]["duration_source"] == "ffprobe"


def test_run_clips_missing_candidates_raises(tmp_path):
    video = tmp_path / "video.mp4"
    video.write_bytes(b"x")
    with pytest.raises(FileNotFoundError):
        run_clips(tmp_path, "missing", video)
