"""Regression tests for issue #763: sweep endpoint tolerance, log overflow, and file logging."""

import logging
import logging.handlers
import sys
import threading
from pathlib import Path

import pytest

from app.engines import launcher
from app.engines.launcher import _configure_file_logging, _install_exception_logging
from app.engines.runner import _build_progress
from app.engines.sweep import (
    generate_decade_sweep,
    generate_linear_sweep,
    generate_octave_sweep,
)
from app.models.simulation import AcAnalysis


def test_linear_sweep_tolerance_scales_with_step_for_small_values() -> None:
    assert generate_linear_sweep(1e-12, 10e-12, 4e-12) == pytest.approx((1e-12, 5e-12, 9e-12))
    assert generate_linear_sweep(100e-12, 1e-9, 400e-12) == pytest.approx(
        (100e-12, 500e-12, 900e-12)
    )
    assert generate_linear_sweep(1e-12, 9e-12, 4e-12) == pytest.approx((1e-12, 5e-12, 9e-12))


def test_log_sweeps_and_ac_progress_avoid_ratio_overflow() -> None:
    # stop / start = 1e400 overflows IEEE-754 float64; subtracting logs must succeed.
    dec_values = generate_decade_sweep(1e-200, 1e200, 1, max_steps=500)
    assert dec_values[0] == pytest.approx(1e-200)
    assert dec_values[-1] == pytest.approx(1e200)

    oct_values = generate_octave_sweep(1e-200, 1e200, 1, max_steps=2000)
    assert oct_values[0] == pytest.approx(1e-200)
    assert len(oct_values) > 1000

    analysis = AcAnalysis(
        start_frequency=1e-200,
        stop_frequency=1e200,
        points_per_decade=1,
        input_source_id="v1",
    )
    progress = _build_progress(analysis, 1.0)
    assert progress is not None
    assert progress.fraction == pytest.approx(0.5)


def _read_log(log_path: Path) -> str:
    for handler in logging.getLogger().handlers:
        handler.flush()
    return log_path.read_text(encoding="utf-8")


@pytest.mark.usefixtures("restore_process_hooks")
def test_configure_file_logging_writes_log_is_idempotent_and_handles_errors(
    tmp_path: Path,
) -> None:
    root_logger = logging.getLogger()
    log_path = _configure_file_logging(tmp_path)
    assert log_path == tmp_path / "psice.log"
    handler_count = len(root_logger.handlers)
    # Calling a second time must not attach a duplicate handler.
    assert _configure_file_logging(tmp_path) == log_path
    assert len(root_logger.handlers) == handler_count
    matching = [
        h
        for h in root_logger.handlers
        if isinstance(h, logging.handlers.RotatingFileHandler)
        and Path(h.baseFilename).resolve() == log_path.resolve()
    ]
    assert len(matching) == 1

    logging.getLogger("psice.test.audit763").warning("audit-763-log-entry")
    assert "audit-763-log-entry" in _read_log(log_path)

    # Pointing to a regular file instead of a directory must return None cleanly.
    blocker = tmp_path / "not_a_dir"
    blocker.write_text("x", encoding="utf-8")
    assert _configure_file_logging(blocker) is None


@pytest.mark.usefixtures("restore_process_hooks")
def test_startup_failure_writes_its_traceback_to_the_log_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def _failing_launch(**_kwargs: object) -> None:
        raise RuntimeError("audit-763-startup")

    monkeypatch.setattr(launcher, "_resolve_app_data_dir", lambda: tmp_path)
    monkeypatch.setattr(launcher, "launch", _failing_launch)
    assert launcher.main([]) == 1

    log_text = _read_log(tmp_path / "psice.log")
    assert "Launcher failed (RuntimeError): audit-763-startup" in log_text
    assert "Traceback (most recent call last)" in log_text
    assert "_failing_launch" in log_text

    err = capsys.readouterr().err
    assert "Erreur :" in err
    assert "Traceback" not in err


@pytest.mark.usefixtures("restore_process_hooks")
def test_terminal_still_shows_warnings_and_unhandled_exceptions_once(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    log_path = _configure_file_logging(tmp_path)
    assert log_path is not None
    _install_exception_logging()

    def _crash() -> None:
        raise ValueError("audit-763-thread")

    logging.getLogger("psice.test.audit763").info("audit-763-info")
    logging.getLogger("psice.test.audit763").warning("audit-763-warning")
    logging.getLogger("pywebview").warning("audit-763-pywebview")
    worker = threading.Thread(target=_crash, name="audit-763-worker")
    worker.start()
    worker.join()
    try:
        raise KeyError("audit-763-main")
    except KeyError as exc:
        sys.excepthook(type(exc), exc, exc.__traceback__)

    err = capsys.readouterr().err
    log_text = _read_log(log_path)
    for text in (err, log_text):
        assert text.count("audit-763-warning") == 1
        assert text.count("Unhandled exception in thread audit-763-worker") == 1
        assert text.count("ValueError: audit-763-thread") == 1
        assert text.count("KeyError: 'audit-763-main'") == 1
    assert "audit-763-info" in log_text
    assert "audit-763-info" not in err
    # pywebview has its own terminal handler: ours must not print the message a second time.
    assert "audit-763-pywebview" in log_text
    assert err.count("audit-763-pywebview") <= 1


@pytest.mark.usefixtures("restore_process_hooks")
def test_no_terminal_handler_without_stderr(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The packaged Windows application has no terminal: `sys.stderr` is None.
    monkeypatch.setattr(sys, "stderr", None)
    before = list(logging.getLogger().handlers)
    assert _configure_file_logging(tmp_path) is not None
    added = [h for h in logging.getLogger().handlers if h not in before]
    assert [type(h) for h in added] == [logging.handlers.RotatingFileHandler]
