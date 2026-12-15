"""Unit and ngspice E2E tests for ``app.engines.noise``."""

import math
import struct
import threading
from pathlib import Path

import pytest

from app.engines.locator import NgspiceNotFoundError, locate_ngspice
from app.engines.noise import (
    NoiseAnalysisConfig,
    NoiseResult,
    _build_noise_progress,
    parse_noise_output,
    prepare_noise_netlist,
    run_noise_analysis,
)
from app.engines.runner import MAX_NETLIST_BYTES, UnsafeNetlistError
from app.models import Diagnostic, NetlistResult, SimulationProgress


def _ngspice_available() -> bool:
    try:
        locate_ngspice()
    except NgspiceNotFoundError:
        return False
    return True


_HAS_NGSPICE = _ngspice_available()
_BOLTZMANN_K = 1.38064852e-23


def _make_netlist_result(
    netlist: str = ("Simple RC noise\nV1 in 0 DC 0 AC 1\nR1 in out 10k\nC1 out 0 100n\n.end\n"),
    *,
    nets: dict[str, list[str]] | None = None,
    components: dict[str, str] | None = None,
    errors: list[Diagnostic] | None = None,
    warnings: list[Diagnostic] | None = None,
) -> NetlistResult:
    return NetlistResult(
        netlist=netlist,
        nets={"in": ["w1"], "out": ["w2"]} if nets is None else nets,
        components={"V1": "V1", "R1": "R1", "C1": "C1"} if components is None else components,
        errors=[] if errors is None else errors,
        warnings=[] if warnings is None else warnings,
    )


def _make_config(**overrides: object) -> NoiseAnalysisConfig:
    defaults: dict[str, object] = {
        "output_node": "out",
        "input_source_id": "V1",
        "start_frequency": 100.0,
        "stop_frequency": 100_000.0,
        "points_per_decade": 10,
        "variation": "dec",
        "output_ref_node": None,
        "temperature": None,
    }
    defaults.update(overrides)
    return NoiseAnalysisConfig(**defaults)  # type: ignore[arg-type]


def _build_ascii_noise_raw(
    *,
    include_integrated: bool = True,
    current_input: bool = False,
) -> str:
    inoise_type = "current-density" if current_input else "voltage-density"
    inoise_total_name = "i(inoise_total)" if current_input else "v(inoise_total)"
    inoise_total_type = "current" if current_input else "voltage"

    plot0 = (
        "Title: noise test\n"
        "Date: Mon Dec  7 09:00:00  2026\n"
        "Plotname: Noise Spectral Density Curves\n"
        "Flags: real\n"
        "No. Variables: 3\n"
        "No. Points: 2\n"
        "Variables:\n"
        "\t0\tfrequency\tfrequency\n"
        "\t1\tonoise_spectrum\tvoltage-density\n"
        f"\t2\tinoise_spectrum\t{inoise_type}\n"
        "Values:\n"
        "0\t1.0e+02\n"
        "\t1.287e-08\n"
        "\t1.287e-12\n"
        "1\t1.0e+03\n"
        "\t1.287e-08\n"
        "\t1.287e-12\n"
    )
    if not include_integrated:
        return plot0

    plot1 = (
        "Title: noise test\n"
        "Date: Mon Dec  7 09:00:00  2026\n"
        "Plotname: Integrated Noise\n"
        "Flags: real\n"
        "No. Variables: 2\n"
        "No. Points: 1\n"
        "Variables:\n"
        "\t0\tv(onoise_total)\tvoltage\n"
        f"\t1\t{inoise_total_name}\t{inoise_total_type}\n"
        "Values:\n"
        "0\t3.861e-07\n"
        "\t3.861e-11\n"
    )
    return plot0 + plot1


def _build_binary_noise_raw(*, current_input: bool = False) -> bytes:
    inoise_type = "current-density" if current_input else "voltage-density"
    inoise_total_name = "i(inoise_total)" if current_input else "v(inoise_total)"
    inoise_total_type = "current" if current_input else "voltage"

    header0 = (
        "Title: noise bin\n"
        "Date: Mon Dec  7 09:00:00  2026\n"
        "Plotname: Noise Spectral Density Curves\n"
        "Flags: real\n"
        "No. Variables: 3\n"
        "No. Points: 2\n"
        "Variables:\n"
        "\t0\tfrequency\tfrequency\n"
        "\t1\tonoise_spectrum\tvoltage-density\n"
        f"\t2\tinoise_spectrum\t{inoise_type}\n"
        "Binary:\n"
    ).encode("ascii")
    data0 = struct.pack("<6d", 100.0, 1.2e-8, 2.4e-8, 1000.0, 1.1e-8, 2.2e-8)

    header1 = (
        "Title: noise bin\n"
        "Date: Mon Dec  7 09:00:00  2026\n"
        "Plotname: Integrated Noise\n"
        "Flags: real\n"
        "No. Variables: 2\n"
        "No. Points: 1\n"
        "Variables:\n"
        "\t0\tv(onoise_total)\tvoltage\n"
        f"\t1\t{inoise_total_name}\t{inoise_total_type}\n"
        "Binary:\n"
    ).encode("ascii")
    data1 = struct.pack("<2d", 3.5e-7, 7.0e-7)
    return header0 + data0 + header1 + data1


# ---------------------------------------------------------------------------
# prepare_noise_netlist
# ---------------------------------------------------------------------------


def test_prepare_noise_netlist_basic_and_no_save() -> None:
    nr = _make_netlist_result()
    prepared = prepare_noise_netlist(nr, _make_config())

    lines = prepared.splitlines()
    assert lines[0] == "Simple RC noise"
    assert ".noise v(out) V1 dec 10 100 100000" in lines
    assert lines[-1] == ".end"
    assert ".save" not in prepared.lower()


def test_prepare_noise_netlist_differential_and_current_source() -> None:
    nr = _make_netlist_result(
        netlist="Diff noise\nI1 0 a DC 0 AC 1\nR1 a b 10k\nR2 b 0 10k\n.end\n",
        nets={"a": ["w1"], "b": ["w2"]},
        components={"I1": "I1", "R1": "R1", "R2": "R2"},
    )
    cfg = _make_config(
        output_node="a",
        output_ref_node="b",
        input_source_id="I1",
        variation="lin",
        points_per_decade=50,
    )
    prepared = prepare_noise_netlist(nr, cfg)
    assert ".noise v(a,b) I1 lin 50 100 100000" in prepared


def test_prepare_noise_netlist_strips_top_level_analyses_preserves_subckt() -> None:
    netlist = (
        "With subckt\n"
        ".subckt AMP in out\n"
        "R1 in out 1k\n"
        ".ends AMP\n"
        "V1 in 0 DC 0 AC 1\n"
        "X1 in out AMP\n"
        ".op\n"
        ".ac dec 10 1 1k\n"
        ".tran 1u 1m\n"
        ".end\n"
    )
    nr = _make_netlist_result(
        netlist=netlist,
        nets={"in": ["w1"], "out": ["w2"]},
        components={"V1": "V1", "X1": "X1"},
    )
    prepared = prepare_noise_netlist(nr, _make_config(variation="oct", points_per_decade=5))

    assert ".subckt AMP in out" in prepared
    assert ".ends AMP" in prepared
    assert ".op" not in prepared
    assert ".ac " not in prepared
    assert ".tran " not in prepared
    assert ".noise v(out) V1 oct 5 100 100000" in prepared
    assert prepared.endswith(".end\n")


def test_prepare_noise_netlist_applies_and_replaces_temperature() -> None:
    netlist = "Temp test\n.temp 27\nV1 in 0 DC 0 AC 1\nR1 in out 10k\n.end\n"
    nr = _make_netlist_result(netlist=netlist)
    prepared = prepare_noise_netlist(nr, _make_config(temperature=100.0))

    assert ".temp 100\n" in prepared
    assert ".temp 27" not in prepared
    assert prepared.index(".temp 100") < prepared.index(".end")


@pytest.mark.parametrize(
    "overrides",
    [
        {"start_frequency": 0.0},
        {"start_frequency": -10.0},
        {"start_frequency": math.nan},
        {"start_frequency": math.inf},
        {"stop_frequency": 100.0},
        {"stop_frequency": 50.0},
        {"stop_frequency": math.inf},
        {"points_per_decade": 0},
        {"points_per_decade": -5},
        {"points_per_decade": True},
        {"variation": "log"},
        {"temperature": -273.15},
        {"temperature": -300.0},
        {"temperature": math.nan},
        {"output_node": "0"},
        {"output_node": "missing_node"},
        {"output_ref_node": "out"},
        {"output_ref_node": "missing_ref"},
        {"input_source_id": "V_MISSING"},
        {"input_source_id": "R1"},
    ],
)
def test_prepare_noise_netlist_validation_errors(overrides: dict[str, object]) -> None:
    nr = _make_netlist_result()
    with pytest.raises(ValueError):
        prepare_noise_netlist(nr, _make_config(**overrides))


def test_prepare_noise_netlist_rejects_empty_and_unsafe() -> None:
    with pytest.raises(ValueError):
        prepare_noise_netlist(_make_netlist_result(netlist="   \n"), _make_config())

    unsafe_nr = _make_netlist_result(
        netlist="Bad\nV1 in 0 DC 0\nshell rm -rf /\n.end\n",
    )
    with pytest.raises(UnsafeNetlistError):
        prepare_noise_netlist(unsafe_nr, _make_config())

    unsafe_node_nr = _make_netlist_result(nets={"out;shell": ["w1"]})
    with pytest.raises(UnsafeNetlistError):
        prepare_noise_netlist(unsafe_node_nr, _make_config(output_node="out;shell"))


# ---------------------------------------------------------------------------
# parse_noise_output
# ---------------------------------------------------------------------------


def test_parse_noise_output_ascii_dual_plot_voltage() -> None:
    warn = Diagnostic(code="MILLI_SUFFIX", message="Attention suffixe m.")
    nr = _make_netlist_result(warnings=[warn])
    raw = _build_ascii_noise_raw(include_integrated=True, current_input=False)
    res = parse_noise_output(raw, nr, _make_config())

    assert res.errors == []
    assert res.warnings == [warn]
    assert res.axis is not None
    assert res.axis.name == "frequency"
    assert res.axis.unit == "Hz"
    assert res.axis.values == pytest.approx([100.0, 1000.0])
    assert res.onoise_spectrum == pytest.approx([1.287e-8, 1.287e-8])
    assert res.inoise_spectrum == pytest.approx([1.287e-12, 1.287e-12])
    assert res.onoise_unit == "V/√Hz"
    assert res.inoise_unit == "V/√Hz"
    assert res.onoise_total == pytest.approx(3.861e-7)
    assert res.inoise_total == pytest.approx(3.861e-11)
    assert res.inoise_total_unit == "V"


def test_parse_noise_output_ascii_single_plot_current() -> None:
    nr = _make_netlist_result(components={"I1": "I1", "R1": "R1"})
    raw = _build_ascii_noise_raw(include_integrated=False, current_input=True)
    res = parse_noise_output(raw, nr, _make_config(input_source_id="I1"))

    assert res.errors == []
    assert res.inoise_unit == "A/√Hz"
    assert res.inoise_total_unit == "A"
    assert res.onoise_total is None
    assert res.inoise_total is None


def test_parse_noise_output_binary_dual_plot_current() -> None:
    nr = _make_netlist_result(components={"I1": "I1", "R1": "R1"})
    raw = _build_binary_noise_raw(current_input=True)
    res = parse_noise_output(raw, nr, _make_config(input_source_id="I1"))

    assert res.errors == []
    assert res.axis is not None
    assert res.axis.values == pytest.approx([100.0, 1000.0])
    assert res.onoise_spectrum == pytest.approx([1.2e-8, 1.1e-8])
    assert res.inoise_spectrum == pytest.approx([2.4e-8, 2.2e-8])
    assert res.inoise_unit == "A/√Hz"
    assert res.onoise_total == pytest.approx(3.5e-7)
    assert res.inoise_total == pytest.approx(7.0e-7)
    assert res.inoise_total_unit == "A"


def test_parse_noise_output_malformed_and_max_points() -> None:
    nr = _make_netlist_result()
    bad_res = parse_noise_output("not a rawfile", nr, _make_config())
    assert len(bad_res.errors) == 1
    assert bad_res.errors[0].code == "SIMULATION_FAILED"

    raw = _build_ascii_noise_raw(include_integrated=False)
    limit_res = parse_noise_output(raw, nr, _make_config(), max_points=1)
    assert len(limit_res.errors) == 1
    assert limit_res.errors[0].code == "SIMULATION_FAILED"


# ---------------------------------------------------------------------------
# run_noise_analysis (mocked / validation)
# ---------------------------------------------------------------------------


def test_run_noise_analysis_early_validation_and_cancel() -> None:
    net_err = Diagnostic(code="NO_GROUND", message="Pas de masse.")
    res_err = run_noise_analysis(_make_netlist_result(errors=[net_err]), _make_config())
    assert res_err.errors == [net_err]

    empty_err = run_noise_analysis(_make_netlist_result(netlist=""), _make_config()).errors[0]
    assert empty_err.code == "SIMULATION_FAILED"
    assert empty_err.params == {"variant": "empty_netlist"}

    timeout_err = run_noise_analysis(_make_netlist_result(), _make_config(), timeout=0).errors[0]
    assert timeout_err.code == "SIMULATION_FAILED"
    assert timeout_err.params == {"variant": "bad_timeout"}

    pts_err = run_noise_analysis(_make_netlist_result(), _make_config(), max_points=0).errors[0]
    assert pts_err.code == "SIMULATION_FAILED"
    assert pts_err.params == {"variant": "bad_max_points"}

    raw_err = run_noise_analysis(_make_netlist_result(), _make_config(), max_raw_bytes=-1).errors[0]
    assert raw_err.code == "SIMULATION_FAILED"
    assert raw_err.params == {"variant": "bad_max_raw_bytes"}

    ev = threading.Event()
    ev.set()
    cancel_err = run_noise_analysis(_make_netlist_result(), _make_config(), cancel_event=ev).errors[
        0
    ]
    assert cancel_err.code == "SIMULATION_FAILED"
    assert cancel_err.params == {"variant": "cancelled"}

    huge = _make_netlist_result(netlist="* " + ("a" * MAX_NETLIST_BYTES) + "\n.end\n")
    huge_err = run_noise_analysis(huge, _make_config()).errors[0]
    assert huge_err.code == "SIMULATION_FAILED"
    assert huge_err.params["variant"] == "netlist_too_large"
    assert huge_err.params["max_bytes"] == MAX_NETLIST_BYTES
    assert int(huge_err.params["bytes"]) > MAX_NETLIST_BYTES


def test_run_noise_analysis_mocked_job_success_and_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    raw_bytes = _build_binary_noise_raw(current_input=False)
    captured: dict[str, object] = {}

    def fake_job(
        prepared_netlist: str,
        netlist_result: NetlistResult,
        *,
        timeout: float,
        ngspice_path: Path | None,
        max_raw_bytes: int,
        cancel_event: threading.Event | None,
        available_ram_bytes: int | None = None,
    ) -> tuple[bytes | None, list[Diagnostic], str, str]:
        captured["prepared"] = prepared_netlist
        return raw_bytes, [], "", ""

    monkeypatch.setattr("app.engines.noise._run_raw_ngspice_job", fake_job)
    res = run_noise_analysis(_make_netlist_result(), _make_config())
    assert isinstance(res, NoiseResult)
    assert res.errors == []
    assert res.onoise_total == pytest.approx(3.5e-7)
    assert ".noise v(out) V1 dec 10 100 100000" in str(captured["prepared"])

    def fake_timeout(
        *args: object, **kwargs: object
    ) -> tuple[bytes | None, list[Diagnostic], str, str]:
        return (
            None,
            [Diagnostic(code="SIMULATION_TIMEOUT", message="Délai dépassé.")],
            "",
            "",
        )

    monkeypatch.setattr("app.engines.noise._run_raw_ngspice_job", fake_timeout)
    res_to = run_noise_analysis(_make_netlist_result(), _make_config())
    assert len(res_to.errors) == 1
    assert res_to.errors[0].code == "SIMULATION_TIMEOUT"


# ---------------------------------------------------------------------------
# ngspice E2E tests
# ---------------------------------------------------------------------------


@pytest.mark.ngspice
@pytest.mark.skipif(not _HAS_NGSPICE, reason="ngspice executable not found")
def test_ngspice_e2e_10k_thermal_noise() -> None:
    netlist = "10k thermal noise\nV1 in 0 DC 0 AC 1\nR1 in out 10k\n.end\n"
    nr = _make_netlist_result(
        netlist=netlist,
        nets={"in": ["w1"], "out": ["w2"]},
        components={"V1": "V1", "R1": "R1"},
    )
    f_start = 100.0
    f_stop = 100_000.0
    res = run_noise_analysis(
        nr,
        _make_config(start_frequency=f_start, stop_frequency=f_stop, points_per_decade=10),
    )

    assert res.errors == []
    assert res.axis is not None
    assert len(res.axis.values) == 31
    expected_density = math.sqrt(4.0 * _BOLTZMANN_K * 300.15 * 10_000.0)
    for val in res.onoise_spectrum:
        assert val == pytest.approx(expected_density, rel=1e-3)
    expected_rms = expected_density * math.sqrt(f_stop - f_start)
    assert res.onoise_total == pytest.approx(expected_rms, rel=1e-2)
    assert res.onoise_unit == "V/√Hz"
    assert res.inoise_unit == "V/√Hz"
    assert res.inoise_total_unit == "V"


@pytest.mark.ngspice
@pytest.mark.skipif(not _HAS_NGSPICE, reason="ngspice executable not found")
def test_ngspice_e2e_current_source_and_differential_output() -> None:
    netlist = "Current source differential noise\nI1 0 a DC 0 AC 1\nR1 a b 10k\nR2 b 0 10k\n.end\n"
    nr = _make_netlist_result(
        netlist=netlist,
        nets={"a": ["w1"], "b": ["w2"]},
        components={"I1": "I1", "R1": "R1", "R2": "R2"},
    )
    res = run_noise_analysis(
        nr,
        _make_config(
            output_node="a",
            output_ref_node="b",
            input_source_id="I1",
            start_frequency=100.0,
            stop_frequency=10_000.0,
            points_per_decade=5,
        ),
    )

    assert res.errors == []
    assert res.inoise_unit == "A/√Hz"
    assert res.inoise_total_unit == "A"
    expected_v_density = math.sqrt(4.0 * _BOLTZMANN_K * 300.15 * 10_000.0)
    expected_i_density = expected_v_density / 10_000.0
    assert res.onoise_spectrum[0] == pytest.approx(expected_v_density, rel=1e-3)
    assert res.inoise_spectrum[0] == pytest.approx(expected_i_density, rel=1e-3)
    assert res.onoise_total is not None and res.onoise_total > 0.0
    assert res.inoise_total is not None and res.inoise_total > 0.0


@pytest.mark.ngspice
@pytest.mark.skipif(not _HAS_NGSPICE, reason="ngspice executable not found")
def test_ngspice_e2e_temperature_scaling() -> None:
    netlist = "Temp scaling\nV1 in 0 DC 0 AC 1\nR1 in out 10k\n.end\n"
    nr = _make_netlist_result(
        netlist=netlist,
        nets={"in": ["w1"], "out": ["w2"]},
        components={"V1": "V1", "R1": "R1"},
    )
    res_cold = run_noise_analysis(nr, _make_config(temperature=0.0))
    res_hot = run_noise_analysis(nr, _make_config(temperature=100.0))

    assert res_cold.errors == []
    assert res_hot.errors == []
    ratio = res_hot.onoise_spectrum[0] / res_cold.onoise_spectrum[0]
    assert ratio == pytest.approx(math.sqrt(373.15 / 273.15), rel=1e-3)


def test_build_noise_progress_variations_and_invalid() -> None:
    dec_cfg = _make_config(start_frequency=10.0, stop_frequency=1000.0, variation="dec")
    p_dec = _build_noise_progress(dec_cfg, 100.0)
    assert p_dec is not None
    assert p_dec.fraction == pytest.approx(0.5)
    assert p_dec.value == 100.0
    assert p_dec.target == 1000.0
    assert p_dec.unit == "Hz"

    oct_cfg = _make_config(start_frequency=100.0, stop_frequency=400.0, variation="oct")
    p_oct = _build_noise_progress(oct_cfg, 200.0)
    assert p_oct is not None
    assert p_oct.fraction == pytest.approx(0.5)

    lin_cfg = _make_config(start_frequency=100.0, stop_frequency=500.0, variation="lin")
    p_lin = _build_noise_progress(lin_cfg, 300.0)
    assert p_lin is not None
    assert p_lin.fraction == pytest.approx(0.5)

    assert _build_noise_progress(dec_cfg, 0.0) is None
    assert _build_noise_progress(dec_cfg, -10.0) is None
    assert _build_noise_progress(dec_cfg, float("nan")) is None


def test_run_noise_analysis_forwards_progress(monkeypatch: pytest.MonkeyPatch) -> None:
    raw = (
        b"Title: noise\n"
        b"Plotname: Noise Spectral Density Curves\n"
        b"Flags: real\n"
        b"No. Variables: 3\n"
        b"No. Points: 2\n"
        b"Variables:\n"
        b"\t0\tfrequency\tfrequency\n"
        b"\t1\tonoisespectrum\tvoltage-density\n"
        b"\t2\tinoisespectrum\tvoltage-density\n"
        b"Values:\n"
        b"0\t100.0\n\t1e-8\n\t1e-8\n"
        b"1\t1000.0\n\t1e-8\n\t1e-8\n"
    )

    # Match exact variable names expected by parse_noise_output
    raw = raw.replace(b"onoisespectrum", b"onoise_spectrum").replace(
        b"inoisespectrum", b"inoise_spectrum"
    )

    def _fake_job(*_args: object, **kwargs: object) -> tuple[bytes, list[Diagnostic], str, str]:
        cb = kwargs.get("on_stdout_progress")
        assert callable(cb)
        cb(100.0)
        cb(0.0)
        cb(1000.0)
        return raw, [], "", ""

    monkeypatch.setattr("app.engines.noise._run_raw_ngspice_job", _fake_job)
    reported: list[SimulationProgress] = []
    res = run_noise_analysis(
        _make_netlist_result(),
        _make_config(start_frequency=100.0, stop_frequency=1000.0, variation="dec"),
        on_progress=reported.append,
    )
    assert res.errors == []
    assert [p.fraction for p in reported] == [pytest.approx(0.0), pytest.approx(1.0)]
    assert all(p.unit == "Hz" for p in reported)
