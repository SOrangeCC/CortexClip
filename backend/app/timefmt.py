"""One rendering of a time value, shared by the CLI, the player and the review page."""

from __future__ import annotations


def format_clock(seconds: float) -> str:
    """Seconds to ``HH:MM:SS``, clamped at zero.

    Negative input is a caller bug, but a clock is a display value: showing
    ``-00:00:05`` in a status bar helps nobody, so it renders as zero.
    """
    total = max(0, int(float(seconds)))
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}"


def format_duration(seconds: float) -> str:
    """Compact human duration: ``1h 02m``, ``3m 12s`` or ``7s``."""
    total = max(0, int(float(seconds)))
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    if hours:
        return f"{hours}h {minutes:02d}m"
    if minutes:
        return f"{minutes}m {secs:02d}s"
    return f"{secs}s"


def parse_clock(text: str) -> float:
    """Parse ``HH:MM:SS``, ``MM:SS`` or plain seconds into seconds."""
    raw = str(text).strip()
    if not raw:
        raise ValueError("empty time value")
    parts = raw.split(":")
    if len(parts) > 3:
        raise ValueError(f"not a time value: {text!r}")
    try:
        values = [float(part) for part in parts]
    except ValueError:
        raise ValueError(f"not a time value: {text!r}") from None
    total = 0.0
    for value in values:
        total = total * 60.0 + value
    return total
