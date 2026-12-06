import sqlite3
import wave
from contextlib import closing

from app.asr.backend import FakeASRBackend
from app.asr.capture_asr import run_asr_for_capture
from app.capture.session_store import TimelineStore
from app.cli.main import main
from app.vlm.indexer import index_session, read_episodic_index
from app.vlm.local_vlm import MockVLMBackend


class FixtureTranscriber(FakeASRBackend):
    """Stand-in for a configured transcriber in read-side API tests."""
    name = "fixture-asr"


class FixtureVision(MockVLMBackend):
    """Stand-in for an indexed vision provider in read-side API tests."""
    name = "fixture-vision"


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


def test_gemini_chat_asr_reuses_vlm_env_retries_and_writes_segments(tmp_path, monkeypatch):
    import io
    import json
    import urllib.error
    import urllib.request
    from app.asr.capture_backends import create_capture_asr_backend

    session = tmp_path / "sessions" / "gemini-asr"
    audio = session / "audio"
    audio.mkdir(parents=True)
    with TimelineStore.open(session / "memory.db"):
        pass
    _write_wav(audio / "seg_000001_1000.wav")

    monkeypatch.setenv("CORTEX_VLM_BASE_URL", "https://api.openai-next.com")
    monkeypatch.setenv("CORTEX_VLM_API_KEY", "test-fake-key")
    monkeypatch.setenv("CORTEX_VLM_MODEL", "gemini-4-hydrogen")
    monkeypatch.setenv("CORTEX_ASR_BACKEND", "gemini")

    attempts = []

    class _FakeResp:
        def __init__(self, body: bytes):
            self._body = body

        def read(self) -> bytes:
            return self._body

        def close(self) -> None:
            pass

    def fake_urlopen(request, timeout=None):
        attempts.append({
            "url": request.full_url,
            "auth": request.get_header("Authorization"),
            "payload": json.loads(request.data.decode("utf-8")),
        })
        if len(attempts) == 1:
            raise urllib.error.HTTPError(
                request.full_url,
                429,
                "Too Many Requests",
                {"Retry-After": "0"},
                io.BytesIO(b"rate limited"),
            )
        content = (
            "```json\n"
            '{"language":"zh","segments":[{"start":0.1,"end":0.9,"text":"测试语音转写"}]}\n'
            "```"
        )
        return _FakeResp(json.dumps({
            "choices": [{"message": {"content": content}}],
        }).encode("utf-8"))

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    backend = create_capture_asr_backend("gemini", tmp_path, "gemini-asr")
    backend._sleep = lambda _s: None

    result = run_asr_for_capture(tmp_path, "gemini-asr", backend)
    assert result.processed == 1
    assert result.segments_written == 1
    assert len(attempts) == 2
    assert attempts[0]["url"] == "https://api.openai-next.com/v1/chat/completions"
    assert attempts[0]["auth"] == "Bearer test-fake-key"
    assert attempts[0]["payload"]["model"] == "gemini-4-hydrogen"
    parts = attempts[0]["payload"]["messages"][0]["content"]
    assert any(
        p.get("type") == "image_url" and p["image_url"]["url"].startswith("data:audio/wav;base64,")
        for p in parts
    )

    with closing(sqlite3.connect(session / "memory.db")) as db:
        rows = db.execute("SELECT begin_ms, end_ms, text, language, source FROM asr_segments").fetchall()
    assert rows == [(1100, 1900, "测试语音转写", "zh", "gemini-chat-asr")]


def test_gemini_chat_asr_handles_silence_and_plain_text_fallback():
    from app.asr.capture_backends import _parse_chat_transcription

    assert _parse_chat_transcription('{"language":"","segments":[]}', 2.0) == {
        "language": None,
        "segments": [],
    }
    assert _parse_chat_transcription("[silence]", 2.0) == {
        "language": None,
        "segments": [],
    }
    assert _parse_chat_transcription("Hello world from audio", 1.5) == {
        "language": None,
        "segments": [{"begin_ms": 0, "end_ms": 1500, "text": "Hello world from audio"}],
    }


def test_configured_capture_asr_backend_respects_disabled_values(monkeypatch):
    from app.asr.capture_backends import configured_capture_asr_backend

    monkeypatch.delenv("CORTEX_ASR_MODEL", raising=False)
    monkeypatch.delenv("CORTEX_ASR_BACKEND", raising=False)
    assert configured_capture_asr_backend() is None

    monkeypatch.setenv("CORTEX_ASR_MODEL", "/tmp/model.bin")
    for disabled in ("off", "NONE", "false", "0", "disabled", "  "):
        monkeypatch.setenv("CORTEX_ASR_BACKEND", disabled)
        assert configured_capture_asr_backend() is None

    monkeypatch.delenv("CORTEX_ASR_BACKEND", raising=False)
    assert configured_capture_asr_backend() == "whisper"


def test_jobs_index_asr_is_optional_and_off_by_default(tmp_path, monkeypatch):
    from app.api.jobs import Jobs

    session_dir = tmp_path / "sessions" / "opt-asr"
    (session_dir / "frames").mkdir(parents=True)
    (session_dir / "audio").mkdir(parents=True)
    frame = session_dir / "frames" / "f1.jpg"
    frame.write_bytes(b"mock does not read frame")
    _write_wav(session_dir / "audio" / "seg_000001_1000.wav")
    with TimelineStore.open(session_dir / "memory.db") as store:
        store.set_meta({"started_at_ms": 1000, "status": "stopped"})
        store.log_event(timestamp_ms=1500, frame_path="frames/f1.jpg", window_title="Editor")

    monkeypatch.setenv("CORTEX_VLM_BACKEND", "mock")
    monkeypatch.setenv("CORTEX_ASR_BACKEND", "fake")

    job_runner = Jobs(tmp_path)
    asr_off, warnings_off, indexed_off = job_runner._index("opt-asr")
    assert asr_off is None
    assert warnings_off
    assert indexed_off is None

    called_backends = []
    session_on = tmp_path / "sessions" / "opt-asr-on"
    (session_on / "frames").mkdir(parents=True)
    (session_on / "audio").mkdir(parents=True)
    (session_on / "frames" / "f1.jpg").write_bytes(b"mock does not read frame")
    _write_wav(session_on / "audio" / "seg_000001_1000.wav")
    with TimelineStore.open(session_on / "memory.db") as store:
        store.set_meta({"started_at_ms": 1000, "status": "stopped"})
        store.log_event(
            timestamp_ms=1500,
            frame_path="frames/f1.jpg",
            window_title="Editor",
            audio_segment_path="audio/seg_000001_1000.wav",
            audio_offset_ms=500,
        )

    monkeypatch.delenv("CORTEX_ASR_BACKEND", raising=False)
    monkeypatch.delenv("CORTEX_ASR_MODEL", raising=False)
    monkeypatch.setenv("CORTEX_VLM_BACKEND", "openai")
    monkeypatch.setenv("CORTEX_VLM_BASE_URL", "https://api.openai-next.com")
    monkeypatch.setenv("CORTEX_VLM_API_KEY", "test-fake-key")

    from app.api import jobs as jobs_mod
    monkeypatch.setattr(jobs_mod, "create_vlm_backend", lambda **_kw: FixtureVision())

    def fake_create_asr(name, root, session_id, **kwargs):
        called_backends.append(name)
        return FixtureTranscriber()

    monkeypatch.setattr(jobs_mod, "create_capture_asr_backend", fake_create_asr)
    asr_on, warnings_on, indexed_on = job_runner._index("opt-asr-on", enable_asr=True)
    assert called_backends == ["gemini"]
    assert asr_on is not None and asr_on["processed"] == 1
    assert warnings_on == []
    assert indexed_on["asr_segments_used"] == 1
