"""Regression tests for GitHub issue #696 engine security and reliability fixes."""

import ctypes
import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

import pytest

from app.engines import runner as runner_module
from app.engines.runner import _build_ngspice_env, _run_raw_ngspice_job, run_simulation
from app.engines.sweep import StepSweepConfig, run_parameter_sweep
from app.models.netlist import Diagnostic, NetlistResult
from app.models.simulation import OpAnalysis, SimulationProgress, SimulationResult, TranAnalysis


def _divider_netlist() -> NetlistResult:
    return NetlistResult(
        netlist="* divider\nV1 in 0 DC 10\nR1 in out 1k\nR2 out 0 1k\n.op\n.end\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "R2": "c3"},
    )


def _tran_netlist() -> NetlistResult:
    return NetlistResult(
        netlist="* tran\nV1 in 0 DC 5\nR1 in out 1k\nC1 out 0 1u\n.tran 1u 1m\n.end\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )


# ---------------------------------------------------------------------------
# 1. [P0] Sanitized _build_ngspice_env
# ---------------------------------------------------------------------------


def test_build_ngspice_env_strips_spice_vars_and_ignores_host_spice_scripts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner_module._find_spice_scripts_dir.cache_clear()
    try:
        vendor_root = tmp_path / "vendor"
        exe = vendor_root / "bin" / "ngspice_con.exe"
        exe.parent.mkdir(parents=True)
        exe.write_bytes(b"")
        scripts_dir = vendor_root / "share" / "ngspice" / "scripts"
        scripts_dir.mkdir(parents=True)
        (scripts_dir / "spinit").write_text("* spinit\n", encoding="utf-8")

        monkeypatch.setenv("PATH", "/usr/bin")
        monkeypatch.setenv("TEMP", "/tmp")
        monkeypatch.setenv("SPICE_SCRIPTS", "/attacker/scripts")
        monkeypatch.setenv("SPICE_ASCIIRAWFILE", "1")
        monkeypatch.setenv("SPICE_EXEC_DIR", "/attacker/bin")
        monkeypatch.setenv("NGSPICE_CUSTOM_FLAG", "evil")
        monkeypatch.setenv("UNRELATED_SECRET_TOKEN", "supersecret")

        env = _build_ngspice_env(exe)

        assert env["PATH"] == os.environ["PATH"]
        assert env["TEMP"] == os.environ["TEMP"]
        assert env["SPICE_SCRIPTS"] == str(scripts_dir.resolve())
        for forbidden in (
            "SPICE_ASCIIRAWFILE",
            "SPICE_EXEC_DIR",
            "NGSPICE_CUSTOM_FLAG",
            "UNRELATED_SECRET_TOKEN",
        ):
            assert forbidden not in env
        assert not any(k.startswith(("SPICE_", "NGSPICE_")) and k != "SPICE_SCRIPTS" for k in env)

        # When bundled spinit is absent, SPICE_SCRIPTS must NOT leak from host environment.
        bare_exe = tmp_path / "bare" / "ngspice_con.exe"
        bare_exe.parent.mkdir(parents=True)
        bare_exe.write_bytes(b"")
        env_bare = _build_ngspice_env(bare_exe)
        assert "SPICE_SCRIPTS" not in env_bare
    finally:
        runner_module._find_spice_scripts_dir.cache_clear()


# ---------------------------------------------------------------------------
# 2. [P0] TemporaryDirectory ignore_cleanup_errors=True + Windows Job Object
# ---------------------------------------------------------------------------


def test_temporary_directory_ignores_permission_error_on_cleanup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    fake_exe.write_bytes(b"")

    raw_text = (
        "Title: * divider\n"
        "Date: Fri Nov 20 13:03:38  2026\n"
        "Plotname: Operating Point\n"
        "Flags: real\n"
        "No. Variables: 3\n"
        "No. Points: 1\n"
        "Variables:\n"
        "\t0\tv(in)\tvoltage\n"
        "\t1\tv(out)\tvoltage\n"
        "\t2\ti(v1)\tcurrent\n"
        "Values:\n"
        "0\t\t10.0\n"
        "\t5.0\n"
        "\t-0.005\n"
    )

    locked_dirs: list[Path] = []

    def _fake_subprocess(cmd: list[str], **kwargs: Any) -> tuple[int, str, str, str | None]:
        cwd = Path(kwargs["cwd"])
        locked_dirs.append(cwd)
        (cwd / "output.raw").write_text(raw_text, encoding="utf-8")
        (cwd / "locked.tmp").write_text("locked", encoding="utf-8")
        return 0, "", "", None

    monkeypatch.setattr(runner_module, "_run_ngspice_subprocess", _fake_subprocess)

    orig_unlink = os.unlink

    def _permission_error_on_locked(path: Any, *args: Any, **kwargs: Any) -> None:
        if Path(path).name == "locked.tmp":
            raise PermissionError("file in use")
        orig_unlink(path, *args, **kwargs)

    monkeypatch.setattr(os, "unlink", _permission_error_on_locked)

    try:
        res_sim = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)
        assert res_sim.errors == []
        assert len(res_sim.traces) == 3

        raw_bytes, job_errors, _, _ = _run_raw_ngspice_job(
            _divider_netlist().netlist,
            _divider_netlist(),
            timeout=10.0,
            ngspice_path=fake_exe,
            max_raw_bytes=1024 * 1024,
            cancel_event=None,
        )
        assert job_errors == []
        assert raw_bytes is not None
    finally:
        monkeypatch.undo()
        import shutil

        for d in locked_dirs:
            shutil.rmtree(d, ignore_errors=True)


def test_windows_job_object_helper_lifecycle_and_fail_open(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, Any]] = []
    captured_limit_flags: list[int] = []

    def _create_job(security_attrs: Any, name: Any) -> int:
        calls.append(("CreateJobObjectW", (security_attrs, name)))
        return 0xCAFE

    def _set_info(job: int, info_class: int, info_ptr: Any, size: int) -> int:
        calls.append(("SetInformationJobObject", (job, info_class, size)))
        limit_info = ctypes.cast(
            info_ptr, ctypes.POINTER(runner_module._JobObjectExtendedLimitInformation)
        ).contents
        captured_limit_flags.append(int(limit_info.BasicLimitInformation.LimitFlags))
        return 1

    def _assign_proc(job: int, proc_handle: int) -> int:
        calls.append(("AssignProcessToJobObject", (job, proc_handle)))
        return 1

    def _close_handle(handle: int) -> int:
        calls.append(("CloseHandle", handle))
        return 1

    fake_kernel32 = SimpleNamespace(
        CreateJobObjectW=_create_job,
        SetInformationJobObject=_set_info,
        AssignProcessToJobObject=_assign_proc,
        CloseHandle=_close_handle,
    )
    monkeypatch.setattr(runner_module.sys, "platform", "win32")
    monkeypatch.setattr(
        ctypes,
        "WinDLL",
        lambda name, use_last_error=False: fake_kernel32,
        raising=False,
    )

    fake_proc = SimpleNamespace(_handle=0xBEEF, pid=4321)
    with runner_module._windows_job_object(fake_proc):
        assert ("CloseHandle", 0xCAFE) not in calls
        calls.append(("inside_with", None))

    assert captured_limit_flags == [0x2000]
    assert calls == [
        ("CreateJobObjectW", (None, None)),
        (
            "SetInformationJobObject",
            (0xCAFE, 9, ctypes.sizeof(runner_module._JobObjectExtendedLimitInformation)),
        ),
        ("AssignProcessToJobObject", (0xCAFE, 0xBEEF)),
        ("inside_with", None),
        ("CloseHandle", 0xCAFE),
    ]

    # Fail-open when AssignProcessToJobObject refuses assignment (returns 0):
    calls.clear()
    fake_kernel32.AssignProcessToJobObject = lambda j, p: (
        calls.append(("AssignFail", (j, p))),
        0,
    )[1]
    entered = False
    with runner_module._windows_job_object(fake_proc):
        entered = True
    assert entered is True
    assert ("CloseHandle", 0xCAFE) in calls

    # Fail-open when CreateJobObjectW fails (returns 0):
    calls.clear()
    fake_kernel32.CreateJobObjectW = lambda *_: 0
    with runner_module._windows_job_object(fake_proc):
        pass
    assert calls == []

    # Non-Windows skips windll completely:
    monkeypatch.setattr(runner_module.sys, "platform", "linux")
    monkeypatch.delattr(ctypes, "windll", raising=False)
    with runner_module._windows_job_object(fake_proc):
        pass


# ---------------------------------------------------------------------------
# 3. [P1] Live .raw size cap terminates subprocess early
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("with_progress", [False, True])
def test_live_raw_size_cap_terminates_subprocess_early(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, with_progress: bool
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    fake_exe.write_bytes(b"")

    script = (
        "import sys, time\n"
        "from pathlib import Path\n"
        "if sys.argv[1] == '1':\n"
        "    sys.stdout.buffer.write(b'Reference value :  1.00000e-04\\r')\n"
        "    sys.stdout.buffer.flush()\n"
        "Path('output.raw').write_bytes(b'X' * 4096)\n"
        "time.sleep(10)\n"
    )
    real_popen = subprocess.Popen

    def _bloated_popen(cmd: list[str], **kwargs: Any) -> subprocess.Popen[Any]:
        forwarded = {
            k: kwargs[k]
            for k in (
                "cwd",
                "stdin",
                "stdout",
                "stderr",
                "bufsize",
                "text",
                "encoding",
                "errors",
                "env",
                "creationflags",
                "shell",
            )
            if k in kwargs
        }
        return real_popen(
            [sys.executable, "-c", script, "1" if with_progress else "0"], **forwarded
        )

    monkeypatch.setattr(runner_module.subprocess, "Popen", _bloated_popen)

    progress_items: list[SimulationProgress] = []
    t0 = time.monotonic()
    result = run_simulation(
        _tran_netlist(),
        TranAnalysis(stop_time=1e-3),
        timeout=30.0,
        ngspice_path=fake_exe,
        max_raw_bytes=1024,
        on_progress=progress_items.append if with_progress else None,
    )
    elapsed = time.monotonic() - t0

    assert elapsed < 3.0
    assert len(result.errors) == 1
    assert result.errors[0].code == "SIMULATION_FAILED"
    assert result.errors[0].params["variant"] == "raw_too_large"
    assert result.errors[0].params["bytes"] >= 4096
    assert result.errors[0].params["max_bytes"] == 1024


# ---------------------------------------------------------------------------
# 4. [P1] Fail-fast in sweep.py (sequential & parallel)
# ---------------------------------------------------------------------------


def test_run_parameter_sweep_fail_fast_sequential() -> None:
    nl = _divider_netlist()
    cfg = StepSweepConfig(
        target_kind="component",
        target="R1",
        values=(100.0, 200.0, 300.0, 400.0),
    )
    called_vals: list[str] = []

    def _fake_sim(
        step_nl: NetlistResult, analysis: OpAnalysis, **kwargs: object
    ) -> SimulationResult:
        r_line = next(line for line in step_nl.netlist.splitlines() if line.startswith("R1 "))
        val = r_line.split()[3]
        called_vals.append(val)
        if len(called_vals) == 2:
            return SimulationResult(
                analysis="op",
                errors=[Diagnostic(code="SIMULATION_FAILED", message="step error")],
            )
        return SimulationResult(analysis="op")

    with patch("app.engines.sweep.run_simulation", side_effect=_fake_sim):
        res = run_parameter_sweep(nl, OpAnalysis(), cfg)

    assert called_vals == ["100", "200"]
    assert [s.step_index for s in res.steps] == [0, 1]
    assert res.steps[0].result.errors == []
    assert len(res.steps[1].result.errors) == 1
    assert res.errors == []


def test_run_parameter_sweep_fail_fast_parallel_and_preserves_cancel_timeout() -> None:
    nl = _divider_netlist()
    cfg = StepSweepConfig(
        target_kind="component",
        target="R1",
        values=(100.0, 200.0, 300.0, 400.0, 500.0, 600.0),
    )
    started_count = 0
    count_lock = threading.Lock()
    first_failed = threading.Event()

    def _fake_parallel_sim(
        step_nl: NetlistResult, analysis: OpAnalysis, **kwargs: object
    ) -> SimulationResult:
        nonlocal started_count
        r_line = next(line for line in step_nl.netlist.splitlines() if line.startswith("R1 "))
        val = r_line.split()[3]
        with count_lock:
            started_count += 1
        if val == "100":
            first_failed.set()
            return SimulationResult(
                analysis="op",
                errors=[Diagnostic(code="SIMULATION_FAILED", message="boom")],
            )
        # Other initial worker waits briefly so fail-fast cancels queued steps before they start.
        first_failed.wait(timeout=1.0)
        time.sleep(0.05)
        return SimulationResult(analysis="op")

    with patch("app.engines.sweep.run_simulation", side_effect=_fake_parallel_sim):
        res = run_parameter_sweep(nl, OpAnalysis(), cfg, max_workers=2)

    assert started_count < len(cfg.values)
    assert any(s.step_index == 0 and s.result.errors for s in res.steps)
    assert res.errors == []

    # Preserve sweep_timeout diagnostic when a step fails with SIMULATION_TIMEOUT.
    def _timeout_sim(
        step_nl: NetlistResult, analysis: OpAnalysis, **kwargs: object
    ) -> SimulationResult:
        return SimulationResult(
            analysis="op",
            errors=[Diagnostic(code="SIMULATION_TIMEOUT", message="timeout")],
        )

    with patch("app.engines.sweep.run_simulation", side_effect=_timeout_sim) as mock_to:
        res_to = run_parameter_sweep(nl, OpAnalysis(), cfg, timeout=1.0, max_workers=2)
    assert mock_to.call_count <= 2
    assert res_to.errors
    assert res_to.errors[0].code == "SIMULATION_TIMEOUT"

    # Preserve cancelled diagnostic when cancel_event is set during parallel sweep.
    cancel_ev = threading.Event()

    def _cancel_sim(
        step_nl: NetlistResult, analysis: OpAnalysis, **kwargs: object
    ) -> SimulationResult:
        cancel_ev.set()
        return SimulationResult(
            analysis="op",
            errors=[
                Diagnostic(
                    code="SIMULATION_FAILED",
                    message="annulé",
                    params={"variant": "cancelled"},
                )
            ],
        )

    with patch("app.engines.sweep.run_simulation", side_effect=_cancel_sim):
        res_cancel = run_parameter_sweep(
            nl, OpAnalysis(), cfg, cancel_event=cancel_ev, max_workers=2
        )
    assert res_cancel.errors
    assert res_cancel.errors[0].params == {"variant": "cancelled"}
