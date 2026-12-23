"""Regression tests for issue #763: sweep endpoint tolerance, log overflow, and file logging."""

import logging
import logging.handlers
from pathlib import Path

import pytest

from app.engines.launcher import _configure_file_logging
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


def test_configure_file_logging_writes_log_is_idempotent_and_handles_errors(
    tmp_path: Path,
) -> None:
    root_logger = logging.getLogger()
    existing_handlers = list(root_logger.handlers)
    try:
        log_path = _configure_file_logging(tmp_path)
        assert log_path == tmp_path / "psice.log"
        # Calling a second time must not attach a duplicate handler.
        assert _configure_file_logging(tmp_path) == log_path
        matching = [
            h
            for h in root_logger.handlers
            if isinstance(h, logging.handlers.RotatingFileHandler)
            and Path(h.baseFilename).resolve() == log_path.resolve()
        ]
        assert len(matching) == 1

        test_logger = logging.getLogger("psice.test.audit763")
        test_logger.warning("audit-763-log-entry")
        matching[0].flush()
        assert "audit-763-log-entry" in log_path.read_text(encoding="utf-8")

        # Pointing to a regular file instead of a directory must return None cleanly.
        blocker = tmp_path / "not_a_dir"
        blocker.write_text("x", encoding="utf-8")
        assert _configure_file_logging(blocker) is None
    finally:
        for handler in list(root_logger.handlers):
            if handler not in existing_handlers:
                root_logger.removeHandler(handler)
                handler.close()
