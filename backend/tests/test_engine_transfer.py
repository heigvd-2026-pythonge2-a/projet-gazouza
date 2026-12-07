"""Unit and end-to-end tests for the DC Transfer Function (``.tf``) engine."""

import math
import struct
import threading

import pytest

from app.engines import transfer as transfer_module
from app.engines.locator import NgspiceNotFoundError, locate_ngspice
from app.engines.runner import MAX_NETLIST_BYTES
from app.engines.transfer import (
    TransferFunctionConfig,
    TransferFunctionResult,
    parse_tf_output,
    prepare_tf_netlist,
    run_transfer_function,
)
from app.models.netlist import Diagnostic, NetlistResult


def _has_ngspice() -> bool:
    try:
        locate_ngspice()
    except NgspiceNotFoundError:
        return False
    return True


def _divider_netlist_result(*, extra_directives: str = "") -> NetlistResult:
    netlist = (
        f"* Voltage divider\nV1 in 0 DC 10\nR1 in out 1k\nR2 out 0 1k\n{extra_directives}.end\n"
    )
    return NetlistResult(
        netlist=netlist,
        nets={"0": ["V1.n", "R2.2"], "in": ["V1.p", "R1.1"], "out": ["R1.2", "R2.1"]},
        components={"V1": "comp_v1", "R1": "comp_r1", "R2": "comp_r2"},
    )


def _build_ascii_tf_raw(
    *,
    plotname: str = "Transfer Function",
    gain: float = 0.5,
    rin: float = 2000.0,
    rout: float = 500.0,
    num_points: int = 1,
    include_gain: bool = True,
) -> str:
    variables: list[tuple[str, str]] = []
    values: list[float] = []
    if include_gain:
        variables.append(("Transfer_function", "voltage"))
        values.append(gain)
    variables.append(("Input_impedance", "impedance"))
    values.append(rin)
    variables.append(("Output_impedance", "impedance"))
    values.append(rout)

    var_lines = [f"\t{idx}\t{name}\t{vtype}" for idx, (name, vtype) in enumerate(variables)]
    point_blocks = []
    for pt_idx in range(num_points):
        lines = [f" {pt_idx}\t{values[0]:.15e}"]
        for val in values[1:]:
            lines.append(f"\t{val:.15e}")
        point_blocks.append("\n".join(lines))

    return (
        "Title: * Voltage divider\n"
        "Date: Mon Dec  7 09:00:00  2026\n"
        f"Plotname: {plotname}\n"
        "Flags: real\n"
        f"No. Variables: {len(variables)}\n"
        f"No. Points: {num_points}\n"
        "Variables:\n" + "\n".join(var_lines) + "\nValues:\n" + "\n".join(point_blocks) + "\n"
    )


def _build_binary_tf_raw(
    *,
    gain: float = 0.5,
    rin: float = 2000.0,
    rout: float = 500.0,
) -> bytes:
    header = (
        "Title: * Voltage divider\n"
        "Date: Mon Dec  7 09:00:00  2026\n"
        "Plotname: Transfer Function\n"
        "Flags: real\n"
        "No. Variables: 3\n"
        "No. Points: 1\n"
        "Variables:\n"
        "\t0\tTransfer_function\tvoltage\n"
        "\t1\tInput_impedance\timpedance\n"
        "\t2\tOutput_impedance\timpedance\n"
        "Binary:\n"
    ).encode("ascii")
    payload = struct.pack("<3d", gain, rin, rout)
    return header + payload


# ---------------------------------------------------------------------------
# prepare_tf_netlist unit tests
# ---------------------------------------------------------------------------


def test_prepare_tf_netlist_voltage_out_and_in() -> None:
    nl = _divider_netlist_result(extra_directives=".op\n.tran 1u 1m\n")
    cfg = TransferFunctionConfig(input_source_id="comp_v1", output_node="out")
    prepared = prepare_tf_netlist(nl, cfg)

    lines = prepared.splitlines()
    assert lines[0] == "* Voltage divider"
    assert ".tf v(out) V1" in lines
    assert lines[-1] == ".end"
    assert ".op" not in prepared
    assert ".tran" not in prepared
    assert ".save" not in prepared.lower()


def test_prepare_tf_netlist_differential_output_preserves_subckt() -> None:
    nl = NetlistResult(
        netlist=(
            "* Bridge with subckt\n"
            ".subckt myres 1 2\n"
            "Rsub 1 2 1k\n"
            ".op\n"
            ".ends\n"
            "V1 in 0 DC 10\n"
            "X1 in a myres\n"
            "R2 a b 1k\n"
            "R3 b 0 2k\n"
            ".dc V1 0 10 1\n"
            ".end\n"
        ),
        nets={"0": [], "in": [], "a": [], "b": []},
        components={"V1": "comp_v1", "X1": "comp_x1", "R2": "comp_r2", "R3": "comp_r3"},
    )
    cfg = TransferFunctionConfig(
        input_source_id="comp_v1",
        output_node="a",
        output_ref_node="b",
    )
    prepared = prepare_tf_netlist(nl, cfg)

    assert ".subckt myres 1 2" in prepared
    assert "Rsub 1 2 1k" in prepared
    assert ".ends" in prepared
    assert ".dc" not in prepared
    assert ".tf v(a,b) V1" in prepared
    assert prepared.rstrip().endswith(".end")


def test_prepare_tf_netlist_current_output_and_temperature() -> None:
    nl = NetlistResult(
        netlist=("* Current output\nV1 in 0 DC 5\nR1 in out 1k\nV2 out 0 DC 0\n.temp 25\n.end\n"),
        nets={"0": [], "in": [], "out": []},
        components={"V1": "comp_v1", "R1": "comp_r1", "V2": "comp_v2"},
    )
    cfg = TransferFunctionConfig(
        input_source_id="comp_v1",
        output_source_id="comp_v2",
        temperature=75.0,
    )
    prepared = prepare_tf_netlist(nl, cfg)

    assert ".temp 75" in prepared
    assert ".temp 25" not in prepared
    assert ".tf i(V2) V1" in prepared
    assert prepared.rstrip().endswith(".end")


def test_prepare_tf_netlist_current_input() -> None:
    nl = NetlistResult(
        netlist="* Current source\nI1 0 out DC 1m\nR1 out 0 1k\n.end\n",
        nets={"0": [], "out": []},
        components={"I1": "comp_i1", "R1": "comp_r1"},
    )
    cfg = TransferFunctionConfig(input_source_id="comp_i1", output_node="out")
    prepared = prepare_tf_netlist(nl, cfg)
    assert ".tf v(out) I1" in prepared


@pytest.mark.parametrize(
    "cfg_kwargs",
    [
        {"input_source_id": "comp_v1"},
        {"input_source_id": "comp_v1", "output_node": "out", "output_source_id": "comp_v2"},
        {"input_source_id": "comp_v1", "output_node": "0"},
        {"input_source_id": "comp_v1", "output_node": "missing_net"},
        {"input_source_id": "comp_v1", "output_node": "out", "output_ref_node": "missing_ref"},
        {"input_source_id": "comp_v1", "output_node": "out", "output_ref_node": "out"},
        {"input_source_id": "comp_v1", "output_node": "out;bad"},
        {"input_source_id": "comp_v1", "output_node": "out", "output_ref_node": "in()"},
        {"input_source_id": "comp_v1", "output_source_id": "comp_r1"},
        {"input_source_id": "comp_v1", "output_source_id": "comp_i1"},
        {"input_source_id": "missing_src", "output_node": "out"},
        {"input_source_id": "comp_r1", "output_node": "out"},
        {"input_source_id": "comp_v1", "output_node": "out", "temperature": -274.0},
    ],
)
def test_prepare_tf_netlist_validation_errors(cfg_kwargs: dict[str, object]) -> None:
    nl = NetlistResult(
        netlist=("* Test\nV1 in 0 DC 10\nV2 out 0 DC 0\nI1 0 out DC 1m\nR1 in out 1k\n.end\n"),
        nets={"0": [], "in": [], "out": []},
        components={"V1": "comp_v1", "V2": "comp_v2", "I1": "comp_i1", "R1": "comp_r1"},
    )
    cfg = TransferFunctionConfig(**cfg_kwargs)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        prepare_tf_netlist(nl, cfg)


def test_prepare_tf_netlist_empty_and_unsafe_netlist() -> None:
    empty_nl = NetlistResult(netlist="   \n", nets={"out": []}, components={"V1": "comp_v1"})
    cfg = TransferFunctionConfig(input_source_id="comp_v1", output_node="out")
    with pytest.raises(ValueError):
        prepare_tf_netlist(empty_nl, cfg)

    unsafe_nl = NetlistResult(
        netlist="* Unsafe\nV1 in 0 DC 10\n.control\nquit\n.endc\n.end\n",
        nets={"in": []},
        components={"V1": "comp_v1"},
    )
    with pytest.raises(ValueError):
        prepare_tf_netlist(
            unsafe_nl,
            TransferFunctionConfig(input_source_id="comp_v1", output_node="in"),
        )


# ---------------------------------------------------------------------------
# parse_tf_output unit tests
# ---------------------------------------------------------------------------


def test_parse_tf_output_ascii_and_binary_all_four_io_combinations() -> None:
    nl = NetlistResult(
        netlist="* Test\nV1 in 0 DC 10\nV2 out 0 DC 0\nI1 0 out DC 1m\nR1 in out 1k\n.end\n",
        nets={"0": [], "in": [], "out": []},
        components={"V1": "comp_v1", "V2": "comp_v2", "I1": "comp_i1", "R1": "comp_r1"},
    )

    # 1. Voltage out / Voltage in -> V/V (ASCII)
    res_vv = parse_tf_output(
        _build_ascii_tf_raw(gain=0.5, rin=2000.0, rout=500.0),
        nl,
        TransferFunctionConfig(input_source_id="comp_v1", output_node="out"),
    )
    assert res_vv.errors == []
    assert res_vv.gain == pytest.approx(0.5)
    assert res_vv.gain_unit == "V/V"
    assert res_vv.input_resistance == pytest.approx(2000.0)
    assert res_vv.output_resistance == pytest.approx(500.0)
    assert res_vv.input_source == "V1"
    assert res_vv.output_expr == "v(out)"

    # 1b. Binary rawfile
    res_bin = parse_tf_output(
        _build_binary_tf_raw(gain=0.25, rin=4000.0, rout=750.0),
        nl,
        TransferFunctionConfig(input_source_id="comp_v1", output_node="out"),
    )
    assert res_bin.errors == []
    assert res_bin.gain == pytest.approx(0.25)
    assert res_bin.gain_unit == "V/V"
    assert res_bin.input_resistance == pytest.approx(4000.0)
    assert res_bin.output_resistance == pytest.approx(750.0)

    # 2. Voltage out / Current in -> Ω
    res_vi = parse_tf_output(
        _build_ascii_tf_raw(gain=1000.0, rin=1000.0, rout=1000.0),
        nl,
        TransferFunctionConfig(input_source_id="comp_i1", output_node="out"),
    )
    assert res_vi.errors == []
    assert res_vi.gain == pytest.approx(1000.0)
    assert res_vi.gain_unit == "Ω"

    # 3. Current out / Voltage in -> S
    res_iv = parse_tf_output(
        _build_ascii_tf_raw(gain=1e-3, rin=1000.0, rout=0.0),
        nl,
        TransferFunctionConfig(input_source_id="comp_v1", output_source_id="comp_v2"),
    )
    assert res_iv.errors == []
    assert res_iv.gain == pytest.approx(1e-3)
    assert res_iv.gain_unit == "S"

    # 4. Current out / Current in -> A/A
    res_ii = parse_tf_output(
        _build_ascii_tf_raw(gain=1.0, rin=0.0, rout=0.0),
        nl,
        TransferFunctionConfig(input_source_id="comp_i1", output_source_id="comp_v2"),
    )
    assert res_ii.errors == []
    assert res_ii.gain == pytest.approx(1.0)
    assert res_ii.gain_unit == "A/A"


def test_parse_tf_output_fallback_single_plot_and_errors() -> None:
    nl = _divider_netlist_result()
    cfg = TransferFunctionConfig(input_source_id="comp_v1", output_node="out")

    # Single plot fallback when plotname differs
    fallback_raw = _build_ascii_tf_raw(plotname="DC transfer characteristic", gain=0.5)
    res_fallback = parse_tf_output(fallback_raw, nl, cfg)
    assert res_fallback.errors == []
    assert res_fallback.gain == pytest.approx(0.5)

    # Missing transfer_function variable
    no_gain_raw = _build_ascii_tf_raw(include_gain=False)
    res_no_gain = parse_tf_output(no_gain_raw, nl, cfg)
    assert len(res_no_gain.errors) == 1
    assert res_no_gain.errors[0].code == "SIMULATION_FAILED"

    # Wrong num_points
    multi_pt_raw = _build_ascii_tf_raw(num_points=2)
    res_multi = parse_tf_output(multi_pt_raw, nl, cfg)
    assert len(res_multi.errors) == 1
    assert res_multi.errors[0].code == "SIMULATION_FAILED"

    # Malformed rawfile
    res_bad = parse_tf_output("not a rawfile", nl, cfg)
    assert len(res_bad.errors) == 1
    assert res_bad.errors[0].code == "SIMULATION_FAILED"


# ---------------------------------------------------------------------------
# run_transfer_function mocked error/cancel paths
# ---------------------------------------------------------------------------


def test_run_transfer_function_error_and_cancel_paths(monkeypatch: pytest.MonkeyPatch) -> None:
    nl = _divider_netlist_result()
    cfg = TransferFunctionConfig(input_source_id="comp_v1", output_node="out")
    warn = Diagnostic(code="MILLI_SUFFIX", message="Attention suffixe m")

    def _fail_job(
        *args: object, **kwargs: object
    ) -> tuple[bytes | None, list[Diagnostic], str, str]:
        raise AssertionError("_run_raw_ngspice_job should not be called")

    monkeypatch.setattr(transfer_module, "_run_raw_ngspice_job", _fail_job)

    # 1. Existing netlist errors
    err_nl = NetlistResult(
        netlist=nl.netlist,
        nets=nl.nets,
        components=nl.components,
        errors=[Diagnostic(code="NO_GROUND", message="Masse manquante")],
        warnings=[warn],
    )
    res_nl_err = run_transfer_function(err_nl, cfg)
    assert len(res_nl_err.errors) == 1
    assert res_nl_err.errors[0].code == "NO_GROUND"
    assert res_nl_err.warnings == [warn]

    # 2. Empty netlist
    res_empty = run_transfer_function(
        NetlistResult(netlist="   ", nets=nl.nets, components=nl.components, warnings=[warn]),
        cfg,
    )
    assert res_empty.errors[0].code == "SIMULATION_FAILED"
    assert res_empty.errors[0].params == {"variant": "empty_netlist"}
    assert res_empty.warnings == [warn]

    # 3. Invalid timeout / max_raw_bytes
    err_to = run_transfer_function(nl, cfg, timeout=0).errors[0]
    assert err_to.code == "SIMULATION_FAILED"
    assert err_to.params == {"variant": "bad_timeout"}
    assert run_transfer_function(nl, cfg, timeout=math.nan).errors[0].code == "SIMULATION_FAILED"
    err_raw = run_transfer_function(nl, cfg, max_raw_bytes=0).errors[0]
    assert err_raw.code == "SIMULATION_FAILED"
    assert err_raw.params == {"variant": "bad_max_raw_bytes"}
    assert run_transfer_function(nl, cfg, max_raw_bytes=True).errors[0].code == "SIMULATION_FAILED"

    # 4. Cancelled before launch
    cancel_ev = threading.Event()
    cancel_ev.set()
    res_cancel = run_transfer_function(nl, cfg, cancel_event=cancel_ev)
    assert res_cancel.errors[0].code == "SIMULATION_FAILED"
    assert res_cancel.errors[0].params == {"variant": "cancelled"}
    assert "annulée" in res_cancel.errors[0].message

    # 5. Oversized netlist
    big_nl = NetlistResult(
        netlist="* Big\n" + ("R1 in out 1k\n" * (MAX_NETLIST_BYTES // 10)),
        nets=nl.nets,
        components=nl.components,
    )
    res_big = run_transfer_function(big_nl, cfg)
    assert res_big.errors[0].code == "SIMULATION_FAILED"
    assert res_big.errors[0].params["variant"] == "netlist_too_large"
    assert res_big.errors[0].params["max_bytes"] == MAX_NETLIST_BYTES

    # 6. Preparation error
    res_prep_err = run_transfer_function(
        nl, TransferFunctionConfig(input_source_id="comp_v1", output_node="0")
    )
    assert res_prep_err.errors[0].code == "SIMULATION_FAILED"
    assert res_prep_err.errors[0].params["variant"] == "invalid_tf_config"

    # 7. Job returns errors
    monkeypatch.setattr(
        transfer_module,
        "_run_raw_ngspice_job",
        lambda *a, **kw: (None, [Diagnostic(code="SIMULATION_TIMEOUT", message="Timeout")], "", ""),
    )
    res_job_err = run_transfer_function(nl, cfg)
    assert res_job_err.errors[0].code == "SIMULATION_TIMEOUT"

    # 8. Job returns None without errors
    monkeypatch.setattr(
        transfer_module,
        "_run_raw_ngspice_job",
        lambda *a, **kw: (None, [], "", ""),
    )
    res_none = run_transfer_function(nl, cfg)
    assert res_none.errors[0].code == "SIMULATION_FAILED"

    # 9. Parse fails -> fallback diagnostic matching from stderr
    monkeypatch.setattr(
        transfer_module,
        "_run_raw_ngspice_job",
        lambda *a, **kw: (b"corrupted", [], "", "Error: singular matrix: check node out"),
    )
    res_fallback = run_transfer_function(nl, cfg)
    assert res_fallback.errors[0].code == "SINGULAR_MATRIX"


# ---------------------------------------------------------------------------
# E2E ngspice tests
# ---------------------------------------------------------------------------


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_tf_voltage_divider() -> None:
    nl = _divider_netlist_result()
    cfg = TransferFunctionConfig(input_source_id="comp_v1", output_node="out")
    res = run_transfer_function(nl, cfg)

    assert isinstance(res, TransferFunctionResult)
    assert res.errors == []
    assert res.gain == pytest.approx(0.5, rel=1e-9)
    assert res.gain_unit == "V/V"
    assert res.input_resistance == pytest.approx(2000.0, rel=1e-9)
    assert res.output_resistance == pytest.approx(500.0, rel=1e-9)
    assert res.input_source == "V1"
    assert res.output_expr == "v(out)"


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_tf_differential_output() -> None:
    nl = NetlistResult(
        netlist=("* Differential divider\nV1 in 0 DC 10\nR1 in a 1k\nR2 a b 1k\nR3 b 0 2k\n.end\n"),
        nets={"0": [], "in": [], "a": [], "b": []},
        components={"V1": "comp_v1", "R1": "comp_r1", "R2": "comp_r2", "R3": "comp_r3"},
    )
    cfg = TransferFunctionConfig(
        input_source_id="comp_v1",
        output_node="a",
        output_ref_node="b",
    )
    res = run_transfer_function(nl, cfg)

    assert res.errors == []
    assert res.gain == pytest.approx(0.25, rel=1e-9)
    assert res.gain_unit == "V/V"
    assert res.input_resistance == pytest.approx(4000.0, rel=1e-9)
    assert res.output_resistance == pytest.approx(750.0, rel=1e-9)
    assert res.output_expr == "v(a,b)"


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_tf_current_input() -> None:
    nl = NetlistResult(
        netlist="* Current input\nI1 0 out DC 1m\nR1 out 0 1k\n.end\n",
        nets={"0": [], "out": []},
        components={"I1": "comp_i1", "R1": "comp_r1"},
    )
    cfg = TransferFunctionConfig(input_source_id="comp_i1", output_node="out")
    res = run_transfer_function(nl, cfg)

    assert res.errors == []
    assert res.gain == pytest.approx(1000.0, rel=1e-9)
    assert res.gain_unit == "Ω"
    assert res.input_resistance == pytest.approx(1000.0, rel=1e-9)
    assert res.output_resistance == pytest.approx(1000.0, rel=1e-9)


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_ngspice_tf_current_output_and_temperature() -> None:
    nl = NetlistResult(
        netlist=(
            "* Current output with temperature\n"
            "V1 in 0 DC 5\n"
            "R1 in out 1k TC1=0.01\n"
            "V2 out 0 DC 0\n"
            ".end\n"
        ),
        nets={"0": [], "in": [], "out": []},
        components={"V1": "comp_v1", "R1": "comp_r1", "V2": "comp_v2"},
    )
    # At T=127°C (delta T = +100°C from nominal 27°C): R1 = 1000 * (1 + 0.01 * 100) = 2000 Ω
    cfg = TransferFunctionConfig(
        input_source_id="comp_v1",
        output_source_id="comp_v2",
        temperature=127.0,
    )
    res = run_transfer_function(nl, cfg)

    assert res.errors == []
    assert res.gain == pytest.approx(5e-4, rel=1e-6)
    assert res.gain_unit == "S"
    assert res.input_resistance == pytest.approx(2000.0, rel=1e-6)
    assert res.output_expr == "i(V2)"
