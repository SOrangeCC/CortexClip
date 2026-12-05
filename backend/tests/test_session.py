"""Session manifest and canonical timeline (offline)."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.session.manifest import (
    MANIFEST_NAME,
    SESSION_TIME_BASE,
    Segment,
    SessionManifest,
    load_manifest,
    new_manifest,
)
from app.session.timeline import (
    OFFSET_POLICY,
    SessionTimeline,
    timeline_of,
)


def _manifest(tmp_path: Path) -> SessionManifest:
    return SessionManifest(
        path=tmp_path / MANIFEST_NAME,
        session_id="s1",
        source_id="local",
        source_label="Camera",
        segments=[
            Segment(index=1, path=str(tmp_path / "a.mp4"), duration_seconds=10.0,
                    status="complete", session_start=0.0, session_end=10.0),
            Segment(index=2, path=str(tmp_path / "b.mp4"), duration_seconds=5.0,
                    status="complete", session_start=10.0, session_end=15.0),
        ],
    )


def test_manifest_round_trip(tmp_path):
    manifest = _manifest(tmp_path)
    manifest.save()
    loaded = load_manifest(tmp_path / MANIFEST_NAME)
    assert loaded.session_id == "s1"
    assert loaded.source_label == "Camera"
    assert [row.index for row in loaded.segments] == [1, 2]
    assert loaded.to_dict()["session_time_base"] == SESSION_TIME_BASE


def test_manifest_requires_segments_list(tmp_path):
    path = tmp_path / MANIFEST_NAME
    path.write_text('{"session_id": "s1"}', encoding="utf-8")
    with pytest.raises(ValueError):
        load_manifest(path)


def test_new_manifest_starts_recording(tmp_path):
    manifest = new_manifest(tmp_path, source_id="local", session_id="s2")
    assert manifest.status == "recording"
    assert manifest.path.name == MANIFEST_NAME


def test_timeline_stacks_segments_and_maps_boundaries(tmp_path):
    timeline = timeline_of(_manifest(tmp_path))
    assert isinstance(timeline, SessionTimeline)
    assert timeline.recorded_seconds == 15.0
    assert timeline.window(1).start == 0.0
    assert timeline.window(2).end == 15.0
    assert timeline.session_time_to_video_position(9.5) == (1, 9.5)
    assert timeline.session_time_to_video_position(10.0) == (2, 0.0)
    assert timeline.session_time_to_video_position(15.0) == (2, 5.0)


def test_timeline_reports_gaps_and_never_slides(tmp_path):
    manifest = _manifest(tmp_path)
    manifest.segments.append(Segment(
        index=3, path=str(tmp_path / "c.mp4"), duration_seconds=5.0,
        session_start=20.0, session_end=25.0,
    ))
    timeline = timeline_of(manifest)
    assert timeline.uncovered() == [(15.0, 20.0)]
    assert timeline.session_time_to_video_position(17.0) is None
    assert OFFSET_POLICY == "no_silent_offset"
