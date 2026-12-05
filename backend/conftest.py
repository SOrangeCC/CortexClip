"""Root conftest: make ``app`` and ``tests`` importable under pytest.

The temporary-directory factory is replaced with a small workspace-local one.
pytest's built-in factory creates its base directory with ``mode=0o700``; under
the Windows file sandbox this project is developed in, such a directory cannot
be listed even by the process that created it, so every ``tmp_path`` fixture
would fail during setup.  Directories created with the default permissions are
usable, and keeping them under ``tests/.pytest-tmp`` also makes a failed run's
artifacts easy to inspect.
"""

from __future__ import annotations

import os
import re
import shutil
import sys
from pathlib import Path

import pytest

_ROOT = os.path.dirname(os.path.abspath(__file__))
_TESTS = os.path.join(_ROOT, "tests")
for _p in (_ROOT, _TESTS):
    if _p not in sys.path:
        sys.path.insert(0, _p)

_PYTEST_TMP = Path(_ROOT) / "tests" / ".pytest-tmp"


class _WorkspaceTempPathFactory:
    """A minimal ``tmp_path_factory`` that uses default directory permissions.

    Only the two public methods pytest's fixtures use are implemented, plus the
    retention attributes ``tmp_path`` reads during teardown.
    """

    _retention_policy = "all"
    _retention_count = 3

    def __init__(self, base: Path) -> None:
        self._base = Path(base)
        self._counter = 0

    def _trace(self, *args, **kwargs) -> None:  # pragma: no cover - debug hook
        pass

    def getbasetemp(self) -> Path:
        self._base.mkdir(parents=True, exist_ok=True)
        return self._base

    def mktemp(self, basename: str, numbered: bool = True) -> Path:
        base = self.getbasetemp()
        name = re.sub(r"[^\w.-]", "_", str(basename)).strip("._") or "tmp"
        if not numbered:
            path = base / name
            path.mkdir(parents=True, exist_ok=True)
            return path
        while True:
            self._counter += 1
            path = base / f"{name}{self._counter}"
            try:
                path.mkdir(parents=False, exist_ok=False)
                return path
            except FileExistsError:
                continue


@pytest.fixture(scope="session")
def tmp_path_factory():
    return _WorkspaceTempPathFactory(_PYTEST_TMP)


def pytest_sessionfinish(session, exitstatus) -> None:
    """Remove the workspace temp tree once the session is over."""
    shutil.rmtree(_PYTEST_TMP, ignore_errors=True)
