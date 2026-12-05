"""GUI smoke tests: the Qt shell constructs and renders a session (offscreen)."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
pytest.importorskip("PySide6")

from PySide6.QtWidgets import QApplication  # noqa: E402

from app.candidates import write_candidates  # noqa: E402
from app.gui.qt.main_window import PAGE_NAMES, MainWindow  # noqa: E402
from app.review import set_decision  # noqa: E402
from app.session.manifest import MANIFEST_NAME, Segment, SessionManifest  # noqa: E402
from app.storage.paths import processed_dir  # noqa: E402


@pytest.fixture(scope="module")
def qt_app():
    return QApplication.instance() or QApplication([])


@pytest.fixture()
def project_root(tmp_path: Path) -> Path:
    processed = processed_dir(tmp_path, "s1")
    processed.mkdir(parents=True)
    media = tmp_path / "media.mp4"
    media.write_bytes(b"placeholder")
    SessionManifest(
        path=processed / MANIFEST_NAME,
        session_id="s1",
        segments=[Segment(index=1, path=str(media), duration_seconds=30.0,
                          session_start=0.0, session_end=30.0)],
    ).save()
    write_candidates(tmp_path, "s1", {
        "stream_duration": 30.0,
        "candidates": [{"start": 5.0, "end": 10.0, "rank": 1}],
    })
    return tmp_path


def test_window_has_four_pages(qt_app):
    window = MainWindow()
    assert window.stack.count() == 4
    assert PAGE_NAMES == ("project", "review", "export", "settings")
    assert window.current_page_name() == "project"
    window.close()


def test_open_project_and_render_candidates(qt_app, project_root):
    window = MainWindow()
    project = window.open_project(project_root)
    assert project.session("s1") is not None
    window._on_session_activated("s1")
    assert window.review_page.table.rowCount() == 1
    assert window.review_page.session_combo.currentText() == "s1"
    window.review_page.prepare_button.click()
    assert project.session("s1").review_path.is_file()
    assert window.review_page._package is not None
    package = window.review_page._package
    set_decision(package, package.items[0].candidate_id, status="selected", priority=1)
    window.review_page.save_button.click()
    assert window.export_page.plan.rowCount() == 1
    window.close()
