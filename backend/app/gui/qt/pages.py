"""The four prototype pages: Project, Review, Export, Settings.

The pages are thin: they read a :class:`~app.gui.core.project.Project` snapshot
and call the Qt-free core.  Nothing here invents paths, parses JSON or starts a
thread of its own.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, Optional

from PySide6.QtCore import Qt, Signal
from PySide6.QtWidgets import (
    QComboBox,
    QFileDialog,
    QFormLayout,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QPushButton,
    QSplitter,
    QTableWidget,
    QTableWidgetItem,
    QVBoxLayout,
    QWidget,
)

from ...config import media_command
from ...review import open_package, prepare_review, save
from ...timefmt import format_clock
from ...i18n import tr
from ..core.project import Project
from ..core.review_store import effective_windows, review_path
from ..core.session import SessionSnapshot
from .widgets import CandidateTable, SessionTable, SessionTimelineWidget, VideoPlayerPanel


class ProjectPage(QWidget):
    """Pick a workspace root and list the sessions under it."""

    projectOpened = Signal(object)          # Project
    sessionActivated = Signal(str)

    def __init__(self, parent: Optional[QWidget] = None) -> None:
        super().__init__(parent)
        self.root_edit = QLineEdit(self)
        self.root_edit.setPlaceholderText(tr("project_root_placeholder"))
        self.browse_button = QPushButton(tr("browse_button"), self)
        self.open_button = QPushButton(tr("open_project_folder"), self)
        self.refresh_button = QPushButton(tr("reload_button"), self)
        self.status = QLabel(tr("status_no_project"), self)
        self.table = SessionTable(self)

        row = QHBoxLayout()
        row.addWidget(QLabel(tr("field_project_folder"), self))
        row.addWidget(self.root_edit, 1)
        row.addWidget(self.browse_button)
        row.addWidget(self.open_button)
        row.addWidget(self.refresh_button)

        layout = QVBoxLayout(self)
        layout.addLayout(row)
        layout.addWidget(self.status)
        layout.addWidget(self.table, 1)

        self.browse_button.clicked.connect(self._browse)
        self.open_button.clicked.connect(self._open)
        self.refresh_button.clicked.connect(self._refresh)
        self.table.sessionSelected.connect(self.sessionActivated.emit)
        self._project: Optional[Project] = None

    @property
    def project(self) -> Optional[Project]:
        return self._project

    def _browse(self) -> None:
        folder = QFileDialog.getExistingDirectory(self, tr("dialog_open_project"))
        if folder:
            self.root_edit.setText(folder)

    def _open(self) -> None:
        root = self.root_edit.text().strip()
        if not root:
            self.status.setText(tr("msg_please_open_project_first"))
            return
        self.open_root(Path(root))

    def open_root(self, root: Path) -> None:
        project = Project.open(root)
        self._project = project
        self.root_edit.setText(str(project.root))
        self.status.setText(tr("msg_opened_project", name=project.name))
        self._populate()
        self.projectOpened.emit(project)

    def _refresh(self) -> None:
        if self._project is None:
            self._open()
            return
        self._project.refresh()
        self._populate()
        self.projectOpened.emit(self._project)

    def _populate(self) -> None:
        if self._project is None:
            return
        rows = []
        for snapshot in self._project.sessions:
            rows.append((
                snapshot.session_id,
                float(snapshot.duration or 0.0),
                snapshot.candidate_count,
                snapshot.status,
            ))
        self.table.set_sessions(rows)


class ReviewPage(QWidget):
    """One session at a time: player, timeline, candidate windows, review file."""

    sessionShown = Signal(object)

    def __init__(self, parent: Optional[QWidget] = None) -> None:
        super().__init__(parent)
        self.session_combo = QComboBox(self)
        self.player = VideoPlayerPanel(self)
        self.timeline = SessionTimelineWidget(self)
        self.table = CandidateTable(self)
        self.status = QLabel(tr("no_session_data"), self)
        self.prepare_button = QPushButton(tr("review_prepare"), self)
        self.save_button = QPushButton(tr("save_review_button"), self)

        controls = QHBoxLayout()
        controls.addWidget(QLabel(tr("session_id_label"), self))
        controls.addWidget(self.session_combo, 1)
        controls.addWidget(self.prepare_button)
        controls.addWidget(self.save_button)

        left = QWidget(self)
        left_layout = QVBoxLayout(left)
        left_layout.setContentsMargins(0, 0, 0, 0)
        left_layout.addWidget(self.player, 1)
        left_layout.addWidget(self.timeline)

        right = QWidget(self)
        right_layout = QVBoxLayout(right)
        right_layout.setContentsMargins(0, 0, 0, 0)
        right_layout.addWidget(self.table, 1)

        splitter = QSplitter(Qt.Orientation.Horizontal, self)
        splitter.addWidget(left)
        splitter.addWidget(right)
        splitter.setStretchFactor(0, 3)
        splitter.setStretchFactor(1, 2)

        layout = QVBoxLayout(self)
        layout.addLayout(controls)
        layout.addWidget(splitter, 1)
        layout.addWidget(self.status)

        self.session_combo.currentTextChanged.connect(self.show_session)
        self.table.candidateSelected.connect(self._on_candidate)
        self.timeline.seekRequested.connect(self.player.seek_to)
        self.prepare_button.clicked.connect(self._prepare)
        self.save_button.clicked.connect(self._save)

        self._project: Optional[Project] = None
        self._snapshot: Optional[SessionSnapshot] = None
        self._package = None

    def set_project(self, project: Project) -> None:
        self._project = project
        current = self.session_combo.currentText()
        self.session_combo.blockSignals(True)
        self.session_combo.clear()
        self.session_combo.addItems([snapshot.session_id for snapshot in project.sessions])
        self.session_combo.blockSignals(False)
        if current:
            index = self.session_combo.findText(current)
            if index >= 0:
                self.session_combo.setCurrentIndex(index)
        if self.session_combo.count():
            self.show_session(self.session_combo.currentText())
        else:
            self._snapshot = None
            self._package = None
            self.table.set_candidates([])
            self.timeline.set_session(0.0, [])
            self.status.setText(tr("no_session_data"))

    def show_session(self, session_id: str) -> None:
        if self._project is None or not session_id:
            return
        snapshot = self._project.session(session_id)
        if snapshot is None:
            return
        if self.session_combo.currentText() != session_id:
            index = self.session_combo.findText(session_id)
            if index >= 0:
                self.session_combo.setCurrentIndex(index)
            return
        self._snapshot = snapshot
        self._package = None
        self.player.load(snapshot.source_video) if snapshot.source_video else None
        self.timeline.set_session(snapshot.duration, snapshot.candidates, snapshot.clips)
        statuses = self._review_statuses(snapshot)
        rows = []
        for candidate in snapshot.candidates:
            row = dict(candidate)
            row["status"] = statuses.get(str(candidate.get("candidate_id")), "unreviewed")
            rows.append(row)
        self.table.set_candidates(rows)
        self.status.setText(
            tr("review_summary", candidates=snapshot.candidate_count,
               clips=snapshot.clip_count, status=snapshot.status)
        )
        self.sessionShown.emit(snapshot)

    def _review_statuses(self, snapshot: SessionSnapshot) -> Dict[str, str]:
        if snapshot.review_path is None:
            return {}
        try:
            package = open_package(snapshot.review_path)
        except Exception:
            return {}
        self._package = package
        return {item.candidate_id: item.status for item in package.items}

    def _on_candidate(self, candidate: Dict[str, Any]) -> None:
        start = float(candidate.get("start") or 0.0)
        self.timeline.set_playhead(start)
        self.player.seek_to(start)

    def _prepare(self) -> None:
        if self._snapshot is None or self._project is None:
            self.status.setText(tr("msg_select_session_first"))
            return
        candidates = self._snapshot.directory / "candidates.json"
        if not candidates.exists():
            self.status.setText(tr("msg_no_candidates"))
            return
        transcript = self._snapshot.directory / "transcripts.jsonl"
        target = self._snapshot.review_path or review_path(self._project.root, self._snapshot.session_id)
        try:
            package = prepare_review(
                candidates, target.parent,
                transcripts_path=transcript if transcript.exists() else None,
                source_duration=self._snapshot.duration,
            )
        except (OSError, ValueError) as error:
            self.status.setText(tr("msg_cannot_save_review", error=error))
            return
        self._snapshot.review_path = package.path
        self.show_session(self._snapshot.session_id)
        self.status.setText(tr("msg_review_prepared", path=package.path))

    def _save(self) -> None:
        if self._package is None or self._snapshot is None:
            self.status.setText(tr("msg_no_review_package"))
            return
        try:
            path = save(self._package)
        except Exception as error:
            self.status.setText(tr("msg_cannot_save_review", error=error))
            return
        self.show_session(self._snapshot.session_id)
        self.status.setText(tr("msg_saved_to", path=path))


class ExportPage(QWidget):
    """Read the selected review windows; cutting itself stays in the CLI."""

    def __init__(self, parent: Optional[QWidget] = None) -> None:
        super().__init__(parent)
        self.session_label = QLabel(tr("no_session_data"), self)
        self.plan = QTableWidget(0, 4, self)
        self.plan.setHorizontalHeaderLabels([
            tr("col_machine_rank"), tr("start_label"),
            tr("end_label"), tr("priority_label"),
        ])
        self.plan.verticalHeader().setVisible(False)
        self.plan.setEditTriggers(QTableWidget.EditTrigger.NoEditTriggers)
        self.note = QLabel(tr("export_cli_note"), self)
        self.note.setWordWrap(True)

        layout = QVBoxLayout(self)
        layout.addWidget(self.session_label)
        layout.addWidget(self.plan, 1)
        layout.addWidget(self.note)

    def set_project(self, project: Project) -> None:
        if project.sessions:
            self.set_snapshot(project.sessions[0])
        else:
            self.session_label.setText(tr("no_session_data"))
            self.plan.setRowCount(0)
            self.note.setText(tr("msg_no_review_package"))

    def set_snapshot(self, snapshot: SessionSnapshot) -> None:
        self.session_label.setText(tr("export_session", session=snapshot.session_id))
        self.plan.setRowCount(0)
        if snapshot.review_path is None:
            self.note.setText(tr("msg_no_review_package"))
            return
        try:
            package = open_package(snapshot.review_path)
        except Exception as error:
            self.note.setText(tr("msg_cannot_open", path=snapshot.review_path, error=error))
            return
        windows = effective_windows(package)
        self.plan.setRowCount(len(windows))
        for index, window in enumerate(windows):
            values = (
                str(window.get("candidate_id") or ""),
                format_clock(float(window.get("start") or 0.0)),
                format_clock(float(window.get("end") or 0.0)),
                str(window.get("priority") or ""),
            )
            for column, value in enumerate(values):
                self.plan.setItem(index, column, QTableWidgetItem(value))
        self.note.setText(tr("export_cli_note"))


class SettingsPage(QWidget):
    """Preferences that the local engine can actually honour."""

    settingsSaved = Signal()

    def __init__(self, parent: Optional[QWidget] = None) -> None:
        super().__init__(parent)
        self.root_label = QLabel(tr("no_project_open"), self)
        self.ffmpeg_edit = QLineEdit(self)
        self.backend_combo = QComboBox(self)
        self.backend_combo.addItems(["fake", "reference", "qwen3-asr"])
        self.language_combo = QComboBox(self)
        self.language_combo.addItems(["zh_CN", "en_US"])
        self.save_button = QPushButton(tr("save_settings_button"), self)
        self.status = QLabel("", self)

        form = QFormLayout()
        form.addRow(tr("field_project_folder"), self.root_label)
        form.addRow(tr("ffmpeg_command"), self.ffmpeg_edit)
        form.addRow(tr("backend_label"), self.backend_combo)
        form.addRow(tr("interface_language_label"), self.language_combo)

        layout = QVBoxLayout(self)
        layout.addLayout(form)
        layout.addWidget(self.save_button)
        layout.addWidget(self.status)
        layout.addStretch(1)

        self.save_button.clicked.connect(self._save)
        self._project: Optional[Project] = None

    def set_project(self, project: Project) -> None:
        self._project = project
        self.root_label.setText(str(project.root))
        self.ffmpeg_edit.setText(media_command(project.settings, "ffmpeg", project.root))
        self.backend_combo.setCurrentText(str(project.settings.get("asr", "backend", "fake")))
        self.language_combo.setCurrentText(
            str(project.settings.get("general", "ui_language", "zh_CN"))
        )

    def _save(self) -> None:
        if self._project is None:
            self.status.setText(tr("msg_please_open_project_first"))
            return
        settings = self._project.settings
        settings.set("media", "ffmpeg", self.ffmpeg_edit.text().strip() or "ffmpeg")
        settings.set("asr", "backend", self.backend_combo.currentText())
        settings.set("general", "ui_language", self.language_combo.currentText())
        try:
            path = self._project.save_settings()
        except Exception as error:
            self.status.setText(tr("msg_cannot_save_settings", error=error))
            return
        self.status.setText(tr("msg_saved_to", path=path))
        self.settingsSaved.emit()
