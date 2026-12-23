"""Unit and ngspice integration tests for backend.app.engines.runner."""

import contextlib
import json
import math
import os
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from pydantic import TypeAdapter

from app.engines import (
    DEFAULT_TIMEOUT_SECONDS,
    MAX_NETLIST_BYTES,
    MAX_RAWFILE_BYTES,
    NgspiceNotFoundError,
    UnsafeNetlistError,
    prepare_netlist,
    run_simulation,
    validate_netlist_safety,
)
from app.engines import runner as runner_module
from app.models.netlist import (
    ComponentTarget,
    Diagnostic,
    NetlistResult,
    NetTarget,
    WireTarget,
)
from app.models.simulation import (
    AcAnalysis,
    Analysis,
    DcAnalysis,
    OpAnalysis,
    SimulationProgress,
    SimulationResult,
    TranAnalysis,
)
from app.netlist.library import load_library

FIXTURES_DIR = Path(__file__).resolve().parents[2] / "shared" / "fixtures"


def _patch_popen_from_run(
    monkeypatch: pytest.MonkeyPatch,
    fake_run: Callable[..., SimpleNamespace],
) -> None:
    """Adapt a legacy subprocess.run-style mock callable onto subprocess.Popen."""

    class _FakePopen:
        def __init__(self, cmd: list[str], **kwargs: Any) -> None:
            self.cmd = cmd
            self.kwargs = kwargs
            self.returncode = 0
            self._killed = False
            self._ran = False
            self._timed_out = False
            self._r_out, self._w_out = os.pipe()
            self._r_err, self._w_err = os.pipe()
            self.stdout = os.fdopen(self._r_out, "rb")
            self.stderr = os.fdopen(self._r_err, "rb")

        def _close_write_pipes(self) -> None:
            for fd_attr in ("_w_out", "_w_err"):
                fd = getattr(self, fd_attr, None)
                if fd is not None:
                    setattr(self, fd_attr, None)
                    with contextlib.suppress(OSError):
                        os.close(fd)

        def _invoke_once(self, timeout: float | None) -> None:
            if self._ran:
                return
            self._ran = True
            try:
                res = fake_run(self.cmd, **{**self.kwargs, "timeout": timeout})
            except subprocess.TimeoutExpired:
                self._timed_out = True
                self._close_write_pipes()
                raise
            except Exception:
                self._close_write_pipes()
                raise
            self.returncode = int(res.returncode)
            stdout_bytes = str(res.stdout).encode("utf-8")
            stderr_bytes = str(res.stderr).encode("utf-8")
            if self._w_out is not None and stdout_bytes:
                os.write(self._w_out, stdout_bytes)
            if self._w_err is not None and stderr_bytes:
                os.write(self._w_err, stderr_bytes)
            self._close_write_pipes()

        def communicate(self, timeout: float | None = None) -> tuple[str, str]:
            if self._killed:
                self._close_write_pipes()
                return "", ""
            res = fake_run(self.cmd, **{**self.kwargs, "timeout": timeout})
            self.returncode = int(res.returncode)
            self._close_write_pipes()
            return str(res.stdout), str(res.stderr)

        def kill(self) -> None:
            self._killed = True
            self._close_write_pipes()

        def wait(self, timeout: float | None = None) -> int:
            if self._killed:
                self._close_write_pipes()
                return self.returncode
            self._invoke_once(timeout)
            if self._timed_out:
                if timeout is not None and timeout > 0:
                    time.sleep(timeout)
                raise subprocess.TimeoutExpired(cmd=self.cmd, timeout=timeout or 0.0)
            return self.returncode

    monkeypatch.setattr(runner_module.subprocess, "Popen", _FakePopen)


def _has_ngspice() -> bool:
    try:
        from app.engines import locate_ngspice

        locate_ngspice()
    except NgspiceNotFoundError:
        return False
    return True


def _divider_netlist() -> NetlistResult:
    return NetlistResult(
        netlist="* divider_op\nV1 in 0 DC 10\nR1 in out 1k\nR2 out 0 1k\n.op\n.end\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3", "w4"]},
        components={"V1": "c1", "R1": "c2", "R2": "c3"},
    )


def _divider_raw() -> str:
    return (
        "Title: * divider_op\n"
        "Date: Fri Nov 20 13:03:38  2026\n"
        "Plotname: Operating Point\n"
        "Flags: real\n"
        "No. Variables: 5\n"
        "No. Points: 1\n"
        "Variables:\n"
        "\t0\tv(in)\tvoltage\n"
        "\t1\tv(out)\tvoltage\n"
        "\t2\ti(v1)\tcurrent\n"
        "\t3\ti(@r1[i])\tcurrent\n"
        "\t4\ti(@r2[i])\tcurrent\n"
        "Values:\n"
        "0\t\t10.0\n"
        "\t5.0\n"
        "\t-0.005\n"
        "\t0.005\n"
        "\t0.005\n"
    )


def test_returns_early_when_netlist_has_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    def _fail_locate() -> Path:
        raise AssertionError("locate_ngspice must not be called")

    monkeypatch.setattr(runner_module, "locate_ngspice", _fail_locate)
    netlist_result = NetlistResult(
        netlist="* broken\nV1 in 0 DC 10\n.op\n.end\n",
        errors=[Diagnostic(code="NO_GROUND", message="Le circuit n'a pas de masse.")],
        warnings=[
            Diagnostic(
                code="MILLI_SUFFIX",
                message="Avertissement test.",
                targets=[ComponentTarget(comp="c1")],
            )
        ],
    )

    result = run_simulation(netlist_result, OpAnalysis())

    assert result.analysis == "op"
    assert result.traces == []
    assert result.axis is None
    assert result.errors == netlist_result.errors
    assert result.warnings == netlist_result.warnings

    empty_with_errors = NetlistResult(
        netlist="",
        errors=[Diagnostic(code="NO_GROUND", message="Le circuit n'a pas de masse.")],
        warnings=netlist_result.warnings,
    )
    empty_result = run_simulation(empty_with_errors, OpAnalysis())
    assert empty_result.errors == empty_with_errors.errors
    assert empty_result.warnings == empty_with_errors.warnings


def test_blank_netlist_without_errors_returns_simulation_failed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _fail_locate() -> Path:
        raise AssertionError("locate_ngspice must not be called")

    monkeypatch.setattr(runner_module, "locate_ngspice", _fail_locate)
    netlist_result = NetlistResult(
        netlist="   \n\t  \n",
        warnings=[
            Diagnostic(
                code="WIRE_DANGLING",
                message="Attention.",
                targets=[WireTarget(wire="w1")],
            )
        ],
    )

    result = run_simulation(netlist_result, TranAnalysis(stop_time=1e-3))

    assert result.analysis == "tran"
    assert len(result.errors) == 1
    assert result.errors[0].code == "SIMULATION_FAILED"
    assert result.errors[0].targets == []
    assert "vide" in result.errors[0].message.lower()
    assert result.warnings == netlist_result.warnings
    assert result.traces == []


def test_unsupported_analysis_returns_french_diagnostic() -> None:
    analysis = cast(Analysis, SimpleNamespace(kind="op"))
    result = run_simulation(_divider_netlist(), analysis)

    assert result.analysis == analysis.kind
    assert len(result.errors) == 1
    assert result.errors[0].code == "SIMULATION_FAILED"
    assert result.errors[0].targets == []
    assert analysis.kind in result.errors[0].message
    assert result.traces == []


def test_invalid_timeout_returns_french_diagnostic() -> None:
    result = run_simulation(_divider_netlist(), OpAnalysis(), timeout=0.0)

    assert len(result.errors) == 1
    assert result.errors[0].code == "SIMULATION_FAILED"
    assert result.errors[0].targets == []
    assert "délai" in result.errors[0].message.lower()


def test_prepare_netlist_preserves_directives_title_and_appends_save_and_end() -> None:
    op_netlist = NetlistResult(
        netlist=(
            "Custom Title Line\r\n* comment .tran\r\nV1 in 0 DC 10\r\nR1 in out 1k\r\n.op\r\n\r\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "L1": "c2", "R1": "c3"},
    )

    prepared_op = prepare_netlist(op_netlist)

    assert "\r" not in prepared_op
    assert prepared_op.splitlines() == [
        "Custom Title Line",
        "* comment .tran",
        "V1 in 0 DC 10",
        "R1 in out 1k",
        ".op",
        ".save v(in) v(out) i(v1) i(l1) @r1[i]",
        ".end",
    ]

    tran_netlist = NetlistResult(
        netlist=(
            ".op\n"
            "* first line above is SPICE title and stays untouched\n"
            "V1 in 0 PULSE(0 5 0 1n 1n 10m 20m)\n"
            "R1 in out 1k\n"
            "C1 out 0 1u\n"
            ".tran 10u 5m 0 10u\n"
            ".end\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3", "w4"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )

    prepared_tran = prepare_netlist(tran_netlist)
    assert prepared_tran.splitlines() == [
        ".op",
        "* first line above is SPICE title and stays untouched",
        "V1 in 0 PULSE(0 5 0 1n 1n 10m 20m)",
        "R1 in out 1k",
        "C1 out 0 1u",
        ".tran 10u 5m 0 10u",
        ".save v(in) v(out) i(v1) @r1[i] @c1[i]",
        ".end",
    ]


def test_prepare_netlist_deduplicates_existing_save_and_is_idempotent() -> None:
    netlist_result = NetlistResult(
        netlist="* test\n\nV1 in 0 DC 5\nR1 in out 1k\nR2 out 0 1k\n"
        ".tran 10u 5m 0 10u\n.save ALL\n+ @R1[i]\n.end\n* trailing ignored\n",
        components={"V1": "c1", "R1": "c2", "r1": "c2", "R2": "c3"},
    )

    prepared = prepare_netlist(netlist_result)

    assert prepared.splitlines() == [
        "* test",
        "",
        "V1 in 0 DC 5",
        "R1 in out 1k",
        "R2 out 0 1k",
        ".tran 10u 5m 0 10u",
        ".save ALL",
        "+ @R1[i]",
        ".save @r2[i]",
        ".end",
    ]

    # Calling prepare_netlist a second time is idempotent for .save tokens.
    re_prepared = prepare_netlist(
        NetlistResult(netlist=prepared, components=netlist_result.components)
    )
    assert re_prepared == prepared


def test_prepare_netlist_wraps_long_save_lines_and_rejects_empty_netlist() -> None:
    components = {f"R{i}": f"c{i}" for i in range(1, 13)}
    netlist_result = NetlistResult(
        netlist="* many\nV1 n0 0 DC 1\n.tran 1u 1m\n.end\n",
        components=components,
    )
    prepared = prepare_netlist(netlist_result)
    lines = prepared.splitlines()
    assert ".tran 1u 1m" in lines
    assert ".save all @r1[i] @r2[i] @r3[i] @r4[i] @r5[i] @r6[i] @r7[i] @r8[i] @r9[i]" in lines
    assert "+ @r10[i] @r11[i] @r12[i]" in lines

    with pytest.raises(ValueError, match="empty netlist"):
        prepare_netlist(NetlistResult(netlist=""))
    with pytest.raises(ValueError, match="empty netlist"):
        prepare_netlist(NetlistResult(netlist="  \n\t  "))


def test_prepare_netlist_save_tokens_for_diodes_and_current_sources() -> None:
    netlist_result = NetlistResult(
        netlist=(
            "* diode and current source\n"
            "V1 in 0 DC 5\n"
            "R1 in out 1k\n"
            "D1 out 0 DMOD\n"
            "I1 0 out DC 1m\n"
            "L1 out 0 1m\n"
            ".model DMOD D\n"
            ".dc V1 0 5 1\n"
            ".end\n"
        ),
        components={"V1": "c1", "R1": "c2", "D1": "c3", "I1": "c4", "L1": "c5"},
    )

    prepared = prepare_netlist(netlist_result)
    assert ".save all @r1[i] @d1[id] @i1[current]" in prepared.splitlines()

    # Existing @d1[id] and @i1[current] tokens are deduplicated cleanly.
    re_prepared = prepare_netlist(
        NetlistResult(netlist=prepared, components=netlist_result.components)
    )
    assert re_prepared == prepared

    # Multi-terminal devices (Q*, M*, X*) must NOT request @comp[i] (ngspice emits 0.0).
    mixed_netlist = NetlistResult(
        netlist=(
            "* mixed devices\n"
            "V1 in 0 DC 5\n"
            "R1 in out 1k\n"
            "C1 out 0 1u\n"
            "D1 out 0 DMOD\n"
            "I1 0 out DC 1m\n"
            "Q1 out in 0 QMOD\n"
            "M1 out in 0 0 MMOD\n"
            "X1 in 0 out OA\n"
            ".model DMOD D\n"
            ".model QMOD NPN\n"
            ".model MMOD NMOS\n"
            ".op\n"
            ".end\n"
        ),
        components={
            "V1": "c1",
            "R1": "c2",
            "C1": "c3",
            "D1": "c4",
            "I1": "c5",
            "Q1": "c6",
            "M1": "c7",
            "X1": "c8",
        },
    )
    prepared_mixed = prepare_netlist(mixed_netlist)
    mixed_save_tokens = [
        tok
        for line in prepared_mixed.splitlines()
        if line.startswith((".save", "+ "))
        for tok in line.split()[1:]
    ]
    assert mixed_save_tokens == [
        "all",
        "@r1[i]",
        "@c1[i]",
        "@d1[id]",
        "@i1[current]",
        "@q1[ic]",
        "@q1[ib]",
        "@q1[ie]",
        "@m1[id]",
        "@m1[ig]",
        "@m1[is]",
        "@m1[ib]",
    ]
    for ignored_prefix in ("@q1[i]", "@m1[i]", "@x1[i]"):
        assert ignored_prefix not in prepared_mixed


def test_run_simulation_dc_missing_source_returns_diagnostic_without_ngspice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _fail_call(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("ngspice must not be located or run when source_id is missing")

    monkeypatch.setattr(runner_module, "locate_ngspice", _fail_call)
    _patch_popen_from_run(monkeypatch, _fail_call)

    warning = Diagnostic(code="MILLI_SUFFIX", message="Avertissement test.")
    netlist_result = _divider_netlist().model_copy(update={"warnings": [warning]})
    result = run_simulation(
        netlist_result,
        DcAnalysis(source_id="missing_source", start=0.0, stop=10.0, step=1.0),
    )

    assert result.analysis == "dc"
    assert result.axis is None
    assert result.traces == []
    assert result.errors == [
        Diagnostic(
            code="DC_SOURCE_NOT_FOUND",
            message="La source balayée de l'analyse DC est introuvable dans la netlist.",
            targets=[],
            params={"variant": "not_in_netlist"},
        )
    ]
    assert result.warnings == [warning]


def test_run_simulation_dc_mocked_voltage_and_current_sweeps(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    fake_exe.write_bytes(b"")

    dc_raw = (
        "Title: * dc_v\n"
        "Plotname: DC transfer characteristic\n"
        "Flags: real\n"
        "No. Variables: 4\n"
        "No. Points: 3\n"
        "Variables:\n"
        "\t0\tv(v-sweep)\tvoltage\n"
        "\t1\tv(out)\tvoltage\n"
        "\t2\ti(v1)\tcurrent\n"
        "\t3\ti(@d1[id])\tcurrent\n"
        "Values:\n"
        "0\t0.0\t0.0\t0.0\t0.0\n"
        "1\t1.0\t0.6\t-0.0004\t0.0004\n"
        "2\t2.0\t0.65\t-0.00135\t0.00135\n"
    )

    def _fake_run(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        (Path(kwargs["cwd"]) / "output.raw").write_text(dc_raw, encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    _patch_popen_from_run(monkeypatch, _fake_run)

    netlist_v = NetlistResult(
        netlist="* dc diode\nV1 in 0 DC 2\nR1 in out 1k\nD1 out 0 DMOD\n.dc V1 0 2 1\n.end\n",
        nets={"out": ["w1"], "0": ["w2"]},
        components={"V1": "c1", "D1": "c2"},
    )
    res_v = run_simulation(
        netlist_v,
        DcAnalysis(source_id="c1", start=0.0, stop=2.0, step=1.0),
        ngspice_path=fake_exe,
    )

    assert res_v.errors == []
    assert res_v.axis is not None
    assert res_v.axis.name == "V1"
    assert res_v.axis.unit == "V"
    assert res_v.axis.values == [0.0, 1.0, 2.0]
    assert [t.name for t in res_v.traces] == ["v(out)", "i(V1)", "i(D1)"]

    current_raw = (
        "Title: * dc_i\n"
        "Plotname: DC transfer characteristic\n"
        "Flags: real\n"
        "No. Variables: 3\n"
        "No. Points: 2\n"
        "Variables:\n"
        "\t0\ti(i-sweep)\tcurrent\n"
        "\t1\tv(out)\tvoltage\n"
        "\t2\ti(@i1[c])\tcurrent\n"
        "Values:\n"
        "0\t0.0\t0.0\t0.0\n"
        "1\t0.005\t5.0\t0.005\n"
    )

    def _fake_run_i(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        (Path(kwargs["cwd"]) / "output.raw").write_text(current_raw, encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    _patch_popen_from_run(monkeypatch, _fake_run_i)
    netlist_i = NetlistResult(
        netlist="* dc_i\nI1 0 out DC 1m\nR1 out 0 1k\n.dc I1 0 5m 5m\n.end\n",
        nets={"out": ["w1"], "0": ["w2"]},
        components={"I1": "c1"},
    )
    res_i = run_simulation(
        netlist_i,
        DcAnalysis(source_id="c1", start=0.0, stop=5e-3, step=5e-3),
        ngspice_path=fake_exe,
    )
    assert res_i.errors == []
    assert res_i.axis is not None
    assert res_i.axis.name == "I1"
    assert res_i.axis.unit == "A"
    assert res_i.axis.values == [0.0, 0.005]


def test_missing_ngspice_binary_returns_french_diagnostic(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _raise_not_found() -> Path:
        raise NgspiceNotFoundError("not found")

    monkeypatch.setattr(runner_module, "locate_ngspice", _raise_not_found)

    result = run_simulation(_divider_netlist(), OpAnalysis())

    assert result.analysis == "op"
    assert result.traces == []
    assert len(result.errors) == 1
    assert result.errors[0].code == "SIMULATION_FAILED"
    assert result.errors[0].targets == []
    assert "introuvable" in result.errors[0].message.lower()


def test_successful_run_executes_in_isolated_tempdir_with_create_no_window(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    fake_exe.write_bytes(b"")
    recorded: dict[str, Any] = {}

    def _fake_run(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        cwd = Path(kwargs["cwd"])
        recorded["cmd"] = cmd
        recorded["cwd"] = cwd
        recorded["stdin"] = kwargs["stdin"]
        recorded["env"] = kwargs["env"]
        recorded["timeout"] = kwargs["timeout"]
        recorded["creationflags"] = kwargs["creationflags"]
        recorded["shell"] = kwargs["shell"]
        recorded["circuit_text"] = (cwd / "circuit.cir").read_text(encoding="utf-8")
        (cwd / "output.raw").write_text(_divider_raw(), encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    _patch_popen_from_run(monkeypatch, _fake_run)
    real_run_sub = runner_module._run_ngspice_subprocess
    recorded_sub_timeouts: list[float] = []

    def _spy_run_sub(*args: Any, **kwargs: Any) -> tuple[int, str, str, str | None]:
        recorded_sub_timeouts.append(kwargs["timeout"])
        return real_run_sub(*args, **kwargs)

    monkeypatch.setattr(runner_module, "_run_ngspice_subprocess", _spy_run_sub)
    monkeypatch.setattr(runner_module.sys, "platform", "win32")
    monkeypatch.setattr(runner_module.subprocess, "CREATE_NO_WINDOW", 0x08000000, raising=False)

    netlist_result = NetlistResult(
        netlist=_divider_netlist().netlist,
        nets=_divider_netlist().nets,
        components=_divider_netlist().components,
        warnings=[
            Diagnostic(
                code="WIRE_DANGLING",
                message="Avertissement préexistant.",
                targets=[WireTarget(wire="w1")],
            )
        ],
    )

    result = run_simulation(netlist_result, OpAnalysis(), ngspice_path=fake_exe)

    assert result.errors == []
    assert result.warnings == netlist_result.warnings
    assert [t.name for t in result.traces] == ["v(in)", "v(out)", "i(V1)", "i(R1)", "i(R2)"]
    assert recorded["cmd"] == [
        str(fake_exe),
        "-n",
        "-D",
        "num_threads=1",
        "-b",
        "circuit.cir",
        "-r",
        "output.raw",
    ]
    assert recorded["stdin"] is subprocess.DEVNULL
    assert DEFAULT_TIMEOUT_SECONDS == 3600.0
    assert recorded_sub_timeouts == [pytest.approx(DEFAULT_TIMEOUT_SECONDS, abs=1.0)]
    assert 0.0 < recorded["timeout"] <= 0.2
    assert "SPICE_ASCIIRAWFILE" not in recorded["env"]
    assert recorded["creationflags"] == 0x08000000
    assert recorded["shell"] is False
    assert ".save v(in) v(out) i(v1) @r1[i] @r2[i]" in recorded["circuit_text"]
    assert not recorded["cwd"].exists()


def test_non_windows_platform_sets_creationflags_zero(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice"
    fake_exe.write_bytes(b"")
    monkeypatch.setattr(runner_module, "locate_ngspice", lambda: fake_exe)
    monkeypatch.setattr(runner_module.sys, "platform", "linux")
    recorded_flags: list[int] = []

    def _fake_run(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        recorded_flags.append(kwargs["creationflags"])
        (Path(kwargs["cwd"]) / "output.raw").write_text(_divider_raw(), encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    _patch_popen_from_run(monkeypatch, _fake_run)

    result = run_simulation(_divider_netlist(), OpAnalysis())
    assert result.errors == []
    assert recorded_flags == [0]


def test_timeout_returns_french_diagnostic_and_cleans_tempdir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    fake_exe.write_bytes(b"")
    seen_cwds: list[Path] = []

    def _timeout_run(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        seen_cwds.append(Path(kwargs["cwd"]))
        raise subprocess.TimeoutExpired(cmd=cmd, timeout=kwargs["timeout"])

    _patch_popen_from_run(monkeypatch, _timeout_run)

    result = run_simulation(_divider_netlist(), OpAnalysis(), timeout=1.5, ngspice_path=fake_exe)

    assert result.traces == []
    assert len(result.errors) == 1
    assert result.errors[0].code == "SIMULATION_TIMEOUT"
    assert result.errors[0].targets == []
    assert "1.5 s" in result.errors[0].message
    assert "dépassé" in result.errors[0].message.lower()
    assert len(seen_cwds) == 1
    assert not seen_cwds[0].exists()


def test_subprocess_oserror_returns_french_diagnostic(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"

    def _oserror_run(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        raise OSError("permission denied")

    _patch_popen_from_run(monkeypatch, _oserror_run)

    result = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)

    assert len(result.errors) == 1
    assert result.errors[0].code == "SIMULATION_FAILED"
    assert result.errors[0].targets == []
    assert "permission denied" in result.errors[0].message


@pytest.mark.parametrize(
    ("stdout", "stderr", "expected_code", "expected_substr", "expected_targets"),
    [
        (
            "",
            "Warning: singular matrix:  check node v1#branch\n"
            "Error: Transient op failed, timestep too small\n",
            "VOLTAGE_SOURCE_LOOP",
            "boucle",
            [ComponentTarget(comp="c1")],
        ),
        (
            "v2#branch  0  5 *",
            "Error: Voltage source/inductor loop detected\n",
            "VOLTAGE_SOURCE_LOOP",
            "boucle",
            [],
        ),
        (
            "",
            "Error: zero-resistance loop detected\n",
            "VOLTAGE_SOURCE_LOOP",
            "boucle",
            [],
        ),
        (
            "",
            "Warning: singular matrix:  check node out\n",
            "SINGULAR_MATRIX",
            "matrice singulière",
            [NetTarget(net="out")],
        ),
        (
            "",
            "Warning: singular matrix:  check node n_unknown\n",
            "SINGULAR_MATRIX",
            "n_unknown",
            [],
        ),
        (
            "",
            "Error: No DC path to ground\n",
            "SINGULAR_MATRIX",
            "matrice singulière",
            [],
        ),
        (
            "",
            "doAnalyses: TRAN:  Timestep too small; trouble with r-instance r1 at node out\n",
            "NO_CONVERGENCE",
            "convergé",
            [ComponentTarget(comp="c2")],
        ),
        (
            "",
            "Error: timestep too small\n",
            "NO_CONVERGENCE",
            "convergé",
            [],
        ),
        (
            "",
            "Error on line 2 or its substitute:\n"
            "  r1 in out bad_val\n  unknown parameter (bad_val)\n",
            "SIMULATION_FAILED",
            "unknown parameter (bad_val)",
            [],
        ),
        (
            "",
            "Error on line 2 or its substitute:\n\nSimulation interrupted due to error!\n",
            "SIMULATION_FAILED",
            "error on line 2 or its substitute",
            [],
        ),
        (
            "",
            "Error on line 2 or its substitute:\n  Simulation interrupted due to error!\n",
            "SIMULATION_FAILED",
            "error on line 2 or its substitute",
            [],
        ),
        (
            "some fatal stdout detail",
            "Simulation interrupted due to error!\n",
            "SIMULATION_FAILED",
            "some fatal stdout detail",
            [],
        ),
        (
            "trailing note line",
            "",
            "SIMULATION_FAILED",
            "trailing note line",
            [],
        ),
        (
            "",
            "",
            "SIMULATION_FAILED",
            "code 2",
            [],
        ),
    ],
)
def test_nonzero_exit_error_diagnostics(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    stdout: str,
    stderr: str,
    expected_code: str,
    expected_substr: str,
    expected_targets: list[Any],
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    _patch_popen_from_run(
        monkeypatch,
        lambda cmd, **kwargs: SimpleNamespace(returncode=2, stdout=stdout, stderr=stderr),
    )

    result = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)

    assert len(result.errors) == 1
    diag = result.errors[0]
    assert diag.code == expected_code
    assert expected_substr.lower() in diag.message.lower()
    assert diag.targets == expected_targets


def test_voltage_source_loop_finds_loop_components_and_handles_disconnected_loops(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"

    # Parallel V1 + V2 loop with unrelated V3 on another branch: only V1 and V2 are targeted.
    multi_source = NetlistResult(
        netlist=(
            "* loop + unrelated V3\n"
            "V1 in 0 DC 10\n"
            "V2 in 0 DC 5\n"
            "V3 other 0 DC 3\n"
            "R3 other 0 1k\n"
            ".op\n.end\n"
        ),
        nets={"in": ["w1"], "other": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "V2": "c2", "V3": "c3", "R3": "c4"},
    )
    _patch_popen_from_run(
        monkeypatch,
        lambda cmd, **kwargs: SimpleNamespace(
            returncode=1,
            stdout="v3#branch 0 3 *\nv2#branch 0 5 *\nv1#branch 0 10 *\n",
            stderr="Warning: singular matrix:  check node v1#branch\n",
        ),
    )
    res_loop = run_simulation(multi_source, OpAnalysis(), ngspice_path=fake_exe)
    assert len(res_loop.errors) == 1
    assert res_loop.errors[0].code == "VOLTAGE_SOURCE_LOOP"
    assert res_loop.errors[0].targets == [
        ComponentTarget(comp="c1"),
        ComponentTarget(comp="c2"),
    ]
    assert "V1, V2" in res_loop.errors[0].message

    # Two disconnected loops where ngspice flags one branch; isolate only that loop.
    two_loops = NetlistResult(
        netlist=(
            "* two disconnected loops\n"
            "* comment\n"
            "\n"
            "V1 a 0 DC 10\n"
            "+ DC 10\n"
            "V2 a 0 DC 5\n"
            "V3 b c DC 1\n"
            "L1 b c 1m\n"
            "V4 d d DC 0\n"
            ".op\n.end\n"
        ),
        components={"V1": "c1", "V2": "c2", "V3": "c3", "L1": "c4", "V4": "c5"},
    )
    _patch_popen_from_run(
        monkeypatch,
        lambda cmd, **kwargs: SimpleNamespace(
            returncode=1,
            stdout="",
            stderr="Warning: singular matrix:  check node l1#branch\n",
        ),
    )
    res_two = run_simulation(two_loops, OpAnalysis(), ngspice_path=fake_exe)
    assert res_two.errors[0].code == "VOLTAGE_SOURCE_LOOP"
    assert res_two.errors[0].targets == [
        ComponentTarget(comp="c3"),
        ComponentTarget(comp="c4"),
    ]

    # When loop text occurs without seed check-node branch, include all 2-core loop components
    # (and self-loop V4 stays in the 2-core).
    _patch_popen_from_run(
        monkeypatch,
        lambda cmd, **kwargs: SimpleNamespace(
            returncode=1,
            stdout="",
            stderr="Error: Voltage source/inductor loop detected\n",
        ),
    )
    res_all_core = run_simulation(two_loops, OpAnalysis(), ngspice_path=fake_exe)
    assert res_all_core.errors[0].targets == [
        ComponentTarget(comp="c1"),
        ComponentTarget(comp="c2"),
        ComponentTarget(comp="c3"),
        ComponentTarget(comp="c4"),
        ComponentTarget(comp="c5"),
    ]

    # Fallback when netlist has no V/L lines in 2-core, resolving any #branch in output.
    no_vl_netlist = NetlistResult(
        netlist="* no vl\nR1 in 0 1k\n.op\n.end\n",
        components={"V1": "c1", "R1": "c2"},
    )
    _patch_popen_from_run(
        monkeypatch,
        lambda cmd, **kwargs: SimpleNamespace(
            returncode=1,
            stdout="v1#branch 0 5 *",
            stderr="Error: Voltage source/inductor loop detected\n",
        ),
    )
    res_fallback = run_simulation(no_vl_netlist, OpAnalysis(), ngspice_path=fake_exe)
    assert res_fallback.errors[0].code == "VOLTAGE_SOURCE_LOOP"
    assert res_fallback.errors[0].targets == [ComponentTarget(comp="c1")]

    # Direct helper edge-case checks for chains, 3-node loops, and empty netlist lines.
    assert runner_module._find_vl_loop_components("Title only", {"V1": "c1"}, set()) == []
    assert (
        runner_module._find_vl_loop_components(
            "Title\nV1 a b DC 5\nV2 b c DC 5\nV1_extra b\n",
            {"V1": "c1", "V2": "c2"},
            set(),
        )
        == []
    )
    assert runner_module._find_vl_loop_components(
        "Title\nV1 a 0 DC 10\nV2 b a DC 5\nV3 b 0 DC 3\n",
        {"V1": "c1", "V2": "c2", "V3": "c3"},
        {"c1"},
    ) == [("V1", "c1"), ("V2", "c2"), ("V3", "c3")]


def test_zero_exit_structural_singular_matrix_returns_diagnostic(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"

    def _write_raw_with_singular_stderr(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        (Path(kwargs["cwd"]) / "output.raw").write_text(_divider_raw(), encoding="utf-8")
        return SimpleNamespace(
            returncode=0,
            stdout="",
            stderr=(
                "Warning: singular matrix:  check node out\n"
                "Note: Transient op finished successfully\n"
            ),
        )

    _patch_popen_from_run(monkeypatch, _write_raw_with_singular_stderr)

    result = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)

    assert result.traces == []
    assert len(result.errors) == 1
    assert result.errors[0].code == "SINGULAR_MATRIX"
    assert result.errors[0].targets == [NetTarget(net="out")]


def test_missing_or_unreadable_or_aborted_rawfile_returns_french_diagnostic(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"

    # Case 1: rawfile missing with zero exit code and no stderr message.
    _patch_popen_from_run(
        monkeypatch,
        lambda cmd, **kwargs: SimpleNamespace(returncode=0, stdout="", stderr=""),
    )
    res_missing = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)
    assert len(res_missing.errors) == 1
    assert res_missing.errors[0].code == "SIMULATION_FAILED"
    assert res_missing.errors[0].targets == []
    assert "sans produire de fichier" in res_missing.errors[0].message.lower()

    # Case 1b: rawfile missing with unrecognized stderr detail -> appends raw summary.
    _patch_popen_from_run(
        monkeypatch,
        lambda cmd, **kwargs: SimpleNamespace(
            returncode=0, stdout="", stderr="Fatal: internal solver panic"
        ),
    )
    res_missing_raw_msg = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)
    assert res_missing_raw_msg.errors[0].code == "SIMULATION_FAILED"
    assert res_missing_raw_msg.errors[0].targets == []
    assert "Fatal: internal solver panic" in res_missing_raw_msg.errors[0].message

    # Case 2: rawfile missing with zero exit code and stderr syntax diagnostic.
    _patch_popen_from_run(
        monkeypatch,
        lambda cmd, **kwargs: SimpleNamespace(
            returncode=0, stdout="", stderr="Error: circuit not parsed."
        ),
    )
    res_missing_diag = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)
    assert len(res_missing_diag.errors) == 1
    assert res_missing_diag.errors[0].code == "SIMULATION_FAILED"
    assert res_missing_diag.errors[0].targets == []
    assert "netlist spice" in res_missing_diag.errors[0].message.lower()

    # Case 3: rawfile unreadable (OSError on read_bytes).
    def _write_raw(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        (Path(kwargs["cwd"]) / "output.raw").write_text(_divider_raw(), encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    _patch_popen_from_run(monkeypatch, _write_raw)
    orig_read_bytes = Path.read_bytes

    def _failing_read_bytes(self: Path) -> bytes:
        if self.name == "output.raw":
            raise OSError("disk error")
        return orig_read_bytes(self)

    monkeypatch.setattr(Path, "read_bytes", _failing_read_bytes)
    res_unreadable = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)
    assert len(res_unreadable.errors) == 1
    assert res_unreadable.errors[0].code == "SIMULATION_FAILED"
    assert res_unreadable.errors[0].targets == []
    assert "disk error" in res_unreadable.errors[0].message
    monkeypatch.undo()

    # Case 4: rawfile is empty/malformed with zero exit code; stderr explains convergence failure.
    def _write_empty_raw_with_stderr(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        (Path(kwargs["cwd"]) / "output.raw").write_text("", encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="Error: timestep too small")

    _patch_popen_from_run(monkeypatch, _write_empty_raw_with_stderr)
    res_aborted = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)
    assert len(res_aborted.errors) == 1
    assert res_aborted.errors[0].code == "NO_CONVERGENCE"
    assert res_aborted.errors[0].targets == []
    assert "convergé" in res_aborted.errors[0].message.lower()

    # Case 4b: rawfile is empty with unrecognized stderr error -> appends raw error summary.
    def _write_empty_raw_with_fatal(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        (Path(kwargs["cwd"]) / "output.raw").write_text("", encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="Fatal: out of memory")

    _patch_popen_from_run(monkeypatch, _write_empty_raw_with_fatal)
    res_fatal = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)
    assert len(res_fatal.errors) == 1
    assert res_fatal.errors[0].code == "SIMULATION_FAILED"
    assert res_fatal.errors[0].targets == []
    assert "Fatal: out of memory" in res_fatal.errors[0].message

    # Case 5: rawfile malformed with clean stderr -> parser error surfaced.
    def _write_bad_raw(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        (Path(kwargs["cwd"]) / "output.raw").write_text("Binary:\n", encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    _patch_popen_from_run(monkeypatch, _write_bad_raw)
    res_bad_raw = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)
    assert len(res_bad_raw.errors) == 1
    assert res_bad_raw.errors[0].code == "SIMULATION_FAILED"
    assert res_bad_raw.errors[0].targets == []
    assert "variables" in res_bad_raw.errors[0].message.lower()


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_golden_divider_op() -> None:
    fixture_dir = FIXTURES_DIR / "divider_op"
    netlist_result = NetlistResult.model_validate_json(
        (fixture_dir / "netlist.json").read_text(encoding="utf-8")
    )
    analysis = TypeAdapter(Analysis).validate_json(
        (fixture_dir / "analysis.json").read_text(encoding="utf-8")
    )
    expected = SimulationResult.model_validate_json(
        (fixture_dir / "result.json").read_text(encoding="utf-8")
    )

    result = run_simulation(netlist_result, analysis)

    assert result.errors == []
    assert result == expected


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_golden_rc_tran() -> None:
    fixture_dir = FIXTURES_DIR / "rc_tran"
    netlist_result = NetlistResult.model_validate_json(
        (fixture_dir / "netlist.json").read_text(encoding="utf-8")
    )
    analysis = TypeAdapter(Analysis).validate_json(
        (fixture_dir / "analysis.json").read_text(encoding="utf-8")
    )

    result = run_simulation(netlist_result, analysis)

    assert result.errors == []
    assert result.analysis == "tran"
    assert result.axis is not None
    assert result.axis.name == "time"
    assert result.axis.unit == "s"
    assert result.axis.values[0] == 0.0
    assert result.axis.values[-1] == pytest.approx(0.005)
    assert len(result.axis.values) > 100

    traces_by_name = {trace.name: trace for trace in result.traces}
    assert list(traces_by_name) == ["v(in)", "v(out)", "i(V1)", "i(R1)", "i(C1)"]
    for trace in result.traces:
        assert len(trace.values) == len(result.axis.values)
        assert trace.imag is None

    # At t = 5 ms (5 tau), v(out) = 5 * (1 - exp(-5)) ~= 4.96631 V.
    assert traces_by_name["v(out)"].values[-1] == pytest.approx(4.96631, abs=1e-4)
    assert traces_by_name["i(R1)"].values[-1] == pytest.approx(3.369e-5, abs=1e-6)

    # Validate round-trip JSON conformance with the contract.
    validated = SimulationResult.model_validate_json(json.dumps(result.model_dump()))
    assert validated == result


def _assert_simulation_result_approx(
    actual: SimulationResult,
    expected: SimulationResult,
    *,
    rel: float = 1e-12,
    abs: float = 1e-15,
) -> None:
    """Compare two SimulationResults with exact metadata and tight float tolerance."""
    assert actual.analysis == expected.analysis
    assert actual.errors == expected.errors
    assert actual.warnings == expected.warnings
    if expected.axis is None:
        assert actual.axis is None
    else:
        assert actual.axis is not None
        assert actual.axis.name == expected.axis.name
        assert actual.axis.unit == expected.axis.unit
        assert actual.axis.values == pytest.approx(expected.axis.values, rel=rel, abs=abs)
    assert len(actual.traces) == len(expected.traces)
    for act_trace, exp_trace in zip(actual.traces, expected.traces, strict=True):
        assert act_trace.name == exp_trace.name
        assert act_trace.kind == exp_trace.kind
        assert act_trace.unit == exp_trace.unit
        assert act_trace.net == exp_trace.net
        assert act_trace.component_id == exp_trace.component_id
        assert act_trace.pin == exp_trace.pin
        assert act_trace.values == pytest.approx(exp_trace.values, rel=rel, abs=abs)
        if exp_trace.imag is None:
            assert act_trace.imag is None
        else:
            assert act_trace.imag == pytest.approx(exp_trace.imag, rel=rel, abs=abs)


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_golden_loaded_divider_dc() -> None:
    fixture_dir = FIXTURES_DIR / "loaded_divider_dc"
    netlist_result = NetlistResult.model_validate_json(
        (fixture_dir / "netlist.json").read_text(encoding="utf-8")
    )
    analysis = TypeAdapter(Analysis).validate_json(
        (fixture_dir / "analysis.json").read_text(encoding="utf-8")
    )
    expected = SimulationResult.model_validate_json(
        (fixture_dir / "result.json").read_text(encoding="utf-8")
    )

    result = run_simulation(netlist_result, analysis)

    assert result.errors == []
    _assert_simulation_result_approx(result, expected)
    assert result.axis is not None
    assert result.axis.name == "V1"
    assert result.axis.unit == "V"
    traces_by_name = {trace.name: trace for trace in result.traces}
    assert traces_by_name["v(n2)"].values == pytest.approx([v / 3.0 for v in result.axis.values])


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_dc_diode_characteristic_and_current_source_sweep() -> None:
    diode_netlist = NetlistResult(
        netlist=(
            "* diode dc sweep\n"
            "V1 in 0 DC 5\n"
            "R1 in out 1k\n"
            "D1 out 0 D1N4148\n"
            ".model D1N4148 D(IS=2.52n RS=0.568 N=1.752 BV=100 IBV=100u)\n"
            ".dc V1 -1 5 0.5\n"
            ".end\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3", "w4"]},
        components={"V1": "c1", "R1": "c2", "D1": "c3"},
    )
    diode_analysis = DcAnalysis(source_id="c1", start=-1.0, stop=5.0, step=0.5)

    diode_res = run_simulation(diode_netlist, diode_analysis)

    assert diode_res.errors == []
    assert diode_res.analysis == "dc"
    assert diode_res.axis is not None
    assert diode_res.axis.name == "V1"
    assert diode_res.axis.unit == "V"
    assert len(diode_res.axis.values) == 13
    assert diode_res.axis.values[0] == pytest.approx(-1.0)
    assert diode_res.axis.values[-1] == pytest.approx(5.0)

    diode_traces = {trace.name: trace for trace in diode_res.traces}
    assert list(diode_traces) == ["v(in)", "v(out)", "i(V1)", "i(R1)", "i(D1)"]
    v_diode = diode_traces["v(out)"].values
    i_diode = diode_traces["i(D1)"].values
    i_res = diode_traces["i(R1)"].values

    # Reverse bias (-1 V): diode blocks current and node voltage follows -1 V.
    assert v_diode[0] < -0.99
    assert abs(i_diode[0]) < 1e-6

    # Zero bias (0 V): ~0 V and ~0 A.
    zero_idx = diode_res.axis.values.index(0.0)
    assert abs(v_diode[zero_idx]) < 1e-9
    assert abs(i_diode[zero_idx]) < 1e-12

    # Forward bias (+5 V): typical silicon drop ~0.65 V and forward current ~4.35 mA.
    assert 0.55 < v_diode[-1] < 0.8
    assert i_diode[-1] > 0.004
    assert i_diode[-1] == pytest.approx(i_res[-1], abs=1e-4)
    # Diode forward current grows monotonically from 0 V to 5 V.
    assert all(i_diode[idx] < i_diode[idx + 1] for idx in range(zero_idx, len(i_diode) - 1))

    # Real current source DC sweep.
    isrc_netlist = NetlistResult(
        netlist=("* current source dc sweep\nI1 0 out DC 1m\nR1 out 0 1k\n.dc I1 0 10m 2m\n.end\n"),
        nets={"out": ["w1"], "0": ["w2", "w3"]},
        components={"I1": "c1", "R1": "c2"},
    )
    isrc_res = run_simulation(
        isrc_netlist,
        DcAnalysis(source_id="c1", start=0.0, stop=10e-3, step=2e-3),
    )

    assert isrc_res.errors == []
    assert isrc_res.analysis == "dc"
    assert isrc_res.axis is not None
    assert isrc_res.axis.name == "I1"
    assert isrc_res.axis.unit == "A"
    assert isrc_res.axis.values == pytest.approx([0.0, 2e-3, 4e-3, 6e-3, 8e-3, 1e-2])
    isrc_traces = {trace.name: trace for trace in isrc_res.traces}
    assert isrc_traces["v(out)"].values == pytest.approx([0.0, 2.0, 4.0, 6.0, 8.0, 10.0])
    assert isrc_traces["i(I1)"].values == pytest.approx([0.0, 2e-3, 4e-3, 6e-3, 8e-3, 1e-2])
    assert isrc_traces["i(R1)"].values == pytest.approx([0.0, 2e-3, 4e-3, 6e-3, 8e-3, 1e-2])


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_golden_lowpass_ac() -> None:
    fixture_dir = FIXTURES_DIR / "lowpass_ac"
    netlist_result = NetlistResult.model_validate_json(
        (fixture_dir / "netlist.json").read_text(encoding="utf-8")
    )
    analysis = TypeAdapter(Analysis).validate_json(
        (fixture_dir / "analysis.json").read_text(encoding="utf-8")
    )
    expected = SimulationResult.model_validate_json(
        (fixture_dir / "result.json").read_text(encoding="utf-8")
    )

    result = run_simulation(netlist_result, analysis)

    assert result.errors == []
    _assert_simulation_result_approx(result, expected)
    assert result.analysis == "ac"
    assert result.axis is not None
    assert result.axis.name == "frequency"
    assert result.axis.unit == "Hz"
    assert len(result.axis.values) == 81

    traces_by_name = {trace.name: trace for trace in result.traces}
    assert list(traces_by_name) == ["v(in)", "v(out)", "i(V1)", "i(R1)", "i(C1)"]
    for trace in result.traces:
        assert trace.imag is not None
        assert len(trace.values) == len(result.axis.values)
        assert len(trace.imag) == len(result.axis.values)

    # Check -3 dB cutoff (-3.0103 dB, -45 deg phase) at f = 1 kHz (R=1k, C=159.15n -> fc=1 kHz).
    idx_1khz = min(
        range(len(result.axis.values)),
        key=lambda i: abs(result.axis.values[i] - 1000.0),
    )
    assert result.axis.values[idx_1khz] == pytest.approx(1000.0)
    v_out = traces_by_name["v(out)"]
    assert v_out.imag is not None
    v_out_re = v_out.values[idx_1khz]
    v_out_im = v_out.imag[idx_1khz]
    gain_db = 20.0 * math.log10(math.hypot(v_out_re, v_out_im))
    phase_deg = math.degrees(math.atan2(v_out_im, v_out_re))
    assert gain_db == pytest.approx(-3.0103, abs=0.01)
    assert phase_deg == pytest.approx(-45.0, abs=0.05)

    # Verify branch current sensing matches KCL (i(R1) == i(C1) == -i(V1)) across all frequencies.
    i_v1 = traces_by_name["i(V1)"]
    i_r1 = traces_by_name["i(R1)"]
    i_c1 = traces_by_name["i(C1)"]
    assert i_v1.imag is not None
    assert i_r1.imag is not None
    assert i_c1.imag is not None
    assert i_r1.values == pytest.approx(i_c1.values, abs=1e-12)
    assert i_r1.imag == pytest.approx(i_c1.imag, abs=1e-12)
    assert i_v1.values == pytest.approx([-val for val in i_r1.values], abs=1e-12)
    assert i_v1.imag == pytest.approx([-val for val in i_r1.imag], abs=1e-12)


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_ac_supports_inductor_diode_and_current_source() -> None:
    ac_netlist = NetlistResult(
        netlist=(
            "* ac_rl_d_i\n"
            "V1 in 0 DC 5 AC 1\n"
            "L1 in n1 1m\n"
            "R1 n1 n2 1k\n"
            "D1 n2 0 DMOD\n"
            "I1 0 n2 DC 1m AC 0.5m\n"
            ".model DMOD D\n"
            ".ac dec 5 10 1k\n"
            ".end\n"
        ),
        nets={"in": ["w1"], "n1": ["w2"], "n2": ["w3"], "0": ["w4"]},
        components={"V1": "c1", "L1": "c2", "R1": "c3", "D1": "c4", "I1": "c5"},
    )
    ac_analysis = AcAnalysis(
        input_source_id="c1",
        start_frequency=10.0,
        stop_frequency=1000.0,
        points_per_decade=5,
    )

    result = run_simulation(ac_netlist, ac_analysis)

    assert result.errors == []
    assert result.axis is not None
    assert result.axis.name == "frequency"
    traces = {trace.name: trace for trace in result.traces}
    assert list(traces) == ["v(in)", "v(n1)", "v(n2)", "i(V1)", "i(L1)", "i(R1)", "i(D1)", "i(I1)"]
    # Native inductor current equals sensed resistor current in series.
    assert traces["i(L1)"].values == pytest.approx(traces["i(R1)"].values, abs=1e-12)
    assert traces["i(L1)"].imag == pytest.approx(traces["i(R1)"].imag, abs=1e-12)
    # Current source AC excitation is 0.5 mA + 0j.
    assert traces["i(I1)"].values == pytest.approx([5e-4] * len(result.axis.values), abs=1e-12)
    assert traces["i(I1)"].imag == pytest.approx([0.0] * len(result.axis.values), abs=1e-12)


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_ac_current_sign_matches_op_convention() -> None:
    """Verify AC 0V sense sources keep node1->node2 sign convention as .op (no 180 deg flip)."""
    ac_1hz = AcAnalysis(
        input_source_id="c1",
        start_frequency=1.0,
        stop_frequency=1.0,
        points_per_decade=1,
    )

    # 1. Pure resistor: .op (@r1[i], i(V1)) vs .ac 1 Hz (i(V__psice_sense_r1), i(V1)).
    res_op_netlist = NetlistResult(
        netlist="* r sign op\nV1 in 0 DC 5\nR1 in 0 1k\n.op\n.end\n",
        nets={"in": ["w1"], "0": ["w2", "w3"]},
        components={"V1": "c1", "R1": "c2"},
    )
    res_ac_netlist = NetlistResult(
        netlist="* r sign ac\nV1 in 0 DC 5 AC 1\nR1 in 0 1k\n.ac dec 1 1 1\n.end\n",
        nets={"in": ["w1"], "0": ["w2", "w3"]},
        components={"V1": "c1", "R1": "c2"},
    )
    res_op = run_simulation(res_op_netlist, OpAnalysis())
    res_ac = run_simulation(res_ac_netlist, ac_1hz)
    assert res_op.errors == []
    assert res_ac.errors == []
    r_op_traces = {t.name: t for t in res_op.traces}
    r_ac_traces = {t.name: t for t in res_ac.traces}
    assert r_op_traces["i(R1)"].values[0] == pytest.approx(5e-3)
    assert r_op_traces["i(V1)"].values[0] == pytest.approx(-5e-3)
    assert r_ac_traces["i(R1)"].values[0] == pytest.approx(1e-3)
    assert r_ac_traces["i(R1)"].imag == pytest.approx([0.0], abs=1e-12)
    assert r_ac_traces["i(V1)"].values[0] == pytest.approx(-1e-3)

    # 2. Forward-biased diode in series with R1: @d1[id] and @r1[i] match .ac signs.
    diode_op_netlist = NetlistResult(
        netlist=(
            "* rd sign op\n"
            "V1 in 0 DC 5\n"
            "R1 in out 1k\n"
            "D1 out 0 D1N4148\n"
            ".model D1N4148 D(IS=2.52n RS=0.568 N=1.752)\n"
            ".op\n"
            ".end\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3", "w4"]},
        components={"V1": "c1", "R1": "c2", "D1": "c3"},
    )
    diode_ac_netlist = NetlistResult(
        netlist=(
            "* rd sign ac\n"
            "V1 in 0 DC 5 AC 1\n"
            "R1 in out 1k\n"
            "D1 out 0 D1N4148\n"
            ".model D1N4148 D(IS=2.52n RS=0.568 N=1.752)\n"
            ".ac dec 1 1 1\n"
            ".end\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3", "w4"]},
        components={"V1": "c1", "R1": "c2", "D1": "c3"},
    )
    d_op = run_simulation(diode_op_netlist, OpAnalysis())
    d_ac = run_simulation(diode_ac_netlist, ac_1hz)
    assert d_op.errors == []
    assert d_ac.errors == []
    d_op_traces = {t.name: t for t in d_op.traces}
    d_ac_traces = {t.name: t for t in d_ac.traces}
    assert d_op_traces["i(R1)"].values[0] > 0.004
    assert d_op_traces["i(D1)"].values[0] > 0.004
    assert d_op_traces["i(V1)"].values[0] < -0.004
    assert d_ac_traces["i(R1)"].values[0] > 0.0
    assert d_ac_traces["i(D1)"].values[0] == pytest.approx(d_ac_traces["i(R1)"].values[0])
    assert d_ac_traces["i(V1)"].values[0] == pytest.approx(-d_ac_traces["i(R1)"].values[0])
    assert d_ac_traces["i(D1)"].imag == pytest.approx([0.0], abs=1e-9)

    # 3. Current source I1 (out -> 0): @i1[c] > 0 and @r1[i] < 0 match .ac signs.
    isrc_op_netlist = NetlistResult(
        netlist="* i sign op\nI1 out 0 DC 2m\nR1 out 0 1k\n.op\n.end\n",
        nets={"out": ["w1"], "0": ["w2", "w3"]},
        components={"I1": "c1", "R1": "c2"},
    )
    isrc_ac_netlist = NetlistResult(
        netlist="* i sign ac\nI1 out 0 DC 2m AC 1m\nR1 out 0 1k\n.ac dec 1 1 1\n.end\n",
        nets={"out": ["w1"], "0": ["w2", "w3"]},
        components={"I1": "c1", "R1": "c2"},
    )
    i_op = run_simulation(isrc_op_netlist, OpAnalysis())
    i_ac = run_simulation(isrc_ac_netlist, ac_1hz)
    assert i_op.errors == []
    assert i_ac.errors == []
    i_op_traces = {t.name: t for t in i_op.traces}
    i_ac_traces = {t.name: t for t in i_ac.traces}
    assert i_op_traces["i(I1)"].values[0] == pytest.approx(2e-3)
    assert i_op_traces["i(R1)"].values[0] == pytest.approx(-2e-3)
    assert i_ac_traces["i(I1)"].values[0] == pytest.approx(1e-3)
    assert i_ac_traces["i(I1)"].imag == pytest.approx([0.0], abs=1e-12)
    assert i_ac_traces["i(R1)"].values[0] == pytest.approx(-1e-3)

    # 4. Capacitor C1 at 1 Hz (V1 AC 1): current leads voltage by +90 deg (imag = +2*pi*f*C > 0).
    cap_ac_netlist = NetlistResult(
        netlist="* c phase ac\nV1 in 0 DC 0 AC 1\nC1 in 0 1u\n.ac dec 1 1 1\n.end\n",
        nets={"in": ["w1"], "0": ["w2", "w3"]},
        components={"V1": "c1", "C1": "c2"},
    )
    c_ac = run_simulation(cap_ac_netlist, ac_1hz)
    assert c_ac.errors == []
    c_ac_traces = {t.name: t for t in c_ac.traces}
    assert c_ac_traces["i(C1)"].imag is not None
    assert c_ac_traces["i(V1)"].imag is not None
    assert c_ac_traces["i(C1)"].values[0] == pytest.approx(0.0, abs=1e-12)
    assert c_ac_traces["i(C1)"].imag[0] == pytest.approx(2.0 * math.pi * 1.0 * 1e-6, rel=1e-6)
    assert c_ac_traces["i(C1)"].imag[0] > 0.0
    assert c_ac_traces["i(V1)"].imag[0] == pytest.approx(-c_ac_traces["i(C1)"].imag[0], rel=1e-6)


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_real_failure_cases_return_v2_diagnostics() -> None:
    v_loop = NetlistResult(
        netlist=(
            "* v_loop\nV1 in 0 DC 10\nV2 in 0 DC 5\nV3 other 0 DC 3\nR3 other 0 1k\n.op\n.end\n"
        ),
        nets={"in": ["w1"], "other": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "V2": "c2", "V3": "c3", "R3": "c4"},
    )
    loop_result = run_simulation(v_loop, OpAnalysis())
    assert len(loop_result.errors) == 1
    assert loop_result.errors[0].code == "VOLTAGE_SOURCE_LOOP"
    assert "boucle" in loop_result.errors[0].message.lower()
    assert loop_result.errors[0].targets == [
        ComponentTarget(comp="c1"),
        ComponentTarget(comp="c2"),
    ]

    v_parallel_l = NetlistResult(
        netlist="* v_parallel_l\nV1 in 0 DC 10\nL1 in 0 1m\n.op\n.end\n",
        nets={"in": ["w1"], "0": ["w2"]},
        components={"V1": "c1", "L1": "c2"},
    )
    vl_result = run_simulation(v_parallel_l, OpAnalysis())
    assert len(vl_result.errors) == 1
    assert vl_result.errors[0].code == "VOLTAGE_SOURCE_LOOP"
    assert vl_result.errors[0].targets == [
        ComponentTarget(comp="c1"),
        ComponentTarget(comp="c2"),
    ]

    floating_cap = NetlistResult(
        netlist="* floating_cap\nV1 in 0 DC 10\nC1 in out 1u\n.op\n.end\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "C1": "c2"},
    )
    singular_result = run_simulation(floating_cap, OpAnalysis())
    assert len(singular_result.errors) == 1
    assert singular_result.errors[0].code == "SINGULAR_MATRIX"
    assert singular_result.errors[0].targets == [NetTarget(net="out")]

    bad_syntax = NetlistResult(
        netlist="* syntax\nR1 in 0 bad_value\n.op\n.end\n",
        nets={"in": ["w1"], "0": ["w2"]},
        components={"R1": "c1"},
    )
    syntax_result = run_simulation(bad_syntax, OpAnalysis())
    assert len(syntax_result.errors) == 1
    assert syntax_result.errors[0].code == "SIMULATION_FAILED"
    assert syntax_result.errors[0].targets == []
    assert "unknown parameter" in syntax_result.errors[0].message.lower()


@pytest.mark.parametrize(
    "unsafe_netlist",
    [
        "* bad control\nV1 in 0 DC 5\n.control\nrun\n.endc\n.end\n",
        "* bad uppercase\nV1 in 0 DC 5\n  .CONTROL\n.end\n",
        "* bad prefix 5\nV1 in 0 DC 5\n.cont\n.end\n",
        "* bad prefix 6\nV1 in 0 DC 5\n.contr\n.end\n",
        "* bad prefix 7\nV1 in 0 DC 5\n.contro\n.end\n",
        "* bad control suffix alpha\nV1 in 0 DC 5\n.controlx\nrun\n.end\n",
        "* bad control suffix digit\nV1 in 0 DC 5\n.control1\n.end\n",
        "* bad control suffix colon\nV1 in 0 DC 5\n.control:\n.end\n",
        "* bad control suffix comma\nV1 in 0 DC 5\n.control,\n.end\n",
        "* bad endc\nV1 in 0 DC 5\n.endc\n.end\n",
        "* bad endc suffix\nV1 in 0 DC 5\n.endcx\n.end\n",
        "* bad endc colon\nV1 in 0 DC 5\n.endc:\n.end\n",
        "* bad dot shell\nV1 in 0 DC 5\n.shell echo hi\n.end\n",
        "* bad dot shell suffix\nV1 in 0 DC 5\n.shellx echo hi\n.end\n",
        "* bad shell\nV1 in 0 DC 5\nshell echo hi\n.end\n",
        "* bad SHELL\nV1 in 0 DC 5\n\tSHELL calc\n.end\n",
        "* split prefix across continuation\nV1 in 0 DC 5\n.cont\n+ rol\n.end\n",
        "* split compact across continuation\nV1 in 0 DC 5\n.con\n+trol\n.end\n",
        "* split compact controlx across continuation\nV1 in 0 DC 5\n.con\n+trolx\n.end\n",
        "* split compact endcx across continuation\nV1 in 0 DC 5\n.end\n+cx\n.end\n",
        "* split across comment and continuation\nV1 in 0 DC 5\n.con\n* innocent\n+trol\n.end\n",
        "* continuation starting with .control\n* title\n+ .control\n.end\n",
        "* continuation inside control\nV1 in 0 DC 5\n.control\n+ echo hi\n.end\n",
        "* inline semicolon after control\nV1 in 0 DC 5\n.control;echo hi\n.end\n",
        "* control after .end\nV1 in 0 DC 5\n.op\n.end\n.control\nshell id\n.endc\n",
        ".control\n.op\n.end\n",
        "* bad include\nV1 in 0 DC 5\n.include models/1n4148.lib\n.end\n",
        "* bad uppercase include\nV1 in 0 DC 5\n  .INCLUDE evil.cir\n.end\n",
        "* bad inc prefix 4\nV1 in 0 DC 5\n.inc evil.cir\n.end\n",
        "* bad inc prefix 5\nV1 in 0 DC 5\n.incl evil.cir\n.end\n",
        "* bad inc prefix 6\nV1 in 0 DC 5\n.inclu evil.cir\n.end\n",
        "* bad inc prefix 7\nV1 in 0 DC 5\n.includ evil.cir\n.end\n",
        "* bad inc extended\nV1 in 0 DC 5\n.included evil.cir\n.end\n",
        "* bad lib\nV1 in 0 DC 5\n.lib models/diode.lib\n.end\n",
        "* bad uppercase lib\nV1 in 0 DC 5\n\t.LIB models/diode.lib SEC\n.end\n",
        "* bad lib extended\nV1 in 0 DC 5\n.library models/diode.lib SEC\n.end\n",
        "* split include across continuation\nV1 in 0 DC 5\n.in\n+clude evil.cir\n.end\n",
        "* split inc across continuation\nV1 in 0 DC 5\n.in\n+c evil.cir\n.end\n",
        "* split inc with spaced arg\nV1 in 0 DC 5\n.inc\n+ evil.cir\n.end\n",
        "* split dot before include\nV1 in 0 DC 5\n.\n+include evil.cir\n.end\n",
        "* split lib across continuation\nV1 in 0 DC 5\n.li\n+b evil.lib SEC\n.end\n",
        "* split dot before lib\nV1 in 0 DC 5\n.\n+lib evil.lib SEC\n.end\n",
        "* continuation starting with .include\n* title\n+ .include evil.cir\n.end\n",
        "* inline semicolon after include\nV1 in 0 DC 5\n.include;evil.cir\n.end\n",
        "* include with UNC path\nV1 in 0 DC 5\n.include \\\\server\\share\\x.cir\n.end\n",
        "* lib with UNC path\nV1 in 0 DC 5\n.lib \\\\server\\share\\x.lib SEC\n.end\n",
        "* bom before include\n\ufeff.include evil.cir\nV1 in 0 DC 5\n.op\n.end\n",
        ".include evil.cir\nV1 in 0 DC 5\n.op\n.end\n",
        ".inc evil.cir\nV1 in 0 DC 5\n.op\n.end\n",
        "\ufeff.include evil.cir\nV1 in 0 DC 5\n.op\n.end\n",
        ".lib evil.lib SEC\nV1 in 0 DC 5\n.op\n.end\n",
        "shell echo hi\nV1 in 0 DC 5\n.op\n.end\n",
        "+ .control\nV1 in 0 DC 5\n.op\n.end\n",
        "Title\n+ .control\n.end\n",
        "Title\n+ .control",
        "* leading semicolon in body\n; .control\nV1 in 0 DC 5\n.end\n",
        "* null byte in element\nV1 in 0 DC 5\x00\n.op\n.end\n",
        "* null byte in comment\x00\nV1 in 0 DC 5\n.op\n.end\n",
        '* xspice filesource\nV1 in 0 DC 5\n.model m filesource (file="C:\\secret.txt")\n.end\n',
        (
            "* xspice filesource attached paren\n"
            'V1 in 0 DC 5\n.model m filesource(file="\\\\srv\\s\\a")\n.end\n'
        ),
        '* xspice filesource quoted\nV1 in 0 DC 5\n.model m "filesource"(file="x")\n.end\n',
        '* quoted allowed model type\nV1 in 0 DC 5\n.model m "d"(Is=1e-14)\n.end\n',
        (
            "* xspice filesource parenthesized\n"
            'V1 in 0 DC 5\n.model m ( filesource(file="x") )\n.end\n'
        ),
        '* xspice filesource modelx prefix\nV1 in 0 DC 5\n.modelx m filesource(file="x")\n.end\n',
        '* xspice filesource continuation\nV1 in 0 DC 5\n.model m\n+ filesource (file="x")\n.end\n',
        '* xspice filesource split token\nV1 in 0 DC 5\n.model m file\n+source (file="x")\n.end\n',
        '* xspice d_source\nV1 in 0 DC 5\n.model src D_SOURCE(input_file="C:\\vec.txt")\n.end\n',
        (
            "* xspice d_state\n"
            'V1 in 0 DC 5\n.model st d_state (state_file="\\\\srv\\s\\state")\n.end\n'
        ),
        '* xspice d_process\nV1 in 0 DC 5\n.model p d_process(process_file="evil.exe")\n.end\n',
        (
            "* xspice d_process split continuation\n"
            'V1 in 0 DC 5\n.model m d_\n+process(process_file="evil.exe")\n.end\n'
        ),
        (
            "* xspice d_process compact continuation\n"
            'V1 in 0 DC 5\n.model m d\n+_process(process_file="evil.exe")\n.end\n'
        ),
        '* xspice d_cosim\nV1 in 0 DC 5\n.model c d_cosim(simulation="evil.dll")\n.end\n',
        '* xspice table2d\nV1 in 0 DC 5\n.model t2 table2d(file="C:\\secret.txt")\n.end\n',
        '* xspice table3d\nV1 in 0 DC 5\n.model t3 table3d(file="C:\\secret.txt")\n.end\n',
        "* incomplete model\nV1 in 0 DC 5\n.model incomplete\n.end\n",
        "* custom non-allowlisted model\nV1 in 0 DC 5\n.model custom ($raw)\n.end\n",
        "* xspice A-element\nV1 in 0 DC 5\nA1 [a] [b] p\n.end\n",
        "* xspice A-element split continuation\nV1 in 0 DC 5\nA\n+1 [a] [b] p\n.end\n",
        (
            "* non-allowlisted transmission line T-element\n"
            "V1 in 0 DC 5\nT1 in 0 out 0 Z0=50 TD=1n\n.end\n"
        ),
        "* directive prefix extension .paramx\nV1 in 0 DC 5\n.paramx x=1\n.end\n",
        "* directive prefix extension .endsx\n.subckt s a b\nR1 a b 1k\n.endsx s\n.end\n",
        "* directive prefix extension .savex\nV1 in 0 DC 5\n.savex all\n.end\n",
        "* disallowed .csparam\nV1 in 0 DC 5\n.csparam x=1\n.end\n",
        "* disallowed .print\nV1 in 0 DC 5\n.print op v(in)\n.end\n",
        "* disallowed .verilog\nV1 in 0 DC 5\n.verilog\n.end\n",
        "* disallowed .hdl\nV1 in 0 DC 5\n.hdl evil.va\n.end\n",
        "* disallowed .write\nV1 in 0 DC 5\n.write out.raw\n.end\n",
        "* disallowed .wrdata\nV1 in 0 DC 5\n.wrdata out.txt v(in)\n.end\n",
        "* disallowed .cmodel\nV1 in 0 DC 5\n.cmodel foo.cm\n.end\n",
    ],
)
def test_unsafe_netlist_directives_and_null_bytes_rejected(
    unsafe_netlist: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _fail_locate() -> Path:
        raise AssertionError("locate_ngspice must not be called for unsafe netlists")

    monkeypatch.setattr(runner_module, "locate_ngspice", _fail_locate)
    warning = Diagnostic(code="MILLI_SUFFIX", message="Avertissement test.")
    netlist_result = NetlistResult(netlist=unsafe_netlist, warnings=[warning])

    with pytest.raises(UnsafeNetlistError) as exc_info:
        validate_netlist_safety(unsafe_netlist)
    assert exc_info.value.user_message

    with pytest.raises(UnsafeNetlistError):
        prepare_netlist(netlist_result)

    result = run_simulation(netlist_result, OpAnalysis())
    assert result.traces == []
    assert len(result.errors) == 1
    assert result.errors[0].code == "SIMULATION_FAILED"
    assert result.errors[0].targets == []
    assert result.errors[0].message == exc_info.value.user_message
    assert result.warnings == [warning]


def test_include_and_lib_files_with_control_rejected_before_ngspice(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    included_file = tmp_path / "included.cir"
    included_file.write_text(".control\nshell echo PWNED\n.endc\n", encoding="utf-8")
    lib_file = tmp_path / "included.lib"
    lib_file.write_text(
        ".lib SEC\n.control\nshell echo PWNED\n.endc\n.endl SEC\n", encoding="utf-8"
    )

    def _fail_call(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("ngspice must not be located or invoked for .include/.lib netlists")

    monkeypatch.setattr(runner_module, "locate_ngspice", _fail_call)
    _patch_popen_from_run(monkeypatch, _fail_call)

    for directive_line in (f".include {included_file}", f".lib {lib_file} SEC"):
        netlist = f"* repro\nV1 in 0 DC 5\nR1 in 0 1k\n{directive_line}\n.op\n.end\n"
        with pytest.raises(UnsafeNetlistError) as exc_info:
            validate_netlist_safety(netlist)
        assert "autorisée" in exc_info.value.user_message

        result = run_simulation(NetlistResult(netlist=netlist), OpAnalysis())
        assert result.traces == []
        assert len(result.errors) == 1
        assert result.errors[0].code == "SIMULATION_FAILED"
        assert result.errors[0].targets == []
        assert result.errors[0].message == exc_info.value.user_message


def test_safe_comments_and_identifiers_allowed() -> None:
    safe_netlist = (
        "* .control comment in title\n"
        "\ufeff* bom comment before .include evil.cir\n"
        "  * .shell and shell and .endc in comment\n"
        "* .include evil.cir\n"
        "  * .inc evil.cir and .lib evil.lib\n"
        "V1 in 0 DC 10\n"
        "+ \n"
        "R1 shell 0 1k\n"
        "R2 control 0 1k\n"
        "R3 inc 0 1k\n"
        "R4 lib 0 1k\n"
        "Include1 in 0 1k\n"
        "Lib1 in 0 1k\n"
        "Shell1 in 0 ctrl 0 SWMOD\n"
        ".model D1N4148 D(IS=2.52n) ; comment filesource\n"
        ".model filesource D(IS=1e-14)\n"
        ".model SWMOD SW(Vt=2.5)\n"
        ".ic v(in)=5\n"
        ".op\n"
        ".end\n"
    )
    validate_netlist_safety("")
    validate_netlist_safety("t\nV1 in 0 DC 5\nR1 in 0 1k\n.op\n.end\n")
    validate_netlist_safety(safe_netlist)

    prepared = prepare_netlist(
        NetlistResult(
            netlist=safe_netlist,
            components={"V1": "c1", "R1": "c2", "R2": "c3"},
        )
    )
    assert "* .control comment in title" in prepared
    assert "* .include evil.cir" in prepared
    assert ".ic v(in)=5" in prepared


@pytest.mark.parametrize(
    "bad_component_name",
    [
        "R1[i]\n.control\nshell calc\n.endc",
        "V1\n.control\nshell calc\n.endc",
        "R1;echo hi",
        "R1 bad",
        "R1\tbad",
        "R1\x01",
        "R1\x7f",
    ],
)
def test_prepare_netlist_rejects_unsafe_component_keys_and_post_validates(
    bad_component_name: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _fail_call(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("ngspice must not be located or invoked for unsafe component names")

    monkeypatch.setattr(runner_module, "locate_ngspice", _fail_call)
    _patch_popen_from_run(monkeypatch, _fail_call)

    netlist_result = NetlistResult(
        netlist="* safe body\nV1 in 0 DC 5\nR1 in 0 1k\n.op\n.end\n",
        components={bad_component_name: "c1"},
    )
    with pytest.raises(UnsafeNetlistError) as exc_info:
        prepare_netlist(netlist_result)
    assert exc_info.value.user_message

    result = run_simulation(netlist_result, OpAnalysis())
    assert result.traces == []
    assert len(result.errors) == 1
    assert result.errors[0].code == "SIMULATION_FAILED"
    assert result.errors[0].message == exc_info.value.user_message


def test_prepare_netlist_revalidates_final_output(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        runner_module,
        "_collect_save_tokens",
        lambda *_args, **_kwargs: ["all\n.control\nshell calc\n.endc"],
    )
    with pytest.raises(UnsafeNetlistError):
        prepare_netlist(_divider_netlist())


def test_prepare_netlist_ac_revalidates_sense_sources_pass_and_fail(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ac_analysis = AcAnalysis(
        input_source_id="c1",
        start_frequency=10.0,
        stop_frequency=100_000.0,
        points_per_decade=20,
    )
    ac_netlist = NetlistResult(
        netlist=(
            "* rc_ac_safety\nV1 in 0 DC 0 AC 1\nR1 in out 1k\nC1 out 0 100n\n"
            ".ac dec 20 10 100k\n.end\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )
    prepared = prepare_netlist(ac_netlist, ac_analysis)
    assert "V__psice_sense_r1 in __psice_sense_r1 DC 0" in prepared
    assert "V__psice_sense_c1 out __psice_sense_c1 DC 0" in prepared
    validate_netlist_safety(prepared)

    monkeypatch.setattr(
        runner_module,
        "_collect_save_tokens",
        lambda *_args, **_kwargs: ["all\n.control\nshell calc\n.endc"],
    )
    with pytest.raises(UnsafeNetlistError):
        prepare_netlist(ac_netlist, ac_analysis)

    monkeypatch.undo()
    monkeypatch.setattr(
        runner_module,
        "_allocate_unique_name",
        lambda base, _used: "A_bad_sense" if base.startswith("V__psice_sense_") else base,
    )
    with pytest.raises(UnsafeNetlistError):
        prepare_netlist(ac_netlist, ac_analysis)


def test_library_and_semiconductor_subckt_models_pass_safety_allowlist() -> None:
    library = load_library()
    assert library
    for ctype in library.values():
        if ctype.prefix is not None:
            probe = f"* {ctype.type}\n{ctype.prefix}1 a b 1\n.op\n.end\n"
            validate_netlist_safety(probe)
        models = getattr(ctype, "models", {})
        for model_text in models.values():
            validate_netlist_safety(f"* {ctype.type}\n{model_text}\n.end\n")

    # Explicit coverage for library models from feat/diodes, feat/opamps, and feat/transistors,
    # including PMOS and controlled sources F/H with POLY(1) and .param inside .subckt.
    full_library_netlist = (
        "* library models and subckts\n"
        "V1 vcc 0 DC 15\n"
        "V2 vee 0 DC -15\n"
        "V3 vin 0 DC 1 AC 1\n"
        "D1 vin d_out D_SIGNAL\n"
        "D2 vin d_rect D_RECT\n"
        "D3 vin d_led_r D_LED_RED\n"
        "D4 vin d_led_g D_LED_GREEN\n"
        "D5 0 d_z3v3 D_Z3V3\n"
        "D6 0 d_z5v1 D_Z5V1\n"
        "D7 0 d_z12 D_Z12\n"
        "Q1 q_c vin 0 Q_NPN_GP\n"
        "Q2 q_c2 vin vcc Q_PNP_GP\n"
        "M1 m_d vin 0 0 M_NMOS_GP\n"
        "M2 m_d2 vin vcc vcc M_PMOS_GP\n"
        "X1 vin 0 oa1_out OA_IDEAL\n"
        "X2 vin 0 oa2_out vcc vee OA_GENERIC\n"
        "X3 vin 0 oa3_out OA_POLY_TEST\n"
        ".model D_SIGNAL D(Is=2.5n N=1.75 Rs=0.6 Cjo=4p M=0.33 Vj=0.5 TT=6n BV=100 IBV=100u)\n"
        ".model D_RECT D(Is=10n N=1.9 Rs=0.04 Cjo=15p M=0.33 Vj=0.5 TT=3u BV=1000 IBV=5u)\n"
        ".model D_LED_RED D(Is=1e-19 N=1.8 Rs=2.5 Cjo=20p BV=5 IBV=10u)\n"
        ".model D_LED_GREEN D(Is=1e-22 N=2 Rs=3 Cjo=20p BV=5 IBV=10u)\n"
        ".model D_Z3V3 D(Is=1n N=1.5 Rs=1 Cjo=100p BV=3.3 IBV=5m)\n"
        ".model D_Z5V1 D(Is=1n N=1.5 Rs=1 Cjo=100p BV=5.1 IBV=5m)\n"
        ".model D_Z12 D(Is=1n N=1.5 Rs=1 Cjo=50p BV=12 IBV=5m)\n"
        ".model Q_NPN_GP NPN(Is=6.7f Bf=200 Vaf=100 Br=4 Rb=10 Rc=1 Re=0.2 Cje=4.5p "
        "Cjc=3.6p Tf=0.3n Tr=240n)\n"
        ".model Q_PNP_GP PNP(Is=6.5f Bf=180 Vaf=100 Br=4 Rb=10 Rc=2.5 Re=0.3 Cje=4.5p "
        "Cjc=4.5p Tf=0.3n Tr=60n)\n"
        ".model M_NMOS_GP NMOS(Level=1 Vto=2 Kp=0.1 Lambda=0.01 Rd=1 Rs=0.5 Cgso=50p "
        "Cgdo=10p Cbd=20p)\n"
        ".model M_PMOS_GP PMOS(Level=1 Vto=-2 Kp=0.05 Lambda=0.01)\n"
        ".subckt OA_IDEAL inp inn out\n"
        "Rin inp inn 1e12\n"
        "E1 out 0 inp inn 1e6\n"
        ".ends OA_IDEAL\n"
        ".subckt OA_GENERIC inp inn out vp vn\n"
        "Rin inp inn 2Meg\n"
        "Gm 0 int inp inn 1m\n"
        "Rint int 0 100Meg\n"
        "Cint int 0 159p\n"
        "Vcp vp cp DC 2\n"
        "Vcn cn vn DC 2\n"
        "Dp int cp DCLAMP\n"
        "Dn cn int DCLAMP\n"
        "Eout o1 0 int 0 1\n"
        "Rout o1 out 75\n"
        ".model DCLAMP D(Is=1e-14)\n"
        ".ends OA_GENERIC\n"
        ".subckt OA_POLY_TEST inp inn out\n"
        ".param gain=1e5\n"
        "Vsense inp 1 DC 0\n"
        "Rin 1 inn 1Meg\n"
        "Epoly n1 0 POLY(1) (1,inn) 0 {gain}\n"
        "Gpoly 0 n2 POLY(1) (1,inn) 0 1m\n"
        "Fpoly 0 n2 Vsense 1\n"
        "Hpoly out 0 Vsense 100\n"
        "Rload n2 0 1k\n"
        ".ends OA_POLY_TEST\n"
        ".nodeset v(oa1_out)=0\n"
        ".op\n"
        ".end\n"
    )
    validate_netlist_safety(full_library_netlist)
    prepared = prepare_netlist(
        NetlistResult(
            netlist=full_library_netlist,
            components={"V1": "c1", "D1": "c2", "Q1": "c3", "M1": "c4", "X1": "c5", "X2": "c6"},
        )
    )
    assert ".model DCLAMP D(Is=1e-14)" in prepared
    assert ".subckt OA_GENERIC inp inn out vp vn" in prepared
    assert ".save all @d1[id]" in prepared
    for omitted in ("@q1[i]", "@m1[i]", "@x1[i]", "@x2[i]"):
        assert omitted not in prepared

    ac_prepared = prepare_netlist(
        NetlistResult(
            netlist=full_library_netlist,
            components={"V3": "c1", "D1": "c2", "X1": "c3"},
        ),
        AcAnalysis(
            input_source_id="c1",
            start_frequency=10.0,
            stop_frequency=1000.0,
            points_per_decade=5,
        ),
    )
    assert "V__psice_sense_d1 vin __psice_sense_d1 DC 0" in ac_prepared
    assert ".save all" in ac_prepared

    # Every allowlisted .model type and element prefix must be accepted.
    allowlist_probe = (
        "* allowlisted prefixes and model types\n"
        "R1 n1 0 1k\n"
        "C1 n1 0 1u\n"
        "L1 n1 0 1m\n"
        "V1 n1 0 DC 1\n"
        "I1 0 n1 DC 1m\n"
        "D1 n1 0 MD\n"
        "Q1 n1 n2 0 MQN\n"
        "M1 n1 n2 0 0 MMN\n"
        "J1 n1 n2 0 MJN\n"
        "E1 n3 0 n1 0 1\n"
        "F1 0 n3 V1 1\n"
        "G1 0 n3 n1 0 1m\n"
        "H1 n3 0 V1 1\n"
        "S1 n1 n3 n1 0 MSW\n"
        "W1 n1 n3 V1 MCSW\n"
        "X1 n1 0 n3 OA_IDEAL\n"
        ".model MR R(Rsh=1)\n"
        ".model MC C(Cap=1u)\n"
        ".model ML L(Ind=1m)\n"
        ".model MD D(Is=1e-14)\n"
        ".model MQN NPN(Bf=100)\n"
        ".model MQP PNP(Bf=100)\n"
        ".model MMN NMOS(Level=1)\n"
        ".model MMP PMOS(Level=1)\n"
        ".model MJN NJF(Beta=1e-4)\n"
        ".model MJP PJF(Beta=1e-4)\n"
        ".model MSW SW(Vt=2.5)\n"
        ".model MCSW CSW(It=1m)\n"
        ".op\n"
        ".end\n"
    )
    validate_netlist_safety(allowlist_probe)


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_opamp_and_transistor_do_not_emit_fake_zero_currents() -> None:
    netlist_result = NetlistResult(
        netlist=(
            "* opamp + npn + nmos op\n"
            "V1 in 0 DC 2.5\n"
            "R1 in inv 1k\n"
            "R2 inv out 2k\n"
            "X1 0 inv out OA_IDEAL\n"
            "Rload out 0 1k\n"
            "V2 vcc 0 DC 5\n"
            "Rb in b 10k\n"
            "Rc vcc c 1k\n"
            "Q1 c b 0 Q_NPN_GP\n"
            "Rd vcc d 1k\n"
            "M1 d in 0 0 M_NMOS_GP\n"
            ".subckt OA_IDEAL inp inn out\n"
            "Rin inp inn 1e12\n"
            "E1 out 0 inp inn 1e6\n"
            ".ends OA_IDEAL\n"
            ".model Q_NPN_GP NPN(Is=6.7f Bf=200 Vaf=100)\n"
            ".model M_NMOS_GP NMOS(Level=1 Vto=1 Kp=0.1)\n"
            ".op\n"
            ".end\n"
        ),
        nets={
            "in": ["w1"],
            "inv": ["w2"],
            "out": ["w3"],
            "vcc": ["w4"],
            "b": ["w5"],
            "c": ["w6"],
            "d": ["w7"],
            "0": ["w8"],
        },
        components={
            "V1": "c1",
            "R1": "c2",
            "R2": "c3",
            "X1": "c4",
            "Rload": "c5",
            "V2": "c6",
            "Rb": "c7",
            "Rc": "c8",
            "Q1": "c9",
            "Rd": "c10",
            "M1": "c11",
        },
    )
    res = run_simulation(netlist_result, OpAnalysis())
    assert res.errors == []
    traces_by_name = {trace.name: trace for trace in res.traces}
    assert traces_by_name["v(out)"].values[0] == pytest.approx(-5.0, abs=1e-3)
    assert traces_by_name["i(Rload)"].values[0] == pytest.approx(-0.005, abs=1e-5)
    for omitted in ("i(X1)", "i(Q1)", "i(M1)"):
        assert omitted not in traces_by_name
    for pin, expected_id in (
        ("C", "c9"),
        ("B", "c9"),
        ("E", "c9"),
    ):
        trace = traces_by_name[f"i(Q1:{pin})"]
        assert trace.component_id == expected_id
        assert trace.pin == pin
    for pin, expected_id in (
        ("D", "c11"),
        ("G", "c11"),
        ("S", "c11"),
    ):
        trace = traces_by_name[f"i(M1:{pin})"]
        assert trace.component_id == expected_id
        assert trace.pin == pin
    assert (
        traces_by_name["i(Q1:C)"].values[0]
        + traces_by_name["i(Q1:B)"].values[0]
        + traces_by_name["i(Q1:E)"].values[0]
    ) == pytest.approx(0.0, abs=1e-9)
    assert (
        traces_by_name["i(M1:D)"].values[0]
        + traces_by_name["i(M1:G)"].values[0]
        + traces_by_name["i(M1:S)"].values[0]
    ) == pytest.approx(0.0, abs=1e-9)


def test_oversized_netlist_rejected_before_disk_write(monkeypatch: pytest.MonkeyPatch) -> None:
    assert MAX_NETLIST_BYTES == 1_048_576

    def _fail_call(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("must not locate ngspice or create temp directory")

    monkeypatch.setattr(runner_module, "locate_ngspice", _fail_call)
    monkeypatch.setattr(runner_module.tempfile, "TemporaryDirectory", _fail_call)

    # Multibyte UTF-8 characters can exceed MAX_NETLIST_BYTES in bytes even below char count.
    header = "* test " + ("é" * 524_288) + "\n"
    oversized = NetlistResult(
        netlist=header + "V1 in 0 DC 5\nR1 in 0 1k\n.op\n.end\n",
        warnings=[Diagnostic(code="WIRE_DANGLING", message="Avertissement.")],
    )
    assert len(oversized.netlist.encode("utf-8")) > MAX_NETLIST_BYTES

    result = run_simulation(oversized, OpAnalysis())
    assert result.traces == []
    assert len(result.errors) == 1
    assert result.errors[0].code == "SIMULATION_FAILED"
    assert result.errors[0].targets == []
    assert "maximale" in result.errors[0].message.lower()
    assert result.warnings == oversized.warnings


def test_oversized_rawfile_rejected_before_reading(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert MAX_RAWFILE_BYTES == 128 * 1024 * 1024
    fake_exe = tmp_path / "ngspice_con.exe"
    raw_bytes = _divider_raw().encode("utf-8")
    raw_size = len(raw_bytes)

    def _write_raw(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        (Path(kwargs["cwd"]) / "output.raw").write_bytes(raw_bytes)
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    _patch_popen_from_run(monkeypatch, _write_raw)

    # Exact boundary succeeds.
    ok_res = run_simulation(
        _divider_netlist(),
        OpAnalysis(),
        ngspice_path=fake_exe,
        max_raw_bytes=raw_size,
    )
    assert ok_res.errors == []

    # One byte over max_raw_bytes must reject BEFORE calling raw_path.read_text().
    orig_read_text = Path.read_text

    def _forbid_read_raw(self: Path, *args: Any, **kwargs: Any) -> str:
        if self.name == "output.raw":
            raise AssertionError("read_text must not be called on oversized rawfile")
        return orig_read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", _forbid_read_raw)
    too_big = run_simulation(
        _divider_netlist(),
        OpAnalysis(),
        ngspice_path=fake_exe,
        max_raw_bytes=raw_size - 1,
    )
    assert too_big.traces == []
    assert len(too_big.errors) == 1
    assert too_big.errors[0].code == "SIMULATION_FAILED"
    assert too_big.errors[0].targets == []
    assert f"{raw_size} > {raw_size - 1}" in too_big.errors[0].message

    # stat() OSError is also surfaced cleanly as SIMULATION_FAILED.
    monkeypatch.undo()
    _patch_popen_from_run(monkeypatch, _write_raw)
    orig_stat = Path.stat

    def _failing_stat(self: Path, *args: Any, **kwargs: Any) -> Any:
        if self.name == "output.raw":
            raise OSError("stat failed")
        return orig_stat(self, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", _failing_stat)
    stat_err = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)
    assert len(stat_err.errors) == 1
    assert stat_err.errors[0].code == "SIMULATION_FAILED"
    assert "stat failed" in stat_err.errors[0].message


def test_run_simulation_forwards_max_points_and_validates_limits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"

    tran_raw_3pts = (
        "Title: * rc_tran\n"
        "Plotname: Transient Analysis\n"
        "Flags: real\n"
        "No. Variables: 3\n"
        "No. Points: 3\n"
        "Variables:\n"
        "\t0\ttime\ttime\n"
        "\t1\tv(in)\tvoltage\n"
        "\t2\tv(out)\tvoltage\n"
        "Values:\n"
        "0\t0.0\t0.0\t0.0\n"
        "1\t1e-3\t5.0\t3.16\n"
        "2\t5e-3\t5.0\t4.97\n"
    )
    tran_netlist = NetlistResult(
        netlist="* rc_tran\nV1 in 0 DC 5\nR1 in out 1k\n.tran 10u 5m\n.end\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2"},
    )

    def _write_tran_raw(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        (Path(kwargs["cwd"]) / "output.raw").write_text(tran_raw_3pts, encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    _patch_popen_from_run(monkeypatch, _write_tran_raw)

    res_exceeded = run_simulation(
        tran_netlist,
        TranAnalysis(stop_time=0.005),
        ngspice_path=fake_exe,
        max_points=2,
    )
    assert len(res_exceeded.errors) == 1
    assert res_exceeded.errors[0].code == "SIMULATION_FAILED"
    assert res_exceeded.errors[0].targets == []
    assert "3 > 2" in res_exceeded.errors[0].message

    # Invalid limits must fail early with SIMULATION_FAILED without locating ngspice.
    def _fail_locate() -> Path:
        raise AssertionError("locate_ngspice must not be called")

    monkeypatch.setattr(runner_module, "locate_ngspice", _fail_locate)
    for bad_timeout in (0.0, -1.0, float("nan"), float("inf"), True):
        res = run_simulation(_divider_netlist(), OpAnalysis(), timeout=bad_timeout)
        assert len(res.errors) == 1
        assert res.errors[0].code == "SIMULATION_FAILED"
        assert res.errors[0].targets == []

    for bad_limit in (0, -5, False, True):
        res_pts = run_simulation(_divider_netlist(), OpAnalysis(), max_points=bad_limit)
        assert len(res_pts.errors) == 1
        assert res_pts.errors[0].code == "SIMULATION_FAILED"
        assert res_pts.errors[0].targets == []

        res_bytes = run_simulation(_divider_netlist(), OpAnalysis(), max_raw_bytes=bad_limit)
        assert len(res_bytes.errors) == 1
        assert res_bytes.errors[0].code == "SIMULATION_FAILED"
        assert res_bytes.errors[0].targets == []


def test_run_simulation_allows_over_200k_points_by_default(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    points_cap = 200_000
    num_points = points_cap + 5
    rows = "\n".join(f"{idx}\t{idx * 1e-6:.6e}\t5.0" for idx in range(num_points))
    tran_raw_over_200k = (
        "Title: * high_density_tran\n"
        "Plotname: Transient Analysis\n"
        "Flags: real\n"
        "No. Variables: 2\n"
        f"No. Points: {num_points}\n"
        "Variables:\n"
        "\t0\ttime\ttime\n"
        "\t1\tv(out)\tvoltage\n"
        "Values:\n"
        f"{rows}\n"
    )
    assert len(tran_raw_over_200k.encode("utf-8")) < MAX_RAWFILE_BYTES

    tran_netlist = NetlistResult(
        netlist="* high_density_tran\nV1 out 0 DC 5\n.tran 1u 200m\n.end\n",
        nets={"out": ["w1"], "0": ["w2"]},
        components={"V1": "c1"},
    )

    def _write_raw(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        (Path(kwargs["cwd"]) / "output.raw").write_text(tran_raw_over_200k, encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    _patch_popen_from_run(monkeypatch, _write_raw)

    res_default = run_simulation(
        tran_netlist,
        TranAnalysis(stop_time=0.200005),
        ngspice_path=fake_exe,
    )
    assert res_default.errors == []
    assert res_default.axis is not None
    assert len(res_default.axis.values) == num_points
    assert len(res_default.traces) == 1
    assert len(res_default.traces[0].values) == num_points

    res_capped = run_simulation(
        tran_netlist,
        TranAnalysis(stop_time=0.200005),
        ngspice_path=fake_exe,
        max_points=points_cap,
    )
    assert len(res_capped.errors) == 1
    assert res_capped.errors[0].code == "SIMULATION_FAILED"
    assert f"{num_points} > {points_cap}" in res_capped.errors[0].message


def test_build_ngspice_env_sets_spice_scripts_when_spinit_exists(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("SPICE_SCRIPTS", raising=False)

    # bin/ layout (vendor/ngspice/bin/ngspice_con.exe)
    vendor_bin_root = tmp_path / "vendor_bin"
    bin_exe = vendor_bin_root / "bin" / "ngspice_con.exe"
    bin_exe.parent.mkdir(parents=True)
    bin_exe.write_bytes(b"")
    bin_scripts = vendor_bin_root / "share" / "ngspice" / "scripts"
    bin_scripts.mkdir(parents=True)
    (bin_scripts / "spinit").write_text("* spinit\n", encoding="utf-8")

    env_bin = runner_module._build_ngspice_env(bin_exe)
    assert "SPICE_ASCIIRAWFILE" not in env_bin
    assert env_bin["SPICE_SCRIPTS"] == str(bin_scripts.resolve())

    # Inherited SPICE_ASCIIRAWFILE=1 is stripped so ngspice uses binary rawfiles.
    monkeypatch.setenv("SPICE_ASCIIRAWFILE", "1")
    env_stripped = runner_module._build_ngspice_env(bin_exe)
    assert "SPICE_ASCIIRAWFILE" not in env_stripped
    monkeypatch.delenv("SPICE_ASCIIRAWFILE", raising=False)

    # Root layout (vendor/ngspice/ngspice_con.exe)
    vendor_flat_root = tmp_path / "vendor_flat"
    flat_exe = vendor_flat_root / "ngspice_con.exe"
    flat_exe.parent.mkdir(parents=True)
    flat_exe.write_bytes(b"")
    flat_scripts = vendor_flat_root / "share" / "ngspice" / "scripts"
    flat_scripts.mkdir(parents=True)
    (flat_scripts / "spinit").write_text("* spinit\n", encoding="utf-8")

    env_flat = runner_module._build_ngspice_env(flat_exe)
    assert env_flat["SPICE_SCRIPTS"] == str(flat_scripts.resolve())

    # Host SPICE_SCRIPTS environment variable is ignored when bundled spinit exists.
    custom_scripts = str(tmp_path / "custom_scripts")
    monkeypatch.setenv("SPICE_SCRIPTS", custom_scripts)
    env_override = runner_module._build_ngspice_env(bin_exe)
    assert env_override["SPICE_SCRIPTS"] == str(bin_scripts.resolve())

    # Missing spinit leaves SPICE_SCRIPTS unset even if set in host environment.
    bare_exe = tmp_path / "bare" / "ngspice_con.exe"
    bare_exe.parent.mkdir(parents=True)
    bare_exe.write_bytes(b"")
    env_bare_with_host = runner_module._build_ngspice_env(bare_exe)
    assert "SPICE_SCRIPTS" not in env_bare_with_host
    monkeypatch.delenv("SPICE_SCRIPTS", raising=False)
    env_bare = runner_module._build_ngspice_env(bare_exe)
    assert "SPICE_SCRIPTS" not in env_bare


def test_prepare_netlist_ac_instruments_non_vl_components_and_avoids_collisions() -> None:
    ac_analysis = AcAnalysis(
        input_source_id="c1",
        start_frequency=10.0,
        stop_frequency=1e5,
        points_per_decade=20,
    )
    netlist = NetlistResult(
        netlist=(
            "* ac_prepare_test\n"
            "* comment before subckt\n"
            "\n"
            ".subckt BUF a b\n"
            "R1 a b 10\n"
            ".ends BUF\n"
            "V1 in 0 DC 0 AC 1\n"
            "V__psice_sense_r1 __psice_sense_r1 0 DC 0\n"
            "L1 in n1 1m\n"
            "R1 n1 n2\n"
            "+ 1k\n"
            "C1 n2 0 100n\n"
            "D1 n2 0 DMOD\n"
            "I1 0 n2 DC 1m AC 0\n"
            "X1 n2 out BUF\n"
            ".model DMOD D\n"
            ".ac dec 20 10 100k\n"
            ".end\n"
        ),
        nets={
            "in": ["w1"],
            "n1": ["w2"],
            "n2": ["w3"],
            "out": ["w4"],
            "__psice_sense_r1": ["w5"],
            "0": ["w6"],
        },
        components={
            "V1": "c1",
            "V__psice_sense_r1": "c9",
            "L1": "c2",
            "R1": "c3",
            "C1": "c4",
            "D1": "c5",
            "I1": "c6",
            "X1": "c7",
        },
    )

    prepared_str = prepare_netlist(netlist, ac_analysis)
    prepared_exec, current_aliases, node_aliases = runner_module._prepare_netlist_for_execution(
        netlist, ac_analysis
    )
    assert prepared_str == prepared_exec

    lines = prepared_exec.splitlines()
    # Inside .subckt, R1 is untouched.
    assert lines[3:6] == [".subckt BUF a b", "R1 a b 10", ".ends BUF"]
    # V1 and L1 are not instrumented; R1 avoids collision with pre-existing __psice_sense_r1.
    assert "V__psice_sense_r1_1 n1 __psice_sense_r1_1 DC 0" in lines
    assert "R1 __psice_sense_r1_1 n2" in lines
    assert "+ 1k" in lines
    assert "V__psice_sense_c1 n2 __psice_sense_c1 DC 0" in lines
    assert "C1 __psice_sense_c1 0 100n" in lines
    assert "V__psice_sense_d1 n2 __psice_sense_d1 DC 0" in lines
    assert "D1 __psice_sense_d1 0 DMOD" in lines
    assert "V__psice_sense_i1 0 __psice_sense_i1 DC 0" in lines
    assert "I1 __psice_sense_i1 n2 DC 1m AC 0" in lines
    assert "X1 n2 out BUF" in lines
    # .save in AC with non-empty nets emits explicit v(<net>), i(V*/L*), and i(<sense_source>),
    # omitting `all`, dummy sense-node voltages, and @comp[...] tokens.
    save_start = lines.index(next(line for line in lines if line.startswith(".save ")))
    save_lines = lines[save_start:-1]
    assert save_lines == [
        ".save v(in) v(n1) v(n2) v(out) v(__psice_sense_r1) "
        "i(v1) i(v__psice_sense_r1) i(l1) i(v__psice_sense_r1_1) i(v__psice_sense_c1)",
        "+ i(v__psice_sense_d1) i(v__psice_sense_i1)",
    ]
    save_joined = " ".join(save_lines)
    assert "all" not in save_joined.split()
    for omitted_sense_v in (
        "v(__psice_sense_r1_1)",
        "v(__psice_sense_c1)",
        "v(__psice_sense_d1)",
        "v(__psice_sense_i1)",
    ):
        assert omitted_sense_v not in save_joined
    assert "@" not in save_joined
    assert current_aliases == {
        "v__psice_sense_r1_1": "R1",
        "v__psice_sense_c1": "C1",
        "v__psice_sense_d1": "D1",
        "v__psice_sense_i1": "I1",
    }
    assert node_aliases == {
        "__psice_sense_r1_1": "n1",
        "__psice_sense_c1": "n2",
        "__psice_sense_d1": "n2",
    }
    assert "__psice_sense_i1" not in node_aliases


def test_run_simulation_ac_mocked_maps_aliases(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    fake_exe.write_bytes(b"")

    ac_netlist = NetlistResult(
        netlist=(
            "* rc_ac\nV1 in 0 DC 0 AC 1\nR1 in out 1k\nC1 out 0 159.15n\n.ac dec 20 10 100k\n.end\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )
    ac_analysis = AcAnalysis(
        input_source_id="c1",
        start_frequency=10.0,
        stop_frequency=100_000.0,
        points_per_decade=20,
    )
    mock_ac_raw = (
        "Title: * rc_ac\n"
        "Plotname: AC Analysis\n"
        "Flags: complex\n"
        "No. Variables: 8\n"
        "No. Points: 1\n"
        "Variables:\n"
        "\t0\tfrequency\tfrequency\n"
        "\t1\tv(in)\tvoltage\n"
        "\t2\tv(__psice_sense_r1)\tvoltage\n"
        "\t3\tv(out)\tvoltage\n"
        "\t4\tv(__psice_sense_c1)\tvoltage\n"
        "\t5\ti(v1)\tcurrent\n"
        "\t6\ti(v__psice_sense_r1)\tcurrent\n"
        "\t7\ti(v__psice_sense_c1)\tcurrent\n"
        "Values:\n"
        "0\t1000.0,0.0\n"
        "\t1.0,0.0\n"
        "\t1.0,0.0\n"
        "\t0.5,-0.5\n"
        "\t0.5,-0.5\n"
        "\t-0.0005,-0.0005\n"
        "\t0.0005,0.0005\n"
        "\t0.0005,0.0005\n"
    )

    recorded_circuits: list[str] = []

    def _fake_run(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        cwd = Path(kwargs["cwd"])
        recorded_circuits.append((cwd / "circuit.cir").read_text(encoding="utf-8"))
        (cwd / "output.raw").write_text(mock_ac_raw, encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    _patch_popen_from_run(monkeypatch, _fake_run)

    res = run_simulation(ac_netlist, ac_analysis, ngspice_path=fake_exe)
    assert res.errors == []
    assert (
        ".save v(in) v(out) i(v1) i(v__psice_sense_r1) i(v__psice_sense_c1)\n"
        in recorded_circuits[0]
    )
    assert "@r1[i]" not in recorded_circuits[0]
    assert [t.name for t in res.traces] == ["v(in)", "v(out)", "i(V1)", "i(R1)", "i(C1)"]
    assert res.traces[3].values == [0.0005]
    assert res.traces[3].imag == [0.0005]

    # Singular matrix reporting an internal sense node maps back to the original net.
    def _singular_sense_node(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        return SimpleNamespace(
            returncode=0,
            stdout="",
            stderr="Warning: singular matrix:  check node __psice_sense_c1\n",
        )

    _patch_popen_from_run(monkeypatch, _singular_sense_node)
    res_singular = run_simulation(ac_netlist, ac_analysis, ngspice_path=fake_exe)
    assert len(res_singular.errors) == 1
    assert res_singular.errors[0].code == "SINGULAR_MATRIX"
    assert res_singular.errors[0].targets == [NetTarget(net="out")]


@pytest.mark.parametrize(
    "bad_analysis",
    [
        TranAnalysis.model_construct(kind="tran", stop_time=0.0, max_step=None),
        TranAnalysis.model_construct(kind="tran", stop_time=-1e-3, max_step=None),
        TranAnalysis.model_construct(kind="tran", stop_time=float("nan"), max_step=None),
        TranAnalysis.model_construct(kind="tran", stop_time=float("inf"), max_step=None),
        TranAnalysis.model_construct(kind="tran", stop_time=True, max_step=None),
        TranAnalysis.model_construct(kind="tran", stop_time=1e-3, max_step=0.0),
        TranAnalysis.model_construct(kind="tran", stop_time=1e-3, max_step=-1e-6),
        TranAnalysis.model_construct(kind="tran", stop_time=1e-3, max_step=float("nan")),
        TranAnalysis.model_construct(kind="tran", stop_time=1e-3, max_step=float("inf")),
        TranAnalysis.model_construct(kind="tran", stop_time=1e-3, max_step=True),
        DcAnalysis.model_construct(
            kind="dc", source_id="c1", start=float("nan"), stop=5.0, step=1.0
        ),
        DcAnalysis.model_construct(
            kind="dc", source_id="c1", start=0.0, stop=float("inf"), step=1.0
        ),
        DcAnalysis.model_construct(kind="dc", source_id="c1", start=True, stop=5.0, step=1.0),
        DcAnalysis.model_construct(kind="dc", source_id="c1", start=0.0, stop=5.0, step=0.0),
        DcAnalysis.model_construct(kind="dc", source_id="c1", start=0.0, stop=5.0, step=-1.0),
        DcAnalysis.model_construct(
            kind="dc", source_id="c1", start=0.0, stop=5.0, step=float("nan")
        ),
        AcAnalysis.model_construct(
            kind="ac",
            input_source_id="c1",
            start_frequency=0.0,
            stop_frequency=1000.0,
            points_per_decade=10,
        ),
        AcAnalysis.model_construct(
            kind="ac",
            input_source_id="c1",
            start_frequency=10.0,
            stop_frequency=float("inf"),
            points_per_decade=10,
        ),
        AcAnalysis.model_construct(
            kind="ac",
            input_source_id="c1",
            start_frequency=100_000.0,
            stop_frequency=10.0,
            points_per_decade=10,
        ),
        AcAnalysis.model_construct(
            kind="ac",
            input_source_id="c1",
            start_frequency=10.0,
            stop_frequency=1000.0,
            points_per_decade=0,
        ),
        AcAnalysis.model_construct(
            kind="ac",
            input_source_id="c1",
            start_frequency=10.0,
            stop_frequency=1000.0,
            points_per_decade=True,
        ),
        AcAnalysis.model_construct(
            kind="ac",
            input_source_id="c1",
            start_frequency=10.0,
            stop_frequency=1000.0,
            points_per_decade=10.5,
        ),
    ],
)
def test_run_simulation_rejects_invalid_analysis_bounds_upfront(
    bad_analysis: Analysis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _fail_call(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("ngspice must not be located or run for invalid analysis bounds")

    monkeypatch.setattr(runner_module, "locate_ngspice", _fail_call)
    _patch_popen_from_run(monkeypatch, _fail_call)

    warning = Diagnostic(code="MILLI_SUFFIX", message="Avertissement test.")
    netlist_result = NetlistResult(
        netlist="* bounds test\nV1 in 0 DC 5 AC 1\nR1 in 0 1k\n.end\n",
        nets={"in": ["w1"], "0": ["w2"]},
        components={"V1": "c1", "R1": "c2"},
        warnings=[warning],
    )
    res = run_simulation(netlist_result, bad_analysis)
    assert res.traces == []
    assert res.axis is None
    assert len(res.errors) == 1
    assert res.errors[0].code == "SIMULATION_FAILED"
    assert res.errors[0].targets == []
    assert res.warnings == [warning]


def test_run_simulation_ac_and_dc_source_not_found_checks_missing_and_non_source(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _fail_call(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("ngspice must not be located or run when source is missing")

    monkeypatch.setattr(runner_module, "locate_ngspice", _fail_call)
    _patch_popen_from_run(monkeypatch, _fail_call)

    warning = Diagnostic(code="MILLI_SUFFIX", message="Avertissement test.")
    netlist_result = _divider_netlist().model_copy(update={"warnings": [warning]})

    for bad_id in ("missing_source", "c2"):  # c2 is R1, not V*/I*
        res_ac = run_simulation(
            netlist_result,
            AcAnalysis(
                input_source_id=bad_id,
                start_frequency=10.0,
                stop_frequency=1000.0,
                points_per_decade=10,
            ),
        )
        assert res_ac.analysis == "ac"
        assert res_ac.errors == [
            Diagnostic(
                code="AC_SOURCE_NOT_FOUND",
                message="La source d'entrée de l'analyse AC est introuvable dans la netlist.",
                targets=[],
                params={"variant": "not_in_netlist"},
            )
        ]
        assert res_ac.warnings == [warning]

    res_dc_non_src = run_simulation(
        netlist_result,
        DcAnalysis(source_id="c2", start=0.0, stop=5.0, step=1.0),
    )
    assert res_dc_non_src.errors[0].code == "DC_SOURCE_NOT_FOUND"
    assert res_dc_non_src.warnings == [warning]


def test_run_simulation_validates_top_level_directives_before_ngspice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _fail_call(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("ngspice must not be located or run on directive validation error")

    monkeypatch.setattr(runner_module, "locate_ngspice", _fail_call)
    _patch_popen_from_run(monkeypatch, _fail_call)

    # Multiple directives.
    multi_dir = NetlistResult(
        netlist="* multi\nV1 in 0 DC 5\nR1 in 0 1k\n.op\n.ac dec 10 10 1k\n.end\n",
        nets={"in": ["w1"], "0": ["w2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    res_multi = run_simulation(multi_dir, OpAnalysis())
    assert res_multi.errors[0].code == "SIMULATION_FAILED"
    assert "plusieurs directives" in res_multi.errors[0].message.lower()

    # Mismatched directive kind.
    res_mismatch = run_simulation(
        _divider_netlist(),
        AcAnalysis(
            input_source_id="c1",
            start_frequency=10.0,
            stop_frequency=1000.0,
            points_per_decade=10,
        ),
    )
    assert res_mismatch.errors[0].code == "SIMULATION_FAILED"
    assert ".op" in res_mismatch.errors[0].message

    # Incomplete .dc directive.
    incomplete_dc = NetlistResult(
        netlist="* incomplete dc\nV1 in 0 DC 5\nR1 in 0 1k\n.dc\n.end\n",
        nets={"in": ["w1"], "0": ["w2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    res_inc_dc = run_simulation(
        incomplete_dc,
        DcAnalysis(source_id="c1", start=0.0, stop=5.0, step=1.0),
    )
    assert res_inc_dc.errors[0].code == "SIMULATION_FAILED"
    assert "incomplète" in res_inc_dc.errors[0].message.lower()

    # .dc targeting a different source (wrapped across + lines).
    wrong_dc_src = NetlistResult(
        netlist=(
            "* wrong dc src\nV1 in 0 DC 5\nV2 aux 0 DC 3\nR1 in aux 1k\n.dc\n+ V2 0 5 1\n.end\n"
        ),
        nets={"in": ["w1"], "aux": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "V2": "c2", "R1": "c3"},
    )
    res_wrong_dc = run_simulation(
        wrong_dc_src,
        DcAnalysis(source_id="c1", start=0.0, stop=5.0, step=1.0),
    )
    assert res_wrong_dc.errors[0].code == "SIMULATION_FAILED"
    assert "v2" in res_wrong_dc.errors[0].message.lower()
    assert "v1" in res_wrong_dc.errors[0].message.lower()


def test_run_simulation_injects_missing_directive_when_mocked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    fake_exe.write_bytes(b"")
    recorded_circuits: list[str] = []

    def _fake_run(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        cwd = Path(kwargs["cwd"])
        recorded_circuits.append((cwd / "circuit.cir").read_text(encoding="utf-8"))
        (cwd / "output.raw").write_text(_divider_raw(), encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    _patch_popen_from_run(monkeypatch, _fake_run)
    no_dir = NetlistResult(
        netlist="* no dir\nV1 in 0 DC 10\nR1 in out 1k\nR2 out 0 1k\n.end\n",
        nets=_divider_netlist().nets,
        components=_divider_netlist().components,
    )
    res = run_simulation(no_dir, OpAnalysis(), ngspice_path=fake_exe)
    assert res.errors == []
    assert "\n.op\n.save v(in) v(out) i(v1) @r1[i] @r2[i]\n.end\n" in recorded_circuits[0]


def test_prepare_netlist_injects_directives_ac1_and_normalizes_descending_dc() -> None:
    base_netlist = NetlistResult(
        netlist=(
            "* no directive\n"
            ".subckt BUF a b\n"
            "R1 a b 10\n"
            ".ends BUF\n"
            "V1 in 0 DC 5\n"
            "R1 in out 1k\n"
            "C1 out 0 100n\n"
            ".end\n"
            ".op\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )

    prep_op = prepare_netlist(base_netlist, OpAnalysis())
    assert prep_op.splitlines() == [
        "* no directive",
        ".subckt BUF a b",
        "R1 a b 10",
        ".ends BUF",
        "V1 in 0 DC 5",
        "R1 in out 1k",
        "C1 out 0 100n",
        ".op",
        ".save v(in) v(out) i(v1) @r1[i] @c1[i]",
        ".end",
    ]

    prep_tran_default = prepare_netlist(base_netlist, TranAnalysis(stop_time=0.005))
    assert ".tran 5e-06 0.005" in prep_tran_default.splitlines()

    prep_tran_max_step = prepare_netlist(base_netlist, TranAnalysis(stop_time=0.005, max_step=1e-5))
    assert ".tran 1e-05 0.005 0 1e-05" in prep_tran_max_step.splitlines()

    prep_ac = prepare_netlist(
        base_netlist,
        AcAnalysis(
            input_source_id="c1",
            start_frequency=10.0,
            stop_frequency=100_000.0,
            points_per_decade=20,
        ),
    )
    ac_lines = prep_ac.splitlines()
    assert "V1 in 0 DC 5 AC 1" in ac_lines
    assert ".ac dec 20 10 100000" in ac_lines
    assert "V__psice_sense_r1 in __psice_sense_r1 DC 0" in ac_lines
    assert ".save v(in) v(out) i(v1) i(v__psice_sense_r1) i(v__psice_sense_c1)" in ac_lines

    # Direct prepare_netlist with missing DcAnalysis source omits .dc injection cleanly.
    prep_dc_missing = prepare_netlist(
        base_netlist,
        DcAnalysis(source_id="missing", start=10.0, stop=0.0, step=2.0),
    )
    assert not any(line.startswith(".dc") for line in prep_dc_missing.splitlines())

    prep_dc_desc = prepare_netlist(
        base_netlist,
        DcAnalysis(source_id="c1", start=10.0, stop=0.0, step=2.5),
    )
    assert ".dc V1 10 0 -2.5" in prep_dc_desc.splitlines()

    # Existing .dc directive normalization edge cases for descending sweeps.
    dc_existing = NetlistResult(
        netlist="* dc\nV1 in 0 DC 0\nR1 in 0 1k\n.dc V1 10 0 +2.5 ; sweep\n.end\n",
        nets={"in": ["w1"], "0": ["w2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    prep_existing_desc = prepare_netlist(
        dc_existing, DcAnalysis(source_id="c1", start=10.0, stop=0.0, step=2.5)
    )
    assert ".dc V1 10 0 -2.5 ; sweep" in prep_existing_desc.splitlines()

    for unchanged_dc in (".dc V1 10 0 -2", ".dc V1 10 0 0", ".dc V1 10 0"):
        dc_unchanged = NetlistResult(
            netlist=f"* dc\nV1 in 0 DC 0\nR1 in 0 1k\n{unchanged_dc}\n.end\n",
            nets={"in": ["w1"], "0": ["w2"]},
            components={"V1": "c1", "R1": "c2"},
        )
        prep_u = prepare_netlist(
            dc_unchanged, DcAnalysis(source_id="c1", start=10.0, stop=0.0, step=2.0)
        )
        assert unchanged_dc in prep_u.splitlines()


def test_prepare_netlist_ac_excitation_and_wrapped_continuations() -> None:
    ac_analysis = AcAnalysis(
        input_source_id="c1",
        start_frequency=10.0,
        stop_frequency=1000.0,
        points_per_decade=5,
    )
    # Wrapped I1 input source without AC token gets AC 1 BEFORE sense-source wrapping;
    # wrapped R1 and R2 with <3 tokens on head line still get sense sources; collision avoided.
    wrapped_netlist = NetlistResult(
        netlist=(
            "* wrapped ac\n"
            "* orphan continuation on next line\n"
            "+ R_ORPHAN n1 0 1k\n"
            "I1\n"
            "+ 0\n"
            "+ n1 DC 1m\n"
            "R1\n"
            "* comment inside wrapped R1\n"
            "+ n1 n2 1k\n"
            "R2 n2\n"
            "+ __psice_sense_r1 1k\n"
            "R3 __psice_sense_r1 0 1k\n"
            ".end\n"
        ),
        nets={"n1": ["w1"], "n2": ["w2"], "0": ["w4"]},
        components={"I1": "c1", "R1": "c2", "R2": "c3", "R3": "c4"},
    )
    prepared, current_aliases, node_aliases = runner_module._prepare_netlist_for_execution(
        wrapped_netlist, ac_analysis
    )
    lines = prepared.splitlines()
    assert "V__psice_sense_i1 0 __psice_sense_i1 DC 0" in lines
    assert "I1 __psice_sense_i1 n1 DC 1m AC 1" in lines
    assert "V__psice_sense_r1 n1 __psice_sense_r1_1 DC 0" in lines
    assert "* comment inside wrapped R1" in lines
    assert "R1 __psice_sense_r1_1 n2 1k" in lines
    assert "V__psice_sense_r2 n2 __psice_sense_r2 DC 0" in lines
    assert "R2 __psice_sense_r2 __psice_sense_r1 1k" in lines
    assert current_aliases["v__psice_sense_i1"] == "I1"
    assert current_aliases["v__psice_sense_r1"] == "R1"
    assert current_aliases["v__psice_sense_r2"] == "R2"
    assert "__psice_sense_i1" not in node_aliases

    # Inline semicolon comment and trailing '* comment' + empty '+' on V1, plus malformed V1 < 3.
    v_comment_netlist = NetlistResult(
        netlist=(
            "* v comment\n"
            "V1 in 0 DC 5 ; supply\n"
            "* comment before empty continuation\n"
            "+ \n"
            "R1 in 0 1k\n"
            ".end\n"
        ),
        nets={"in": ["w1"], "0": ["w2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    prep_comment = prepare_netlist(v_comment_netlist, ac_analysis)
    assert "V1 in 0 DC 5 AC 1 ; supply" in prep_comment.splitlines()

    v_short = NetlistResult(
        netlist="* short\nV1 in\n.ac dec 5 10 1000\n.end\n",
        components={"V1": "c1"},
    )
    prep_short = prepare_netlist(v_short, ac_analysis)
    assert "V1 in" in prep_short.splitlines()


def test_extract_error_summary_filters_ngspice_boilerplate_and_default_param_warning(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    boilerplate_stdout = (
        "\nNote: No compatibility mode selected!\n\n"
        "Circuit: * test\n"
        'ASCII raw file "output.raw"\n'
        "Doing analysis at TEMP = 27.000000 and TNOM = 27.000000\n"
        "Using SPARSE 1.3 as Direct Linear Solver\n"
        "No. of Data Columns : 4  \n"
        "No. of Data Rows : 0\n"
        "Total analysis time (seconds) = 0.0004511\n"
        "Total elapsed time (seconds) = 0.008 \n"
        "Shared ngspice pages = 10\n"
        "Text (code) pages = 5\n"
        "Stack = 1\n"
        "Library pages = 2\n"
        "Total DRAM available = 32253.367 MB.\n"
        "DRAM currently available = 18552.047 MB.\n"
        "Maximum ngspice program size =   10.070 MB.\n"
        "Current ngspice program size =   10.070 MB.\n"
    )
    assert (
        runner_module._extract_error_summary(
            "Simulation interrupted due to error!\n",
            boilerplate_stdout,
        )
        is None
    )
    assert (
        runner_module._extract_error_summary(
            "Error on line 2 or its substitute:\nCurrent ngspice program size = 10 MB\n",
            boilerplate_stdout,
        )
        == "Error on line 2 or its substitute:"
    )

    fake_exe = tmp_path / "ngspice_con.exe"
    fake_exe.write_bytes(b"")

    # Zero exit code with "Warning, ngspice assumes default parameter(s)" fails cleanly.
    def _default_param_run(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        (Path(kwargs["cwd"]) / "output.raw").write_text("bogus", encoding="utf-8")
        return SimpleNamespace(
            returncode=0,
            stdout=boilerplate_stdout,
            stderr=(
                "Warning, ngspice assumes default parameter(s) for ac simulation\n"
                "    Check your input line '.ac dec 10 100k 10'\n"
            ),
        )

    _patch_popen_from_run(monkeypatch, _default_param_run)
    res_warn = run_simulation(
        NetlistResult(
            netlist="* ac\nV1 in 0 DC 0 AC 1\nR1 in 0 1k\n.ac dec 10 10 100k\n.end\n",
            nets={"in": ["w1"], "0": ["w2"]},
            components={"V1": "c1", "R1": "c2"},
        ),
        AcAnalysis(
            input_source_id="c1",
            start_frequency=10.0,
            stop_frequency=100_000.0,
            points_per_decade=10,
        ),
        ngspice_path=fake_exe,
    )
    assert len(res_warn.errors) == 1
    assert res_warn.errors[0].code == "SIMULATION_FAILED"
    assert "assumes default parameter(s)" in res_warn.errors[0].message.lower()

    # Zero exit code with missing rawfile and boilerplate stdout omits boilerplate summary.
    _patch_popen_from_run(
        monkeypatch,
        lambda cmd, **kwargs: SimpleNamespace(returncode=0, stdout=boilerplate_stdout, stderr=""),
    )
    res_no_raw = run_simulation(_divider_netlist(), OpAnalysis(), ngspice_path=fake_exe)
    assert res_no_raw.errors[0].code == "SIMULATION_FAILED"
    assert "program size" not in res_no_raw.errors[0].message.lower()
    assert "dram" not in res_no_raw.errors[0].message.lower()


def test_find_vl_loop_components_wrapped_and_3_edge_chain_and_post_safety(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 3-edge chain V1-V2-V3 exercises runner.py 2-core pruning already-removed edge guard.
    assert (
        runner_module._find_vl_loop_components(
            "Title\nV1 a b DC 5\nV2 b c DC 5\nV3 c d DC 5\n",
            {"V1": "c1", "V2": "c2", "V3": "c3"},
            set(),
        )
        == []
    )
    # Wrapped '+' continuation lines and .subckt internals handled accurately.
    assert runner_module._find_vl_loop_components(
        ("Title\n.subckt SUB x y\nV1 x y DC 1\n.ends SUB\nV1\n+ a 0 DC 10\nV2 a\n+ 0 DC 5\n"),
        {"V1": "c1", "V2": "c2"},
        {"c1"},
    ) == [("V1", "c1"), ("V2", "c2")]

    # Defense-in-depth post-preparation safety catch inside run_simulation.
    monkeypatch.setattr(
        runner_module,
        "_allocate_unique_name",
        lambda base, _used: "A_bad_sense" if base.startswith("V__psice_sense_") else base,
    )
    res_post_unsafe = run_simulation(
        NetlistResult(
            netlist="* rc\nV1 in 0 DC 0 AC 1\nR1 in 0 1k\n.ac dec 5 10 1k\n.end\n",
            nets={"in": ["w1"], "0": ["w2"]},
            components={"V1": "c1", "R1": "c2"},
        ),
        AcAnalysis(
            input_source_id="c1",
            start_frequency=10.0,
            stop_frequency=1000.0,
            points_per_decade=5,
        ),
    )
    assert len(res_post_unsafe.errors) == 1
    assert res_post_unsafe.errors[0].code == "SIMULATION_FAILED"


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_descending_dc_and_directive_injection_and_ac_default_warning() -> None:
    # 1. Descending DC sweep (V1: 10 -> 0 step 2) with positive step in .dc directive.
    desc_dc_netlist = NetlistResult(
        netlist="* desc dc\nV1 in 0 DC 0\nR1 in out 1k\nR2 out 0 1k\n.dc V1 10 0 2\n.end\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "R2": "c3"},
    )
    res_desc = run_simulation(
        desc_dc_netlist,
        DcAnalysis(source_id="c1", start=10.0, stop=0.0, step=2.0),
    )
    assert res_desc.errors == []
    assert res_desc.axis is not None
    assert res_desc.axis.values == pytest.approx([10.0, 8.0, 6.0, 4.0, 2.0, 0.0])
    traces_desc = {t.name: t for t in res_desc.traces}
    assert traces_desc["v(out)"].values == pytest.approx([5.0, 4.0, 3.0, 2.0, 1.0, 0.0])

    # 2. Descending current-source DC sweep without .dc directive (auto-injected).
    desc_isrc_netlist = NetlistResult(
        netlist="* desc i dc no dir\nI1 0 out DC 0\nR1 out 0 1k\n.end\n",
        nets={"out": ["w1"], "0": ["w2"]},
        components={"I1": "c1", "R1": "c2"},
    )
    res_isrc_desc = run_simulation(
        desc_isrc_netlist,
        DcAnalysis(source_id="c1", start=10e-3, stop=0.0, step=2.5e-3),
    )
    assert res_isrc_desc.errors == []
    assert res_isrc_desc.axis is not None
    assert res_isrc_desc.axis.name == "I1"
    assert res_isrc_desc.axis.unit == "A"
    assert res_isrc_desc.axis.values == pytest.approx([10e-3, 7.5e-3, 5e-3, 2.5e-3, 0.0])

    # 3. Single-point DC sweep (start == stop).
    res_eq_dc = run_simulation(
        NetlistResult(
            netlist="* eq dc\nV1 in 0 DC 0\nR1 in 0 1k\n.end\n",
            nets={"in": ["w1"], "0": ["w2"]},
            components={"V1": "c1", "R1": "c2"},
        ),
        DcAnalysis(source_id="c1", start=5.0, stop=5.0, step=1.0),
    )
    assert res_eq_dc.errors == []
    assert res_eq_dc.axis is not None
    assert res_eq_dc.axis.values == pytest.approx([5.0])

    # 4. Directive-less netlists for .op, .tran, and .ac (without AC 1 on V1) + wrapped '+' lines.
    no_dir_op = NetlistResult(
        netlist="* no dir op\nV1 in 0 DC 10\nR1 in out 1k\nR2 out 0 1k\n.end\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "R2": "c3"},
    )
    res_op = run_simulation(no_dir_op, OpAnalysis())
    assert res_op.errors == []
    assert {t.name: t.values[0] for t in res_op.traces}["v(out)"] == pytest.approx(5.0)

    no_dir_tran = NetlistResult(
        netlist=(
            "* no dir tran\nV1 in 0 PULSE(0 5 0 1n 1n 10m 20m)\nR1 in out 1k\nC1 out 0 1u\n.end\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )
    res_tran = run_simulation(no_dir_tran, TranAnalysis(stop_time=0.005, max_step=1e-5))
    assert res_tran.errors == []
    assert res_tran.axis is not None
    assert res_tran.axis.values[-1] == pytest.approx(0.005)

    no_dir_ac_wrapped = NetlistResult(
        netlist=("* no dir ac wrapped\nV1 in 0 DC 5\nR1\n+ in out 1k\nC1 out\n+ 0 159.15n\n.end\n"),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )
    res_ac = run_simulation(
        no_dir_ac_wrapped,
        AcAnalysis(
            input_source_id="c1",
            start_frequency=10.0,
            stop_frequency=100_000.0,
            points_per_decade=20,
        ),
    )
    assert res_ac.errors == []
    ac_traces = {t.name: t for t in res_ac.traces}
    assert ac_traces["v(in)"].values[0] == pytest.approx(1.0)
    assert ac_traces["i(R1)"].values == pytest.approx(ac_traces["i(C1)"].values, abs=1e-12)
    assert ac_traces["i(R1)"].imag == pytest.approx(ac_traces["i(C1)"].imag, abs=1e-12)

    # 5. Real ngspice with inverted .ac directive inside netlist triggers default-parameter failure.
    bad_ac_dir = NetlistResult(
        netlist="* rev ac\nV1 in 0 DC 0 AC 1\nR1 in 0 1k\n.ac dec 10 100k 10\n.end\n",
        nets={"in": ["w1"], "0": ["w2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    res_bad_ac = run_simulation(
        bad_ac_dir,
        AcAnalysis(
            input_source_id="c1",
            start_frequency=10.0,
            stop_frequency=100_000.0,
            points_per_decade=10,
        ),
    )
    assert len(res_bad_ac.errors) == 1
    assert res_bad_ac.errors[0].code == "SIMULATION_FAILED"
    assert "assumes default parameter(s)" in res_bad_ac.errors[0].message.lower()


@pytest.mark.parametrize(
    "bad_net_name",
    [
        "",
        "out)\n.control\nshell calc\n.endc",
        "out;echo hi",
        "out bad",
        "out\tbad",
        "out(1)",
        "out)v(in",
        "out\x01",
        "out\x7f",
    ],
)
def test_prepare_netlist_rejects_unsafe_net_keys(
    bad_net_name: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _fail_call(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("ngspice must not be located or invoked for unsafe net names")

    monkeypatch.setattr(runner_module, "locate_ngspice", _fail_call)
    _patch_popen_from_run(monkeypatch, _fail_call)

    netlist_result = NetlistResult(
        netlist="* safe body\nV1 in 0 DC 5\nR1 in 0 1k\n.op\n.end\n",
        nets={bad_net_name: ["w1"], "0": ["w2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    with pytest.raises(UnsafeNetlistError) as exc_info:
        prepare_netlist(netlist_result)
    assert exc_info.value.user_message

    result = run_simulation(netlist_result, OpAnalysis())
    assert result.traces == []
    assert len(result.errors) == 1
    assert result.errors[0].code == "SIMULATION_FAILED"
    assert result.errors[0].message == exc_info.value.user_message


def test_prepare_netlist_explicit_save_tokens_dedup_idempotency_and_fallback() -> None:
    # 1. Explicit nets emit user voltages + currents and skip all, ground 0, Q*, M*, X*.
    subckt_netlist = NetlistResult(
        netlist=(
            "* explicit save\n"
            ".subckt OA_IDEAL inp inn out\n"
            "Rin inp inn 1e12\n"
            "E1 out 0 inp inn 1e6\n"
            ".ends OA_IDEAL\n"
            "V1 Vin 0 DC 5\n"
            "L1 Vin N_Mid 1m\n"
            "R1 N_Mid Out 1k\n"
            "C1 Out 0 1u\n"
            "D1 Out 0 DMOD\n"
            "I1 0 Out DC 1m\n"
            "Q1 Out Vin 0 QMOD\n"
            "M1 Out Vin 0 0 MMOD\n"
            "X1 Vin 0 Out OA_IDEAL\n"
            ".model DMOD D\n"
            ".model QMOD NPN\n"
            ".model MMOD NMOS\n"
            ".op\n"
            ".end\n"
        ),
        nets={"Vin": ["w1"], "N_Mid": ["w2"], "Out": ["w3"], "0": ["w4"]},
        components={
            "V1": "c1",
            "L1": "c2",
            "R1": "c3",
            "C1": "c4",
            "D1": "c5",
            "I1": "c6",
            "Q1": "c7",
            "M1": "c8",
            "X1": "c9",
        },
    )
    prepared_explicit = prepare_netlist(subckt_netlist)
    save_tokens = [
        tok
        for line in prepared_explicit.splitlines()
        if line.startswith((".save", "+ "))
        for tok in line.split()[1:]
    ]
    assert save_tokens == [
        "v(vin)",
        "v(n_mid)",
        "v(out)",
        "i(v1)",
        "i(l1)",
        "@r1[i]",
        "@c1[i]",
        "@d1[id]",
        "@i1[current]",
        "@q1[ic]",
        "@q1[ib]",
        "@q1[ie]",
        "@m1[id]",
        "@m1[ig]",
        "@m1[is]",
        "@m1[ib]",
    ]
    assert "all" not in save_tokens
    assert "v(0)" not in save_tokens

    # Idempotent when re-prepared with existing explicit .save tokens.
    re_prepared = prepare_netlist(
        NetlistResult(
            netlist=prepared_explicit,
            nets=subckt_netlist.nets,
            components=subckt_netlist.components,
        )
    )
    assert re_prepared == prepared_explicit

    # Existing partial .save (mixed case) only appends missing tokens.
    partial_save = NetlistResult(
        netlist=("* partial\nV1 Vin 0 DC 5\nR1 Vin Out 1k\n.op\n.save v(VIN) I(V1)\n.end\n"),
        nets={"Vin": ["w1"], "Out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2"},
    )
    prep_partial = prepare_netlist(partial_save)
    assert ".save v(VIN) I(V1)" in prep_partial.splitlines()
    assert ".save v(out) @r1[i]" in prep_partial.splitlines()

    # 2. In .ac with explicit nets, uninstrumented R_MISSING (absent from netlist) is skipped
    #    cleanly, while instrumented components emit i(v__psice_sense_*) and no @comp[...].
    ac_netlist = NetlistResult(
        netlist="* ac\nV1 in 0 DC 0 AC 1\nR1 in out 1k\n.ac dec 5 10 1000\n.end\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "R_MISSING": "c3"},
    )
    ac_prep = prepare_netlist(
        ac_netlist,
        AcAnalysis(
            input_source_id="c1",
            start_frequency=10.0,
            stop_frequency=1000.0,
            points_per_decade=5,
        ),
    )
    assert ".save v(in) v(out) i(v1) i(v__psice_sense_r1)" in ac_prep.splitlines()
    assert "r_missing" not in ac_prep.lower()

    # 3. Ground-only nets dict emits only component tokens (no v(0)), or nothing if none.
    ground_only_with_v = prepare_netlist(
        NetlistResult(
            netlist="* gnd\nV1 0 0 DC 0\n.op\n.end\n",
            nets={"0": ["w0"]},
            components={"V1": "c1"},
        )
    )
    assert ".save i(v1)" in ground_only_with_v.splitlines()

    ground_only_no_comp = prepare_netlist(
        NetlistResult(
            netlist="* gnd only\nV1 0 0 DC 0\n.op\n.end\n",
            nets={"0": ["w0"]},
            components={"X1": "c1"},
        )
    )
    assert not any(line.startswith(".save") for line in ground_only_no_comp.splitlines())


def test_normalize_dc_step_line_inspects_netlist_bounds_and_spice_suffixes() -> None:
    # Analysis ascending (-5 -> 5) vs descending netlist bounds (5 -> -5): must flip to -1.
    desc_netlist_asc_analysis = NetlistResult(
        netlist="* dc mismatch\nV1 in 0 DC 0\nR1 in 0 1k\n.dc V1 5 -5 1\n.end\n",
        nets={"in": ["w1"], "0": ["w2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    prep_desc = prepare_netlist(
        desc_netlist_asc_analysis,
        DcAnalysis(source_id="c1", start=-5.0, stop=5.0, step=1.0),
    )
    assert ".dc V1 5 -5 -1" in prep_desc.splitlines()

    # Analysis descending (5 -> -5) vs ascending netlist bounds (-5 -> 5): must stay +1.
    asc_netlist_desc_analysis = NetlistResult(
        netlist="* dc mismatch 2\nV1 in 0 DC 0\nR1 in 0 1k\n.dc V1 -5 5 1\n.end\n",
        nets={"in": ["w1"], "0": ["w2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    prep_asc = prepare_netlist(
        asc_netlist_desc_analysis,
        DcAnalysis(source_id="c1", start=5.0, stop=-5.0, step=1.0),
    )
    assert ".dc V1 -5 5 1" in prep_asc.splitlines()

    # Ascending netlist bounds with negative step: must flip to positive.
    asc_neg_step = NetlistResult(
        netlist="* dc asc neg\nV1 in 0 DC 0\nR1 in 0 1k\n.dc V1 -5 5 -1\n.end\n",
        nets={"in": ["w1"], "0": ["w2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    prep_asc_pos = prepare_netlist(
        asc_neg_step,
        DcAnalysis(source_id="c1", start=-5.0, stop=5.0, step=1.0),
    )
    assert ".dc V1 -5 5 1" in prep_asc_pos.splitlines()

    # SPICE suffixes, units, and inline ';' comments supported cleanly.
    assert (
        runner_module._normalize_dc_step_line([".dc", "V1", "10", "5m", "+1m;note"])
        == ".dc V1 10 5m -1m;note"
    )
    assert (
        runner_module._normalize_dc_step_line([".dc", "V1", "1u", "10k", "-500mV;note"])
        == ".dc V1 1u 10k 500mV;note"
    )
    assert (
        runner_module._normalize_dc_step_line([".dc", "V1", "10Meg", "-5", "1k"])
        == ".dc V1 10Meg -5 -1k"
    )

    # Equal bounds, zero step, overflow, and non-numeric tokens fall back cleanly (None).
    assert runner_module._normalize_dc_step_line([".dc", "V1", "5", "5", "1"]) is None
    assert runner_module._normalize_dc_step_line([".dc", "V1", "5", "0", "0m"]) is None
    assert runner_module._normalize_dc_step_line([".dc", "V1", "5", "0", "-0"]) is None
    assert runner_module._normalize_dc_step_line([".dc", "V1", "vstart", "5", "1"]) is None
    assert runner_module._normalize_dc_step_line([".dc", "V1", "10", "{stop}", "1"]) is None
    assert runner_module._normalize_dc_step_line([".dc", "V1", "10", "0", "{step}"]) is None
    assert runner_module._normalize_dc_step_line([".dc", "V1", "1e999", "0", "1"]) is None
    assert runner_module._normalize_dc_step_line([".dc", "V1", "1kk", "0", "1"]) is None


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_explicit_save_excludes_subckt_and_sense_nodes_and_supports_100k_tran(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    oa_generic_subckt = (
        ".subckt OA_GENERIC inp inn out vp vn\n"
        "Rin inp inn 2Meg\n"
        "Gm 0 int inp inn 1m\n"
        "Rint int 0 100Meg\n"
        "Cint int 0 159p\n"
        "Vcp vp cp DC 2\n"
        "Vcn cn vn DC 2\n"
        "Dp int cp DCLAMP\n"
        "Dn cn int DCLAMP\n"
        "Eout o1 0 int 0 1\n"
        "Rout o1 out 75\n"
        ".model DCLAMP D(Is=1e-14)\n"
        ".ends OA_GENERIC\n"
    )
    opamp_circuit = (
        "* opamp inverting circuit\n"
        "V1 vp 0 DC 15\n"
        "V2 vn 0 DC -15\n"
        "V3 in 0 DC 0.5 AC 1\n"
        "R1 in inv 1k\n"
        "R2 inv out 10k\n"
        "X1 0 inv out vp vn OA_GENERIC\n"
        "Rload out 0 10k\n"
        f"{oa_generic_subckt}"
    )

    recorded_raw_headers: list[str] = []
    orig_parse = runner_module.parse_ngspice_output

    def _capture_raw(raw_output: str | bytes, *args: Any, **kwargs: Any) -> SimulationResult:
        if isinstance(raw_output, bytes):
            header_bytes = raw_output.split(b"Binary:", 1)[0].split(b"Values:", 1)[0]
            header_text = header_bytes.decode("latin-1", errors="replace")
        else:
            header_text = raw_output.split("Values:", 1)[0].split("Binary:", 1)[0]
        recorded_raw_headers.append(header_text)
        return orig_parse(raw_output, *args, **kwargs)

    monkeypatch.setattr(runner_module, "parse_ngspice_output", _capture_raw)

    # 1. With nets provided in .op and .ac: rawfile must NOT contain X1 internal or sense nodes.
    op_with_nets = NetlistResult(
        netlist=f"{opamp_circuit}.op\n.end\n",
        nets={"vp": ["w1"], "vn": ["w2"], "in": ["w3"], "inv": ["w4"], "out": ["w5"], "0": ["w6"]},
        components={
            "V1": "c1",
            "V2": "c2",
            "V3": "c3",
            "R1": "c4",
            "R2": "c5",
            "X1": "c6",
            "Rload": "c7",
        },
    )
    res_op = run_simulation(op_with_nets, OpAnalysis())
    assert res_op.errors == []
    op_header = recorded_raw_headers[-1].lower()
    for internal_var in ("x1.int", "x1.cp", "x1.cn", "x1.o1", "v.x1.vcp", "e.x1.eout"):
        assert internal_var not in op_header
    assert {t.name: t.values[0] for t in res_op.traces}["v(out)"] == pytest.approx(-5.0, abs=1e-3)

    ac_with_nets = NetlistResult(
        netlist=f"{opamp_circuit}.ac dec 5 10 1k\n.end\n",
        nets=op_with_nets.nets,
        components=op_with_nets.components,
    )
    res_ac = run_simulation(
        ac_with_nets,
        AcAnalysis(
            input_source_id="c3",
            start_frequency=10.0,
            stop_frequency=1000.0,
            points_per_decade=5,
        ),
    )
    assert res_ac.errors == []
    ac_header = recorded_raw_headers[-1].lower()
    assert "x1.int" not in ac_header
    assert "v(__psice_sense_" not in ac_header
    assert "i(v__psice_sense_r1)" in ac_header

    # 2. Raw netlist fallback (empty nets={}) still uses `.save all` and includes X1 nodes in raw.
    raw_fallback = NetlistResult(
        netlist=f"{opamp_circuit}.op\n.end\n",
        nets={},
        components={"V3": "c3", "R1": "c4", "X1": "c6"},
    )
    assert ".save all @r1[i]" in prepare_netlist(raw_fallback)
    res_raw_fb = run_simulation(raw_fallback, OpAnalysis())
    assert res_raw_fb.errors == []
    assert "v(x1.int)" in recorded_raw_headers[-1].lower()

    # 3. 100,000+ point .tran circuit with .subckt op-amp succeeds cleanly under MAX_RAWFILE_BYTES.
    monkeypatch.undo()
    tran_100k_netlist = NetlistResult(
        netlist=(
            "* 120k point opamp tran\n"
            "V1 vp 0 DC 15\n"
            "V2 vn 0 DC -15\n"
            "V3 in 0 SIN(0 0.5 1k)\n"
            "R1 in inv 1k\n"
            "R2 inv out 10k\n"
            "X1 0 inv out vp vn OA_GENERIC\n"
            "Rload out 0 10k\n"
            f"{oa_generic_subckt}"
            ".tran 100n 12m 0 100n\n"
            ".end\n"
        ),
        nets=op_with_nets.nets,
        components=op_with_nets.components,
    )
    res_100k = run_simulation(
        tran_100k_netlist,
        TranAnalysis(stop_time=0.012, max_step=1e-7),
        timeout=30.0,
    )
    assert res_100k.errors == []
    assert res_100k.axis is not None
    assert len(res_100k.axis.values) > 100_000
    assert len(res_100k.axis.values) <= 200_000
    traces_100k = {t.name: t for t in res_100k.traces}
    assert "i(X1)" not in traces_100k
    assert min(traces_100k["v(out)"].values) == pytest.approx(-5.0, abs=0.05)
    assert max(traces_100k["v(out)"].values) == pytest.approx(5.0, abs=0.05)

    # 4. Real ngspice DC sweeps with netlist bounds overriding DcAnalysis polarity.
    dc_desc_netlist = NetlistResult(
        netlist="* dc 5 to -5\nV1 in 0 DC 0\nR1 in 0 1k\n.dc V1 5 -5 2.5\n.end\n",
        nets={"in": ["w1"], "0": ["w2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    res_dc_desc = run_simulation(
        dc_desc_netlist,
        DcAnalysis(source_id="c1", start=-5.0, stop=5.0, step=2.5),
    )
    assert res_dc_desc.errors == []
    assert res_dc_desc.axis is not None
    assert res_dc_desc.axis.values == pytest.approx([5.0, 2.5, 0.0, -2.5, -5.0])

    dc_asc_neg = NetlistResult(
        netlist="* dc -5 to 5 neg step\nV1 in 0 DC 0\nR1 in 0 1k\n.dc V1 -5 5 -2.5\n.end\n",
        nets={"in": ["w1"], "0": ["w2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    res_dc_asc = run_simulation(
        dc_asc_neg,
        DcAnalysis(source_id="c1", start=-5.0, stop=5.0, step=2.5),
    )
    assert res_dc_asc.errors == []
    assert res_dc_asc.axis is not None
    assert res_dc_asc.axis.values == pytest.approx([-5.0, -2.5, 0.0, 2.5, 5.0])


def test_tran_analysis_points_validation_and_directive() -> None:
    base_netlist = NetlistResult(
        netlist="* rc\nV1 in 0 DC 5\nR1 in out 1k\nC1 out 0 100n\n.end\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )
    prep_points = prepare_netlist(base_netlist, TranAnalysis(stop_time=0.005, points=500))
    assert ".tran 1e-05 0.005 0 1e-05" in prep_points.splitlines()

    prep_both = prepare_netlist(
        base_netlist,
        TranAnalysis(stop_time=0.005, points=200, max_step=1e-5),
    )
    assert ".tran 1e-05 0.005 0 1e-05" in prep_both.splitlines()

    invalid_points = TranAnalysis.model_construct(kind="tran", stop_time=0.005, points=0)
    res_invalid = run_simulation(base_netlist, invalid_points)
    assert len(res_invalid.errors) == 1
    assert res_invalid.errors[0].code == "SIMULATION_FAILED"
    assert "nombre de points" in res_invalid.errors[0].message


def test_switch_current_measurement_prepares_sense_source() -> None:
    switch_netlist = NetlistResult(
        netlist=(
            "* switch\n"
            "V1 in 0 5\n"
            "S1 in out 0 0 SW_CLOSED\n"
            "R1 out 0 1k\n"
            ".model SW_CLOSED SW(Vt=-0.5 Ron=1m Roff=1G)\n"
            ".end\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "v1", "S1": "s1", "R1": "r1"},
    )
    for analysis in (OpAnalysis(), TranAnalysis(stop_time=1e-3)):
        prepared = prepare_netlist(switch_netlist, analysis)
        lines = prepared.splitlines()
        assert "V__psice_sense_s1 in __psice_sense_s1 DC 0" in lines
        assert "S1 __psice_sense_s1 out 0 0 SW_CLOSED" in lines
        assert ".save v(in) v(out) i(v1) i(v__psice_sense_s1) @r1[i]" in lines


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_switch_current_in_op_and_tran() -> None:
    closed_netlist = NetlistResult(
        netlist=(
            "* closed switch\n"
            "V1 in 0 5\n"
            "S1 in out 0 0 SW_CLOSED\n"
            "R1 out 0 1k\n"
            ".model SW_CLOSED SW(Vt=-0.5 Ron=1m Roff=1G)\n"
            ".op\n"
            ".end\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "v1", "S1": "s1", "R1": "r1"},
    )
    res_op = run_simulation(closed_netlist, OpAnalysis())
    assert res_op.errors == []
    op_traces = {t.name: t for t in res_op.traces}
    assert op_traces["i(S1)"].values[0] == pytest.approx(5e-3, rel=1e-4)
    assert op_traces["i(S1)"].values[0] == pytest.approx(op_traces["i(R1)"].values[0], rel=1e-6)

    open_netlist = NetlistResult(
        netlist=(
            "* open switch\n"
            "V1 in 0 5\n"
            "S1 in out 0 0 SW_OPEN\n"
            "R1 out 0 1k\n"
            ".model SW_OPEN SW(Vt=0.5 Ron=1m Roff=1G)\n"
            ".tran 1m 5m\n"
            ".end\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "v1", "S1": "s1", "R1": "r1"},
    )
    res_tran = run_simulation(open_netlist, TranAnalysis(stop_time=5e-3))
    assert res_tran.errors == []
    tran_traces = {t.name: t for t in res_tran.traces}
    assert tran_traces["i(S1)"].values[-1] == pytest.approx(5e-9, rel=1e-3)


def test_transistor_pin_current_save_tokens_and_ac_exclusion() -> None:
    netlist = NetlistResult(
        netlist=(
            "* bjt and mosfet\n"
            "V1 vcc 0 5\n"
            "Rb vcc b 47k\n"
            "Rc vcc c 1k\n"
            "Q1 c b 0 Q_NPN_GP\n"
            "Rg vcc g 10k\n"
            "Rd vcc d 1k\n"
            "M1 d g 0 0 M_NMOS_GP\n"
            ".model Q_NPN_GP NPN(Is=6.7f Bf=200 Vaf=100)\n"
            ".model M_NMOS_GP NMOS(Level=1 Vto=2 Kp=0.1)\n"
            ".end\n"
        ),
        nets={"vcc": ["w1"], "b": ["w2"], "c": ["w3"], "g": ["w4"], "d": ["w5"], "0": ["w6"]},
        components={
            "V1": "v1",
            "Rb": "rb",
            "Rc": "rc",
            "Q1": "q1",
            "Rg": "rg",
            "Rd": "rd",
            "M1": "m1",
        },
    )
    prepared_op = prepare_netlist(netlist, OpAnalysis())
    for token in (
        "@q1[ic]",
        "@q1[ib]",
        "@q1[ie]",
        "@m1[id]",
        "@m1[ig]",
        "@m1[is]",
        "@m1[ib]",
    ):
        assert token in prepared_op

    prepared_ac = prepare_netlist(
        netlist,
        AcAnalysis(input_source_id="v1", start_frequency=10.0, stop_frequency=1000.0),
    )
    for token in (
        "@q1[ic]",
        "@q1[ib]",
        "@q1[ie]",
        "@m1[id]",
        "@m1[ig]",
        "@m1[is]",
        "@m1[ib]",
    ):
        assert token not in prepared_ac


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_transistor_pin_currents_in_op_tran_and_dc() -> None:
    netlist = NetlistResult(
        netlist=(
            "* npn and nmos pin currents\n"
            "V1 vcc 0 DC 5\n"
            "Rb vcc b 47k\n"
            "Rc vcc c 1k\n"
            "Q1 c b 0 Q_NPN_GP\n"
            "Rg vcc g 10k\n"
            "Rd vcc d 1k\n"
            "M1 d g 0 0 M_NMOS_GP\n"
            ".model Q_NPN_GP NPN(Is=6.7f Bf=200 Vaf=100)\n"
            ".model M_NMOS_GP NMOS(Level=1 Vto=2 Kp=0.1)\n"
            ".end\n"
        ),
        nets={"vcc": ["w1"], "b": ["w2"], "c": ["w3"], "g": ["w4"], "d": ["w5"], "0": ["w6"]},
        components={
            "V1": "v1",
            "Rb": "rb",
            "Rc": "rc",
            "Q1": "q1",
            "Rg": "rg",
            "Rd": "rd",
            "M1": "m1",
        },
    )
    for analysis in (
        OpAnalysis(),
        TranAnalysis(stop_time=1e-3),
        DcAnalysis(source_id="v1", start=0.0, stop=5.0, step=2.5),
    ):
        res = run_simulation(netlist, analysis)
        assert res.errors == []
        by_name = {t.name: t for t in res.traces}
        assert "i(M1:B)" not in by_name
        assert by_name["i(Q1:C)"].values[-1] > 0.0
        assert by_name["i(Q1:B)"].values[-1] > 0.0
        assert by_name["i(Q1:E)"].values[-1] < 0.0
        assert by_name["i(M1:D)"].values[-1] > 0.0
        assert by_name["i(M1:S)"].values[-1] < 0.0
        for ic, ib, ie in zip(
            by_name["i(Q1:C)"].values,
            by_name["i(Q1:B)"].values,
            by_name["i(Q1:E)"].values,
            strict=True,
        ):
            assert ic + ib + ie == pytest.approx(0.0, abs=1e-9)
        for id_, ig, is_ in zip(
            by_name["i(M1:D)"].values,
            by_name["i(M1:G)"].values,
            by_name["i(M1:S)"].values,
            strict=True,
        ):
            assert id_ + ig + is_ == pytest.approx(0.0, abs=1e-9)

    res_ac = run_simulation(
        netlist,
        AcAnalysis(input_source_id="v1", start_frequency=10.0, stop_frequency=1000.0),
    )
    assert res_ac.errors == []
    ac_names = {t.name for t in res_ac.traces}
    assert "i(Q1:C)" not in ac_names
    assert "i(M1:D)" not in ac_names


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_mosfet_switching_transient_includes_substrate_current() -> None:
    netlist = NetlistResult(
        netlist=(
            "* pulsed nmos with Cbd=20p\n"
            "V1 vdd 0 10\n"
            "R1 vdd d 100\n"
            "Vg g 0 PULSE(0 10 1u 10n 10n 2u 4u)\n"
            "M1 d g 0 0 M_NMOS_GP\n"
            ".model M_NMOS_GP NMOS(Level=1 Vto=2 Kp=0.1 Lambda=0.01 "
            "Rd=1 Rs=0.5 Cgso=50p Cgdo=10p Cbd=20p)\n"
            ".end\n"
        ),
        nets={"vdd": ["w1"], "d": ["w2"], "g": ["w3"], "0": ["w4"]},
        components={"V1": "v1", "R1": "r1", "Vg": "vg", "M1": "m1"},
    )
    res = run_simulation(netlist, TranAnalysis(stop_time=8e-6, max_step=1e-9))
    assert res.errors == []
    by_name = {t.name: t for t in res.traces}
    assert "i(M1:B)" not in by_name
    id_vals = by_name["i(M1:D)"].values
    ig_vals = by_name["i(M1:G)"].values
    is_vals = by_name["i(M1:S)"].values
    assert len(id_vals) > 1000
    assert max(id_vals) > 0.05
    assert max(abs(val) for val in ig_vals) > 1e-6
    for id_, ig, is_ in zip(id_vals, ig_vals, is_vals, strict=True):
        assert id_ + ig + is_ == pytest.approx(0.0, abs=1e-9)


def test_run_simulation_pre_set_cancel_event_skips_ngspice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _fail_locate() -> Path:
        raise AssertionError("locate_ngspice must not be called when already cancelled")

    monkeypatch.setattr(runner_module, "locate_ngspice", _fail_locate)
    cancel_event = threading.Event()
    cancel_event.set()
    result = run_simulation(_divider_netlist(), OpAnalysis(), cancel_event=cancel_event)
    assert len(result.errors) == 1
    assert result.errors[0].code == "SIMULATION_FAILED"
    assert "annulée" in result.errors[0].message.lower()


def test_run_simulation_cancel_event_kills_real_subprocess_and_cleans_tempdir(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real_popen = subprocess.Popen
    seen_cwds: list[Path] = []
    started = threading.Event()

    def _sleeping_popen(cmd: list[str], **kwargs: Any) -> subprocess.Popen[Any]:
        seen_cwds.append(Path(kwargs["cwd"]))
        started.set()
        # Run a real sleeping Python subprocess ignoring the ngspice CLI args.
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
        return real_popen([sys.executable, "-c", "import time; time.sleep(10)"], **forwarded)

    monkeypatch.setattr(runner_module.subprocess, "Popen", _sleeping_popen)
    cancel_event = threading.Event()

    def _trigger_cancel() -> None:
        assert started.wait(timeout=2.0)
        time.sleep(0.05)
        cancel_event.set()

    canceller = threading.Thread(target=_trigger_cancel, daemon=True)
    canceller.start()

    t0 = time.monotonic()
    result = run_simulation(
        _divider_netlist(),
        OpAnalysis(),
        timeout=30.0,
        ngspice_path=Path(sys.executable),
        cancel_event=cancel_event,
    )
    elapsed = time.monotonic() - t0
    canceller.join(timeout=2.0)

    assert elapsed < 3.0
    assert len(result.errors) == 1
    assert result.errors[0].code == "SIMULATION_FAILED"
    assert "annulée" in result.errors[0].message.lower()
    assert len(seen_cwds) == 1
    assert not seen_cwds[0].exists()


def test_run_simulation_timeout_kills_real_subprocess_with_cancel_event(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real_popen = subprocess.Popen
    seen_cwds: list[Path] = []

    def _sleeping_popen(cmd: list[str], **kwargs: Any) -> subprocess.Popen[Any]:
        seen_cwds.append(Path(kwargs["cwd"]))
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
        return real_popen([sys.executable, "-c", "import time; time.sleep(10)"], **forwarded)

    monkeypatch.setattr(runner_module.subprocess, "Popen", _sleeping_popen)
    cancel_event = threading.Event()
    result = run_simulation(
        _divider_netlist(),
        OpAnalysis(),
        timeout=0.15,
        ngspice_path=Path(sys.executable),
        cancel_event=cancel_event,
    )
    assert len(result.errors) == 1
    assert result.errors[0].code == "SIMULATION_TIMEOUT"
    assert len(seen_cwds) == 1
    assert not seen_cwds[0].exists()


_BUNDLED_SPINIT = (
    Path(__file__).resolve().parents[1]
    / "vendor"
    / "ngspice"
    / "share"
    / "ngspice"
    / "scripts"
    / "spinit"
)


@pytest.mark.skipif(not _BUNDLED_SPINIT.is_file(), reason="bundled spinit not present")
def test_bundled_spinit_configures_single_thread_binary_and_minimal_codemodels() -> None:
    active_lines = [
        line.strip()
        for line in _BUNDLED_SPINIT.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("*")
    ]

    assert "set filetype=binary" in active_lines
    assert [
        "if $?num_threads",
        "set num_threads=$num_threads",
        "else",
        "set num_threads=1",
        "end",
    ] in [active_lines[i : i + 5] for i in range(len(active_lines) - 4)]
    assert any(
        line.startswith("codemodel ") and line.endswith("/spice2poly.cm") for line in active_lines
    )

    unused_codemodels = (
        "analog.cm",
        "digital.cm",
        "xtradev.cm",
        "xtraevt.cm",
        "table.cm",
        "tlines.cm",
    )
    for cm in unused_codemodels:
        assert not any(line.startswith("codemodel ") and cm in line for line in active_lines), (
            f"unused XSPICE codemodel {cm} must not be loaded in bundled spinit"
        )


def _blocks_for_netlist(netlist: str) -> list[runner_module._SpiceBlock]:
    return runner_module._parse_body_blocks(netlist.splitlines())


def _bsim_chain_netlist(num_inverters: int, *, level: int = 8) -> NetlistResult:
    """Build a valid CMOS inverter chain netlist with ``2 * num_inverters`` BSIM MOSFETs."""
    lines = [
        "* bsim inverter chain",
        "Vdd vdd 0 DC 1.8",
        "Vin n0 0 PULSE(0 1.8 1n 100p 100p 5n 10n)",
    ]
    nets: dict[str, list[str]] = {"vdd": ["w_vdd"], "0": ["w_gnd"], "n0": ["w_0"]}
    components: dict[str, str] = {"Vdd": "vdd", "Vin": "vin"}
    for idx in range(num_inverters):
        in_node = f"n{idx}"
        out_node = f"n{idx + 1}"
        nets[out_node] = [f"w_{idx + 1}"]
        mp_name = f"Mp{idx}"
        mn_name = f"Mn{idx}"
        lines.append(f"{mp_name} {out_node} {in_node} vdd vdd pch L=0.18u W=2u")
        lines.append(f"{mn_name} {out_node} {in_node} 0 0 nch L=0.18u W=1u")
        components[mp_name] = f"mp_{idx}"
        components[mn_name] = f"mn_{idx}"
    lines.extend(
        [
            f".model nch nmos (level={level} version=3.3.0 vth0=0.4)",
            f".model pch pmos (level={level} version=3.3.0 vth0=-0.4)",
            ".end",
        ]
    )
    return NetlistResult(netlist="\n".join(lines) + "\n", nets=nets, components=components)


def test_select_ngspice_threads_returns_one_for_non_bsim_and_level1_circuits() -> None:
    rc_blocks = _blocks_for_netlist("* rc\nV1 in 0 DC 5\nR1 in out 1k\nC1 out 0 1u\n.end\n")
    assert (
        runner_module._select_ngspice_threads(
            rc_blocks, TranAnalysis(stop_time=1e-3, points=20_000), cpu_count=16
        )
        == 1
    )

    level1_lines = ["* level1 mosfets", "V1 vdd 0 DC 5"]
    for idx in range(40):
        level1_lines.append(f"M{idx} vdd in 0 0 m_lvl1")
    level1_lines.extend([".model m_lvl1 NMOS(Level=1 Vto=1 Kp=0.1)", ".end"])
    level1_blocks = _blocks_for_netlist("\n".join(level1_lines))
    assert (
        runner_module._select_ngspice_threads(
            level1_blocks, TranAnalysis(stop_time=1e-3, points=20_000), cpu_count=16
        )
        == 1
    )


def test_select_ngspice_threads_returns_one_below_16_bsim_devices() -> None:
    lines = ["* 15 bsim mosfets", "V1 vdd 0 DC 1.8"]
    for idx in range(15):
        lines.append(f"M{idx} vdd in 0 0 nch")
    lines.extend([".model nch nmos level=8", ".end"])
    blocks = _blocks_for_netlist("\n".join(lines))

    assert (
        runner_module._select_ngspice_threads(
            blocks, TranAnalysis(stop_time=1e-3, points=50_000), cpu_count=16
        )
        == 1
    )


def test_select_ngspice_threads_medium_bsim_scales_with_point_count() -> None:
    # 8 inverters = 16 BSIM4 (level=14 / 54) MOSFETs
    blocks = _blocks_for_netlist(_bsim_chain_netlist(8, level=14).netlist)

    assert runner_module._select_ngspice_threads(blocks, OpAnalysis(), cpu_count=8) == 1
    assert (
        runner_module._select_ngspice_threads(
            blocks,
            AcAnalysis(input_source_id="vin", start_frequency=1.0, stop_frequency=1e6),
            cpu_count=8,
        )
        == 1
    )
    assert (
        runner_module._select_ngspice_threads(blocks, TranAnalysis(stop_time=1e-3), cpu_count=8)
        == 1
    )
    assert (
        runner_module._select_ngspice_threads(
            blocks, TranAnalysis(stop_time=1e-3, points=4_999), cpu_count=8
        )
        == 1
    )
    assert (
        runner_module._select_ngspice_threads(
            blocks, TranAnalysis(stop_time=1e-3, points=5_000), cpu_count=8
        )
        == 2
    )
    assert (
        runner_module._select_ngspice_threads(
            blocks, TranAnalysis(stop_time=1e-3, max_step=2e-7), cpu_count=8
        )
        == 2
    )
    assert (
        runner_module._select_ngspice_threads(
            blocks, DcAnalysis(source_id="vin", start=0.0, stop=5.0, step=0.01), cpu_count=8
        )
        == 1
    )
    assert (
        runner_module._select_ngspice_threads(
            blocks, DcAnalysis(source_id="vin", start=0.0, stop=5.0, step=1e-3), cpu_count=8
        )
        == 2
    )


def test_select_ngspice_threads_scales_for_large_and_subckt_bsim_circuits() -> None:
    # 16 inverters = 32 BSIM3 (level=49) MOSFETs -> 4 threads regardless of point count
    blocks_32 = _blocks_for_netlist(_bsim_chain_netlist(16, level=49).netlist)
    assert runner_module._select_ngspice_threads(blocks_32, OpAnalysis(), cpu_count=8) == 4

    # 64 subckt instantiations * 2 BSIM4 (level=54) MOSFETs = 128 MOSFETs -> 8 threads
    # Include an uninstantiated subckt to verify unused definitions are not counted.
    subckt_lines = [
        "* subckt array",
        "Vdd vdd 0 DC 1.8",
        "Vin n0 0 DC 0",
        ".subckt inv in out vdd 0",
        "Mp out in vdd vdd pch L=0.18u W=2u",
        "Mn out in 0 0 nch L=0.18u W=1u",
        ".model pch pmos level=54",
        ".model nch nmos level=54",
        ".ends inv",
        ".subckt unused_inv in out vdd 0",
    ]
    for idx in range(200):
        subckt_lines.append(f"Mu{idx} out in 0 0 nch")
    subckt_lines.append(".ends unused_inv")
    for idx in range(64):
        subckt_lines.append(f"X{idx} n{idx} n{idx + 1} vdd 0 inv PARAMS: mult=1 ; stage {idx}")
    subckt_lines.append(".end")

    blocks_128 = _blocks_for_netlist("\n".join(subckt_lines))
    assert runner_module._select_ngspice_threads(blocks_128, OpAnalysis(), cpu_count=16) == 8


def test_select_ngspice_threads_respects_cpu_count_cap() -> None:
    blocks_16 = _blocks_for_netlist(_bsim_chain_netlist(8, level=8).netlist)
    blocks_32 = _blocks_for_netlist(_bsim_chain_netlist(16, level=8).netlist)
    blocks_128 = _blocks_for_netlist(_bsim_chain_netlist(64, level=8).netlist)

    assert (
        runner_module._select_ngspice_threads(blocks_32, TranAnalysis(stop_time=1e-3), cpu_count=2)
        == 2
    )
    assert (
        runner_module._select_ngspice_threads(blocks_128, TranAnalysis(stop_time=1e-3), cpu_count=4)
        == 4
    )
    assert (
        runner_module._select_ngspice_threads(
            blocks_16, TranAnalysis(stop_time=1e-3, points=10_000), cpu_count=1
        )
        == 1
    )
    assert (
        runner_module._select_ngspice_threads(blocks_32, TranAnalysis(stop_time=1e-3), cpu_count=1)
        == 1
    )
    assert (
        runner_module._select_ngspice_threads(blocks_128, TranAnalysis(stop_time=1e-3), cpu_count=0)
        == 1
    )


def test_run_simulation_passes_dynamic_num_threads_for_32_bsim3_mosfets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    fake_exe.write_bytes(b"")
    recorded_cmds: list[list[str]] = []

    def _fake_subprocess(cmd: list[str], **kwargs: Any) -> tuple[int, str, str, str | None]:
        recorded_cmds.append(cmd)
        (Path(kwargs["cwd"]) / "output.raw").write_text(_divider_raw(), encoding="utf-8")
        return 0, "", "", None

    monkeypatch.setattr(runner_module, "_run_ngspice_subprocess", _fake_subprocess)
    monkeypatch.setattr(runner_module.os, "cpu_count", lambda: 8)

    netlist_32 = NetlistResult(
        netlist=_bsim_chain_netlist(16, level=8).netlist,
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "R2": "c3"},
    )
    result = run_simulation(netlist_32, OpAnalysis(), ngspice_path=fake_exe)

    assert result.errors == []
    assert len(recorded_cmds) == 1
    assert recorded_cmds[0] == [
        str(fake_exe),
        "-n",
        "-D",
        "num_threads=4",
        "-b",
        "circuit.cir",
        "-r",
        "output.raw",
    ]


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_executes_bsim3_circuit_with_adaptive_num_threads(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import os

    real_run = runner_module._run_ngspice_subprocess
    recorded_cmds: list[list[str]] = []

    def _spy_run(cmd: list[str], **kwargs: Any) -> tuple[int, str, str, str | None]:
        recorded_cmds.append(cmd)
        return real_run(cmd, **kwargs)

    monkeypatch.setattr(runner_module, "_run_ngspice_subprocess", _spy_run)

    netlist_32 = _bsim_chain_netlist(16, level=8)
    result = run_simulation(netlist_32, TranAnalysis(stop_time=20e-9, points=200))

    expected_threads = min(4, max(1, os.cpu_count() or 1))
    assert len(recorded_cmds) == 1
    assert "-D" in recorded_cmds[0]
    assert f"num_threads={expected_threads}" in recorded_cmds[0]
    assert result.errors == []
    assert result.axis is not None
    assert len(result.axis.values) >= 200
    by_name = {trace.name: trace for trace in result.traces}
    assert "v(n16)" in by_name


def test_validate_netlist_safety_validates_source_once_and_prepared_text(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    fake_exe.write_bytes(b"")

    validated: list[str] = []
    real_validate = runner_module.validate_netlist_safety

    def _spy_validate(netlist: str) -> None:
        validated.append(netlist)
        real_validate(netlist)

    monkeypatch.setattr(runner_module, "validate_netlist_safety", _spy_validate)

    written_circuits: list[str] = []

    def _fake_run(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        cwd = Path(kwargs["cwd"])
        written_circuits.append((cwd / "circuit.cir").read_text(encoding="utf-8"))
        (cwd / "output.raw").write_text(_divider_raw(), encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    _patch_popen_from_run(monkeypatch, _fake_run)

    divider = _divider_netlist()
    prepared = prepare_netlist(divider)
    assert validated == [divider.netlist, prepared]

    validated.clear()
    written_circuits.clear()
    res_op = run_simulation(divider, OpAnalysis(), ngspice_path=fake_exe)
    assert res_op.errors == []
    assert len(written_circuits) == 1
    assert validated == [divider.netlist, written_circuits[0]]

    ac_netlist = NetlistResult(
        netlist="* ac\nV1 in 0 DC 0 AC 1\nR1 in out 1k\nC1 out 0 1u\n.ac dec 5 10 1k\n.end\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )
    ac_analysis = AcAnalysis(
        input_source_id="c1",
        start_frequency=10.0,
        stop_frequency=1000.0,
        points_per_decade=5,
    )

    validated.clear()
    prepared_ac = prepare_netlist(ac_netlist, ac_analysis)
    assert validated == [ac_netlist.netlist, prepared_ac]

    validated.clear()
    _patch_popen_from_run(
        monkeypatch,
        lambda cmd, **kwargs: SimpleNamespace(returncode=1, stdout="", stderr="Error: aborted"),
    )
    run_simulation(ac_netlist, ac_analysis, ngspice_path=fake_exe)
    assert len(validated) == 2
    assert validated[0] == ac_netlist.netlist
    assert validated[1] == prepared_ac


def test_build_component_index_and_find_matching_component() -> None:
    components = {"": "empty", "R1": "c_first", "r1": "c_second", "C_Load": "c_cap"}
    index = runner_module._build_component_index(components)

    assert index == {
        "r1": ("R1", "c_first"),
        "c_load": ("C_Load", "c_cap"),
    }
    assert runner_module._find_matching_component("r1", components, component_index=index) == (
        "R1",
        "c_first",
    )
    assert runner_module._find_matching_component(
        "  C_LOAD ", components, component_index=index
    ) == ("C_Load", "c_cap")
    assert runner_module._find_matching_component("missing", components, component_index=index) is (
        None
    )
    assert runner_module._find_matching_component("  ", components, component_index=index) is None
    assert runner_module._find_matching_component("", components, component_index=index) is None


def test_find_spice_scripts_dir_caches_and_clears(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner_module._find_spice_scripts_dir.cache_clear()
    vendor_root = tmp_path / "vendor"
    exe = vendor_root / "bin" / "ngspice_con.exe"
    exe.parent.mkdir(parents=True)
    exe.write_bytes(b"")
    scripts_dir = vendor_root / "share" / "ngspice" / "scripts"
    scripts_dir.mkdir(parents=True)
    (scripts_dir / "spinit").write_text("* spinit\n", encoding="utf-8")

    is_file_calls = 0
    orig_is_file = Path.is_file

    def _spy_is_file(self: Path) -> bool:
        nonlocal is_file_calls
        if self.name == "spinit":
            is_file_calls += 1
        return orig_is_file(self)

    monkeypatch.setattr(Path, "is_file", _spy_is_file)

    try:
        first = runner_module._find_spice_scripts_dir(exe)
        second = runner_module._find_spice_scripts_dir(exe)
        assert first == scripts_dir.resolve()
        assert second == scripts_dir.resolve()
        assert is_file_calls == 1

        runner_module._find_spice_scripts_dir.cache_clear()
        third = runner_module._find_spice_scripts_dir(exe)
        assert third == scripts_dir.resolve()
        assert is_file_calls == 2
    finally:
        runner_module._find_spice_scripts_dir.cache_clear()


def test_run_ngspice_subprocess_adaptive_cancel_polling_backoff(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    recorded_timeouts: list[float | None] = []

    class _BackoffFakePopen:
        def __init__(self, cmd: list[str], **kwargs: Any) -> None:
            self.cmd = cmd
            self.returncode = 0

        def communicate(self, timeout: float | None = None) -> tuple[str, str]:
            recorded_timeouts.append(timeout)
            if len(recorded_timeouts) < 7:
                raise subprocess.TimeoutExpired(cmd=self.cmd, timeout=timeout or 0.0)
            return "ok", ""

        def kill(self) -> None:
            pass

        def wait(self, timeout: float | None = None) -> int:
            return self.returncode

    monkeypatch.setattr(runner_module.subprocess, "Popen", _BackoffFakePopen)
    cancel_event = threading.Event()
    returncode, stdout_text, stderr_text, failure_kind = runner_module._run_ngspice_subprocess(
        ["ngspice_con.exe"],
        cwd=tmp_path,
        env={},
        creationflags=0,
        timeout=10.0,
        cancel_event=cancel_event,
    )

    assert (returncode, stdout_text, stderr_text, failure_kind) == (0, "ok", "", None)
    assert recorded_timeouts == pytest.approx([0.002, 0.004, 0.008, 0.016, 0.032, 0.05, 0.05])


def test_build_progress_handles_all_analysis_types_and_bounds() -> None:
    assert runner_module._build_progress(OpAnalysis(), 0.5) is None
    assert runner_module._build_progress(TranAnalysis(stop_time=1e-3), math.nan) is None
    assert runner_module._build_progress(TranAnalysis(stop_time=1e-3), math.inf) is None

    tran = TranAnalysis(stop_time=2e-3)
    assert runner_module._build_progress(tran, 0.0) == SimulationProgress(
        fraction=0.0, value=0.0, target=2e-3, unit="s"
    )
    assert runner_module._build_progress(tran, 1e-3) == SimulationProgress(
        fraction=0.5, value=1e-3, target=2e-3, unit="s"
    )
    assert runner_module._build_progress(tran, 3e-3) == SimulationProgress(
        fraction=1.0, value=3e-3, target=2e-3, unit="s"
    )
    assert runner_module._build_progress(tran, -1e-4) == SimulationProgress(
        fraction=0.0, value=-1e-4, target=2e-3, unit="s"
    )

    ac = AcAnalysis(
        input_source_id="v1",
        start_frequency=1.0,
        stop_frequency=1e6,
        points_per_decade=10,
    )
    assert runner_module._build_progress(ac, 0.0) is None
    assert runner_module._build_progress(ac, -5.0) is None
    mid_ac = runner_module._build_progress(ac, 1e3)
    assert mid_ac is not None
    assert mid_ac.fraction == pytest.approx(0.5)
    assert mid_ac.value == 1e3
    assert mid_ac.target == 1e6
    assert mid_ac.unit == "Hz"

    ac_equal = AcAnalysis(
        input_source_id="v1",
        start_frequency=100.0,
        stop_frequency=100.0,
        points_per_decade=10,
    )
    assert runner_module._build_progress(ac_equal, 100.0) == SimulationProgress(
        fraction=1.0, value=100.0, target=100.0, unit="Hz"
    )

    dc_asc = DcAnalysis(source_id="v1", start=0.0, stop=10.0, step=0.1)
    assert runner_module._build_progress(dc_asc, 2.5) == SimulationProgress(
        fraction=0.25, value=2.5, target=10.0, unit="V"
    )

    dc_desc = DcAnalysis(source_id="i1", start=5.0, stop=-5.0, step=0.1)
    assert runner_module._build_progress(dc_desc, 0.0, dc_unit="A") == SimulationProgress(
        fraction=0.5, value=0.0, target=-5.0, unit="A"
    )
    assert runner_module._build_progress(dc_desc, 10.0, dc_unit="A") == SimulationProgress(
        fraction=0.0, value=10.0, target=-5.0, unit="A"
    )

    dc_zero_span = DcAnalysis(source_id="v1", start=3.0, stop=3.0, step=0.1)
    assert runner_module._build_progress(dc_zero_span, 3.0) == SimulationProgress(
        fraction=1.0, value=3.0, target=3.0, unit="V"
    )


def test_extract_progress_values_splits_cr_lf_and_preserves_carry() -> None:
    values, carry = runner_module._extract_progress_values(
        "Note: start\rReference value :  1.25000e-03\rReference value : -2.5e+00\rRef",
        "",
    )
    assert values == pytest.approx([1.25e-3, -2.5])
    assert carry == "Ref"

    values2, carry2 = runner_module._extract_progress_values(
        "erence value :  5.00000e-03\nReference value : 1.0",
        carry,
        final=False,
    )
    assert values2 == pytest.approx([5e-3])
    assert carry2 == "Reference value : 1.0"

    values3, carry3 = runner_module._extract_progress_values("", carry2, final=True)
    assert values3 == pytest.approx([1.0])
    assert carry3 == ""


def test_run_simulation_streams_live_progress_and_normalizes_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    fake_exe.write_bytes(b"")

    script = (
        "import sys, time\n"
        "from pathlib import Path\n"
        "sys.stdout.buffer.write(b'Reference value :  2.50000e-04\\r')\n"
        "sys.stdout.buffer.flush()\n"
        "time.sleep(0.05)\n"
        "sys.stdout.buffer.write(b'Reference value :  7.50000e-04\\r')\n"
        "sys.stdout.buffer.flush()\n"
        "sys.stderr.buffer.write(b'Warning: fake stderr\\r\\n')\n"
        "sys.stderr.buffer.flush()\n"
        "Path('output.raw').write_text(sys.argv[1], encoding='utf-8')\n"
    )
    tran_raw = (
        "Title: * rc_tran\n"
        "Date: Fri Nov 20 13:03:38  2026\n"
        "Plotname: Transient Analysis\n"
        "Flags: real\n"
        "No. Variables: 2\n"
        "No. Points: 2\n"
        "Variables:\n"
        "\t0\ttime\ttime\n"
        "\t1\tv(out)\tvoltage\n"
        "Values:\n"
        "0\t\t0.0\n"
        "\t0.0\n"
        "1\t\t1e-3\n"
        "\t5.0\n"
    )

    real_popen = subprocess.Popen

    def _streaming_fake_popen(cmd: list[str], **kwargs: Any) -> subprocess.Popen[bytes]:
        return real_popen([sys.executable, "-c", script, tran_raw], **kwargs)

    monkeypatch.setattr(runner_module.subprocess, "Popen", _streaming_fake_popen)

    netlist = NetlistResult(
        netlist=(
            "* rc\nV1 in 0 PULSE(0 5 0 1n 1n 50u 100u)\n"
            "R1 in out 1k\nC1 out 0 1u\n.tran 1u 1m\n.end\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )
    reported: list[SimulationProgress] = []
    result = run_simulation(
        netlist,
        TranAnalysis(stop_time=1e-3),
        ngspice_path=fake_exe,
        on_progress=reported.append,
    )

    assert result.errors == []
    assert [p.value for p in reported] == pytest.approx([2.5e-4, 7.5e-4])
    assert [p.fraction for p in reported] == pytest.approx([0.25, 0.75])
    assert all(p.unit == "s" and p.target == 1e-3 for p in reported)


def test_run_simulation_streaming_cancel_and_timeout_terminate_cleanly(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    fake_exe.write_bytes(b"")

    script = (
        "import sys, time\n"
        "sys.stdout.buffer.write(b'Reference value :  1.00000e-04\\r')\n"
        "sys.stdout.buffer.flush()\n"
        "time.sleep(10)\n"
    )
    real_popen = subprocess.Popen

    def _sleeping_streaming_popen(cmd: list[str], **kwargs: Any) -> subprocess.Popen[bytes]:
        return real_popen([sys.executable, "-c", script], **kwargs)

    monkeypatch.setattr(runner_module.subprocess, "Popen", _sleeping_streaming_popen)

    netlist = NetlistResult(
        netlist="* rc\nV1 in 0 DC 5\nR1 in out 1k\nC1 out 0 1u\n.tran 1u 1m\n.end\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )

    cancel_event = threading.Event()
    reported: list[SimulationProgress] = []

    def _on_prog(p: SimulationProgress) -> None:
        reported.append(p)
        cancel_event.set()

    cancelled = run_simulation(
        netlist,
        TranAnalysis(stop_time=1e-3),
        ngspice_path=fake_exe,
        cancel_event=cancel_event,
        on_progress=_on_prog,
    )
    assert len(reported) == 1
    assert cancelled.errors[0].code == "SIMULATION_FAILED"
    assert "annulée" in cancelled.errors[0].message

    timed_out = run_simulation(
        netlist,
        TranAnalysis(stop_time=1e-3),
        ngspice_path=fake_exe,
        timeout=0.05,
        on_progress=lambda _: None,
    )
    assert timed_out.errors[0].code == "SIMULATION_TIMEOUT"


def test_run_simulation_op_analysis_skips_streaming_progress(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    fake_exe.write_bytes(b"")
    seen_progress_arg: list[object] = []

    def _spy_run(cmd: list[str], **kwargs: Any) -> tuple[int, str, str, str | None]:
        seen_progress_arg.append(kwargs.get("on_stdout_progress"))
        (Path(kwargs["cwd"]) / "output.raw").write_text(_divider_raw(), encoding="utf-8")
        return 0, "", "", None

    monkeypatch.setattr(runner_module, "_run_ngspice_subprocess", _spy_run)
    reported: list[SimulationProgress] = []
    result = run_simulation(
        _divider_netlist(),
        OpAnalysis(),
        ngspice_path=fake_exe,
        on_progress=reported.append,
    )
    assert result.errors == []
    assert seen_progress_arg == [None]
    assert reported == []


def test_run_simulation_streaming_isolates_progress_callback_exceptions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_exe = tmp_path / "ngspice_con.exe"
    fake_exe.write_bytes(b"")

    script = (
        "import sys\n"
        "from pathlib import Path\n"
        "sys.stdout.buffer.write(b'Reference value :  2.50000e-04\\r')\n"
        "sys.stdout.buffer.flush()\n"
        "sys.stdout.buffer.write(b'Reference value :  7.50000e-04\\r')\n"
        "sys.stdout.buffer.flush()\n"
        "sys.stdout.buffer.write(b'Done\\n' * 2048)\n"
        "sys.stdout.buffer.flush()\n"
        "Path('output.raw').write_text(sys.argv[1], encoding='utf-8')\n"
    )
    tran_raw = (
        "Title: * rc_tran\n"
        "Date: Fri Nov 20 13:03:38  2026\n"
        "Plotname: Transient Analysis\n"
        "Flags: real\n"
        "No. Variables: 2\n"
        "No. Points: 2\n"
        "Variables:\n"
        "\t0\ttime\ttime\n"
        "\t1\tv(out)\tvoltage\n"
        "Values:\n"
        "0\t\t0.0\n"
        "\t0.0\n"
        "1\t\t1e-3\n"
        "\t5.0\n"
    )
    real_popen = subprocess.Popen

    def _streaming_fake_popen(cmd: list[str], **kwargs: Any) -> subprocess.Popen[bytes]:
        return real_popen([sys.executable, "-c", script, tran_raw], **kwargs)

    monkeypatch.setattr(runner_module.subprocess, "Popen", _streaming_fake_popen)

    netlist = NetlistResult(
        netlist="* rc\nV1 in 0 DC 5\nR1 in out 1k\nC1 out 0 1u\n.tran 1u 1m\n.end\n",
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )
    calls: list[float] = []

    def _flaky_callback(progress: SimulationProgress) -> None:
        calls.append(progress.value)
        if len(calls) == 1:
            raise RuntimeError("boom")

    result = run_simulation(
        netlist,
        TranAnalysis(stop_time=1e-3),
        ngspice_path=fake_exe,
        on_progress=_flaky_callback,
    )
    assert result.errors == []
    assert calls == pytest.approx([2.5e-4, 7.5e-4])


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_reports_live_progress_for_tran_dc_and_ac() -> None:
    tran_netlist = NetlistResult(
        netlist=(
            "* long tran\n"
            "V1 in 0 PULSE(0 5 0 1n 1n 50u 100u)\n"
            "R1 in out 1k\n"
            "C1 out 0 10n\n"
            ".tran 1u 1.2\n"
            ".end\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )
    tran_progress: list[SimulationProgress] = []
    tran_res = run_simulation(
        tran_netlist,
        TranAnalysis(stop_time=1.2, max_step=1e-6),
        on_progress=tran_progress.append,
    )
    assert tran_res.errors == []
    assert len(tran_progress) >= 2
    assert all(
        p.unit == "s" and p.target == 1.2 and p.fraction is not None and 0.0 <= p.fraction <= 1.0
        for p in tran_progress
    )
    assert [p.fraction for p in tran_progress] == sorted(p.fraction for p in tran_progress)

    dc_netlist = NetlistResult(
        netlist=(
            "* long dc\n"
            "V1 in 0 DC 0\n"
            "R1 in d 1k\n"
            "D1 d 0 DMOD\n"
            ".model DMOD D(IS=1e-14 N=1)\n"
            ".dc V1 0 10 0.00001\n"
            ".end\n"
        ),
        nets={"in": ["w1"], "d": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "D1": "c3"},
    )
    dc_progress: list[SimulationProgress] = []
    dc_res = run_simulation(
        dc_netlist,
        DcAnalysis(source_id="c1", start=0.0, stop=10.0, step=1e-5),
        on_progress=dc_progress.append,
    )
    assert dc_res.errors == []
    assert len(dc_progress) >= 1
    assert all(
        p.unit == "V" and p.target == 10.0 and p.fraction is not None and 0.0 <= p.fraction <= 1.0
        for p in dc_progress
    )

    ac_netlist = NetlistResult(
        netlist=(
            "* long ac\nV1 in 0 DC 0 AC 1\nR1 in out 1k\nC1 out 0 1u\n.ac dec 200000 1 1e6\n.end\n"
        ),
        nets={"in": ["w1"], "out": ["w2"], "0": ["w3"]},
        components={"V1": "c1", "R1": "c2", "C1": "c3"},
    )
    ac_progress: list[SimulationProgress] = []
    ac_res = run_simulation(
        ac_netlist,
        AcAnalysis(
            input_source_id="c1",
            start_frequency=1.0,
            stop_frequency=1e6,
            points_per_decade=200000,
        ),
        on_progress=ac_progress.append,
    )
    assert ac_res.errors == []
    assert len(ac_progress) >= 1
    assert all(
        p.unit == "Hz" and p.target == 1e6 and p.fraction is not None and 0.0 <= p.fraction <= 1.0
        for p in ac_progress
    )
