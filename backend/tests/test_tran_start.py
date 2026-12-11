"""Start of the recording of a transient analysis (Tstart, #654)."""

import pytest

from app.engines import estimate_rawfile_bytes, run_simulation, runner
from app.importers.asc import import_asc
from app.models import Schematic, TranAnalysis
from app.netlist.checks import minimum_points
from app.netlist.generate import generate_netlist
from app.netlist.timestep import tran_step
from app.netlist.writer import analysis_line, tran_max_step
from tests.test_spice_models import has_ngspice, part, wire


def sine() -> Schematic:
    """A 1 kHz sine source on a resistor."""
    return Schematic.model_validate(
        {
            "components": [
                part("v", "voltage_source", "V1", waveform="sin", offset="0", amplitude="1",
                     frequency="1k", sin_delay="0", damping="0", phase="0"),
                part("r", "resistor", "R1", resistance="1k"),
                part("g", "ground"),
            ],
            "wires": [wire("w1", "v.+", "r.1"), wire("w2", "v.-", "g.1"), wire("w3", "r.2", "g.1")],
        }
    )  # fmt: skip


@pytest.mark.parametrize(
    ("analysis", "line"),
    [
        (TranAnalysis(stop_time=0.01), ".tran 10u 10m"),
        (TranAnalysis(stop_time=0.011, start_time=0.01), ".tran 1u 11m 10m"),
        (TranAnalysis(stop_time=0.011, start_time=0.01, points=100), ".tran 10u 11m 10m 10u"),
        (TranAnalysis(stop_time=0.02, start_time=0, max_step=1e-6), ".tran 1u 20m 0 1u"),
    ],
)  # fmt: skip
def test_the_start_is_the_tstart_of_the_tran(analysis: TranAnalysis, line: str) -> None:
    assert analysis_line(analysis, {}) == line


def test_points_and_estimates_count_only_the_recorded_part() -> None:
    analysis = TranAnalysis(stop_time=0.0505, start_time=0.05, points=1000)
    assert analysis.recorded_time() == pytest.approx(0.0005)
    assert tran_max_step(analysis) == pytest.approx(5e-7)
    assert minimum_points(analysis) == pytest.approx(1000)
    assert tran_step(TranAnalysis(stop_time=0.0505, start_time=0.05)) == pytest.approx(5e-7)
    # 0.5 ms kept at 100 ns: 5 000 points, not the 505 000 of the whole simulation.
    with_step = TranAnalysis(stop_time=0.0505, start_time=0.05, max_step=1e-7)
    assert estimate_rawfile_bytes(with_step, 1) == (5000 + 1) * 8


@pytest.mark.parametrize("start", [0.01, 0.02, -1.0, float("nan"), float("inf")])
def test_the_engine_refuses_a_bad_start_given_directly(start: float) -> None:
    # model_construct skips the Pydantic checks, like a direct call to run_simulation would.
    analysis = TranAnalysis.model_construct(stop_time=0.01, start_time=start)
    assert "enregistrement" in (runner._validate_analysis_parameters(analysis) or "")


def test_the_engine_accepts_a_start_before_the_end() -> None:
    analysis = TranAnalysis(stop_time=0.01, start_time=0.005)
    assert runner._validate_analysis_parameters(analysis) is None


def test_the_thread_estimate_counts_the_whole_simulation() -> None:
    # ngspice computes from 0 even with a tstart: 50.5 ms at 100 ns is 505 000 steps.
    with_step = TranAnalysis(stop_time=0.0505, start_time=0.05, max_step=1e-7)
    assert runner._estimate_analysis_points(with_step) == pytest.approx(505_000, abs=1)
    with_points = TranAnalysis(stop_time=0.002, start_time=0.001, points=1000)
    assert runner._estimate_analysis_points(with_points) == 2000
    assert runner._estimate_analysis_points(TranAnalysis(stop_time=0.002, start_time=0.001)) == 2000
    assert runner._estimate_analysis_points(TranAnalysis(stop_time=0.002, points=10)) == 10


@pytest.mark.parametrize("start", ["0.01", "0.02"])
def test_a_start_not_before_the_end_is_an_error(start: str) -> None:
    analysis = TranAnalysis(stop_time=0.01, start_time=float(start))
    result = generate_netlist(sine(), analysis)
    assert [(e.code, e.params["variant"]) for e in result.errors] == [("BAD_VALUE", "tran_start")]
    assert "enregistrement" in result.errors[0].message


def test_the_source_warning_counts_the_recorded_part() -> None:
    # 1 kHz over 1 ms recorded with 10 points: too few (20 per period), asks for 20.
    analysis = TranAnalysis(stop_time=0.101, start_time=0.1, points=10)
    warnings = generate_netlist(sine(), analysis).warnings
    assert [(w.code, w.params.get("min_points")) for w in warnings] == [("TRAN_STEP_TOO_LARGE", 20)]


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_ngspice_returns_only_the_recorded_part() -> None:
    analysis = TranAnalysis(stop_time=0.011, start_time=0.01, points=100)
    result = run_simulation(generate_netlist(sine(), analysis), analysis)
    assert result.errors == []
    assert result.axis is not None
    times = result.axis.values
    assert times[0] == pytest.approx(0.01, abs=1e-5)
    assert times[-1] == pytest.approx(0.011)
    assert 100 <= len(times) < 1000


# --- Import ----------------------------------------------------------------------------------


def imported_tran(directive: str):
    return import_asc(f"Version 4\nSHEET 1 880 680\nFLAG 0 0 0\nTEXT 0 100 Left 2 !{directive}\n")


def test_the_tstart_of_ltspice_is_imported() -> None:
    result = imported_tran(".tran 0 50.5m 50m 100n")
    assert result.analysis == TranAnalysis(stop_time=0.0505, start_time=0.05, max_step=1e-7)
    assert result.warnings == []


def test_a_tstart_not_before_tstop_is_dropped_with_a_warning() -> None:
    result = imported_tran(".tran 0 10m 20m")
    assert result.analysis == TranAnalysis(stop_time=0.01)
    assert [p["variant"] for p in result.warning_params] == ["tran_start_ignored"]
