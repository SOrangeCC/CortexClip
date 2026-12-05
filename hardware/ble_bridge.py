"""CortexClip BLE bridge. Install bleak, then run python ble_bridge.py --help."""

import argparse
import asyncio
import json
import logging
import os
import time
import urllib.error
from http.client import HTTPException
from urllib.parse import quote
from urllib.request import Request, urlopen

from bleak import BleakClient, BleakScanner
from bleak.exc import BleakError

NAME = "CortexClip-Terminal"
RX = "6e400002-b5a3-f393-e0a9-e50e24dcca9e"
TX = "6e400003-b5a3-f393-e0a9-e50e24dcca9e"
MODES = ("REC", "DEJA_VU", "PRIVACY", "SLEEP")
POLL_SECONDS = 0.6
MAX_PACKET = 180
SESSION_ROUTES = {
    "STAR": ("POST", "events/latest/star"),
    "FORGET_5M": ("DELETE", "recent"),
    "SLEEP": ("POST", "consolidate"),
}
DECAY = {"DECAY:+1": 1, "DECAY:-1": -1}
log = logging.getLogger("cortexclip")


def compact_status(status):
    mode = status.get("m") if isinstance(status, dict) and "m" in status else (
        status.get("mode") if isinstance(status, dict) else None
    )
    if not isinstance(status, dict) or mode not in MODES:
        raise ValueError("Missing or invalid status mode")

    def number(compact_key, legacy_key, maximum=100):
        key = compact_key if compact_key in status else legacy_key
        value = status.get(key, 0)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"Invalid status field {key}")
        return int(max(0, min(maximum, value)))

    packet = {
        "m": mode, "s": number("s", "salience"),
        "n": number("n", "mem_count", 2**31 - 1), "sim": number("sim", "similarity"),
        "msg": "", "p": number("p", "progress"),
    }
    message = status.get("msg", "")
    if not isinstance(message, str):
        raise ValueError("Invalid status field msg")
    # Measure serialized UTF-8, including JSON escapes. Never split a code point.
    packet["msg"] = message[:MAX_PACKET]
    while True:
        encoded = json.dumps(packet, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(encoded) <= MAX_PACKET:
            return encoded
        packet["msg"] = packet["msg"][:-1]


def resolve_session_id(base, configured=None, *, fallback="demo-session-001"):
    if isinstance(configured, str) and configured.strip():
        return configured.strip()
    try:
        with urlopen(base + "/api/hardware/session", timeout=1.5) as response:
            selected = json.loads(response.read(8192))
        if isinstance(selected, dict):
            session_id = selected.get("session_id")
            if isinstance(session_id, str) and session_id.strip():
                return session_id.strip()
    except (OSError, HTTPException, ValueError):
        pass
    try:
        with urlopen(base + "/api/sessions", timeout=2.0) as response:
            payload = json.loads(response.read(65536))
    except (OSError, HTTPException, ValueError) as error:
        log.warning("Failed to query %s/api/sessions (%s); falling back to %s", base, error, fallback)
        return fallback
    if isinstance(payload, list):
        for entry in payload:
            if isinstance(entry, dict):
                session_id = entry.get("session_id")
                if isinstance(session_id, str) and session_id.strip():
                    return session_id.strip()
    log.warning("No capture sessions found at %s/api/sessions; falling back to %s", base, fallback)
    return fallback


def _stop_recording_if_active(base, session, *, wait_seconds=8.0):
    encoded = quote(session, safe="")
    status_url = f"{base}/api/sessions/{encoded}/record/status"
    try:
        with urlopen(status_url, timeout=2.0) as response:
            state = json.loads(response.read(8192)).get("state")
    except (OSError, HTTPException, ValueError):
        return False

    if state not in {"recording", "stopping", "indexing"}:
        return False

    if state == "recording":
        stop_req = Request(f"{base}/api/sessions/{encoded}/record/stop", data=b"", method="POST")
        try:
            with urlopen(stop_req, timeout=2.0):
                pass
        except (OSError, HTTPException):
            return False

    deadline = time.monotonic() + wait_seconds
    while time.monotonic() < deadline:
        try:
            with urlopen(status_url, timeout=2.0) as response:
                state = json.loads(response.read(8192)).get("state")
        except (OSError, HTTPException, ValueError):
            return False
        if state not in {"recording", "stopping", "indexing"}:
            return True
        time.sleep(0.15)
    return False


def get_status(base, session=None):
    url = base + "/api/hardware/status"
    if session and session != "demo-session-001":
        url += f"?session_id={quote(session, safe='')}"
    with urlopen(url, timeout=1.2) as response:
        body = response.read(8193)
    if len(body) > 8192:
        raise ValueError("Hardware status exceeds 8192 bytes")
    return compact_status(json.loads(body))


def post_action(base, session, command):
    if command in DECAY:
        method = "POST"
        url = base + "/api/hardware/decay"
        body = json.dumps({"delta": DECAY[command]}).encode()
        headers = {"Content-Type": "application/json"}
    elif command == "STAR":
        method, route = SESSION_ROUTES[command]
        url = f"{base}/api/sessions/{quote(session, safe='')}/{route}"
        body = json.dumps({"starred": True}).encode()
        headers = {"Content-Type": "application/json"}
    elif command == "SLEEP":
        method, route = SESSION_ROUTES[command]
        url = f"{base}/api/sessions/{quote(session, safe='')}/{route}"
        body = b"{}"
        headers = {"Content-Type": "application/json"}
    elif command == "FORGET_5M":
        method, route = SESSION_ROUTES[command]
        url = f"{base}/api/sessions/{quote(session, safe='')}/{route}"
        body, headers = None, {}
    else:
        raise ValueError(f"Unknown hardware command {command!r}")
    request = Request(url, data=body, headers=headers, method=method)
    try:
        with urlopen(request, timeout=2) as response:
            return response.status
    except urllib.error.HTTPError as exc:
        if command == "FORGET_5M" and exc.code in {404, 409}:
            close_exc = getattr(exc, "close", None)
            if callable(close_exc):
                close_exc()
            if _stop_recording_if_active(base, session):
                retry = Request(url, data=body, headers=headers, method=method)
                with urlopen(retry, timeout=2) as response:
                    return response.status
        raise


async def forward_actions(queue, base, session, *, pinned=False):
    active_session = session
    while True:
        command = await queue.get()
        target_session = active_session
        if not pinned and command not in DECAY:
            resolved = await asyncio.to_thread(
                resolve_session_id, base, None, fallback=active_session,
            )
            if resolved != active_session:
                active_session = resolved
                target_session = resolved
                log.info("Switched active session to %s", active_session)
        try:
            code = await asyncio.to_thread(post_action, base, target_session, command)
            log.info("%s -> HTTP %d", command, code)
        except (OSError, HTTPException) as error:
            # A timed-out request may already have been applied by the backend.
            log.warning("%s -> HTTP failed, not replaying: %s", command, error)
        finally:
            queue.task_done()


async def sync_device(device, base, queue, session=None):
    loop = asyncio.get_running_loop()
    disconnected = asyncio.Event()

    def on_notify(_characteristic, data):
        try:
            lines = bytes(data).decode("ascii").splitlines()
        except UnicodeDecodeError:
            log.warning("Ignored a non-ASCII TX notification")
            return
        for line in lines:
            command = line.strip()
            if command in SESSION_ROUTES or command in DECAY:
                queue.put_nowait(command)
            elif command:
                log.warning("Ignored unknown TX command %r", command)

    def on_disconnect(_client):
        loop.call_soon_threadsafe(disconnected.set)

    async with BleakClient(device, disconnected_callback=on_disconnect) as client:
        await client.start_notify(TX, on_notify)
        log.info("Connected to %s (%s), subscribed to TX", NAME, device.address)
        had_status_error = False
        while client.is_connected and not disconnected.is_set():
            started = loop.time()
            try:
                payload = await asyncio.to_thread(get_status, base, session)
            except (OSError, HTTPException, ValueError) as error:
                if not had_status_error:
                    log.warning("Hardware status unavailable, retrying: %s", error)
                had_status_error = True
            else:
                if disconnected.is_set():
                    break
                # One GATT value per JSON document. Write-with-response permits
                # long writes when the platform negotiates a smaller ATT MTU.
                await asyncio.wait_for(client.write_gatt_char(RX, payload, response=True), 5)
                if had_status_error:
                    log.info("Hardware status recovered")
                had_status_error = False
                log.debug("RX wrote %d bytes", len(payload))
            remaining = started + POLL_SECONDS - loop.time()
            if remaining > 0:
                try:
                    await asyncio.wait_for(disconnected.wait(), remaining)
                except asyncio.TimeoutError:
                    pass


async def run(base, session=None):
    pinned = bool(isinstance(session, str) and session.strip())
    active_session = await asyncio.to_thread(resolve_session_id, base, session)
    status_session = active_session if pinned else None
    log.info("Using backend %s with session %s (pinned=%s)", base, active_session, pinned)
    commands = asyncio.Queue()
    sender = asyncio.create_task(forward_actions(commands, base, active_session, pinned=pinned))
    try:
        while True:
            try:
                log.info("Scanning for %s", NAME)
                device = await BleakScanner.find_device_by_name(NAME, timeout=6)
                if device is not None:
                    await sync_device(device, base, commands, status_session)
                    log.info("BLE disconnected")
            except (BleakError, OSError, asyncio.TimeoutError) as error:
                log.warning("BLE unavailable, reconnecting: %s", error)
            await asyncio.sleep(1)
    finally:
        sender.cancel()
        await asyncio.gather(sender, return_exceptions=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Sync the CortexClip BLE terminal with FastAPI.")
    parser.add_argument("--api-base", default="http://127.0.0.1:8000")
    parser.add_argument(
        "--session-id",
        default=os.environ.get("SESSION_ID") or None,
        help="Target capture session ID (defaults to SESSION_ID env var, or latest from /api/sessions)",
    )
    parser.add_argument("--verbose", action="store_true", help="Log each successful status write")
    options = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if options.verbose:
        log.setLevel(logging.DEBUG)
    try:
        asyncio.run(run(options.api_base.rstrip("/"), options.session_id))
    except KeyboardInterrupt:
        pass
