"""Desktop application launcher using FastAPI, Uvicorn, and pywebview.

In normal mode, starts a local FastAPI/Uvicorn server on 127.0.0.1 and opens the built
frontend in pywebview. When ``--dev-url`` or ``PSICE_DEV_URL`` is set, opens that Vite dev
server URL directly without starting a backend server (Vite proxies ``/api`` to port 8000,
so ``uv run uvicorn app.main:app --reload`` must run alongside ``pnpm dev``).
"""

import argparse
import asyncio
import html
import http.client
import importlib
import json
import logging
import logging.handlers
import os
import secrets
import socket
import sys
import threading
import time
import uuid
from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import asynccontextmanager
from ctypes import byref as _ctypes_byref
from ctypes import c_uint32 as _ctypes_dword
from pathlib import Path
from typing import Any, Self
from urllib.parse import urlparse

import uvicorn
import webview
from fastapi import FastAPI
from starlette.applications import Starlette
from starlette.datastructures import URLPath
from starlette.middleware import Middleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse, Response
from starlette.routing import BaseRoute, Match, Mount, Route
from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Receive, Scope, Send

from app.engines.locator import NgspiceNotFoundError, locate_ngspice
from app.engines.runner import run_simulation
from app.main import app as backend_app
from app.models.netlist import NetlistResult
from app.models.simulation import TranAnalysis
from app.netlist.library import load_library

logger = logging.getLogger(__name__)

LOCALHOST_HOST = "127.0.0.1"
DEFAULT_SERVER_PORT = 47521
ALLOWED_HOSTS: tuple[str, ...] = ("127.0.0.1", "localhost")
_LOCALHOST_URL_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost", "::1"})

DEV_URL_ENV_VAR = "PSICE_DEV_URL"
_STORAGE_APP_DIR_NAME = "Psice"
_STORAGE_WEBVIEW_DIR_NAME = "webview"
_DESKTOP_SETTINGS_FILENAME = "settings.json"
_INSTANCE_INFO_FILENAME = "instance.json"
_INTERNAL_OPEN_FILE_PATH = "/internal/open-file"
_INSTANCE_TOKEN_HEADER = "X-Psice-Instance-Token"
_INSTANCE_FORWARD_TIMEOUT_S = 1.5
_SINGLE_INSTANCE_MUTEX_NAME = r"Local\PsiceSingleInstanceMutex"
_ERROR_ALREADY_EXISTS = 183
_SINGLE_INSTANCE_WAIT_TIMEOUT_S = 5.0
_SINGLE_INSTANCE_POLL_INTERVAL_S = 0.05
_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
_STILL_ACTIVE = 259
_EPHEMERAL_BIND_MAX_ATTEMPTS = 3
_AUTO_ASSOCIATE_KEY = "auto_associate_psice"
WINDOW_TITLE = "Psice"
UNSAVED_CHANGES_JS = "Boolean(window.psiceHasUnsavedChanges?.())"
CLOSE_REQUEST_CHECK_JS = "typeof window.psiceRequestClose === 'function'"
CLOSE_REQUEST_JS = "window.psiceRequestClose()"
OPEN_FILE_CHECK_JS = "typeof window.psiceOpenFile === 'function'"
PROMPT_EXTERNAL_OPEN_CHECK_JS = "typeof window.psicePromptExternalOpen === 'function'"
UNSAVED_CHANGES_PROMPT = (
    "Le schéma contient des modifications non enregistrées. Fermer quand même ?"
)

DEFAULT_WINDOW_WIDTH = 1280
DEFAULT_WINDOW_HEIGHT = 800
DEFAULT_MIN_SIZE: tuple[int, int] = (800, 600)

SERVER_START_TIMEOUT_S = 10.0
SERVER_SHUTDOWN_TIMEOUT_S = 5.0
SPLASH_READY_TIMEOUT_S = 10.0
SPLASH_MIN_DISPLAY_S = 0.6
HEALTH_POLL_INTERVAL_S = 0.02
JS_EVAL_TIMEOUT_S = 2.0
OPEN_FILE_READY_TIMEOUT_S = 10.0
OPEN_FILE_POLL_INTERVAL_S = 0.05
MAX_LAUNCH_FILE_BYTES = 10 * 1024 * 1024

PSICE_FILE_EXTENSION = ".psice"
PSICE_PROG_ID = "Psice.Schema"
PSICE_FILE_TYPE_DESCRIPTION = "Schéma Psice"
_PORT_FALLBACK_BANNER_ID = "psice-port-fallback-banner"
_OPEN_FILE_ERROR_BANNER_ID = "psice-open-file-error-banner"
_SHCNE_ASSOCCHANGED = 0x08000000
_SHCNF_IDLIST = 0x0000

_ICON_RELATIVE_PATH = Path("assets") / "brand" / "psice.ico"
# pywebview's Windows backend: importing it loads pythonnet and the WebView2 assemblies.
_DESKTOP_RUNTIME_MODULE = "webview.platforms.edgechromium"
_WEBVIEW2_CLIENT_GUID = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
_WEBVIEW2_MISSING_TITLE = "Psice — Erreur"
_WEBVIEW2_MISSING_MESSAGE = (
    "Microsoft Edge WebView2 Runtime est requis pour exécuter Psice.\n\n"
    "Veuillez installer « Microsoft Edge WebView2 Runtime » puis relancer l'application."
)
_LOGO_P_PATH = "M490.01 557.00V357.80H552.01A62.99 62.99 0 0 1 552.01 483.78H490.01"
_LOGO_GLYPH_PATHS: tuple[tuple[str, str, str], ...] = (
    (
        "s",
        "translate(638.99 575) scale(0.146484 -0.146484)",
        (
            "M87 32V247Q217 148 374 148Q584 148 584 272Q584 307 566.0 331.5"
            "Q548 356 517.5 375.0Q487 394 445.5 409.0Q404 424 353 443"
            "Q290 468 239.5 496.0Q189 524 155.5 559.5Q122 595 105.0 640.0"
            "Q88 685 88 745Q88 819 123.0 875.5Q158 932 217.0 970.5"
            "Q276 1009 351.0 1028.5Q426 1048 506 1048Q648 1048 760 1005V802"
            "Q652 876 512 876Q468 876 432.5 867.0Q397 858 372.0 842.0"
            "Q347 826 333.0 803.5Q319 781 319 754Q319 721 333.0 698.0"
            "Q347 675 374.5 657.5Q402 640 440.5 625.5Q479 611 529 594"
            "Q595 567 647.5 539.0Q700 511 737.0 475.5Q774 440 794.0 393.5"
            "Q814 347 814 283Q814 205 778.0 147.0Q742 89 682.0 51.0"
            "Q622 13 543.5 -5.5Q465 -24 378 -24Q210 -24 87 32Z"
        ),
    ),
    (
        "i",
        "translate(767.99 575) scale(0.146484 -0.146484)",
        "M383 0H151V1024H383Z",
    ),
    (
        "c",
        "translate(845.99 575) scale(0.146484 -0.146484)",
        (
            "M884 47Q761 -24 593 -24Q365 -24 225.0 118.5Q85 261 85 488"
            "Q85 741 235.5 894.5Q386 1048 638 1048Q778 1048 885 999V783"
            "Q778 863 657 863Q510 863 416.0 763.5Q322 664 322 503"
            "Q322 344 410.5 252.0Q499 160 648 160Q773 160 884 249Z"
        ),
    ),
    (
        "e",
        "translate(986.99 575) scale(0.146484 -0.146484)",
        (
            "M1018 449H320Q324 307 407.5 230.0Q491 153 637 153Q801 153 938 251V64"
            "Q798 -24 568 -24Q342 -24 213.5 115.5Q85 255 85 508Q85 747 226.5 897.5"
            "Q368 1048 578 1048Q788 1048 903.0 913.0Q1018 778 1018 538Z"
            "M794 613Q793 738 735.0 807.5Q677 877 575 877Q475 877 405.5 804.0"
            "Q336 731 320 613Z"
        ),
    ),
)

_closing_lock = threading.Lock()
_closing_windows: set[int] = set()
_pending_async_close_windows: dict[int, int] = {}
_next_close_request_token = 0
_bypass_close_guard_windows: set[int] = set()


def find_free_port(host: str = LOCALHOST_HOST) -> int:
    """Bind an ephemeral TCP port on localhost and return the assigned port number."""
    if host != LOCALHOST_HOST:
        raise ValueError(f"Launcher server must bind only to {LOCALHOST_HOST}, got {host!r}.")
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((host, 0))
        return int(sock.getsockname()[1])


_PORT_FALLBACK_PROBE_TIMEOUT_S = 0.3


def _is_psice_health_ok(
    host: str,
    port: int,
    *,
    timeout: float = _PORT_FALLBACK_PROBE_TIMEOUT_S,
) -> bool:
    """Return True when ``GET /api/health`` on ``host:port`` identifies a running Psice server."""
    conn: http.client.HTTPConnection | None = None
    try:
        conn = http.client.HTTPConnection(host, port, timeout=timeout)
        conn.request("GET", "/api/health")
        response = conn.getresponse()
        body = response.read()
        if response.status != 200:
            return False
        payload = json.loads(body)
        return isinstance(payload, dict) and payload.get("status") == "ok"
    except (OSError, http.client.HTTPException, ValueError):
        return False
    finally:
        if conn is not None:
            conn.close()


def _build_port_fallback_notice(preferred: int, *, is_psice_running: bool) -> str:
    """Return a French user-facing warning explaining why desktop persistence is disabled."""
    if is_psice_running:
        return (
            f"Une autre instance de Psice utilise déjà le port {preferred}. "
            "Cette fenêtre démarre sur un port temporaire : les préférences et la récupération "
            "après plantage ne seront pas conservées."
        )
    return (
        f"Le port {preferred} est occupé par un autre programme. "
        "Cette fenêtre démarre sur un port temporaire : les préférences et la récupération "
        "après plantage ne seront pas conservées."
    )


def _resolve_default_port(
    host: str = LOCALHOST_HOST,
    preferred: int = DEFAULT_SERVER_PORT,
) -> tuple[int, str | None]:
    """Return ``(port, fallback_notice)``, preferring ``preferred`` and probing on collision."""
    if host != LOCALHOST_HOST:
        raise ValueError(f"Launcher server must bind only to {LOCALHOST_HOST}, got {host!r}.")
    if isinstance(preferred, bool) or not (1 <= preferred <= 65535):
        raise ValueError(f"Port must be between 1 and 65535, got {preferred!r}.")
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind((host, preferred))
            return preferred, None
        except OSError:
            is_psice_running = _is_psice_health_ok(host, preferred)
            if is_psice_running:
                logger.warning(
                    "Default port %d is held by another running Psice instance; "
                    "falling back to an ephemeral port (localStorage will not persist).",
                    preferred,
                )
            else:
                logger.warning(
                    "Default port %d is unavailable; falling back to an ephemeral port "
                    "(localStorage will not persist across launches).",
                    preferred,
                )
            notice = _build_port_fallback_notice(preferred, is_psice_running=is_psice_running)
            return find_free_port(host), notice


def resolve_default_port(host: str = LOCALHOST_HOST, preferred: int = DEFAULT_SERVER_PORT) -> int:
    """Return ``preferred`` when bindable on localhost, else fall back to an ephemeral port."""
    port, _ = _resolve_default_port(host=host, preferred=preferred)
    return port


def _resolve_app_data_dir() -> Path:
    """Return the per-user application data directory for Psice."""
    if sys.platform == "win32":
        local_app_data = os.environ.get("LOCALAPPDATA", "").strip()
        base = Path(local_app_data) if local_app_data else Path.home() / "AppData" / "Local"
        return base / _STORAGE_APP_DIR_NAME
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / _STORAGE_APP_DIR_NAME
    xdg_data_home = os.environ.get("XDG_DATA_HOME", "").strip()
    base = Path(xdg_data_home) if xdg_data_home else Path.home() / ".local" / "share"
    return base / _STORAGE_APP_DIR_NAME.lower()


def resolve_storage_path() -> str | None:
    """Return a writable per-user directory for persistent pywebview storage, or None."""
    candidate = _resolve_app_data_dir() / _STORAGE_WEBVIEW_DIR_NAME

    try:
        candidate.mkdir(parents=True, exist_ok=True)
    except OSError:
        logger.warning(
            "Unable to create persistent webview storage directory %s; using pywebview default.",
            candidate,
            exc_info=True,
        )
        return None

    if not os.access(candidate, os.W_OK):
        logger.warning(
            "Persistent webview storage directory %s is not writable; using pywebview default.",
            candidate,
        )
        return None

    return str(candidate)


def resolve_desktop_settings_path() -> Path:
    """Return the path to the desktop launcher settings JSON file."""
    return _resolve_app_data_dir() / _DESKTOP_SETTINGS_FILENAME


def load_desktop_settings() -> dict[str, Any]:
    """Load launcher desktop settings, returning defaults if missing or invalid."""
    defaults: dict[str, Any] = {_AUTO_ASSOCIATE_KEY: True}
    path = resolve_desktop_settings_path()
    try:
        raw = path.read_text(encoding="utf-8")
        data = json.loads(raw)
    except (OSError, ValueError):
        return defaults
    if not isinstance(data, dict):
        return defaults
    merged = dict(defaults)
    if isinstance(data.get(_AUTO_ASSOCIATE_KEY), bool):
        merged[_AUTO_ASSOCIATE_KEY] = data[_AUTO_ASSOCIATE_KEY]
    return merged


def save_desktop_settings(settings: dict[str, Any]) -> bool:
    """Persist launcher desktop settings to disk."""
    path = resolve_desktop_settings_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(settings, indent=2), encoding="utf-8")
    except OSError:
        logger.warning("Failed to save desktop settings to %s.", path, exc_info=True)
        return False
    return True


def is_auto_associate_enabled() -> bool:
    """Return whether automatic .psice file association on startup is enabled."""
    return bool(load_desktop_settings().get(_AUTO_ASSOCIATE_KEY, True))


def set_auto_associate_enabled(enabled: bool) -> bool:
    """Update and persist the automatic .psice file association preference."""
    settings = load_desktop_settings()
    settings[_AUTO_ASSOCIATE_KEY] = bool(enabled)
    return save_desktop_settings(settings)


def resolve_instance_file_path() -> Path:
    """Return the path to the active single-instance lock/metadata JSON file."""
    return _resolve_app_data_dir() / _INSTANCE_INFO_FILENAME


def validate_dev_url(raw_url: str) -> str:
    """Validate that a frontend dev server URL uses HTTP(S) on localhost only."""
    cleaned = raw_url.strip()
    if not cleaned:
        raise ValueError("L'URL de développement ne doit pas être vide.")
    if any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in cleaned):
        raise ValueError(
            "L'URL de développement ne doit pas contenir d'espaces ni de caractères de contrôle."
        )

    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"}:
        raise ValueError(
            f"L'URL de développement doit utiliser http ou https, reçu {parsed.scheme!r}."
        )
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("L'URL de développement ne doit pas contenir d'identifiants.")

    try:
        _ = parsed.port
    except ValueError as exc:
        raise ValueError(
            f"L'URL de développement contient un port invalide : {cleaned!r}."
        ) from exc

    hostname = (parsed.hostname or "").lower()
    if hostname not in _LOCALHOST_URL_HOSTS:
        raise ValueError(
            "L'URL de développement doit cibler localhost "
            f"({', '.join(sorted(_LOCALHOST_URL_HOSTS))}), reçu {hostname!r}."
        )
    return cleaned


def resolve_dev_url(dev_url: str | None = None) -> str | None:
    """Resolve and validate the optional frontend dev server URL.

    When set, the launcher opens this URL directly without starting a backend server.
    """
    if dev_url is not None:
        return validate_dev_url(dev_url)

    env_value = os.environ.get(DEV_URL_ENV_VAR, "").strip()
    if not env_value:
        return None
    return validate_dev_url(env_value)


def _candidate_frontend_dirs() -> list[Path]:
    """Return ordered candidate directories for built frontend assets."""
    candidates: list[Path] = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        base = Path(meipass)
        candidates.extend(
            [
                base / "frontend" / "dist",
                base / "frontend_dist",
            ]
        )

    if getattr(sys, "frozen", False) and sys.executable:
        exe_dir = Path(sys.executable).resolve().parent
        candidates.extend(
            [
                exe_dir / "frontend" / "dist",
                exe_dir / "frontend_dist",
            ]
        )

    launcher_path = Path(__file__).resolve()
    repo_root = launcher_path.parents[3]
    backend_dir = launcher_path.parents[2]
    candidates.extend(
        [
            repo_root / "frontend" / "dist",
            backend_dir / "frontend_dist",
        ]
    )
    return candidates


def resolve_frontend_dist() -> Path | None:
    """Return the built frontend directory when present across dev and frozen layouts."""
    for candidate in _candidate_frontend_dirs():
        if candidate.is_dir() and (candidate / "index.html").is_file():
            return candidate.resolve()
    return None


def _candidate_icon_paths() -> list[Path]:
    """Return ordered candidate paths for the Windows application .ico icon."""
    candidates: list[Path] = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / _ICON_RELATIVE_PATH)

    if getattr(sys, "frozen", False) and sys.executable:
        candidates.append(Path(sys.executable).resolve().parent / _ICON_RELATIVE_PATH)

    repo_root = Path(__file__).resolve().parents[3]
    candidates.append(repo_root / _ICON_RELATIVE_PATH)
    return candidates


def resolve_app_icon() -> str | None:
    """Return the resolved absolute path to psice.ico when present, else None."""
    for candidate in _candidate_icon_paths():
        if candidate.is_file() and candidate.suffix.lower() == ".ico":
            return str(candidate.resolve())
    return None


def build_fallback_html() -> str:
    """Build a friendly French HTML page shown when frontend assets are not built."""
    return """<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Psice</title>
    <style>
      body {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        background: #f6f7f9;
        color: #1f2937;
      }
      main {
        max-width: 34rem;
        padding: 2rem;
        background: #ffffff;
        border: 1px solid #e5e7eb;
        border-radius: 12px;
        box-shadow: 0 4px 16px rgba(15, 23, 42, 0.06);
      }
      h1 {
        margin-top: 0;
        font-size: 1.35rem;
      }
      code {
        background: #f3f4f6;
        padding: 0.15rem 0.4rem;
        border-radius: 4px;
        font-size: 0.9em;
      }
      a {
        color: #2563eb;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>Interface frontend non compilée</h1>
      <p>
        Le backend Psice est démarré en local, mais le dossier
        <code>frontend/dist</code> est introuvable.
      </p>
      <p>
        Compilez le frontend avec <code>pnpm build</code> dans <code>frontend/</code>,
        ou utilisez le mode développement avec <code>--dev-url http://127.0.0.1:5173</code>
        (ou <code>PSICE_DEV_URL</code>) : le lanceur ne démarre pas de serveur backend
        dans ce mode et nécessite d'exécuter
        <code>uv run uvicorn app.main:app --reload</code> (port 8000) dans
        <code>backend/</code> en parallèle de <code>pnpm dev</code> dans
        <code>frontend/</code>.
      </p>
      <p><a href="/api/health">Vérifier l'état du backend (/api/health)</a></p>
    </main>
  </body>
</html>
"""


_SPLASH_HTML_TEMPLATE = """<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Psice</title>
    <style>
      html,
      body {
        height: 100%;
        margin: 0;
        background: #ffffff;
        color: #0f172a;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      body {
        display: grid;
        place-items: center;
        overflow: hidden;
        user-select: none;
      }
      .splash {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 1.5rem;
        padding: 2rem;
      }
      .psice-logo {
        width: min(360px, 68vw);
        height: auto;
        overflow: visible;
      }
      .psice-terminal,
      .psice-dot,
      .psice-pin,
      .psice-pin-pulse {
        transform-box: fill-box;
        transform-origin: center;
      }
      .psice-terminal {
        animation: psice-pop 0.11s cubic-bezier(0.34, 1.56, 0.64, 1) 0s both;
      }
      .psice-p-stroke {
        stroke-dasharray: 1000 1002;
        stroke-dashoffset: 1001;
        animation: psice-draw-p 0.2s cubic-bezier(0.22, 1, 0.36, 1) 0.05s both;
      }
      .psice-spark {
        opacity: 0;
        offset-path: path("__P_PATH__");
        offset-rotate: 0deg;
        filter: drop-shadow(0 0 8px rgba(37, 99, 235, 0.65));
        animation: psice-spark-trace 0.2s cubic-bezier(0.22, 1, 0.36, 1) 0.05s both;
      }
      .psice-dot {
        animation: psice-dot-flash 0.13s cubic-bezier(0.34, 1.56, 0.64, 1) 0.23s both;
      }
      .psice-letter {
        animation: psice-letter-rise 0.14s cubic-bezier(0.22, 1, 0.36, 1) both;
      }
      .psice-letter-s {
        animation-delay: 0.29s;
      }
      .psice-letter-i {
        animation-delay: 0.33s;
      }
      .psice-letter-c {
        animation-delay: 0.37s;
      }
      .psice-letter-e {
        animation-delay: 0.41s;
      }
      .psice-pin {
        animation:
          psice-pop 0.11s cubic-bezier(0.34, 1.56, 0.64, 1) 0.49s both,
          psice-pin-breathe 1.2s ease-in-out 0.6s infinite;
      }
      .psice-pin-pulse {
        opacity: 0;
        animation: psice-pin-ripple 1.2s cubic-bezier(0.22, 1, 0.36, 1) 0.54s infinite;
      }
      .psice-caption {
        margin: 0;
        font-size: 0.95rem;
        font-weight: 500;
        letter-spacing: 0.01em;
        color: #475569;
        animation: psice-caption-fade 1.8s ease-in-out infinite;
      }
      .psice-authors {
        margin: -0.75rem 0 0;
        font-size: 0.78rem;
        color: #64748b;
        text-align: center;
      }
      @keyframes psice-pop {
        0% {
          opacity: 0;
          transform: scale(0.3);
        }
        100% {
          opacity: 1;
          transform: scale(1);
        }
      }
      @keyframes psice-draw-p {
        0% {
          opacity: 0;
          stroke-dashoffset: 1001;
        }
        2% {
          opacity: 1;
          stroke-dashoffset: 1001;
        }
        100% {
          opacity: 1;
          stroke-dashoffset: 0;
        }
      }
      @keyframes psice-spark-trace {
        0% {
          opacity: 0;
          offset-distance: 0%;
        }
        8% {
          opacity: 1;
          offset-distance: 4%;
        }
        88% {
          opacity: 1;
          offset-distance: 96%;
        }
        100% {
          opacity: 0;
          offset-distance: 100%;
        }
      }
      @keyframes psice-dot-flash {
        0% {
          opacity: 0;
          transform: scale(0.2);
          filter: drop-shadow(0 0 0 rgba(37, 99, 235, 0));
        }
        55% {
          opacity: 1;
          transform: scale(1.24);
          filter: drop-shadow(0 0 14px rgba(37, 99, 235, 0.8));
        }
        100% {
          opacity: 1;
          transform: scale(1);
          filter: drop-shadow(0 0 0 rgba(37, 99, 235, 0));
        }
      }
      @keyframes psice-letter-rise {
        0% {
          opacity: 0;
          transform: translateY(36px);
        }
        100% {
          opacity: 1;
          transform: translateY(0);
        }
      }
      @keyframes psice-pin-breathe {
        0%,
        100% {
          transform: scale(1);
        }
        50% {
          transform: scale(1.1);
        }
      }
      @keyframes psice-pin-ripple {
        0% {
          opacity: 0.85;
          transform: scale(1);
        }
        65%,
        100% {
          opacity: 0;
          transform: scale(2.2);
        }
      }
      @keyframes psice-caption-fade {
        0%,
        100% {
          opacity: 0.65;
        }
        50% {
          opacity: 1;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .psice-terminal,
        .psice-p-stroke,
        .psice-dot,
        .psice-letter,
        .psice-pin,
        .psice-caption {
          animation: none !important;
          opacity: 1 !important;
          transform: none !important;
          filter: none !important;
        }
        .psice-p-stroke {
          stroke-dashoffset: 0 !important;
        }
        .psice-spark,
        .psice-pin-pulse {
          display: none !important;
        }
      }
    </style>
  </head>
  <body>
    <main class="splash" aria-live="polite">
      <svg
        class="psice-logo"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="420.01 299.80 765.99 349.20"
        role="img"
        aria-label="Psice"
      >
        <title>Psice</title>
        <path
          class="psice-p-stroke"
          pathLength="1000"
          d="__P_PATH__"
          fill="none"
          stroke="#0F172A"
          stroke-width="36"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <circle
          class="psice-spark"
          cx="0"
          cy="0"
          r="11"
          fill="#FFFFFF"
          stroke="#2563EB"
          stroke-width="5"
        />
        <circle class="psice-dot" cx="490.01" cy="483.78" r="26" fill="#2563EB" />
        <circle
          class="psice-terminal"
          cx="490.01"
          cy="579.00"
          r="22"
          fill="none"
          stroke="#2563EB"
          stroke-width="16"
        />
        <g fill="#0F172A">__GLYPHS__</g>
        <circle
          class="psice-pin-pulse"
          cx="807.50"
          cy="373.50"
          r="19.55"
          fill="none"
          stroke="#DC2626"
          stroke-width="4"
        />
        <circle
          class="psice-pin"
          cx="807.50"
          cy="373.50"
          r="19.55"
          fill="#FADEDE"
          stroke="#DC2626"
          stroke-width="6"
        />
      </svg>
      <p class="psice-caption">Démarrage du simulateur…</p>
      <p class="psice-authors">
        Noé Guenin · Noémi Voélin · Damien Bignens · Antoine Bezençon
      </p>
    </main>
  </body>
</html>
"""

_STARTUP_ERROR_HTML_TEMPLATE = """<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Psice — Erreur de démarrage</title>
    <style>
      body {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        background: #f6f7f9;
        color: #1f2937;
      }
      main {
        max-width: 34rem;
        margin: 1.5rem;
        padding: 2rem;
        background: #ffffff;
        border: 1px solid #e5e7eb;
        border-top: 4px solid #dc2626;
        border-radius: 12px;
        box-shadow: 0 4px 16px rgba(15, 23, 42, 0.06);
      }
      .badge {
        display: inline-block;
        margin-bottom: 0.75rem;
        padding: 0.2rem 0.6rem;
        border-radius: 999px;
        background: #fadede;
        color: #991b1b;
        font-size: 0.8rem;
        font-weight: 600;
      }
      h1 {
        margin-top: 0;
        margin-bottom: 0.75rem;
        font-size: 1.35rem;
        color: #0f172a;
      }
      .error-detail {
        padding: 0.85rem 1rem;
        background: #fef2f2;
        border: 1px solid #fecaca;
        border-radius: 8px;
        color: #991b1b;
        font-weight: 500;
        word-break: break-word;
      }
      .hint {
        margin-bottom: 0;
        color: #475569;
        line-height: 1.5;
      }
    </style>
  </head>
  <body>
    <main role="alert">
      <span class="badge">Erreur de démarrage</span>
      <h1>Impossible de démarrer Psice</h1>
      <p class="error-detail">__ERROR_MESSAGE__</p>
      <p class="hint">
        Fermez cette fenêtre, vérifiez qu'aucune autre instance ou application
        n'empêche le lancement du serveur local, puis relancez Psice.
      </p>
    </main>
  </body>
</html>
"""


def build_splash_html() -> str:
    """Build the self-contained offline animated splash screen HTML with inline Psice SVG."""
    glyph_markup = "".join(
        (
            f'<g class="psice-letter psice-letter-{letter}">'
            f'<path transform="{transform}" d="{path_data}"/>'
            "</g>"
        )
        for letter, transform, path_data in _LOGO_GLYPH_PATHS
    )
    return _SPLASH_HTML_TEMPLATE.replace("__P_PATH__", _LOGO_P_PATH).replace(
        "__GLYPHS__", glyph_markup
    )


def build_startup_error_html(message: str) -> str:
    """Build a self-contained French HTML error page displayed inside the launcher window."""
    return _STARTUP_ERROR_HTML_TEMPLATE.replace(
        "__ERROR_MESSAGE__", html.escape(message, quote=True)
    )


class _ApiAppRoute(BaseRoute):
    """Delegate backend API and schema routes to the FastAPI app without mutating it."""

    def __init__(self, api_app: FastAPI) -> None:
        self.api_app = api_app

    def matches(self, scope: Scope) -> tuple[Match, Scope]:
        if scope["type"] not in ("http", "websocket"):
            return Match.NONE, {}

        path = scope.get("path", "")
        if path == "/api" or path.startswith("/api/"):
            return Match.FULL, {}

        for route in self.api_app.routes:
            match, _ = route.matches(scope)
            if match is not Match.NONE:
                return match, {}

        return Match.NONE, {}

    def url_path_for(self, name: str, /, **path_params: Any) -> URLPath:
        return self.api_app.url_path_for(name, **path_params)

    async def handle(self, scope: Scope, receive: Receive, send: Send) -> None:
        await self.api_app(scope, receive, send)


async def _fallback_endpoint(_request: Request) -> HTMLResponse:
    return HTMLResponse(
        content=build_fallback_html(),
        status_code=200,
        headers={"Cache-Control": "no-cache"},
    )


class _FrontendStaticFiles(StaticFiles):
    """StaticFiles adding ``Cache-Control: no-cache`` to unhashed entry points.

    Forces WebView2 to revalidate ``index.html`` (and root files such as ``favicon.svg``)
    via ETag/Last-Modified on every launch so a new build is never masked by Chromium's
    heuristic cache, while hashed bundles under ``assets/`` remain cacheable.
    """

    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        if not path.replace("\\", "/").lstrip("/").startswith("assets/"):
            response.headers["Cache-Control"] = "no-cache"
        return response


def create_launcher_app(
    frontend_dist: Path | None = None,
    *,
    on_external_open: Callable[[str | None], bool | None] | None = None,
    instance_token: str | None = None,
) -> Starlette:
    """Create the localhost-hardened ASGI application serving API and frontend assets."""
    if frontend_dist is not None:
        resolved_dist = frontend_dist if frontend_dist.is_dir() else None
    else:
        resolved_dist = resolve_frontend_dist()

    routes: list[BaseRoute] = [_ApiAppRoute(backend_app)]
    if on_external_open is not None and instance_token is not None:

        async def _internal_open_file(request: Request) -> JSONResponse:
            provided = request.headers.get(_INSTANCE_TOKEN_HEADER, "")
            if not provided or not secrets.compare_digest(provided, instance_token):
                return JSONResponse({"detail": "Forbidden"}, status_code=403)
            try:
                body = await request.json()
            except ValueError:
                return JSONResponse({"detail": "Invalid JSON"}, status_code=400)
            if not isinstance(body, dict):
                return JSONResponse({"detail": "Invalid payload"}, status_code=400)
            file_path = body.get("path")
            if file_path is not None and not isinstance(file_path, str):
                return JSONResponse({"detail": "Invalid path"}, status_code=400)
            accepted = on_external_open(file_path)
            if accepted is False:
                return JSONResponse({"accepted": False}, status_code=503)
            return JSONResponse({"accepted": True})

        routes.append(
            Route(
                _INTERNAL_OPEN_FILE_PATH,
                _internal_open_file,
                methods=["POST"],
                name="internal-open-file",
            )
        )
    if resolved_dist is not None:
        routes.append(
            Mount(
                "/",
                app=_FrontendStaticFiles(directory=str(resolved_dist), html=True),
                name="frontend",
            )
        )
    else:
        routes.extend(
            [
                Route("/", _fallback_endpoint, methods=["GET", "HEAD"], name="frontend-fallback"),
                Route(
                    "/index.html",
                    _fallback_endpoint,
                    methods=["GET", "HEAD"],
                    name="frontend-fallback-index",
                ),
            ]
        )

    @asynccontextmanager
    async def _lifespan(_app: Starlette) -> AsyncIterator[None]:
        async with backend_app.router.lifespan_context(backend_app):
            yield

    return Starlette(
        routes=routes,
        middleware=[
            Middleware(TrustedHostMiddleware, allowed_hosts=list(ALLOWED_HOSTS)),
        ],
        lifespan=_lifespan,
    )


def _build_uvicorn_config(app: ASGIApp, host: str, port: int) -> uvicorn.Config:
    """Build an Uvicorn config safe for both console and windowed frozen execution."""
    has_stdio = sys.stdout is not None and sys.stderr is not None
    kwargs: dict[str, Any] = {
        "app": app,
        "host": host,
        "port": port,
        "log_level": "warning",
        "access_log": False,
        "use_colors": False,
        "timeout_graceful_shutdown": 2,
    }
    if not has_stdio:
        kwargs["log_config"] = None
    return uvicorn.Config(**kwargs)


class RunningServer:
    """Manage a local Uvicorn server running in a background daemon thread."""

    def __init__(
        self,
        app: ASGIApp,
        *,
        host: str = LOCALHOST_HOST,
        port: int | None = None,
        startup_timeout: float = SERVER_START_TIMEOUT_S,
        shutdown_timeout: float = SERVER_SHUTDOWN_TIMEOUT_S,
    ) -> None:
        if host != LOCALHOST_HOST:
            raise ValueError(f"Launcher server must bind only to {LOCALHOST_HOST}, got {host!r}.")
        if port is not None and (isinstance(port, bool) or not (0 <= port <= 65535)):
            raise ValueError(f"Port must be between 0 and 65535, got {port!r}.")

        self._app = app
        self._port = port
        self.host = host
        self._startup_timeout = startup_timeout
        self._shutdown_timeout = shutdown_timeout
        self._thread: threading.Thread | None = None
        self._error: BaseException | None = None
        self._configure_port(find_free_port(host) if port in (None, 0) else port)

    def _configure_port(self, port: int) -> None:
        self.port = port
        self.url = f"http://{self.host}:{self.port}/"
        self.config = _build_uvicorn_config(self._app, self.host, self.port)
        self.server = uvicorn.Server(self.config)

    @staticmethod
    def _is_bind_os_error(exc: BaseException | None) -> bool:
        if isinstance(exc, OSError):
            return True
        if isinstance(exc, SystemExit):
            return isinstance(exc.__cause__, OSError) or isinstance(exc.__context__, OSError)
        return False

    def _serve(self) -> None:
        try:
            self.server.run()
        except BaseException as exc:  # pragma: no cover - defensive capture for thread errors
            self._error = exc

    def start(self) -> Self:
        """Start Uvicorn in a daemon thread and block until it is accepting connections."""
        if self._thread is not None and self._thread.is_alive():
            return self

        is_ephemeral = self._port in (None, 0)
        max_attempts = _EPHEMERAL_BIND_MAX_ATTEMPTS if is_ephemeral else 1
        for attempt in range(1, max_attempts + 1):
            if attempt > 1:
                self._configure_port(find_free_port(self.host))

            self._error = None
            self._thread = threading.Thread(
                target=self._serve,
                name="psice-uvicorn",
                daemon=True,
            )
            self._thread.start()

            deadline = time.monotonic() + self._startup_timeout
            while not self.server.started:
                if self._error is not None:
                    self.stop()
                    if (
                        is_ephemeral
                        and attempt < max_attempts
                        and self._is_bind_os_error(self._error)
                    ):
                        logger.warning(
                            "Ephemeral port %d failed to bind (attempt %d/%d); "
                            "retrying with another port.",
                            self.port,
                            attempt,
                            max_attempts,
                        )
                        break
                    raise RuntimeError(
                        f"Local backend server failed to start on {self.host}:{self.port}."
                    ) from self._error
                if not self._thread.is_alive():
                    self.stop()
                    raise RuntimeError(
                        f"Local backend server on {self.host}:{self.port} "
                        "exited before becoming ready."
                    )
                if time.monotonic() >= deadline:
                    self.stop()
                    raise TimeoutError("Timed out waiting for local backend server to start.")
                time.sleep(0.02)
            else:
                return self

        return self  # pragma: no cover - unreachable, loop returns or raises

    def stop(self) -> None:
        """Signal Uvicorn to exit and wait for the background thread to terminate."""
        self.server.should_exit = True
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=self._shutdown_timeout)

    def __enter__(self) -> Self:
        return self.start()

    def __exit__(self, *_exc_info: object) -> None:
        self.stop()


def _get_winforms_do_events(window: Any) -> Callable[[], None] | None:
    """Return WinForms Application.DoEvents when called on the owning WinForms UI thread.

    pywebview's EdgeChromium evaluate_js() dispatches its continuation onto the WinForms
    SynchronizationContext while blocking on a semaphore. When invoked directly from the
    WinForms FormClosing handler (which runs on the UI thread), pumping DoEvents() prevents
    a deadlock.
    """
    native = getattr(window, "native", None)
    if native is None or getattr(native, "InvokeRequired", None) is not False:
        return None
    try:
        import System.Windows.Forms as winforms  # type: ignore[import-not-found]
    except Exception:
        return None
    return winforms.Application.DoEvents


def _is_window_js_ready(window: Any) -> bool:
    """Return False only when pywebview explicitly reports the page is not ready yet."""
    events = getattr(window, "events", None)
    ready_event = getattr(events, "_pywebviewready", None)
    is_set = getattr(ready_event, "is_set", None)
    return not (callable(is_set) and is_set() is False)


def _evaluate_js_sync(
    window: Any,
    script: str,
    *,
    callback: Callable[[Any], None] | None = None,
    timeout: float | None = None,
    fail_value: Any,
    thread_name: str,
    error_log: str,
    timeout_log: str,
) -> Any:
    """Evaluate JS on a worker thread while pumping WinForms DoEvents to avoid UI deadlocks."""
    resolved_timeout = JS_EVAL_TIMEOUT_S if timeout is None else timeout
    done = threading.Event()
    result_box: list[Any] = [fail_value]

    def _evaluate() -> None:
        try:
            if callback is None:
                value = window.evaluate_js(script)
            else:
                value = window.evaluate_js(script, callback=callback)
            result_box[0] = value
        except Exception:
            logger.warning(error_log, exc_info=True)
            result_box[0] = fail_value
        finally:
            done.set()

    worker = threading.Thread(target=_evaluate, name=thread_name, daemon=True)
    worker.start()

    do_events = _get_winforms_do_events(window)
    if do_events is None:
        done.wait(resolved_timeout)
    else:
        deadline = time.monotonic() + resolved_timeout
        while not done.is_set() and time.monotonic() < deadline:
            do_events()
            done.wait(0.01)

    if not done.is_set():
        logger.warning(timeout_log)
        return fail_value
    return result_box[0]


def _has_unsaved_changes(window: Any, *, timeout: float | None = None) -> bool:
    """Query window.psiceHasUnsavedChanges?.(), failing closed on error or timeout.

    Returns False when ``window.events._pywebviewready.is_set()`` explicitly reports
    False (the page has not finished loading yet). Once the page is ready, JS
    evaluation exceptions or timeouts return True so the user is asked to confirm
    before closing.
    """
    if not _is_window_js_ready(window):
        return False

    result = _evaluate_js_sync(
        window,
        UNSAVED_CHANGES_JS,
        timeout=timeout,
        fail_value=True,
        thread_name="psice-unsaved-check",
        error_log="Failed to query unsaved changes; prompting user before closing.",
        timeout_log="Timed out querying unsaved changes; prompting user before closing.",
    )
    return bool(result)


def _has_close_request_handler(window: Any, *, timeout: float | None = None) -> bool:
    """Return True only when the page exposes a callable window.psiceRequestClose."""
    result = _evaluate_js_sync(
        window,
        CLOSE_REQUEST_CHECK_JS,
        timeout=timeout,
        fail_value=False,
        thread_name="psice-close-check",
        error_log="Failed to check window.psiceRequestClose; falling back to native dialog.",
        timeout_log="Timed out checking window.psiceRequestClose; falling back to native dialog.",
    )
    return result is True


def _force_close_window(window: Any) -> None:
    """Destroy the pywebview window while bypassing the unsaved-changes close guard once."""
    window_key = id(window)
    with _closing_lock:
        _bypass_close_guard_windows.add(window_key)
    try:
        window.destroy()
    except Exception:
        with _closing_lock:
            _bypass_close_guard_windows.discard(window_key)
        logger.exception("Failed to destroy window after close confirmation.")


def _request_page_close(window: Any, *, timeout: float | None = None) -> bool:
    """Ask the frontend three-button dialog whether the window may close.

    Returns True when ``window.psiceRequestClose()`` accepted the close request and
    returned a Promise whose async callback will destroy the window if confirmed.
    Returns False when the frontend handler is unavailable or failed, so the caller
    can fall back to the native two-button confirmation dialog.
    """
    global _next_close_request_token

    window_key = id(window)
    if not _has_close_request_handler(window, timeout=timeout):
        with _closing_lock:
            _pending_async_close_windows.pop(window_key, None)
        return False

    with _closing_lock:
        _next_close_request_token += 1
        token = _next_close_request_token
        _pending_async_close_windows[window_key] = token

    def _on_close_decision(decision: Any) -> None:
        with _closing_lock:
            if _pending_async_close_windows.get(window_key) != token:
                return
            _pending_async_close_windows.pop(window_key, None)
        if decision is True:
            _force_close_window(window)

    started = _evaluate_js_sync(
        window,
        CLOSE_REQUEST_JS,
        callback=_on_close_decision,
        timeout=timeout,
        fail_value=False,
        thread_name="psice-close-request",
        error_log="Failed to open page close dialog; falling back to native dialog.",
        timeout_log="Timed out opening page close dialog; falling back to native dialog.",
    )
    if started in (True, "true"):
        return True

    with _closing_lock:
        if _pending_async_close_windows.get(window_key) == token:
            _pending_async_close_windows.pop(window_key, None)
    return False


def on_window_closing(window: Any) -> bool:
    """Confirm before closing the window when unsaved changes exist or cannot be verified."""
    window_key = id(window)
    with _closing_lock:
        if window_key in _bypass_close_guard_windows:
            _bypass_close_guard_windows.discard(window_key)
            return True
        if window_key in _closing_windows:
            return False
        _closing_windows.add(window_key)

    try:
        if not _has_unsaved_changes(window):
            return True

        if _request_page_close(window):
            return False

        try:
            confirmed = window.create_confirmation_dialog(
                WINDOW_TITLE,
                UNSAVED_CHANGES_PROMPT,
            )
        except Exception:
            logger.exception("Failed to show unsaved changes confirmation dialog; allowing close.")
            return True

        return bool(confirmed)
    finally:
        with _closing_lock:
            _closing_windows.discard(window_key)


def _create_app_window(
    url: str | None,
    *,
    html_content: str | None = None,
    js_api: Any = None,
) -> Any:
    """Create the main Psice pywebview window and attach the close guard."""
    kwargs: dict[str, Any] = {
        "width": DEFAULT_WINDOW_WIDTH,
        "height": DEFAULT_WINDOW_HEIGHT,
        "min_size": DEFAULT_MIN_SIZE,
        "confirm_close": False,
    }
    if html_content is not None:
        kwargs["html"] = html_content
    if js_api is not None:
        kwargs["js_api"] = js_api
    window = webview.create_window(WINDOW_TITLE, url, **kwargs)
    if window is None:
        raise RuntimeError("Failed to create the Psice desktop window.")
    window.events.closing += on_window_closing
    return window


def _wait_for_health_endpoint(
    url: str,
    *,
    stop_event: threading.Event | None = None,
    timeout: float = SERVER_START_TIMEOUT_S,
) -> None:
    """Poll GET /api/health via localhost HTTPConnection until the backend replies 200."""
    parsed = urlparse(url)
    host = parsed.hostname or LOCALHOST_HOST
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    deadline = time.monotonic() + timeout

    while True:
        if stop_event is not None and stop_event.is_set():
            return

        conn: http.client.HTTPConnection | None = None
        try:
            conn = http.client.HTTPConnection(host, port, timeout=1.0)
            conn.request("GET", "/api/health")
            response = conn.getresponse()
            response.read()
            if response.status == 200:
                return
        except (OSError, http.client.HTTPException):
            pass
        finally:
            if conn is not None:
                conn.close()

        if stop_event is not None and stop_event.is_set():
            return
        if time.monotonic() >= deadline:
            raise TimeoutError("Timed out waiting for local backend health endpoint.")
        if stop_event is not None:
            stop_event.wait(HEALTH_POLL_INTERVAL_S)
        else:
            time.sleep(HEALTH_POLL_INTERVAL_S)


def _build_notice_banner_js(
    message: str,
    *,
    element_id: str,
    variant: str = "warning",
) -> str:
    """Build safe JS code that displays a dismissible notice banner in the webview."""
    encoded_id = json.dumps(element_id)
    encoded_message = json.dumps(message)
    if variant == "error":
        border_color = "#dc2626"
        background = "#fef2f2"
        text_color = "#991b1b"
    else:
        border_color = "#d97706"
        background = "#fffbeb"
        text_color = "#92400e"

    return (
        "(() => {"
        f"const bannerId = {encoded_id};"
        "if (document.getElementById(bannerId)) return;"
        "let container = document.getElementById('psice-launcher-notices');"
        "if (!container) {"
        "container = document.createElement('div');"
        "container.id = 'psice-launcher-notices';"
        "Object.assign(container.style, {"
        "position: 'fixed', bottom: '36px', right: '16px', zIndex: '99999',"
        "display: 'flex', flexDirection: 'column', gap: '8px', maxWidth: '420px'"
        "});"
        "document.body?.appendChild(container);"
        "}"
        "const banner = document.createElement('div');"
        "banner.id = bannerId;"
        "banner.setAttribute('role', 'alert');"
        "Object.assign(banner.style, {"
        "display: 'flex', alignItems: 'flex-start', gap: '10px',"
        f"padding: '10px 12px', borderRadius: '8px', border: '1px solid {border_color}',"
        f"background: '{background}', color: '{text_color}', fontSize: '13px', lineHeight: '1.4',"
        "boxShadow: '0 4px 14px rgba(15, 23, 42, 0.16)',"
        "fontFamily: '-apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif'"
        "});"
        "const text = document.createElement('span');"
        f"text.textContent = {encoded_message};"
        "text.style.flex = '1';"
        "const closeBtn = document.createElement('button');"
        "closeBtn.type = 'button';"
        "closeBtn.textContent = '×';"
        "closeBtn.setAttribute('aria-label', 'Fermer l\\u2019avertissement');"
        "Object.assign(closeBtn.style, {"
        f"border: 'none', background: 'transparent', color: '{text_color}',"
        "fontSize: '18px', lineHeight: '1', cursor: 'pointer', padding: '0 2px'"
        "});"
        "closeBtn.addEventListener('click', () => {"
        "banner.remove();"
        "if (container && container.childElementCount === 0) container.remove();"
        "});"
        "banner.append(text, closeBtn);"
        "container.appendChild(banner);"
        "})();"
    )


def _build_port_fallback_banner_js(message: str) -> str:
    """Build safe JS code that displays a dismissible port-fallback warning banner."""
    return _build_notice_banner_js(
        message,
        element_id=_PORT_FALLBACK_BANNER_ID,
        variant="warning",
    )


def _display_notice_banner(
    window: Any,
    message: str,
    *,
    element_id: str,
    variant: str = "warning",
) -> None:
    """Inject a dismissible notice banner into the loaded window without blocking."""
    try:
        window.evaluate_js(_build_notice_banner_js(message, element_id=element_id, variant=variant))
    except Exception:
        logger.debug("Failed to display notice banner %s in window.", element_id, exc_info=True)


def _display_port_fallback_notice(window: Any, message: str) -> None:
    """Inject the port fallback warning banner into the loaded window without blocking."""
    _display_notice_banner(
        window,
        message,
        element_id=_PORT_FALLBACK_BANNER_ID,
        variant="warning",
    )


def _read_launch_file(
    path: Path,
    *,
    max_bytes: int = MAX_LAUNCH_FILE_BYTES,
) -> tuple[tuple[str, str] | None, str | None]:
    """Read a UTF-8 schematic file passed on the CLI, returning ``((name, text), error)``."""
    display_name = path.name or str(path)
    if path.is_dir():
        return None, f"Impossible d'ouvrir « {display_name} » : le chemin désigne un dossier."

    try:
        with path.open("rb") as handle:
            raw = handle.read(max_bytes + 1)
    except FileNotFoundError:
        return None, f"Impossible d'ouvrir « {display_name} » : le fichier est introuvable."
    except IsADirectoryError:
        return None, f"Impossible d'ouvrir « {display_name} » : le chemin désigne un dossier."
    except PermissionError:
        return None, f"Impossible d'ouvrir « {display_name} » : accès refusé."
    except OSError as exc:
        detail = exc.strerror or str(exc)
        return None, f"Impossible de lire « {display_name} » : {detail}."

    if len(raw) > max_bytes:
        limit_mb = max_bytes // (1024 * 1024)
        return (
            None,
            f"Impossible d'ouvrir « {display_name} » : le fichier dépasse la taille maximale "
            f"autorisée ({limit_mb} Mo).",
        )

    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        return (
            None,
            f"Impossible d'ouvrir « {display_name} » : le fichier n'est pas un texte UTF-8 valide.",
        )

    return (display_name, text), None


def _build_open_file_js(name: str, text: str) -> str:
    """Build safe JS code invoking ``window.psiceOpenFile(name, text)``."""
    return f"void window.psiceOpenFile({json.dumps(name)}, {json.dumps(text)})"


def _wait_for_open_file_handler(
    window: Any,
    *,
    stop_event: threading.Event,
    timeout: float = OPEN_FILE_READY_TIMEOUT_S,
    poll_interval: float = OPEN_FILE_POLL_INTERVAL_S,
) -> bool:
    """Poll until ``window.psiceOpenFile`` is registered on the page or ``stop_event`` is set."""
    deadline = time.monotonic() + timeout
    while not stop_event.is_set():
        try:
            if window.evaluate_js(OPEN_FILE_CHECK_JS) is True:
                return True
        except Exception:
            logger.debug("Waiting for window.psiceOpenFile failed; retrying.", exc_info=True)
        if time.monotonic() >= deadline:
            return False
        stop_event.wait(poll_interval)
    return False


def _wait_for_external_open_handler(
    window: Any,
    *,
    stop_event: threading.Event,
    timeout: float = OPEN_FILE_READY_TIMEOUT_S,
    poll_interval: float = OPEN_FILE_POLL_INTERVAL_S,
) -> str | None:
    """Poll until ``window.psicePromptExternalOpen`` or ``window.psiceOpenFile`` is ready."""
    deadline = time.monotonic() + timeout
    while not stop_event.is_set():
        try:
            if window.evaluate_js(PROMPT_EXTERNAL_OPEN_CHECK_JS) is True:
                return "prompt"
        except Exception:
            logger.debug(
                "Waiting for window.psicePromptExternalOpen failed; retrying.", exc_info=True
            )
        try:
            if window.evaluate_js(OPEN_FILE_CHECK_JS) is True:
                return "open"
        except Exception:
            logger.debug("Waiting for window.psiceOpenFile failed; retrying.", exc_info=True)
        if time.monotonic() >= deadline:
            return None
        stop_event.wait(poll_interval)
    return None


def _deliver_launch_file(
    window: Any,
    name: str,
    text: str,
    *,
    stop_event: threading.Event,
    timeout: float = OPEN_FILE_READY_TIMEOUT_S,
    poll_interval: float = OPEN_FILE_POLL_INTERVAL_S,
) -> bool:
    """Wait for ``window.psiceOpenFile`` and pass the launched file contents to the page."""
    if not _wait_for_open_file_handler(
        window,
        stop_event=stop_event,
        timeout=timeout,
        poll_interval=poll_interval,
    ):
        if stop_event.is_set():
            return False
        logger.warning("Timed out waiting for window.psiceOpenFile to open %s.", name)
        _display_notice_banner(
            window,
            f"Impossible d'ouvrir « {name} » : l'éditeur n'est pas prêt.",
            element_id=_OPEN_FILE_ERROR_BANNER_ID,
            variant="error",
        )
        return False

    try:
        window.evaluate_js(_build_open_file_js(name, text))
    except Exception:
        logger.warning(
            "Failed to deliver launch file %s to window.psiceOpenFile.", name, exc_info=True
        )
        _display_notice_banner(
            window,
            f"Impossible d'ouvrir « {name} » dans l'éditeur.",
            element_id=_OPEN_FILE_ERROR_BANNER_ID,
            variant="error",
        )
        return False
    return True


def _handle_launch_file(
    window: Any,
    payload: tuple[str, str] | None,
    error: str | None,
    stop_event: threading.Event,
) -> bool:
    """Spawn a background thread to deliver the launch file or show its read error."""
    if payload is not None:
        file_name, file_text = payload
        threading.Thread(
            target=_deliver_launch_file,
            args=(window, file_name, file_text),
            kwargs={"stop_event": stop_event},
            name="psice-open-file",
            daemon=True,
        ).start()
        return True
    if error is not None:
        threading.Thread(
            target=_display_notice_banner,
            args=(window, error),
            kwargs={
                "element_id": _OPEN_FILE_ERROR_BANNER_ID,
                "variant": "error",
            },
            name="psice-open-file-error",
            daemon=True,
        ).start()
        return True
    return False


def _notify_shell_assoc_changed() -> None:
    """Notify Windows Explorer that file associations have changed."""
    try:
        import ctypes

        windll = getattr(ctypes, "windll", None)
        if windll is not None:
            windll.shell32.SHChangeNotify(_SHCNE_ASSOCCHANGED, _SHCNF_IDLIST, None, None)
    except Exception:
        logger.debug("Failed to notify Windows Explorer of file association change.", exc_info=True)


def _delete_registry_tree(winreg_mod: Any, root_key: Any, subkey: str) -> None:
    """Recursively delete a Windows registry subkey tree, ignoring missing keys."""
    try:
        key = winreg_mod.OpenKey(
            root_key,
            subkey,
            0,
            winreg_mod.KEY_READ | winreg_mod.KEY_WRITE,
        )
    except FileNotFoundError:
        return

    with key:
        while True:
            try:
                child_name = winreg_mod.EnumKey(key, 0)
            except OSError:
                break
            _delete_registry_tree(winreg_mod, root_key, rf"{subkey}\{child_name}")

    try:
        winreg_mod.DeleteKey(root_key, subkey)
    except FileNotFoundError:
        return


def _extract_command_executable(command: str) -> str | None:
    """Extract the executable path from a Windows shell open command string."""
    stripped = command.strip()
    if not stripped:
        return None
    if stripped.startswith('"'):
        end_quote = stripped.find('"', 1)
        if end_quote > 1:
            return stripped[1:end_quote].strip() or None
        return None
    return stripped.split(None, 1)[0] or None


def register_file_association() -> bool:
    """Register ``.psice`` in ``HKCU\\Software\\Classes`` for frozen Windows builds."""
    if sys.platform != "win32" or not getattr(sys, "frozen", False) or not sys.executable:
        return False

    try:
        import winreg
    except ImportError:
        logger.debug("winreg is unavailable; skipping .psice file association.")
        return False

    exe_path = str(Path(sys.executable).resolve())
    icon_path = resolve_app_icon()
    default_icon = f'"{icon_path}"' if icon_path else f'"{exe_path}",0'
    entries = (
        (rf"Software\Classes\{PSICE_FILE_EXTENSION}", PSICE_PROG_ID),
        (rf"Software\Classes\{PSICE_PROG_ID}", PSICE_FILE_TYPE_DESCRIPTION),
        (rf"Software\Classes\{PSICE_PROG_ID}\DefaultIcon", default_icon),
        (rf"Software\Classes\{PSICE_PROG_ID}\shell\open\command", f'"{exe_path}" "%1"'),
    )

    try:
        for subkey, value in entries:
            with winreg.CreateKeyEx(
                winreg.HKEY_CURRENT_USER,
                subkey,
                0,
                winreg.KEY_SET_VALUE,
            ) as key:
                winreg.SetValueEx(key, "", 0, winreg.REG_SZ, value)
    except Exception:
        logger.warning("Failed to register .psice file association in HKCU.", exc_info=True)
        return False

    _notify_shell_assoc_changed()
    return True


def unregister_file_association() -> bool:
    """Remove Psice's ``.psice`` file association in ``HKCU\\Software\\Classes``."""
    if sys.platform != "win32" or not getattr(sys, "frozen", False):
        return False

    try:
        import winreg
    except ImportError:
        logger.debug("winreg is unavailable; skipping .psice file association removal.")
        return False

    ext_subkey = rf"Software\Classes\{PSICE_FILE_EXTENSION}"
    prog_id_subkey = rf"Software\Classes\{PSICE_PROG_ID}"

    try:
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, ext_subkey, 0, winreg.KEY_READ) as key:
                ext_owner, _ = winreg.QueryValueEx(key, "")
        except FileNotFoundError:
            ext_owner = None

        if ext_owner == PSICE_PROG_ID:
            _delete_registry_tree(winreg, winreg.HKEY_CURRENT_USER, ext_subkey)

        _delete_registry_tree(winreg, winreg.HKEY_CURRENT_USER, prog_id_subkey)
    except Exception:
        logger.warning("Failed to unregister .psice file association in HKCU.", exc_info=True)
        return False

    _notify_shell_assoc_changed()
    return True


def get_file_association_status() -> dict[str, Any]:
    """Return the current ``.psice`` Windows file association state for this executable."""
    auto_register = is_auto_associate_enabled()
    if sys.platform != "win32" or not getattr(sys, "frozen", False) or not sys.executable:
        return {
            "supported": False,
            "status": "none",
            "registered_path": None,
            "current_path": None,
            "auto_register": auto_register,
        }

    current_path = str(Path(sys.executable).resolve())
    try:
        import winreg
    except ImportError:
        return {
            "supported": False,
            "status": "none",
            "registered_path": None,
            "current_path": current_path,
            "auto_register": auto_register,
        }

    ext_subkey = rf"Software\Classes\{PSICE_FILE_EXTENSION}"
    cmd_subkey = rf"Software\Classes\{PSICE_PROG_ID}\shell\open\command"
    registered_path: str | None = None
    status = "none"

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, ext_subkey, 0, winreg.KEY_READ) as key:
            ext_owner, _ = winreg.QueryValueEx(key, "")
        if ext_owner == PSICE_PROG_ID:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, cmd_subkey, 0, winreg.KEY_READ) as key:
                command, _ = winreg.QueryValueEx(key, "")
            if isinstance(command, str):
                registered_path = _extract_command_executable(command)
            if registered_path:
                norm_reg = os.path.normcase(os.path.normpath(registered_path))
                norm_cur = os.path.normcase(os.path.normpath(current_path))
                status = "this_copy" if norm_reg == norm_cur else "other_copy"
    except FileNotFoundError:
        status = "none"
        registered_path = None
    except Exception:
        logger.debug("Failed to read .psice file association from HKCU.", exc_info=True)
        status = "none"
        registered_path = None

    return {
        "supported": True,
        "status": status,
        "registered_path": registered_path,
        "current_path": current_path,
        "auto_register": auto_register,
    }


def _configure_win32_kernel32(kernel32: object) -> None:
    """Configure ctypes argtypes/restype on real Win32 functions to avoid HANDLE truncation."""
    import ctypes

    func_ptr_type = getattr(ctypes, "_FuncPtr", None)
    if func_ptr_type is None:
        return
    create_mutex_fn = getattr(kernel32, "CreateMutexW", None)
    if isinstance(create_mutex_fn, func_ptr_type):
        create_mutex_fn.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
        create_mutex_fn.restype = ctypes.c_void_p
    get_last_error_fn = getattr(kernel32, "GetLastError", None)
    if isinstance(get_last_error_fn, func_ptr_type):
        get_last_error_fn.argtypes = []
        get_last_error_fn.restype = ctypes.c_uint32
    release_mutex_fn = getattr(kernel32, "ReleaseMutex", None)
    if isinstance(release_mutex_fn, func_ptr_type):
        release_mutex_fn.argtypes = [ctypes.c_void_p]
        release_mutex_fn.restype = ctypes.c_int
    open_process_fn = getattr(kernel32, "OpenProcess", None)
    if isinstance(open_process_fn, func_ptr_type):
        open_process_fn.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
        open_process_fn.restype = ctypes.c_void_p
    get_exit_code_fn = getattr(kernel32, "GetExitCodeProcess", None)
    if isinstance(get_exit_code_fn, func_ptr_type):
        get_exit_code_fn.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        get_exit_code_fn.restype = ctypes.c_int
    close_handle_fn = getattr(kernel32, "CloseHandle", None)
    if isinstance(close_handle_fn, func_ptr_type):
        close_handle_fn.argtypes = [ctypes.c_void_p]
        close_handle_fn.restype = ctypes.c_int


def _acquire_single_instance_mutex() -> tuple[Any | None, bool]:
    """Acquire the Windows single-instance named mutex.

    Returns ``(handle, already_exists)``. Outside Windows, or if Win32 APIs are
    unavailable, returns ``(None, False)`` so startup proceeds without blocking.
    """
    if sys.platform != "win32":
        return None, False
    try:
        import ctypes

        win_dll = getattr(ctypes, "WinDLL", None)
        if win_dll is None:
            return None, False
        kernel32 = win_dll("kernel32", use_last_error=True)
        _configure_win32_kernel32(kernel32)
        ctypes.set_last_error(0)
        handle = kernel32.CreateMutexW(None, True, _SINGLE_INSTANCE_MUTEX_NAME)
        last_error = ctypes.get_last_error()
        if not handle:
            return None, last_error == _ERROR_ALREADY_EXISTS
        if last_error == _ERROR_ALREADY_EXISTS:
            kernel32.CloseHandle(handle)
            return None, True
        return handle, False
    except Exception:
        logger.debug("Failed to acquire Windows single-instance mutex.", exc_info=True)
        return None, False


def _release_single_instance_mutex(handle: Any | None) -> None:
    """Release and close a mutex handle returned by ``_acquire_single_instance_mutex``."""
    if handle is None or sys.platform != "win32":
        return
    try:
        import ctypes

        windll = getattr(ctypes, "windll", None)
        if windll is None:
            return
        kernel32 = windll.kernel32
        _configure_win32_kernel32(kernel32)
        try:
            kernel32.ReleaseMutex(handle)
        finally:
            kernel32.CloseHandle(handle)
    except Exception:
        logger.debug("Failed to release Windows single-instance mutex.", exc_info=True)


def _is_process_alive(pid: int) -> bool:
    """Return True when the process identified by ``pid`` appears to be alive."""
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
        return False

    if sys.platform == "win32":
        try:
            import ctypes

            windll = getattr(ctypes, "windll", None)
            if windll is None:
                return False
            kernel32 = windll.kernel32
            _configure_win32_kernel32(kernel32)
            handle = kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
            if not handle:
                return False
            try:
                dword_cls = getattr(ctypes, "c_uint32", _ctypes_dword)
                byref_fn = getattr(ctypes, "byref", _ctypes_byref)
                exit_code = dword_cls()
                if not kernel32.GetExitCodeProcess(handle, byref_fn(exit_code)):
                    return False
                return int(exit_code.value) == _STILL_ACTIVE
            finally:
                kernel32.CloseHandle(handle)
        except Exception:
            logger.debug(
                "Failed to verify Windows process liveness for PID %d.", pid, exc_info=True
            )
            return False

    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def _write_instance_file(port: int, token: str) -> Path | None:
    """Write active single-instance metadata (PID, port, token) to disk."""
    path = resolve_instance_file_path()
    payload = {
        "pid": os.getpid(),
        "port": port,
        "token": token,
    }
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload), encoding="utf-8")
    except OSError:
        logger.debug("Failed to write single-instance metadata file %s.", path, exc_info=True)
        return None
    return path


def _remove_instance_file(token: str) -> None:
    """Remove the single-instance metadata file if it belongs to this process token."""
    path = resolve_instance_file_path()
    try:
        raw = path.read_text(encoding="utf-8")
        data = json.loads(raw)
    except (OSError, ValueError):
        return
    if isinstance(data, dict) and data.get("token") == token:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            logger.debug("Failed to remove single-instance metadata file %s.", path, exc_info=True)


def _try_forward_to_running_instance(open_file: Path | None) -> bool:
    """Forward an external launch/open request to an already-running Psice instance."""
    path = resolve_instance_file_path()
    try:
        raw = path.read_text(encoding="utf-8")
        data = json.loads(raw)
    except (OSError, ValueError):
        return False
    if not isinstance(data, dict):
        return False

    pid = data.get("pid")
    port = data.get("port")
    token = data.get("token")
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return False
    if not isinstance(port, int) or isinstance(port, bool) or not (1 <= port <= 65535):
        return False
    if not isinstance(token, str) or not token:
        return False
    if not _is_process_alive(pid):
        return False

    body = json.dumps({"path": str(open_file.resolve()) if open_file is not None else None}).encode(
        "utf-8"
    )
    conn: http.client.HTTPConnection | None = None
    try:
        conn = http.client.HTTPConnection(
            LOCALHOST_HOST,
            port,
            timeout=_INSTANCE_FORWARD_TIMEOUT_S,
        )
        conn.request(
            "POST",
            _INTERNAL_OPEN_FILE_PATH,
            body=body,
            headers={
                "Content-Type": "application/json",
                _INSTANCE_TOKEN_HEADER: token,
            },
        )
        response = conn.getresponse()
        raw_resp = response.read()
        if response.status != 200:
            return False
        parsed = json.loads(raw_resp.decode("utf-8"))
        return isinstance(parsed, dict) and parsed.get("accepted") is True
    except (OSError, http.client.HTTPException, ValueError):
        return False
    finally:
        if conn is not None:
            conn.close()


def _is_event_set(event: Any) -> bool:
    """Return True when a pywebview event-like object reports that it is already set."""
    is_set = getattr(event, "is_set", None)
    return callable(is_set) and is_set() is True


def _is_window_minimized(window: Any) -> bool:
    """Return True when the underlying native window is currently minimized."""
    native = getattr(window, "native", None)
    if native is not None:
        window_state = getattr(native, "WindowState", None)
        if window_state is not None:
            return str(window_state) == "Minimized"
        if sys.platform == "win32":
            handle = getattr(native, "Handle", None)
            if handle is not None:
                try:
                    import ctypes

                    to_int64 = getattr(handle, "ToInt64", None)
                    hwnd = int(to_int64()) if callable(to_int64) else int(handle)
                    windll = getattr(ctypes, "windll", None)
                    if windll is not None:
                        return bool(windll.user32.IsIconic(hwnd))
                except Exception:
                    logger.debug("Failed to query IsIconic on window handle.", exc_info=True)
    minimized = getattr(window, "minimized", None)
    if isinstance(minimized, bool):
        return minimized
    return False


class _WindowManager:
    """Coordinate multiple pywebview windows sharing a single backend server."""

    def __init__(
        self,
        *,
        closed_event: threading.Event,
        splash_ready_or_closed: threading.Event,
        instance_token: str | None = None,
    ) -> None:
        self._lock = threading.Lock()
        self._windows: list[Any] = []
        self._server: RunningServer | None = None
        self._api: DesktopApi | None = None
        self._closed_event = closed_event
        self._splash_ready_or_closed = splash_ready_or_closed
        self._instance_token = instance_token
        self._allowed_external_files: dict[str, tuple[str, str]] = {}

    def set_server(self, server: RunningServer) -> None:
        """Bind the active RunningServer instance."""
        with self._lock:
            self._server = server

    def set_api(self, api: "DesktopApi") -> None:
        """Bind the shared DesktopApi instance for secondary windows."""
        with self._lock:
            self._api = api

    def register_window(self, window: Any) -> None:
        """Register an active pywebview window."""
        with self._lock:
            if window not in self._windows:
                self._windows.append(window)

    def unregister_window(self, window: Any) -> None:
        """Remove a closed window and shut down the server when the last window closes."""
        window_key = id(window)
        with _closing_lock:
            _closing_windows.discard(window_key)
            _pending_async_close_windows.pop(window_key, None)
            _bypass_close_guard_windows.discard(window_key)

        with self._lock:
            self._windows = [existing for existing in self._windows if existing is not window]
            remaining = len(self._windows)
            server = self._server
            instance_token = self._instance_token

        if remaining == 0:
            self._closed_event.set()
            self._splash_ready_or_closed.set()
            if instance_token is not None:
                _remove_instance_file(instance_token)
            if server is not None:
                server.server.should_exit = True

    def _active_window(self) -> Any | None:
        with self._lock:
            return self._windows[-1] if self._windows else None

    @staticmethod
    def bring_to_front(window: Any) -> None:
        """Restore if minimized and raise an existing pywebview window to the foreground."""
        if _is_window_minimized(window):
            try:
                restore = getattr(window, "restore", None)
                if callable(restore):
                    restore()
            except Exception:
                logger.debug("Failed to restore window.", exc_info=True)
        try:
            window.on_top = True
            window.on_top = False
        except Exception:
            logger.debug("Failed to toggle window.on_top.", exc_info=True)

    def handle_external_open(self, path_str: str | None) -> bool:
        """Bring the active window to front and prompt/open an externally launched file."""
        with self._lock:
            if self._closed_event.is_set() or not self._windows:
                return False
            window = self._windows[-1]

        def _deliver() -> None:
            self.bring_to_front(window)
            if path_str is None:
                return
            file_path = Path(path_str)
            payload, error = _read_launch_file(file_path)
            if error is not None:
                _display_notice_banner(
                    window,
                    error,
                    element_id=_OPEN_FILE_ERROR_BANNER_ID,
                    variant="error",
                )
                return
            if payload is None:
                return
            file_name, file_text = payload
            resolved_path = str(file_path.resolve())
            with self._lock:
                self._allowed_external_files[resolved_path] = payload
                while len(self._allowed_external_files) > 32:
                    self._allowed_external_files.pop(next(iter(self._allowed_external_files)))

            handler_kind = _wait_for_external_open_handler(
                window,
                stop_event=self._closed_event,
            )
            if handler_kind == "prompt":
                js = (
                    "void window.psicePromptExternalOpen("
                    f"{json.dumps(file_name)}, {json.dumps(file_text)}, {json.dumps(resolved_path)}"
                    ")"
                )
                try:
                    window.evaluate_js(js)
                    return
                except Exception:
                    logger.debug("psicePromptExternalOpen failed; falling back.", exc_info=True)
                _deliver_launch_file(
                    window,
                    file_name,
                    file_text,
                    stop_event=self._closed_event,
                )
            elif handler_kind == "open":
                _deliver_launch_file(
                    window,
                    file_name,
                    file_text,
                    stop_event=self._closed_event,
                )
            elif not self._closed_event.is_set():
                logger.warning("Timed out waiting for editor handlers to open %s.", file_name)
                _display_notice_banner(
                    window,
                    f"Impossible d'ouvrir « {file_name} » : l'éditeur n'est pas prêt.",
                    element_id=_OPEN_FILE_ERROR_BANNER_ID,
                    variant="error",
                )

        threading.Thread(
            target=_deliver,
            name="psice-external-open",
            daemon=True,
        ).start()
        return True

    def open_file_in_new_window(self, path_str: str) -> bool:
        """Open a relayed .psice file in a new pywebview window sharing the running server."""
        with self._lock:
            server = self._server
            api = self._api
            if server is None or self._closed_event.is_set():
                return False
            payload = self._allowed_external_files.pop(path_str, None)
            if payload is None:
                try:
                    resolved = str(Path(path_str).resolve())
                except OSError:
                    resolved = path_str
                payload = self._allowed_external_files.pop(resolved, None)

        if payload is None:
            logger.warning("Rejected unapproved path for new window: %s.", path_str)
            return False

        window_id = uuid.uuid4().hex[:12]
        url = f"{server.url}?window={window_id}"
        try:
            new_window = _create_app_window(url, js_api=api)
        except Exception:
            logger.warning("Failed to create secondary window for %s.", path_str, exc_info=True)
            return False

        self.register_window(new_window)
        window_closed = threading.Event()
        handler_lock = threading.Lock()
        file_handled = False
        closed_handled = False

        def _on_new_loaded() -> None:
            nonlocal file_handled
            with handler_lock:
                if file_handled or window_closed.is_set() or self._closed_event.is_set():
                    return
                file_handled = True
            _handle_launch_file(
                new_window,
                payload,
                None,
                window_closed,
            )

        def _on_new_closed() -> None:
            nonlocal closed_handled
            with handler_lock:
                if closed_handled:
                    return
                closed_handled = True
                window_closed.set()
            self.unregister_window(new_window)

        new_window.events.loaded += _on_new_loaded
        new_window.events.closed += _on_new_closed
        if _is_event_set(new_window.events.closed):
            _on_new_closed()
        elif _is_event_set(new_window.events.loaded):
            _on_new_loaded()
        return True


class DesktopApi:
    """pywebview JS API bridge exposed to the frontend as ``window.pywebview.api``."""

    def __init__(self, window_manager: _WindowManager | None = None) -> None:
        self._window_manager = window_manager

    def get_file_association_status(self) -> dict[str, Any]:
        """Return the current .psice file association status."""
        return get_file_association_status()

    def set_auto_associate_psice(self, enabled: bool) -> dict[str, Any]:
        """Update the auto-associate preference and return the updated status."""
        ok = set_auto_associate_enabled(bool(enabled))
        status = get_file_association_status()
        status["ok"] = ok
        return status

    def register_file_association(self) -> dict[str, Any]:
        """Register .psice association for this executable and return the updated status."""
        ok = register_file_association()
        status = get_file_association_status()
        status["ok"] = ok
        return status

    def unregister_file_association(self) -> dict[str, Any]:
        """Remove Psice's .psice file association and disable auto-association on startup."""
        ok = unregister_file_association()
        if ok:
            set_auto_associate_enabled(False)
        status = get_file_association_status()
        status["ok"] = ok
        return status

    def open_file_in_new_window(self, path: str) -> bool:
        """Open the given schematic file in a new Psice window."""
        if self._window_manager is None or not path:
            return False
        return self._window_manager.open_file_in_new_window(path)


def _is_webview2_runtime_available() -> bool:
    """Return True when Microsoft Edge WebView2 Runtime is available (or not on Windows)."""
    if sys.platform != "win32":
        return True

    folder = os.environ.get("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", "").strip()
    if folder and Path(folder).is_dir():
        return True

    try:
        import winreg
    except ImportError:
        return False

    candidates = (
        (
            winreg.HKEY_LOCAL_MACHINE,
            rf"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{_WEBVIEW2_CLIENT_GUID}",
        ),
        (
            winreg.HKEY_LOCAL_MACHINE,
            rf"SOFTWARE\Microsoft\EdgeUpdate\Clients\{_WEBVIEW2_CLIENT_GUID}",
        ),
        (
            winreg.HKEY_CURRENT_USER,
            rf"Software\Microsoft\EdgeUpdate\Clients\{_WEBVIEW2_CLIENT_GUID}",
        ),
    )
    for root, subkey in candidates:
        try:
            with winreg.OpenKey(root, subkey, 0, winreg.KEY_READ) as key:
                version, _ = winreg.QueryValueEx(key, "pv")
        except OSError:
            continue
        if isinstance(version, str):
            cleaned = version.strip()
            if cleaned and cleaned != "0.0.0.0":
                return True
    return False


def _ensure_webview2_runtime() -> None:
    """Abort with a clear French error when WebView2 Runtime is missing on Windows."""
    if sys.platform != "win32" or _is_webview2_runtime_available():
        return
    if sys.stderr is None or getattr(sys, "frozen", False):
        try:
            import ctypes

            windll = getattr(ctypes, "windll", None)
            if windll is not None:
                windll.user32.MessageBoxW(
                    0, _WEBVIEW2_MISSING_MESSAGE, _WEBVIEW2_MISSING_TITLE, 0x10
                )
        except Exception:
            logger.debug("Failed to display missing WebView2 error dialog.", exc_info=True)
    exc = RuntimeError(_WEBVIEW2_MISSING_MESSAGE)
    exc._notified = True  # type: ignore[attr-defined]
    raise exc


def _wait_and_forward_to_running_instance(
    open_file: Path | None,
    *,
    timeout: float = _SINGLE_INSTANCE_WAIT_TIMEOUT_S,
    poll_interval: float = _SINGLE_INSTANCE_POLL_INTERVAL_S,
) -> bool:
    """Retry forwarding briefly when an OS mutex indicates another instance is starting up."""
    deadline = time.monotonic() + timeout
    while True:
        if _try_forward_to_running_instance(open_file):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(poll_interval)


def _start_webview(
    *,
    debug: bool,
    storage_path: str | None,
    func: Callable[[], None] | None = None,
) -> None:
    """Start pywebview with EdgeChromium enforced on Windows."""
    start_kwargs: dict[str, Any] = {
        "debug": debug,
        "icon": resolve_app_icon(),
        "private_mode": False,
        "storage_path": storage_path,
    }
    if func is not None:
        start_kwargs["func"] = func
    if sys.platform == "win32":
        start_kwargs["gui"] = "edgechromium"
    webview.start(**start_kwargs)


def launch(
    *,
    dev_url: str | None = None,
    frontend_dist: Path | None = None,
    port: int | None = None,
    debug: bool = False,
    open_file: Path | None = None,
) -> None:
    """Open the pywebview desktop window, starting a local backend unless dev_url is set.

    When ``dev_url`` (or ``PSICE_DEV_URL``) is set, the launcher opens that URL directly
    without starting ``RunningServer`` because Vite proxies ``/api`` to
    ``http://127.0.0.1:8000``; run ``uv run uvicorn app.main:app --reload`` (port 8000)
    alongside ``pnpm dev``. Combining ``port`` with ``dev_url`` or ``PSICE_DEV_URL`` raises
    ``ValueError``.

    When ``open_file`` is provided, the launcher reads the schematic file and passes its
    name and text to ``window.psiceOpenFile(name, text)`` once the frontend is ready, or
    displays an error banner if the file cannot be read.
    """
    resolved_dev_url = resolve_dev_url(dev_url)
    if resolved_dev_url is not None and port is not None:
        raise ValueError(
            f"L'option --port ne peut pas être utilisée avec --dev-url ou {DEV_URL_ENV_VAR} : "
            "aucun serveur backend n'est démarré dans ce mode "
            "(lancez `uv run uvicorn app.main:app --reload` sur le port 8000)."
        )

    mutex_handle: Any = None
    if resolved_dev_url is None and port is None:
        if _try_forward_to_running_instance(open_file):
            return
        mutex_handle, already_exists = _acquire_single_instance_mutex()
        if already_exists and _wait_and_forward_to_running_instance(open_file):
            return

    try:
        _ensure_webview2_runtime()

        if is_auto_associate_enabled():
            register_file_association()

        launch_file_payload: tuple[str, str] | None = None
        launch_file_error: str | None = None
        if open_file is not None:
            launch_file_payload, launch_file_error = _read_launch_file(open_file)
            if launch_file_error is not None:
                logger.warning("Unable to open launch file %s: %s", open_file, launch_file_error)

        if resolved_dev_url is not None:
            storage_path = resolve_storage_path()
            desktop_api = DesktopApi()
            window = _create_app_window(resolved_dev_url, js_api=desktop_api)
            if launch_file_payload is not None or launch_file_error is not None:
                dev_closed_event = threading.Event()
                dev_file_handled = False

                def _on_dev_loaded() -> None:
                    nonlocal dev_file_handled
                    if dev_file_handled or dev_closed_event.is_set():
                        return
                    dev_file_handled = _handle_launch_file(
                        window,
                        launch_file_payload,
                        launch_file_error,
                        dev_closed_event,
                    )

                def _on_dev_closed() -> None:
                    dev_closed_event.set()

                window.events.loaded += _on_dev_loaded
                window.events.closed += _on_dev_closed
                try:
                    _start_webview(debug=debug, storage_path=storage_path)
                finally:
                    dev_closed_event.set()
            else:
                _start_webview(debug=debug, storage_path=storage_path)
            return

        storage_path = resolve_storage_path()
        closed_event = threading.Event()
        splash_ready_or_closed = threading.Event()
        instance_token = secrets.token_hex(32)
        window_manager = _WindowManager(
            closed_event=closed_event,
            splash_ready_or_closed=splash_ready_or_closed,
            instance_token=instance_token,
        )
        desktop_api = DesktopApi(window_manager)
        window_manager.set_api(desktop_api)
        app = create_launcher_app(
            frontend_dist=frontend_dist,
            on_external_open=window_manager.handle_external_open,
            instance_token=instance_token,
        )
        server_port: int | None = resolve_default_port() if port is None else port
        fallback_notice: str | None = None
        if port is None and server_port != DEFAULT_SERVER_PORT:
            fallback_notice = _build_port_fallback_notice(
                DEFAULT_SERVER_PORT,
                is_psice_running=_is_psice_health_ok(LOCALHOST_HOST, DEFAULT_SERVER_PORT),
            )
            server_port = None
        server = RunningServer(app, host=LOCALHOST_HOST, port=server_port)
        window_manager.set_server(server)
        try:
            window = _create_app_window(None, html_content=build_splash_html(), js_api=desktop_api)
        except Exception:
            server.stop()
            raise

        window_manager.register_window(window)
        worker_started = threading.Event()
        worker_done = threading.Event()
        splash_loaded_at: float | None = None
        app_url_requested = False
        notice_shown = False
        launch_file_handled = False
        startup_error: Exception | None = None

        def _on_loaded() -> None:
            nonlocal splash_loaded_at, notice_shown, launch_file_handled
            if splash_loaded_at is None:
                splash_loaded_at = time.monotonic()
            splash_ready_or_closed.set()
            if (
                app_url_requested
                and fallback_notice is not None
                and not notice_shown
                and not closed_event.is_set()
            ):
                notice_shown = True
                notice_text = fallback_notice
                threading.Thread(
                    target=_display_port_fallback_notice,
                    args=(window, notice_text),
                    name="psice-port-notice",
                    daemon=True,
                ).start()
            if app_url_requested and not launch_file_handled and not closed_event.is_set():
                launch_file_handled = _handle_launch_file(
                    window,
                    launch_file_payload,
                    launch_file_error,
                    closed_event,
                )

        def _on_closed() -> None:
            window_manager.unregister_window(window)

        window.events.loaded += _on_loaded
        window.events.closed += _on_closed

        def _startup_worker() -> None:
            nonlocal server, fallback_notice, app_url_requested, startup_error
            worker_started.set()
            try:
                try:
                    server.start()
                except RuntimeError:
                    # Guard against another process binding DEFAULT_SERVER_PORT
                    # after resolve_default_port().
                    if (
                        port is not None
                        or server.port != DEFAULT_SERVER_PORT
                        or closed_event.is_set()
                    ):
                        raise
                    is_psice_running = _is_psice_health_ok(LOCALHOST_HOST, DEFAULT_SERVER_PORT)
                    logger.warning(
                        "Default port %d became unavailable before server startup; "
                        "retrying on an ephemeral port (localStorage will not persist).",
                        DEFAULT_SERVER_PORT,
                    )
                    fallback_notice = _build_port_fallback_notice(
                        DEFAULT_SERVER_PORT,
                        is_psice_running=is_psice_running,
                    )
                    server = RunningServer(app, host=LOCALHOST_HOST, port=None)
                    window_manager.set_server(server)
                    if closed_event.is_set():
                        server.stop()
                        return
                    server.start()
                _wait_for_health_endpoint(server.url, stop_event=closed_event)
                if not closed_event.is_set():
                    _write_instance_file(server.port, instance_token)
                if not splash_ready_or_closed.wait(SPLASH_READY_TIMEOUT_S):
                    logger.warning(
                        "Splash screen did not emit 'loaded' within %.1fs; proceeding anyway.",
                        SPLASH_READY_TIMEOUT_S,
                    )
                if splash_loaded_at is not None and not closed_event.is_set():
                    remaining = SPLASH_MIN_DISPLAY_S - (time.monotonic() - splash_loaded_at)
                    if remaining > 0:
                        closed_event.wait(remaining)
                if not closed_event.is_set():
                    app_url_requested = True
                    window.load_url(server.url)
            except Exception as exc:
                if closed_event.is_set():
                    return
                startup_error = exc
                error_message = _format_launch_error(exc, port=port)
                splash_ready_or_closed.wait(SPLASH_READY_TIMEOUT_S)
                if not closed_event.is_set():
                    try:
                        window.load_html(build_startup_error_html(error_message))
                    except Exception:
                        logger.debug("Failed to display startup error in window.", exc_info=True)
                    else:
                        exc._displayed_in_window = True  # type: ignore[attr-defined]
            finally:
                worker_done.set()

        try:
            _start_webview(func=_startup_worker, debug=debug, storage_path=storage_path)
        finally:
            closed_event.set()
            splash_ready_or_closed.set()
            _remove_instance_file(instance_token)
            server.stop()
            if worker_started.is_set():
                worker_done.wait(timeout=SERVER_SHUTDOWN_TIMEOUT_S)

        if startup_error is not None:
            raise startup_error
    finally:
        _release_single_instance_mutex(mutex_handle)


async def _asgi_get(app: ASGIApp, path: str, host: str) -> tuple[int, bytes]:
    """Execute an in-process ASGI HTTP GET request without opening a socket."""
    scope: Scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": b"",
        "root_path": "",
        "headers": [(b"host", host.encode("ascii"))],
        "client": (LOCALHOST_HOST, 0),
        "server": (LOCALHOST_HOST, 80),
    }
    status_code = 0
    body_chunks: list[bytes] = []
    disconnected = asyncio.Event()

    async def _receive() -> dict[str, Any]:  # pragma: no cover - GET requests read no body
        await disconnected.wait()
        return {"type": "http.disconnect"}

    async def _send(message: dict[str, Any]) -> None:
        nonlocal status_code
        msg_type = message["type"]
        if msg_type == "http.response.start":
            status_code = int(message["status"])
        elif msg_type == "http.response.body":
            body_chunks.append(bytes(message.get("body", b"")))
            if not message.get("more_body", False):
                disconnected.set()

    await app(scope, _receive, _send)
    return status_code, b"".join(body_chunks)


async def _verify_launcher_app(app: Starlette) -> None:
    """Verify API routing, static frontend mounting, and TrustedHostMiddleware on an app."""
    async with app.router.lifespan_context(app):
        health_status, health_body = await _asgi_get(app, "/api/health", LOCALHOST_HOST)
        if health_status != 200 or json.loads(health_body) != {"status": "ok"}:
            raise RuntimeError(
                f"La route /api/health a renvoyé une réponse inattendue ({health_status})."
            )

        index_status, index_body = await _asgi_get(app, "/", LOCALHOST_HOST)
        if index_status != 200 or b"<html" not in index_body.lower():
            raise RuntimeError(
                f"La page d'accueil du frontend a renvoyé une réponse invalide ({index_status})."
            )

        evil_status, _ = await _asgi_get(app, "/api/health", "evil.example")
        if evil_status != 400:
            raise RuntimeError(
                "Le middleware TrustedHostMiddleware n'a pas rejeté un hôte invalide "
                f"({evil_status})."
            )


def _resolve_self_check_frontend_dist(frontend_dist: Path | None) -> Path:
    """Resolve and validate the built frontend directory for self-check mode."""
    if frontend_dist is not None:
        resolved = frontend_dist.resolve() if (frontend_dist / "index.html").is_file() else None
    else:
        resolved = resolve_frontend_dist()
    if resolved is None:
        raise RuntimeError(
            "Le dossier compilé du frontend (frontend/dist/index.html) est introuvable."
        )
    return resolved


def _verify_desktop_runtime() -> str:
    """Load the .NET assemblies the pywebview window needs, without opening a window.

    On Windows, pywebview drives WebView2 through pythonnet. .NET Framework refuses to load
    assemblies carrying the "downloaded from the Internet" mark unless Psice.exe.config
    allows it, so importing the backend here catches that failure in the self-check.
    """
    if sys.platform != "win32":
        return "skipped"
    try:
        importlib.import_module(_DESKTOP_RUNTIME_MODULE)
    except Exception as exc:
        raise RuntimeError(
            f"Les composants .NET de la fenêtre (pythonnet, WebView2) ne se chargent pas : {exc}"
        ) from exc
    return "ok"


def run_self_check(*, frontend_dist: Path | None = None) -> str:
    """Verify frontend assets, ASGI app, library, ngspice, RC simulation and window runtime."""
    resolved_dist = _resolve_self_check_frontend_dist(frontend_dist)

    library = load_library()
    if not library:
        raise RuntimeError("La bibliothèque de composants est vide ou introuvable.")

    app = create_launcher_app(frontend_dist=resolved_dist)
    asyncio.run(_verify_launcher_app(app))

    try:
        ngspice_exe = locate_ngspice()
    except NgspiceNotFoundError as exc:
        raise RuntimeError("Le simulateur ngspice est introuvable dans le package.") from exc

    rc_netlist = NetlistResult(
        netlist=(
            "* Psice self-check RC\n"
            "V1 in 0 PULSE(0 5 0 1n 1n 10m 20m)\n"
            "R1 in out 1k\n"
            "C1 out 0 1u\n"
            ".tran 10u 5m 0 10u\n"
            ".end\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )
    result = run_simulation(
        rc_netlist,
        TranAnalysis(stop_time=0.005, max_step=1e-5),
        ngspice_path=ngspice_exe,
    )
    if result.errors:
        raise RuntimeError(f"La simulation RC hors ligne a échoué : {result.errors[0].message}")

    v_out = next((trace for trace in result.traces if trace.name == "v(out)"), None)
    if result.axis is None or not result.axis.values or v_out is None or not v_out.values:
        raise RuntimeError("La simulation RC hors ligne n'a produit aucune courbe valide.")

    final_v = v_out.values[-1]
    if not (4.9 <= final_v <= 5.05):
        raise RuntimeError(
            "La simulation RC hors ligne a produit une tension finale incohérente "
            f"({final_v:.4f} V)."
        )

    desktop_runtime = _verify_desktop_runtime()

    return (
        f"Self-check OK: frontend={resolved_dist}, library={len(library)}, "
        f"ngspice={ngspice_exe}, rc_points={len(result.axis.values)}, "
        f"v_out_final={final_v:.4f}V, desktop_runtime={desktop_runtime}"
    )


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="psice",
        description="Launch the Psice desktop application.",
        epilog=(
            "Dev mode: run 'uv run uvicorn app.main:app --reload' (port 8000) in backend/ "
            "alongside 'pnpm dev' in frontend/, then pass --dev-url http://127.0.0.1:5173."
        ),
    )
    parser.add_argument(
        "--dev-url",
        default=None,
        help=(
            f"Localhost frontend dev server URL (overrides {DEV_URL_ENV_VAR}). "
            "Opens the window directly without starting the backend server; requires running "
            "'uv run uvicorn app.main:app --reload' (port 8000) alongside 'pnpm dev'. "
            "Cannot be combined with --port."
        ),
    )
    parser.add_argument(
        "--frontend-dist",
        type=Path,
        default=None,
        help="Path to the built frontend directory.",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=None,
        help=(
            "Localhost port for the embedded backend server "
            f"(default: {DEFAULT_SERVER_PORT}, falling back to an ephemeral free port if busy; "
            "cannot be combined with --dev-url)."
        ),
    )
    parser.add_argument(
        "--debug",
        action="store_true",
        help="Enable pywebview developer tools and debug logging.",
    )
    parser.add_argument(
        "--self-check",
        action="store_true",
        help=(
            "Verify bundled frontend assets, ASGI app, component library, ngspice, "
            "an offline RC simulation and the window's .NET runtime without opening a GUI window."
        ),
    )
    parser.add_argument(
        "file",
        nargs="?",
        type=Path,
        default=None,
        metavar="FILE",
        help="Optional schematic file (.psice or .json) to open on startup.",
    )
    return parser


def _format_launch_error(exc: Exception, *, port: int | None = None) -> str:
    """Translate a launcher exception into a clear French user-facing error message."""
    raw = str(exc)
    if isinstance(exc, ValueError):
        if "Port must be" in raw:
            return f"Numéro de port invalide ({port}) : le port doit être compris entre 0 et 65535."
        return raw
    if isinstance(exc, TimeoutError):
        if port is not None:
            return f"Délai d'attente dépassé lors du démarrage du serveur local sur le port {port}."
        return "Délai d'attente dépassé lors du démarrage du serveur backend local."
    if isinstance(exc, OSError):
        if port is not None:
            return (
                f"Impossible de démarrer le serveur local sur le port {port} "
                f"(port déjà utilisé ou erreur système : {raw})."
            )
        return f"Erreur système lors du démarrage de Psice : {raw}"
    if "failed to start" in raw or "exited before becoming ready" in raw:
        if port is not None:
            return (
                f"Impossible de démarrer le serveur local sur le port {port} "
                "(port déjà occupé ou erreur de démarrage)."
            )
        return "Impossible de démarrer le serveur backend local de Psice."
    if "Failed to create the Psice desktop window" in raw:
        return "Impossible de créer la fenêtre de l'application Psice."
    return f"Erreur lors du lancement de Psice : {raw}"


def _notify_error(message: str) -> None:
    """Show a native error dialog on frozen Windows windowed builds without blocking tests."""
    if sys.platform != "win32" or not getattr(sys, "frozen", False):
        return
    try:
        import ctypes

        mb_iconerror = 0x10
        windll = getattr(ctypes, "windll", None)
        if windll is not None:
            windll.user32.MessageBoxW(None, message, WINDOW_TITLE, mb_iconerror)
    except Exception:
        logger.debug("Failed to display native error dialog.", exc_info=True)


def _report_error(exc: Exception, message: str) -> None:
    """Log a startup failure and present a French error message to the user."""
    logger.error("Launcher failed (%s): %s", type(exc).__name__, exc)
    # INFO reaches psice.log but not the terminal, where the short French message is enough.
    logger.info("Launcher failure details:", exc_info=exc)
    if sys.stderr is not None:
        print(f"Erreur : {message}", file=sys.stderr)
    elif not getattr(exc, "_displayed_in_window", False) and not getattr(exc, "_notified", False):
        _notify_error(message)


_LOG_FILENAME = "psice.log"
_LOG_MAX_BYTES = 2 * 1024 * 1024
_LOG_BACKUP_COUNT = 3
_LOG_FORMAT = "%(asctime)s %(levelname)s [%(name)s] %(message)s"


def _attach_console_handler(root_logger: logging.Logger) -> None:
    """Keep warnings visible in the terminal, when there is one (development).

    Python only prints them by itself while the root logger has no handler, so adding the log
    file would silence the terminal.
    """
    if sys.stderr is None:
        return
    console = logging.StreamHandler()
    console.setLevel(logging.WARNING)
    # pywebview already prints its own messages.
    console.addFilter(lambda record: record.name != "pywebview")
    root_logger.addHandler(console)


def _configure_file_logging(log_dir: Path | None = None) -> Path | None:
    """Attach a rotating UTF-8 file handler for the desktop launcher and return the log path."""
    target_dir = log_dir if log_dir is not None else _resolve_app_data_dir()
    log_path = target_dir / _LOG_FILENAME
    try:
        target_dir.mkdir(parents=True, exist_ok=True)
        root_logger = logging.getLogger()
        resolved_target = log_path.resolve()
        for existing in root_logger.handlers:
            if isinstance(existing, logging.handlers.RotatingFileHandler):
                try:
                    if Path(existing.baseFilename).resolve() == resolved_target:
                        return log_path
                except OSError:
                    continue
        handler = logging.handlers.RotatingFileHandler(
            log_path,
            maxBytes=_LOG_MAX_BYTES,
            backupCount=_LOG_BACKUP_COUNT,
            encoding="utf-8",
        )
        handler.setFormatter(logging.Formatter(_LOG_FORMAT))
        root_logger.addHandler(handler)
        _attach_console_handler(root_logger)
        if root_logger.level == logging.NOTSET or root_logger.level > logging.INFO:
            root_logger.setLevel(logging.INFO)
        return log_path
    except OSError:
        return None


def _install_exception_logging() -> None:
    """Log unhandled main-thread and worker-thread exceptions to the log file and the terminal.

    The default hooks are not called on top: the logging handlers already print the traceback.
    """

    def _sys_hook(exc_type: type[BaseException], exc: BaseException, tb: Any) -> None:
        if issubclass(exc_type, KeyboardInterrupt):
            sys.__excepthook__(exc_type, exc, tb)
            return
        logger.critical("Unhandled exception", exc_info=(exc_type, exc, tb))

    def _thread_hook(args: threading.ExceptHookArgs) -> None:
        exc_type = args.exc_type
        exc = args.exc_value
        if issubclass(exc_type, SystemExit) or exc is None:
            return
        thread_name = args.thread.name if args.thread is not None else "unknown"
        logger.critical(
            "Unhandled exception in thread %s",
            thread_name,
            exc_info=(exc_type, exc, args.exc_traceback),
        )

    sys.excepthook = _sys_hook
    threading.excepthook = _thread_hook


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entrypoint for the Psice desktop launcher."""
    parser = _build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    try:
        if args.self_check:
            if args.dev_url is not None or args.port is not None or args.file is not None:
                raise ValueError(
                    "L'option --self-check ne peut pas être utilisée avec "
                    "--dev-url, --port ou un fichier."
                )
            summary = run_self_check(frontend_dist=args.frontend_dist)
            if sys.stdout is not None:
                print(summary)
            return 0

        _configure_file_logging()
        _install_exception_logging()
        launch(
            dev_url=args.dev_url,
            frontend_dist=args.frontend_dist,
            port=args.port,
            debug=args.debug,
            open_file=args.file,
        )
    except ValueError as exc:
        _report_error(exc, _format_launch_error(exc, port=args.port))
        return 2
    except Exception as exc:
        _report_error(exc, _format_launch_error(exc, port=args.port))
        return 1
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
