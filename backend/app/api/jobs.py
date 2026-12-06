"""Background capture, indexing, and export for the local service."""

import logging
import os
import time
from pathlib import Path
from threading import Event, RLock, Thread

from ..asr.capture_asr import run_asr_for_capture
from ..asr.capture_backends import configured_capture_asr_backend, create_capture_asr_backend
from ..capture.runner import run_capture
from ..privacy_mode import get_privacy_manager, is_global_privacy_enabled
from ..vlm.indexer import index_session
from ..vlm.local_vlm import VLMUnavailable, configured_vlm_backend, create_vlm_backend
from .memory_pack import export_memory_pack, pack_path
from .store import SessionReader

logger = logging.getLogger(__name__)


def _merge_terms(primary: tuple[str, ...], extra: tuple[str, ...]) -> tuple[str, ...]:
    merged: list[str] = []
    seen: set[str] = set()
    for item in (*primary, *extra):
        cleaned = str(item or "").strip()
        if cleaned and cleaned.casefold() not in seen:
            seen.add(cleaned.casefold())
            merged.append(cleaned)
    return tuple(merged)


class Jobs:
    def __init__(self, root: Path):
        self.root = root
        self.ffmpeg = os.environ.get("CORTEX_FFMPEG", "ffmpeg")
        self.ffprobe = os.environ.get("CORTEX_FFPROBE", "ffprobe")
        self.lock = RLock()
        self.recordings: dict[str, dict] = {}
        self.exports: dict[str, dict] = {}
        self.downloads: dict[str, int] = {}
        self.capture_id: str | None = None

    def record_status(self, session_id: str, *, stop: bool = False) -> dict:
        with self.lock:
            job = self.recordings.get(session_id, {"state": "idle"})
            if stop and job["state"] == "recording":
                job["state"] = "stopping"
                job["stop"].set()
            return {"session_id": session_id, **{k: v for k, v in job.items() if k not in {"stop", "thread"}}}

    def start_record(
        self,
        session_id: str,
        duration: float | None,
        interval: float,
        *,
        exclude_processes: tuple[str, ...] = (),
        exclude_window_titles: tuple[str, ...] = (),
        enable_asr: bool = False,
    ) -> dict:
        with self.lock:
            current = self.record_status(session_id)
            if current["state"] in {"recording", "stopping", "indexing"}:
                return current
            if self.capture_id is not None:
                raise RuntimeError(f"Desktop capture is active for {self.capture_id}")
            if self.export_status(session_id)["state"] == "exporting" or self.download_active(session_id):
                raise RuntimeError("Memory pack export is active")
            shield_procs, shield_titles = get_privacy_manager().effective_exclusions()
            merged_procs = _merge_terms(exclude_processes, shield_procs)
            merged_titles = _merge_terms(exclude_window_titles, shield_titles)
            stop = Event()
            thread = Thread(target=self._record, args=(session_id, duration, interval, stop),
                            kwargs={"exclude_processes": merged_procs,
                                    "exclude_window_titles": merged_titles,
                                    "enable_asr": enable_asr},
                            name=f"capture:{session_id}", daemon=True)
            self.recordings[session_id] = dict(state="recording", started_at_ms=time.time_ns() // 1_000_000,
                                               enable_asr=enable_asr, stop=stop, thread=thread)
            self.exports.pop(session_id, None)
            self.capture_id = session_id
            thread.start()
            return self.record_status(session_id)

    def _record(
        self,
        session_id: str,
        duration: float | None,
        interval: float,
        stop: Event,
        *,
        enable_asr: bool = False,
        **privacy,
    ):
        try:
            capture = run_capture(self.root, session_id, duration=duration, interval=interval,
                                  stop_event=stop, ffmpeg=self.ffmpeg, segment_seconds=5,
                                  adaptive_window=True, **privacy)
            with self.lock:
                self.capture_id = None
                self.recordings[session_id].update(state="indexing", capture=capture.to_dict())
            asr, errors, indexed = self._index(session_id, enable_asr=enable_asr)
            with self.lock:
                self.recordings[session_id].update(
                    state="stopped", asr=asr, index=indexed, warnings=errors,
                )
        except Exception as exc:
            logger.exception("Capture or indexing failed for %s", session_id)
            with self.lock:
                if self.capture_id == session_id:
                    self.capture_id = None
                self.recordings[session_id].update(state="failed", error=str(exc))

    def _index(self, session_id: str, *, enable_asr: bool = False) -> tuple[dict | None, list[str], dict | None]:
        warnings = []
        asr = None
        if enable_asr:
            asr_name = configured_capture_asr_backend()
            if asr_name is None and (is_global_privacy_enabled() or configured_vlm_backend() == "openai"):
                asr_name = "gemini"
            if asr_name and asr_name.lower() == "fake":
                warnings.append("录制会话已跳过测试转写引擎。")
            elif asr_name:
                try:
                    backend = create_capture_asr_backend(asr_name, self.root, session_id, ffmpeg=self.ffmpeg)
                    asr = run_asr_for_capture(self.root, session_id, backend, ffprobe=self.ffprobe).to_dict()
                    warnings.extend(asr["errors"])
                except (RuntimeError, ValueError) as exc:
                    warnings.append(str(exc))
            else:
                warnings.append("ASR enabled in UI, but no ASR backend is configured. Set CORTEX_ASR_BACKEND or CORTEX_VLM_BACKEND=openai.")
        vlm_name = configured_vlm_backend()
        if not vlm_name:
            return asr, warnings, None
        try:
            backend = create_vlm_backend(backend=vlm_name, mock=False)
            if backend.name == "mock":
                warnings.append("录制会话已跳过测试视觉模型。切片显示实际窗口标题。")
                return asr, warnings, None
            indexed = index_session(self.root, session_id, backend)
        except VLMUnavailable as exc:
            warnings.append(str(exc))
            return asr, warnings, None
        warnings.extend(indexed.warnings + indexed.errors)
        return asr, warnings, indexed.to_dict()

    def start_export(self, reader: SessionReader) -> dict:
        session_id = reader.session_id
        with self.lock:
            if self.record_status(session_id)["state"] in {"recording", "stopping", "indexing"}:
                raise RuntimeError("Stop recording and wait for indexing before exporting")
            if reader.purge_pending():
                raise RuntimeError("Retry deletion before exporting this session")
            current = self.export_status(session_id, reader=reader)
            if current["state"] in {"exporting", "ready"}:
                return current
            if self.download_active(session_id):
                raise RuntimeError("Wait for the existing memory pack download to finish")
            thread = Thread(target=self._export, args=(reader,), name=f"export:{session_id}", daemon=True)
            self.exports[session_id] = dict(state="exporting", thread=thread)
            thread.start()
            return self.export_status(session_id)

    def export_status(self, session_id: str, *, reader: SessionReader | None = None) -> dict:
        with self.lock:
            job = self.exports.get(session_id, {"state": "idle"})
            if reader is not None and job["state"] == "ready":
                path = pack_path(self.root, session_id)
                if (reader.purge_pending() or path.is_symlink() or not path.is_file()
                        or job["snapshot"] != self._export_snapshot(reader)):
                    return {"session_id": session_id, "state": "idle"}
            return {"session_id": session_id,
                    **{key: val for key, val in job.items() if key not in {"thread", "snapshot"}}}

    def begin_download(self, reader: SessionReader) -> Path:
        session_id = reader.session_id
        with self.lock:
            state = self.export_status(session_id, reader=reader)["state"]
            if state == "exporting":
                raise RuntimeError("Memory pack export is still in progress")
            if state != "ready":
                raise FileNotFoundError("Memory pack is not available")
            path = pack_path(self.root, session_id)
            self.downloads[session_id] = self.downloads.get(session_id, 0) + 1
            return path

    def finish_download(self, session_id: str) -> None:
        with self.lock:
            remaining = self.downloads.get(session_id, 0) - 1
            if remaining > 0:
                self.downloads[session_id] = remaining
            else:
                self.downloads.pop(session_id, None)

    def download_active(self, session_id: str) -> bool:
        with self.lock:
            return session_id in self.downloads

    def _export_snapshot(self, reader: SessionReader) -> tuple[int | None, int, int]:
        with reader.lock:
            # This reader is cached for the service lifetime. data_version observes
            # commits on other connections; total_changes observes this one's writes.
            version = reader.db.execute("PRAGMA data_version").fetchone()[0]
            return reader.stats()["end_ms"], version, reader.db.total_changes

    def _export(self, reader: SessionReader):
        try:
            snapshot = self._export_snapshot(reader)
            result = export_memory_pack(self.root, reader, ffmpeg=self.ffmpeg)
            status = dict(state="ready", session_end_ms=snapshot[0], snapshot=snapshot, **result)
        except Exception as exc:
            logger.exception("Export failed for %s", reader.session_id)
            status = dict(state="failed", error=str(exc))
        with self.lock:
            self.exports[reader.session_id].update(status)

    def close(self):
        with self.lock:
            jobs = [*self.recordings.values(), *self.exports.values()]
            for job in self.recordings.values():
                job["stop"].set()
        for job in jobs:
            job["thread"].join()
