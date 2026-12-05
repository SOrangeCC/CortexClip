# Third-party notices

CortexClip is distributed under **GPL-3.0-or-later** (see `LICENSE`). It is
derived from the Orange BliveClip codebase. The Bilibili API, danmaku,
livestream-recording, and highlight-analysis modules were removed; the local
screen/audio capture layer in `app/capture/` is part of CortexClip.

No third-party source code or binary is vendored in this repository. The
components below are installed separately by the user or resolved from `PATH`.

## How each component reaches a user

| Channel | Components |
|---|---|
| **Committed into this repository** | nothing — no third-party source or binary is vendored |
| **Installed from `pyproject.toml`** | PySide6 / shiboken6 (GUI extra); NumPy, PyTorch, Transformers (ASR extra); pytest (dev extra) |
| **Expected on the machine** | FFmpeg (`ffmpeg`, `ffprobe`) on `PATH`, only for audio extraction and clip cutting |
| **Optional model download** | Qwen3-ASR weights, only when the `qwen3-asr` backend is selected; not included |

## Python runtime — desktop shell

Imported only by `app/gui/qt/` when the GUI extra is installed.

| Component | Licence | Note |
|---|---|---|
| PySide6, PySide6-Essentials, PySide6-Addons | `LGPL-3.0-only OR GPL-2.0-only OR GPL-3.0-only` | The Qt for Python bindings. This project takes the GPL-3.0 branch, consistent with its own GPL-3.0-or-later licence. |
| shiboken6 | `LGPL-3.0-only OR GPL-2.0-only OR GPL-3.0-only` | The binding generator/runtime shipped with PySide6. |

The exact licence text and metadata ship inside each wheel (`.dist-info` and
the wheel's `licenses/` directory). CortexClip does not modify or redistribute
these packages.

## Python runtime — capture (optional)

Imported only by `app/capture/` when the capture extra is installed.

| Component | Licence | Note |
|---|---|---|
| mss | MIT | Cross-platform screen grabs for keyframes. Imported lazily. |
| Pillow | HPND (Pillow licence) | JPEG encoding and perceptual hashing for duplicate suppression. Imported lazily. |

Capture writes only the user's own screenshots and audio chunks. `mss` and
Pillow are not required for the review pipeline or the offline tests.

## Python runtime — speech-to-text (optional)

Imported only by `app/asr/` when an optional backend is used.

| Component | Licence | Note |
|---|---|---|
| NumPy | `BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0` | Array maths for the optional ASR backends. |
| PyTorch | BSD-3-Clause | Model execution for the Qwen3-ASR backend. |
| Transformers | Apache-2.0 | Tokenizer/model loading for the Qwen3-ASR backend. |
| Qwen3-ASR model weights | Apache-2.0 (per the model card) | **Not included in this repository.** Downloaded separately by the user; the weights remain under their own terms. |

The core CLI, storage, review, pipeline, clips, and export modules are
standard-library only and do not require any of the packages above.

## FFmpeg

`app/asr/audio.py`, `app/capture/audio_recorder.py` and `app/clips/extract.py`
shell out to `ffmpeg` / `ffprobe`, resolved with `shutil.which` (i.e. through
`PATH`). No FFmpeg binary is committed here, no FFmpeg library is linked or
compiled into this code, and no developer path is hard-coded.

| Item | Value |
|---|---|
| Relation to this program | Separate process, argument-vector interface. Media files it writes are the user's own files, not a work produced by combining FFmpeg's code with ours. |
| Licence | Depends on the build the user installs. FFmpeg builds without `--enable-gpl` and without `--enable-nonfree` are LGPL; GPL builds are GPL. Check `ffmpeg -version` for the build's configuration banner. |
| What ships with CortexClip | Nothing. The user installs FFmpeg or provides it on `PATH`. |

## Test and build tooling

| Component | Licence | Use |
|---|---|---|
| pytest | MIT | Offline test suite (`.[dev]`) |
| Pillow | HPND (Pillow licence) | Building synthetic frames in the offline capture tests (`.[dev]`) |
| setuptools | MIT | Build backend declared in `pyproject.toml` |

These are development dependencies. They are not imported by the application at
runtime.

## Historical notice

Earlier revisions of this project shipped a PySide6-Fluent-Widgets /
PySideSix-Frameless-Window / pywin32 GUI stack and a bundled FFmpeg runtime.
Those components are **not** used by the CortexClip skeleton: the desktop shell
imports plain PySide6 only, and FFmpeg is an external `PATH` dependency. Any
licence text for those earlier components in old release artifacts does not
apply to this source tree.
