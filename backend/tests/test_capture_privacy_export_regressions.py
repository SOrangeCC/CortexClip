"""Capture erasure, cache freshness and migration of mock vision summaries."""

import json
import shutil
import sqlite3
import subprocess
from contextlib import closing
from zipfile import ZipFile

import pytest

from app import diagnostics
from app.api import jobs, privacy
from app.api.memory_pack import pack_path
from app.api.store import SessionReader
from app.capture.session_store import TimelineStore
from app.vlm.indexer import index_session
from app.vlm.local_vlm import ENDPOINT_ENV_VARS, MockVLMBackend, configured_vlm_backend
from test_capture_asr import FixtureVision

EPOCH = 1_796_440_000_000


@pytest.fixture
def reader(tmp_path):
    folder = tmp_path / "sessions" / "sample"
    (folder / "audio").mkdir(parents=True)
    (folder / "frames").mkdir()
    with TimelineStore.open(folder / "memory.db") as store:
        store.set_meta({"started_at_ms": EPOCH, "interval_ms": 3000, "segment_ms": 5000,
                        "ended_at_ms": EPOCH + 315_000})
        (folder / "frames" / "old.jpg").write_bytes(b"frame")
        store.log_event(timestamp_ms=EPOCH, frame_path="frames/old.jpg", window_title="old event")
    handle = SessionReader(folder / "memory.db")
    try:
        yield handle
    finally:
        handle.index.close()


def test_purge_boundary_with_unknown_chunk_duration(reader, tmp_path, monkeypatch):
    audio = reader.directory / "audio"
    before = audio / f"seg_000001_{EPOCH - 20_000}.mkv"
    boundary = audio / f"seg_000002_{EPOCH}.mkv"
    before.touch()
    boundary.touch()
    monkeypatch.setattr(privacy, "ffprobe_duration", lambda *args: None)
    result = privacy.delete_recent(reader, pack_path(tmp_path, reader.session_id), None, 5)
    assert result["since_ms"] == EPOCH + 15_000
    assert before.exists() and not boundary.exists()


@pytest.mark.skipif(not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="FFmpeg unavailable")
def test_purge_measures_mkv_even_after_recording_configuration_changes(reader, tmp_path):
    audio = reader.directory / "audio"
    boundary = audio / f"seg_000001_{EPOCH}.mkv"
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono",
                    "-t", "30", "-c:a", "pcm_s16le", str(boundary)], check=True, timeout=15)
    pack = pack_path(tmp_path, reader.session_id)
    privacy.delete_recent(reader, pack, 31_000, 5)
    assert boundary.exists()
    privacy.delete_recent(reader, pack, 15_000, 5)
    assert not boundary.exists()


@pytest.mark.parametrize("legacy", [False, True])
@pytest.mark.parametrize("replace_speech", [False, True])
def test_purge_invalidates_distant_summaries_using_deleted_speech(reader, tmp_path, legacy, replace_speech):
    if legacy:
        reader.db.execute("DROP TABLE asr_segments")
        reader.db.execute("CREATE TABLE asr_segments(start_ms INTEGER, finish_ms INTEGER, transcript TEXT)")
        reader.db.execute("INSERT INTO asr_segments VALUES (85000, 87000, 'recent speech')")
    else:
        reader.db.execute("INSERT INTO asr_segments(begin_ms, end_ms, text) VALUES (?, ?, ?)",
                          (EPOCH + 85_000, EPOCH + 87_000, "recent speech"))
    index_session(tmp_path, reader.session_id, FixtureVision(), asr_lookahead_ms=90_000)
    assert "recent speech" in reader.timeline()[0]["summary"]
    if replace_speech:
        reader.db.execute("DELETE FROM asr_segments")
    pack = pack_path(tmp_path, reader.session_id)
    pack.parent.mkdir(parents=True)
    pack.write_bytes(b"previous export")
    result = privacy.delete_recent(reader, pack, 60_000, 5)
    assert result["deleted_asr_segments"] == (0 if replace_speech else 1)
    assert not pack.exists()
    assert reader.stats()["events"] == 1
    assert not reader.db.execute("SELECT 1 FROM episodic_index").fetchone()
    assert "recent speech" not in reader.timeline()[0]["summary"]


def test_export_snapshot_changes_with_stars_and_external_reindex(reader, tmp_path):
    manager = jobs.Jobs(tmp_path)
    manager.ffmpeg = "no-such-ffmpeg"
    index_session(tmp_path, reader.session_id, FixtureVision())

    def export_event():
        assert manager.start_export(reader)["state"] == "exporting"
        manager.exports[reader.session_id]["thread"].join(5)
        ready = manager.export_status(reader.session_id, reader=reader)
        assert ready["state"] == "ready"
        with ZipFile(ready["path"]) as archive:
            return json.loads(archive.read("timeline.json"))[0]

    try:
        assert not export_event()["is_starred"]
        reader.star(1, True)
        assert export_event()["is_starred"]
        with closing(sqlite3.connect(reader.directory / "memory.db")) as db, db:
            db.execute("UPDATE episodic_index SET summary = 'new summary'")
        assert export_event()["summary"] == "new summary"
        assert manager.start_export(reader)["state"] == "ready"
    finally:
        manager.close()


def test_live_config_detects_api_key_without_model_or_endpoint(monkeypatch):
    for key in ("CORTEX_VLM_MODEL", "CORTEX_VLM_BACKEND", *ENDPOINT_ENV_VARS):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("CORTEX_VLM_API_KEY", " ")
    assert configured_vlm_backend() is None
    monkeypatch.setenv("CORTEX_VLM_API_KEY", "test-only")
    assert configured_vlm_backend() == "auto"


def test_mock_analysis_of_real_frame_shows_observed_title_only(reader, tmp_path):
    reader.db.execute("INSERT INTO asr_segments(begin_ms, end_ms, text, source) VALUES (?, ?, ?, ?)",
                      (EPOCH, EPOCH + 100, "test transcript", "fake"))
    index_session(tmp_path, reader.session_id, MockVLMBackend())
    row, = reader.timeline()
    assert row["summary"] == row["window_title"] == "old event"
    assert row["asr"] == [] and row["keywords"] == []


def test_live_config_with_only_a_model_replaces_old_mock_summaries(reader, tmp_path, monkeypatch):
    for key in ("CORTEX_VLM_BACKEND", "CORTEX_VLM_API_KEY", "CORTEX_ASR_MODEL", "CORTEX_ASR_BACKEND", *ENDPOINT_ENV_VARS):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("CORTEX_VLM_MODEL", "local-model")
    monkeypatch.setattr(diagnostics, "_missing_packages", lambda *args: [])
    assert diagnostics._vlm(False)["model"] == "local-model"
    index_session(tmp_path, reader.session_id, MockVLMBackend())

    class LocalModel(MockVLMBackend):
        name = "transformers"

    def configured_backend(*, backend, mock):
        assert backend == "auto" and not mock
        return LocalModel()

    monkeypatch.setattr(jobs, "create_vlm_backend", configured_backend)
    manager = jobs.Jobs(tmp_path)
    assert manager._index(reader.session_id)[2]["indexed"] == 1
    assert reader.db.execute("SELECT backend FROM episodic_index").fetchone()[0] == "transformers"
    assert manager._index(reader.session_id)[2]["indexed"] == 0
