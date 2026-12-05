"""Application settings: one JSON document, sectioned the way a user thinks.

Settings are preferences, not session state.  A session's artifacts live under
``processed/<session_id>/``; these values only decide where the application
looks and what defaults it offers.  Unknown sections and keys are rejected by
:meth:`Settings.set` so a typo is a message, not a setting that silently does
nothing.
"""

from __future__ import annotations

import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from ..storage import fsutil

SETTINGS_FILENAME = "settings.json"
SETTINGS_DIRNAME = ".cortexclip"

SECTION_LABELS: Tuple[Tuple[str, str], ...] = (
    ("general", "General"),
    ("media", "Media"),
    ("asr", "ASR"),
    ("subtitles", "Subtitles"),
)

DEFAULTS: Dict[str, Dict[str, Any]] = {
    "general": {
        "recent_projects": [],
        "ui_language": "zh_CN",
        "theme": "light",
    },
    "media": {
        "ffmpeg": "ffmpeg",
        "ffprobe": "ffprobe",
        "seek_step_seconds": 1.0,
        "nudge_step_seconds": 5.0,
        "volume": 0.8,
    },
    "asr": {
        "backend": "fake",
        "model_path": None,
        "device": "cpu",
        "runtime_path": None,
        "granularity": "range-level",
    },
    "subtitles": {
        "enabled": False,
        "mode": "none",
        "language": "zh",
    },
}


class SettingsError(ValueError):
    """A setting the application will not accept."""


def _defaults() -> Dict[str, Dict[str, Any]]:
    return {section: dict(values) for section, values in DEFAULTS.items()}


@dataclass
class Settings:
    """Sectioned preference store."""

    sections: Dict[str, Dict[str, Any]] = field(default_factory=_defaults)

    def get(self, section: str, key: str, default: Any = None) -> Any:
        return self.sections.get(section, {}).get(key, default)

    def set(self, section: str, key: str, value: Any) -> None:
        if section not in DEFAULTS:
            raise SettingsError(f"unknown settings section {section!r}")
        if key not in DEFAULTS[section]:
            raise SettingsError(f"unknown setting {section}.{key}")
        self.sections.setdefault(section, {})[key] = value

    def section(self, name: str) -> Dict[str, Any]:
        if name not in DEFAULTS:
            raise SettingsError(f"unknown settings section {name!r}")
        return dict(self.sections.get(name, {}))

    def to_dict(self) -> Dict[str, Dict[str, Any]]:
        merged = _defaults()
        for section, values in self.sections.items():
            if section in merged and isinstance(values, dict):
                merged[section].update(values)
        return merged

    @classmethod
    def from_dict(cls, raw: Dict[str, Any]) -> "Settings":
        sections = _defaults()
        for section, values in (raw or {}).items():
            if section in sections and isinstance(values, dict):
                sections[section].update(values)
        return cls(sections=sections)


def settings_path(root: Path) -> Path:
    return Path(root) / SETTINGS_DIRNAME / SETTINGS_FILENAME


def load_settings(path: Path) -> Settings:
    p = Path(path)
    if not p.exists():
        return Settings()
    try:
        return Settings.from_dict(fsutil.read_json_dict(p))
    except (ValueError, OSError):
        return Settings()


def save_settings(settings: Settings, path: Path) -> Path:
    out = Path(path)
    fsutil.write_json(out, settings.to_dict())
    return out


# --- bundled tools -----------------------------------------------------------

def app_folder() -> Optional[Path]:
    """The folder the packaged application lives in, or ``None`` from source."""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return None


def bundled_tool(name: str, root: Optional[Path] = None) -> Optional[str]:
    """A tool shipped beside the executable (or in ``tools/``), if one exists."""
    folders = []
    if root is not None:
        folders.append(Path(root))
    packaged = app_folder()
    if packaged is not None:
        folders.extend((packaged, packaged / "tools"))
    for folder in folders:
        for candidate in (folder / name, folder / f"{name}.exe"):
            if candidate.is_file():
                return str(candidate)
    return None


def media_command(settings: Settings, key: str, root: Optional[Path] = None) -> str:
    """Resolve ``ffmpeg`` / ``ffprobe``: an explicit path wins, else a bundled copy."""
    value = str(settings.get("media", key) or key).strip()
    if value.lower() in {key, f"{key}.exe"}:
        return bundled_tool(key, root) or value
    return value
