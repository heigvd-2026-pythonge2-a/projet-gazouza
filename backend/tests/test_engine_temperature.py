"""Unit and E2E tests for temperature sweep (``.dc temp``) and ``.temp`` injection."""

import math
import struct
import threading
from pathlib import Path

import pytest

from app.engines import NgspiceNotFoundError, locate_ngspice
from app.engines.runner import UnsafeNetlistError, apply_temperature_to_netlist
from app.engines.temperature import (
    TempSweepConfig,
    _build_temp_sweep_progress,
    _prepare_temp_sweep_netlist_for_execution,
    parse_temp_sweep_output,
    prepare_temp_sweep_netlist,
    run_temperature_sweep,
)
from app.models import Diagnostic, NetlistResult, SimulationProgress


def _has_ngspice() -> bool:
    try:
        locate_ngspice()
    except NgspiceNotFoundError:
        return False
    return True


def _diode_netlist_result(*, extra_directives: str = "") -> NetlistResult:
    netlist = (
        "Diode temperature test\n"
        "V1 in 0 DC 5\n"
        "R1 in out 1k\n"
        "D1 out 0 DMOD\n"
        ".model DMOD D(IS=2.52e-9 N=1.752 RS=0.568)\n"
        f"{extra_directives}"
        ".end\n"
    )
    return NetlistResult(
        netlist=netlist,
        nets={"0": ["V1.2", "D1.2"], "in": ["V1.1", "R1.1"], "out": ["R1.2", "D1.1"]},
        components={"V1": "comp_v1", "R1": "comp_r1", "D1": "comp_d1"},
    )


def _build_ascii_temp_raw(
    *,
    temp_var_name: str = "temp-sweep",
    flags: str = "real",
    temps: list[float] | None = None,
    v_out: list[float] | None = None,
    i_r1: list[float] | None = None,
    extra_vars: list[tuple[str, str, list[float]]] | None = None,
) -> str:
    temps_vals = [-20.0, 0.0, 20.0] if temps is None else temps
    v_vals = [0.75, 0.70, 0.65] if v_out is None else v_out
    i_vals = [0.00425, 0.00430, 0.00435] if i_r1 is None else i_r1
    variables: list[tuple[str, str, list[float]]] = [
        (temp_var_name, "temperature", temps_vals),
        ("v(out)", "voltage", v_vals),
        ("@r1[i]", "current", i_vals),
    ]
    if extra_vars:
        variables.extend(extra_vars)

    n_points = len(temps_vals)
    lines = [
        "Title: Diode temperature test",
        "Date: Mon Dec  7 09:00:00  2026",
        "Plotname: DC transfer characteristic",
        f"Flags: {flags}",
        f"No. Variables: {len(variables)}",
        f"No. Points: {n_points}",
        "Variables:",
    ]
    for idx, (name, var_type, _) in enumerate(variables):
        lines.append(f"\t{idx}\t{name}\t{var_type}")
    lines.append("Values:")
    for p_idx in range(n_points):
        lines.append(f" {p_idx}\t{variables[0][2][p_idx]:.15e}")
        for _, _, col in variables[1:]:
            lines.append(f"\t{col[p_idx]:.15e}")
    return "\n".join(lines) + "\n"


def _build_binary_temp_raw(
    temps: list[float],
    v_out: list[float],
    i_r1: list[float],
) -> bytes:
    header = (
        "Title: Diode temperature test\n"
        "Date: Mon Dec  7 09:00:00  2026\n"
        "Plotname: DC transfer characteristic\n"
        "Flags: real\n"
        "No. Variables: 3\n"
        f"No. Points: {len(temps)}\n"
        "Variables:\n"
        "\t0\ttemp-sweep\ttemperature\n"
        "\t1\tv(out)\tvoltage\n"
        "\t2\t@r1[i]\tcurrent\n"
        "Binary:\n"
    ).encode("ascii")
    payload = bytearray()
    for t_val, v_val, i_val in zip(temps, v_out, i_r1, strict=True):
        payload.extend(struct.pack("<ddd", t_val, v_val, i_val))
    return header + bytes(payload)


# ---------------------------------------------------------------------------
# apply_temperature_to_netlist (runner.py)
# ---------------------------------------------------------------------------


def test_apply_temperature_to_netlist_injects_and_preserves_title_and_subckt() -> None:
    netlist = (
        ".temp 999 title line\n"
        "V1 in 0 DC 5\n"
        ".subckt MYBLK a b\n"
        ".temp 12\n"
        "Rsub a b 1k\n"
        ".ends\n"
        "R1 in out 1k\n"
        ".op\n"
        ".end\n"
    )
    updated = apply_temperature_to_netlist(netlist, 85.0)
    lines = updated.splitlines()

    assert lines[0] == ".temp 999 title line"
    assert ".temp 12" in lines  # inside .subckt, preserved intact
    assert lines.count(".temp 85") == 1
    assert lines.index(".temp 85") < lines.index(".end")


def test_apply_temperature_to_netlist_replaces_existing_top_level_temp() -> None:
    netlist = "Title\nV1 in 0 DC 5\n.temp 27\nR1 in 0 1k\n.temp 50\n.end\n"
    updated = apply_temperature_to_netlist(netlist, -40.0)
    lines = updated.splitlines()

    assert ".temp 27" not in lines
    assert ".temp 50" not in lines
    assert lines.count(".temp -40") == 1


def test_apply_temperature_to_netlist_appends_when_no_end() -> None:
    netlist = "Title\nV1 in 0 DC 5\nR1 in 0 1k\n"
    updated = apply_temperature_to_netlist(netlist, 25.0)
    assert updated.splitlines()[-1] == ".temp 25"


@pytest.mark.parametrize("bad_temp", [-273.15, -300.0, math.nan, math.inf, -math.inf, True])
def test_apply_temperature_to_netlist_rejects_invalid_temperature(bad_temp: object) -> None:
    with pytest.raises(ValueError):
        apply_temperature_to_netlist("Title\nV1 1 0 DC 1\n.end\n", bad_temp)  # type: ignore[arg-type]


def test_apply_temperature_to_netlist_rejects_empty_and_unsafe_netlist() -> None:
    with pytest.raises(ValueError):
        apply_temperature_to_netlist("", 25.0)
    with pytest.raises(UnsafeNetlistError):
        apply_temperature_to_netlist("Title\n.control\nquit\n.endc\n.end\n", 25.0)


# ---------------------------------------------------------------------------
# prepare_temp_sweep_netlist
# ---------------------------------------------------------------------------


def test_prepare_temp_sweep_netlist_ascending_strips_analysis_and_injects_dc_temp() -> None:
    nr = _diode_netlist_result(extra_directives=".op\n.tran 1u 1m\n.save v(in)\n")
    config = TempSweepConfig(start_temp=-20.0, stop_temp=80.0, step_temp=10.0)

    prepared = prepare_temp_sweep_netlist(nr, config)
    lines = prepared.splitlines()

    assert lines[0] == "Diode temperature test"
    assert ".op" not in lines
    assert ".tran 1u 1m" not in lines
    assert ".dc temp -20 80 10" in lines
    assert any(line.startswith(".save ") for line in lines)
    assert lines[-1] == ".end"


def test_prepare_temp_sweep_netlist_descending_normalizes_step_sign() -> None:
    nr = _diode_netlist_result()
    config = TempSweepConfig(start_temp=80.0, stop_temp=-20.0, step_temp=10.0)

    prepared = prepare_temp_sweep_netlist(nr, config)
    assert ".dc temp 80 -20 -10" in prepared.splitlines()


def test_prepare_temp_sweep_netlist_preserves_subckt_and_rewrites_switch_sense() -> None:
    netlist = (
        "Switch temp circuit\n"
        "V1 in 0 DC 5\n"
        "Vctrl ctrl 0 DC 5\n"
        ".subckt PASS a b\n"
        ".op\n"
        "Rpass a b 10\n"
        ".ends\n"
        "S1 in out ctrl 0 SWMOD\n"
        "R1 out 0 1k\n"
        ".model SWMOD SW(Vt=2.5 Ron=1 Roff=1e6)\n"
        ".op\n"
        ".end\n"
    )
    nr = NetlistResult(
        netlist=netlist,
        nets={
            "0": ["V1.2", "Vctrl.2", "S1.4", "R1.2"],
            "in": ["V1.1", "S1.1"],
            "ctrl": ["Vctrl.1", "S1.3"],
            "out": ["S1.2", "R1.1"],
        },
        components={"V1": "v1", "Vctrl": "vctrl", "S1": "s1", "R1": "r1"},
    )
    config = TempSweepConfig(start_temp=0.0, stop_temp=50.0, step_temp=25.0)

    prepared, current_aliases, node_aliases = _prepare_temp_sweep_netlist_for_execution(nr, config)
    lines = prepared.splitlines()

    assert "V__psice_sense_s1 in __psice_sense_s1 DC 0" in lines
    assert "S1 __psice_sense_s1 out ctrl 0 SWMOD" in lines
    assert current_aliases == {"v__psice_sense_s1": "S1"}
    assert node_aliases == {"__psice_sense_s1": "in"}
    assert "i(v__psice_sense_s1)" in prepared
    # .op inside .subckt must stay untouched while top-level .op is stripped.
    subckt_start = lines.index(".subckt PASS a b")
    subckt_end = lines.index(".ends")
    assert ".op" in lines[subckt_start:subckt_end]
    assert ".op" not in lines[subckt_end:]


@pytest.mark.parametrize(
    "config",
    [
        TempSweepConfig(start_temp=-273.15, stop_temp=25.0, step_temp=5.0),
        TempSweepConfig(start_temp=0.0, stop_temp=-300.0, step_temp=5.0),
        TempSweepConfig(start_temp=25.0, stop_temp=25.0, step_temp=5.0),
        TempSweepConfig(start_temp=0.0, stop_temp=50.0, step_temp=0.0),
        TempSweepConfig(start_temp=0.0, stop_temp=50.0, step_temp=-5.0),
        TempSweepConfig(start_temp=math.nan, stop_temp=50.0, step_temp=5.0),
        TempSweepConfig(start_temp=0.0, stop_temp=math.inf, step_temp=5.0),
        TempSweepConfig(start_temp=0.0, stop_temp=50.0, step_temp=math.inf),
    ],
)
def test_prepare_temp_sweep_netlist_rejects_invalid_config(config: TempSweepConfig) -> None:
    with pytest.raises(ValueError):
        prepare_temp_sweep_netlist(_diode_netlist_result(), config)


def test_prepare_temp_sweep_netlist_rejects_empty_and_unsafe_netlist() -> None:
    config = TempSweepConfig(start_temp=0.0, stop_temp=50.0, step_temp=10.0)
    with pytest.raises(ValueError):
        prepare_temp_sweep_netlist(NetlistResult(netlist="   "), config)
    with pytest.raises(UnsafeNetlistError):
        prepare_temp_sweep_netlist(
            NetlistResult(netlist="Title\n.control\necho hi\n.endc\n.end\n"), config
        )


# ---------------------------------------------------------------------------
# parse_temp_sweep_output
# ---------------------------------------------------------------------------


def test_parse_temp_sweep_output_ascii() -> None:
    nr = _diode_netlist_result()
    config = TempSweepConfig(start_temp=-20.0, stop_temp=20.0, step_temp=20.0)
    raw = _build_ascii_temp_raw(
        temps=[-20.0, 0.0, 20.0],
        v_out=[0.76, 0.71, 0.66],
        i_r1=[4.24e-3, 4.29e-3, 4.34e-3],
        extra_vars=[
            ("v(in)", "voltage", [5.0, 5.0, 5.0]),
            ("i(v1)", "current", [-4.24e-3, -4.29e-3, -4.34e-3]),
            ("@d1[id]", "current", [4.24e-3, 4.29e-3, 4.34e-3]),
        ],
    )

    result = parse_temp_sweep_output(raw, nr, config)
    assert result.errors == []
    assert result.analysis == "dc"
    assert result.axis is not None
    assert result.axis.name == "temp"
    assert result.axis.unit == "°C"
    assert result.axis.values == pytest.approx([-20.0, 0.0, 20.0])

    by_name = {trace.name: trace for trace in result.traces}
    assert by_name["v(out)"].values == pytest.approx([0.76, 0.71, 0.66])
    assert by_name["i(R1)"].values == pytest.approx([4.24e-3, 4.29e-3, 4.34e-3])
    assert by_name["i(D1)"].values == pytest.approx([4.24e-3, 4.29e-3, 4.34e-3])
    assert by_name["i(V1)"].values == pytest.approx([-4.24e-3, -4.29e-3, -4.34e-3])


def test_parse_temp_sweep_output_binary_and_aliases() -> None:
    nr = NetlistResult(
        netlist="Title\nS1 in out ctrl 0 SW\n.end\n",
        nets={"0": ["S1.4"], "in": ["S1.1"], "out": ["S1.2"]},
        components={"S1": "comp_s1", "R1": "comp_r1"},
    )
    config = TempSweepConfig(start_temp=0.0, stop_temp=40.0, step_temp=20.0)
    raw = _build_binary_temp_raw(
        temps=[0.0, 20.0, 40.0],
        v_out=[4.9, 4.8, 4.7],
        i_r1=[1e-3, 2e-3, 3e-3],
    )
    # Also verify current_aliases via ASCII with i(v__psice_sense_s1)
    result = parse_temp_sweep_output(raw, nr, config)
    assert result.errors == []
    assert result.axis is not None
    assert result.axis.name == "temp"
    assert result.axis.unit == "°C"
    assert result.axis.values == pytest.approx([0.0, 20.0, 40.0])
    assert any(t.name == "v(out)" for t in result.traces)
    assert any(t.name == "i(R1)" for t in result.traces)

    ascii_switch = _build_ascii_temp_raw(
        temp_var_name="temp",
        temps=[0.0, 20.0],
        v_out=[4.9, 4.8],
        i_r1=[1e-3, 2e-3],
        extra_vars=[("i(v__psice_sense_s1)", "current", [1e-3, 2e-3])],
    )
    aliased = parse_temp_sweep_output(
        ascii_switch,
        nr,
        config,
        current_aliases={"v__psice_sense_s1": "S1"},
    )
    assert aliased.errors == []
    assert any(t.name == "i(S1)" and t.component_id == "comp_s1" for t in aliased.traces)


def test_parse_temp_sweep_output_errors() -> None:
    nr = _diode_netlist_result()
    config = TempSweepConfig(start_temp=0.0, stop_temp=50.0, step_temp=10.0)

    # Malformed rawfile
    bad_raw = parse_temp_sweep_output("not a rawfile", nr, config)
    assert len(bad_raw.errors) == 1
    assert bad_raw.errors[0].code == "SIMULATION_FAILED"

    # Complex flags rejected
    complex_raw = _build_ascii_temp_raw(flags="complex", temps=[0.0], v_out=[0.7], i_r1=[1e-3])
    complex_res = parse_temp_sweep_output(complex_raw, nr, config)
    assert len(complex_res.errors) == 1
    assert complex_res.errors[0].code == "SIMULATION_FAILED"

    # Missing temp-sweep axis rejected
    no_temp_raw = _build_ascii_temp_raw(
        temp_var_name="v-sweep", temps=[0.0], v_out=[0.7], i_r1=[1e-3]
    )
    no_temp_res = parse_temp_sweep_output(no_temp_raw, nr, config)
    assert len(no_temp_res.errors) == 1
    assert no_temp_res.errors[0].code == "SIMULATION_FAILED"

    # Propagated netlist errors
    nr_err = NetlistResult(
        netlist="",
        errors=[Diagnostic(code="NO_GROUND", message="Aucune masse.")],
    )
    prop_res = parse_temp_sweep_output("", nr_err, config)
    assert prop_res.errors == nr_err.errors


# ---------------------------------------------------------------------------
# Mocked run_temperature_sweep
# ---------------------------------------------------------------------------


def test_run_temperature_sweep_validation_and_cancellation() -> None:
    nr = _diode_netlist_result()
    valid_cfg = TempSweepConfig(start_temp=-20.0, stop_temp=80.0, step_temp=20.0)

    cancelled = threading.Event()
    cancelled.set()
    res_cancel = run_temperature_sweep(nr, valid_cfg, cancel_event=cancelled)
    assert res_cancel.errors[0].code == "SIMULATION_FAILED"
    assert res_cancel.errors[0].params == {"variant": "cancelled"}

    res_timeout = run_temperature_sweep(nr, valid_cfg, timeout=-1.0)
    assert res_timeout.errors[0].code == "SIMULATION_FAILED"
    assert res_timeout.errors[0].params == {"variant": "bad_timeout"}

    res_pts = run_temperature_sweep(nr, valid_cfg, max_points=0)
    assert res_pts.errors[0].code == "SIMULATION_FAILED"
    assert res_pts.errors[0].params == {"variant": "bad_max_points"}

    res_cfg = run_temperature_sweep(
        nr, TempSweepConfig(start_temp=20.0, stop_temp=20.0, step_temp=5.0)
    )
    assert res_cfg.errors[0].code == "SIMULATION_FAILED"
    assert res_cfg.errors[0].params["variant"] == "invalid_temp_config"


def test_run_temperature_sweep_mocked_success_and_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    nr = _diode_netlist_result()
    config = TempSweepConfig(start_temp=0.0, stop_temp=40.0, step_temp=20.0)
    raw_bytes = _build_binary_temp_raw(
        temps=[0.0, 20.0, 40.0],
        v_out=[0.72, 0.68, 0.64],
        i_r1=[4.28e-3, 4.32e-3, 4.36e-3],
    )

    captured_netlists: list[str] = []

    def _fake_job(
        prepared_netlist: str,
        netlist_result: NetlistResult,
        **kwargs: object,
    ) -> tuple[bytes | None, list[Diagnostic], str, str]:
        del netlist_result, kwargs
        captured_netlists.append(prepared_netlist)
        return raw_bytes, [], "", ""

    monkeypatch.setattr("app.engines.temperature._run_raw_ngspice_job", _fake_job)
    res = run_temperature_sweep(nr, config, ngspice_path=Path("ngspice.exe"))
    assert res.errors == []
    assert len(captured_netlists) == 1
    assert ".dc temp 0 40 20" in captured_netlists[0]
    assert res.axis is not None
    assert res.axis.values == pytest.approx([0.0, 20.0, 40.0])

    # Fallback error summary when raw output is unparseable
    def _fake_bad_raw(
        prepared_netlist: str,
        netlist_result: NetlistResult,
        **kwargs: object,
    ) -> tuple[bytes | None, list[Diagnostic], str, str]:
        del prepared_netlist, netlist_result, kwargs
        return b"corrupt raw", [], "", "Error: singular matrix"

    monkeypatch.setattr("app.engines.temperature._run_raw_ngspice_job", _fake_bad_raw)
    err_res = run_temperature_sweep(nr, config, ngspice_path=Path("ngspice.exe"))
    assert len(err_res.errors) == 1
    assert err_res.errors[0].code == "SINGULAR_MATRIX"

    def _fake_generic_bad_raw(
        prepared_netlist: str,
        netlist_result: NetlistResult,
        **kwargs: object,
    ) -> tuple[bytes | None, list[Diagnostic], str, str]:
        del prepared_netlist, netlist_result, kwargs
        return b"corrupt raw", [], "", "Error: unexpected failure"

    monkeypatch.setattr("app.engines.temperature._run_raw_ngspice_job", _fake_generic_bad_raw)
    gen_res = run_temperature_sweep(nr, config, ngspice_path=Path("ngspice.exe"))
    assert len(gen_res.errors) == 1
    assert gen_res.errors[0].code == "SIMULATION_FAILED"
    assert "unexpected failure" in gen_res.errors[0].message


# ---------------------------------------------------------------------------
# E2E ngspice test
# ---------------------------------------------------------------------------


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binaries not found")
def test_e2e_diode_temperature_sweep_monotonic_forward_voltage() -> None:
    """Verify diode forward voltage decreases monotonically from -20°C to 80°C."""
    nr = _diode_netlist_result()
    config = TempSweepConfig(start_temp=-20.0, stop_temp=80.0, step_temp=20.0)

    result = run_temperature_sweep(nr, config)
    assert result.errors == [], result.errors
    assert result.analysis == "dc"
    assert result.axis is not None
    assert result.axis.name == "temp"
    assert result.axis.unit == "°C"
    assert result.axis.values == pytest.approx([-20.0, 0.0, 20.0, 40.0, 60.0, 80.0])

    traces_by_name = {trace.name: trace for trace in result.traces}
    assert "v(out)" in traces_by_name
    assert "i(R1)" in traces_by_name
    assert "i(D1)" in traces_by_name

    v_out = traces_by_name["v(out)"].values
    i_r1 = traces_by_name["i(R1)"].values
    i_d1 = traces_by_name["i(D1)"].values

    assert len(v_out) == 6
    # Silicon diode forward voltage has a negative temperature coefficient (~ -2 mV/°C).
    for idx in range(len(v_out) - 1):
        assert v_out[idx] > v_out[idx + 1]

    # Ohm's law & KCL at every temperature point: i(R1) == i(D1) == (5 - v(out)) / 1000.
    # Note: ngspice's default RELTOL is 1e-3, so @d1[id] can differ by up to ~0.1%.
    for v_val, ir_val, id_val in zip(v_out, i_r1, i_d1, strict=True):
        expected_i = (5.0 - v_val) / 1000.0
        assert ir_val == pytest.approx(expected_i, rel=1e-5, abs=1e-8)
        assert id_val == pytest.approx(expected_i, rel=2e-3, abs=1e-6)


def test_build_temp_sweep_progress_ascending_descending_and_invalid() -> None:
    asc = TempSweepConfig(start_temp=-20.0, stop_temp=80.0, step_temp=10.0)
    p_asc = _build_temp_sweep_progress(asc, 30.0)
    assert p_asc is not None
    assert p_asc.fraction == pytest.approx(0.5)
    assert p_asc.value == 30.0
    assert p_asc.target == 80.0
    assert p_asc.unit == "°C"

    desc = TempSweepConfig(start_temp=100.0, stop_temp=0.0, step_temp=10.0)
    p_desc = _build_temp_sweep_progress(desc, 25.0)
    assert p_desc is not None
    assert p_desc.fraction == pytest.approx(0.75)

    assert _build_temp_sweep_progress(asc, float("nan")) is None
    assert _build_temp_sweep_progress(asc, float("inf")) is None


def test_run_temperature_sweep_forwards_progress(monkeypatch: pytest.MonkeyPatch) -> None:
    raw = _build_ascii_temp_raw().encode("utf-8")

    def _fake_job(*_args: object, **kwargs: object) -> tuple[bytes, list[Diagnostic], str, str]:
        cb = kwargs.get("on_stdout_progress")
        assert callable(cb)
        cb(-20.0)
        cb(float("nan"))
        cb(0.0)
        cb(20.0)
        return raw, [], "", ""

    monkeypatch.setattr("app.engines.temperature._run_raw_ngspice_job", _fake_job)
    reported: list[SimulationProgress] = []
    res = run_temperature_sweep(
        _diode_netlist_result(),
        TempSweepConfig(start_temp=-20.0, stop_temp=20.0, step_temp=20.0),
        on_progress=reported.append,
    )
    assert res.errors == []
    assert [p.fraction for p in reported] == [
        pytest.approx(0.0),
        pytest.approx(0.5),
        pytest.approx(1.0),
    ]
    assert all(p.unit == "°C" for p in reported)
