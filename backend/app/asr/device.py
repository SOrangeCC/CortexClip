"""Device selection for the optional ASR backends.

The CLI accepts ``--asr-device cpu`` and ``--asr-device cuda`` (plus an explicit
index such as ``cuda:0``).  A request for CUDA is a promise the caller makes to
the user, so it must never be answered with a silent CPU fallback: if PyTorch is
missing or CUDA is not available, :class:`ASRDeviceUnavailable` is raised and the
CLI reports a hardware/backend failure (exit code ``4``) instead of quietly
transcribing on the CPU.

``torch`` is imported lazily, inside :func:`ensure_device_available`, so this
module -- like the rest of the core -- imports without the ML stack.
"""

from __future__ import annotations

from typing import Any, Optional

#: Exit code the CLI uses when a requested device/backend is unavailable.
EXIT_HARDWARE = 4


class ASRDeviceError(ValueError):
    """The device string itself is not one this project understands."""


class ASRDeviceUnavailable(RuntimeError):
    """A device was requested explicitly but cannot be used on this machine.

    This is deliberately not a :class:`ValueError`: the request was valid, the
    machine simply cannot satisfy it.  The CLI maps it to the hardware exit code
    rather than the "bad argument" prerequisite code.
    """


def normalize_device(device: Optional[str]) -> Optional[str]:
    """Normalize a device string; ``None``/``auto`` mean "let the backend choose".

    Accepted forms are ``cpu``, ``cuda``, ``cuda:N``, ``mps`` and ``mps:N``.
    """
    if device is None:
        return None
    text = str(device).strip().lower()
    if not text or text == "auto":
        return None
    if text in {"cpu", "cuda", "mps"}:
        return text
    if text.startswith(("cuda:", "mps:")):
        kind, _, index = text.partition(":")
        if not index.isdigit():
            raise ASRDeviceError(
                f"invalid device {device!r}; expected {kind} or {kind}:<index>"
            )
        return text
    raise ASRDeviceError(
        f"unknown device {device!r}; expected cpu, cuda, cuda:N, mps or auto"
    )


def _import_torch() -> Any:
    try:
        import torch  # noqa: F401 - imported for its side effect / capability check
    except ImportError:
        return None
    return torch


def cuda_available(torch_module: Any = None) -> bool:
    """Whether CUDA is usable, without raising if PyTorch is absent."""
    torch = torch_module if torch_module is not None else _import_torch()
    if torch is None:
        return False
    try:
        return bool(torch.cuda.is_available())
    except Exception:  # noqa: BLE001 - a broken driver is "unavailable"
        return False


def ensure_device_available(
    device: Optional[str],
    *,
    torch_module: Any = None,
) -> Optional[str]:
    """Validate an explicit device request and return its normalized form.

    ``None``/``auto`` returns ``None`` (the backend chooses).  ``cpu`` returns
    immediately without importing PyTorch.  An explicit CUDA/MPS request raises
    :class:`ASRDeviceUnavailable` when the runtime cannot honor it; there is no
    fallback.
    """
    normalized = normalize_device(device)
    if normalized is None or normalized == "cpu":
        return normalized

    torch = torch_module if torch_module is not None else _import_torch()
    if torch is None:
        raise ASRDeviceUnavailable(
            f"device {normalized!r} was requested but PyTorch is not installed; "
            "install the ASR stack (pip install -e '.[asr]') or use "
            "--asr-device cpu"
        )

    if normalized.startswith("cuda"):
        try:
            available = bool(torch.cuda.is_available())
        except Exception as exc:  # noqa: BLE001 - surface the reason, not a traceback
            raise ASRDeviceUnavailable(
                f"device {normalized!r} was requested but CUDA could not be "
                f"queried ({exc}); use --asr-device cpu"
            ) from exc
        if not available:
            raise ASRDeviceUnavailable(
                f"device {normalized!r} was requested but CUDA is not available "
                "on this machine; use --asr-device cpu (there is no silent "
                "fallback)"
            )
        _, _, index_text = normalized.partition(":")
        if index_text:
            index = int(index_text)
            try:
                count = int(torch.cuda.device_count())
            except Exception:  # noqa: BLE001 - old/fake torch
                count = 0
            if count and index >= count:
                raise ASRDeviceUnavailable(
                    f"device {normalized!r} was requested but only {count} CUDA "
                    f"device(s) are visible (valid indexes: 0..{count - 1})"
                )
        return normalized

    if normalized.startswith("mps"):
        backend = getattr(getattr(torch, "backends", None), "mps", None)
        try:
            available = bool(backend is not None and backend.is_available())
        except Exception:  # noqa: BLE001
            available = False
        if not available:
            raise ASRDeviceUnavailable(
                f"device {normalized!r} was requested but MPS is not available; "
                "use --asr-device cpu"
            )
        return normalized

    # normalize_device() rejects everything else.
    return normalized
