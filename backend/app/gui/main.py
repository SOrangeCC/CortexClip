"""``python -m app.gui`` -- the CortexClip desktop shell.

Qt is imported here, never from :mod:`app` or the CLI.  The window is a
skeleton: project selection, one session's player/timeline/candidates, a
read-only export plan, and settings.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Optional, Sequence

from ..config import load_settings, settings_path
from ..i18n import load_language_from_settings


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="cortex-clip-gui")
    parser.add_argument("--root", type=Path, default=Path.cwd(),
                        help="workspace root to open")
    args = parser.parse_args(argv)

    from PySide6.QtWidgets import QApplication

    from .qt.main_window import MainWindow

    app = QApplication.instance() or QApplication(sys.argv[:1])
    app.setApplicationName("CortexClip")

    settings = load_settings(settings_path(args.root))
    load_language_from_settings(settings)

    window = MainWindow()
    if Path(args.root).exists():
        try:
            window.open_project(Path(args.root))
        except Exception as error:  # an unreadable root must not stop the shell
            window.statusBar().showMessage(f"{args.root}: {error}")
    window.show()
    return app.exec()


if __name__ == "__main__":  # pragma: no cover - module entry point
    raise SystemExit(main())
