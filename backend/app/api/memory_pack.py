"""Build a portable snapshot of a capture, including clips when FFmpeg is available."""

import json
import os
import shutil
import subprocess
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from ..candidates import write_candidates
from ..clips.pipeline import run_clips
from ..export.clipper import ClipSpec, export_clip
from ..storage.fsutil import scratch_directory
from ..storage.paths import processed_dir
from .privacy import chunk_start
from .store import SessionReader, media_file

_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def pack_path(root: Path, session_id: str) -> Path:
    output = processed_dir(root, session_id) / "memory-pack.zip"
    if output.parent.resolve() != root.resolve() / "processed" / session_id:
        raise ValueError("Invalid memory pack directory")
    return output


def export_memory_pack(root: Path, reader: SessionReader, *, ffmpeg: str) -> dict:
    output = pack_path(root, reader.session_id)
    output.parent.mkdir(parents=True, exist_ok=True)
    with scratch_directory(output.parent, ".pack-") as folder:
        archive_path = folder / "memory-pack.zip"
        with reader.lock:
            snapshot = reader.index.purge_revision()
            events = reader.timeline()
            keyframes = reader.db.execute("""
                SELECT event_id, timestamp_ms, frame_path FROM timeline_events
                WHERE is_duplicate=0 AND frame_path <> '' ORDER BY timestamp_ms, event_id
            """).fetchall()
            frames = {row["event_id"]: media_file(reader.directory, row["frame_path"], "frames")
                      for row in keyframes}
            audio_dir = reader.directory / "audio"
            audio = {media_file(reader.directory, f"audio/{p.name}", "audio")
                     for p in audio_dir.glob("*") if p.suffix.lower() in {".wav", ".mkv"}}
        audio = sorted(p for p in audio if p and p.is_file() and p.stat().st_size)
        with ZipFile(archive_path, "w", compression=ZIP_DEFLATED) as archive:
            for event in events:
                path = frames[event["event_id"]]
                event["frame_path"] = None
                if path and path.is_file():
                    event["frame_path"] = f"frames/{path.name}"
                    archive.write(path, event["frame_path"])
            for path in audio:
                archive.write(path, f"audio/{path.name}")
            archive.writestr("timeline.json", json.dumps(events, ensure_ascii=False, indent=2))
            clips, warning = _clips(folder, reader.session_id, keyframes, events, frames, audio, ffmpeg)
            for path in clips:
                archive.write(path, f"clips/{path.name}")
            archive.writestr("manifest.json", json.dumps({
                "session_id": reader.session_id, "events": len(events), "clips": len(clips),
                "warning": warning,
            }, ensure_ascii=False))
        with reader.lock:
            if reader.index.purge_revision() != snapshot or reader.purge_pending():
                raise RuntimeError("Recent data was deleted while preparing this export")
            os.replace(archive_path, output)
    return dict(path=str(output), events=len(events), clips=len(clips), warning=warning)


def _clip_audio(chunks: list[tuple[int, Path]], start_ms: int, duration: int,
                ffmpeg: str) -> tuple[bytearray | None, list[str]]:
    """Place decoded stereo samples at their recorded offsets, keeping gaps silent."""
    end_ms = start_ms + duration * 1000
    # 48 stereo sample frames per millisecond, with 16-bit samples.
    bytes_per_ms = 48 * 2 * 2
    pcm = None
    warnings = []
    for i, (chunk_ms, path) in enumerate(chunks):
        if chunk_ms >= end_ms:
            break
        next_ms = chunks[i + 1][0] if i + 1 < len(chunks) else end_ms
        begin = max(start_ms, chunk_ms)
        end = min(end_ms, next_ms)
        if end <= begin:
            continue
        # The media EOF can precede the next chunk after a pause or a device outage.
        args = [ffmpeg, "-nostdin", "-v", "error", "-ss", str((begin - chunk_ms) / 1000),
                "-i", str(path), "-t", str((end - begin) / 1000), "-vn",
                "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1"]
        try:
            result = subprocess.run(args, capture_output=True, check=True,
                                    timeout=60, creationflags=_NO_WINDOW)
        except (OSError, subprocess.SubprocessError):
            warnings.append(f"Could not decode audio chunk {path.name}")
            continue
        samples = result.stdout[:(end - begin) * bytes_per_ms]
        if samples:
            if pcm is None:
                pcm = bytearray(duration * 1000 * bytes_per_ms)
            offset = (begin - start_ms) * bytes_per_ms
            pcm[offset:offset + len(samples)] = samples
    return pcm, warnings


def _clips(work: Path, session_id: str, rows, events, frames, audio, ffmpeg: str) -> tuple[list[Path], str]:
    executable = shutil.which(ffmpeg)
    if not rows or not executable:
        return [], "FFmpeg unavailable" if rows else ""
    chosen = sorted(zip(rows, events), key=lambda pair: pair[1]["salience_score"], reverse=True)[:10]
    chunks = sorted((start, path) for path in audio if (start := chunk_start(path)) is not None)
    clips = []
    warnings = []
    try:
        for row, event in chosen:
            frame = frames[event["event_id"]]
            if not frame or not frame.is_file():
                continue
            duration = min(12, event["duration"])
            source = work / "source.mp4"
            inputs = [executable, "-nostdin", "-y", "-loglevel", "error", "-loop", "1", "-i", str(frame)]
            pcm, audio_warnings = _clip_audio(chunks, row["timestamp_ms"], duration, executable)
            warnings.extend(audio_warnings)
            audio_args = []
            if pcm is not None:
                audio_args = ["-f", "s16le", "-ar", "48000", "-ac", "2", "-i", "pipe:0",
                              "-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac"]
            output_options = ["-t", str(duration), "-vf", "scale=640:-2", "-c:v", "libx264",
                              "-pix_fmt", "yuv420p", str(source)]
            subprocess.run([*inputs, *audio_args, *output_options], input=pcm, capture_output=True,
                           check=True, timeout=60, creationflags=_NO_WINDOW)
            write_candidates(work, session_id, dict(candidates=[
                dict(start=0, end=duration, score=event["salience_score"]),
            ]))
            if shutil.which("ffprobe") and shutil.which("ffmpeg"):
                manifest = run_clips(work, session_id, source, pre_roll=0, post_roll=0,
                                     duration=duration, force=True)
                if not manifest["done"]:
                    raise RuntimeError("clip extraction returned no output")
                clip = next((processed_dir(work, session_id) / "clips").glob("*.mp4"))
            else:
                clip = work / "cut.mp4"
                export_clip(ClipSpec(name=frame.stem, output_path=clip, sources=[(source, 0, duration)]),
                            ffmpeg=executable)
            destination = work / f"event-{event['event_id']}.mp4"
            clip.replace(destination)
            clips.append(destination)
    except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
        warnings.append(f"Some clips could not be generated: {exc}")
    return clips, "; ".join(dict.fromkeys(warnings))
