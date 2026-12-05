"""Run the local capture API with python -m app.api.server."""

from __future__ import annotations

import os
import re
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated
from urllib.parse import quote

from fastapi import Body, FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool
from starlette.staticfiles import StaticFiles

from . import search
from .jobs import Jobs
from .memory_pack import pack_path
from .privacy import delete_recent
from .schemas import DeleteRecentRequest, RecallRequest, RecordRequest, StarRequest
from .store import Sessions, media_file, session_name

ACTIVE_RECORDING = {"recording", "stopping", "indexing"}
LOCAL_ORIGIN = r"https?://(?:localhost|127\.0\.0\.1)(?::\d+)?"


def create_app(root: Path | None = None) -> FastAPI:
    sessions = Sessions(root or Path(os.environ.get("CORTEX_ROOT", Path(__file__).resolve().parents[2])))
    jobs = Jobs(sessions.root)

    @asynccontextmanager
    async def lifespan(app):
        yield
        await run_in_threadpool(jobs.close)
        sessions.close()

    app = FastAPI(title="CortexClip", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=LOCAL_ORIGIN,
        allow_methods=["GET", "POST", "DELETE"],
        allow_headers=["Content-Type"],
        expose_headers=["X-Cortex-Session"],
    )
    prefix = "/api/sessions/{session_id}"

    def session(requested: str, response: Response):
        try:
            reader = sessions.resolve(requested)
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
        # The frontend alias continues the latest capture. An explicit new
        # name creates a separate session and can be stopped during startup.
        if sanitized == "demo-session-001":
            with jobs.lock:
                if jobs.capture_id:
                    sanitized = jobs.capture_id
                else:
                    try:
                        sanitized = sessions.resolve(sanitized).session_id
                    except FileNotFoundError:
                        pass
        elif not create and jobs.record_status(sanitized)["state"] == "idle":
            try:
                sanitized = sessions.resolve(sanitized).session_id
            except FileNotFoundError:
                pass
        response.headers["X-Cortex-Session"] = quote(sanitized)
        if create and not sessions.writable(sanitized):
            raise HTTPException(400, "Invalid recording directory")
        return sanitized

    @app.get("/api/sessions")
    def list_sessions():
        return sessions.available()

    @app.get(prefix + "/timeline")
    def timeline(session_id: str, request: Request, response: Response):
        reader = session(session_id, response)
        origin = str(request.base_url).rstrip("/")
        # The existing browser player consumes clip-relative seconds. The
        # standalone JSON contract uses local HH:MM:SS for transcript times.
        player_offsets = bool(re.fullmatch(LOCAL_ORIGIN, request.headers.get("origin", "")))
        return reader.timeline(origin, player_offsets=player_offsets)

    @app.post(prefix + "/recall")
    def recall(session_id: str, body: RecallRequest, response: Response):
        return search.recall(body.query, session(session_id, response).timeline())

    @app.post(prefix + "/events/{event_id}/star")
    def star(session_id: str, event_id: int, body: StarRequest, response: Response):
        try:
            return session(session_id, response).star(event_id, body.starred)
        except KeyError as exc:
            raise HTTPException(404, "Memory event not found") from exc

    @app.get(prefix + "/graph")
    def graph(session_id: str, response: Response):
        return search.graph(session(session_id, response).timeline())

    @app.post(prefix + "/consolidate")
    def consolidate(session_id: str, response: Response):
        reader = session(session_id, response)
        with reader.lock:
            return search.consolidate(reader.timeline(), reader.stats()["events"])

    @app.get(prefix + "/proactive-hint")
    def proactive_hint(session_id: str, current_event_id: int, response: Response):
        return search.hint(session(session_id, response).timeline(), current_event_id)

    @app.get(prefix + "/frames/{filename}")
    @app.head(prefix + "/frames/{filename}", include_in_schema=False)
    async def frame(session_id: str, filename: str, response: Response, request: Request):
        reader = await run_in_threadpool(session, session_id, response)
        path = media_file(reader.directory, f"frames/{filename}", "frames")
        if not path or path.suffix.lower() not in {".jpg", ".jpeg", ".png"} or not path.is_file():
            raise HTTPException(404, "Frame not found")
        static = StaticFiles(directory=reader.directory / "frames")
        result = await static.get_response(filename, request.scope)
        result.headers.update(response.headers)
        return result

    @app.post(prefix + "/record/start")
    def record_start(session_id: str, body: RecordRequest, response: Response):
        actual = record_session(session_id, response, create=True)
        try:
            return jobs.start_record(actual, body.duration, body.interval)
        except RuntimeError as exc:
            raise HTTPException(409, str(exc)) from exc

    @app.post(prefix + "/record/stop")
    def record_stop(session_id: str, response: Response):
        return jobs.record_status(record_session(session_id, response), stop=True)

    @app.get(prefix + "/record/status")
    def record_status(session_id: str, response: Response):
        return jobs.record_status(record_session(session_id, response))

    @app.get(prefix + "/export")
    def export(session_id: str, response: Response):
        with jobs.lock:
            reader = session(session_id, response)
            try:
                result = jobs.start_export(reader)
            except RuntimeError as exc:
                raise HTTPException(409, str(exc)) from exc
        if result["state"] == "exporting":
            response.status_code = 202
        return result

    @app.get(prefix + "/export/status")
    def export_status(session_id: str, response: Response):
        return jobs.export_status(session(session_id, response).session_id)

    @app.delete(prefix + "/recent")
    def recent(session_id: str, response: Response,
               body: Annotated[DeleteRecentRequest | None, Body()] = None,
               minutes: Annotated[float, Query(gt=0, allow_inf_nan=False)] = 5):
        reader = session(session_id, response)
        with jobs.lock:
            if (jobs.record_status(reader.session_id)["state"] in ACTIVE_RECORDING
                    or jobs.export_status(reader.session_id)["state"] == "exporting"):
                raise HTTPException(409, "Wait for capture, indexing or export to finish")
            try:
                result = delete_recent(reader, pack_path(sessions.root, reader.session_id),
                                       body.since_ms if body else None, minutes)
            except PermissionError as exc:
                raise HTTPException(503, "A media file is locked. Retry to finish physical deletion.") from exc
            jobs.exports.pop(reader.session_id, None)
            return result

    return app


app = create_app()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000)
