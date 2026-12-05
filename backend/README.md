# CortexClip

**A local, multimodal episodic-memory terminal for Windows 11.**

CortexClip is an early-stage desktop and command-line toolkit for capturing or
importing local media and turning it into a small set of reviewable moments:
screen keyframes, audio, a SQLite timeline, candidate windows, a human review
pass, transcripts, clips, and editor interchange files. Everything runs on the
machine; there is no account, network service, or cloud upload in the core.

> **Status: `0.1.0-alpha` prototype skeleton.** The capture layer, data model,
> storage, pipeline, review package, export writers, CLI, and a four-page
> PySide6 shell exist. There is no capture UI yet, no Bilibili integration, and
> no automatic highlight model. Candidate windows are supplied as JSON.

## What works today

| Layer | Behaviour |
| --- | --- |
| Capture | `capture` records screen keyframes (duplicate-suppressed JPEGs) and wall-clock audio chunks into `sessions/<id>/`, with one SQLite `memory.db` timeline |
| Capture indexing | `asr-session` writes aligned transcripts into `memory.db`; `index-session` merges speech with vision summaries |
| Live API | FastAPI serves timeline, recall, stars, graph, consolidation, hints, frames, and capture controls on loopback |
| Session model | `session.json` manifest with ordered media segments and a canonical session clock; gaps are reported, never silently closed |
| Candidates | `candidates.json` windows are normalized, ranked, deduplicated, and validated |
| Review | `prepare-review` writes `review.json` + `review.md`; a person sets `selected` / `maybe` / `rejected`, priority, notes, and an adjusted window |
| ASR | Range planning, audio extraction, fake/reference backends, optional Qwen3-ASR backend, transcript JSONL, optional word alignment |
| Clips | Plan and extract MP4 clips with padding, clamping, dedup, and a `clips.json` manifest |
| Export | SRT sidecars, FCPXML, and OTIO timelines that preserve segment boundaries |
| Pipeline | `run-pipeline` runs `asr-ranges → asr-audio → asr-transcribe → cut-clips`, writes `pipeline.json`, and returns stable exit codes |
| GUI | Plain-PySide6 shell with Project, Review, Export, and Settings pages; Qt-free `app/gui/core/` |

The GUI is deliberately a skeleton. It opens a workspace, lists sessions,
renders candidates and the timeline, and exposes the review/export surfaces; it
does not add a capture page, model management, or editing features.

## Requirements

### Live API and local models

Run these commands from `CortexClip/backend` in the Windows desktop session.
Use a version of FFmpeg that lists the `whisper` filter and put both `ffmpeg`
and `ffprobe` on PATH. Put a local whisper.cpp GGML model at the ASR model path.

```powershell
python -m pip install -e ".[api,capture]"
$env:CORTEX_ASR_MODEL = (Resolve-Path '.scratch/models/ggml-tiny.bin').Path
$env:CORTEX_VLM_ENDPOINT = 'http://127.0.0.1:11434/v1'
$env:CORTEX_VLM_SERVER_MODEL = 'qwen3.5:9b'
$env:CORTEX_VLM_TIMEOUT = '180'
python -m app.cli.main doctor --probe
python -m app.api.server
```

The doctor reports desktop access, available audio devices, FFmpeg and Whisper
support, and the configured models. With `--probe` it captures one screen frame
and samples the audio device in memory, and checks loopback model lists. Status
`degraded` indicates that some features are unavailable or using a fallback.

FastAPI listens at `http://127.0.0.1:8000` with interactive docs at `/docs`.
Set `CORTEX_ROOT` to use a different capture root. Select **Live** in the
frontend to read a capture. Timeline and analysis requests with unknown IDs use
the latest available capture, with the resolved ID in `X-Cortex-Session`.
For the legacy frontend, `demo-session-001` keeps its first resolved session
for the life of the server so a star click targets the original timeline.
Use the actual session ID from `GET /api/sessions` for control requests.
Timeline responses to the localhost browser include
clip-relative ASR offsets for the existing player. Standalone requests get
local `HH:MM:SS` transcript times and a consolidation `ratio` between 0 and 1.
Both callers receive `redundancy_percent` on consolidation.

To index an existing capture, run ASR before rebuilding its visual index:

```powershell
python -m app.cli.main asr-session capture-demo-voice --backend whisper --force
python -m app.cli.main index-session capture-demo-voice --vlm-backend openai --force
```

`asr-session --backend fake` and `index-session --mock-vlm` are offline smoke
tests. For OpenAI-compatible speech recognition set `CORTEX_ASR_BACKEND=openai`,
`CORTEX_ASR_ENDPOINT`, `CORTEX_ASR_SERVER_MODEL`, and optionally
`CORTEX_ASR_API_KEY`. An OpenDev vision endpoint uses the VLM variables above
and optionally `CORTEX_VLM_API_KEY`. The existing
`CORTEX_VLM_ALLOW_REMOTE=1` setting authorizes sending capture evidence beyond
loopback.

The session routes below are relative to `/api/sessions/{session_id}`.

| Operation | Request |
| --- | --- |
| Start capture | `POST /record/start` with `{"duration":null,"interval":2}`. A null duration records until stopped. Optional `exclude_processes` and `exclude_window_titles` apply for the full run. |
| Stop capture | `POST /record/stop`, then poll `GET /record/status` through `stopping` and `indexing` to `stopped` or `failed`. |
| Export | `GET /export` starts a background job and returns 202. Poll `GET /export/status` for `ready`, the local ZIP path, and `download_url`. The download is available from the same service run. Clips use captured keyframes and available audio. |
| Forget recent | `DELETE /recent?minutes=5` removes the last five minutes of captured evidence. A JSON body with `since_ms` supports an explicit millisecond cutoff. An overlapping audio chunk is removed in full, and the generated pack is invalidated. If the OS locks a file, the API returns 503 and withholds the affected files until the deletion can be retried. |

The frontend's Live mode uses the listed session IDs for recording, export and
deletion. Run the frontend on a localhost HTTP port with the API on port 8000.

Window exclusions match the foreground executable name (the `.exe` suffix is
optional) or a literal substring of its title, ignoring case. For example
`{"exclude_processes":["WeChat.exe"],"exclude_window_titles":["Personal Vault"]}`.
The CLI equivalents are `--exclude-process` and `--exclude-window-title`.
When any exclusion is active, CortexClip skips matching or unidentified
foreground windows and disables audio for the run. A foreground window switch
during a screenshot discards that frame. The screenshot still covers the
selected display, so private windows visible in the background remain in scope.

### Desktop and CLI

- **Windows 11**
- **Python 3.14** (`>=3.14,<3.15`)
- **FFmpeg** on `PATH` for audio extraction, capture audio and clip cutting
  (`ffmpeg`, `ffprobe`). The offline test suite does not need it.
- **PySide6** only for the desktop shell: `pip install -e ".[gui]"`
- Optional capture stack: `pip install -e ".[capture]"` (`mss`, Pillow)
- Optional ASR stack: `pip install -e ".[asr]"` (NumPy, PyTorch, Transformers)

The core CLI, storage, review, pipeline, and export code are standard-library
only. Capture uses the standard-library `sqlite3` module for `memory.db`;
derived artifacts are atomic JSON/JSONL files.

## Install

```powershell
git clone <this-repository> CortexClip
cd CortexClip
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -e ".[dev]"
```

For the desktop shell:

```powershell
python -m pip install -e ".[gui]"
python -m app.gui --root .
```

For capture:

```powershell
python -m pip install -e ".[capture]"
```

## Quick start (CLI)

Capture a session (screen keyframes + system audio, SQLite timeline):

```powershell
python -m app.cli.main --root . capture --duration 60 --interval 3
```

This writes `sessions/<session_id>/memory.db`, `frames/*.jpg`, and
`audio/*.mkv` (one FFmpeg chunk per file). Use `--no-screen` for audio only or
`--no-audio` for screen only.

The review pipeline consumes a workspace containing
`processed/<session_id>/`. Create a minimal session and a candidate document:

```text
workspace/
├─ media/
│  └─ take-01.mp4
└─ processed/
   └─ s1/
      ├─ session.json
      └─ candidates.json
```

`session.json`:

```json
{
  "schema_version": "1.0",
  "session_id": "s1",
  "source_label": "Camera",
  "segment_seconds": 1200.0,
  "segments": [
    {
      "index": 1,
      "path": "../../media/take-01.mp4",
      "duration_seconds": 120.0,
      "status": "complete",
      "session_start": 0.0,
      "session_end": 120.0
    }
  ]
}
```

`candidates.json`:

```json
{
  "stream_duration": 120.0,
  "candidates": [
    {"start": 10.0, "end": 22.5, "rank": 1, "score": 0.9, "label": "opening"}
  ]
}
```

Then:

```powershell
# Plan/extract clips from the candidate windows
python -m app.cli.main --root . cut-clips --session-id s1 --video media/take-01.mp4

# Build ASR ranges and transcribe with the deterministic fake backend
python -m app.cli.main --root . build-asr-ranges --session-id s1
python -m app.cli.main --root . transcribe --session-id s1 --asr-backend fake

# Create a human review package, edit it, then apply the decisions
python -m app.cli.main --root . prepare-review --session-id s1
python -m app.cli.main --root . apply-review --session-id s1 --review processed/s1/review/review.json

# Or run several stages at once
python -m app.cli.main --root . run-pipeline --session-id s1 --video media/take-01.mp4
```

`cut-clips` requires FFmpeg. `transcribe --asr-backend fake` is deterministic and
offline; `reference` and `qwen3-asr` are optional backends.

## CLI commands

| Command | Purpose |
| --- | --- |
| `capture` | Record screen keyframes + audio chunks and write a SQLite timeline |
| `cut-clips` | Plan and extract clips from `candidates.json` |
| `build-asr-ranges` | Turn candidate windows into `asr_ranges.json` |
| `extract-asr-audio` | Cut per-range WAV files with FFmpeg |
| `transcribe` | Transcribe ranges and append `transcripts.jsonl` |
| `run-pipeline` | Run a stage range and write `pipeline.json` |
| `prepare-review` | Build `review/review.json` + `review.md` |
| `apply-review` | Write `reviewed_candidates.json` from human decisions |
| `status` | Print the last pipeline run for a session |

Common flags: `--root <workspace>`, `--session-id <id>`, `--force`,
`--from-stage`, `--to-stage`, `--dry-run`.

Exit codes: `0` success, `2` prerequisite missing/blocked, `3` a stage failed,
`4` hardware/backend unavailable.

## Artifacts

A capture session is raw material and lives under `sessions/<session_id>/`:

```text
sessions/<session_id>/
  memory.db               SQLite timeline (WAL): ticks, frames, audio, run metadata
  frames/*.jpg            duplicate-suppressed screen keyframes
  audio/*.mkv             wall-clock audio chunks
```

Derived artifacts live under `processed/<session_id>/`:

```text
session.json              session manifest and canonical clock
candidates.json           candidate windows (input)
review/
  review.json             machine evidence + human decisions
  review.md               human-readable review sheet
  reviewed_candidates.json
asr_ranges.json           ranges derived from candidates
audio/                    per-range WAV files
asr_raw/                  raw backend output per range
transcripts.jsonl         append-only transcript segments
asr_status.json           per-range transcription status
alignments.jsonl          optional word-level alignments
aligned_raw/              raw alignment output per range
aligned_status.json
clips.json                clip manifest
clips/*.mp4               extracted clips
pipeline.json             last pipeline run document
```

Writes go through `app/storage/fsutil.py`: temp file → `fsync` → `os.replace`,
with an advisory lock and JSONL append+`fsync`.

## Architecture

```text
app/
├─ cli/          argparse subcommands; no Qt
├─ config/       sectioned settings under <root>/.cortexclip/settings.json
├─ storage/      atomic file primitives, workspace and capture paths
├─ capture/      screen keyframes, audio chunks, SQLite timeline
├─ session/      manifest, segment model, canonical timeline
├─ candidates.py candidate-window normalization
├─ review/       review package, decisions, markdown rendering
├─ asr/          ranges, audio, backends, transcripts, alignment
├─ clips/        planning, FFmpeg extraction, clip manifest
├─ export/       SRT, FCPXML, OTIO writers
├─ pipeline/     stage registry, runner, status document
├─ gui/core/     Qt-free project/session/review facades
├─ gui/qt/       PySide6 pages, widgets, player, job bridge
├─ i18n/         en_US.json / zh_CN.json
└─ timefmt.py    clock/duration parsing and formatting
```

Design invariants:

1. **The core is Qt-free.** `app.gui.core` and every module below it can be
   imported and tested without PySide6.
2. **The session clock is canonical.** Media segments are placed on one
   timeline; gaps and offsets are explicit (`no_silent_offset`).
3. **A person decides.** Machine candidates are evidence; only review
   decisions produce clips or editor timelines.
4. **Writes are atomic and resumable.** Status documents let a run resume
   without reprocessing finished ranges.
5. **Tests are offline.** No network, GPU, or real media are required.

## Tests

```powershell
python -m pytest -q
python -m compileall -q app tests
```

The suite uses a deterministic fake ASR backend and stubs FFmpeg extraction;
FFmpeg-dependent checks skip cleanly when the binaries are absent. Capture tests
inject a fake screen grabber and recorder, so they need neither a desktop nor a
real audio device. GUI tests skip when PySide6 is not installed, or run
offscreen with:

```powershell
$env:QT_QPA_PLATFORM = "offscreen"
python -m pytest -q tests/test_gui_smoke.py
```

## License

GPL-3.0-or-later. See [`LICENSE`](LICENSE) and
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

CortexClip is derived from the Orange BliveClip codebase. The Bilibili API,
danmaku, livestream-recording, and highlight-analysis modules were removed; the
local screen/audio capture layer in `app/capture/` is part of CortexClip. No
third-party source or binary is vendored in this repository.
