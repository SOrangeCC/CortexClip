"""Qt bridge for :mod:`app.gui.core.jobs`.

The runner and its event vocabulary live in the Qt-free core.  This module only
marshals those events onto the GUI thread (a signal emitted from a worker thread
is queued to the receiver's thread) and renders them.  Pages start jobs through
:class:`JobBridge`; none of them spawns a thread of its own.
"""

from __future__ import annotations

from typing import Dict, List, Optional

from PySide6.QtCore import QObject, Signal
from PySide6.QtGui import QFont
from PySide6.QtWidgets import (
    QHBoxLayout,
    QLabel,
    QPlainTextEdit,
    QProgressBar,
    QPushButton,
    QVBoxLayout,
    QWidget,
)

from ...i18n import tr
from ..core.jobs import Job, JobEvent, JobRunner, status_line

_MAX_LOG_LINES = 400

_STATE_KEYS = {
    "started": "job_state_started",
    "progress": "job_state_running",
    "log": "job_state_running",
    "finished": "job_state_finished",
    "failed": "job_state_failed",
    "cancelled": "job_state_cancelled",
}


class JobBridge(QObject):
    """Start jobs and re-publish their events on the GUI thread."""

    eventReceived = Signal(object)              # JobEvent
    finished = Signal(str, object)              # job name, result

    def __init__(self, parent: Optional[QObject] = None) -> None:
        super().__init__(parent)
        self._runner = JobRunner(on_event=self._publish)
        self._handles: Dict[str, object] = {}
        self.eventReceived.connect(self._on_event)

    def _publish(self, event: JobEvent) -> None:
        # Called on the worker thread; Qt queues it to the thread this bridge lives in.
        self.eventReceived.emit(event)

    def _on_event(self, event: JobEvent) -> None:
        if event.kind == "finished":
            self._handles.pop(event.job, None)
            self.finished.emit(event.job, event.result)
        elif event.kind in ("failed", "cancelled"):
            self._handles.pop(event.job, None)

    def start(self, job: Job) -> bool:
        """Run ``job`` in the background. False when one with that name is running."""
        if self.is_running(job.name):
            return False
        handle = self._runner.start(job)
        self._handles[job.name] = handle
        return True

    def is_running(self, name: str) -> bool:
        handle = self._handles.get(name)
        return bool(handle and handle.running)

    def cancel(self, name: str) -> bool:
        handle = self._handles.get(name)
        if handle is None:
            return False
        handle.cancel()
        return True

    def cancel_all(self) -> None:
        for handle in list(self._handles.values()):
            handle.cancel()

    @property
    def active(self) -> List[str]:
        return self._runner.active

    @property
    def runner(self) -> JobRunner:
        return self._runner


class JobPanel(QWidget):
    """The strip along the bottom of the window where background work reports in."""

    def __init__(self, bridge: JobBridge, parent: Optional[QWidget] = None) -> None:
        super().__init__(parent)
        self._bridge = bridge
        self._last_kind = "idle"
        self._last_message: Optional[str] = None

        self.status = QLabel(tr("job_idle"), self)
        self.progress = QProgressBar(self)
        self.progress.setRange(0, 1000)
        self.progress.setValue(0)
        self.progress.setTextVisible(False)
        self.progress.setFixedWidth(240)

        self.details_button = QPushButton(tr("job_details"), self)
        self.details_button.setCheckable(True)
        self.details_button.clicked.connect(self._toggle_log)

        self.cancel_button = QPushButton(tr("job_cancel"), self)
        self.cancel_button.setEnabled(False)
        self.cancel_button.clicked.connect(self._cancel)

        row = QHBoxLayout()
        row.addWidget(self.status)
        row.addStretch(1)
        row.addWidget(self.progress)
        row.addWidget(self.details_button)
        row.addWidget(self.cancel_button)

        self.log = QPlainTextEdit(self)
        self.log.setReadOnly(True)
        self.log.setMaximumBlockCount(_MAX_LOG_LINES)
        self.log.setMaximumHeight(96)
        self.log.setFont(QFont("Consolas", 9))
        self.log.setVisible(False)

        body = QVBoxLayout()
        body.setContentsMargins(12, 6, 12, 6)
        body.addLayout(row)
        body.addWidget(self.log)

        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.addLayout(body)

        bridge.eventReceived.connect(self.on_event)

    def on_event(self, event: JobEvent) -> None:
        self.log.appendPlainText(status_line(event))
        self._last_kind = event.kind
        self._last_message = event.message if event.kind in ("progress", "log") else None
        self.status.setText(self._state_text())
        if event.kind == "started":
            self.progress.setRange(0, 0)
        elif event.kind == "progress" and event.progress is not None:
            self.progress.setRange(0, 1000)
            self.progress.setValue(int(event.progress * 1000))
        elif event.kind in ("finished", "failed", "cancelled"):
            self.progress.setRange(0, 1000)
            self.progress.setValue(1000 if event.kind == "finished" else 0)
        self.cancel_button.setEnabled(bool(self._bridge.active))

    def _state_text(self) -> str:
        if self._last_kind == "progress" and self._last_message:
            return self._last_message
        if self._last_kind == "log" and self._last_message:
            return self._last_message
        return tr(_STATE_KEYS.get(self._last_kind, "job_idle"))

    def _toggle_log(self) -> None:
        self.log.setVisible(self.details_button.isChecked())

    def _cancel(self) -> None:
        self._last_kind = "cancelling"
        self._last_message = None
        self.status.setText(tr("job_cancelling"))
        self._bridge.cancel_all()
