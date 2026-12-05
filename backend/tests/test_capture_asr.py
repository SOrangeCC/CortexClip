import sqlite3
import wave
from contextlib import closing

from app.asr.backend import FakeASRBackend
from app.asr.capture_asr import run_asr_for_capture
from app.capture.session_store import TimelineStore
from app.cli.main import main
from app.vlm.indexer import index_session, read_episodic_index
from app.vlm.local_vlm import MockVLMBackend


def _write_wav(path):
    with wave.open(str(path), "wb") as wav:
        wav.setparams((1, 2, 16_000, 0, "NONE", "not compressed"))
        wav.writeframes(b"\x00\x00" * 16_000)


def test_capture_asr_cli_honours_config_and_reports_partial_failure(tmp_path, monkeypatch, capsys):
    import json
    from app.asr import capture_backends

    session = tmp_path / "sessions" / "s1"
    audio = session / "audio"
    audio.mkdir(parents=True)
    with TimelineStore.open(session / "memory.db"):
        pass
    _write_wav(audio / "seg_000001_1000.wav")
    (audio / "seg_000002_2000.wav").write_bytes(b"invalid WAV")

    names = []
    def make_backend(name, *args, **kwargs):
        names.append(name)
        return FakeASRBackend()

    monkeypatch.setattr(capture_backends, "create_capture_asr_backend", make_backend)
    monkeypatch.setenv("CORTEX_ASR_BACKEND", "openai")
    command = ["--root", str(tmp_path), "asr-session", "s1"]
    assert main(command) == 3
    first = json.loads(capsys.readouterr().out)
    assert first["processed"] == 1 and len(first["errors"]) == 1
    assert main([*command, "--backend", "fake"]) == 3
    retried = json.loads(capsys.readouterr().out)
    assert retried["skipped"] == 1 and len(retried["errors"]) == 1
    assert names == ["openai", "fake"]


def test_real_capture_backend_can_replace_old_fake_text(tmp_path):
    session = tmp_path / "sessions" / "s1"
    audio = session / "audio"
    audio.mkdir(parents=True)
    with TimelineStore.open(session / "memory.db"):
        pass
    _write_wav(audio / "seg_000001_1000.wav")
    assert run_asr_for_capture(tmp_path, "s1", FakeASRBackend()).processed == 1

    class SpeechBackend(FakeASRBackend):
        name = "whisper-cpu"

    assert run_asr_for_capture(tmp_path, "s1", SpeechBackend()).processed == 1
    assert run_asr_for_capture(tmp_path, "s1", SpeechBackend()).skipped == 1
    with closing(sqlite3.connect(session / "memory.db")) as db:
        assert db.execute("SELECT source FROM asr_segments").fetchall() == [("whisper-cpu",)]


def test_capture_asr_path_clock_retry_and_fusion(tmp_path, capsys):
    session = tmp_path / "sessions" / "test"
    audio = session / "audio"
    audio.mkdir(parents=True)
    frame = session / "frames" / "shot.jpg"
    frame.parent.mkdir()
    frame.write_bytes(b"mock does not read the frame")
    origin = 1_796_440_000_000
    stored = r"audio\part.wav"
    _write_wav(audio / "part.wav")
    with TimelineStore.open(session / "memory.db") as store:
        store.set_meta({"started_at_ms": origin - 300_000, "status": "stopped"})
        store.log_event(timestamp_ms=origin + 500, frame_path="frames/shot.jpg",
                        window_title="CUDA Error", audio_segment_path=stored, audio_offset_ms=500)

    assert main(["--root", str(tmp_path), "asr-session", "test", "--backend", "fake"]) == 0
    assert '"segments_written": 1' in capsys.readouterr().out
    result = run_asr_for_capture(tmp_path, "test", FakeASRBackend())
    assert (result.skipped, result.segments_written) == (1, 0)
    result = run_asr_for_capture(tmp_path, "test", FakeASRBackend(), force=True)
    assert result.segments_written == 1
    with closing(sqlite3.connect(session / "memory.db")) as db:
        rows = db.execute("SELECT audio_segment_path, begin_ms, end_ms, source FROM asr_segments").fetchall()
    assert rows == [(stored, origin, origin + 1000, "fake")]

    result = index_session(tmp_path, "test", MockVLMBackend())
    assert (result.indexed, result.asr_segments_used) == (1, 1)
    row, = read_episodic_index(tmp_path, "test")
    assert "[fake" in row["asr_text"]
    assert row["salience_hint"] >= 0.85
