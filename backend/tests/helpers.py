"""Test helpers importable both under pytest and standalone.

Importing this module fixes ``sys.path`` so both ``app`` (the package) and its
sibling modules resolve no matter where the test is launched from.
"""

from __future__ import annotations

import inspect
import os
import sys
import tempfile
import traceback
from pathlib import Path

_THIS = os.path.dirname(os.path.abspath(__file__))
_ROOT = os.path.dirname(_THIS)
for _p in (_ROOT, _THIS):
    if _p not in sys.path:
        sys.path.insert(0, _p)


def run_standalone(module):
    """Run a module's ``test_*`` functions without pytest (fallback harness)."""
    tests = sorted(
        (n, f) for n, f in vars(module).items()
        if n.startswith("test_") and callable(f)
    )
    passed = failed = 0
    for name, f in tests:
        args = []
        for pname in inspect.signature(f).parameters:
            if pname == "tmp_path":
                args.append(Path(tempfile.mkdtemp()))
            else:
                args.append(None)
        try:
            f(*args)
            passed += 1
            print(f"PASS {name}")
        except Exception as e:  # noqa: BLE001
            failed += 1
            print(f"FAIL {name}: {e!r}")
            traceback.print_exc()
    print(f"\n{passed} passed, {failed} failed")
    return 1 if failed else 0
