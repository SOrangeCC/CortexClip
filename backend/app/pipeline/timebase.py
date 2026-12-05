"""Time-base policy for local media.

A session's artifacts are all in ``session_relative_seconds``: seconds from the
start of the session's media, never wall-clock time and never broadcast time.
An offset to an external clock is not estimated or defaulted to zero -- nothing
on disk establishes one, and applying a guessed value would shift every window
while looking correct.
"""

from __future__ import annotations

from typing import Any, Dict, Optional

#: The policy name recorded in run documents.
POLICY = "no_silent_offset"

#: The one base every artifact is written in.
SOURCE_TIME_BASE = "session_relative_seconds"

#: How the offset is represented when it is unknown.
OFFSET_PLACEHOLDER = None


def describe(source_duration: Optional[float] = None) -> Dict[str, Any]:
    """The time-base block a run document carries."""
    return {
        "policy": POLICY,
        "source_time_base": SOURCE_TIME_BASE,
        "offset_seconds": OFFSET_PLACEHOLDER,
        "source_duration": (None if source_duration is None else float(source_duration)),
    }
