"""Desktop GUI layer.

Two halves, deliberately separated:

``app.gui.core``
    Qt-free application layer -- project/session snapshots, the review-store
    facade, interval maths, subtitle providers and the job runner.  Testable
    with the plain interpreter, no display, no PySide6.

``app.gui.qt``
    PySide6 widgets, the media player and the main window.  Importing
    :mod:`app.gui` never imports Qt, so the CLI and the core tests stay
    independent of the GUI dependency.

Entry point: ``python -m app.gui`` (requires PySide6).
"""

from __future__ import annotations

__all__ = ["main"]


def main(argv=None):
    """Import Qt lazily so ``import app.gui`` stays dependency-free."""
    from .main import main as _main

    return _main(argv)
