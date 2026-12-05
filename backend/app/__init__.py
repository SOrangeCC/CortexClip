"""CortexClip - a local multimodal episodic memory terminal.

CortexClip turns locally recorded or imported media into a searchable, reviewable
memory: sessions are segmented on one canonical clock, candidates are marked and
transcribed, and the moments a person selects are cut and exported.  Everything
runs on the machine: no account, no network client and no remote service.

The Qt-free layers (``app.cli``, ``app.storage``, ``app.clips``, ``app.asr`` and
``app.gui.core``) are importable without PySide6, so the same behaviour is
available from the terminal and from the desktop window.
"""

#: Single source of truth for the version.  ``pyproject.toml`` reads this value
#: (``[tool.setuptools.dynamic] version``); nothing else carries a copy.
__version__ = "0.1.0-alpha"
