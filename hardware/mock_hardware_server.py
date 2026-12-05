"""On Windows press 1–4 to select a mode, or POST /mock/mode?mode=SLEEP."""
import sys
from threading import Thread
from typing import Annotated, Literal

import uvicorn
from fastapi import Body, FastAPI, HTTPException

app = FastAPI()
Mode = Literal["REC", "DEJA_VU", "PRIVACY", "SLEEP"]
modes = ("REC", "DEJA_VU", "PRIVACY", "SLEEP")
state = dict(mode="REC", salience=65, mem_count=12, similarity=91, msg="CORS Error", progress=75)
decay_level = 0


@app.get("/api/hardware/status")
async def status():
    return state.copy()


@app.post("/mock/mode")
async def set_mode(mode: Mode):
    state["mode"] = mode
    print(f"MODE {mode}", flush=True)
    return state.copy()


@app.post("/api/sessions/{session_id}/events/latest/star")
async def star(session_id: str):
    print(f"STAR {session_id}", flush=True)
    return {"ok": True}


@app.post("/api/sessions/{session_id}/forget-recent")
@app.delete("/api/sessions/{session_id}/recent")
async def forget(session_id: str):
    state["mode"] = "PRIVACY"
    print(f"FORGET_5M {session_id}", flush=True)
    return {"ok": True}


@app.post("/api/sessions/{session_id}/consolidate")
async def consolidate(session_id: str):
    state["mode"] = "SLEEP"
    print(f"SLEEP {session_id}", flush=True)
    return {"ok": True, "mode": "SLEEP"}


@app.post("/api/hardware/decay")
async def decay(delta: Annotated[int, Body(embed=True, strict=True)]):
    global decay_level
    if delta not in (-1, 1):
        raise HTTPException(422, "delta must be +1 or -1")
    decay_level += delta
    print(f"DECAY:{delta:+d} level={decay_level}", flush=True)
    return {"ok": True, "decay": decay_level}


def keyboard():
    import msvcrt
    print("1 REC | 2 DEJA_VU | 3 PRIVACY | 4 SLEEP", flush=True)
    while (key := msvcrt.getwch()) != "\x03":
        if key in {"1", "2", "3", "4"}:
            state["mode"] = modes[int(key) - 1]
            print(state["mode"], flush=True)


if __name__ == "__main__":
    if sys.platform == "win32" and sys.stdin.isatty():
        Thread(target=keyboard, daemon=True).start()
    uvicorn.run(app, host="0.0.0.0", port=8000)
