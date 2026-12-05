"""The GUI's project model: one root folder and the sessions under it."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional

from ...config import Settings, load_settings, save_settings, settings_path
from .session import SessionSnapshot, discover_session_ids, load_session


@dataclass
class Project:
    """A workspace root plus its cached session snapshots."""

    root: Path
    settings: Settings = field(default_factory=Settings)
    sessions: List[SessionSnapshot] = field(default_factory=list)

    @classmethod
    def open(cls, root: Path) -> "Project":
        root = Path(root)
        project = cls(root=root)
        project.reload_settings()
        project.refresh()
        return project

    def reload_settings(self) -> Settings:
        self.settings = load_settings(settings_path(self.root))
        return self.settings

    def save_settings(self) -> Path:
        return save_settings(self.settings, settings_path(self.root))

    def refresh(self) -> List[SessionSnapshot]:
        self.sessions = [load_session(self.root, session_id)
                         for session_id in discover_session_ids(self.root)]
        return self.sessions

    def session(self, session_id: str) -> Optional[SessionSnapshot]:
        for snapshot in self.sessions:
            if snapshot.session_id == session_id:
                return snapshot
        return None

    @property
    def name(self) -> str:
        return self.root.name or str(self.root)

    def add_recent(self, session_id: str) -> None:
        recent = list(self.settings.get("general", "recent_projects") or [])
        recent = [entry for entry in recent if entry != session_id]
        recent.insert(0, session_id)
        self.settings.set("general", "recent_projects", recent[:20])
