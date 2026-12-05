"""Wall-clock audio chunks captured with FFmpeg.

FFmpeg has no WASAPI input device on Windows: system audio is captured through
a DirectShow device that mirrors the output (a "Stereo Mix" or a virtual
loopback driver such as ``virtual-audio-capturer``), with a microphone as the
fallback.  :func:`resolve_input_specs` asks FFmpeg for its device list and
orders it that way, so a machine with a loopback device records what it plays
and a machine without one still records a voice.

Every chunk is one FFmpeg process that is told to stop after
``segment_seconds``.  That is deliberately not FFmpeg's ``-f segment`` muxer:
one process per chunk gives each file an exact wall-clock start and end taken
from this process's own clock, which is what :meth:`AudioRecorder.segment_at`
uses to place a screenshot on the session's audio timeline.  A few hundred
milliseconds can be lost while one process exits and the next starts; that is
recorded honestly as a gap rather than hidden behind a sliding offset.

The recorder runs a daemon thread, but :meth:`AudioRecorder.record_segment` is
blocking and public, so tests can drive it directly without threads or hardware.
"""

from __future__ import annotations

import logging
import re
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Callable, List, Optional, Sequence

from .errors import CaptureUnavailable

logger = logging.getLogger(__name__)

#: A console child of a console-less parent (the packaged GUI) gets a black
#: window of its own; this changes only how FFmpeg is spawned.
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

DEFAULT_SEGMENT_SECONDS = 30.0
DEFAULT_FORMAT = "mkv"
DEFAULT_SAMPLE_RATE = 48000
DEFAULT_CHANNELS = 2
SUPPORTED_FORMATS = ("mkv", "wav")

#: Device names that mirror system audio rather than a room microphone.
_LOOPBACK_HINTS = (
    "virtual-audio-capturer",
    "stereo mix",
    "loopback",
    "what u hear",
    "wave out",
    "vb-audio",
    "cable output",
)

#: ``[dshow @ ...] "Stereo Mix (Realtek(R) Audio)" (audio)``
_DEVICE_PATTERN = re.compile(r'"([^"]+)"\s+\(audio\)')

#: ``SEGMENT_STATUSES`` mirrors the session manifest: a file is owned by a
#: writer while ``recording``, closed as ``complete``, cut short as
#: ``incomplete``, and ``failed`` when FFmpeg produced nothing usable.
SEGMENT_STATUSES = ("recording", "complete", "incomplete", "failed")


@dataclass(frozen=True)
class AudioInputSpec:
    """One FFmpeg input to try: a device and the input format that reaches it."""

    name: str
    input_format: str = "dshow"
    device: str = ""

    def describe(self) -> str:
        return f"{self.name} ({self.device or 'default'})"


@dataclass(frozen=True)
class AudioSegment:
    """One audio file and the wall-clock span it covers."""

    index: int
    path: Path
    relative_path: str
    started_at: float
    ended_at: Optional[float] = None
    duration_seconds: Optional[float] = None
    status: str = "recording"
    device: str = ""
    error: str = ""

    def covers(self, epoch_seconds: float, fallback_seconds: float) -> bool:
        end = (self.ended_at if self.ended_at is not None
               else self.started_at + float(fallback_seconds))
        return self.started_at <= epoch_seconds < end

    def to_dict(self) -> dict:
        return {
            "index": self.index,
            "path": self.relative_path,
            "started_at": round(self.started_at, 3),
            "ended_at": None if self.ended_at is None else round(self.ended_at, 3),
            "duration_seconds": self.duration_seconds,
            "status": self.status,
            "device": self.device,
            "error": self.error,
        }


# --- FFmpeg arguments ----------------------------------------------------

def _seconds(value: float) -> str:
    return f"{float(value):.3f}"


def build_segment_args(
    spec: AudioInputSpec,
    out_path: Path,
    segment_seconds: float,
    *,
    fmt: str = DEFAULT_FORMAT,
    sample_rate: int = DEFAULT_SAMPLE_RATE,
    channels: int = DEFAULT_CHANNELS,
    ffmpeg: str = "ffmpeg",
) -> List[str]:
    """The argument vector for one audio chunk.

    ``-t`` is placed after the input so it bounds the captured duration, not
    the input's own timeline.  ``-f`` pins the muxer because the output name is
    the only other hint, and the caller may pass a temporary one.
    """
    if fmt not in SUPPORTED_FORMATS:
        raise ValueError(f"unsupported audio format {fmt!r}; expected one of {SUPPORTED_FORMATS}")
    if float(segment_seconds) <= 0:
        raise ValueError("segment_seconds must be greater than zero")
    args = [
        str(ffmpeg), "-y", "-hide_banner", "-loglevel", "warning",
        "-f", spec.input_format,
        "-i", f"audio={spec.device}",
        "-t", _seconds(segment_seconds),
        "-vn",
        "-ac", str(int(channels)),
        "-ar", str(int(sample_rate)),
    ]
    if fmt == "wav":
        args += ["-c:a", "pcm_s16le", "-f", "wav"]
    else:
        args += ["-c:a", "aac", "-b:a", "128k", "-f", "matroska"]
    args.append(str(out_path))
    return args


def segment_filename(index: int, started_ms: int, fmt: str = DEFAULT_FORMAT) -> str:
    """``seg_000001_1700000000000.mkv``: ordered by chunk, epoch in the name."""
    return f"seg_{int(index):06d}_{int(started_ms)}.{fmt}"


def parse_dshow_devices(stderr: str) -> List[str]:
    """Audio device names from ``ffmpeg -list_devices true`` output."""
    return [match.group(1) for match in _DEVICE_PATTERN.finditer(stderr or "")]


def list_dshow_audio_devices(
    ffmpeg: str = "ffmpeg",
    *,
    run: Optional[Callable[..., Any]] = None,
    timeout: float = 10.0,
) -> List[str]:
    """Ask FFmpeg for its DirectShow devices; ``[]`` if it cannot answer.

    ``-list_devices`` exits non-zero after printing the list, so the return
    code is deliberately ignored; only the parsed names matter.
    """
    runner = run or subprocess.run
    args = [
        str(ffmpeg), "-hide_banner", "-list_devices", "true",
        "-f", "dshow", "-i", "dummy",
    ]
    try:
        completed = runner(
            args,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            timeout=timeout,
            creationflags=_NO_WINDOW,
        )
    except (OSError, subprocess.SubprocessError):
        return []
    raw = getattr(completed, "stderr", b"") or b""
    if isinstance(raw, (bytes, bytearray)):
        text = raw.decode("utf-8", "replace")
    else:
        text = str(raw)
    return parse_dshow_devices(text)


def resolve_input_specs(
    ffmpeg: str = "ffmpeg",
    *,
    run: Optional[Callable[..., Any]] = None,
) -> List[AudioInputSpec]:
    """Loopback devices first, then microphones; ``[]`` when none are found."""
    devices = list_dshow_audio_devices(ffmpeg, run=run)
    loopback: List[str] = []
    microphones: List[str] = []
    seen = set()
    for device in devices:
        if device in seen:
            continue
        seen.add(device)
        lowered = device.lower()
        target = loopback if any(hint in lowered for hint in _LOOPBACK_HINTS) else microphones
        target.append(device)
    specs = [AudioInputSpec("system-loopback", "dshow", name) for name in loopback]
    specs += [AudioInputSpec("microphone", "dshow", name) for name in microphones]
    return specs


def ffmpeg_available(ffmpeg: str = "ffmpeg") -> bool:
    """True when an FFmpeg executable can be resolved."""
    return shutil.which(str(ffmpeg)) is not None


def _default_spawn(args: List[str], **kwargs: Any) -> Any:
    return subprocess.Popen(args, creationflags=_NO_WINDOW, **kwargs)


# --- recorder ------------------------------------------------------------

class AudioRecorder:
    """Records wall-clock audio chunks, one FFmpeg process at a time."""

    def __init__(
        self,
        audio_dir: Path,
        *,
        segment_seconds: float = DEFAULT_SEGMENT_SECONDS,
        ffmpeg: str = "ffmpeg",
        fmt: str = DEFAULT_FORMAT,
        sample_rate: int = DEFAULT_SAMPLE_RATE,
        channels: int = DEFAULT_CHANNELS,
        specs: Optional[Sequence[AudioInputSpec]] = None,
        spec_resolver: Optional[Callable[[], Sequence[AudioInputSpec]]] = None,
        spawn: Optional[Callable[..., Any]] = None,
        clock: Callable[[], float] = time.time,
        retry_seconds: float = 1.0,
        stop_timeout: float = 5.0,
        startup_timeout: float = 2.0,
    ) -> None:
        if float(segment_seconds) <= 0:
            raise ValueError("segment_seconds must be greater than zero")
        if fmt not in SUPPORTED_FORMATS:
            raise ValueError(
                f"unsupported audio format {fmt!r}; expected one of {SUPPORTED_FORMATS}"
            )

        self.audio_dir = Path(audio_dir)
        self.segment_seconds = float(segment_seconds)
        self.ffmpeg = str(ffmpeg)
        self.fmt = str(fmt)
        self.sample_rate = int(sample_rate)
        self.channels = int(channels)
        self.retry_seconds = float(retry_seconds)
        self.stop_timeout = float(stop_timeout)
        self.startup_timeout = float(startup_timeout)

        self._specs: List[AudioInputSpec] = list(specs) if specs is not None else []
        self._spec_resolver = spec_resolver
        self._spawn = spawn or _default_spawn
        self._clock = clock

        self._segments: List[AudioSegment] = []
        self._active_spec = 0
        self._next_index = 1
        self._process: Optional[Any] = None
        self._thread: Optional[threading.Thread] = None
        self._stop_event = threading.Event()
        self._first_segment = threading.Event()
        self._lock = threading.RLock()

    # --- introspection -------------------------------------------------------

    @property
    def specs(self) -> List[AudioInputSpec]:
        return list(self._specs)

    @property
    def active_spec(self) -> Optional[AudioInputSpec]:
        if not self._specs:
            return None
        return self._specs[self._active_spec]

    def segments(self) -> List[AudioSegment]:
        with self._lock:
            return list(self._segments)

    # --- device resolution ---------------------------------------------------

    def _ensure_specs(self) -> None:
        if self._specs:
            return
        resolver = self._spec_resolver
        specs = list(resolver() if resolver is not None else resolve_input_specs(self.ffmpeg))
        if not specs:
            raise CaptureUnavailable(
                "FFmpeg found no DirectShow audio input device; connect a "
                "microphone or install a loopback device, or run without audio"
            )
        self._specs = specs

    # --- recording -----------------------------------------------------------

    def record_segment(self, spec: Optional[AudioInputSpec] = None) -> AudioSegment:
        """Record one chunk, blocking until FFmpeg exits.

        With no explicit ``spec`` the recorder starts from the device that last
        worked and falls back through the rest of the list, which is how a
        failed loopback device gives way to the microphone.  The last attempt's
        row is returned when every device fails.
        """
        self.audio_dir.mkdir(parents=True, exist_ok=True)
        if spec is not None:
            return self._record_one(spec)

        self._ensure_specs()
        failed: List[AudioSegment] = []
        for offset in range(len(self._specs)):
            index = (self._active_spec + offset) % len(self._specs)
            segment = self._record_one(self._specs[index])
            if segment.status == "complete":
                self._active_spec = index
                return segment
            failed.append(segment)
            if self._stop_event.is_set():
                break
        return failed[-1]

    def _record_one(self, spec: AudioInputSpec) -> AudioSegment:
        with self._lock:
            index = self._next_index
            self._next_index += 1

        started = float(self._clock())
        started_ms = int(round(started * 1000.0))
        name = segment_filename(index, started_ms, self.fmt)
        path = self.audio_dir / name
        segment = AudioSegment(
            index=index,
            path=path,
            relative_path=f"{self.audio_dir.name}/{name}",
            started_at=started,
            status="recording",
            device=spec.device,
        )
        self._append(segment)

        args = build_segment_args(
            spec, path, self.segment_seconds,
            fmt=self.fmt,
            sample_rate=self.sample_rate,
            channels=self.channels,
            ffmpeg=self.ffmpeg,
        )
        returncode = -1
        error = ""
        log_path = self.audio_dir / "ffmpeg.log"
        try:
            with log_path.open("ab") as log:
                # Publish the handle before a concurrent stop can take its snapshot.
                with self._lock:
                    if self._stop_event.is_set():
                        raise InterruptedError("audio capture was stopped")
                    process = self._spawn(
                        args,
                        stdin=subprocess.PIPE,
                        stdout=subprocess.DEVNULL,
                        stderr=log,
                    )
                    self._process = process
                try:
                    returncode = int(process.wait())
                finally:
                    with self._lock:
                        self._process = None
                        if getattr(process, "stdin", None):
                            process.stdin.close()
        except OSError as exc:
            error = f"could not start FFmpeg: {exc}"

        ended = float(self._clock())
        duration = max(0.0, ended - started)
        produced = path.exists() and path.stat().st_size > 0
        if returncode == 0 and produced:
            status = "complete"
        elif self._stop_event.is_set():
            status = "incomplete"
        else:
            status = "failed"
            if not error:
                error = (f"FFmpeg exited {returncode}" if returncode
                         else "FFmpeg produced no audio")

        final = replace(
            segment,
            ended_at=ended,
            duration_seconds=round(duration, 3),
            status=status,
            error=error,
        )
        self._replace(final)
        if status == "failed":
            logger.warning("audio segment %s failed: %s", name, error)
        return final

    def _append(self, segment: AudioSegment) -> None:
        with self._lock:
            self._segments.append(segment)
        self._first_segment.set()

    def _replace(self, segment: AudioSegment) -> None:
        with self._lock:
            for position, row in enumerate(self._segments):
                if row.index == segment.index:
                    self._segments[position] = segment
                    return

    # --- alignment -----------------------------------------------------------

    def segment_at(self, epoch_seconds: float) -> Optional[tuple]:
        """``(relative_path, offset_ms)`` for the chunk covering an instant.

        ``None`` means no usable audio covers that moment -- a gap between
        chunks, a failed chunk, or a timestamp outside the session -- and the
        caller records the absence rather than sliding the request to the
        nearest file.
        """
        value = float(epoch_seconds)
        with self._lock:
            segments = list(self._segments)
        for segment in reversed(segments):
            if segment.status == "failed":
                continue
            if segment.covers(value, self.segment_seconds):
                offset_ms = int(round((value - segment.started_at) * 1000.0))
                return segment.relative_path, max(0, offset_ms)
        return None

    # --- lifecycle -----------------------------------------------------------

    def start(self) -> None:
        """Resolve a device and begin recording chunks on a daemon thread.

        Returns once the first chunk row exists (or after ``startup_timeout``),
        so the run's first screenshot already has a chunk to point at.
        """
        with self._lock:
            if self._thread is not None:
                raise RuntimeError("audio recorder is already started")
            self.audio_dir.mkdir(parents=True, exist_ok=True)
            self._ensure_specs()
            self._stop_event.clear()
            self._first_segment.clear()
            self._thread = threading.Thread(
                target=self._capture_loop, name="cortexclip-audio", daemon=True,
            )
            self._thread.start()
        self._first_segment.wait(timeout=self.startup_timeout)

    def _capture_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                segment = self.record_segment()
            except CaptureUnavailable:
                logger.exception("audio capture stopped: no usable input device")
                return
            except Exception:  # noqa: BLE001 - keep the session alive
                logger.exception("audio capture attempt failed")
                segment = None
            if segment is not None and segment.status == "complete":
                continue
            if self._stop_event.is_set():
                break
            self._stop_event.wait(self.retry_seconds)

    def stop(self) -> None:
        """Ask the loop to stop, end the chunk in flight, and join the thread."""
        with self._lock:
            self._stop_event.set()
            process = self._process
            thread = self._thread
        if process is not None:
            try:
                if process.stdin is None:
                    process.terminate()
                else:
                    process.stdin.write(b"q\n")
                    process.stdin.flush()
                process.wait(timeout=min(self.stop_timeout, 2.0))
            except (AttributeError, OSError, ValueError, subprocess.TimeoutExpired):
                if process.poll() is None:
                    process.kill()
        if thread is not None:
            thread.join(timeout=self.stop_timeout)
            if thread.is_alive():
                raise CaptureUnavailable("audio recorder did not stop within the timeout")
            with self._lock:
                if self._thread is thread:
                    self._thread = None

    def close(self) -> None:
        self.stop()
