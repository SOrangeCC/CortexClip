"""GUI-facing settings helpers.

The settings model itself is Qt-free and lives in :mod:`app.config.settings`;
this module only re-exports it so GUI code has one import path.
"""

from __future__ import annotations

from ...config import (
    DEFAULTS,
    SECTION_LABELS,
    Settings,
    SettingsError,
    bundled_tool,
    load_settings,
    media_command,
    save_settings,
    settings_path,
)

__all__ = [
    "DEFAULTS",
    "SECTION_LABELS",
    "Settings",
    "SettingsError",
    "bundled_tool",
    "load_settings",
    "media_command",
    "save_settings",
    "settings_path",
]
