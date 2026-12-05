"""Regression tests for regenerating reviewed candidates and indexed ASR ranges."""

import wave

from app.asr import audio, run_asr, transcript
from app.asr.backend import FakeASRBackend
from app.asr.reference_backend import ReferenceWavBackend
from app.asr.ranges import ASRRange
from app.candidates import write_candidates
from app.review import prepare_review, save, set_decision, set_window


def test_prepare_preserves_decisions_while_refreshing_machine_fields(tmp_path):
    def candidates(rank):
        return write_candidates(tmp_path, "s", {"candidates": [{"start": 1, "end": 5, "rank": rank}]})

    path = candidates(2)
    folder = path.parent / "review"
    package = prepare_review(path, folder)
    item = package.items[0]
    set_decision(package, item.candidate_id, status="selected", priority=1, notes="trim the intro")
    set_window(package, item.candidate_id, 2, 4)
    save(package)
    fresh = prepare_review(candidates(1), folder)
    assert fresh.items[0].machine_rank == 1
    assert fresh.items[0].to_item() == item.to_item()
    assert "trim the intro" in (folder / "review.md").read_text(encoding="utf-8")
    set_decision(package, item.candidate_id, notes="later edit")
    save(package)
    assert package.items[0].machine_rank == 1


def test_asr_refreshes_changed_inputs_and_drops_obsolete_ranges(tmp_path):
    def candidates(*windows):
        write_candidates(tmp_path, "s", {"candidates": [{"start": a, "end": b} for a, b in windows]})

    def transcribe(backend, source):
        return run_asr(tmp_path, "s", backend, 0, 0, audio_source=source)

    candidates((10, 20), (30, 40))
    assert transcribe(FakeASRBackend(), "source1").transcribed == 2
    candidates((60, 70))
    assert transcribe(FakeASRBackend(), "source1").transcribed == 1
    assert not transcript.raw_path(tmp_path, "s", "r0001").exists()
    rows = transcript.read_transcripts(tmp_path, "s")
    assert [(row["start"], row["end"]) for row in rows] == [(60, 70)]
    assert transcribe(FakeASRBackend(), "source2").transcribed == 1
    assert transcript.read_raw(tmp_path, "s", "r0000")["source"] == "source2"

    class OtherBackend(FakeASRBackend):
        name = "other"

    assert transcribe(OtherBackend(), "source2").transcribed == 1
    assert transcribe(OtherBackend(), "source2").skipped_done == 1
    candidates()
    assert transcribe(OtherBackend(), "source2").transcript_segments == 0
    assert transcript.read_status(tmp_path, "s") == {}


def test_extracted_wav_requires_matching_range_and_source(tmp_path):
    def write_wav(r, path):
        path.parent.mkdir(parents=True, exist_ok=True)
        with wave.open(str(path), "wb") as output:
            output.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
            output.writeframes(b"\0\0" * 1600)

    def span(start):
        write_candidates(tmp_path, "s", {"candidates": [{"start": start, "end": start + 1}]})
        transcript.write_ranges(tmp_path, "s", [ASRRange("r0000", start, start + 1)], {})

    def extract(video):
        return audio.run_extract_audio(tmp_path, "s", str(video), extractor=write_wav)

    video = tmp_path / "source.mp4"
    video.write_bytes(b"first")
    span(10)
    assert extract(video).extracted == 1
    span(60)
    reference = ReferenceWavBackend(tmp_path, "s")
    stale = run_asr(tmp_path, "s", reference, 0, 0, audio_source=str(video))
    assert stale.failed == 1 and "rerun extract-asr-audio" in stale.errors[0]
    assert extract(video).extracted == 1
    assert run_asr(tmp_path, "s", reference, 0, 0, audio_source=str(video)).transcribed == 1
    video.write_bytes(b"replacement")
    assert extract(video).extracted == 1
    assert extract(video).skipped_done == 1


def test_unidentified_legacy_raw_does_not_override_new_audio(tmp_path):
    write_candidates(tmp_path, "s", {"candidates": [{"start": 60, "end": 70}]})
    transcript.write_status(tmp_path, "s", {"r0000": {"status": "done", "backend": "fake"}})
    transcript.write_raw(tmp_path, "s", "r0000", {"segments": [], "source": "old"})
    transcript.append_transcript(tmp_path, "s", {"range_id": "r0000", "index": 0,
                                                "start": 10, "end": 20, "text": "old"})
    result = run_asr(tmp_path, "s", FakeASRBackend(), 0, 0, audio_source="new")
    assert result.transcribed == 1
    assert transcript.read_raw(tmp_path, "s", "r0000")["source"] == "new"
    assert transcript.read_transcripts(tmp_path, "s")[0]["start"] == 60
