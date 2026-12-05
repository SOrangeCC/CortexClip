"""Atomic, crash-safe local storage.

The module surface is deliberately small: :mod:`app.storage.fsutil` owns the
write-temp-then-replace contract and the advisory lock, and
:mod:`app.storage.paths` owns the on-disk layout.
"""

from . import fsutil, paths

__all__ = ["fsutil", "paths"]
