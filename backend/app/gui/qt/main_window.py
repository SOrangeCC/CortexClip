"""The CortexClip main window: four pages and one job strip."""

from __future__ import annotations

from pathlib import Path
from typing import Optional

from PySide6.QtCore import Qt
from PySide6.QtWidgets import (
    QHBoxLayout,
    QListWidget,
    QMainWindow,
    QStackedWidget,
    QVBoxLayout,
    QWidget,
)

from ...i18n import tr
from ..core.project import Project
from .jobs_qt import JobBridge, JobPanel
from .pages import ExportPage, ProjectPage, ReviewPage, SettingsPage

PAGE_NAMES = ("project", "review", "export", "settings")


class MainWindow(QMainWindow):
    """Application shell: navigation, pages, and the shared job panel."""

    def __init__(self, parent: Optional[QWidget] = None) -> None:
        super().__init__(parent)
        self.setWindowTitle(tr("app_title"))
        self.resize(1280, 820)

        self.nav = QListWidget(self)
        self.nav.setFixedWidth(168)
        self.nav.addItems([
            tr("nav_project"), tr("nav_review"), tr("nav_export"), tr("nav_settings"),
        ])
        self.nav.currentRowChanged.connect(self._select_page)

        self.stack = QStackedWidget(self)
        self.project_page = ProjectPage(self)
        self.review_page = ReviewPage(self)
        self.export_page = ExportPage(self)
        self.settings_page = SettingsPage(self)
        for page in (self.project_page, self.review_page,
                     self.export_page, self.settings_page):
            self.stack.addWidget(page)

        self.bridge = JobBridge(self)
        self.job_panel = JobPanel(self.bridge, self)

        body = QWidget(self)
        body_layout = QHBoxLayout(body)
        body_layout.setContentsMargins(0, 0, 0, 0)
        body_layout.setSpacing(0)
        body_layout.addWidget(self.nav)
        body_layout.addWidget(self.stack, 1)

        layout = QVBoxLayout()
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(0)
        layout.addWidget(body, 1)
        layout.addWidget(self.job_panel)

        central = QWidget(self)
        central.setLayout(layout)
        self.setCentralWidget(central)

        self.project_page.projectOpened.connect(self._on_project_opened)
        self.project_page.sessionActivated.connect(self._on_session_activated)
        self.settings_page.settingsSaved.connect(self._on_settings_saved)
        self.nav.setCurrentRow(0)
        self.statusBar().showMessage(tr("status_no_project"))

    # --- project -------------------------------------------------------------

    def open_project(self, root: Path) -> Project:
        self.project_page.open_root(Path(root))
        project = self.project_page.project
        if project is None:
            raise RuntimeError(f"could not open project at {root}")
        return project

    def _on_project_opened(self, project: Project) -> None:
        self.review_page.set_project(project)
        self.export_page.set_project(project)
        self.settings_page.set_project(project)
        self.statusBar().showMessage(tr("msg_opened_project", name=project.name))

    def _on_session_activated(self, session_id: str) -> None:
        self.review_page.show_session(session_id)
        project = self.project_page.project
        if project is not None:
            snapshot = project.session(session_id)
            if snapshot is not None:
                self.export_page.set_snapshot(snapshot)
        self.statusBar().showMessage(tr("msg_session_selected", session=session_id))

    def _on_settings_saved(self) -> None:
        self.statusBar().showMessage(tr("msg_settings_saved"))

    # --- navigation ----------------------------------------------------------

    def _select_page(self, index: int) -> None:
        if 0 <= index < self.stack.count():
            self.stack.setCurrentIndex(index)

    def current_page_name(self) -> str:
        return PAGE_NAMES[self.stack.currentIndex()]

    def closeEvent(self, event) -> None:  # noqa: N802 - Qt naming
        self.bridge.cancel_all()
        super().closeEvent(event)
