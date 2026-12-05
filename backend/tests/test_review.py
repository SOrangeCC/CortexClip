"""Review package: machine evidence, human decisions, persistence (offline)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.candidates import write_candidates
from app.review import (
    REVIEWED_JSON_NAME,
    ReviewError,
    apply_review,
    effective_windows,
    open_package,
    prepare_review,
    save,
    set_decision,
    set_window,
)
from app.storage.paths import processed_dir


def _prepare(tmp_path: Path, transcripts: bool = False):
    root = tmp_path
    write_candidates(root, "s1", {
        "stream_duration": 100.0,
        "candidates": [
            {"start": 10.0, "end": 20.0, "rank": 1, "score": 0.9},
            {"start": 40.0, "end": 50.0, "rank": 2, "score": 0.5},
        ],
    })
    transcript_path = None
    if transcripts:
        transcript_path = processed_dir(root, "s1") / "transcripts.jsonl"
        transcript_path.write_text(
            json.dumps({"start": 12.0, "end": 18.0, "text": "hello"}) + "\n",
            encoding="utf-8",
        )
    out = processed_dir(root, "s1") / "review"
    package = prepare_review(
        processed_dir(root, "s1") / "candidates.json", out,
        transcripts_path=transcript_path, source_duration=100.0,
    )
    return package


def test_prepare_review_writes_json_and_markdown(tmp_path):
    package = _prepare(tmp_path)
    assert package.path.name == "review.json"
    assert package.path.exists()
    assert (package.path.parent / "review.md").exists()
    assert len(package.items) == 2
    assert package.items[0].candidate_id == "10.000-20.000"


def test_decisions_and_effective_windows(tmp_path):
    package = _prepare(tmp_path)
    first = package.items[0].candidate_id
    set_decision(package, first, status="selected", priority=1)
    assert len(package.selected()) == 1
    set_window(package, first, 12.0, 18.0)
    windows = effective_windows(package)
    assert len(windows) == 1
    assert windows[0]["start"] == 12.0
    assert windows[0]["end"] == 18.0
    assert windows[0]["interval_source"] == "human_adjusted"


def test_apply_review_requires_priority(tmp_path):
    package = _prepare(tmp_path)
    set_decision(package, package.items[0].candidate_id, status="selected")
    with pytest.raises(ReviewError):
        apply_review(package)


def test_apply_review_writes_selected_windows(tmp_path):
    package = _prepare(tmp_path)
    first = package.items[0].candidate_id
    set_decision(package, first, status="selected", priority=2)
    payload = apply_review(package)
    assert payload["summary"]["selected"] == 1
    out = package.path.parent / REVIEWED_JSON_NAME
    assert out.exists()
    assert json.loads(out.read_text(encoding="utf-8"))["items"][0]["start"] == 10.0


def test_save_and_reopen_preserves_decisions(tmp_path):
    package = _prepare(tmp_path)
    first = package.items[0].candidate_id
    set_decision(package, first, status="maybe", priority=3, notes="check")
    save(package)
    reopened = open_package(package.path)
    item = reopened.get(first)
    assert item is not None
    assert item.status == "maybe"
    assert item.priority == 3
    assert item.notes == "check"


def test_prepare_review_records_transcript_source(tmp_path):
    package = _prepare(tmp_path, transcripts=True)
    assert package.doc["source"]["transcripts"].endswith("transcripts.jsonl")
    assert package.items[0].transcript is not None
