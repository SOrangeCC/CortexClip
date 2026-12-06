"""Global Privacy Mode manager and local Gemma 4 + Privacy Shield controller.

When Global Privacy Mode is enabled, all multimodal frame analysis (VLM),
speech transcription (ASR), and semantic recall are strictly pinned to a local
loopback OpenAI-compatible runtime (defaulting to local llama-server +
Gemma-4-12B GGUF), refusing any external/cloud endpoints or API keys.

In addition, Global Privacy Mode enables the Privacy Shield capture exclusions
(WeChat, QQ, Password Managers, Banking sites, plus any user-defined custom
apps) by default so sensitive foreground windows are never captured or analyzed.
"""

from __future__ import annotations

import atexit
import ipaddress
import os
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from threading import RLock
from typing import Any, Mapping, Sequence

DEFAULT_LOCAL_MODEL_PATH = r"C:\Users\CC123\Desktop\Model\gemma-4-12B-it-qat-UD-Q4_K_XL.gguf"
DEFAULT_LOCAL_ENDPOINT = "http://127.0.0.1:8080/v1/chat/completions"
DEFAULT_LOCAL_MODEL_ALIAS = "gemma-4-12b-local"

GLOBAL_PRIVACY_ENV_VAR = "CORTEX_GLOBAL_PRIVACY_MODE"
LOCAL_MODEL_ENV_VAR = "CORTEX_LOCAL_MODEL"
LOCAL_MMPROJ_ENV_VAR = "CORTEX_LOCAL_MMPROJ"
LOCAL_SERVER_BIN_ENV_VAR = "CORTEX_LLAMA_SERVER"
LOCAL_ENDPOINT_ENV_VAR = "CORTEX_LOCAL_ENDPOINT"
LOCAL_MODEL_ALIAS_ENV_VAR = "CORTEX_LOCAL_MODEL_ALIAS"
LOCAL_CTX_ENV_VAR = "CORTEX_LOCAL_CTX_SIZE"
CUSTOM_APPS_ENV_VAR = "CORTEX_PRIVACY_CUSTOM_APPS"

_TRUTHY = frozenset({"1", "true", "on", "yes", "enabled"})
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

PRIVACY_SHIELD_PRESETS: dict[str, dict[str, Any]] = {
    "wechat": {
        "label": "微信",
        "processes": ("WeChat.exe", "Weixin.exe"),
        "titles": ("微信", "WeChat"),
    },
    "qq": {
        "label": "QQ",
        "processes": ("QQ.exe", "QQNT.exe", "TIM.exe"),
        "titles": ("QQ", "TIM"),
    },
    "password_manager": {
        "label": "密码管理器",
        "processes": ("1Password.exe", "Bitwarden.exe", "KeePass.exe", "KeePassXC.exe"),
        "titles": ("密码管理器", "Password Manager", "1Password", "Bitwarden", "KeePass"),
    },
    "banking": {
        "label": "银行网页",
        "processes": (),
        "titles": ("网上银行", "手机银行", "网银", "Online Banking", "Internet Banking"),
    },
}


def _is_loopback_host(host: str) -> bool:
    normalized = host.strip("[]").lower()
    if not normalized:
        return False
    try:
        return ipaddress.ip_address(normalized).is_loopback
    except ValueError:
        return (
            normalized == "localhost"
            or normalized == "::1"
            or normalized.startswith("127.")
        )


def _normalize_loopback_endpoint(raw_endpoint: str | None) -> str:
    text = str(raw_endpoint or "").strip().rstrip("/") or DEFAULT_LOCAL_ENDPOINT
    if "://" not in text:
        text = "http://" + text
    parsed = urllib.parse.urlparse(text)
    if parsed.scheme not in ("http", "https"):
        raise ValueError(f"Unsupported local endpoint scheme: {parsed.scheme!r}")
    host = parsed.hostname or ""
    if not _is_loopback_host(host):
        raise ValueError(
            f"Global Privacy Mode only allows loopback endpoints (127.0.0.1 / localhost), got {text!r}"
        )
    if text.endswith("/chat/completions"):
        return text
    path = parsed.path.rstrip("/")
    if path.lower().endswith("/openai") or re.search(r"/v\d+(?:beta|alpha)?$", path, re.IGNORECASE):
        return text + "/chat/completions"
    return text + "/v1/chat/completions"


def _base_server_url(chat_endpoint: str) -> tuple[str, str, int]:
    parsed = urllib.parse.urlparse(chat_endpoint)
    scheme = parsed.scheme or "http"
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port or (443 if scheme == "https" else 80)
    return f"{scheme}://{host}:{port}", host, port


def _probe_gguf_capabilities(path: Path) -> tuple[str, bool, bool]:
    """Read the leading GGUF metadata header to identify target model and encoders."""
    try:
        with path.open("rb") as fh:
            chunk = fh.read(65536)
    except OSError:
        return "", False, False
    text = chunk.decode("ascii", errors="ignore").lower()
    has_vision = "clip.has_vision_encoder" in text
    has_audio = "clip.has_audio_encoder" in text
    return text, has_vision, has_audio


def discover_mmproj(model_path: Path) -> tuple[Path | None, bool, bool]:
    """Find a matching multimodal projector GGUF next to or beneath model_path.parent."""
    explicit = (os.environ.get(LOCAL_MMPROJ_ENV_VAR) or "").strip()
    if explicit:
        candidate = Path(explicit)
        if candidate.is_file():
            _txt, vis, aud = _probe_gguf_capabilities(candidate)
            return candidate, vis, aud
        return candidate, False, False

    parent = model_path.parent
    if not parent.is_dir():
        return None, False, False

    candidates: list[Path] = []
    for root, dirs, files in os.walk(parent):
        depth = len(Path(root).relative_to(parent).parts)
        if depth > 2:
            dirs[:] = []
            continue
        for fname in files:
            low = fname.lower()
            if low.endswith(".gguf") and "mmproj" in low:
                candidates.append(Path(root) / fname)

    if not candidates:
        return None, False, False

    model_stem = model_path.stem.lower()
    want_gemma4 = "gemma-4" in model_stem or "gemma4" in model_stem
    size_match = re.search(r"(\d+b)", model_stem)
    want_size = size_match.group(1) if size_match else ""

    best_score = -10_000
    best_tuple: tuple[Path | None, bool, bool] = (None, False, False)
    for cand in sorted(candidates):
        hdr, has_vision, has_audio = _probe_gguf_capabilities(cand)
        score = 0
        if want_gemma4:
            if f"gemma-4-{want_size}" in hdr:
                score += 120
            elif "gemma-4" in hdr or "gemma4" in hdr:
                score += 50
            elif "gemma" in hdr:
                score += 20
            if want_size and want_size in hdr:
                score += 40
            for other_size in ("4b", "12b", "26b", "27b", "32b", "35b"):
                if other_size != want_size and other_size in hdr:
                    score -= 60
            if "qwen" in hdr:
                score -= 90
        if has_vision:
            score += 10
        if has_audio:
            score += 5
        if score > best_score:
            best_score = score
            best_tuple = (cand, has_vision, has_audio)

    if best_score < 0 and len(candidates) > 1:
        return None, False, False
    return best_tuple


def discover_llama_server(model_path: Path) -> Path | None:
    explicit = (os.environ.get(LOCAL_SERVER_BIN_ENV_VAR) or "").strip()
    if explicit:
        p = Path(explicit)
        return p if p.is_file() else None
    in_path = shutil.which("llama-server")
    if in_path:
        return Path(in_path)
    for rel in (
        model_path.parent / "llama.cpp" / "llama-server.exe",
        model_path.parent / "llama-server.exe",
    ):
        if rel.is_file():
            return rel
    return None


def probe_local_server(endpoint: str, *, timeout: float = 1.2) -> str:
    """Return 'ready', 'starting', or 'stopped' for the local llama-server endpoint."""
    base, host, _port = _base_server_url(endpoint)
    if not _is_loopback_host(host):
        return "stopped"
    for suffix in ("/health", "/v1/models"):
        req = urllib.request.Request(base + suffix, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                if resp.status == 200:
                    return "ready"
        except urllib.error.HTTPError as exc:
            close_exc = getattr(exc, "close", None)
            if callable(close_exc):
                try:
                    close_exc()
                except Exception:  # noqa: BLE001
                    pass
            if exc.code == 503:
                return "starting"
            if suffix == "/health":
                continue
        except (urllib.error.URLError, TimeoutError, OSError):
            return "stopped"
    return "stopped"


def _normalize_custom_apps(items: Sequence[str] | None) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for raw in items or ():
        name = str(raw or "").strip()
        if not name:
            continue
        key = name.casefold()
        if key not in seen:
            seen.add(key)
            result.append(name[:160])
    return result


class PrivacyModeManager:
    """Owns Global Privacy Mode state, Privacy Shield rules, and local llama-server lifecycle."""

    def __init__(self) -> None:
        self._lock = RLock()
        initial_on = os.environ.get(GLOBAL_PRIVACY_ENV_VAR, "").strip().lower() in _TRUTHY
        self._enabled: bool = initial_on
        self._model_override: str | None = None
        self._mmproj_override: str | None = None
        self._process: subprocess.Popen | None = None
        self._log_file = None
        self._last_error: str = ""
        self._shield_presets: dict[str, bool] = {
            key: initial_on for key in PRIVACY_SHIELD_PRESETS
        }
        self._pre_privacy_presets: dict[str, bool] | None = None
        raw_custom = os.environ.get(CUSTOM_APPS_ENV_VAR, "")
        self._custom_apps: list[str] = _normalize_custom_apps(raw_custom.split(",")) if raw_custom else []
        atexit.register(self._cleanup_on_exit)

    def _cleanup_on_exit(self) -> None:
        try:
            self.stop_server()
        except Exception:  # noqa: BLE001
            pass

    @property
    def enabled(self) -> bool:
        env_raw = os.environ.get(GLOBAL_PRIVACY_ENV_VAR)
        if env_raw is not None:
            low = env_raw.strip().lower()
            if low in _TRUTHY:
                return True
            if low in {"0", "false", "off", "no", "disabled"}:
                return False
        with self._lock:
            return self._enabled

    def endpoint(self) -> str:
        return _normalize_loopback_endpoint(os.environ.get(LOCAL_ENDPOINT_ENV_VAR))

    def model_alias(self) -> str:
        return (os.environ.get(LOCAL_MODEL_ALIAS_ENV_VAR) or "").strip() or DEFAULT_LOCAL_MODEL_ALIAS

    def resolved_model_path(self) -> Path:
        raw = self._model_override or (os.environ.get(LOCAL_MODEL_ENV_VAR) or "").strip() or DEFAULT_LOCAL_MODEL_PATH
        return Path(raw)

    def resolved_mmproj(self, model_path: Path | None = None) -> tuple[Path | None, bool, bool]:
        target_model = model_path or self.resolved_model_path()
        if self._mmproj_override:
            p = Path(self._mmproj_override)
            if p.is_file():
                _t, vis, aud = _probe_gguf_capabilities(p)
                return p, vis, aud
            return p, False, False
        return discover_mmproj(target_model)

    def effective_exclusions(self) -> tuple[tuple[str, ...], tuple[str, ...]]:
        """Compile active Privacy Shield presets + custom apps into process/title exclusions."""
        with self._lock:
            processes: list[str] = []
            titles: list[str] = []
            seen_proc: set[str] = set()
            seen_title: set[str] = set()

            def add_proc(val: str) -> None:
                cleaned = val.strip()
                if cleaned and cleaned.casefold() not in seen_proc:
                    seen_proc.add(cleaned.casefold())
                    processes.append(cleaned)

            def add_title(val: str) -> None:
                cleaned = val.strip()
                if cleaned and cleaned.casefold() not in seen_title:
                    seen_title.add(cleaned.casefold())
                    titles.append(cleaned)

            for key, spec in PRIVACY_SHIELD_PRESETS.items():
                if self._shield_presets.get(key):
                    for proc in spec["processes"]:
                        add_proc(proc)
                    for title in spec["titles"]:
                        add_title(title)

            for custom in self._custom_apps:
                low = custom.lower()
                if low.endswith(".exe"):
                    add_proc(custom)
                    stem = custom[:-4].strip()
                    if stem:
                        add_title(stem)
                elif re.fullmatch(r"[A-Za-z0-9._-]+", custom):
                    add_proc(f"{custom}.exe")
                    add_title(custom)
                else:
                    add_title(custom)

            return tuple(processes), tuple(titles)

    def shield_status(self) -> dict[str, Any]:
        with self._lock:
            processes, titles = self.effective_exclusions()
            presets = [
                {
                    "key": key,
                    "label": spec["label"],
                    "enabled": bool(self._shield_presets.get(key, False)),
                    "processes": list(spec["processes"]),
                    "titles": list(spec["titles"]),
                }
                for key, spec in PRIVACY_SHIELD_PRESETS.items()
            ]
            return {
                "presets": presets,
                "custom_apps": list(self._custom_apps),
                "effective_exclude_processes": list(processes),
                "effective_exclude_window_titles": list(titles),
                "active_rule_count": sum(1 for v in self._shield_presets.values() if v) + len(self._custom_apps),
            }

    def update_shield(
        self,
        *,
        presets: Mapping[str, bool] | None = None,
        custom_apps: Sequence[str] | None = None,
        add_custom_app: str | None = None,
        remove_custom_app: str | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            if presets is not None:
                for key, val in presets.items():
                    norm_key = str(key).strip().lower()
                    if norm_key not in PRIVACY_SHIELD_PRESETS:
                        raise ValueError(
                            f"Unknown privacy shield preset {key!r}; expected one of {tuple(PRIVACY_SHIELD_PRESETS)}"
                        )
                    self._shield_presets[norm_key] = bool(val)
            if custom_apps is not None:
                self._custom_apps = _normalize_custom_apps(custom_apps)
            if add_custom_app is not None:
                merged = [*self._custom_apps, add_custom_app]
                self._custom_apps = _normalize_custom_apps(merged)
            if remove_custom_app is not None:
                target = remove_custom_app.strip().casefold()
                self._custom_apps = [item for item in self._custom_apps if item.casefold() != target]
            return self.shield_status()

    def stop_server(self) -> None:
        with self._lock:
            proc = self._process
            self._process = None
            log_fh = self._log_file
            self._log_file = None
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=2)
        if log_fh is not None:
            try:
                log_fh.close()
            except OSError:
                pass

    def _start_server_locked(self) -> None:
        endpoint = self.endpoint()
        if probe_local_server(endpoint, timeout=0.6) in {"ready", "starting"}:
            return
        if self._process is not None and self._process.poll() is None:
            return

        model_path = self.resolved_model_path()
        if not model_path.is_file():
            raise FileNotFoundError(f"Local Gemma 4 model file not found: {model_path}")
        server_bin = discover_llama_server(model_path)
        if server_bin is None or not server_bin.is_file():
            raise FileNotFoundError(
                f"llama-server binary not found near {model_path.parent} or in PATH (set {LOCAL_SERVER_BIN_ENV_VAR})"
            )

        mmproj_path, _vis, _aud = self.resolved_mmproj(model_path)
        _base, host, port = _base_server_url(endpoint)
        ctx_size = (os.environ.get(LOCAL_CTX_ENV_VAR) or "").strip() or "16384"
        cmd = [
            str(server_bin),
            "-m", str(model_path),
            "--host", host,
            "--port", str(port),
            "-ngl", "99",
            "-c", ctx_size,
            "-np", "2",
            "--reasoning", "off",
            "-a", self.model_alias(),
        ]
        if mmproj_path is not None and mmproj_path.is_file():
            cmd.extend(["--mmproj", str(mmproj_path)])

        log_path = Path(tempfile.gettempdir()) / "cortexclip-gemma4.log"
        log_fh = log_path.open("w", encoding="utf-8", errors="replace")
        try:
            proc = subprocess.Popen(
                cmd,
                cwd=str(server_bin.parent),
                stdin=subprocess.DEVNULL,
                stdout=log_fh,
                stderr=subprocess.STDOUT,
                creationflags=_NO_WINDOW,
            )
        except Exception:
            log_fh.close()
            raise

        self._process = proc
        self._log_file = log_fh
        time.sleep(0.4)
        exit_code = proc.poll()
        if exit_code is not None:
            self.stop_server()
            tail = ""
            try:
                tail = log_path.read_text(encoding="utf-8", errors="replace")[-400:]
            except OSError:
                pass
            raise RuntimeError(f"llama-server exited immediately with code {exit_code}: {tail}".strip())

    def set_enabled(
        self,
        enabled: bool,
        *,
        auto_start: bool = True,
        stop_server_on_disable: bool = True,
        model_path: str | None = None,
        mmproj_path: str | None = None,
        shield_presets: Mapping[str, bool] | None = None,
        custom_apps: Sequence[str] | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            was_enabled = self._enabled
            if model_path is not None:
                cleaned_model = model_path.strip()
                self._model_override = cleaned_model or None
            if mmproj_path is not None:
                cleaned_mmproj = mmproj_path.strip()
                self._mmproj_override = cleaned_mmproj or None
            if shield_presets is not None or custom_apps is not None:
                self.update_shield(presets=shield_presets, custom_apps=custom_apps)
                if shield_presets is not None:
                    self._pre_privacy_presets = None
            elif enabled and not was_enabled:
                # Entering Global Privacy Mode defaults all Privacy Shield presets (incl. QQ) ON.
                self._pre_privacy_presets = dict(self._shield_presets)
                for key in self._shield_presets:
                    self._shield_presets[key] = True
            elif not enabled and was_enabled and self._pre_privacy_presets is not None:
                self._shield_presets = dict(self._pre_privacy_presets)
                self._pre_privacy_presets = None

            self._enabled = bool(enabled)
            self._last_error = ""

            if self._enabled:
                if auto_start:
                    try:
                        self._start_server_locked()
                    except (OSError, RuntimeError, ValueError) as exc:
                        self._last_error = str(exc)
            elif stop_server_on_disable:
                self.stop_server()

            return self.status()

    def status(self) -> dict[str, Any]:
        with self._lock:
            enabled = self.enabled
            endpoint = self.endpoint()
            model_path = self.resolved_model_path()
            mmproj_path, has_vision, has_audio = self.resolved_mmproj(model_path)
            server_bin = discover_llama_server(model_path)
            managed_alive = self._process is not None and self._process.poll() is None
            server_status = probe_local_server(endpoint, timeout=0.6)
            if server_status == "stopped" and managed_alive:
                server_status = "starting"

            if enabled:
                active_provider = "local-gemma4"
            elif (os.environ.get("CORTEX_VLM_API_KEY") or "").strip() or (os.environ.get("CORTEX_VLM_BACKEND") or "").strip().lower() == "openai":
                active_provider = "cloud-gemini"
            else:
                active_provider = "mock"

            return {
                "enabled": enabled,
                "active_provider": active_provider,
                "cloud_blocked": enabled,
                "model_name": model_path.stem,
                "model_alias": self.model_alias(),
                "model_path": str(model_path),
                "model_exists": model_path.is_file(),
                "mmproj_path": str(mmproj_path) if mmproj_path else None,
                "mmproj_exists": bool(mmproj_path and mmproj_path.is_file()),
                "vision_supported": bool(mmproj_path and mmproj_path.is_file() and has_vision),
                "audio_supported": bool(mmproj_path and mmproj_path.is_file() and has_audio),
                "llama_server_bin": str(server_bin) if server_bin else None,
                "endpoint": endpoint,
                "server_status": server_status,
                "managed_by_backend": managed_alive,
                "error": self._last_error,
                "privacy_shield": self.shield_status(),
            }

    def reset_for_tests(self) -> None:
        with self._lock:
            self.stop_server()
            self._enabled = False
            self._model_override = None
            self._mmproj_override = None
            self._last_error = ""
            self._shield_presets = {key: False for key in PRIVACY_SHIELD_PRESETS}
            self._pre_privacy_presets = None
            self._custom_apps = []


_MANAGER = PrivacyModeManager()


def get_privacy_manager() -> PrivacyModeManager:
    return _MANAGER


def is_global_privacy_enabled() -> bool:
    return _MANAGER.enabled


def local_privacy_endpoint() -> str:
    return _MANAGER.endpoint()


def local_privacy_model() -> str:
    return _MANAGER.model_alias()
