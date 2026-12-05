"""Qt-free review-store facade over :mod:`app.review`.

The review package is the single place human decisions live.  The GUI asks this
module to load, edit and save it; no widget reads ``review.json`` directly.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional

from ...review import (
    Candidate,
    ReviewPackage,
    apply_review,
    effective_windows,
    open_package,
    prepare_review,
    save,
)
from ...review.package import REVIEW_JSON_NAME
from ...storage.paths import processed_dir

__all__ = [
    "Candidate",
    "ReviewPackage",
    "apply_review",
    "effective_windows",
    "load_review",
    "prepare_review",
    "review_path",
    "save_review",
    "selected_windows",
]


def review_path(root: Path, session_id: str) -> Path:
    return processed_dir(root, session_id) / "review" / REVIEW_JSON_NAME


def load_review(path: Path) -> ReviewPackage:
    return open_package(Path(path))


def save_review(package: ReviewPackage) -> Path:
    return save(package)


def selected_windows(package: ReviewPackage) -> List[Dict[str, Any]]:
    return effective_windows(package)
