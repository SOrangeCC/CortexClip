"""Export planning and interchange generation (offline)."""

from __future__ import annotations

import json
from pathlib import Path

from app.candidates import write_candidates
from app.export import build_clip_specs, generate_fcpxml, generate_otio, generate_srt
from app.review import prepare_review, set_decision, save
from app.session.manifest import MANIFEST_NAME, Segment, SessionManifest
from app.storage.paths import processed_dir


def _session(tmp_path: Path):
    root = tmp_path
    media = root / "media.mp4"
    media.write_bytes(b"placeholder")
    processed = processed_dir(root, "s1")
    processed.mkdir(parents=True)
    manifest = SessionManifest(
        path=processed / MANIFEST_NAME,
        session_id="s1",
        source_label="Camera",
        segments=[Segment(index=1, path=str(media), duration_seconds=100.0,
                          status="complete", session_start=0.0, session_end=100.0)],
    )
    manifest.save()
    write_candidates(root, "s1", {
        "stream_duration": 100.0,
        "candidates": [{"start": 10.0, "end": 20.0, "rank": 1, "score": 0.9}],
    })
    transcript = processed / "transcripts.jsonl"
    transcript.write_text(
        json.dumps({"start": 12.0, "end": 18.0, "text": "hello"}) + "\n",
        encoding="utf-8",
    )
    package = prepare_review(
        processed / "candidates.json", processed / "review",
        transcripts_path=transcript, source_duration=100.0,
    )
    set_decision(package, package.items[0].candidate_id, status="selected", priority=1)
    save(package)
    return root, processed, package, manifest.path


def test_build_clip_specs_maps_session_time_to_media(tmp_path):
    root, processed, package, manifest_path = _session(tmp_path)
    specs = build_clip_specs(package, manifest_path, processed / "clips")
    assert len(specs) == 1
    spec = specs[0]
    assert spec.name == "clip_001"
    assert spec.output_path.name == "clip_001.mp4"
    assert spec.sources[0][0].name == "media.mp4"
    assert spec.sources[0][1:] == (10.0, 20.0)


def test_generate_srt_uses_review_transcript(tmp_path):
    root, processed, package, manifest_path = _session(tmp_path)
    out_dir = processed / "clips"
    out_dir.mkdir()
    files = generate_srt(package, manifest_path, out_dir)
    assert "clip_001" in files
    text = files["clip_001"].read_text(encoding="utf-8")
    assert "hello" in text
    assert "00:00:02,000" in text


def test_generate_fcpxml_and_otio(tmp_path):
    root, processed, package, manifest_path = _session(tmp_path)
    fcpxml = generate_fcpxml(package, manifest_path, processed / "export.fcpxml")
    otio = generate_otio(package, manifest_path, processed / "export.otio")
    assert fcpxml.exists() and otio.exists()
    assert "fcpxml" in fcpxml.read_text(encoding="utf-8")
    doc = json.loads(otio.read_text(encoding="utf-8"))
    assert doc["OTIO_SCHEMA"] == "Timeline.1"


def test_build_clip_specs_splits_at_segment_gap(tmp_path):
    processed = processed_dir(tmp_path, "s1")
    processed.mkdir(parents=True)
    first = tmp_path / "a.mp4"
    second = tmp_path / "b.mp4"
    first.write_bytes(b"a")
    second.write_bytes(b"b")
    SessionManifest(
        path=processed / MANIFEST_NAME,
        session_id="s1",
        segments=[
            Segment(index=1, path=str(first), duration_seconds=10.0,
                    session_start=0.0, session_end=10.0),
            Segment(index=2, path=str(second), duration_seconds=10.0,
                    session_start=20.0, session_end=30.0),
        ],
    ).save()
    write_candidates(tmp_path, "s1", {
        "stream_duration": 30.0,
        "candidates": [{"start": 5.0, "end": 25.0, "rank": 1}],
    })
    package = prepare_review(processed / "candidates.json", processed / "review",
                             source_duration=30.0)
    set_decision(package, package.items[0].candidate_id, status="selected", priority=1)
    specs = build_clip_specs(package, processed / MANIFEST_NAME, processed / "clips")
    assert len(specs) == 1
    assert [(path.name, start, end) for path, start, end in specs[0].sources] == [
        ("a.mp4", 5.0, 10.0),
        ("b.mp4", 0.0, 5.0),
    ]
    transcript = processed / "transcripts.jsonl"
    transcript.write_text("\n".join(json.dumps(row) for row in [
        {"start": 12, "end": 14, "text": "in the gap"},
        {"start": 21, "end": 24, "text": "second segment"},
    ]), encoding="utf-8")
    package.doc["source"]["transcripts"] = str(transcript)
    sidecars = generate_srt(package, processed / MANIFEST_NAME, processed / "clips")
    assert sidecars["clip_001"].read_text(encoding="utf-8").strip() == (
        "1\n00:00:06,000 --> 00:00:09,000\nsecond segment"
    )
