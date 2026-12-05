"""Clip manifest: path helpers and read/write for ``clips.json``.

Schema::

    {
      "session_id": str,
      "clip_count": int,
      "meta": {source_video, source_duration, duration_source, pre_roll,
               post_roll, min_duration, max_clips, mode, candidates_path},
      "clips": [{candidate_id, rank, score, requested_start, requested_end,
                 clip_start, clip_end, duration, actual_duration, status,
                 mode, output, error, ...}]
    }
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict

from ..storage import fsutil
from ..storage.paths import processed_dir

FILENAME = "clips.json"


def clips_manifest_path(root: Path, session_id: str) -> Path:
    """Path to the clip manifest file for one session."""
    return processed_dir(root, session_id) / FILENAME


def write_manifest(path: Path, payload: Dict[str, Any]) -> None:
    fsutil.write_json(path, payload)


def read_manifest(path: Path) -> Dict[str, Any]:
    return fsutil.read_json_dict(path)
