"""Reusable widgets for the CortexClip desktop skeleton.

The player and the timeline are deliberately small: one media engine seam, one
paint-based timeline, one candidate table.  Pages compose them; no page owns a
second copy of playback or interval maths.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from PySide6.QtCore import Qt, Signal
from PySide6.QtGui import QColor, QPainter, QPen
from PySide6.QtMultimediaWidgets import QVideoWidget
from PySide6.QtWidgets import (
    QAbstractItemView,
    QHBoxLayout,
    QHeaderView,
    QLabel,
    QPushButton,
    QSlider,
    QTableWidget,
    QTableWidgetItem,
    QVBoxLayout,
    QWidget,
)

from ...i18n import tr
from .player import QtMultimediaEngine, clock

COLUMNS = ("rank", "start", "end", "score", "status")


def _fmt(value: Any, digits: int = 3) -> str:
    try:
        return f"{float(value):.{digits}f}"
    except (TypeError, ValueError):
        return "—"


class VideoPlayerPanel(QWidget):
    """Video surface plus transport controls, behind the media engine seam."""

    def __init__(self, parent: Optional[QWidget] = None) -> None:
        super().__init__(parent)
        self.engine = QtMultimediaEngine(self)
        self.video = QVideoWidget(self)
        self.engine.attach_video(self.video)

        self.play_button = QPushButton(tr("play_button"), self)
        self.play_button.clicked.connect(self._toggle_play)
        self.time_label = QLabel("00:00:00 / 00:00:00", self)
        self.position = QSlider(Qt.Horizontal, self)
        self.position.setRange(0, 1000)
        self.position.sliderMoved.connect(self._seek_slider)
        self.volume = QSlider(Qt.Horizontal, self)
        self.volume.setRange(0, 100)
        self.volume.setValue(80)
        self.volume.setFixedWidth(120)
        self.volume.valueChanged.connect(lambda value: self.engine.set_volume(value / 100.0))
        self.status = QLabel(tr("player_status_no_media"), self)

        controls = QHBoxLayout()
        controls.addWidget(self.play_button)
        controls.addWidget(self.position, 1)
        controls.addWidget(self.time_label)
        controls.addWidget(QLabel(tr("volume_label"), self))
        controls.addWidget(self.volume)

        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.addWidget(self.video, 1)
        layout.addLayout(controls)
        layout.addWidget(self.status)

        self.engine.positionChanged.connect(self._on_position)
        self.engine.durationChanged.connect(self._on_duration)
        self.engine.statusChanged.connect(self.status.setText)
        self.engine.errorChanged.connect(self._on_error)
        self.engine.playingChanged.connect(self._on_playing)
        self._duration_ms = 0
        self._seeking = False

    def load(self, path: Path) -> None:
        self.engine.load(Path(path))

    def seek_to(self, seconds: float) -> None:
        self.engine.seek(int(max(0.0, float(seconds)) * 1000))

    def play_range(self, start: float, end: float) -> None:
        """Seek to ``start`` and play until ``end`` (best effort, no frame lock)."""
        self.seek_to(start)
        self._stop_at = float(end)
        self.engine.play()

    def _toggle_play(self) -> None:
        if self.engine.is_playing():
            self.engine.pause()
        else:
            self.engine.play()

    def _seek_slider(self, value: int) -> None:
        if self._duration_ms <= 0:
            return
        self._seeking = True
        self.engine.seek(int(self._duration_ms * value / 1000))
        self._seeking = False

    def _on_position(self, position_ms: int) -> None:
        if self._duration_ms > 0:
            self.position.setValue(int(position_ms * 1000 / self._duration_ms))
        self.time_label.setText(
            f"{clock(position_ms / 1000)} / {clock(self._duration_ms / 1000)}"
        )
        stop_at = getattr(self, "_stop_at", None)
        if stop_at is not None and position_ms / 1000 >= stop_at:
            self.engine.pause()
            self._stop_at = None

    def _on_duration(self, duration_ms: int) -> None:
        self._duration_ms = int(duration_ms)

    def _on_playing(self, playing: bool) -> None:
        self.play_button.setText(tr("pause_button") if playing else tr("play_button"))

    def _on_error(self, message: str) -> None:
        if message:
            self.status.setText(message)


class CandidateTable(QTableWidget):
    """Machine-ranked candidate windows; read-only in the prototype."""

    candidateSelected = Signal(object)

    def __init__(self, parent: Optional[QWidget] = None) -> None:
        super().__init__(0, len(COLUMNS), parent)
        self.setHorizontalHeaderLabels([
            tr("col_machine_rank"), tr("col_start"), tr("col_end"),
            tr("machine_score_label"), tr("col_review"),
        ])
        self.setSelectionBehavior(QAbstractItemView.SelectRows)
        self.setSelectionMode(QAbstractItemView.SingleSelection)
        self.setEditTriggers(QAbstractItemView.NoEditTriggers)
        self.verticalHeader().setVisible(False)
        self.horizontalHeader().setSectionResizeMode(QHeaderView.Stretch)
        self.itemSelectionChanged.connect(self._emit_selection)
        self._rows: List[Dict[str, Any]] = []

    def set_candidates(self, rows: List[Dict[str, Any]]) -> None:
        self._rows = list(rows)
        self.setRowCount(len(self._rows))
        for index, row in enumerate(self._rows):
            values = (
                str(row.get("rank") or index + 1),
                _fmt(row.get("start"), 3),
                _fmt(row.get("end"), 3),
                _fmt(row.get("score"), 3),
                str(row.get("status") or row.get("label") or "unreviewed"),
            )
            for column, value in enumerate(values):
                item = QTableWidgetItem(value)
                item.setData(Qt.UserRole, index)
                self.setItem(index, column, item)

    def current_candidate(self) -> Optional[Dict[str, Any]]:
        row = self.currentRow()
        if 0 <= row < len(self._rows):
            return self._rows[row]
        return None

    def _emit_selection(self) -> None:
        candidate = self.current_candidate()
        if candidate is not None:
            self.candidateSelected.emit(candidate)


class SessionTimelineWidget(QWidget):
    """Paint a session's candidate windows on one clock; click to seek."""

    seekRequested = Signal(float)

    def __init__(self, parent: Optional[QWidget] = None) -> None:
        super().__init__(parent)
        self.setMinimumHeight(84)
        self._duration = 0.0
        self._candidates: List[Dict[str, Any]] = []
        self._playhead = 0.0
        self._clips: List[Dict[str, Any]] = []

    def set_session(self, duration: Optional[float],
                    candidates: List[Dict[str, Any]],
                    clips: Optional[List[Dict[str, Any]]] = None) -> None:
        self._duration = max(0.0, float(duration or 0.0))
        self._candidates = list(candidates or [])
        self._clips = list(clips or [])
        self.update()

    def set_playhead(self, seconds: float) -> None:
        self._playhead = max(0.0, float(seconds))
        self.update()

    def _x(self, seconds: float) -> float:
        if self._duration <= 0:
            return 0.0
        return 8.0 + (self.width() - 16.0) * max(0.0, min(1.0, seconds / self._duration))

    def paintEvent(self, event) -> None:  # noqa: N802 - Qt naming
        painter = QPainter(self)
        painter.setRenderHint(QPainter.Antialiasing)
        painter.fillRect(self.rect(), QColor("#1f2329"))
        if self._duration <= 0:
            painter.setPen(QColor("#8a8f98"))
            painter.drawText(self.rect(), Qt.AlignCenter, tr("no_session_media"))
            return

        track = self.rect().adjusted(8, 28, -8, -28)
        painter.setPen(Qt.NoPen)
        painter.setBrush(QColor("#2f353d"))
        painter.drawRoundedRect(track, 4, 4)

        painter.setBrush(QColor("#3d7eff"))
        for candidate in self._candidates:
            start = float(candidate.get("start") or 0.0)
            end = float(candidate.get("end") or start)
            left = self._x(start)
            right = max(left + 2.0, self._x(end))
            painter.drawRoundedRect(int(left), track.top(), int(right - left),
                                    track.height(), 3, 3)

        painter.setPen(QPen(QColor("#ffd166"), 2))
        x = self._x(self._playhead)
        painter.drawLine(int(x), track.top() - 6, int(x), track.bottom() + 6)

    def mousePressEvent(self, event) -> None:  # noqa: N802 - Qt naming
        if self._duration > 0:
            ratio = max(0.0, min(1.0, (event.position().x() - 8.0) /
                                   max(1.0, self.width() - 16.0)))
            self.seekRequested.emit(round(ratio * self._duration, 3))
        super().mousePressEvent(event)


class SessionTable(QTableWidget):
    """Session list for the project page."""

    sessionSelected = Signal(str)

    def __init__(self, parent: Optional[QWidget] = None) -> None:
        super().__init__(0, 4, parent)
        self.setHorizontalHeaderLabels([
            tr("session_id_label"), tr("duration_label"),
            tr("status_candidates"), tr("status_group"),
        ])
        self.setSelectionBehavior(QAbstractItemView.SelectRows)
        self.setSelectionMode(QAbstractItemView.SingleSelection)
        self.setEditTriggers(QAbstractItemView.NoEditTriggers)
        self.verticalHeader().setVisible(False)
        self.horizontalHeader().setSectionResizeMode(QHeaderView.Stretch)
        self.itemSelectionChanged.connect(self._emit_selection)
        self._ids: List[str] = []

    def set_sessions(self, rows: List[Tuple[str, float, int, str]]) -> None:
        self._ids = [row[0] for row in rows]
        self.setRowCount(len(rows))
        for index, (session_id, duration, candidates, status) in enumerate(rows):
            values = (session_id, clock(duration), str(candidates), status)
            for column, value in enumerate(values):
                item = QTableWidgetItem(value)
                item.setData(Qt.UserRole, index)
                self.setItem(index, column, item)

    def current_session(self) -> Optional[str]:
        row = self.currentRow()
        if 0 <= row < len(self._ids):
            return self._ids[row]
        return None

    def _emit_selection(self) -> None:
        session_id = self.current_session()
        if session_id:
            self.sessionSelected.emit(session_id)
