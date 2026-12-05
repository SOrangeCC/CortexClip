"""Decode the exported clip to check audio across capture chunk boundaries."""

import math
import shutil
import struct
import subprocess
import wave
from zipfile import ZipFile

import pytest
from PIL import Image

from app.api.memory_pack import export_memory_pack
from app.api.store import SessionReader
from app.capture.session_store import TimelineStore


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not available")
def test_export_keeps_chunk_audio_and_real_gaps(tmp_path):
    directory = tmp_path / "sessions" / "sample"
    origin = 1_796_440_000_000
    (directory / "audio").mkdir(parents=True)
    (directory / "frames").mkdir()
    Image.new("RGB", (64, 64), "white").save(directory / "frames" / "sample.jpg")
    tone = b"".join(struct.pack("<h", round(12_000 * math.sin(2 * math.pi * 440 * i / 8000)))
                    for i in range(8000))
    for index, second in enumerate((0, 5, 11)):
        with wave.open(str(directory / "audio" / f"seg_{index:06d}_{origin + second * 1000}.wav"), "wb") as wav:
            wav.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
            wav.writeframes(tone * 5)
    with TimelineStore.open(directory / "memory.db") as store:
        store.set_meta({"started_at_ms": origin, "interval_ms": 3000})
        store.log_event(timestamp_ms=origin + 4000, frame_path="frames/sample.jpg")
        store.log_event(timestamp_ms=origin + 15_000, is_duplicate=True)

    reader = SessionReader(directory / "memory.db")
    try:
        result = export_memory_pack(tmp_path, reader, ffmpeg="ffmpeg")
    finally:
        reader.index.close()
    assert result["warning"] == ""
    with ZipFile(result["path"]) as archive:
        clip = tmp_path / "clip.mp4"
        clip.write_bytes(archive.read("clips/event-1.mp4"))
    decoded = subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-i", str(clip), "-vn", "-ac", "1",
         "-ar", "8000", "-f", "s16le", "pipe:1"], capture_output=True, check=True, timeout=30,
    ).stdout

    def peak(second):
        offset = round(second * 8000) * 2
        return max(abs(sample) for sample, in struct.iter_unpack("<h", decoded[offset:offset + 1600]))

    assert peak(0.5) > 1000  # remaining audio from chunk one
    assert peak(3) > 1000    # chunk two
    assert peak(6.5) < 30    # no recording between seconds 10 and 11
    assert peak(9) > 1000    # chunk three
