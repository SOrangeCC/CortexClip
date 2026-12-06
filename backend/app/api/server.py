"""Run the local capture API with python -m app.api.server."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import time
from contextlib import asynccontextmanager
from io import BytesIO
from pathlib import Path
from threading import RLock
from typing import Annotated
from urllib.parse import quote, unquote, urlsplit

from anyio import CancelScope
from fastapi import Body, FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool
from starlette.responses import FileResponse
from starlette.staticfiles import StaticFiles

from ..config.settings import SETTINGS_DIRNAME
from ..privacy_mode import get_privacy_manager
from ..storage import fsutil
from . import search
from .jobs import Jobs
from .memory_pack import pack_path
from .privacy import delete_recent
from .schemas import (
    ChatRecallRequest,
    DeleteRecentRequest,
    GlobalPrivacyShieldState,
    HardwareDecayRequest,
    HardwareSessionRequest,
    PrivacyModeRequest,
    PrivacyShieldCustomAppRequest,
    PrivacyShieldUpdateRequest,
    RecallRequest,
    RecordRequest,
    ReviewRequest,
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
_SHOWCASE_GET_RE = re.compile(
    r"^/api/sessions/[^/]+/(?:timeline|graph|proactive-hint|consolidate|frames/[^/]+)$"
)
_SHOWCASE_FRAME_RE = re.compile(r"^/api/sessions/([^/]+)/frames/([^/]+)$")
_SHOWCASE_POST_RE = re.compile(r"^/api/sessions/[^/]+/recall$")


def _is_showcase_readonly_route(method: str, path: str) -> bool:
    verb = method.upper()
    if verb == "OPTIONS":
        return path.startswith("/api/")
    if verb == "GET":
        return (
            path in {"/api/sessions", "/api/hardware/status", "/api/hardware/session"}
            or _SHOWCASE_GET_RE.fullmatch(path) is not None
        )
    if verb == "HEAD":
        return _SHOWCASE_FRAME_RE.fullmatch(path) is not None
    if verb == "POST":
        return _SHOWCASE_POST_RE.fullmatch(path) is not None
    return False


def _resize_frame_jpeg(path: Path, width: int, quality: int) -> bytes | None:
    try:
        from PIL import Image

        with Image.open(path) as img:
            rgb = img.convert("RGB")
            rgb.thumbnail((width, width))
            buf = BytesIO()
            rgb.save(buf, format="JPEG", quality=quality)
            return buf.getvalue()
    except Exception:
        return None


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
    shield_path = sessions.root / SETTINGS_DIRNAME / "global-privacy-shield.json"
    jobs = Jobs(sessions.root)
    hardware_lock = RLock()
    decay_step: int = 0
    override_mode: str | None = None
    override_until: float = 0.0
    override_msg: str = ""
    hardware_seq: int = 0
    hardware_action: str = ""
    ui_session_id: str | None = None
    showcase_enabled = os.environ.get("CORTEX_SHOWCASE_ENABLE") == "1"
    showcase_token = (os.environ.get("CORTEX_SHOWCASE_TOKEN") or "").strip()
    showcase_hosts = {
        (urlsplit(f"//{h.strip()}").hostname or h.strip()).lower()
        for h in (os.environ.get("CORTEX_SHOWCASE_HOSTS") or "").split(",")
        if h.strip()
    }
    showcase_public_origin = (os.environ.get("CORTEX_SHOWCASE_PUBLIC_ORIGIN") or "").strip().rstrip("/")

    def sign_frame(session_id: str, filename: str, exp: int) -> str:
        return hmac.new(
            showcase_token.encode("utf-8"),
            f"{session_id}:{filename}:{exp}".encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()[:32]

    def verify_frame_sig(session_id: str, filename: str, exp_raw: str | None, sig: str | None) -> bool:
        if not (showcase_enabled and showcase_token) or not isinstance(sig, str) or not sig:
            return False
        try:
            exp = int(exp_raw) if exp_raw is not None else -1
        except (TypeError, ValueError):
            return False
        if exp < int(time.time()):
            return False
        expected = sign_frame(session_id, filename, exp)
        return hmac.compare_digest(expected, sig)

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
        async def reject(status_code: int) -> Response:
            # Drain small request bodies before replying early so Windows/h11
            # sockets do not send a TCP RST while the client is still reading.
            try:
                content_length = int(request.headers.get("content-length") or 0)
            except ValueError:
                content_length = 0
            if 0 < content_length <= 65_536:
                try:
                    await request.body()
                except Exception:  # noqa: BLE001
                    pass
            return Response(status_code=status_code)

        auth_header = request.headers.get("authorization") or ""
        if auth_header[:7].lower() == "bearer ":
            candidate_token = auth_header[7:].strip()
        else:
            candidate_token = (request.headers.get("x-cortex-showcase-token") or "").strip()
        hostname = (request.url.hostname or "").lower()
        is_showcase_req = (
            (hostname not in LOOPBACK_HOSTS)
            or bool(candidate_token)
            or (request.query_params.get("sig") is not None)
        )
        if not is_showcase_req:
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
                return await reject(403)
            return await call_next(request)

        if not (showcase_enabled and showcase_token):
            return await reject(403)
        if hostname not in LOOPBACK_HOSTS and "*" not in showcase_hosts and hostname not in showcase_hosts:
            return await reject(403)
        if not _is_showcase_readonly_route(request.method, request.url.path):
            return await reject(403)
        if request.method == "OPTIONS":
            return await call_next(request)

        authorized = bool(candidate_token) and hmac.compare_digest(candidate_token, showcase_token)
        if not authorized and request.method in {"GET", "HEAD"}:
            frame_match = _SHOWCASE_FRAME_RE.fullmatch(request.url.path)
            if frame_match is not None:
                authorized = verify_frame_sig(
                    unquote(frame_match.group(1)),
                    unquote(frame_match.group(2)),
                    request.query_params.get("exp"),
                    request.query_params.get("sig"),
                )
        if not authorized:
            return await reject(401)
        request.state.showcase = True
        return await call_next(request)

    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=LOCAL_ORIGIN,
        allow_methods=["GET", "HEAD", "POST", "DELETE"],
        allow_headers=["Content-Type", "Authorization", "X-Cortex-Showcase-Token"],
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

    @app.get("/api/privacy/global-shield")
    def get_global_privacy_shield(response: Response) -> GlobalPrivacyShieldState:
        response.headers["Cache-Control"] = "no-store"
        try:
            return GlobalPrivacyShieldState.model_validate(fsutil.read_json(shield_path))
        except FileNotFoundError:
            return GlobalPrivacyShieldState(enabled=False)
        except (OSError, ValueError) as exc:
            raise HTTPException(500, "无法读取全局隐私盾设置") from exc

    @app.post("/api/privacy/global-shield")
    def set_global_privacy_shield(body: GlobalPrivacyShieldState) -> GlobalPrivacyShieldState:
        try:
            fsutil.write_json(shield_path, body.model_dump())
        except OSError as exc:
            raise HTTPException(500, "无法保存全局隐私盾设置") from exc
        get_privacy_manager().set_enabled(
            body.enabled,
            auto_start=False,
            stop_server_on_disable=False,
        )
        return body

    @app.get("/api/sessions")
    def list_sessions(response: Response):
        response.headers["Cache-Control"] = "no-store"
        with jobs.lock:
            available = {row["session_id"]: row for row in sessions.available()}
            for session_id, job in jobs.recordings.items():
                if session_id not in available and job["state"] in ACTIVE_RECORDING:
                    available[session_id] = dict(session_id=session_id, events=0, start_ms=None, end_ms=None)
            for session_id, row in available.items():
                row["record_state"] = jobs.record_status(session_id)["state"]
        return list(available.values())

    @app.get(prefix + "/timeline")
    def timeline(session_id: str, request: Request, response: Response, compact: bool = Query(default=False)):
        try:
            reader = session(session_id, response)
        except HTTPException as exc:
            if exc.status_code != 404 or jobs.record_status(session_id)["state"] not in ACTIVE_RECORDING:
                raise
            response.headers["Cache-Control"] = "no-store"
            response.headers["X-Cortex-Session"] = quote(session_id, safe="")
            return []
        if getattr(request.state, "showcase", False):
            origin = showcase_public_origin or str(request.base_url).rstrip("/")
            events = reader.timeline(origin, player_offsets=True)
            for event in events:
                frame_path = event.get("frame_path")
                if frame_path:
                    filename = unquote(frame_path.split("?", 1)[0].rsplit("/", 1)[-1])
                    exp = int(time.time()) + 900
                    sig = sign_frame(reader.session_id, filename, exp)
                    event["frame_path"] = f"{frame_path}?exp={exp}&sig={sig}&w=480"
            return search.compress_events(events) if compact else events
        origin = str(request.base_url).rstrip("/")
        # The existing browser player consumes clip-relative seconds. The
        # standalone JSON contract uses local HH:MM:SS for transcript times.
        player_offsets = is_browser_request(request)
        events = reader.timeline(origin, player_offsets=player_offsets)
        return search.compress_events(events) if compact else events

    @app.post(prefix + "/recall")
    def recall(session_id: str, body: RecallRequest, response: Response):
        events = session(session_id, response).timeline()
        if body.compact:
            events = search.compress_events(events)
        return search.recall_smart(body.query, events)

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

    @app.post(prefix + "/events/{event_id}/review")
    def review(session_id: str, event_id: int, body: ReviewRequest, response: Response):
        reader = session(session_id, response, fallback=False)
        try:
            return reader.review(event_id, body.reviewed_at)
        except KeyError as exc:
            raise HTTPException(404, "Memory event not found") from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.get(prefix + "/graph")
    def graph(session_id: str, response: Response, compact: bool = Query(default=False)):
        events = session(session_id, response).timeline()
        if compact:
            events = search.compress_events(events)
        return search.graph(events)

    @app.get(prefix + "/consolidate")
    def consolidate_readonly(session_id: str, response: Response):
        reader = session(session_id, response)
        with reader.lock:
            result = search.consolidate(reader.timeline(), reader.stats()["events"])
        stats = result["compression_stats"]
        stats["ratio"] = stats["redundancy_percent"]
        return result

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
    async def frame(
        session_id: str,
        filename: str,
        response: Response,
        request: Request,
        w: int | None = Query(default=None, ge=64, le=1920),
        q: int = Query(default=78, ge=30, le=95),
    ):
        reader = await run_in_threadpool(session, session_id, response, fallback=False)
        path = media_file(reader.directory, f"frames/{filename}", "frames")
        if not path or path.suffix.lower() not in {".jpg", ".jpeg", ".png"} or not path.is_file():
            raise HTTPException(404, "Frame not found")
        if await run_in_threadpool(reader.purge_pending, path):
            raise HTTPException(404, "Frame not found")
        if w is not None and request.method == "GET":
            resized = await run_in_threadpool(_resize_frame_jpeg, path, w, q)
            if resized is not None:
                headers = {k: v for k, v in response.headers.items() if k.lower() != "cache-control"}
                headers["Cache-Control"] = "private, max-age=300"
                return Response(content=resized, media_type="image/jpeg", headers=headers)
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
                    enable_asr=body.enable_asr,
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

    @app.get("/api/privacy-mode")
    def privacy_mode_status():
        return get_privacy_manager().status()

    @app.post("/api/privacy-mode")
    def privacy_mode_update(body: PrivacyModeRequest):
        try:
            result = get_privacy_manager().set_enabled(
                body.enabled,
                auto_start=body.auto_start,
                stop_server_on_disable=body.stop_server_on_disable,
                model_path=body.model_path,
                mmproj_path=body.mmproj_path,
                shield_presets=body.shield_presets,
                custom_apps=body.custom_apps,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        try:
            fsutil.write_json(shield_path, {"enabled": bool(body.enabled)})
        except OSError:
            pass
        return result

    @app.get("/api/privacy-shield")
    def privacy_shield_status():
        return get_privacy_manager().shield_status()

    @app.put("/api/privacy-shield")
    @app.post("/api/privacy-shield")
    def privacy_shield_update(body: PrivacyShieldUpdateRequest):
        try:
            return get_privacy_manager().update_shield(
                presets=body.presets,
                custom_apps=body.custom_apps,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    @app.post("/api/privacy-shield/custom")
    def privacy_shield_add_custom(body: PrivacyShieldCustomAppRequest):
        return get_privacy_manager().update_shield(add_custom_app=body.app)

    @app.delete("/api/privacy-shield/custom")
    def privacy_shield_remove_custom(app: str = Query(..., min_length=1, max_length=160)):
        return get_privacy_manager().update_shield(remove_custom_app=app)

    @app.post("/api/recall/chat")
    def recall_chat(body: ChatRecallRequest):
        return search.recall_smart(body.query, body.events)

    return app


app = create_app()


if __name__ == "__main__":
    import uvicorn

    host = os.environ.get("CORTEX_HOST", "127.0.0.1")
    port = int(os.environ.get("CORTEX_PORT", "8000"))
    uvicorn.run(app, host=host, port=port)
