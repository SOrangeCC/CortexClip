"""Candidate-window normalization and persistence (offline)."""

from __future__ import annotations

from app.candidates import (
    CandidateWindow,
    candidate_windows,
    candidates_path,
    normalize_window,
    read_candidates,
    stream_duration,
    write_candidates,
)


def test_normalize_window_rounds_and_builds_id():
    window = normalize_window({"start": 10.1234, "end": 20.9876, "rank": "2",
                               "score": "0.5", "label": "moment"})
    assert isinstance(window, CandidateWindow)
    assert window.start == 10.1234
    assert window.end == 20.9876
    assert window.duration == 10.864
    assert window.candidate_id == "10.123-20.988"
    assert window.rank == 2
    assert window.score == 0.5
    assert window.label == "moment"


def test_normalize_window_swaps_reversed_bounds():
    window = normalize_window({"start": 30, "end": 10})
    assert window is not None
    assert (window.start, window.end) == (10.0, 30.0)


def test_normalize_window_rejects_degenerate_and_bad_rows():
    assert normalize_window({"start": 10, "end": 10}) is None
    assert normalize_window({"start": "x", "end": 10}) is None
    assert normalize_window({}) is None


def test_candidate_windows_sorted_and_skips_junk():
    payload = {"candidates": [
        {"start": 50, "end": 60},
        "not a row",
        {"start": 10, "end": 20},
        {"start": 30, "end": 30},
    ]}
    windows = candidate_windows(payload)
    assert [w.start for w in windows] == [10.0, 50.0]


def test_write_candidates_stamps_session_id(tmp_path):
    root = tmp_path
    write_candidates(root, "s1", {"stream_duration": 90.0, "candidates": []})
    path = candidates_path(root, "s1")
    assert path.exists()
    payload = read_candidates(root, "s1")
    assert payload["session_id"] == "s1"
    assert stream_duration(payload) == 90.0
