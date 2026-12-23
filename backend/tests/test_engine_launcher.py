"""Unit and integration tests for backend.app.engines.launcher."""

import asyncio
import http.client
import json
import re
import socket
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import httpx
import pytest
import uvicorn
from fastapi.testclient import TestClient
from starlette.routing import Match, NoMatchFound
from starlette.types import Receive, Scope, Send

from app.engines import launcher
from app.engines.locator import NgspiceNotFoundError, locate_ngspice
from app.main import app as backend_app
from app.models.netlist import Diagnostic
from app.models.simulation import Axis, SimulationResult, Trace


def _has_ngspice() -> bool:
    try:
        locate_ngspice()
    except NgspiceNotFoundError:
        return False
    return True


def _touch(path: Path, content: str = "") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8", newline="\n")
    return path


@pytest.fixture(autouse=True)
def _isolate_launcher_env(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, restore_process_hooks: None
) -> None:
    """Isolate tests from host PSICE_DEV_URL, user data directories and logging hooks."""
    monkeypatch.delenv(launcher.DEV_URL_ENV_VAR, raising=False)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "localappdata"))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "xdg"))


def test_find_free_port_returns_bindable_localhost_port() -> None:
    port = launcher.find_free_port()
    assert 1 <= port <= 65535
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((launcher.LOCALHOST_HOST, port))


@pytest.mark.parametrize("bad_host", ["0.0.0.0", "localhost", "192.168.1.10", "::"])
def test_find_free_port_rejects_non_loopback_ip_host(bad_host: str) -> None:
    with pytest.raises(ValueError, match="127.0.0.1"):
        launcher.find_free_port(host=bad_host)


def test_resolve_default_port_prefers_fixed_port_and_falls_back_when_busy(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    preferred = launcher.find_free_port()
    assert launcher.resolve_default_port(preferred=preferred) == preferred

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as blocker:
        blocker.bind((launcher.LOCALHOST_HOST, preferred))
        blocker.listen(1)
        monkeypatch.setattr(launcher, "_is_psice_health_ok", lambda *_a, **_kw: False)
        with caplog.at_level("WARNING"):
            fallback = launcher.resolve_default_port(preferred=preferred)

    assert fallback != preferred
    assert 1 <= fallback <= 65535
    assert f"Default port {preferred} is unavailable" in caplog.text

    caplog.clear()
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as blocker:
        blocker.bind((launcher.LOCALHOST_HOST, preferred))
        blocker.listen(1)
        monkeypatch.setattr(launcher, "_is_psice_health_ok", lambda *_a, **_kw: True)
        with caplog.at_level("WARNING"):
            fallback_psice = launcher.resolve_default_port(preferred=preferred)

    assert fallback_psice != preferred
    assert f"Default port {preferred} is held by another running Psice instance" in caplog.text

    with pytest.raises(ValueError, match="127.0.0.1"):
        launcher.resolve_default_port(host="0.0.0.0", preferred=preferred)
    for bad_port in (0, -1, 65536, True):
        with pytest.raises(ValueError, match="Port"):
            launcher.resolve_default_port(preferred=bad_port)  # type: ignore[arg-type]


def test_is_psice_health_ok_checks_status_and_payload(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    app = launcher.create_launcher_app(frontend_dist=tmp_path / "missing")
    with launcher.RunningServer(app) as server:
        assert launcher._is_psice_health_ok(server.host, server.port) is True

    # Non-200 / invalid JSON / connection errors return False cleanly.
    class _FakeConn:
        def __init__(self, status: int, body: bytes) -> None:
            self.status = status
            self.body = body
            self.closed = False

        def request(self, _method: str, _path: str) -> None:
            return None

        def getresponse(self) -> SimpleNamespace:
            return SimpleNamespace(status=self.status, read=lambda: self.body)

        def close(self) -> None:
            self.closed = True

    monkeypatch.setattr(
        launcher.http.client,
        "HTTPConnection",
        lambda *_a, **_kw: _FakeConn(200, b'{"status": "other"}'),
    )
    assert launcher._is_psice_health_ok("127.0.0.1", 47521) is False

    monkeypatch.setattr(
        launcher.http.client,
        "HTTPConnection",
        lambda *_a, **_kw: _FakeConn(503, b'{"status": "ok"}'),
    )
    assert launcher._is_psice_health_ok("127.0.0.1", 47521) is False

    monkeypatch.setattr(
        launcher.http.client,
        "HTTPConnection",
        lambda *_a, **_kw: _FakeConn(200, b"not-json"),
    )
    assert launcher._is_psice_health_ok("127.0.0.1", 47521) is False

    monkeypatch.setattr(
        launcher.http.client,
        "HTTPConnection",
        lambda *_a, **_kw: (_ for _ in ()).throw(OSError("refused")),
    )
    assert launcher._is_psice_health_ok("127.0.0.1", 47521) is False


def test_resolve_storage_path_across_platforms_and_failures(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Windows with LOCALAPPDATA.
    local_app_data = tmp_path / "win_local"
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setenv("LOCALAPPDATA", str(local_app_data))
    win_path = launcher.resolve_storage_path()
    assert win_path == str(local_app_data / "Psice" / "webview")
    assert Path(win_path).is_dir()

    # Windows without LOCALAPPDATA falls back to ~/AppData/Local.
    fake_home = tmp_path / "home"
    monkeypatch.setenv("LOCALAPPDATA", "   ")
    monkeypatch.setattr(Path, "home", classmethod(lambda _cls: fake_home))
    assert launcher.resolve_storage_path() == str(
        fake_home / "AppData" / "Local" / "Psice" / "webview"
    )

    # macOS uses ~/Library/Application Support/Psice/webview.
    monkeypatch.setattr(sys, "platform", "darwin")
    assert launcher.resolve_storage_path() == str(
        fake_home / "Library" / "Application Support" / "Psice" / "webview"
    )

    # Linux uses XDG_DATA_HOME or ~/.local/share.
    xdg = tmp_path / "xdg_custom"
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setenv("XDG_DATA_HOME", str(xdg))
    assert launcher.resolve_storage_path() == str(xdg / "psice" / "webview")
    monkeypatch.delenv("XDG_DATA_HOME", raising=False)
    assert launcher.resolve_storage_path() == str(
        fake_home / ".local" / "share" / "psice" / "webview"
    )

    # Creation failure returns None cleanly.
    def fail_mkdir(self: Path, *_args: object, **_kwargs: object) -> None:
        raise OSError("permission denied")

    monkeypatch.setattr(Path, "mkdir", fail_mkdir)
    with caplog.at_level("WARNING"):
        assert launcher.resolve_storage_path() is None
    assert "Unable to create persistent webview storage directory" in caplog.text
    monkeypatch.undo()

    # Unwritable directory returns None cleanly.
    monkeypatch.setattr(launcher.os, "access", lambda *_args: False)
    with caplog.at_level("WARNING"):
        assert launcher.resolve_storage_path() is None
    assert "is not writable" in caplog.text


@pytest.mark.parametrize(
    "valid_url",
    [
        "http://127.0.0.1:5173",
        "http://localhost:5173/",
        "https://localhost:8443/app",
        "http://[::1]:5173",
        "  http://LOCALHOST:5173  ",
    ],
)
def test_validate_dev_url_accepts_localhost(valid_url: str) -> None:
    assert launcher.validate_dev_url(valid_url) == valid_url.strip()


@pytest.mark.parametrize(
    "invalid_url",
    [
        "",
        "   ",
        "http://evil.example:5173",
        "https://0.0.0.0:5173",
        "http://192.168.1.25:5173",
        "http://localhost.evil.com:5173",
        "http://127.0.0.1.nip.io:5173",
        "ftp://127.0.0.1:5173",
        "file:///C:/index.html",
        "javascript:alert(1)",
        "http://user:pass@127.0.0.1:5173",
        "http://127.0.0.1:99999",
        "http://localhost\n:5173",
        "http://localhost\r:5173",
        "http://localhost\t:5173",
        "http://localhost:5173/app path",
        "http://localhost:5173\x00",
        "http://localhost:5173\x7f",
    ],
)
def test_validate_dev_url_rejects_unsafe_or_remote_urls(invalid_url: str) -> None:
    with pytest.raises(ValueError):
        launcher.validate_dev_url(invalid_url)


def test_resolve_dev_url_precedence_and_env(monkeypatch: pytest.MonkeyPatch) -> None:
    assert launcher.resolve_dev_url() is None

    monkeypatch.setenv(launcher.DEV_URL_ENV_VAR, "   ")
    assert launcher.resolve_dev_url() is None

    monkeypatch.setenv(launcher.DEV_URL_ENV_VAR, "http://localhost:5173")
    assert launcher.resolve_dev_url() == "http://localhost:5173"
    assert launcher.resolve_dev_url("http://127.0.0.1:4173") == "http://127.0.0.1:4173"

    monkeypatch.setenv(launcher.DEV_URL_ENV_VAR, "http://evil.example:5173")
    with pytest.raises(ValueError):
        launcher.resolve_dev_url()


@pytest.mark.parametrize(
    "subpath",
    [
        Path("frontend") / "dist" / "index.html",
        Path("frontend_dist") / "index.html",
    ],
)
def test_resolve_frontend_dist_meipass(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, subpath: Path
) -> None:
    fake_launcher = tmp_path / "repo" / "backend" / "app" / "engines" / "launcher.py"
    _touch(fake_launcher)
    monkeypatch.setattr(launcher, "__file__", str(fake_launcher))

    meipass = tmp_path / "bundle"
    index_file = _touch(meipass / subpath, "<html></html>")
    monkeypatch.setattr(sys, "_MEIPASS", str(meipass), raising=False)
    monkeypatch.setattr(sys, "frozen", False, raising=False)

    assert launcher.resolve_frontend_dist() == index_file.parent.resolve()


def test_resolve_frontend_dist_frozen_exe_sibling(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_launcher = tmp_path / "repo" / "backend" / "app" / "engines" / "launcher.py"
    _touch(fake_launcher)
    monkeypatch.setattr(launcher, "__file__", str(fake_launcher))
    monkeypatch.delattr(sys, "_MEIPASS", raising=False)

    fake_exe = _touch(tmp_path / "dist" / "Psice.exe")
    index_file = _touch(tmp_path / "dist" / "frontend" / "dist" / "index.html", "<html></html>")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(fake_exe))

    assert launcher.resolve_frontend_dist() == index_file.parent.resolve()


def test_resolve_frontend_dist_dev_layout_and_missing_index(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = tmp_path / "repo"
    fake_launcher = repo / "backend" / "app" / "engines" / "launcher.py"
    _touch(fake_launcher)
    monkeypatch.setattr(launcher, "__file__", str(fake_launcher))
    monkeypatch.delattr(sys, "_MEIPASS", raising=False)
    monkeypatch.setattr(sys, "frozen", False, raising=False)

    # An empty frontend/dist without index.html should not be treated as built.
    (repo / "frontend" / "dist").mkdir(parents=True)
    assert launcher.resolve_frontend_dist() is None

    index_file = _touch(repo / "frontend" / "dist" / "index.html", "<html></html>")
    assert launcher.resolve_frontend_dist() == index_file.parent.resolve()


def test_launcher_app_trusted_host_middleware(tmp_path: Path) -> None:
    app = launcher.create_launcher_app(frontend_dist=tmp_path / "missing")

    with TestClient(app, base_url="http://127.0.0.1:1234") as client:
        response = client.get("/api/health")
        assert response.status_code == 200
        assert response.json() == {"status": "ok"}

    with TestClient(app, base_url="http://localhost") as client:
        response = client.get("/api/health")
        assert response.status_code == 200
        assert response.json() == {"status": "ok"}

    with TestClient(app, base_url="http://127.0.0.1:1234") as client:
        evil_api = client.get("/api/health", headers={"Host": "evil.example"})
        evil_root = client.get("/", headers={"Host": "evil.example:8000"})
        assert evil_api.status_code == 400
        assert evil_root.status_code == 400

    # Default TestClient host ("testserver") is also rejected by TrustedHostMiddleware.
    with TestClient(app) as client:
        assert client.get("/api/health").status_code == 400

    # app.main.app itself must remain unmutated for direct API tests.
    with TestClient(backend_app) as direct_client:
        assert direct_client.get("/api/health").status_code == 200


def test_launcher_app_preserves_api_and_schema_routes(tmp_path: Path) -> None:
    app = launcher.create_launcher_app(frontend_dist=tmp_path / "missing")

    with TestClient(app, base_url="http://127.0.0.1:4321") as client:
        assert client.get("/api/health").status_code == 200

        empty_req = {"schematic": {"version": 2}, "analysis": {"kind": "op"}}
        # The routes are implemented: an empty circuit is a user error (200 + NO_GROUND).
        for route in ("/api/netlist", "/api/simulate"):
            response = client.post(route, json=empty_req)
            assert response.status_code == 200
            assert [e["code"] for e in response.json()["errors"]] == ["NO_GROUND"]
        assert client.post("/api/netlist", json={"schematic": {"version": 1}}).status_code == 422

        # Unknown /api/* routes must reach FastAPI (JSON 404), never static fallback HTML.
        missing_api = client.get("/api/does-not-exist")
        assert missing_api.status_code == 404
        assert missing_api.json() == {"detail": "Not Found"}

        docs = client.get("/docs")
        assert docs.status_code == 200
        assert "text/html" in docs.headers["content-type"]

        schema = client.get("/openapi.json")
        assert schema.status_code == 200
        assert "/api/health" in schema.json()["paths"]

    assert app.url_path_for("health") == "/api/health"
    with pytest.raises(NoMatchFound):
        app.url_path_for("nonexistent_route_name")

    api_route = app.routes[0]
    assert api_route.matches({"type": "lifespan"}) == (Match.NONE, {})


def test_launcher_app_serves_static_frontend_dist(tmp_path: Path) -> None:
    dist_dir = tmp_path / "dist"
    _touch(dist_dir / "index.html", "<!doctype html><html><body>Psice UI</body></html>")
    _touch(dist_dir / "favicon.svg", "<svg></svg>")
    _touch(dist_dir / "assets" / "app-abc123.js", "console.log('psice');")

    app = launcher.create_launcher_app(frontend_dist=dist_dir)
    with TestClient(app, base_url="http://127.0.0.1:8000") as client:
        index_res = client.get("/")
        assert index_res.status_code == 200
        assert "Psice UI" in index_res.text
        assert index_res.headers.get("cache-control") == "no-cache"
        assert "etag" in index_res.headers
        assert "last-modified" in index_res.headers

        revalidated_res = client.get("/", headers={"If-None-Match": index_res.headers["etag"]})
        assert revalidated_res.status_code == 304
        assert revalidated_res.headers.get("cache-control") == "no-cache"

        explicit_index_res = client.get("/index.html")
        assert explicit_index_res.status_code == 200
        assert explicit_index_res.headers.get("cache-control") == "no-cache"

        favicon_res = client.get("/favicon.svg")
        assert favicon_res.status_code == 200
        assert favicon_res.headers.get("cache-control") == "no-cache"

        asset_res = client.get("/assets/app-abc123.js")
        assert asset_res.status_code == 200
        assert "console.log('psice');" in asset_res.text
        assert "no-cache" not in asset_res.headers.get("cache-control", "")

        missing_res = client.get("/assets/missing.js")
        assert missing_res.status_code == 404

        assert client.get("/api/health").json() == {"status": "ok"}


def test_launcher_app_serves_french_fallback_when_dist_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(launcher, "resolve_frontend_dist", lambda: None)
    app = launcher.create_launcher_app()

    with TestClient(app, base_url="http://localhost:8000") as client:
        root_res = client.get("/")
        assert root_res.status_code == 200
        assert "text/html" in root_res.headers["content-type"]
        assert root_res.headers.get("cache-control") == "no-cache"
        assert "Interface frontend non compilée" in root_res.text
        assert "pnpm build" in root_res.text
        assert "--dev-url" in root_res.text
        assert "uv run uvicorn app.main:app --reload" in root_res.text
        assert "port 8000" in root_res.text
        assert "pnpm dev" in root_res.text
        assert "/api/health" in root_res.text

        idx_res = client.get("/index.html")
        assert idx_res.status_code == 200
        assert "Interface frontend non compilée" in idx_res.text

    # Explicit nonexistent directory also falls back cleanly even if auto-resolve would match.
    fallback_app = launcher.create_launcher_app(frontend_dist=tmp_path / "does_not_exist")
    with TestClient(fallback_app, base_url="http://127.0.0.1:8000") as client:
        assert client.get("/").status_code == 200


def test_running_server_validation_and_windowed_stdio_config(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app = launcher.create_launcher_app()

    with pytest.raises(ValueError, match="127.0.0.1"):
        launcher.RunningServer(app, host="0.0.0.0")

    for bad_port in (-1, 65536, True):
        with pytest.raises(ValueError, match="Port"):
            launcher.RunningServer(app, port=bad_port)  # type: ignore[arg-type]

    monkeypatch.setattr(sys, "stdout", None)
    monkeypatch.setattr(sys, "stderr", None)
    config = launcher._build_uvicorn_config(app, launcher.LOCALHOST_HOST, 12345)
    assert config.log_config is None
    assert config.host == "127.0.0.1"
    assert config.port == 12345


def test_running_server_real_http_lifecycle(tmp_path: Path) -> None:
    app = launcher.create_launcher_app(frontend_dist=tmp_path / "missing")
    with launcher.RunningServer(app) as srv:
        assert srv.host == "127.0.0.1"
        assert srv.url == f"http://127.0.0.1:{srv.port}/"
        assert srv.server.started is True

        ok_res = httpx.get(f"{srv.url}api/health", timeout=2.0)
        assert ok_res.status_code == 200
        assert ok_res.json() == {"status": "ok"}

        bad_host = httpx.get(
            f"{srv.url}api/health",
            headers={"Host": "evil.example"},
            timeout=2.0,
        )
        assert bad_host.status_code == 400

    assert srv.server.should_exit is True
    assert srv._thread is not None
    assert not srv._thread.is_alive()


def test_running_server_start_is_idempotent(monkeypatch: pytest.MonkeyPatch) -> None:
    app = launcher.create_launcher_app()

    class _FakeServer:
        def __init__(self, config: uvicorn.Config) -> None:
            self.config = config
            self.started = False
            self.should_exit = False
            self.run_calls = 0

        def run(self) -> None:
            self.run_calls += 1
            self.started = True
            while not self.should_exit:
                time.sleep(0.01)

    monkeypatch.setattr(launcher.uvicorn, "Server", _FakeServer)
    with launcher.RunningServer(app, port=45681) as srv:
        assert srv.start() is srv
        assert srv.server.run_calls == 1  # type: ignore[attr-defined]


def test_running_server_mocked_startup_failures(monkeypatch: pytest.MonkeyPatch) -> None:
    app = launcher.create_launcher_app()

    class _EarlyExitServer:
        def __init__(self, config: uvicorn.Config) -> None:
            self.config = config
            self.started = False
            self.should_exit = False

        def run(self) -> None:
            return

    monkeypatch.setattr(launcher.uvicorn, "Server", _EarlyExitServer)
    srv = launcher.RunningServer(app, port=45678, startup_timeout=0.5)
    with pytest.raises(RuntimeError, match="exited before becoming ready"):
        srv.start()

    class _ErrorServer(_EarlyExitServer):
        def run(self) -> None:
            raise OSError("address already in use")

    monkeypatch.setattr(launcher.uvicorn, "Server", _ErrorServer)
    err_srv = launcher.RunningServer(app, port=45679, startup_timeout=0.5)
    with pytest.raises(RuntimeError, match="failed to start"):
        err_srv.start()

    class _HangServer(_EarlyExitServer):
        def run(self) -> None:
            while not self.should_exit:
                time.sleep(0.01)

    monkeypatch.setattr(launcher.uvicorn, "Server", _HangServer)
    hang_srv = launcher.RunningServer(app, port=45680, startup_timeout=0.05)
    with pytest.raises(TimeoutError, match="Timed out"):
        hang_srv.start()
    assert hang_srv.server.should_exit is True


def test_on_window_closing_no_unsaved_changes() -> None:
    window = MagicMock()
    window.native = None
    window.events._pywebviewready.is_set.return_value = True
    window.evaluate_js.return_value = False

    assert launcher.on_window_closing(window) is True
    window.evaluate_js.assert_called_once_with(launcher.UNSAVED_CHANGES_JS)
    window.create_confirmation_dialog.assert_not_called()


def test_on_window_closing_none_result_allows_close() -> None:
    window = MagicMock()
    window.native = None
    window.events._pywebviewready.is_set.return_value = True
    window.evaluate_js.return_value = None

    assert launcher.on_window_closing(window) is True
    window.create_confirmation_dialog.assert_not_called()


@pytest.mark.parametrize(("dialog_choice", "expected_close"), [(False, False), (True, True)])
def test_on_window_closing_prompts_french_dialog_when_unsaved(
    dialog_choice: bool, expected_close: bool
) -> None:
    window = MagicMock()
    window.native = None
    window.events._pywebviewready.is_set.return_value = True
    window.evaluate_js.side_effect = lambda script, **_kw: script == launcher.UNSAVED_CHANGES_JS
    window.create_confirmation_dialog.return_value = dialog_choice

    assert launcher.on_window_closing(window) is expected_close
    window.create_confirmation_dialog.assert_called_once_with(
        "Psice",
        "Le schéma contient des modifications non enregistrées. Fermer quand même ?",
    )


def test_on_window_closing_skips_eval_when_js_not_ready() -> None:
    ready_event = threading.Event()
    window = SimpleNamespace(
        native=None,
        events=SimpleNamespace(_pywebviewready=ready_event),
        evaluate_js=MagicMock(),
        create_confirmation_dialog=MagicMock(),
    )

    assert launcher.on_window_closing(window) is True
    window.evaluate_js.assert_not_called()
    window.create_confirmation_dialog.assert_not_called()


def test_on_window_closing_fails_closed_on_js_error(
    caplog: pytest.LogCaptureFixture,
) -> None:
    window = MagicMock()
    window.native = None
    window.events._pywebviewready.is_set.return_value = True
    window.evaluate_js.side_effect = RuntimeError("JS bridge unavailable")
    window.create_confirmation_dialog.return_value = False

    with caplog.at_level("WARNING"):
        assert launcher.on_window_closing(window) is False

    window.create_confirmation_dialog.assert_called_once_with(
        "Psice",
        "Le schéma contient des modifications non enregistrées. Fermer quand même ?",
    )
    assert "Failed to query unsaved changes" in caplog.text

    window.create_confirmation_dialog.return_value = True
    assert launcher.on_window_closing(window) is True


def test_on_window_closing_allows_close_when_confirmation_dialog_fails(
    caplog: pytest.LogCaptureFixture,
) -> None:
    window = MagicMock()
    window.native = None
    window.events._pywebviewready.is_set.return_value = True
    window.evaluate_js.side_effect = lambda script, **_kw: script == launcher.UNSAVED_CHANGES_JS
    window.create_confirmation_dialog.side_effect = RuntimeError("dialog error")

    with caplog.at_level("ERROR"):
        assert launcher.on_window_closing(window) is True
    assert "Failed to show unsaved changes confirmation dialog" in caplog.text


def test_on_window_closing_delegates_to_psice_request_close_and_destroys_without_guard() -> None:
    captured_callbacks: list[Callable[[object], None]] = []
    destroy_results: list[bool] = []

    class _FakeWindow:
        native = None
        events = SimpleNamespace(_pywebviewready=SimpleNamespace(is_set=lambda: True))
        create_confirmation_dialog = MagicMock()

        def evaluate_js(
            self, script: str, callback: Callable[[object], None] | None = None
        ) -> object:
            if script == launcher.UNSAVED_CHANGES_JS:
                return True
            if script == launcher.CLOSE_REQUEST_CHECK_JS:
                return True
            if script == launcher.CLOSE_REQUEST_JS:
                assert callback is not None
                captured_callbacks.append(callback)
                return True
            raise AssertionError(f"Unexpected JS: {script}")

        def destroy(self) -> None:
            # Simulate pywebview FormClosing firing on destroy while psiceHasUnsavedChanges() is
            # still true (e.g. after "Fermer sans enregistrer").
            destroy_results.append(launcher.on_window_closing(self))

    window = _FakeWindow()
    assert launcher.on_window_closing(window) is False
    window.create_confirmation_dialog.assert_not_called()
    assert len(captured_callbacks) == 1

    # Subsequent close clicks re-check and re-invoke psiceRequestClose() (CloseDialog returns the
    # existing Promise if still open, or opens a fresh dialog after a reload).
    assert launcher.on_window_closing(window) is False
    assert len(captured_callbacks) == 2

    # Stale callback from the first request must be ignored once superseded.
    captured_callbacks[0](True)
    assert destroy_results == []

    captured_callbacks[1](True)
    assert destroy_results == [True]
    # Bypass flag is consumed once, so a later close check runs normally.
    assert launcher.on_window_closing(window) is False
    assert len(captured_callbacks) == 3
    captured_callbacks[2](False)


def test_on_window_closing_retries_psice_request_close_after_unanswered_request() -> None:
    captured_callbacks: list[Callable[[object], None]] = []
    destroy_calls = 0

    class _FakeWindow:
        native = None
        events = SimpleNamespace(_pywebviewready=SimpleNamespace(is_set=lambda: True))
        create_confirmation_dialog = MagicMock()

        def evaluate_js(
            self, script: str, callback: Callable[[object], None] | None = None
        ) -> object:
            if script in (launcher.UNSAVED_CHANGES_JS, launcher.CLOSE_REQUEST_CHECK_JS):
                return True
            if script == launcher.CLOSE_REQUEST_JS:
                assert callback is not None
                captured_callbacks.append(callback)
                return True
            raise AssertionError(f"Unexpected JS: {script}")

        def destroy(self) -> None:
            nonlocal destroy_calls
            destroy_calls += 1

    window = _FakeWindow()
    # First click opens dialog, then page reloads before the Promise settles (callback never runs).
    assert launcher.on_window_closing(window) is False
    assert len(captured_callbacks) == 1

    # Second click after reload re-requests close and succeeds when confirmed.
    assert launcher.on_window_closing(window) is False
    assert len(captured_callbacks) == 2

    # A late callback from the superseded request must not clear or close prematurely.
    captured_callbacks[0](False)
    assert id(window) in launcher._pending_async_close_windows
    assert destroy_calls == 0

    captured_callbacks[1](True)
    assert destroy_calls == 1
    assert id(window) not in launcher._pending_async_close_windows
    window.create_confirmation_dialog.assert_not_called()


def test_on_window_closing_falls_back_to_native_dialog_when_handler_lost_after_pending() -> None:
    captured_callbacks: list[Callable[[object], None]] = []
    handler_available = True
    window = MagicMock()
    window.native = None
    window.events._pywebviewready.is_set.return_value = True
    window.create_confirmation_dialog.return_value = True

    def fake_eval(script: str, callback: Callable[[object], None] | None = None) -> object:
        if script == launcher.UNSAVED_CHANGES_JS:
            return True
        if script == launcher.CLOSE_REQUEST_CHECK_JS:
            return handler_available
        if script == launcher.CLOSE_REQUEST_JS:
            assert callback is not None
            captured_callbacks.append(callback)
            return True
        raise AssertionError(f"Unexpected JS: {script}")

    window.evaluate_js.side_effect = fake_eval

    assert launcher.on_window_closing(window) is False
    assert len(captured_callbacks) == 1
    assert id(window) in launcher._pending_async_close_windows

    # Renderer crashes or page loses psiceRequestClose before resolving the first request.
    handler_available = False
    assert launcher.on_window_closing(window) is True
    window.create_confirmation_dialog.assert_called_once_with(
        "Psice",
        "Le schéma contient des modifications non enregistrées. Fermer quand même ?",
    )
    assert id(window) not in launcher._pending_async_close_windows


@pytest.mark.parametrize("decision", [False, None, {"message": "rejected"}])
def test_on_window_closing_psice_request_close_cancel_or_error_keeps_window_open(
    decision: object,
) -> None:
    captured_callbacks: list[Callable[[object], None]] = []
    window = MagicMock()
    window.native = None
    window.events._pywebviewready.is_set.return_value = True

    def fake_eval(script: str, callback: Callable[[object], None] | None = None) -> object:
        if script in (launcher.UNSAVED_CHANGES_JS, launcher.CLOSE_REQUEST_CHECK_JS):
            return True
        if script == launcher.CLOSE_REQUEST_JS:
            assert callback is not None
            captured_callbacks.append(callback)
            return "true"
        raise AssertionError(f"Unexpected JS: {script}")

    window.evaluate_js.side_effect = fake_eval

    assert launcher.on_window_closing(window) is False
    assert len(captured_callbacks) == 1

    captured_callbacks[0](decision)
    window.destroy.assert_not_called()
    window.create_confirmation_dialog.assert_not_called()

    # Pending state is cleared, so closing again prompts a new dialog request.
    assert launcher.on_window_closing(window) is False
    assert len(captured_callbacks) == 2
    captured_callbacks[1](False)


@pytest.mark.parametrize("bad_start", [None, False, RuntimeError("eval failed")])
def test_on_window_closing_falls_back_if_request_close_fails_to_start(
    bad_start: object,
) -> None:
    window = MagicMock()
    window.native = None
    window.events._pywebviewready.is_set.return_value = True
    window.create_confirmation_dialog.return_value = True

    def fake_eval(script: str, callback: Callable[[object], None] | None = None) -> object:
        if script in (launcher.UNSAVED_CHANGES_JS, launcher.CLOSE_REQUEST_CHECK_JS):
            return True
        if script == launcher.CLOSE_REQUEST_JS:
            assert callback is not None
            if isinstance(bad_start, Exception):
                raise bad_start
            return bad_start
        raise AssertionError(f"Unexpected JS: {script}")

    window.evaluate_js.side_effect = fake_eval

    assert launcher.on_window_closing(window) is True
    window.create_confirmation_dialog.assert_called_once_with(
        "Psice",
        "Le schéma contient des modifications non enregistrées. Fermer quand même ?",
    )
    assert id(window) not in launcher._pending_async_close_windows


def test_force_close_window_clears_bypass_and_logs_on_destroy_error(
    caplog: pytest.LogCaptureFixture,
) -> None:
    window = MagicMock()
    window.destroy.side_effect = RuntimeError("destroy failed")

    with caplog.at_level("ERROR"):
        launcher._force_close_window(window)

    assert "Failed to destroy window after close confirmation" in caplog.text
    assert id(window) not in launcher._bypass_close_guard_windows


def test_has_unsaved_changes_timeout_and_winforms_do_events(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    release = threading.Event()
    do_events_calls = 0

    def fake_do_events() -> None:
        nonlocal do_events_calls
        do_events_calls += 1
        release.set()

    winforms_mod = ModuleType("System.Windows.Forms")
    winforms_mod.Application = SimpleNamespace(DoEvents=fake_do_events)  # type: ignore[attr-defined]
    system_mod = ModuleType("System")
    windows_mod = ModuleType("System.Windows")
    monkeypatch.setitem(sys.modules, "System", system_mod)
    monkeypatch.setitem(sys.modules, "System.Windows", windows_mod)
    monkeypatch.setitem(sys.modules, "System.Windows.Forms", winforms_mod)

    def slow_eval(_script: str) -> bool:
        release.wait(1.0)
        return True

    window = SimpleNamespace(
        native=SimpleNamespace(InvokeRequired=False),
        events=SimpleNamespace(_pywebviewready=SimpleNamespace(is_set=lambda: True)),
        evaluate_js=slow_eval,
    )
    assert launcher._has_unsaved_changes(window, timeout=0.5) is True
    assert do_events_calls >= 1

    # Also verify fail-closed on timeout (both standard and WinForms wait paths).
    never_done = threading.Event()
    slow_win = SimpleNamespace(
        native=None,
        events=SimpleNamespace(_pywebviewready=SimpleNamespace(is_set=lambda: True)),
        evaluate_js=lambda _script: never_done.wait(1.0),
        create_confirmation_dialog=MagicMock(return_value=False),
    )
    monkeypatch.setattr(launcher, "JS_EVAL_TIMEOUT_S", 0.02)
    with caplog.at_level("WARNING"):
        assert launcher._has_unsaved_changes(slow_win, timeout=0.02) is True
        assert launcher.on_window_closing(slow_win) is False
    slow_win.create_confirmation_dialog.assert_called_once_with(
        "Psice",
        "Le schéma contient des modifications non enregistrées. Fermer quand même ?",
    )
    assert "Timed out querying unsaved changes" in caplog.text

    slow_win.create_confirmation_dialog.return_value = True
    assert launcher.on_window_closing(slow_win) is True

    winforms_timeout_win = SimpleNamespace(
        native=SimpleNamespace(InvokeRequired=False),
        events=SimpleNamespace(_pywebviewready=SimpleNamespace(is_set=lambda: True)),
        evaluate_js=lambda _script: never_done.wait(1.0),
    )
    winforms_mod.Application = SimpleNamespace(DoEvents=lambda: None)  # type: ignore[attr-defined]
    assert launcher._has_unsaved_changes(winforms_timeout_win, timeout=0.03) is True
    never_done.set()

    # If System.Windows.Forms is unavailable, _get_winforms_do_events returns None cleanly.
    monkeypatch.setitem(sys.modules, "System", None)  # type: ignore[arg-type]
    monkeypatch.setitem(sys.modules, "System.Windows.Forms", None)  # type: ignore[arg-type]
    assert launcher._get_winforms_do_events(window) is None


def test_on_window_closing_prevents_reentrant_close() -> None:
    entered = threading.Event()
    allow_finish = threading.Event()
    results: list[bool] = []

    class _FakeWindow:
        native = None
        events = SimpleNamespace(_pywebviewready=SimpleNamespace(is_set=lambda: True))

        def evaluate_js(self, _script: str) -> bool:
            entered.set()
            allow_finish.wait(1.0)
            return False

        def create_confirmation_dialog(self, _title: str, _message: str) -> bool:
            return False

    window = _FakeWindow()
    t1 = threading.Thread(target=lambda: results.append(launcher.on_window_closing(window)))
    t1.start()
    assert entered.wait(1.0)

    # Re-entrant call while first close check is still running must return False.
    assert launcher.on_window_closing(window) is False

    allow_finish.set()
    t1.join(timeout=1.0)
    assert results == [True]
    # Lock/set is cleared afterwards so subsequent closes work normally.
    assert launcher.on_window_closing(window) is True


class _FakeEventHook:
    def __init__(self) -> None:
        self.handlers: list[Callable[..., object]] = []

    def __iadd__(self, handler: Callable[..., object]) -> "_FakeEventHook":
        self.handlers.append(handler)
        return self

    def fire(self) -> None:
        for handler in list(self.handlers):
            handler()


def _make_fake_window() -> SimpleNamespace:
    return SimpleNamespace(
        events=SimpleNamespace(
            closing=_FakeEventHook(),
            loaded=_FakeEventHook(),
            closed=_FakeEventHook(),
        ),
        load_url=MagicMock(),
        load_html=MagicMock(),
    )


def test_resolve_app_icon_meipass_frozen_dev_and_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = tmp_path / "repo"
    fake_launcher = repo / "backend" / "app" / "engines" / "launcher.py"
    _touch(fake_launcher)
    monkeypatch.setattr(launcher, "__file__", str(fake_launcher))
    monkeypatch.delattr(sys, "_MEIPASS", raising=False)
    monkeypatch.setattr(sys, "frozen", False, raising=False)

    assert launcher.resolve_app_icon() is None

    dev_ico = _touch(repo / "assets" / "brand" / "psice.ico", "ico")
    assert launcher.resolve_app_icon() == str(dev_ico.resolve())

    fake_exe = _touch(tmp_path / "dist" / "Psice.exe")
    exe_ico = _touch(tmp_path / "dist" / "assets" / "brand" / "psice.ico", "ico")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(fake_exe))
    assert launcher.resolve_app_icon() == str(exe_ico.resolve())

    meipass = tmp_path / "bundle"
    meipass_ico = _touch(meipass / "assets" / "brand" / "psice.ico", "ico")
    monkeypatch.setattr(sys, "_MEIPASS", str(meipass), raising=False)
    assert launcher.resolve_app_icon() == str(meipass_ico.resolve())

    # Non-.ico paths are never returned even if candidate list yields one.
    png_file = _touch(tmp_path / "psice.png", "png")
    monkeypatch.setattr(launcher, "_candidate_icon_paths", lambda: [png_file])
    assert launcher.resolve_app_icon() is None


def test_build_splash_html_is_offline_animated_and_respects_reduced_motion() -> None:
    splash_html = launcher.build_splash_html()
    assert '<html lang="fr">' in splash_html
    assert "Démarrage du simulateur…" in splash_html
    for author in ("Noé Guenin", "Noémi Voélin", "Damien Bignens", "Antoine Bezençon"):
        assert author in splash_html
    assert "background: #ffffff;" in splash_html
    assert 'viewBox="420.01 299.80 765.99 349.20"' in splash_html
    for color in ("#0F172A", "#2563EB", "#DC2626", "#FADEDE"):
        assert color in splash_html
    for marker in (
        "psice-terminal",
        "psice-p-stroke",
        "psice-spark",
        "psice-dot",
        "psice-letter-s",
        "psice-letter-i",
        "psice-letter-c",
        "psice-letter-e",
        "psice-pin",
        "psice-pin-pulse",
        "stroke-dasharray",
        "stroke-dashoffset",
        "@media (prefers-reduced-motion: reduce)",
    ):
        assert marker in splash_html

    # Only the SVG XML namespace URL may appear; no external fonts, scripts, or stylesheets.
    urls = re.findall(r"https?://[^\s\"'<>]+", splash_html)
    assert urls == ["http://www.w3.org/2000/svg"]
    assert "<script" not in splash_html.lower()
    assert "<link" not in splash_html.lower()


def test_build_startup_error_html_escapes_html_and_uses_french_ui() -> None:
    error_html = launcher.build_startup_error_html('Port <8000> "occupé" & bloqué')
    assert '<html lang="fr">' in error_html
    assert "Impossible de démarrer Psice" in error_html
    assert 'role="alert"' in error_html
    assert "Port &lt;8000&gt; &quot;occupé&quot; &amp; bloqué" in error_html
    assert "<8000>" not in error_html
    assert "Fermez cette fenêtre" in error_html
    assert "http://" not in error_html
    assert "https://" not in error_html


def test_wait_for_health_endpoint_polls_handles_errors_stops_and_times_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Real HTTP health check succeeds against RunningServer.
    app = launcher.create_launcher_app(frontend_dist=tmp_path / "missing")
    with launcher.RunningServer(app) as srv:
        launcher._wait_for_health_endpoint(srv.url, timeout=2.0)

    # Retries on OSError and non-200 status, then succeeds when 200 arrives.
    attempts = 0

    class _FlakyConn:
        def __init__(self, _host: str, _port: int, timeout: float = 1.0) -> None:
            self.timeout = timeout
            self.closed = False

        def request(self, _method: str, _path: str) -> None:
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise OSError("connection refused")

        def getresponse(self) -> SimpleNamespace:
            status = 503 if attempts == 2 else 200
            return SimpleNamespace(status=status, read=lambda: b'{"status":"ok"}')

        def close(self) -> None:
            self.closed = True

    monkeypatch.setattr(launcher.http.client, "HTTPConnection", _FlakyConn)
    monkeypatch.setattr(launcher, "HEALTH_POLL_INTERVAL_S", 0.001)
    launcher._wait_for_health_endpoint("http://127.0.0.1:49999/", timeout=1.0)
    assert attempts == 3

    # Timeout raises TimeoutError cleanly (both without and with stop_event).
    class _FailingConn:
        def __init__(self, _host: str, _port: int, timeout: float = 1.0) -> None:
            self.timeout = timeout

        def request(self, _method: str, _path: str) -> None:
            raise http.client.HTTPException("bad gateway")

        def close(self) -> None:
            return None

    monkeypatch.setattr(launcher.http.client, "HTTPConnection", _FailingConn)
    with pytest.raises(TimeoutError, match="health endpoint"):
        launcher._wait_for_health_endpoint("http://127.0.0.1:49999/", timeout=0.01)

    stop_never = threading.Event()
    with pytest.raises(TimeoutError, match="health endpoint"):
        launcher._wait_for_health_endpoint(
            "http://127.0.0.1:49999/", stop_event=stop_never, timeout=0.01
        )

    # Already-set stop_event exits before connecting.
    stop_now = threading.Event()
    stop_now.set()
    launcher._wait_for_health_endpoint("http://127.0.0.1:49999/", stop_event=stop_now, timeout=1.0)

    # Stop event triggered during an error stops polling immediately without TimeoutError.
    stop_during = threading.Event()

    class _StoppingConn(_FailingConn):
        def request(self, _method: str, _path: str) -> None:
            stop_during.set()
            raise OSError("aborted")

    monkeypatch.setattr(launcher.http.client, "HTTPConnection", _StoppingConn)
    launcher._wait_for_health_endpoint(
        "http://127.0.0.1:49999/", stop_event=stop_during, timeout=1.0
    )

    # Constructor failure leaves conn=None and is still handled safely.
    monkeypatch.setattr(
        launcher.http.client,
        "HTTPConnection",
        lambda *_a, **_kw: (_ for _ in ()).throw(OSError("cannot allocate")),
    )
    with pytest.raises(TimeoutError, match="health endpoint"):
        launcher._wait_for_health_endpoint("http://127.0.0.1:49999/", timeout=0.005)


def test_launch_starts_server_creates_window_and_shuts_down(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    created_windows: list[dict[str, object]] = []
    started_servers: list[object] = []
    health_calls: list[tuple[str, threading.Event | None]] = []

    class _FakeServer:
        def __init__(self, config: uvicorn.Config) -> None:
            self.config = config
            self.started = False
            self.should_exit = False
            started_servers.append(self)

        def run(self) -> None:
            self.started = True
            while not self.should_exit:
                time.sleep(0.01)

    fake_window = _make_fake_window()

    def fake_create_window(title: str, url: str | None, **kwargs: object) -> SimpleNamespace:
        created_windows.append({"title": title, "url": url, "kwargs": kwargs})
        return fake_window

    start_calls: list[dict[str, object]] = []

    def fake_start(
        *,
        func: Callable[[], None] | None = None,
        debug: bool = False,
        icon: str | None = None,
        private_mode: bool = True,
        storage_path: str | None = None,
        **extra: object,
    ) -> None:
        call_entry: dict[str, object] = {
            "debug": debug,
            "icon": icon,
            "has_func": func is not None,
            "private_mode": private_mode,
            "storage_path": storage_path,
        }
        call_entry.update(extra)
        start_calls.append(call_entry)
        fake_window.events.loaded.fire()
        assert func is not None
        func()
        fake_window.events.closed.fire()

    monkeypatch.setattr(launcher, "resolve_app_icon", lambda: r"C:\brand\psice.ico")
    monkeypatch.setattr(launcher, "resolve_storage_path", lambda: r"C:\Users\test\Psice\webview")
    monkeypatch.setattr(
        launcher,
        "_wait_for_health_endpoint",
        lambda url, stop_event=None, timeout=10.0: health_calls.append((url, stop_event)),
    )
    monkeypatch.setattr(launcher.uvicorn, "Server", _FakeServer)
    monkeypatch.setattr(launcher.webview, "create_window", fake_create_window)
    monkeypatch.setattr(launcher.webview, "start", fake_start)

    launcher.launch(frontend_dist=tmp_path / "missing", port=49152, debug=True)

    assert len(started_servers) == 1
    fake_srv = started_servers[0]
    assert fake_srv.config.host == "127.0.0.1"  # type: ignore[attr-defined]
    assert fake_srv.config.port == 49152  # type: ignore[attr-defined]
    assert fake_srv.should_exit is True  # type: ignore[attr-defined]

    assert len(created_windows) == 1
    assert created_windows[0]["title"] == "Psice"
    assert created_windows[0]["url"] is None
    splash_html = str(created_windows[0]["kwargs"]["html"])  # type: ignore[index]
    assert "Démarrage du simulateur…" in splash_html
    assert launcher.on_window_closing in fake_window.events.closing.handlers
    assert len(health_calls) == 1
    assert health_calls[0][0] == "http://127.0.0.1:49152/"
    fake_window.load_url.assert_called_once_with("http://127.0.0.1:49152/")
    fake_window.load_html.assert_not_called()
    expected_start_call: dict[str, object] = {
        "debug": True,
        "icon": r"C:\brand\psice.ico",
        "has_func": True,
        "private_mode": False,
        "storage_path": r"C:\Users\test\Psice\webview",
    }
    if sys.platform == "win32":
        expected_start_call["gui"] = "edgechromium"
    assert start_calls == [expected_start_call]


def test_launch_uses_default_port_when_port_is_none(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    started_ports: list[int] = []

    class _FakeServer:
        def __init__(self, config: uvicorn.Config) -> None:
            self.config = config
            self.started = False
            self.should_exit = False
            started_ports.append(config.port)

        def run(self) -> None:
            self.started = True
            while not self.should_exit:
                time.sleep(0.01)

    fake_window = _make_fake_window()

    def fake_start(**_kwargs: object) -> None:
        fake_window.events.closed.fire()

    monkeypatch.setattr(launcher, "resolve_default_port", lambda: 47521)
    monkeypatch.setattr(launcher.uvicorn, "Server", _FakeServer)
    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: fake_window)
    monkeypatch.setattr(launcher.webview, "start", fake_start)

    launcher.launch(frontend_dist=tmp_path / "missing")
    assert started_ports == [47521]


@pytest.mark.parametrize("is_psice_running", [True, False])
def test_launch_warns_user_when_default_port_falls_back(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    is_psice_running: bool,
) -> None:
    fallback_port = launcher.find_free_port()
    banner_called = threading.Event()
    evaluated_scripts: list[str] = []

    class _FakeServer:
        def __init__(self, config: uvicorn.Config) -> None:
            self.config = config
            self.started = False
            self.should_exit = False

        def run(self) -> None:
            self.started = True
            while not self.should_exit:
                time.sleep(0.01)

    fake_window = _make_fake_window()

    def fake_evaluate_js(script: str) -> None:
        evaluated_scripts.append(script)
        banner_called.set()

    fake_window.evaluate_js = fake_evaluate_js

    def fake_start(**kwargs: object) -> None:
        func = kwargs.get("func")
        assert callable(func)
        fake_window.events.loaded.fire()
        func()
        fake_window.events.loaded.fire()
        assert banner_called.wait(timeout=2.0)
        fake_window.events.closed.fire()

    monkeypatch.setattr(launcher, "resolve_default_port", lambda: fallback_port)
    monkeypatch.setattr(launcher, "_is_psice_health_ok", lambda *_a, **_kw: is_psice_running)
    monkeypatch.setattr(
        launcher,
        "_wait_for_health_endpoint",
        lambda *_a, **_kw: None,
    )
    monkeypatch.setattr(launcher.uvicorn, "Server", _FakeServer)
    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: fake_window)
    monkeypatch.setattr(launcher.webview, "start", fake_start)

    launcher.launch(frontend_dist=tmp_path / "missing")

    assert len(evaluated_scripts) == 1
    assert "psice-port-fallback-banner" in evaluated_scripts[0]
    if is_psice_running:
        assert "Une autre instance de Psice" in evaluated_scripts[0]
    else:
        assert "un autre programme" in evaluated_scripts[0]


def test_launch_retries_ephemeral_port_on_default_port_startup_race(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    started_ports: list[int] = []
    banner_called = threading.Event()

    class _RaceServer:
        def __init__(self, config: uvicorn.Config) -> None:
            self.config = config
            self.started = False
            self.should_exit = False
            started_ports.append(config.port)

        def run(self) -> None:
            if self.config.port == launcher.DEFAULT_SERVER_PORT:
                raise SystemExit(1)
            self.started = True
            while not self.should_exit:
                time.sleep(0.01)

    fake_window = _make_fake_window()

    def failing_evaluate_js(_script: str) -> None:
        banner_called.set()
        raise RuntimeError("js error")

    fake_window.evaluate_js = failing_evaluate_js

    def fake_start(**kwargs: object) -> None:
        func = kwargs.get("func")
        assert callable(func)
        fake_window.events.loaded.fire()
        func()
        fake_window.events.loaded.fire()
        assert banner_called.wait(timeout=2.0)
        fake_window.events.closed.fire()

    monkeypatch.setattr(launcher, "resolve_default_port", lambda: launcher.DEFAULT_SERVER_PORT)
    monkeypatch.setattr(launcher, "_is_psice_health_ok", lambda *_a, **_kw: False)
    monkeypatch.setattr(launcher, "_wait_for_health_endpoint", lambda *_a, **_kw: None)
    monkeypatch.setattr(launcher.uvicorn, "Server", _RaceServer)
    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: fake_window)
    monkeypatch.setattr(launcher.webview, "start", fake_start)

    with caplog.at_level("WARNING"):
        launcher.launch(frontend_dist=tmp_path / "missing")

    assert len(started_ports) == 2
    assert started_ports[0] == launcher.DEFAULT_SERVER_PORT
    assert started_ports[1] != launcher.DEFAULT_SERVER_PORT
    assert "retrying on an ephemeral port" in caplog.text


@pytest.mark.parametrize(
    ("cli_dev_url", "env_dev_url", "expected_url"),
    [
        ("http://127.0.0.1:5173", None, "http://127.0.0.1:5173"),
        (None, "http://localhost:5173", "http://localhost:5173"),
    ],
)
def test_launch_dev_url_opens_directly_without_starting_backend(
    monkeypatch: pytest.MonkeyPatch,
    cli_dev_url: str | None,
    env_dev_url: str | None,
    expected_url: str,
) -> None:
    if env_dev_url is not None:
        monkeypatch.setenv(launcher.DEV_URL_ENV_VAR, env_dev_url)

    created_windows: list[dict[str, object]] = []
    fake_window = _make_fake_window()

    def fake_create_window(title: str, url: str | None, **kwargs: object) -> SimpleNamespace:
        created_windows.append({"title": title, "url": url, "kwargs": kwargs})
        return fake_window

    start_calls: list[dict[str, object]] = []

    def fail_if_called(*_args: object, **_kwargs: object) -> object:
        raise AssertionError("Backend server must not be created or started in --dev-url mode")

    monkeypatch.setattr(launcher, "resolve_app_icon", lambda: r"C:\brand\psice.ico")
    monkeypatch.setattr(launcher, "resolve_storage_path", lambda: r"C:\Users\test\Psice\webview")
    monkeypatch.setattr(launcher, "RunningServer", fail_if_called)
    monkeypatch.setattr(launcher, "create_launcher_app", fail_if_called)
    monkeypatch.setattr(launcher.webview, "create_window", fake_create_window)
    monkeypatch.setattr(
        launcher.webview,
        "start",
        lambda *, debug=False, icon=None, private_mode=True, storage_path=None, **extra: (
            start_calls.append(
                {
                    "debug": debug,
                    "icon": icon,
                    "private_mode": private_mode,
                    "storage_path": storage_path,
                    **extra,
                }
            )
        ),
    )

    launcher.launch(dev_url=cli_dev_url, debug=True)

    assert len(created_windows) == 1
    assert created_windows[0]["title"] == "Psice"
    assert created_windows[0]["url"] == expected_url
    assert launcher.on_window_closing in fake_window.events.closing.handlers
    expected_start_call: dict[str, object] = {
        "debug": True,
        "icon": r"C:\brand\psice.ico",
        "private_mode": False,
        "storage_path": r"C:\Users\test\Psice\webview",
    }
    if sys.platform == "win32":
        expected_start_call["gui"] = "edgechromium"
    assert start_calls == [expected_start_call]


@pytest.mark.parametrize(
    ("cli_dev_url", "env_dev_url", "port"),
    [
        ("http://127.0.0.1:5173", None, 8000),
        ("http://127.0.0.1:5173", None, 0),
        (None, "http://localhost:5173", 8000),
    ],
)
def test_launch_rejects_port_combined_with_dev_url(
    monkeypatch: pytest.MonkeyPatch,
    cli_dev_url: str | None,
    env_dev_url: str | None,
    port: int,
) -> None:
    if env_dev_url is not None:
        monkeypatch.setenv(launcher.DEV_URL_ENV_VAR, env_dev_url)

    with pytest.raises(ValueError, match="--port") as exc_info:
        launcher.launch(dev_url=cli_dev_url, port=port)

    message = str(exc_info.value)
    assert "--dev-url" in message
    assert "aucun serveur backend" in message


def test_cli_help_documents_dev_url_uvicorn_and_pnpm_dev() -> None:
    help_text = launcher._build_parser().format_help()
    assert "--dev-url" in help_text
    assert "--port" in help_text
    assert "uv run uvicorn app.main:app --reload" in help_text
    assert "8000" in help_text
    assert "pnpm dev" in help_text


def test_launch_stops_server_if_webview_start_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    servers: list[object] = []

    class _FakeServer:
        def __init__(self, config: uvicorn.Config) -> None:
            self.config = config
            self.started = False
            self.should_exit = False
            servers.append(self)

        def run(self) -> None:
            self.started = True
            while not self.should_exit:
                time.sleep(0.01)

    fake_window = _make_fake_window()
    monkeypatch.setattr(launcher.uvicorn, "Server", _FakeServer)
    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: fake_window)
    monkeypatch.setattr(
        launcher.webview, "start", lambda **_kw: (_ for _ in ()).throw(RuntimeError("gui failed"))
    )

    with pytest.raises(RuntimeError, match="gui failed"):
        launcher.launch()

    assert len(servers) == 1
    assert servers[0].should_exit is True  # type: ignore[attr-defined]


def test_launch_early_close_aborts_startup_without_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    servers: list[object] = []

    class _AbortOnExitServer:
        def __init__(self, config: uvicorn.Config) -> None:
            self.config = config
            self.started = False
            self.should_exit = False
            servers.append(self)

        def run(self) -> None:
            while not self.should_exit:
                time.sleep(0.01)

    fake_window = _make_fake_window()

    def fake_start(
        *,
        func: Callable[[], None] | None = None,
        debug: bool = False,
        icon: str | None = None,
        **_kwargs: object,
    ) -> None:
        del debug, icon
        fake_window.events.closed.fire()
        assert func is not None
        func()

    monkeypatch.setattr(launcher.uvicorn, "Server", _AbortOnExitServer)
    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: fake_window)
    monkeypatch.setattr(launcher.webview, "start", fake_start)

    launcher.launch()

    assert len(servers) == 1
    assert servers[0].should_exit is True  # type: ignore[attr-defined]
    fake_window.load_url.assert_not_called()
    fake_window.load_html.assert_not_called()


def test_launch_displays_in_window_error_and_handles_load_html_failure(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    notifications: list[str] = []
    monkeypatch.setattr(sys, "stderr", None)
    monkeypatch.setattr(launcher, "_notify_error", notifications.append)

    class _ErrorServer:
        def __init__(self, config: uvicorn.Config) -> None:
            self.config = config
            self.started = False
            self.should_exit = False

        def run(self) -> None:
            raise OSError("address already in use")

    fake_window = _make_fake_window()

    def fake_start(
        *,
        func: Callable[[], None] | None = None,
        debug: bool = False,
        icon: str | None = None,
        **_kwargs: object,
    ) -> None:
        del debug, icon
        fake_window.events.loaded.fire()
        assert func is not None
        func()
        fake_window.events.closed.fire()

    monkeypatch.setattr(launcher.uvicorn, "Server", _ErrorServer)
    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: fake_window)
    monkeypatch.setattr(launcher.webview, "start", fake_start)

    with caplog.at_level("ERROR"):
        exit_code = launcher.main(["--port", "8123"])

    assert exit_code == 1
    fake_window.load_html.assert_called_once()
    rendered = str(fake_window.load_html.call_args.args[0])
    assert "Impossible de démarrer Psice" in rendered
    assert "8123" in rendered
    # Error was already presented inside the window, so no duplicate MessageBoxW is shown.
    assert notifications == []
    assert "Launcher failed (RuntimeError)" in caplog.text

    # If displaying in-window fails, windowed mode falls back to _notify_error.
    broken_window = _make_fake_window()
    broken_window.load_html.side_effect = RuntimeError("webview disposed")

    def fake_start_broken(
        *,
        func: Callable[[], None] | None = None,
        debug: bool = False,
        icon: str | None = None,
        **_kwargs: object,
    ) -> None:
        del debug, icon
        broken_window.events.loaded.fire()
        assert func is not None
        func()
        broken_window.events.closed.fire()

    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: broken_window)
    monkeypatch.setattr(launcher.webview, "start", fake_start_broken)

    with caplog.at_level("DEBUG"):
        assert launcher.main(["--port", "8124"]) == 1

    assert len(notifications) == 1
    assert "8124" in notifications[0]
    assert "Failed to display startup error in window." in caplog.text


def test_launch_displays_in_window_error_for_unexpected_exception(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    dist_dir = tmp_path / "dist"
    _touch(dist_dir / "index.html", "<!doctype html><html><body>Psice</body></html>")
    fake_window = _make_fake_window()
    fake_window.load_url.side_effect = TypeError("unexpected webview error")

    def fake_start(
        *,
        func: Callable[[], None] | None = None,
        debug: bool = False,
        icon: str | None = None,
        **_kwargs: object,
    ) -> None:
        del debug, icon
        fake_window.events.loaded.fire()
        assert func is not None
        func()
        fake_window.events.closed.fire()

    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: fake_window)
    monkeypatch.setattr(launcher.webview, "start", fake_start)

    exit_code = launcher.main(["--frontend-dist", str(dist_dir)])

    assert exit_code == 1
    fake_window.load_html.assert_called_once()
    rendered = str(fake_window.load_html.call_args.args[0])
    assert "Impossible de démarrer Psice" in rendered
    assert "unexpected webview error" in rendered


def test_launch_real_server_waits_for_loaded_before_load_url_and_closed_during_wait(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    # 1. Real threaded startup: health passes before `loaded`, load_url runs only after `loaded`.
    dist_dir = tmp_path / "dist"
    _touch(dist_dir / "index.html", "<!doctype html><html><body>Psice</body></html>")
    timeline: list[str] = []
    health_done = threading.Event()
    load_url_called = threading.Event()
    fake_window = _make_fake_window()

    def record_load_url(url: str) -> None:
        timeline.append(f"load_url:{url}")
        load_url_called.set()

    fake_window.load_url.side_effect = record_load_url
    orig_wait_health = launcher._wait_for_health_endpoint

    def tracked_wait_health(
        url: str, *, stop_event: threading.Event | None = None, timeout: float = 10.0
    ) -> None:
        orig_wait_health(url, stop_event=stop_event, timeout=timeout)
        timeline.append("health_ok")
        health_done.set()

    def fake_start_threaded(
        *,
        func: Callable[[], None] | None = None,
        debug: bool = False,
        icon: str | None = None,
        **_kwargs: object,
    ) -> None:
        del debug, icon
        assert func is not None
        worker = threading.Thread(target=func)
        worker.start()
        assert health_done.wait(3.0)
        assert not load_url_called.is_set()
        timeline.append("loaded")
        fake_window.events.loaded.fire()
        assert load_url_called.wait(2.0)
        fake_window.events.closed.fire()
        worker.join(timeout=2.0)

    monkeypatch.setattr(launcher, "_wait_for_health_endpoint", tracked_wait_health)
    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: fake_window)
    monkeypatch.setattr(launcher.webview, "start", fake_start_threaded)

    launcher.launch(frontend_dist=dist_dir)

    assert timeline[0] == "health_ok"
    assert timeline[1] == "loaded"
    assert timeline[2].startswith("load_url:http://127.0.0.1:")

    # 2. If closed fires after health succeeds while waiting for loaded, load_url is skipped.
    health_done.clear()
    closed_window = _make_fake_window()

    def fake_start_close_before_loaded(
        *,
        func: Callable[[], None] | None = None,
        debug: bool = False,
        icon: str | None = None,
        **_kwargs: object,
    ) -> None:
        del debug, icon
        assert func is not None
        worker = threading.Thread(target=func)
        worker.start()
        assert health_done.wait(3.0)
        closed_window.events.closed.fire()
        worker.join(timeout=2.0)

    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: closed_window)
    monkeypatch.setattr(launcher.webview, "start", fake_start_close_before_loaded)

    launcher.launch(frontend_dist=dist_dir)
    closed_window.load_url.assert_not_called()
    closed_window.load_html.assert_not_called()


def test_launch_stops_server_if_window_creation_returns_none(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    servers: list[object] = []

    class _FakeServer:
        def __init__(self, config: uvicorn.Config) -> None:
            self.config = config
            self.started = False
            self.should_exit = False
            servers.append(self)

        def run(self) -> None:
            self.started = True
            while not self.should_exit:
                time.sleep(0.01)

    monkeypatch.setattr(launcher.uvicorn, "Server", _FakeServer)
    monkeypatch.setattr(launcher.webview, "create_window", lambda *_args, **_kwargs: None)

    with pytest.raises(RuntimeError, match="Failed to create"):
        launcher.launch()

    assert len(servers) == 1
    assert servers[0].should_exit is True  # type: ignore[attr-defined]


def test_main_cli_success_and_validation_errors(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
    tmp_path: Path,
) -> None:
    captured: list[dict[str, object]] = []

    def fake_launch(
        *,
        dev_url: str | None = None,
        frontend_dist: Path | None = None,
        port: int | None = None,
        debug: bool = False,
        open_file: Path | None = None,
    ) -> None:
        captured.append(
            {
                "dev_url": dev_url,
                "frontend_dist": frontend_dist,
                "port": port,
                "debug": debug,
                "open_file": open_file,
            }
        )

    real_launch = launcher.launch
    monkeypatch.setattr(launcher, "launch", fake_launch)
    sample_psice = tmp_path / "circuit.psice"
    assert launcher.main([]) == 0
    assert (
        launcher.main(
            [
                "--frontend-dist",
                str(tmp_path),
                "--port",
                "8123",
                "--debug",
            ]
        )
        == 0
    )
    assert launcher.main(["--dev-url", "http://127.0.0.1:5173", "--debug"]) == 0
    assert launcher.main([str(sample_psice)]) == 0
    assert captured == [
        {
            "dev_url": None,
            "frontend_dist": None,
            "port": None,
            "debug": False,
            "open_file": None,
        },
        {
            "dev_url": None,
            "frontend_dist": tmp_path,
            "port": 8123,
            "debug": True,
            "open_file": None,
        },
        {
            "dev_url": "http://127.0.0.1:5173",
            "frontend_dist": None,
            "port": None,
            "debug": True,
            "open_file": None,
        },
        {
            "dev_url": None,
            "frontend_dist": None,
            "port": None,
            "debug": False,
            "open_file": sample_psice,
        },
    ]

    # Restore real launch to verify ValueError -> exit code 2 without starting server.
    # Not `monkeypatch.undo()`: it would also drop the isolated user data directory.
    monkeypatch.setattr(launcher, "launch", real_launch)
    with caplog.at_level("ERROR"):
        exit_code = launcher.main(["--dev-url", "https://evil.example:5173"])
    assert exit_code == 2
    err = capsys.readouterr().err
    assert "Erreur :" in err
    assert "localhost" in err
    assert "Launcher failed (ValueError)" in caplog.text

    # Combining --port and --dev-url is also rejected with a clear French message.
    assert launcher.main(["--dev-url", "http://127.0.0.1:5173", "--port", "8123"]) == 2
    combo_err = capsys.readouterr().err
    assert "Erreur :" in combo_err
    assert "--port" in combo_err
    assert "--dev-url" in combo_err

    # Out-of-range --port produces a clear French message.
    assert launcher.main(["--port", "99999"]) == 2
    port_err = capsys.readouterr().err
    assert "Erreur :" in port_err
    assert "99999" in port_err
    assert "65535" in port_err

    # Also safe when sys.stderr is None (PyInstaller --windowed).
    monkeypatch.setattr(sys, "stderr", None)
    assert launcher.main(["--dev-url", "https://evil.example:5173"]) == 2


def test_main_occupied_port_returns_error_without_traceback(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    fake_window = _make_fake_window()

    def fake_start(
        *,
        func: Callable[[], None] | None = None,
        debug: bool = False,
        icon: str | None = None,
        **_kwargs: object,
    ) -> None:
        del debug, icon
        fake_window.events.loaded.fire()
        assert func is not None
        func()
        fake_window.events.closed.fire()

    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: fake_window)
    monkeypatch.setattr(launcher.webview, "start", fake_start)

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as blocker:
        blocker.bind((launcher.LOCALHOST_HOST, 0))
        blocker.listen(1)
        occupied_port = int(blocker.getsockname()[1])

        with caplog.at_level("ERROR"):
            exit_code = launcher.main(["--port", str(occupied_port)])

    assert exit_code == 1
    fake_window.load_html.assert_called_once()
    error_html = str(fake_window.load_html.call_args.args[0])
    assert "Impossible de démarrer Psice" in error_html
    assert str(occupied_port) in error_html
    err = capsys.readouterr().err
    assert "Erreur :" in err
    assert str(occupied_port) in err
    assert "Traceback" not in err
    assert "Launcher failed (RuntimeError)" in caplog.text


@pytest.mark.parametrize(
    ("exc", "port", "expected_fragment"),
    [
        (TimeoutError("Timed out waiting for local backend server to start."), 8123, "8123"),
        (TimeoutError("Timed out waiting for local backend server to start."), None, "Délai"),
        (OSError("address already in use"), 8123, "8123"),
        (OSError("socket permission denied"), None, "Erreur système"),
        (
            RuntimeError("Local backend server failed to start on 127.0.0.1:8123."),
            None,
            "Impossible de démarrer le serveur backend local",
        ),
        (RuntimeError("Failed to create the Psice desktop window."), None, "fenêtre"),
        (RuntimeError("unexpected gui error"), None, "unexpected gui error"),
    ],
)
def test_main_handles_startup_exceptions_cleanly(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
    exc: Exception,
    port: int | None,
    expected_fragment: str,
) -> None:
    def failing_launch(**_kwargs: object) -> None:
        raise exc

    monkeypatch.setattr(launcher, "launch", failing_launch)
    argv = ["--port", str(port)] if port is not None else []
    with caplog.at_level("ERROR"):
        exit_code = launcher.main(argv)

    assert exit_code == 1
    err = capsys.readouterr().err
    assert "Erreur :" in err
    assert expected_fragment in err
    assert f"Launcher failed ({type(exc).__name__})" in caplog.text


def test_main_windowed_startup_error_notifies_without_stderr(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    notifications: list[str] = []
    monkeypatch.setattr(sys, "stderr", None)
    monkeypatch.setattr(launcher, "_notify_error", notifications.append)
    monkeypatch.setattr(
        launcher,
        "launch",
        lambda **_kwargs: (_ for _ in ()).throw(
            RuntimeError("Local backend server failed to start on 127.0.0.1:8000.")
        ),
    )

    with caplog.at_level("ERROR"):
        exit_code = launcher.main(["--port", "8000"])

    assert exit_code == 1
    assert len(notifications) == 1
    assert "8000" in notifications[0]
    assert "Launcher failed (RuntimeError)" in caplog.text


def test_notify_error_behavior_across_frozen_and_non_frozen_modes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[object, str, str, int]] = []

    def fake_message_box(hwnd: object, text: str, title: str, flags: int) -> int:
        calls.append((hwnd, text, title, flags))
        return 1

    fake_ctypes = ModuleType("ctypes")
    fake_ctypes.windll = SimpleNamespace(  # type: ignore[attr-defined]
        user32=SimpleNamespace(MessageBoxW=fake_message_box)
    )
    monkeypatch.setitem(sys.modules, "ctypes", fake_ctypes)

    # Non-frozen mode never triggers a blocking native dialog.
    monkeypatch.setattr(sys, "frozen", False, raising=False)
    monkeypatch.setattr(sys, "platform", "win32")
    launcher._notify_error("Erreur test")
    assert calls == []

    # Non-Windows platform also skips the Windows dialog.
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "platform", "linux")
    launcher._notify_error("Erreur test")
    assert calls == []

    # Frozen Windows windowed mode displays the native error dialog.
    monkeypatch.setattr(sys, "platform", "win32")
    launcher._notify_error("Port occupé")
    assert calls == [(None, "Port occupé", "Psice", 0x10)]

    # Exceptions in MessageBoxW are swallowed safely.
    def broken_message_box(*_args: object) -> int:
        raise RuntimeError("user32 unavailable")

    fake_ctypes.windll = SimpleNamespace(  # type: ignore[attr-defined]
        user32=SimpleNamespace(MessageBoxW=broken_message_box)
    )
    launcher._notify_error("Port occupé")


def test_run_self_check_success_and_cli(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    dist_dir = tmp_path / "dist"
    _touch(dist_dir / "index.html", "<!doctype html><html><body>Psice</body></html>")
    fake_ngspice = tmp_path / "vendor" / "ngspice" / "bin" / "ngspice_con.exe"
    _touch(fake_ngspice)

    monkeypatch.setattr(launcher, "locate_ngspice", lambda: fake_ngspice)
    monkeypatch.setattr(launcher, "_verify_desktop_runtime", lambda: "ok")
    monkeypatch.setattr(
        launcher,
        "run_simulation",
        lambda _netlist, _analysis, ngspice_path=None: SimulationResult(
            analysis="tran",
            axis=Axis(name="time", unit="s", values=[0.0, 0.005]),
            traces=[
                Trace(
                    name="v(out)",
                    kind="voltage",
                    unit="V",
                    net="out",
                    values=[0.0, 4.9663],
                )
            ],
        ),
    )

    exit_code = launcher.main(["--self-check", "--frontend-dist", str(dist_dir)])
    assert exit_code == 0
    out = capsys.readouterr().out
    assert "Self-check OK:" in out
    assert "rc_points=2" in out
    assert "v_out_final=4.9663V" in out
    assert "desktop_runtime=ok" in out

    # Windowed mode with sys.stdout=None completes cleanly without crashing.
    monkeypatch.setattr(sys, "stdout", None)
    assert launcher.main(["--self-check", "--frontend-dist", str(dist_dir)]) == 0


def test_run_self_check_auto_resolves_frontend_and_validates_failures(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    # Missing auto-resolved frontend/dist fails cleanly.
    monkeypatch.setattr(launcher, "resolve_frontend_dist", lambda: None)
    with pytest.raises(RuntimeError, match="index.html"):
        launcher.run_self_check()

    # Empty library fails cleanly.
    dist_dir = tmp_path / "dist"
    _touch(dist_dir / "index.html", "<html></html>")
    monkeypatch.setattr(launcher, "resolve_frontend_dist", lambda: dist_dir)
    monkeypatch.setattr(launcher, "load_library", dict)
    with pytest.raises(RuntimeError, match="bibliothèque"):
        launcher.run_self_check()
    monkeypatch.undo()

    # Missing ngspice binary fails cleanly.
    monkeypatch.setattr(launcher, "resolve_frontend_dist", lambda: dist_dir)
    monkeypatch.setattr(
        launcher,
        "locate_ngspice",
        lambda: (_ for _ in ()).throw(NgspiceNotFoundError("missing")),
    )
    with pytest.raises(RuntimeError, match="ngspice est introuvable"):
        launcher.run_self_check()

    # Simulation error diagnostic fails cleanly.
    fake_ngspice = tmp_path / "ngspice_con.exe"
    _touch(fake_ngspice)
    monkeypatch.setattr(launcher, "locate_ngspice", lambda: fake_ngspice)
    monkeypatch.setattr(
        launcher,
        "run_simulation",
        lambda *_args, **_kwargs: SimulationResult(
            analysis="tran",
            errors=[Diagnostic(code="SIMULATION_FAILED", message="échec test", targets=[])],
        ),
    )
    with pytest.raises(RuntimeError, match="échec test"):
        launcher.run_self_check(frontend_dist=dist_dir)

    # Empty traces/axis fails cleanly.
    monkeypatch.setattr(
        launcher,
        "run_simulation",
        lambda *_args, **_kwargs: SimulationResult(analysis="tran", axis=None, traces=[]),
    )
    with pytest.raises(RuntimeError, match="aucune courbe valide"):
        launcher.run_self_check(frontend_dist=dist_dir)

    # Out-of-range final RC voltage fails cleanly.
    monkeypatch.setattr(
        launcher,
        "run_simulation",
        lambda *_args, **_kwargs: SimulationResult(
            analysis="tran",
            axis=Axis(name="time", unit="s", values=[0.0, 0.005]),
            traces=[Trace(name="v(out)", kind="voltage", unit="V", net="out", values=[0.0, 1.0])],
        ),
    )
    with pytest.raises(RuntimeError, match="tension finale incohérente"):
        launcher.run_self_check(frontend_dist=dist_dir)

    # CLI rejects --self-check combined with --dev-url, --port or a file with exit code 2.
    assert launcher.main(["--self-check", "--port", "8000"]) == 2
    assert "--self-check" in capsys.readouterr().err
    assert launcher.main(["--self-check", "--dev-url", "http://127.0.0.1:5173"]) == 2
    assert "--self-check" in capsys.readouterr().err
    assert launcher.main(["--self-check", str(tmp_path / "circuit.psice")]) == 2
    assert "--self-check" in capsys.readouterr().err

    # CLI returns exit code 1 when self-check fails at runtime.
    assert launcher.main(["--self-check", "--frontend-dist", str(tmp_path / "missing")]) == 1
    assert "Erreur :" in capsys.readouterr().err


def test_verify_desktop_runtime_skips_outside_windows(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail_if_called(_name: str) -> object:
        raise AssertionError("the Windows backend must not be imported outside Windows")

    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(launcher.importlib, "import_module", fail_if_called)
    assert launcher._verify_desktop_runtime() == "skipped"


def test_verify_desktop_runtime_imports_the_windows_backend(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    imported: list[str] = []
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(launcher.importlib, "import_module", imported.append)
    assert launcher._verify_desktop_runtime() == "ok"
    assert imported == ["webview.platforms.edgechromium"]


def test_verify_desktop_runtime_reports_blocked_assemblies(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def blocked(_name: str) -> object:
        raise RuntimeError("Failed to resolve Python.Runtime.Loader.Initialize")

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(launcher.importlib, "import_module", blocked)
    with pytest.raises(RuntimeError, match=r"\.NET.*Python\.Runtime\.Loader") as exc_info:
        launcher._verify_desktop_runtime()
    assert isinstance(exc_info.value.__cause__, RuntimeError)


@pytest.mark.skipif(sys.platform != "win32", reason="pywebview's .NET backend is Windows-only")
def test_verify_desktop_runtime_loads_real_assemblies() -> None:
    assert launcher._verify_desktop_runtime() == "ok"


def test_verify_launcher_app_detects_broken_routes(tmp_path: Path) -> None:
    dist_dir = tmp_path / "dist"
    _touch(dist_dir / "index.html", "<html></html>")
    valid_app = launcher.create_launcher_app(frontend_dist=dist_dir)
    asyncio.run(launcher._verify_launcher_app(valid_app))

    async def _send_reply(send: Send, status: int, body: bytes) -> None:
        await send({"type": "http.response.start", "status": status, "headers": []})
        await send({"type": "http.response.body", "body": body})

    class _MockApp:
        def __init__(self, handler: Callable[[Scope, Receive, Send], object]) -> None:
            self._handler = handler
            self.router = valid_app.router

        async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
            await self._handler(scope, receive, send)  # type: ignore[misc]

    async def _bad_health(_scope: Scope, _receive: Receive, send: Send) -> None:
        await _send_reply(send, 500, b"{}")

    with pytest.raises(RuntimeError, match="/api/health"):
        asyncio.run(launcher._verify_launcher_app(_MockApp(_bad_health)))  # type: ignore[arg-type]

    async def _bad_index(scope: Scope, _receive: Receive, send: Send) -> None:
        if scope.get("path") == "/api/health":
            await _send_reply(send, 200, json.dumps({"status": "ok"}).encode())
            return
        await _send_reply(send, 404, b"missing")

    with pytest.raises(RuntimeError, match="page d'accueil"):
        asyncio.run(launcher._verify_launcher_app(_MockApp(_bad_index)))  # type: ignore[arg-type]

    async def _allow_evil_host(scope: Scope, _receive: Receive, send: Send) -> None:
        if scope.get("path") == "/api/health":
            await _send_reply(send, 200, json.dumps({"status": "ok"}).encode())
            return
        await _send_reply(send, 200, b"<html></html>")

    with pytest.raises(RuntimeError, match="TrustedHostMiddleware"):
        asyncio.run(launcher._verify_launcher_app(_MockApp(_allow_evil_host)))  # type: ignore[arg-type]


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_run_self_check_real_ngspice_with_temp_frontend_dist(tmp_path: Path) -> None:
    dist_dir = tmp_path / "dist"
    _touch(dist_dir / "index.html", "<!doctype html><html><body>Psice</body></html>")

    summary = launcher.run_self_check(frontend_dist=dist_dir)
    assert "Self-check OK:" in summary
    assert "v_out_final=4.96" in summary


def test_read_launch_file_handles_valid_and_invalid_inputs(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    valid = _touch(tmp_path / "pont.psice", '{"format":"psice-schematic","version":1}')
    payload, error = launcher._read_launch_file(valid)
    assert error is None
    assert payload == ("pont.psice", '{"format":"psice-schematic","version":1}')

    bom_file = tmp_path / "bom.psice"
    bom_file.write_bytes(b'\xef\xbb\xbf{"hello": true}')
    payload, error = launcher._read_launch_file(bom_file)
    assert error is None
    assert payload == ("bom.psice", '{"hello": true}')

    missing = tmp_path / "absent.psice"
    payload, error = launcher._read_launch_file(missing)
    assert payload is None
    assert error is not None
    assert "introuvable" in error

    folder = tmp_path / "dossier.psice"
    folder.mkdir()
    payload, error = launcher._read_launch_file(folder)
    assert payload is None
    assert error is not None
    assert "dossier" in error

    oversized = _touch(tmp_path / "huge.psice", "x" * 32)
    payload, error = launcher._read_launch_file(oversized, max_bytes=16)
    assert payload is None
    assert error is not None
    assert "taille maximale" in error

    invalid_utf8 = tmp_path / "binary.psice"
    invalid_utf8.write_bytes(b"\xff\xfe\x00\x01")
    payload, error = launcher._read_launch_file(invalid_utf8)
    assert payload is None
    assert error is not None
    assert "UTF-8" in error

    def raise_permission_error(*_args: object, **_kwargs: object) -> object:
        raise PermissionError("denied")

    monkeypatch.setattr(Path, "open", raise_permission_error)
    payload, error = launcher._read_launch_file(valid)
    assert payload is None
    assert error is not None
    assert "accès refusé" in error


def test_build_open_file_js_escapes_special_characters() -> None:
    name = 'mon "circuit"\\test.psice'
    text = '{"label": "R1\\nΩ", "quote": "\'ok\'"}'
    script = launcher._build_open_file_js(name, text)
    assert script.startswith("void window.psiceOpenFile(")
    assert json.dumps(name) in script
    assert json.dumps(text) in script


def test_deliver_launch_file_polls_and_handles_errors() -> None:
    # 1. Polls until window.psiceOpenFile is registered, then invokes it.
    checks = 0
    delivered_scripts: list[str] = []

    def eval_ready_on_third(script: str) -> object:
        nonlocal checks
        if script == launcher.OPEN_FILE_CHECK_JS:
            checks += 1
            if checks == 1:
                raise RuntimeError("page still loading")
            return checks >= 3
        delivered_scripts.append(script)
        return None

    window = SimpleNamespace(evaluate_js=eval_ready_on_third)
    stop_event = threading.Event()
    assert (
        launcher._deliver_launch_file(
            window,
            "pont.psice",
            '{"ok":1}',
            stop_event=stop_event,
            timeout=1.0,
            poll_interval=0.005,
        )
        is True
    )
    assert checks == 3
    assert len(delivered_scripts) == 1
    assert 'window.psiceOpenFile("pont.psice", "{\\"ok\\":1}")' in delivered_scripts[0]

    # 2. Timeout shows an error banner instead of crashing.
    timeout_scripts: list[str] = []
    timeout_window = SimpleNamespace(
        evaluate_js=lambda script: (
            False if script == launcher.OPEN_FILE_CHECK_JS else timeout_scripts.append(script)
        )
    )
    assert (
        launcher._deliver_launch_file(
            timeout_window,
            "pont.psice",
            "{}",
            stop_event=threading.Event(),
            timeout=0.02,
            poll_interval=0.005,
        )
        is False
    )
    assert len(timeout_scripts) == 1
    assert launcher._OPEN_FILE_ERROR_BANNER_ID in timeout_scripts[0]

    # 3. Pre-set stop_event aborts without displaying an error banner.
    aborted_scripts: list[str] = []
    aborted_window = SimpleNamespace(evaluate_js=aborted_scripts.append)
    pre_stopped = threading.Event()
    pre_stopped.set()
    assert (
        launcher._deliver_launch_file(
            aborted_window,
            "pont.psice",
            "{}",
            stop_event=pre_stopped,
            timeout=1.0,
        )
        is False
    )
    assert aborted_scripts == []

    # 4. JS evaluation failure when calling psiceOpenFile displays an error banner.
    failing_scripts: list[str] = []

    def eval_fail_on_open(script: str) -> object:
        if script == launcher.OPEN_FILE_CHECK_JS:
            return True
        if script.startswith("void window.psiceOpenFile"):
            raise RuntimeError("boom")
        failing_scripts.append(script)
        return None

    failing_window = SimpleNamespace(evaluate_js=eval_fail_on_open)
    assert (
        launcher._deliver_launch_file(
            failing_window,
            "pont.psice",
            "{}",
            stop_event=threading.Event(),
            timeout=1.0,
        )
        is False
    )
    assert len(failing_scripts) == 1
    assert launcher._OPEN_FILE_ERROR_BANNER_ID in failing_scripts[0]


def test_launch_with_open_file_normal_and_missing(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dist_dir = tmp_path / "dist"
    _touch(dist_dir / "index.html", "<!doctype html><html><body>Psice</body></html>")
    psice_file = _touch(tmp_path / "diviseur.psice", '{"format":"psice-schematic","version":1}')

    # 1. Valid file in normal mode is delivered after app_url_requested and loaded.
    delivered_done = threading.Event()
    evaluated: list[str] = []
    fake_window = _make_fake_window()

    def fake_eval(script: str) -> object:
        evaluated.append(script)
        if script == launcher.OPEN_FILE_CHECK_JS:
            return True
        if script.startswith("void window.psiceOpenFile"):
            delivered_done.set()
        return None

    fake_window.evaluate_js = fake_eval

    def fake_start(
        *,
        func: Callable[[], None] | None = None,
        debug: bool = False,
        icon: str | None = None,
        **_kwargs: object,
    ) -> None:
        del debug, icon
        assert func is not None
        fake_window.events.loaded.fire()  # splash loaded
        func()
        fake_window.events.loaded.fire()  # app loaded
        assert delivered_done.wait(2.0)
        fake_window.events.closed.fire()

    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: fake_window)
    monkeypatch.setattr(launcher.webview, "start", fake_start)

    launcher.launch(frontend_dist=dist_dir, open_file=psice_file)
    assert any('window.psiceOpenFile("diviseur.psice"' in s for s in evaluated)

    # 2. Missing file still opens the app and shows an error banner.
    banner_done = threading.Event()
    error_scripts: list[str] = []
    err_window = _make_fake_window()

    def fake_error_eval(script: str) -> object:
        error_scripts.append(script)
        if launcher._OPEN_FILE_ERROR_BANNER_ID in script:
            banner_done.set()
        return None

    err_window.evaluate_js = fake_error_eval

    def fake_error_start(
        *,
        func: Callable[[], None] | None = None,
        debug: bool = False,
        icon: str | None = None,
        **_kwargs: object,
    ) -> None:
        del debug, icon
        assert func is not None
        err_window.events.loaded.fire()
        func()
        err_window.events.loaded.fire()
        assert banner_done.wait(2.0)
        err_window.events.closed.fire()

    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: err_window)
    monkeypatch.setattr(launcher.webview, "start", fake_error_start)

    launcher.launch(frontend_dist=dist_dir, open_file=tmp_path / "introuvable.psice")
    assert len(error_scripts) == 1
    assert launcher._OPEN_FILE_ERROR_BANNER_ID in error_scripts[0]
    assert "introuvable" in error_scripts[0]


def test_launch_dev_url_delivers_open_file(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    psice_file = _touch(tmp_path / "rc.psice", '{"format":"psice-schematic","version":1}')
    delivered_done = threading.Event()
    evaluated: list[str] = []
    fake_window = _make_fake_window()

    def fake_eval(script: str) -> object:
        evaluated.append(script)
        if script == launcher.OPEN_FILE_CHECK_JS:
            return True
        if script.startswith("void window.psiceOpenFile"):
            delivered_done.set()
        return None

    fake_window.evaluate_js = fake_eval

    def fake_start(**_kwargs: object) -> None:
        fake_window.events.loaded.fire()
        assert delivered_done.wait(2.0)
        fake_window.events.closed.fire()

    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: fake_window)
    monkeypatch.setattr(launcher.webview, "start", fake_start)

    launcher.launch(dev_url="http://127.0.0.1:5173", open_file=psice_file)
    assert any('window.psiceOpenFile("rc.psice"' in s for s in evaluated)


def test_register_file_association_platforms_and_winreg(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. Skipped outside Windows and when not frozen.
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    assert launcher.register_file_association() is False

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(sys, "frozen", False, raising=False)
    assert launcher.register_file_association() is False

    # 2. Frozen Windows writes HKCU\Software\Classes entries and notifies Explorer.
    fake_exe = _touch(tmp_path / "Psice" / "Psice.exe")
    fake_ico = _touch(tmp_path / "Psice" / "assets" / "brand" / "psice.ico")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(fake_exe))
    monkeypatch.setattr(launcher, "resolve_app_icon", lambda: str(fake_ico))

    written: dict[str, tuple[str, int, str]] = {}

    class _FakeKey:
        def __init__(self, subkey: str) -> None:
            self.subkey = subkey

        def __enter__(self) -> "_FakeKey":
            return self

        def __exit__(self, *_exc: object) -> None:
            return None

    fake_winreg = ModuleType("winreg")
    fake_winreg.HKEY_CURRENT_USER = object()  # type: ignore[attr-defined]
    fake_winreg.KEY_SET_VALUE = 0x0002  # type: ignore[attr-defined]
    fake_winreg.REG_SZ = 1  # type: ignore[attr-defined]
    fake_winreg.CreateKeyEx = lambda root, subkey, _res, _sam: _FakeKey(subkey)  # type: ignore[attr-defined]
    fake_winreg.SetValueEx = (  # type: ignore[attr-defined]
        lambda key, name, _res, reg_type, value: written.__setitem__(
            key.subkey, (name, reg_type, value)
        )
    )
    monkeypatch.setitem(sys.modules, "winreg", fake_winreg)

    notify_calls: list[tuple[int, int, object, object]] = []
    fake_ctypes = ModuleType("ctypes")
    fake_ctypes.windll = SimpleNamespace(  # type: ignore[attr-defined]
        shell32=SimpleNamespace(
            SHChangeNotify=lambda event_id, flags, item1, item2: notify_calls.append(
                (event_id, flags, item1, item2)
            )
        )
    )
    monkeypatch.setitem(sys.modules, "ctypes", fake_ctypes)

    assert launcher.register_file_association() is True
    resolved_exe = str(fake_exe.resolve())
    assert written == {
        r"Software\Classes\.psice": ("", 1, "Psice.Schema"),
        r"Software\Classes\Psice.Schema": ("", 1, "Schéma Psice"),
        r"Software\Classes\Psice.Schema\DefaultIcon": ("", 1, f'"{fake_ico}"'),
        r"Software\Classes\Psice.Schema\shell\open\command": ("", 1, f'"{resolved_exe}" "%1"'),
    }
    assert notify_calls == [(launcher._SHCNE_ASSOCCHANGED, launcher._SHCNF_IDLIST, None, None)]

    # 3. Falls back to "<exe>,0" when resolve_app_icon() returns None,
    # and tolerates SHChangeNotify errors.
    written.clear()
    monkeypatch.setattr(launcher, "resolve_app_icon", lambda: None)
    fake_ctypes.windll = SimpleNamespace(  # type: ignore[attr-defined]
        shell32=SimpleNamespace(
            SHChangeNotify=lambda *_args: (_ for _ in ()).throw(RuntimeError("shell error"))
        )
    )
    assert launcher.register_file_association() is True
    assert written[r"Software\Classes\Psice.Schema\DefaultIcon"] == ("", 1, f'"{resolved_exe}",0')

    # 4. Registry failure logs warning and returns False without raising.
    def fail_create_key(*_args: object) -> object:
        raise OSError("registry denied")

    fake_winreg.CreateKeyEx = fail_create_key  # type: ignore[attr-defined]
    assert launcher.register_file_association() is False


def _make_fake_winreg(
    registry: dict[str, str],
    notify_calls: list[tuple[int, int, object, object]] | None = None,
) -> tuple[ModuleType, ModuleType]:
    class _FakeRegKey:
        def __init__(self, subkey: str) -> None:
            self.subkey = subkey

        def __enter__(self) -> "_FakeRegKey":
            return self

        def __exit__(self, *_exc: object) -> None:
            return None

    def _open_key(_root: object, subkey: str, _res: int, _sam: int) -> _FakeRegKey:
        prefix = f"{subkey}\\"
        if subkey in registry or any(k.startswith(prefix) for k in registry):
            return _FakeRegKey(subkey)
        raise FileNotFoundError(subkey)

    def _create_key(_root: object, subkey: str, _res: int, _sam: int) -> _FakeRegKey:
        registry.setdefault(subkey, "")
        return _FakeRegKey(subkey)

    def _set_value(key: _FakeRegKey, _name: str, _res: int, _reg_type: int, value: str) -> None:
        registry[key.subkey] = value

    def _query_value(key: _FakeRegKey, _name: str) -> tuple[str, int]:
        if key.subkey not in registry:
            raise FileNotFoundError(key.subkey)
        return (registry[key.subkey], 1)

    def _enum_key(key: _FakeRegKey, index: int) -> str:
        prefix = f"{key.subkey}\\"
        children = sorted(
            {
                k[len(prefix) :].split("\\", 1)[0]
                for k in registry
                if k.startswith(prefix) and k[len(prefix) :]
            }
        )
        if index >= len(children):
            raise OSError("no more items")
        return children[index]

    def _delete_key(_root: object, subkey: str) -> None:
        if subkey not in registry and not any(k.startswith(f"{subkey}\\") for k in registry):
            raise FileNotFoundError(subkey)
        registry.pop(subkey, None)

    fake_winreg = ModuleType("winreg")
    fake_winreg.HKEY_CURRENT_USER = object()  # type: ignore[attr-defined]
    fake_winreg.KEY_SET_VALUE = 0x0002  # type: ignore[attr-defined]
    fake_winreg.KEY_READ = 0x20019  # type: ignore[attr-defined]
    fake_winreg.KEY_WRITE = 0x20006  # type: ignore[attr-defined]
    fake_winreg.REG_SZ = 1  # type: ignore[attr-defined]
    fake_winreg.OpenKey = _open_key  # type: ignore[attr-defined]
    fake_winreg.CreateKeyEx = _create_key  # type: ignore[attr-defined]
    fake_winreg.SetValueEx = _set_value  # type: ignore[attr-defined]
    fake_winreg.QueryValueEx = _query_value  # type: ignore[attr-defined]
    fake_winreg.EnumKey = _enum_key  # type: ignore[attr-defined]
    fake_winreg.DeleteKey = _delete_key  # type: ignore[attr-defined]

    fake_ctypes = ModuleType("ctypes")
    fake_ctypes.windll = SimpleNamespace(  # type: ignore[attr-defined]
        shell32=SimpleNamespace(
            SHChangeNotify=lambda event_id, flags, item1, item2: (
                notify_calls.append((event_id, flags, item1, item2))
                if notify_calls is not None
                else None
            )
        )
    )
    return fake_winreg, fake_ctypes


def test_desktop_settings_persistence(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    assert launcher.is_auto_associate_enabled() is True

    settings_path = launcher.resolve_desktop_settings_path()
    settings_path.parent.mkdir(parents=True, exist_ok=True)
    settings_path.write_text("{corrupt json", encoding="utf-8")
    assert launcher.is_auto_associate_enabled() is True

    assert launcher.set_auto_associate_enabled(False) is True
    assert launcher.is_auto_associate_enabled() is False
    assert launcher.load_desktop_settings()["auto_associate_psice"] is False

    assert launcher.set_auto_associate_enabled(True) is True
    assert launcher.is_auto_associate_enabled() is True


def test_file_association_status_and_unregister(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(sys, "frozen", False, raising=False)
    status = launcher.get_file_association_status()
    assert status["supported"] is False
    assert status["status"] == "none"
    assert launcher.unregister_file_association() is False

    fake_exe = _touch(tmp_path / "CopyA" / "Psice.exe")
    other_exe = _touch(tmp_path / "CopyB" / "Psice.exe")
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(fake_exe))
    monkeypatch.setattr(launcher, "resolve_app_icon", lambda: None)

    registry: dict[str, str] = {}
    notify_calls: list[tuple[int, int, object, object]] = []
    fake_winreg, fake_ctypes = _make_fake_winreg(registry, notify_calls)
    monkeypatch.setitem(sys.modules, "winreg", fake_winreg)
    monkeypatch.setitem(sys.modules, "ctypes", fake_ctypes)

    assert launcher.get_file_association_status()["status"] == "none"

    assert launcher.register_file_association() is True
    status = launcher.get_file_association_status()
    assert status["supported"] is True
    assert status["status"] == "this_copy"
    assert status["registered_path"] == str(fake_exe.resolve())

    # Simulate another copy owning Psice.Schema.
    registry[r"Software\Classes\Psice.Schema\shell\open\command"] = f'"{other_exe}" "%1"'
    status = launcher.get_file_association_status()
    assert status["status"] == "other_copy"
    assert status["registered_path"] == str(other_exe)

    # Unregister removes both .psice (when owned by Psice.Schema) and Psice.Schema tree.
    assert launcher.unregister_file_association() is True
    assert r"Software\Classes\.psice" not in registry
    assert not any(k.startswith(r"Software\Classes\Psice.Schema") for k in registry)
    assert len(notify_calls) == 2

    # If .psice is owned by another application, unregister must NOT delete .psice.
    registry[r"Software\Classes\.psice"] = "OtherApp.Circuit"
    registry[r"Software\Classes\Psice.Schema"] = "Schéma Psice"
    registry[r"Software\Classes\Psice.Schema\shell\open\command"] = f'"{fake_exe}" "%1"'
    assert launcher.unregister_file_association() is True
    assert registry[r"Software\Classes\.psice"] == "OtherApp.Circuit"
    assert not any(k.startswith(r"Software\Classes\Psice.Schema") for k in registry)


def test_desktop_api_bridge(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    fake_exe = _touch(tmp_path / "Psice" / "Psice.exe")
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(fake_exe))
    monkeypatch.setattr(launcher, "resolve_app_icon", lambda: None)

    registry: dict[str, str] = {}
    fake_winreg, fake_ctypes = _make_fake_winreg(registry)
    monkeypatch.setitem(sys.modules, "winreg", fake_winreg)
    monkeypatch.setitem(sys.modules, "ctypes", fake_ctypes)

    opened_paths: list[str] = []
    fake_manager = SimpleNamespace(
        open_file_in_new_window=lambda path: opened_paths.append(path) or True
    )
    api = launcher.DesktopApi(fake_manager)  # type: ignore[arg-type]

    reg_res = api.register_file_association()
    assert reg_res["ok"] is True
    assert reg_res["status"] == "this_copy"

    unreg_res = api.unregister_file_association()
    assert unreg_res["ok"] is True
    assert unreg_res["status"] == "none"
    assert unreg_res["auto_register"] is False

    toggle_res = api.set_auto_associate_psice(True)
    assert toggle_res["ok"] is True
    assert toggle_res["auto_register"] is True
    assert api.open_file_in_new_window("C:/tmp/test.psice") is True
    assert opened_paths == ["C:/tmp/test.psice"]

    monkeypatch.setattr(launcher, "set_auto_associate_enabled", lambda _enabled: False)
    failed_toggle = api.set_auto_associate_psice(False)
    assert failed_toggle["ok"] is False


def test_single_instance_ipc_forwarding(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    received: list[str | None] = []
    token = "secret-instance-token"

    app = launcher.create_launcher_app(
        frontend_dist=tmp_path / "missing",
        on_external_open=received.append,
        instance_token=token,
    )
    server = launcher.RunningServer(app, host=launcher.LOCALHOST_HOST, port=None)
    server.start()
    try:
        # Missing/stale instance file returns False.
        assert launcher._try_forward_to_running_instance(None) is False

        # Wrong token is rejected with 403 -> returns False.
        launcher._write_instance_file(server.port, "wrong-token")
        assert launcher._try_forward_to_running_instance(None) is False

        # Valid token forwards the file path and returns True.
        launcher._write_instance_file(server.port, token)
        sample_file = _touch(tmp_path / "circuit.psice", "{}")
        assert launcher._try_forward_to_running_instance(sample_file) is True
        assert received == [str(sample_file.resolve())]

        # Removing with wrong token preserves file; right token removes it.
        launcher._remove_instance_file("wrong-token")
        assert launcher.resolve_instance_file_path().exists()
        launcher._remove_instance_file(token)
        assert not launcher.resolve_instance_file_path().exists()
    finally:
        server.stop()


def test_window_manager_multi_window_lifecycle(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    closed_event = threading.Event()
    splash_event = threading.Event()
    instance_token = "multi-win-token"
    manager = launcher._WindowManager(
        closed_event=closed_event,
        splash_ready_or_closed=splash_event,
        instance_token=instance_token,
    )
    fake_server = SimpleNamespace(
        url="http://127.0.0.1:47521",
        server=SimpleNamespace(should_exit=False),
    )
    manager.set_server(fake_server)  # type: ignore[arg-type]
    api = launcher.DesktopApi(manager)
    manager.set_api(api)
    launcher._write_instance_file(47521, instance_token)

    class _FakeEventList:
        def __init__(self, *, preset: bool = False) -> None:
            self.handlers: list[Callable[[], None]] = []
            self._set = preset

        def __iadd__(self, fn: Callable[[], None]) -> "_FakeEventList":
            self.handlers.append(fn)
            return self

        def is_set(self) -> bool:
            return self._set

        def fire(self) -> None:
            self._set = True
            for fn in list(self.handlers):
                fn()

    def _make_window(*, loaded_preset: bool = False, closed_preset: bool = False) -> object:
        return SimpleNamespace(
            events=SimpleNamespace(
                loaded=_FakeEventList(preset=loaded_preset),
                closed=_FakeEventList(preset=closed_preset),
                closing=_FakeEventList(),
            ),
            on_top=False,
            restore=lambda: None,
            evaluate_js=lambda _js: True,
        )

    win1 = _make_window()
    created_windows: list[tuple[str | None, dict[str, object], object]] = []
    preset_loaded_flags: list[bool] = [False, True]

    def _fake_create_window(title: str, url: str | None, **kwargs: object) -> object:
        loaded_preset = preset_loaded_flags.pop(0) if preset_loaded_flags else False
        w = _make_window(loaded_preset=loaded_preset)
        created_windows.append((url, kwargs, w))
        return w

    monkeypatch.setattr(launcher.webview, "create_window", _fake_create_window)

    manager.register_window(win1)
    sample = _touch(tmp_path / "demo.psice", '{"schemaVersion": 2}')

    # Unapproved path is rejected (Point 6).
    assert manager.open_file_in_new_window(str(sample)) is False
    assert created_windows == []

    # Authorize sample via relayed external open, then open it in a new window.
    resolved_sample = str(sample.resolve())
    with manager._lock:
        manager._allowed_external_files[resolved_sample] = ("demo.psice", '{"schemaVersion": 2}')
    assert manager.open_file_in_new_window(resolved_sample) is True
    assert len(created_windows) == 1
    assert created_windows[0][0] is not None
    assert created_windows[0][0].startswith("http://127.0.0.1:47521?window=")
    assert created_windows[0][1]["js_api"] is api

    # Already-set loaded event still triggers _handle_launch_file (Point 1).
    delivered_preset: list[tuple[object, object]] = []
    monkeypatch.setattr(
        launcher,
        "_handle_launch_file",
        lambda w, payload, err, _stop: delivered_preset.append((w, payload)) or True,
    )
    sample2 = _touch(tmp_path / "fast.psice", '{"schemaVersion": 2}')
    with manager._lock:
        manager._allowed_external_files[str(sample2.resolve())] = (
            "fast.psice",
            '{"schemaVersion": 2}',
        )
    assert manager.open_file_in_new_window(str(sample2.resolve())) is True
    assert len(delivered_preset) == 1
    assert delivered_preset[0][0] is created_windows[1][2]
    assert delivered_preset[0][1] == ("fast.psice", '{"schemaVersion": 2}')

    # Closing first and second windows keeps server alive and instance.json present.
    manager.unregister_window(win1)
    manager.unregister_window(created_windows[0][2])
    assert closed_event.is_set() is False
    assert fake_server.server.should_exit is False
    assert launcher.resolve_instance_file_path().exists()

    # Closing last window shuts down server and removes instance.json immediately (Point 3).
    win_last = manager._active_window()
    assert win_last is not None
    manager.unregister_window(win_last)
    assert closed_event.is_set() is True
    assert fake_server.server.should_exit is True
    assert not launcher.resolve_instance_file_path().exists()


def test_bring_to_front_restores_only_when_minimized(monkeypatch: pytest.MonkeyPatch) -> None:
    def _window_with_state(state: str) -> tuple[object, list[bool]]:
        restored: list[bool] = []
        win = SimpleNamespace(
            native=SimpleNamespace(WindowState=state),
            on_top=False,
            restore=lambda: restored.append(True),
        )
        return win, restored

    win_max, restored_max = _window_with_state("Maximized")
    launcher._WindowManager.bring_to_front(win_max)
    assert restored_max == []

    win_norm, restored_norm = _window_with_state("Normal")
    launcher._WindowManager.bring_to_front(win_norm)
    assert restored_norm == []

    win_min, restored_min = _window_with_state("Minimized")
    launcher._WindowManager.bring_to_front(win_min)
    assert restored_min == [True]

    # Fallback to Win32 IsIconic when WindowState is absent.
    monkeypatch.setattr(sys, "platform", "win32")
    fake_ctypes = ModuleType("ctypes")
    fake_ctypes.windll = SimpleNamespace(  # type: ignore[attr-defined]
        user32=SimpleNamespace(IsIconic=lambda hwnd: 1 if hwnd == 42 else 0)
    )
    monkeypatch.setitem(sys.modules, "ctypes", fake_ctypes)

    restored_iconic: list[bool] = []
    win_iconic = SimpleNamespace(
        native=SimpleNamespace(Handle=42),
        on_top=False,
        restore=lambda: restored_iconic.append(True),
    )
    launcher._WindowManager.bring_to_front(win_iconic)
    assert restored_iconic == [True]


def test_handle_external_open_and_shutdown_race(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    closed_event = threading.Event()
    splash_event = threading.Event()
    manager = launcher._WindowManager(
        closed_event=closed_event,
        splash_ready_or_closed=splash_event,
    )

    # 1. No active window -> returns False and _internal_open_file returns 503.
    assert manager.handle_external_open(None) is False
    token = "race-token"
    app = launcher.create_launcher_app(
        frontend_dist=tmp_path / "missing",
        on_external_open=manager.handle_external_open,
        instance_token=token,
    )
    server = launcher.RunningServer(app, host=launcher.LOCALHOST_HOST, port=None)
    server.start()
    try:
        launcher._write_instance_file(server.port, token)
        assert launcher._try_forward_to_running_instance(None) is False
    finally:
        server.stop()

    # 2. path_str=None brings window to front without calling evaluate_js for prompt.
    front_calls: list[object] = []
    monkeypatch.setattr(manager, "bring_to_front", front_calls.append)
    win = SimpleNamespace(evaluate_js=lambda _js: True, on_top=False)
    manager.register_window(win)
    assert manager.handle_external_open(None) is True
    deadline = time.monotonic() + 1.0
    while not front_calls and time.monotonic() < deadline:
        time.sleep(0.01)
    assert front_calls == [win]

    # 3. Polls until psicePromptExternalOpen becomes available, then invokes it.
    prompt_done = threading.Event()
    checks = 0
    scripts: list[str] = []

    def _eval_prompt_ready_later(js: str) -> object:
        nonlocal checks
        scripts.append(js)
        if js == launcher.PROMPT_EXTERNAL_OPEN_CHECK_JS:
            checks += 1
            return checks >= 2
        if js.startswith("void window.psicePromptExternalOpen("):
            prompt_done.set()
        return False

    win.evaluate_js = _eval_prompt_ready_later
    sample = _touch(tmp_path / "ext.psice", '{"schemaVersion": 2}')
    assert manager.handle_external_open(str(sample)) is True
    assert prompt_done.wait(2.0)
    assert any("window.psicePromptExternalOpen(" in s for s in scripts)

    # 4. Falls back to _deliver_launch_file when only psiceOpenFile is registered.
    open_done = threading.Event()
    fallback_scripts: list[str] = []

    def _eval_only_open_file(js: str) -> object:
        fallback_scripts.append(js)
        if js == launcher.OPEN_FILE_CHECK_JS:
            return True
        if js.startswith("void window.psiceOpenFile("):
            open_done.set()
        return False

    win.evaluate_js = _eval_only_open_file
    assert manager.handle_external_open(str(sample)) is True
    assert open_done.wait(2.0)
    assert any("window.psiceOpenFile(" in s for s in fallback_scripts)


def test_launch_forwards_before_register_file_association(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    launcher.set_auto_associate_enabled(True)

    reg_calls: list[bool] = []
    monkeypatch.setattr(
        launcher,
        "register_file_association",
        lambda: reg_calls.append(True) or True,
    )
    monkeypatch.setattr(launcher, "_try_forward_to_running_instance", lambda _p: True)

    sample = _touch(tmp_path / "forwarded.psice", "{}")
    launcher.launch(open_file=sample)
    assert reg_calls == []


def test_launch_respects_auto_associate_and_single_instance_forward(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    launcher.set_auto_associate_enabled(False)

    reg_calls: list[bool] = []
    monkeypatch.setattr(
        launcher,
        "register_file_association",
        lambda: reg_calls.append(True) or True,
    )
    monkeypatch.setattr(launcher, "_try_forward_to_running_instance", lambda _p: True)

    sample = _touch(tmp_path / "already_open.psice", "{}")
    launcher.launch(open_file=sample)
    assert reg_calls == []


def test_is_webview2_runtime_available_platforms_env_and_registry(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", raising=False)

    # Non-Windows always returns True without probing winreg.
    monkeypatch.setattr(sys, "platform", "linux")
    assert launcher._is_webview2_runtime_available() is True

    monkeypatch.setattr(sys, "platform", "win32")

    # Existing WEBVIEW2_BROWSER_EXECUTABLE_FOLDER satisfies the check.
    webview2_dir = tmp_path / "WebView2Fixed"
    webview2_dir.mkdir()
    monkeypatch.setenv("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", str(webview2_dir))
    assert launcher._is_webview2_runtime_available() is True

    # Non-existent folder falls through to registry lookup.
    monkeypatch.setenv("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", str(tmp_path / "missing"))

    hklm = object()
    hkcu = object()
    registry_values: dict[tuple[object, str], str] = {}

    class _FakeKey:
        def __init__(self, root: object, subkey: str) -> None:
            self.root = root
            self.subkey = subkey

        def __enter__(self) -> "_FakeKey":
            return self

        def __exit__(self, *_exc: object) -> None:
            return None

    def _open_key(root: object, subkey: str, _res: int, _sam: int) -> _FakeKey:
        if (root, subkey) not in registry_values:
            raise FileNotFoundError(subkey)
        return _FakeKey(root, subkey)

    def _query_value(key: _FakeKey, value_name: str) -> tuple[str, int]:
        if value_name != "pv":
            raise FileNotFoundError(value_name)
        return registry_values[(key.root, key.subkey)], 1

    fake_winreg = ModuleType("winreg")
    fake_winreg.HKEY_LOCAL_MACHINE = hklm  # type: ignore[attr-defined]
    fake_winreg.HKEY_CURRENT_USER = hkcu  # type: ignore[attr-defined]
    fake_winreg.KEY_READ = 0x20019  # type: ignore[attr-defined]
    fake_winreg.OpenKey = _open_key  # type: ignore[attr-defined]
    fake_winreg.QueryValueEx = _query_value  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "winreg", fake_winreg)

    # Empty registry -> False.
    assert launcher._is_webview2_runtime_available() is False

    # Placeholder "0.0.0.0" or blank pv -> False.
    guid = launcher._WEBVIEW2_CLIENT_GUID
    wow64_key = rf"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{guid}"
    native_key = rf"SOFTWARE\Microsoft\EdgeUpdate\Clients\{guid}"
    hkcu_key = rf"Software\Microsoft\EdgeUpdate\Clients\{guid}"
    registry_values[(hklm, wow64_key)] = "0.0.0.0"
    registry_values[(hklm, native_key)] = "   "
    assert launcher._is_webview2_runtime_available() is False

    # Valid version in HKCU -> True.
    registry_values[(hkcu, hkcu_key)] = "125.0.2535.67"
    assert launcher._is_webview2_runtime_available() is True

    # Valid version in HKLM WOW6432Node -> True.
    registry_values.clear()
    registry_values[(hklm, wow64_key)] = "125.0.2535.67"
    assert launcher._is_webview2_runtime_available() is True

    # Valid version in HKLM native -> True.
    registry_values.clear()
    registry_values[(hklm, native_key)] = "125.0.2535.67"
    assert launcher._is_webview2_runtime_available() is True

    # Missing winreg module -> False cleanly.
    monkeypatch.setitem(sys.modules, "winreg", None)  # type: ignore[arg-type]
    assert launcher._is_webview2_runtime_available() is False


def test_launch_aborts_with_message_box_when_webview2_missing_on_windows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[object, str, str, int]] = []
    fake_ctypes = ModuleType("ctypes")
    fake_ctypes.windll = SimpleNamespace(  # type: ignore[attr-defined]
        user32=SimpleNamespace(
            MessageBoxW=lambda hwnd, text, title, flags: (
                calls.append((hwnd, text, title, flags)) or 1
            )
        )
    )
    monkeypatch.setitem(sys.modules, "ctypes", fake_ctypes)
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(sys, "stderr", None)
    monkeypatch.setattr(launcher, "_is_webview2_runtime_available", lambda: False)
    monkeypatch.setattr(launcher, "_acquire_single_instance_mutex", lambda: (None, False))
    monkeypatch.setattr(
        launcher.webview,
        "create_window",
        lambda *_a, **_kw: (_ for _ in ()).throw(AssertionError("must not create window")),
    )
    monkeypatch.setattr(
        launcher.webview,
        "start",
        lambda **_kw: (_ for _ in ()).throw(AssertionError("must not start webview")),
    )

    with pytest.raises(RuntimeError, match="WebView2 Runtime"):
        launcher.launch(dev_url="http://127.0.0.1:5173")

    assert len(calls) == 1
    assert calls[0][0] == 0
    assert "WebView2 Runtime" in calls[0][1]
    assert calls[0][2] == "Psice — Erreur"
    assert calls[0][3] == 0x10

    # Via main() in frozen windowed mode (stderr=None), does not show a duplicate dialog.
    calls.clear()
    notify_calls: list[str] = []
    monkeypatch.setattr(sys, "stderr", None)
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(launcher, "_notify_error", notify_calls.append)
    assert launcher.main([]) == 1
    assert len(calls) == 1
    assert notify_calls == []


def test_launch_passes_gui_edgechromium_only_on_windows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_window = _make_fake_window()
    captured_kwargs: list[dict[str, object]] = []
    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: fake_window)
    monkeypatch.setattr(launcher.webview, "start", lambda **kw: captured_kwargs.append(kw))
    monkeypatch.setattr(launcher, "_is_webview2_runtime_available", lambda: True)
    monkeypatch.setattr(launcher, "register_file_association", lambda: False)
    monkeypatch.setattr(launcher, "_acquire_single_instance_mutex", lambda: (None, False))

    monkeypatch.setattr(sys, "platform", "win32")
    launcher.launch(dev_url="http://127.0.0.1:5173")
    assert captured_kwargs[-1]["gui"] == "edgechromium"

    monkeypatch.setattr(sys, "platform", "linux")
    launcher.launch(dev_url="http://127.0.0.1:5173")
    assert "gui" not in captured_kwargs[-1]


def test_running_server_retries_ephemeral_port_bind_on_os_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app = launcher.create_launcher_app()
    ports_iter = iter(range(51001, 51020))
    monkeypatch.setattr(
        launcher, "find_free_port", lambda _host=launcher.LOCALHOST_HOST: next(ports_iter)
    )

    # 1. Succeeds on the 3rd attempt after two OSError bind failures.
    attempted_ports: list[int] = []

    class _FlakyBindServer:
        def __init__(self, config: uvicorn.Config) -> None:
            self.config = config
            self.started = False
            self.should_exit = False

        def run(self) -> None:
            attempted_ports.append(self.config.port)
            if len(attempted_ports) < 3:
                raise OSError("address already in use")
            self.started = True
            while not self.should_exit:
                time.sleep(0.01)

    monkeypatch.setattr(launcher.uvicorn, "Server", _FlakyBindServer)
    with launcher.RunningServer(app, port=None, startup_timeout=1.0) as srv:
        assert attempted_ports == [51001, 51002, 51003]
        assert srv.port == 51003
        assert srv.url == "http://127.0.0.1:51003/"

    # 2. Also retries when uvicorn wraps OSError in SystemExit (real uvicorn behavior).
    sys_exit_ports: list[int] = []

    class _SystemExitBindServer:
        def __init__(self, config: uvicorn.Config) -> None:
            self.config = config
            self.started = False
            self.should_exit = False

        def run(self) -> None:
            sys_exit_ports.append(self.config.port)
            if len(sys_exit_ports) == 1:
                try:
                    raise OSError("winerror 10048")
                except OSError:
                    raise SystemExit(3)  # noqa: B904 - mimics uvicorn sys.exit(3) inside except
            self.started = True
            while not self.should_exit:
                time.sleep(0.01)

    monkeypatch.setattr(launcher.uvicorn, "Server", _SystemExitBindServer)
    with launcher.RunningServer(app, port=None, startup_timeout=1.0) as srv:
        assert sys_exit_ports == [51004, 51005]
        assert srv.port == 51005

    # 3. Exhausting all 3 attempts raises RuntimeError.
    class _AlwaysFailServer:
        def __init__(self, config: uvicorn.Config) -> None:
            self.config = config
            self.started = False
            self.should_exit = False

        def run(self) -> None:
            raise OSError("bind failed")

    monkeypatch.setattr(launcher.uvicorn, "Server", _AlwaysFailServer)
    failing_srv = launcher.RunningServer(app, port=None, startup_timeout=1.0)
    with pytest.raises(RuntimeError, match="failed to start"):
        failing_srv.start()

    # 4. Fixed port does NOT retry on OSError.
    fixed_attempts = 0

    class _CountingFailServer(_AlwaysFailServer):
        def run(self) -> None:
            nonlocal fixed_attempts
            fixed_attempts += 1
            super().run()

    monkeypatch.setattr(launcher.uvicorn, "Server", _CountingFailServer)
    fixed_srv = launcher.RunningServer(app, port=45699, startup_timeout=1.0)
    with pytest.raises(RuntimeError, match="45699"):
        fixed_srv.start()
    assert fixed_attempts == 1


def test_windows_single_instance_mutex_helpers_and_launch_integration(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Non-Windows returns (None, False) and release is a no-op.
    monkeypatch.setattr(sys, "platform", "linux")
    assert launcher._acquire_single_instance_mutex() == (None, False)
    launcher._release_single_instance_mutex(123)

    monkeypatch.setattr(sys, "platform", "win32")
    events: list[tuple[object, ...]] = []
    state = {"handle": 777, "last_error": 0}

    fake_kernel32 = SimpleNamespace(
        CreateMutexW=lambda sec, owner, name: (
            events.append(("create", sec, owner, name)) or state["handle"]
        ),
        ReleaseMutex=lambda handle: events.append(("release", handle)) or 1,
        CloseHandle=lambda handle: events.append(("close", handle)) or 1,
    )
    fake_ctypes = ModuleType("ctypes")
    fake_ctypes.WinDLL = lambda name, use_last_error=False: fake_kernel32  # type: ignore[attr-defined]
    fake_ctypes.set_last_error = lambda err: None  # type: ignore[attr-defined]
    fake_ctypes.get_last_error = lambda: state["last_error"]  # type: ignore[attr-defined]
    fake_ctypes.windll = SimpleNamespace(kernel32=fake_kernel32)  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "ctypes", fake_ctypes)

    handle, already_exists = launcher._acquire_single_instance_mutex()
    assert (handle, already_exists) == (777, False)
    launcher._release_single_instance_mutex(handle)
    assert events == [
        ("create", None, True, r"Local\PsiceSingleInstanceMutex"),
        ("release", 777),
        ("close", 777),
    ]

    # When ERROR_ALREADY_EXISTS (183) is returned, duplicate handle is closed immediately.
    events.clear()
    state["handle"] = 888
    state["last_error"] = 183
    handle2, already_exists2 = launcher._acquire_single_instance_mutex()
    assert (handle2, already_exists2) == (None, True)
    assert events == [
        ("create", None, True, r"Local\PsiceSingleInstanceMutex"),
        ("close", 888),
    ]

    # When CreateMutexW fails (0), fail open with (None, False).
    events.clear()
    state["handle"] = 0
    state["last_error"] = 5
    assert launcher._acquire_single_instance_mutex() == (None, False)

    # launch() releases the acquired mutex in finally even if webview.start raises,
    # and forwards when mutex reports already_exists.
    released: list[object] = []
    monkeypatch.setattr(launcher, "_acquire_single_instance_mutex", lambda: (555, False))
    monkeypatch.setattr(launcher, "_release_single_instance_mutex", released.append)
    monkeypatch.setattr(launcher, "_is_webview2_runtime_available", lambda: True)
    monkeypatch.setattr(launcher, "register_file_association", lambda: False)
    monkeypatch.setattr(launcher.webview, "create_window", lambda *_a, **_kw: _make_fake_window())
    monkeypatch.setattr(
        launcher.webview,
        "start",
        lambda **_kw: (_ for _ in ()).throw(RuntimeError("boom")),
    )
    with pytest.raises(RuntimeError, match="boom"):
        launcher.launch(frontend_dist=tmp_path / "missing")
    assert released == [555]

    monkeypatch.setattr(launcher, "_acquire_single_instance_mutex", lambda: (None, True))
    monkeypatch.setattr(launcher, "_wait_and_forward_to_running_instance", lambda _p: True)
    monkeypatch.setattr(
        launcher.webview,
        "create_window",
        lambda *_a, **_kw: (_ for _ in ()).throw(AssertionError("should not open window")),
    )
    launcher.launch(frontend_dist=tmp_path / "missing")


def test_try_forward_to_running_instance_checks_pid_liveness(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path))

    http_calls: list[tuple[str, int]] = []

    class _FakeConn:
        def __init__(self, host: str, port: int, timeout: float = 1.0) -> None:
            del timeout
            http_calls.append((host, port))

        def request(self, _method: str, _path: str, **_kwargs: object) -> None:
            return None

        def getresponse(self) -> SimpleNamespace:
            return SimpleNamespace(status=200, read=lambda: b'{"accepted": true}')

        def close(self) -> None:
            return None

    monkeypatch.setattr(launcher.http.client, "HTTPConnection", _FakeConn)

    def _write_instance(payload: dict[str, object]) -> None:
        path = launcher.resolve_instance_file_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload), encoding="utf-8")

    # Missing or invalid PID never opens HTTPConnection or sends X-Psice-Instance-Token.
    for bad_payload in (
        {"port": 47521, "token": "secret"},
        {"pid": None, "port": 47521, "token": "secret"},
        {"pid": "1234", "port": 47521, "token": "secret"},
        {"pid": True, "port": 47521, "token": "secret"},
        {"pid": 0, "port": 47521, "token": "secret"},
        {"pid": -42, "port": 47521, "token": "secret"},
    ):
        _write_instance(bad_payload)
        assert launcher._try_forward_to_running_instance(None) is False
        assert http_calls == []

    # POSIX: dead PID (ProcessLookupError) skips HTTPConnection; alive PID proceeds.
    monkeypatch.setattr(sys, "platform", "linux")
    _write_instance({"pid": 43210, "port": 47521, "token": "secret"})
    monkeypatch.setattr(
        launcher.os,
        "kill",
        lambda _pid, _sig: (_ for _ in ()).throw(ProcessLookupError()),
    )
    assert launcher._try_forward_to_running_instance(None) is False
    assert http_calls == []

    monkeypatch.setattr(launcher.os, "kill", lambda _pid, _sig: None)
    assert launcher._try_forward_to_running_instance(None) is True
    assert http_calls == [("127.0.0.1", 47521)]

    # Windows: OpenProcess failure or non-STILL_ACTIVE exit code skips HTTPConnection.
    http_calls.clear()
    monkeypatch.setattr(sys, "platform", "win32")
    _write_instance({"pid": 43210, "port": 47521, "token": "secret"})
    closed_handles: list[int] = []
    win_state = {"handle": 0, "exit_code": 0, "get_ok": 1}

    def _fake_get_exit_code(_handle: int, exit_code_ptr: Any) -> int:
        exit_code_ptr._obj.value = win_state["exit_code"]
        return win_state["get_ok"]

    fake_ctypes = ModuleType("ctypes")
    fake_ctypes.windll = SimpleNamespace(  # type: ignore[attr-defined]
        kernel32=SimpleNamespace(
            OpenProcess=lambda access, inherit, pid: (
                win_state["handle"] if access == 0x1000 and inherit is False and pid == 43210 else 0
            ),
            GetExitCodeProcess=_fake_get_exit_code,
            CloseHandle=lambda handle: closed_handles.append(handle) or 1,
        )
    )
    monkeypatch.setitem(sys.modules, "ctypes", fake_ctypes)

    assert launcher._try_forward_to_running_instance(None) is False
    assert http_calls == []

    win_state["handle"] = 101
    win_state["exit_code"] = 0
    assert launcher._try_forward_to_running_instance(None) is False
    assert closed_handles == [101]
    assert http_calls == []

    win_state["handle"] = 102
    win_state["exit_code"] = 259
    assert launcher._try_forward_to_running_instance(None) is True
    assert closed_handles == [101, 102]
    assert http_calls == [("127.0.0.1", 47521)]
