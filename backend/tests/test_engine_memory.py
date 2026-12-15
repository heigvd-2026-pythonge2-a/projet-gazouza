"""Unit tests for RAM-based dynamic simulation result size limits."""

import ctypes
import os
import sys
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from app.engines import memory as memory_module
from app.engines import runner as runner_module
from app.engines.memory import (
    DEFAULT_MAX_RAWFILE_BYTES,
    MAX_ESTIMATED_BYTES,
    MAX_RAWFILE_CEILING_BYTES,
    MIN_RAWFILE_BYTES,
    RAM_TO_RAW_FACTOR,
    build_raw_too_large_diagnostic,
    compute_max_raw_bytes,
    estimate_noise_rawfile_bytes,
    estimate_rawfile_bytes,
    estimate_temp_sweep_rawfile_bytes,
    format_byte_size,
    get_available_ram_bytes,
    resolve_max_raw_bytes,
)
from app.engines.noise import NoiseAnalysisConfig, run_noise_analysis
from app.engines.runner import _estimate_saved_vector_count, run_simulation
from app.engines.sweep import StepSweepConfig, run_parameter_sweep
from app.engines.temperature import TempSweepConfig, run_temperature_sweep
from app.engines.transfer import TransferFunctionConfig, run_transfer_function
from app.models.netlist import NetlistResult
from app.models.simulation import AcAnalysis, DcAnalysis, OpAnalysis, TranAnalysis

_GIB = 1024 * 1024 * 1024
_MIB = 1024 * 1024


def _divider_netlist_body() -> NetlistResult:
    """Netlist without top-level analysis directive, usable with Tran/Ac/Op/Sweep."""
    return NetlistResult(
        netlist="* divider\nV1 in 0 DC 5\nR1 in out 1k\nR2 out 0 1k\n.end\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "V1", "R1": "R1", "R2": "R2"},
    )


def _divider_raw() -> str:
    return (
        "Title: * divider\n"
        "Plotname: Operating Point\n"
        "Flags: real\n"
        "No. Variables: 3\n"
        "No. Points: 1\n"
        "Variables:\n"
        "\t0\tv(in)\tvoltage\n"
        "\t1\tv(out)\tvoltage\n"
        "\t2\ti(v1)\tcurrent\n"
        "Values:\n"
        "0\t5.0\n"
        "\t2.5\n"
        "\t-2.5e-3\n"
    )


def test_get_available_ram_bytes_windows(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "win32")

    def _fake_global_memory_status(ptr: Any) -> int:
        status = ctypes.cast(ptr, ctypes.POINTER(memory_module._MemoryStatusEx)).contents
        assert status.dwLength == ctypes.sizeof(memory_module._MemoryStatusEx)
        status.ullAvailPhys = 8 * _GIB
        return 1

    fake_windll = SimpleNamespace(
        kernel32=SimpleNamespace(GlobalMemoryStatusEx=_fake_global_memory_status)
    )
    monkeypatch.setattr(ctypes, "windll", fake_windll, raising=False)
    assert get_available_ram_bytes() == 8 * _GIB

    def _fail_global_memory_status(_ptr: Any) -> int:
        return 0

    monkeypatch.setattr(
        fake_windll.kernel32,
        "GlobalMemoryStatusEx",
        _fail_global_memory_status,
    )
    assert get_available_ram_bytes() is None

    monkeypatch.delattr(ctypes, "windll", raising=False)
    assert get_available_ram_bytes() is None


def test_get_available_ram_bytes_linux(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")

    meminfo_avail = (
        "MemTotal:       16384000 kB\nMemFree:         2000000 kB\nMemAvailable:    6000000 kB\n"
    )
    monkeypatch.setattr(Path, "read_text", lambda _self, **_kw: meminfo_avail)
    assert get_available_ram_bytes() == 6_000_000 * 1024

    meminfo_free_only = "MemTotal:       16384000 kB\nMemFree:         2000000 kB\n"
    monkeypatch.setattr(Path, "read_text", lambda _self, **_kw: meminfo_free_only)
    assert get_available_ram_bytes() == 2_000_000 * 1024

    # Malformed line without value must not raise IndexError.
    meminfo_malformed = "MemAvailable:\nMemFree: 1024 kB\n"
    monkeypatch.setattr(Path, "read_text", lambda _self, **_kw: meminfo_malformed)
    assert get_available_ram_bytes() == 1024 * 1024

    def _missing_file(_self: Path, **_kw: Any) -> str:
        raise OSError("missing /proc/meminfo")

    monkeypatch.setattr(Path, "read_text", _missing_file)
    assert get_available_ram_bytes() is None


def test_get_available_ram_bytes_posix_and_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "freebsd14")

    def _fake_sysconf(name: str) -> int:
        if name == "SC_AVPHYS_PAGES":
            return 1000
        if name == "SC_PAGE_SIZE":
            return 4096
        raise ValueError(name)

    monkeypatch.setattr(os, "sysconf", _fake_sysconf, raising=False)
    assert get_available_ram_bytes() == 4_096_000

    # Both -1 must return None rather than (-1 * -1 = +1).
    monkeypatch.setattr(os, "sysconf", lambda _name: -1, raising=False)
    assert get_available_ram_bytes() is None

    # macOS lacks SC_AVPHYS_PAGES and raises ValueError -> returns None cleanly.
    monkeypatch.setattr(sys, "platform", "darwin")

    def _darwin_sysconf(name: str) -> int:
        if name == "SC_PAGE_SIZE":
            return 4096
        raise ValueError(f"unrecognized configuration name: {name}")

    monkeypatch.setattr(os, "sysconf", _darwin_sysconf, raising=False)
    assert get_available_ram_bytes() is None

    def _bad_sysconf(_name: str) -> int:
        raise OSError("unsupported")

    monkeypatch.setattr(os, "sysconf", _bad_sysconf, raising=False)
    assert get_available_ram_bytes() is None


def test_compute_max_raw_bytes_bounds_and_fallback() -> None:
    assert compute_max_raw_bytes(None) == DEFAULT_MAX_RAWFILE_BYTES
    assert compute_max_raw_bytes(0) == DEFAULT_MAX_RAWFILE_BYTES
    assert compute_max_raw_bytes(-1024) == DEFAULT_MAX_RAWFILE_BYTES

    # Tiny RAM never exceeds half of available RAM.
    assert compute_max_raw_bytes(8 * _MIB) == 4 * _MIB

    # Low RAM uses MIN_RAWFILE_BYTES floor (16 MiB).
    assert compute_max_raw_bytes(64 * _MIB) == MIN_RAWFILE_BYTES

    # 3 GiB RAM allows 3 GiB // 20 (~153.6 MiB > 128 MiB default, < 192 MiB ceiling).
    limit_3g = compute_max_raw_bytes(3 * _GIB)
    assert limit_3g == (3 * _GIB) // RAM_TO_RAW_FACTOR
    assert limit_3g > DEFAULT_MAX_RAWFILE_BYTES

    # 16 GiB RAM is capped at MAX_RAWFILE_CEILING_BYTES (192 MiB for WebView2 JSON safety).
    assert compute_max_raw_bytes(16 * _GIB) == MAX_RAWFILE_CEILING_BYTES


def test_resolve_max_raw_bytes(monkeypatch: pytest.MonkeyPatch) -> None:
    assert resolve_max_raw_bytes(12345) == (12345, None)
    monkeypatch.setattr(memory_module, "get_available_ram_bytes", lambda: 3 * _GIB)
    limit, avail = resolve_max_raw_bytes(None)
    assert avail == 3 * _GIB
    assert limit == (3 * _GIB) // RAM_TO_RAW_FACTOR


def test_estimate_rawfile_bytes_and_overflow_safety() -> None:
    assert estimate_rawfile_bytes(OpAnalysis(), 5) is None
    assert estimate_rawfile_bytes(TranAnalysis(stop_time=1e-3), 4) == 1001 * 4 * 8
    assert estimate_rawfile_bytes(TranAnalysis(stop_time=1e-3, points=5000), 4) == 5001 * 4 * 8
    assert estimate_rawfile_bytes(TranAnalysis(stop_time=1e-3, max_step=1e-6), 4) == 1001 * 4 * 8
    assert (
        estimate_rawfile_bytes(TranAnalysis(stop_time=1e-3, points=500, max_step=1e-7), 4)
        == 10001 * 4 * 8
    )

    # Overflow-inducing parameters must clamp to MAX_ESTIMATED_BYTES instead of crashing.
    assert (
        estimate_rawfile_bytes(TranAnalysis(stop_time=1e308, max_step=1e-10), 4)
        == MAX_ESTIMATED_BYTES
    )
    assert estimate_rawfile_bytes(TranAnalysis(stop_time=1.0, points=10**310), 4) == (
        MAX_ESTIMATED_BYTES
    )

    ac_est = estimate_rawfile_bytes(
        AcAnalysis(
            input_source_id="V1", start_frequency=1.0, stop_frequency=1000.0, points_per_decade=10
        ),
        3,
    )
    assert ac_est == 31 * 3 * 16
    assert (
        estimate_rawfile_bytes(
            AcAnalysis(input_source_id="V1", start_frequency=1000.0, stop_frequency=100.0),
            3,
        )
        is None
    )
    # Extreme AC range where stop/start overflows float64 must still succeed via log10 subtraction.
    ac_extreme = estimate_rawfile_bytes(
        AcAnalysis(
            input_source_id="V1",
            start_frequency=1e-300,
            stop_frequency=1e300,
            points_per_decade=10,
        ),
        3,
    )
    assert ac_extreme == 6001 * 3 * 16
    assert (
        estimate_rawfile_bytes(
            AcAnalysis(
                input_source_id="V1",
                start_frequency=1.0,
                stop_frequency=10.0,
                points_per_decade=10**310,
            ),
            3,
        )
        == MAX_ESTIMATED_BYTES
    )

    dc_est = estimate_rawfile_bytes(DcAnalysis(source_id="V1", start=0.0, stop=5.0, step=0.5), 3)
    assert dc_est == 11 * 3 * 8
    assert (
        estimate_rawfile_bytes(DcAnalysis(source_id="V1", start=-1e308, stop=1e308, step=1.0), 3)
        == MAX_ESTIMATED_BYTES
    )


def test_estimate_noise_and_temp_sweep_rawfile_bytes() -> None:
    assert estimate_noise_rawfile_bytes(1.0, 1000.0, 10, "dec") == 31 * 3 * 8
    assert estimate_noise_rawfile_bytes(1.0, 8.0, 10, "oct") == 31 * 3 * 8
    assert estimate_noise_rawfile_bytes(1.0, 100.0, 50, "lin") == 50 * 3 * 8
    assert estimate_noise_rawfile_bytes(100.0, 10.0, 10, "dec") is None
    assert estimate_noise_rawfile_bytes(0.0, 10.0, 10, "dec") is None
    assert estimate_noise_rawfile_bytes(1e-300, 1e300, 10, "dec") == 6001 * 3 * 8
    assert estimate_noise_rawfile_bytes(1.0, 10.0, 10**310, "dec") == MAX_ESTIMATED_BYTES
    assert estimate_noise_rawfile_bytes(1.0, 8.0, 10**310, "oct") == MAX_ESTIMATED_BYTES

    assert estimate_temp_sweep_rawfile_bytes(0.0, 100.0, 10.0, 4) == 11 * 4 * 8
    assert estimate_temp_sweep_rawfile_bytes(-1e308, 1e308, 1.0, 4) == MAX_ESTIMATED_BYTES


def test_format_byte_size_and_diagnostics() -> None:
    assert format_byte_size(512) == "512 o"
    assert format_byte_size(1536) == "1,5 Kio"
    assert format_byte_size(1024 * 1024 - 1) == "1 Mio"
    assert format_byte_size(200 * _MIB) == "200 Mio"
    assert format_byte_size(2 * _GIB) == "2 Gio"
    assert format_byte_size(10**310) == "> 1 024 Tio"

    diag_est = build_raw_too_large_diagnostic(150 * _MIB, 100 * _MIB, 2 * _GIB, estimated=True)
    assert diag_est.params["variant"] == "insufficient_memory"
    assert "150 Mio" in diag_est.message
    assert "2 Gio" in diag_est.message

    # Ceiling hit with plenty of RAM: must cite the ceiling instead of contradicting RAM.
    diag_ceiling = build_raw_too_large_diagnostic(
        250 * _MIB,
        MAX_RAWFILE_CEILING_BYTES,
        32 * _GIB,
        estimated=True,
        step_count=4,
    )
    assert diag_ceiling.params["variant"] == "insufficient_memory"
    assert diag_ceiling.params["reason"] == "ceiling"
    assert diag_ceiling.params["step_count"] == 4
    assert "plafond de sécurité" in diag_ceiling.message
    assert "4 étapes" in diag_ceiling.message
    assert "32 Gio" not in diag_ceiling.message

    diag_est_no_ram = build_raw_too_large_diagnostic(200 * _MIB, 128 * _MIB, None, estimated=True)
    assert diag_est_no_ram.params["variant"] == "insufficient_memory"
    assert "128 Mio" in diag_est_no_ram.message

    diag_ram = build_raw_too_large_diagnostic(150 * _MIB, 100 * _MIB, 2 * _GIB)
    assert diag_ram.params["variant"] == "raw_too_large"
    assert diag_ram.params["available_ram_bytes"] == 2 * _GIB
    assert "150 Mio" in diag_ram.message

    diag_explicit = build_raw_too_large_diagnostic(250, 200, None)
    assert diag_explicit.params == {"variant": "raw_too_large", "bytes": 250, "max_bytes": 200}

    diag_explicit_sweep = build_raw_too_large_diagnostic(250, 200, None, step_count=4)
    assert diag_explicit_sweep.params == {
        "variant": "raw_too_large",
        "bytes": 250,
        "max_bytes": 200,
        "step_count": 4,
    }
    assert "pour les 4 étapes du balayage" in diag_explicit_sweep.message


def test_estimate_saved_vector_count_matches_component_rules() -> None:
    nl = NetlistResult(
        netlist="* mixed\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={
            "V1": "c1",  # +1
            "L1": "c2",  # +1
            "S1": "c3",  # +1
            "R1": "c4",  # +1
            "Q1": "c5",  # +3
            "M1": "c6",  # +4
            "XU1": "c7",  # +0
        },
    )
    # 1 (axis) + 2 (non-0 nets) + (1+1+1+1+3+4+0) = 14
    assert _estimate_saved_vector_count(nl) == 14


def test_run_simulation_preflight_order_and_explicit_max_raw_bytes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(memory_module, "get_available_ram_bytes", lambda: 100 * _MIB)

    def _forbid_locate() -> Path:
        raise AssertionError("locate_ngspice must not be called when pre-flight rejects")

    monkeypatch.setattr(runner_module, "locate_ngspice", _forbid_locate)

    # 1. Cancelled simulation must return cancelled rather than insufficient_memory.
    cancel_event = threading.Event()
    cancel_event.set()
    res_cancel = run_simulation(
        _divider_netlist_body(),
        TranAnalysis(stop_time=1.0, points=1_000_000),
        cancel_event=cancel_event,
    )
    assert res_cancel.errors[0].params.get("variant") == "cancelled"

    # 2. Missing AC source must return AC_SOURCE_NOT_FOUND rather than insufficient_memory.
    res_ac = run_simulation(
        _divider_netlist_body(),
        AcAnalysis(
            input_source_id="V_MISSING",
            start_frequency=1.0,
            stop_frequency=1e6,
            points_per_decade=10_000,
        ),
    )
    assert res_ac.errors[0].code == "AC_SOURCE_NOT_FOUND"

    # 3. Dynamic mode (max_raw_bytes=None) rejects huge .tran before locate_ngspice.
    res_preflight = run_simulation(
        _divider_netlist_body(),
        TranAnalysis(stop_time=1.0, points=1_000_000),
    )
    assert len(res_preflight.errors) == 1
    assert res_preflight.errors[0].code == "SIMULATION_FAILED"
    assert res_preflight.errors[0].params["variant"] == "insufficient_memory"
    assert "100 Mio" in res_preflight.errors[0].message

    # 4. Explicit max_raw_bytes skips pre-flight and preserves post-run raw_too_large.
    fake_exe = tmp_path / "ngspice_con.exe"
    raw_bytes = _divider_raw().encode("utf-8")

    class _FakeProc:
        returncode = 0
        stdout = None
        stderr = None

        def communicate(self, timeout: float | None = None) -> tuple[str, str]:
            return "", ""

        def wait(self, timeout: float | None = None) -> int:
            return 0

        def kill(self) -> None:
            pass

    monkeypatch.setattr(
        runner_module.subprocess,
        "Popen",
        lambda cmd, **kwargs: (
            (Path(kwargs["cwd"]) / "output.raw").write_bytes(raw_bytes),
            _FakeProc(),
        )[1],
    )
    res_explicit = run_simulation(
        _divider_netlist_body(),
        TranAnalysis(stop_time=1.0, points=1_000_000),
        ngspice_path=fake_exe,
        max_raw_bytes=10,
    )
    assert len(res_explicit.errors) == 1
    assert res_explicit.errors[0].params == {
        "variant": "raw_too_large",
        "bytes": len(raw_bytes),
        "max_bytes": 10,
    }


def test_run_simulation_allows_over_default_with_enough_ram_and_falls_back_when_unknown(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    raw_bytes = _divider_raw().encode("utf-8")

    class _FakeProc:
        returncode = 0
        stdout = None
        stderr = None

        def communicate(self, timeout: float | None = None) -> tuple[str, str]:
            return "", ""

        def wait(self, timeout: float | None = None) -> int:
            return 0

        def kill(self) -> None:
            pass

    def _fake_popen(cmd: list[str], **kwargs: Any) -> _FakeProc:
        (Path(kwargs["cwd"]) / "output.raw").write_bytes(raw_bytes)
        return _FakeProc()

    monkeypatch.setattr(runner_module.subprocess, "Popen", _fake_popen)

    orig_stat = Path.stat

    def _fake_stat(self: Path, *args: Any, **kwargs: Any) -> Any:
        real = orig_stat(self, *args, **kwargs)
        if self.name == "output.raw":
            return SimpleNamespace(st_size=150 * _MIB, st_mode=real.st_mode)
        return real

    monkeypatch.setattr(Path, "stat", _fake_stat)

    # With 16 GiB RAM available (192 MiB ceiling), 150 MiB (> 128 MiB default) succeeds.
    monkeypatch.setattr(memory_module, "get_available_ram_bytes", lambda: 16 * _GIB)
    res_ok = run_simulation(_divider_netlist_body(), OpAnalysis(), ngspice_path=fake_exe)
    assert res_ok.errors == []
    assert len(res_ok.traces) == 3

    # When RAM measurement returns None, falls back to 128 MiB and rejects 150 MiB.
    monkeypatch.setattr(memory_module, "get_available_ram_bytes", lambda: None)
    res_fallback = run_simulation(_divider_netlist_body(), OpAnalysis(), ngspice_path=fake_exe)
    assert len(res_fallback.errors) == 1
    assert res_fallback.errors[0].code == "SIMULATION_FAILED"
    assert res_fallback.errors[0].params["variant"] == "raw_too_large"
    assert res_fallback.errors[0].params["max_bytes"] == DEFAULT_MAX_RAWFILE_BYTES


def test_noise_temperature_transfer_and_sweep_preserve_ram_context(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    monkeypatch.setattr(memory_module, "get_available_ram_bytes", lambda: 100 * _MIB)

    # 1. Noise pre-flight rejects before ngspice.
    noise_res = run_noise_analysis(
        _divider_netlist_body(),
        NoiseAnalysisConfig(
            output_node="out",
            input_source_id="V1",
            start_frequency=1.0,
            stop_frequency=1e9,
            points_per_decade=100_000,
        ),
        ngspice_path=fake_exe,
    )
    assert len(noise_res.errors) == 1
    assert noise_res.errors[0].params["variant"] == "insufficient_memory"
    assert noise_res.errors[0].params["available_ram_bytes"] == 100 * _MIB

    # 2. Temperature pre-flight rejects before ngspice.
    temp_res = run_temperature_sweep(
        _divider_netlist_body(),
        TempSweepConfig(start_temp=0.0, stop_temp=100.0, step_temp=1e-4),
        ngspice_path=fake_exe,
    )
    assert len(temp_res.errors) == 1
    assert temp_res.errors[0].params["variant"] == "insufficient_memory"
    assert temp_res.errors[0].params["available_ram_bytes"] == 100 * _MIB

    # 3. Sweep pre-flight rejects with step_count and available_ram_bytes.
    sweep_res = run_parameter_sweep(
        _divider_netlist_body(),
        TranAnalysis(stop_time=1.0, points=500_000),
        StepSweepConfig(
            target_kind="component",
            target="R1",
            values=[1000.0, 2000.0, 3000.0, 4000.0],
        ),
        ngspice_path=fake_exe,
    )
    assert len(sweep_res.errors) == 1
    assert sweep_res.errors[0].params["variant"] == "insufficient_memory"
    assert sweep_res.errors[0].params["step_count"] == 4
    assert sweep_res.errors[0].params["available_ram_bytes"] == 100 * _MIB

    # 4. Transfer function post-run raw_too_large preserves available_ram_bytes.
    raw_bytes = _divider_raw().encode("utf-8")

    class _FakeProc:
        returncode = 0
        stdout = None
        stderr = None

        def communicate(self, timeout: float | None = None) -> tuple[str, str]:
            return "", ""

        def wait(self, timeout: float | None = None) -> int:
            return 0

        def kill(self) -> None:
            pass

    monkeypatch.setattr(
        runner_module.subprocess,
        "Popen",
        lambda cmd, **kwargs: (
            (Path(kwargs["cwd"]) / "output.raw").write_bytes(raw_bytes),
            _FakeProc(),
        )[1],
    )
    orig_stat = Path.stat

    def _huge_stat(self: Path, *args: Any, **kwargs: Any) -> Any:
        real = orig_stat(self, *args, **kwargs)
        if self.name == "output.raw":
            return SimpleNamespace(st_size=30 * _MIB, st_mode=real.st_mode)
        return real

    monkeypatch.setattr(Path, "stat", _huge_stat)

    tf_res = run_transfer_function(
        _divider_netlist_body(),
        TransferFunctionConfig(output_node="out", input_source_id="V1"),
        ngspice_path=fake_exe,
    )
    assert len(tf_res.errors) == 1
    assert tf_res.errors[0].params["variant"] == "raw_too_large"
    assert tf_res.errors[0].params["available_ram_bytes"] == 100 * _MIB

    # 5. Sweep raw_too_large (with OpAnalysis -> no pre-flight) fails fast & preserves RAM.
    sweep_post = run_parameter_sweep(
        _divider_netlist_body(),
        OpAnalysis(),
        StepSweepConfig(
            target_kind="component",
            target="R1",
            values=[1000.0, 2000.0],
        ),
        ngspice_path=fake_exe,
    )
    assert len(sweep_post.steps) == 1
    step_err = sweep_post.steps[0].result.errors[0]
    assert step_err.params["variant"] == "raw_too_large"
    assert step_err.params["step_count"] == 2
    assert step_err.params["available_ram_bytes"] == 100 * _MIB
