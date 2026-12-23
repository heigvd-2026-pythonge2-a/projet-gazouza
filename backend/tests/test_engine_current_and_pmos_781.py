"""Regression tests for issue #781: non-DC current source traces and PMOS current signs."""

import math
from pathlib import Path

import pytest

from app.engines.locator import NgspiceNotFoundError, locate_ngspice
from app.engines.parser import _extract_pmos_components, parse_ngspice_output
from app.engines.runner import run_simulation
from app.models.netlist import NetlistResult
from app.models.simulation import AcAnalysis, OpAnalysis, TranAnalysis

try:
    _NGSPICE_BIN: Path | None = locate_ngspice()
except NgspiceNotFoundError:
    _NGSPICE_BIN = None

_SKIP_NO_NGSPICE = pytest.mark.skipif(_NGSPICE_BIN is None, reason="ngspice binary not available")


def test_extract_pmos_components_handles_continuations_and_comments() -> None:
    netlist = (
        "* Mixed NMOS and PMOS circuit\n"
        "M1 d1 g1 vdd vdd MP_CUSTOM ; inline comment\n"
        "M2 d2 g2 0 0 MN_CUSTOM\n"
        "M3 d3 g3 vdd vdd\n"
        "+ PMOS_CONT\n"
        "M4 d4 g4 vdd vdd PMOS\n"
        ".model MP_CUSTOM PMOS(Level=1 Vto=-2 Kp=0.05)\n"
        ".model MN_CUSTOM NMOS(Level=1 Vto=1 Kp=0.05)\n"
        ".model PMOS_CONT\n"
        "+ pmos (Level=1 Vto=-1.5)\n"
        ".end\n"
    )
    assert _extract_pmos_components(netlist) == {"m1", "m3", "m4"}


def test_extract_pmos_components_ignores_title_and_subcircuits() -> None:
    netlist = (
        "M9 d g s b PMOS\n"  # The first line of a netlist is its title, never a device.
        "M1 d g 0 0 MN\n"
        "M2 d g vdd vdd MP\n"
        "M3 d g 0 0 SHARED\n"
        ".subckt OUTER a y v\n"
        ".subckt INNER a y v\n"
        "M1 y a v v MP\n"
        ".ends INNER\n"
        "M1 y a v v SHARED\n"
        ".model SHARED PMOS(Level=1)\n"
        ".ends OUTER\n"
        ".model MN NMOS(Level=1 Vto=1 Kp=0.05)\n"
        ".model MP PMOS(Level=1 Vto=-2 Kp=0.05)\n"
        ".model SHARED NMOS(Level=1)\n"
        ".end\n"
    )
    assert _extract_pmos_components(netlist) == {"m2"}


def test_parse_output_prefers_current_over_c_and_negates_pmos_only() -> None:
    raw = (
        "Title: #781\n"
        "Plotname: Operating Point\n"
        "Flags: real\n"
        "No. Variables: 10\n"
        "No. Points: 1\n"
        "Variables:\n"
        "\t0\t@i1[c]\tcurrent\n"
        "\t1\t@i1[current]\tcurrent\n"
        "\t2\t@mp[id]\tcurrent\n"
        "\t3\t@mp[ig]\tcurrent\n"
        "\t4\t@mp[is]\tcurrent\n"
        "\t5\t@mp[ib]\tcurrent\n"
        "\t6\t@mn[id]\tcurrent\n"
        "\t7\t@mn[ig]\tcurrent\n"
        "\t8\t@mn[is]\tcurrent\n"
        "\t9\t@mn[ib]\tcurrent\n"
        "Values:\n"
        " 0\t0.0\n"
        "\t0.002\n"
        "\t0.0099\n"
        "\t0.0\n"
        "\t-0.0098\n"
        "\t-0.0001\n"
        "\t0.005\n"
        "\t0.0\n"
        "\t-0.0049\n"
        "\t-0.0001\n"
    )
    nl = NetlistResult(
        netlist=(
            "* test\n"
            "I1 0 a SIN(1m 1m 1k)\n"
            "MP d g vdd vdd MP_MOD\n"
            "MN d2 g2 0 0 MN_MOD\n"
            ".model MP_MOD PMOS(Level=1 Vto=-2 Kp=0.05)\n"
            ".model MN_MOD NMOS(Level=1 Vto=1 Kp=0.05)\n"
            ".op\n"
            ".end\n"
        ),
        nets={},
        components={"I1": "c_i1", "MP": "c_mp", "MN": "c_mn"},
    )
    result = parse_ngspice_output(raw, nl, OpAnalysis())
    assert result.errors == []
    by_name = {t.name: t.values[0] for t in result.traces}
    assert by_name["i(I1)"] == pytest.approx(0.002)
    assert by_name["i(MP:D)"] == pytest.approx(-0.0099)
    assert by_name["i(MP:G)"] == pytest.approx(0.0)
    assert by_name["i(MP:S)"] == pytest.approx(0.0099)
    assert by_name["i(MN:D)"] == pytest.approx(0.005)
    assert by_name["i(MN:G)"] == pytest.approx(0.0)
    assert by_name["i(MN:S)"] == pytest.approx(-0.005)


@_SKIP_NO_NGSPICE
@pytest.mark.ngspice
def test_ngspice_sin_current_source_op_and_tran() -> None:
    nl = NetlistResult(
        netlist="* sin I1\nI1 0 a SIN(1m 1m 1k)\nR1 a 0 1k\n.end\n",
        nets={"0": ["I1:1", "R1:2"], "a": ["I1:2", "R1:1"]},
        components={"I1": "c_i1", "R1": "c_r1"},
    )
    op_res = run_simulation(nl, OpAnalysis(), ngspice_path=_NGSPICE_BIN)
    assert op_res.errors == []
    op_traces = {t.name: t.values[0] for t in op_res.traces}
    assert op_traces["i(I1)"] == pytest.approx(1e-3, rel=1e-4, abs=1e-6)
    assert op_traces["i(I1)"] == pytest.approx(op_traces["i(R1)"], rel=1e-4, abs=1e-6)

    tran_res = run_simulation(
        nl, TranAnalysis(stop_time=1e-3, max_step=1e-5), ngspice_path=_NGSPICE_BIN
    )
    assert tran_res.errors == []
    assert tran_res.axis is not None
    tran_traces = {t.name: t.values for t in tran_res.traces}
    i_src = tran_traces["i(I1)"]
    i_res = tran_traces["i(R1)"]
    # KCL at node `a`: current leaving I1 equals current entering R1.
    for a_val, b_val in zip(i_src, i_res, strict=True):
        assert a_val == pytest.approx(b_val, rel=1e-3, abs=1e-6)
    # Peak at t = 0.25 ms should be 2 mA.
    idx_peak = min(
        range(len(tran_res.axis.values)),
        key=lambda k: abs(tran_res.axis.values[k] - 0.25e-3),
    )
    assert i_src[idx_peak] == pytest.approx(2e-3, rel=1e-2)


@_SKIP_NO_NGSPICE
@pytest.mark.ngspice
def test_ngspice_pulse_and_pwl_current_sources_tran() -> None:
    pulse_nl = NetlistResult(
        netlist="* pulse I1\nI1 0 a PULSE(2m 5m 0.2m 1u 1u 0.4m 1m)\nR1 a 0 1k\n.end\n",
        nets={"0": ["I1:1", "R1:2"], "a": ["I1:2", "R1:1"]},
        components={"I1": "c_i1", "R1": "c_r1"},
    )
    pulse_res = run_simulation(
        pulse_nl, TranAnalysis(stop_time=0.5e-3, max_step=5e-6), ngspice_path=_NGSPICE_BIN
    )
    assert pulse_res.errors == []
    p_traces = {t.name: t.values for t in pulse_res.traces}
    assert max(p_traces["i(I1)"]) == pytest.approx(5e-3, rel=1e-3)
    assert min(p_traces["i(I1)"]) == pytest.approx(2e-3, rel=1e-3)
    for a_val, b_val in zip(p_traces["i(I1)"], p_traces["i(R1)"], strict=True):
        assert a_val == pytest.approx(b_val, rel=1e-3, abs=1e-6)

    pwl_nl = NetlistResult(
        netlist="* pwl I1\nI1 0 a PWL(0 1m 1m 4m)\nR1 a 0 1k\n.end\n",
        nets={"0": ["I1:1", "R1:2"], "a": ["I1:2", "R1:1"]},
        components={"I1": "c_i1", "R1": "c_r1"},
    )
    pwl_res = run_simulation(
        pwl_nl, TranAnalysis(stop_time=1e-3, max_step=1e-5), ngspice_path=_NGSPICE_BIN
    )
    assert pwl_res.errors == []
    pwl_traces = {t.name: t.values for t in pwl_res.traces}
    assert pwl_traces["i(I1)"][0] == pytest.approx(1e-3, rel=1e-3)
    assert pwl_traces["i(I1)"][-1] == pytest.approx(4e-3, rel=1e-3)
    for a_val, b_val in zip(pwl_traces["i(I1)"], pwl_traces["i(R1)"], strict=True):
        assert a_val == pytest.approx(b_val, rel=1e-3, abs=1e-6)


@_SKIP_NO_NGSPICE
@pytest.mark.ngspice
def test_ngspice_ac_current_source_remains_nonzero() -> None:
    nl = NetlistResult(
        netlist="* ac I1\nI1 0 a AC 1m\nR1 a 0 1k\n.end\n",
        nets={"0": ["I1:1", "R1:2"], "a": ["I1:2", "R1:1"]},
        components={"I1": "c_i1", "R1": "c_r1"},
    )
    ac_res = run_simulation(
        nl,
        AcAnalysis(
            start_frequency=100.0,
            stop_frequency=10e3,
            points_per_decade=5,
            input_source_id="c_i1",
        ),
        ngspice_path=_NGSPICE_BIN,
    )
    assert ac_res.errors == []
    by_name = {t.name: t for t in ac_res.traces}
    i_src = by_name["i(I1)"]
    assert i_src.imag is not None
    mag = math.hypot(i_src.values[0], i_src.imag[0])
    assert mag == pytest.approx(1e-3, rel=1e-3)


@_SKIP_NO_NGSPICE
@pytest.mark.ngspice
def test_ngspice_pmos_current_signs_and_kcl() -> None:
    nl = NetlistResult(
        netlist=(
            "* PMOS KCL test\n"
            "V1 vdd 0 10\n"
            "V2 g 0 5\n"
            "RD d 0 1k\n"
            "M1 d g vdd vdd MP\n"
            ".model MP PMOS(Level=1 Vto=-2 Kp=0.05)\n"
            ".end\n"
        ),
        nets={
            "0": ["V1:2", "V2:2", "RD:2"],
            "vdd": ["V1:1", "M1:S"],
            "g": ["V2:1", "M1:G"],
            "d": ["RD:1", "M1:D"],
        },
        components={"V1": "c_v1", "V2": "c_v2", "RD": "c_rd", "M1": "c_m1"},
    )
    res = run_simulation(nl, OpAnalysis(), ngspice_path=_NGSPICE_BIN)
    assert res.errors == []
    by_name = {t.name: t.values[0] for t in res.traces}
    assert by_name["i(M1:D)"] == pytest.approx(-9.9e-3, rel=2e-2)
    assert by_name["i(M1:S)"] == pytest.approx(9.9e-3, rel=2e-2)
    # KCL at drain node `d`: current entering M1:D + current entering RD == 0.
    assert by_name["i(M1:D)"] + by_name["i(RD)"] == pytest.approx(0.0, abs=1e-6)
    # KCL inside M1: sum of pin currents == 0.
    assert by_name["i(M1:D)"] + by_name["i(M1:G)"] + by_name["i(M1:S)"] == pytest.approx(
        0.0, abs=1e-6
    )


@_SKIP_NO_NGSPICE
@pytest.mark.ngspice
def test_ngspice_nmos_keeps_its_sign_when_a_subcircuit_has_a_pmos_with_the_same_name() -> None:
    nl = NetlistResult(
        netlist=(
            "* NMOS M1 next to a subcircuit whose PMOS is also called M1\n"
            "V1 vdd 0 10\n"
            "V2 g 0 3\n"
            "RD vdd d 1k\n"
            "M1 d g 0 0 MN\n"
            "X1 g o vdd INV\n"
            "RL o 0 10k\n"
            ".subckt INV a y v\n"
            "M1 y a v v MP\n"
            ".ends INV\n"
            ".model MN NMOS(Level=1 Vto=1 Kp=0.05)\n"
            ".model MP PMOS(Level=1 Vto=-2 Kp=0.05)\n"
            ".end\n"
        ),
        nets={
            "0": ["V1:2", "V2:2", "M1:S", "RL:2"],
            "vdd": ["V1:1", "RD:1"],
            "g": ["V2:1", "M1:G"],
            "d": ["RD:2", "M1:D"],
            "o": ["RL:1"],
        },
        components={"V1": "c_v1", "V2": "c_v2", "RD": "c_rd", "M1": "c_m1", "RL": "c_rl"},
    )
    res = run_simulation(nl, OpAnalysis(), ngspice_path=_NGSPICE_BIN)
    assert res.errors == []
    by_name = {t.name: t.values[0] for t in res.traces}
    assert by_name["i(M1:D)"] == pytest.approx(9.9e-3, rel=2e-2)
    assert by_name["i(M1:D)"] == pytest.approx(by_name["i(RD)"], rel=1e-4)
    assert by_name["i(M1:S)"] == pytest.approx(-by_name["i(RD)"], rel=1e-4)
