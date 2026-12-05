"""Qt-free GUI core: project discovery and review facade."""

from __future__ import annotations

from pathlib import Path

from app.candidates import write_candidates
from app.gui.core.project import Project
from app.gui.core.review_store import (
    load_review,
    review_path,
    save_review,
    selected_windows,
)
from app.gui.core.session import discover_session_ids, load_session
from app.review import prepare_review, set_decision
from app.session.manifest import MANIFEST_NAME, Segment, SessionManifest
from app.storage.paths import processed_dir


def _session(tmp_path: Path) -> Path:
    processed = processed_dir(tmp_path, "s1")
    processed.mkdir(parents=True)
    media = tmp_path / "media.mp4"
    media.write_bytes(b"placeholder")
    SessionManifest(
        path=processed / MANIFEST_NAME,
        session_id="s1",
        segments=[Segment(index=1, path=str(media), duration_seconds=30.0,
                          session_start=0.0, session_end=30.0)],
    ).save()
    write_candidates(tmp_path, "s1", {
        "stream_duration": 30.0,
        "candidates": [{"start": 5.0, "end": 10.0, "rank": 1}],
    })
    return processed


def test_project_discovers_and_loads_session(tmp_path):
    _session(tmp_path)
    project = Project.open(tmp_path)
    assert [snapshot.session_id for snapshot in project.sessions] == ["s1"]
    snapshot = project.session("s1")
    assert snapshot is not None
    assert snapshot.candidate_count == 1
    assert snapshot.duration == 30.0
    assert snapshot.source_video == tmp_path / "media.mp4"
    assert snapshot.errors == []


def test_discover_ignores_missing_processed_root(tmp_path):
    assert discover_session_ids(tmp_path) == []


def test_project_settings_round_trip(tmp_path):
    project = Project.open(tmp_path)
    project.settings.set("general", "ui_language", "zh_CN")
    project.save_settings()
    reopened = Project.open(tmp_path)
    assert reopened.settings.get("general", "ui_language") == "zh_CN"


def test_review_facade_prepares_and_saves(tmp_path):
    processed = _session(tmp_path)
    package = prepare_review(processed / "candidates.json", processed / "review",
                             source_duration=30.0)
    set_decision(package, package.items[0].candidate_id, status="selected", priority=1)
    save_review(package)
    path = review_path(tmp_path, "s1")
    assert path.exists()
    assert Project.open(tmp_path).session("s1").review_path == path
    loaded = load_review(path)
    assert len(selected_windows(loaded)) == 1


def test_snapshot_survives_broken_manifest(tmp_path):
    processed = processed_dir(tmp_path, "bad")
    processed.mkdir(parents=True)
    (processed / MANIFEST_NAME).write_text("{not json", encoding="utf-8")
    snapshot = load_session(tmp_path, "bad")
    assert snapshot.manifest is None
    assert snapshot.errors and "manifest" in snapshot.errors[0]
