import asyncio
import sqlite3
from contextlib import closing
from io import BytesIO
from threading import Event
from urllib.parse import urlsplit
from zipfile import ZipFile

import pytest

from test_capture_api import PREFIX, _seed, _wait, client


def test_memory_pack_download_lifecycle(tmp_path, client, monkeypatch):
    from app.api import jobs, memory_pack

    monkeypatch.setattr(memory_pack, "_clips", lambda *args: ([], "stub FFmpeg"))
    directory = _seed(tmp_path)
    route = f"{PREFIX}/{directory.name}/export"
    download = route + "/download"
    finish_export = Event()
    original_export = jobs.export_memory_pack

    def controlled_export(*args, **kwargs):
        assert finish_export.wait(3)
        return original_export(*args, **kwargs)

    monkeypatch.setattr(jobs, "export_memory_pack", controlled_export)

    status, headers, _ = client("GET", download)
    assert status == 404
    assert headers["Cache-Control"] == "no-store"
    assert client("GET", f"{PREFIX}/unknown/export")[0] == 404
    try:
        assert client("GET", route)[0] == 202
        pending = client("GET", route + "/status")[2]
        assert pending["state"] == "exporting"
        assert "download_url" not in pending
        assert client("GET", download)[0] == 409
    finally:
        finish_export.set()

    ready = _wait(client, route + "/status", "ready")
    assert urlsplit(ready["download_url"]).path == download
    assert client("GET", route)[2]["download_url"] == ready["download_url"]
    assert client("GET", f"{PREFIX}/unknown/export/download")[0] == 404

    status, headers, body = client("GET", download)
    assert status == 200
    assert headers.get_content_type() == "application/zip"
    assert headers["Cache-Control"] == "no-store"
    assert headers["Content-Disposition"] == f'attachment; filename="{directory.name}-memory-pack.zip"'
    with ZipFile(BytesIO(body)) as archive:
        assert {"manifest.json", "timeline.json"} <= set(archive.namelist())
    status, headers, body = client("HEAD", download)
    assert status == 200 and not body
    assert int(headers["Content-Length"]) > 0

    assert client("DELETE", f"{PREFIX}/{directory.name}/recent?minutes=5")[0] == 200
    assert client("GET", download)[0] == 404
    assert client("GET", route + "/status")[2]["state"] == "idle"


def test_download_rejects_a_pack_from_before_the_current_purge_revision(tmp_path, client, monkeypatch):
    from app.api import memory_pack

    monkeypatch.setattr(memory_pack, "_clips", lambda *args: ([], "stub FFmpeg"))
    directory = _seed(tmp_path)
    route = f"{PREFIX}/{directory.name}/export"
    assert client("GET", route)[0] == 202
    ready = _wait(client, route + "/status", "ready")
    path = urlsplit(ready["download_url"]).path

    # A purge can commit to SQLite before the OS allows removal of the old pack.
    with closing(sqlite3.connect(directory / "memory.db")) as db, db:
        db.execute("INSERT INTO capture_meta VALUES ('purge_revision', '1')")

    assert client("GET", path)[0] == 404
    assert client("GET", route + "/status")[2]["state"] == "idle"


def test_download_releases_lease_after_client_disconnect(tmp_path):
    from starlette.requests import ClientDisconnect

    from app.api.jobs import Jobs
    from app.api.server import _MemoryPackResponse

    session_id = "capture-api-test"
    jobs = Jobs(tmp_path)
    jobs.downloads[session_id] = 1
    path = tmp_path / "pack.zip"
    path.write_bytes(b"pack")
    response = _MemoryPackResponse(path, session_id, jobs, {})
    scope = {"type": "http", "method": "GET", "headers": [], "asgi": {"spec_version": "2.4"}}

    async def receive():
        return {"type": "http.disconnect"}

    async def send(message):
        raise ClientDisconnect()

    with pytest.raises(ClientDisconnect):
        asyncio.run(response(scope, receive, send))
    assert not jobs.download_active(session_id)
