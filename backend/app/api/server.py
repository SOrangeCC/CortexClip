"""Run the local capture API with python -m app.api.server."""

from __future__ import annotations

import json
import os
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path
from threading import RLock
from typing import Annotated
from urllib.parse import quote, urlsplit

from anyio import CancelScope
from fastapi import Body, FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool
from starlette.responses import FileResponse
from starlette.staticfiles import StaticFiles

from . import search
from .jobs import Jobs
from .memory_pack import pack_path
from .privacy import delete_recent
from .schemas import (
    DeleteRecentRequest,
    HardwareDecayRequest,
    HardwareSessionRequest,
    RecallRequest,
    RecordRequest,
    StarRequest,
)
from .store import Sessions, media_file, session_name

ACTIVE_RECORDING = {"recording", "stopping", "indexing"}
LOCAL_ORIGIN = r"https?://(?:localhost|127\.0\.0\.1)(?::\d+)?"
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
DECAY_STEP_MIN = 0
DECAY_STEP_MAX = 10
HARDWARE_OVERRIDE_SECONDS = 4.0
_REPO_ROOT = Path(__file__).resolve().parents[3]
_TERMINAL_SLOT = re.compile(
    r'<script\s+id="terminal-document"\s+type="application/json">([\s\S]*?)</script>',
    re.IGNORECASE,
)


def _ascii_short(text: str, fallback: str = "CORTEX READY", max_len: int = 20) -> str:
    filtered = "".join(c for c in text if 0x20 <= ord(c) <= 0x7E)
    collapsed = " ".join(filtered.split())
    if not collapsed:
        return fallback[:max_len]
    return collapsed[:max_len].rstrip()


class _MemoryPackResponse(FileResponse):
    def __init__(self, path: Path, session_id: str, jobs: Jobs, headers):
        super().__init__(path, media_type="application/zip", filename=f"{session_id}-memory-pack.zip",
                         headers=headers)
        self.session_id = session_id
        self.jobs = jobs

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            with CancelScope(shield=True):
                await run_in_threadpool(self.jobs.finish_download, self.session_id)


def create_app(root: Path | None = None) -> FastAPI:
    sessions = Sessions(root or Path(os.environ.get("CORTEX_ROOT", Path(__file__).resolve().parents[2])))
    jobs = Jobs(sessions.root)
    hardware_lock = RLock()
    decay_step: int = 0
    override_mode: str | None = None
    override_until: float = 0.0
    override_msg: str = ""
    hardware_seq: int = 0
    hardware_action: str = ""
    ui_session_id: str | None = None

    def set_hardware_mode(mode: str, msg: str, duration: float = HARDWARE_OVERRIDE_SECONDS) -> None:
        nonlocal override_mode, override_until, override_msg
        with hardware_lock:
            override_mode = mode
            override_msg = msg
            override_until = time.monotonic() + duration

    def is_browser_request(request: Request) -> bool:
        origin = request.headers.get("origin", "")
        if origin and re.fullmatch(LOCAL_ORIGIN, origin):
            return True
        referrer = request.headers.get("referer", "")
        if referrer:
            try:
                parsed = urlsplit(referrer)
                return bool(re.fullmatch(LOCAL_ORIGIN, f"{parsed.scheme}://{parsed.netloc}"))
            except ValueError:
                return False
        return False

    def find_index_html() -> Path | None:
        for candidate in (sessions.root / "index.html", sessions.root.parent / "index.html", _REPO_ROOT / "index.html"):
            if candidate.is_file():
                return candidate
        return None

    def record_hardware_action(request: Request, action: str) -> None:
        nonlocal hardware_seq, hardware_action
        if is_browser_request(request):
            return
        with hardware_lock:
            hardware_seq += 1
            hardware_action = action

    def resolve_active_hardware_reader(requested_session_id: str | None = None):
        if requested_session_id is not None:
            try:
                sanitized = session_name(requested_session_id)
            except ValueError as exc:
                raise HTTPException(400, str(exc)) from exc
            try:
                reader = sessions.resolve(sanitized, fallback=(sanitized == "demo-session-001"))
                return reader, reader.session_id
            except FileNotFoundError:
                return None, sanitized

        capture_id = jobs.capture_id
        if capture_id:
            try:
                reader = sessions.open(capture_id)
                return reader, reader.session_id
            except FileNotFoundError:
                return None, capture_id

        with hardware_lock:
            selected = ui_session_id
        if selected:
            try:
                reader = sessions.open(selected)
                return reader, reader.session_id
            except FileNotFoundError:
                pass

        available = sessions.available()
        if available:
            try:
                reader = sessions.open(available[0]["session_id"])
                return reader, reader.session_id
            except FileNotFoundError:
                pass
        return None, None

    @asynccontextmanager
    async def lifespan(app):
        yield
        await run_in_threadpool(jobs.close)
        sessions.close()

    app = FastAPI(title="CortexClip", lifespan=lifespan)

    @app.middleware("http")
    async def require_local_origin(request: Request, call_next):
        # CORS only controls which pages can read the response. A foreign
        # page can still send a simple request to a loopback service.
        origin = request.headers.get("origin")
        referrer = request.headers.get("referer")
        try:
            parsed = urlsplit(referrer) if referrer else None
            local_referrer = parsed is not None and bool(
                re.fullmatch(LOCAL_ORIGIN, f"{parsed.scheme}://{parsed.netloc}")
            )
        except ValueError:
            local_referrer = False
        if (request.url.hostname not in LOOPBACK_HOSTS
                or (origin and not re.fullmatch(LOCAL_ORIGIN, origin))
                or (referrer and not local_referrer)
                or (request.headers.get("sec-fetch-site") == "cross-site" and not (origin or local_referrer))):
            return Response(status_code=403)
        return await call_next(request)

    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=LOCAL_ORIGIN,
        allow_methods=["GET", "HEAD", "POST", "DELETE"],
        allow_headers=["Content-Type"],
        expose_headers=["X-Cortex-Session", "X-Cortex-Hardware-Seq", "X-Cortex-Hardware-Action"],
    )
    prefix = "/api/sessions/{session_id}"

    def session(requested: str, response: Response, *, fallback: bool = True, allow_demo_alias: bool = False):
        try:
            if fallback or allow_demo_alias:
                reader = sessions.resolve(requested, fallback=fallback)
            else:
                reader = sessions.open(requested)
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(404, "Capture session not found") from exc
        response.headers["X-Cortex-Session"] = quote(reader.session_id)
        response.headers["Cache-Control"] = "no-store"
        return reader

    def record_session(requested: str, response: Response, *, create: bool = False) -> str:
        try:
            sanitized = session_name(requested)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        if sanitized == "demo-session-001" and sessions.demo_session_id is not None:
            sanitized = sessions.demo_session_id
        if not create and jobs.record_status(sanitized)["state"] == "idle":
            try:
                sessions.open(sanitized)
            except FileNotFoundError as exc:
                raise HTTPException(404, "Capture session not found") from exc
        response.headers["X-Cortex-Session"] = quote(sanitized)
        if create and not sessions.writable(sanitized):
            raise HTTPException(400, "Invalid recording directory")
        return sanitized

    @app.get("/", include_in_schema=False)
    def ui_index():
        path = find_index_html()
        if path is None:
            raise HTTPException(404, "Frontend index.html not found")
        return Response(
            content=path.read_text(encoding="utf-8"),
            media_type="text/html; charset=utf-8",
            headers={"Cache-Control": "no-store"},
        )

    @app.get("/terminal", include_in_schema=False)
    def ui_terminal():
        path = find_index_html()
        if path is None:
            raise HTTPException(404, "Frontend index.html not found")
        match = _TERMINAL_SLOT.search(path.read_text(encoding="utf-8"))
        if match is None:
            raise HTTPException(404, "Embedded terminal document not found")
        try:
            document = json.loads(match.group(1))
        except json.JSONDecodeError as exc:
            raise HTTPException(500, "Invalid embedded terminal document") from exc
        if not isinstance(document, str):
            raise HTTPException(500, "Invalid embedded terminal document")
        return Response(
            content=document,
            media_type="text/html; charset=utf-8",
            headers={"Cache-Control": "no-store"},
        )

    @app.get("/api/sessions")
    def list_sessions():
        return sessions.available()

    @app.get(prefix + "/timeline")
    def timeline(session_id: str, request: Request, response: Response):
        reader = session(session_id, response)
        origin = str(request.base_url).rstrip("/")
        # The existing browser player consumes clip-relative seconds. The
        # standalone JSON contract uses local HH:MM:SS for transcript times.
        player_offsets = is_browser_request(request)
        return reader.timeline(origin, player_offsets=player_offsets)

    @app.post(prefix + "/recall")
    def recall(session_id: str, body: RecallRequest, response: Response):
        return search.recall(body.query, session(session_id, response).timeline())

    @app.post(prefix + "/events/{event_id}/star")
    def star(session_id: str, event_id: str, body: StarRequest, request: Request, response: Response):
        try:
            reader = session(session_id, response, fallback=False, allow_demo_alias=True)
            if event_id == "latest":
                target_id = reader.latest_event_id()
            else:
                try:
                    target_id = int(event_id)
                except ValueError as exc:
                    raise HTTPException(422, "Invalid event_id") from exc
            result = reader.star(target_id, body.starred)
            record_hardware_action(request, f"star:{reader.session_id}:{target_id}")
            return result
        except KeyError as exc:
            raise HTTPException(404, "Memory event not found") from exc

    @app.get(prefix + "/graph")
    def graph(session_id: str, response: Response):
        return search.graph(session(session_id, response).timeline())

    @app.post(prefix + "/consolidate")
    def consolidate(session_id: str, request: Request, response: Response):
        reader = session(session_id, response)
        with reader.lock:
            result = search.consolidate(reader.timeline(), reader.stats()["events"])
        if is_browser_request(request):
            stats = result["compression_stats"]
            # The existing localhost frontend shows ratio as a percentage.
            stats["ratio"] = stats["redundancy_percent"]
        set_hardware_mode("SLEEP", "SLEEP CONSOLIDATE")
        record_hardware_action(request, f"sleep:{reader.session_id}")
        return result

    @app.get(prefix + "/proactive-hint")
    def proactive_hint(session_id: str, current_event_id: int, response: Response):
        return search.hint(session(session_id, response).timeline(), current_event_id)

    @app.get(prefix + "/frames/{filename}")
    @app.head(prefix + "/frames/{filename}", include_in_schema=False)
    async def frame(session_id: str, filename: str, response: Response, request: Request):
        reader = await run_in_threadpool(session, session_id, response, fallback=False)
        path = media_file(reader.directory, f"frames/{filename}", "frames")
        if not path or path.suffix.lower() not in {".jpg", ".jpeg", ".png"} or not path.is_file():
            raise HTTPException(404, "Frame not found")
        if await run_in_threadpool(reader.purge_pending, path):
            raise HTTPException(404, "Frame not found")
        static = StaticFiles(directory=reader.directory / "frames")
        result = await static.get_response(filename, request.scope)
        result.headers.update(response.headers)
        return result

    @app.post(prefix + "/record/start")
    def record_start(session_id: str, body: RecordRequest, response: Response):
        actual = record_session(session_id, response, create=True)
        with jobs.lock:
            try:
                reader = sessions.open(actual)
            except FileNotFoundError:
                reader = None
            if reader is not None and reader.purge_pending():
                raise HTTPException(409, "Retry deletion before recording in this session")
            try:
                return jobs.start_record(
                    actual, body.duration, body.interval,
                    exclude_processes=tuple(body.exclude_processes),
                    exclude_window_titles=tuple(body.exclude_window_titles),
                )
            except RuntimeError as exc:
                raise HTTPException(409, str(exc)) from exc

    @app.post(prefix + "/record/stop")
    def record_stop(session_id: str, response: Response):
        return jobs.record_status(record_session(session_id, response), stop=True)

    @app.get(prefix + "/record/status")
    def record_status(session_id: str, response: Response):
        return jobs.record_status(record_session(session_id, response))

    def export_result(request: Request, result: dict) -> dict:
        if result["state"] == "ready":
            encoded_id = quote(result["session_id"], safe="")
            result["download_url"] = str(request.url_for("download_memory_pack", session_id=encoded_id))
        return result

    @app.get(prefix + "/export")
    def export(session_id: str, request: Request, response: Response):
        with jobs.lock:
            reader = session(session_id, response, fallback=False, allow_demo_alias=True)
            try:
                result = jobs.start_export(reader)
            except ValueError as exc:
                raise HTTPException(404, "Memory pack directory not available") from exc
            except RuntimeError as exc:
                raise HTTPException(409, str(exc)) from exc
        if result["state"] == "exporting":
            response.status_code = 202
        return export_result(request, result)

    @app.get(prefix + "/export/status")
    def export_status(session_id: str, request: Request, response: Response):
        reader = session(session_id, response, fallback=False, allow_demo_alias=True)
        try:
            result = jobs.export_status(reader.session_id, reader=reader)
        except ValueError as exc:
            raise HTTPException(404, "Memory pack directory not available") from exc
        return export_result(request, result)

    @app.get(prefix + "/export/download", name="download_memory_pack", response_class=FileResponse)
    @app.head(prefix + "/export/download", include_in_schema=False)
    def export_download(session_id: str):
        headers = {"Cache-Control": "no-store"}
        try:
            reader = sessions.open(session_id)
            headers["X-Cortex-Session"] = quote(reader.session_id, safe="")
            path = jobs.begin_download(reader)
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(404, "Memory pack not available", headers=headers) from exc
        except RuntimeError as exc:
            raise HTTPException(409, str(exc), headers=headers) from exc
        return _MemoryPackResponse(path, reader.session_id, jobs, headers)

    @app.delete(prefix + "/recent")
    def recent(session_id: str, request: Request, response: Response,
               body: Annotated[DeleteRecentRequest | None, Body()] = None,
               minutes: Annotated[float, Query(gt=0, allow_inf_nan=False)] = 5):
        reader = session(session_id, response, fallback=False)
        with jobs.lock:
            if (jobs.record_status(reader.session_id)["state"] in ACTIVE_RECORDING
                    or jobs.export_status(reader.session_id)["state"] == "exporting"):
                raise HTTPException(409, "Wait for capture, indexing or export to finish")
            if jobs.download_active(reader.session_id):
                raise HTTPException(409, "Wait for the memory pack download to finish or cancel it")
            try:
                result = delete_recent(reader, pack_path(sessions.root, reader.session_id),
                                       body.since_ms if body else None, minutes)
            except PermissionError as exc:
                raise HTTPException(503, "A media file is locked. Retry to finish physical deletion.") from exc
            jobs.exports.pop(reader.session_id, None)
            set_hardware_mode("PRIVACY", "PRIVACY PURGE")
            record_hardware_action(request, f"privacy:{reader.session_id}")
            return result

    @app.get("/api/hardware/session")
    def hardware_get_session():
        _, active_id = resolve_active_hardware_reader(None)
        return {"session_id": active_id}

    @app.post("/api/hardware/session")
    def hardware_set_session(body: HardwareSessionRequest):
        nonlocal ui_session_id
        sanitized: str | None = None
        if body.session_id is not None:
            stripped = body.session_id.strip()
            if stripped:
                try:
                    sanitized = session_name(stripped)
                except ValueError as exc:
                    raise HTTPException(400, str(exc)) from exc
        with hardware_lock:
            ui_session_id = sanitized
            return {"session_id": ui_session_id}

    @app.get("/api/hardware/status")
    def hardware_status(response: Response, session_id: str | None = Query(default=None)):
        reader, active_id = resolve_active_hardware_reader(session_id)

        events = reader.timeline() if reader is not None else []
        n = len(events)
        latest = events[-1] if events else None
        s = max(0, min(100, round(latest["salience_score"] * 100))) if latest else 0
        hint_info = (
            search.hint(events, latest["event_id"])
            if latest
            else {"triggered": False, "similarity": 0.0, "related_event_id": None}
        )
        sim = max(0, min(100, round(hint_info["similarity"] * 100))) if hint_info["triggered"] else 0
        rec_state = jobs.record_status(active_id)["state"] if active_id else "idle"

        with hardware_lock:
            now = time.monotonic()
            current_decay = decay_step
            current_seq = hardware_seq
            current_action = hardware_action
            if override_mode in {"PRIVACY", "SLEEP"} and now < override_until:
                m = override_mode
                msg = _ascii_short(override_msg, m)
                elapsed_ratio = 1.0 - max(0.0, (override_until - now) / HARDWARE_OVERRIDE_SECONDS)
                p = max(0, min(100, round(elapsed_ratio * 100)))
            elif hint_info["triggered"]:
                m = "DEJA_VU"
                msg = _ascii_short(f"DEJA VU {sim}%", "DEJA VU")
                p = sim
            else:
                m = "REC"
                if rec_state == "recording":
                    msg = _ascii_short(f"REC {latest['window_title']}" if latest else "RECORDING LIVE",
                                       "RECORDING LIVE")
                elif rec_state == "indexing":
                    msg = "INDEXING MEMORY"
                elif latest:
                    msg = _ascii_short(latest["window_title"] or latest["kind"].upper(),
                                       f"{latest['kind'].upper()} #{latest['event_id']}")
                else:
                    msg = "CORTEX READY"
                p = max(0, min(100, round(latest["memory_strength"] * 100))) if latest else 0

        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Cortex-Hardware-Seq"] = str(current_seq)
        response.headers["X-Cortex-Hardware-Action"] = current_action
        if active_id:
            response.headers["X-Cortex-Session"] = quote(active_id)

        return {
            "m": m,
            "s": int(s),
            "n": int(n),
            "sim": int(sim),
            "msg": msg,
            "p": int(p),
            "decay_step": int(current_decay),
        }

    @app.post("/api/hardware/decay")
    def hardware_decay(body: HardwareDecayRequest):
        nonlocal decay_step
        with hardware_lock:
            decay_step = max(DECAY_STEP_MIN, min(DECAY_STEP_MAX, decay_step + body.delta))
            return {"decay_step": decay_step}

    return app


app = create_app()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000)
