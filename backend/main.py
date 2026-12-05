#!/usr/bin/env python3
"""Entry point for the CortexClip command line (same parser as ``cortex-clip``).

Run with a subcommand, e.g.::

    python main.py --root data run-pipeline --session-id demo --video clip.mp4
"""

from __future__ import annotations

import sys

from app.cli.main import main

if __name__ == "__main__":
    sys.exit(main())
