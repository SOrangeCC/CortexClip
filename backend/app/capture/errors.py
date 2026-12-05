"""Capture failures with a meaning the CLI can act on.

A capture run has two ways to fail that are not bugs: the machine has no
capture backend (``mss`` is not installed, there is no desktop, FFmpeg is
missing, no audio device exists), or a capture backend is present but could not
produce media.  Keeping those apart from ordinary programming errors lets the
CLI answer "a prerequisite is missing" instead of printing a traceback, which
matters on the headless machines this project is tested on.
"""

from __future__ import annotations


class CaptureError(RuntimeError):
    """A capture step could not be completed."""


class CaptureUnavailable(CaptureError):
    """A capture backend is not available in this environment.

    The CLI maps this to its ``prerequisite missing`` exit code.  It is a normal
    outcome on CI: no display, no WASAPI loopback device, no FFmpeg on ``PATH``.
    """
