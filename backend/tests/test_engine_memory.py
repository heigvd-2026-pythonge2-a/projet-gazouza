"""Unit tests for RAM-based dynamic simulation result size limits."""

import ctypes
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from app.engines import memory as memory_module
from app.engines import runner as runner_module
from app.engines.memory import (
    DEFAULT_MAX_RAWFILE_BYTES,
    MAX_RAWFILE_CEILING_BYTES,
    MIN_RAWFILE_BYTES,
    RAM_TO_RAW_FACTOR,
    build_raw_too_large_diagnostic,
    compute_max_raw_bytes,
    estimate_rawfile_bytes,
    format_byte_size,
    get_available_ram_bytes,
    resolve_max_raw_bytes,
)
from app.engines.runner import run_simulation
from app.models.netlist import NetlistResult
from app.models.simulation import AcAnalysis, DcAnalysis, OpAnalysis, TranAnalysis

_GIB = 1024 * 1024 * 1024
_MIB = 1024 * 1024


def _divider_netlist() -> NetlistResult:
    return NetlistResult(
        netlist="* divider\nV1 in 0 DC 5\nR1 in out 1k\nR2 out 0 1k\n.op\n.end\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "R2": "c3"},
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

    def _missing_file(_self: Path, **_kw: Any) -> str:
        raise OSError("missing /proc/meminfo")

    monkeypatch.setattr(Path, "read_text", _missing_file)
    assert get_available_ram_bytes() is None


def test_get_available_ram_bytes_posix_and_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "darwin")

    def _fake_sysconf(name: str) -> int:
        if name == "SC_AVPHYS_PAGES":
            return 1000
        if name == "SC_PAGE_SIZE":
            return 4096
        raise ValueError(name)

    monkeypatch.setattr(os, "sysconf", _fake_sysconf, raising=False)
    assert get_available_ram_bytes() == 4_096_000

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

    # 16 GiB RAM allows ~1.6 GiB (> 200 MiB).
    limit_16g = compute_max_raw_bytes(16 * _GIB)
    assert limit_16g == (16 * _GIB) // RAM_TO_RAW_FACTOR
    assert limit_16g > DEFAULT_MAX_RAWFILE_BYTES

    # 64 GiB RAM is capped at MAX_RAWFILE_CEILING_BYTES (4 GiB).
    assert compute_max_raw_bytes(64 * _GIB) == MAX_RAWFILE_CEILING_BYTES


def test_resolve_max_raw_bytes(monkeypatch: pytest.MonkeyPatch) -> None:
    assert resolve_max_raw_bytes(12345) == (12345, None)
    monkeypatch.setattr(memory_module, "get_available_ram_bytes", lambda: 16 * _GIB)
    limit, avail = resolve_max_raw_bytes(None)
    assert avail == 16 * _GIB
    assert limit == (16 * _GIB) // RAM_TO_RAW_FACTOR


def test_estimate_rawfile_bytes() -> None:
    assert estimate_rawfile_bytes(OpAnalysis(), 5) is None
    assert estimate_rawfile_bytes(TranAnalysis(stop_time=1e-3), 4) == 1001 * 4 * 8
    assert estimate_rawfile_bytes(TranAnalysis(stop_time=1e-3, points=5000), 4) == 5001 * 4 * 8
    assert estimate_rawfile_bytes(TranAnalysis(stop_time=1e-3, max_step=1e-6), 4) == 1001 * 4 * 8
    assert (
        estimate_rawfile_bytes(TranAnalysis(stop_time=1e-3, points=500, max_step=1e-7), 4)
        == 10001 * 4 * 8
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

    dc_est = estimate_rawfile_bytes(DcAnalysis(source_id="V1", start=0.0, stop=5.0, step=0.5), 3)
    assert dc_est == 11 * 3 * 8


def test_format_byte_size_and_diagnostics() -> None:
    assert format_byte_size(512) == "512 o"
    assert format_byte_size(1536) == "1,5 Ko"
    assert format_byte_size(200 * _MIB) == "200 Mo"
    assert format_byte_size(2 * _GIB) == "2 Go"

    diag_est = build_raw_too_large_diagnostic(300 * _MIB, 200 * _MIB, 2 * _GIB, estimated=True)
    assert diag_est.params["variant"] == "insufficient_memory"
    assert "300 Mo" in diag_est.message
    assert "2 Go" in diag_est.message

    diag_est_no_ram = build_raw_too_large_diagnostic(300 * _MIB, 200 * _MIB, None, estimated=True)
    assert diag_est_no_ram.params["variant"] == "insufficient_memory"
    assert "200 Mo" in diag_est_no_ram.message

    diag_ram = build_raw_too_large_diagnostic(250 * _MIB, 200 * _MIB, 2 * _GIB)
    assert diag_ram.params["variant"] == "raw_too_large"
    assert diag_ram.params["available_ram_bytes"] == 2 * _GIB
    assert "250 Mo" in diag_ram.message

    diag_explicit = build_raw_too_large_diagnostic(250, 200, None)
    assert diag_explicit.params == {"variant": "raw_too_large", "bytes": 250, "max_bytes": 200}


def test_run_simulation_preflight_refuses_when_ram_insufficient(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(memory_module, "get_available_ram_bytes", lambda: 100 * _MIB)

    def _forbid_locate() -> Path:
        raise AssertionError("locate_ngspice must not be called when pre-flight rejects")

    monkeypatch.setattr(runner_module, "locate_ngspice", _forbid_locate)
    res = run_simulation(
        _divider_netlist(),
        TranAnalysis(stop_time=1.0, points=1_000_000),
    )
    assert len(res.errors) == 1
    assert res.errors[0].code == "SIMULATION_FAILED"
    assert res.errors[0].params["variant"] == "insufficient_memory"
    assert "100 Mo" in res.errors[0].message


def test_run_simulation_allows_over_200mib_with_enough_ram_and_falls_back_when_unknown(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    raw_bytes = _divider_raw().encode("utf-8")

    class _FakeProc:
        returncode = 0

        def communicate(self, timeout: float | None = None) -> tuple[str, str]:
            return "", ""

    def _fake_popen(cmd: list[str], **kwargs: Any) -> _FakeProc:
        (Path(kwargs["cwd"]) / "output.raw").write_bytes(raw_bytes)
        return _FakeProc()

    monkeypatch.setattr(runner_module.subprocess, "Popen", _fake_popen)

    orig_stat = Path.stat

    def _fake_stat(self: Path, *args: Any, **kwargs: Any) -> Any:
        real = orig_stat(self, *args, **kwargs)
        if self.name == "output.raw":
            return SimpleNamespace(st_size=250 * _MIB, st_mode=real.st_mode)
        return real

    monkeypatch.setattr(Path, "stat", _fake_stat)

    # With 16 GiB RAM available (~1.6 GiB limit), 250 MiB succeeds.
    monkeypatch.setattr(memory_module, "get_available_ram_bytes", lambda: 16 * _GIB)
    res_ok = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)
    assert res_ok.errors == []
    assert len(res_ok.traces) == 3

    # When RAM measurement returns None, falls back to 200 MiB and rejects 250 MiB.
    monkeypatch.setattr(memory_module, "get_available_ram_bytes", lambda: None)
    res_fallback = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)
    assert len(res_fallback.errors) == 1
    assert res_fallback.errors[0].code == "SIMULATION_FAILED"
    assert res_fallback.errors[0].params["variant"] == "raw_too_large"
    assert res_fallback.errors[0].params["max_bytes"] == DEFAULT_MAX_RAWFILE_BYTES
