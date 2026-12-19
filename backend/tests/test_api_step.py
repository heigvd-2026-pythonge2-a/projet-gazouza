"""Parameter sweep (`.step`, #608): request -> engine -> one result per value."""

import json
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import TypeAdapter

from app.api.step import gather, run_step, step_values
from app.engines import StepRunResult, StepSweepConfig, StepSweepResult, locate_ngspice
from app.main import app
from app.models import (
    Analysis,
    Axis,
    Diagnostic,
    NetlistResult,
    OpAnalysis,
    ParameterStep,
    Schematic,
    SimulationProgress,
    SimulationResult,
    StepDecade,
    StepLinear,
    StepList,
    StepOctave,
    SweepInfo,
    Trace,
)
from app.netlist.generate import generate_netlist

FIXTURES_DIR = Path(__file__).resolve().parents[2] / "shared" / "fixtures"
client = TestClient(app)


def has_ngspice() -> bool:
    try:
        locate_ngspice()
    except Exception:
        return False
    return True


def fixture(circuit: str, name: str) -> dict:
    return json.loads((FIXTURES_DIR / circuit / name).read_text(encoding="utf-8"))


def request(circuit: str, step: dict) -> dict:
    return {
        "schematic": fixture(circuit, "schematic.json"),
        "analysis": fixture(circuit, "analysis.json"),
        "step": step,
    }


def component_step(component_id: str, *values: float) -> dict:
    return {
        "target": "component",
        "component_id": component_id,
        "values": {"kind": "list", "values": list(values)},
    }


# --- Values ---------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("values", "expected"),
    [
        (StepList(values=[3, 1, 2]), (3, 1, 2)),  # kept in the user's order
        (StepLinear(start=1, stop=3, step=1), (1, 2, 3)),
        (StepLinear(start=3, stop=1, step=1), (3, 2, 1)),
        (StepDecade(start=1, stop=100, points=1), (1, 10, 100)),
        (StepOctave(start=1, stop=4, points=1), (1, 2, 4)),
    ],
)
def test_step_values(values, expected: tuple[float, ...]) -> None:
    assert step_values(values) == pytest.approx(expected)


@pytest.mark.parametrize(
    ("values", "count"),
    [
        (StepList(values=list(range(101))), 101),
        (StepLinear(start=0, stop=1e9, step=1), 1_000_000_001),  # not built, only counted
        (StepDecade(start=1, stop=1e9, points=20), 181),
        (StepOctave(start=1, stop=2**20, points=10), 201),
    ],
)
def test_too_many_values(values, count: int) -> None:
    error = step_values(values)
    assert isinstance(error, Diagnostic)
    assert error.code == "STEP_INVALID"
    assert error.params == {"variant": "too_many_values", "count": count, "max": 100}


@pytest.mark.parametrize(
    ("values", "count"),
    [
        (StepLinear(start=0, stop=1, step=1e-320), None),  # 1 / 1e-320 is infinite
        (StepLinear(start=-1e308, stop=1e308, step=1), None),  # the span itself overflows
        (StepDecade(start=1e-300, stop=1e300, points=1_000_000), 600_000_001),
        (StepOctave(start=1, stop=2, points=10**400), None),  # too large for a float
    ],
)
def test_huge_sweeps_are_refused_without_crashing(values, count: int | None) -> None:
    error = step_values(values)
    assert isinstance(error, Diagnostic)
    assert error.params.get("count") == count
    assert error.params["variant"] == "too_many_values"
    assert ("beaucoup trop de" in error.message) == (count is None)


@pytest.mark.parametrize(
    "values",
    [
        {"kind": "list", "values": [1e999]},
        {"kind": "list", "values": ["NaN"]},
        {"kind": "linear", "start": 0, "stop": 1e999, "step": 1},
        {"kind": "linear", "start": "NaN", "stop": 1, "step": 1},
        {"kind": "decade", "start": 1, "stop": "Infinity", "points": 3},
        {"kind": "octave", "start": 1, "stop": 1e999, "points": 3},
    ],
)
def test_infinite_or_nan_values_are_a_422(values: dict) -> None:
    step = {"target": "temperature", "values": values}
    # Written by hand: httpx refuses to encode an infinite float, Python's json writes Infinity.
    body = json.dumps(request("divider_op", step))
    response = client.post(
        "/api/simulate", content=body, headers={"Content-Type": "application/json"}
    )
    assert response.status_code == 422


def test_impossible_bounds_keep_the_engine_reason() -> None:
    error = step_values(StepDecade(start=100, stop=10, points=3))
    assert isinstance(error, Diagnostic)
    assert error.params["variant"] == "bad_values"
    assert "fin" in error.message  # the engine's French reason


def test_exactly_100_values_are_allowed() -> None:
    assert len(step_values(StepLinear(start=1, stop=100, step=1))) == 100


# --- What is swept --------------------------------------------------------------------------


def sweep_error(circuit: str, step: dict) -> Diagnostic:
    result = client.post("/api/simulate", json=request(circuit, step)).json()
    assert result["steps"] == []
    [error] = result["errors"]
    assert error["code"] == "STEP_INVALID"
    return Diagnostic.model_validate(error)


def test_unknown_component() -> None:
    error = sweep_error("divider_op", component_step("c99", 1))
    assert error.params == {"variant": "component_not_found", "component_id": "c99"}


def test_component_without_a_value() -> None:
    error = sweep_error("half_wave_rectifier", component_step(diode_id(), 1))
    assert error.params["variant"] == "not_steppable"
    assert error.params["name"] == "D1"
    assert error.targets[0].comp == diode_id()
    assert error.message.startswith("D1 n'a pas de valeur à balayer")


def test_source_with_a_waveform_is_not_swept() -> None:
    # rc_tran's V1 is a PULSE: no single value to change.
    error = sweep_error("rc_tran", component_step("c1", 1, 2))
    assert error.params["variant"] == "not_steppable"


def test_the_dc_source_itself_is_not_swept() -> None:
    # The .dc forces its own value at each point: every curve would be the same.
    error = sweep_error("loaded_divider_dc", component_step("c1", 1, 2))
    assert error.params == {"variant": "dc_source", "name": "V1"}
    assert error.targets[0].comp == "c1"


def diode_id() -> str:
    schematic = fixture("half_wave_rectifier", "schematic.json")
    return next(c["id"] for c in schematic["components"] if c["type"] == "diode")


def test_circuit_errors_come_first() -> None:
    schematic = Schematic()  # no ground: the netlist errors, not a sweep error
    netlist = NetlistResult(netlist="", errors=[Diagnostic(code="NO_GROUND", message="x")])
    step = ParameterStep.model_validate(component_step("c1", 1))
    result = run_step(schematic, OpAnalysis(), step, netlist, threading.Event())
    assert [e.code for e in result.errors] == ["NO_GROUND"]


def test_the_engine_gets_the_spice_name_and_values() -> None:
    seen: list[StepSweepConfig] = []

    def runner(netlist, analysis, config, cancel_event, on_progress=None):
        seen.append(config)
        return StepSweepResult(config.target_kind, config.target, config.unit, [], [])

    schematic = Schematic.model_validate(fixture("divider_op", "schematic.json"))
    netlist = NetlistResult.model_validate(fixture("divider_op", "netlist.json"))
    step = ParameterStep.model_validate(component_step("c3", 1000, 2000))
    run_step(schematic, OpAnalysis(), step, netlist, threading.Event(), runner=runner)
    temperature = ParameterStep.model_validate(
        {"target": "temperature", "values": {"kind": "list", "values": [-20, 85]}}
    )
    run_step(schematic, OpAnalysis(), temperature, netlist, threading.Event(), runner=runner)
    assert [(c.target_kind, c.target, c.values, c.unit) for c in seen] == [
        ("component", "R2", (1000, 2000), "Ω"),
        ("temp", "temp", (-20, 85), "°C"),
    ]


# --- Gathering the results ------------------------------------------------------------------

INFO = SweepInfo(target="component", component_id="c3", name="R2", unit="Ω")


def run(value: float, out: float, *errors: Diagnostic) -> StepRunResult:
    trace = Trace(name="v(out)", kind="voltage", unit="V", net="out", values=[out])
    result = SimulationResult(analysis="op", traces=[trace], errors=list(errors))
    return StepRunResult(step_index=0, value=value, result=result)


def test_gather_keeps_one_result_per_value() -> None:
    sweep = StepSweepResult("component", "R2", "Ω", [1, 2], [run(1, 5.0), run(2, 6.0)])
    result = gather(OpAnalysis(), INFO, sweep)
    assert [(s.value, s.traces[0].values) for s in result.steps] == [(1, [5.0]), (2, [6.0])]
    assert result.traces == result.steps[0].traces  # for a client that ignores `steps`
    assert result.sweep == INFO


def test_one_failed_value_fails_the_whole_sweep_and_its_error_is_said_once() -> None:
    # All or nothing, like a single run: a client never gets errors and curves together.
    error = Diagnostic(code="NO_CONVERGENCE", message="Pas de convergence.")
    steps = [run(1, 5.0, error), run(2, 6.0), run(3, 7.0, error)]
    result = gather(OpAnalysis(), INFO, StepSweepResult("component", "R2", "Ω", [], steps))
    assert (result.axis, result.traces, result.steps) == (None, [], [])
    assert result.errors == [error]


def test_gather_without_any_result() -> None:
    error = Diagnostic(code="SIMULATION_FAILED", message="La simulation a été annulée.")
    sweep = StepSweepResult("component", "R2", "Ω", [1], [], errors=[error])
    result = gather(OpAnalysis(), INFO, sweep)
    assert (result.axis, result.traces, result.steps, result.errors) == (None, [], [], [error])


def test_each_value_keeps_its_own_axis() -> None:
    def tran_run(value: float, times: list[float]) -> StepRunResult:
        trace = Trace(name="v(out)", kind="voltage", unit="V", values=[0.0] * len(times))
        axis = Axis(name="time", unit="s", values=times)
        result = SimulationResult(analysis="tran", axis=axis, traces=[trace])
        return StepRunResult(step_index=0, value=value, result=result)

    steps = [tran_run(1, [0, 1, 2]), tran_run(2, [0, 2])]
    result = gather(OpAnalysis(), INFO, StepSweepResult("component", "R2", "Ω", [], steps))
    assert [len(s.axis.values) for s in result.steps] == [3, 2]


# --- With ngspice ---------------------------------------------------------------------------


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_divider_step_on_r2() -> None:
    # 10 V on R1 = 1k and R2: v(out) = 10 * R2 / (1k + R2).
    result = client.post(
        "/api/simulate", json=request("divider_op", component_step("c3", 1000, 3000, 9000))
    ).json()
    assert result["errors"] == []
    outs = [next(t["values"][0] for t in s["traces"] if t["net"] == "out") for s in result["steps"]]
    assert outs == pytest.approx([5.0, 7.5, 9.0])
    assert result["sweep"] == {
        "target": "component", "component_id": "c3", "name": "R2", "unit": "Ω"
    }  # fmt: skip


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_temperature_step() -> None:
    step = {"target": "temperature", "values": {"kind": "linear", "start": -20, "stop": 80,
                                                "step": 50}}  # fmt: skip
    result = client.post("/api/simulate", json=request("half_wave_rectifier", step)).json()
    assert result["errors"] == []
    assert [s["value"] for s in result["steps"]] == [-20, 30, 80]
    assert result["sweep"]["unit"] == "°C"


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_step_fixture_is_the_route_answer() -> None:
    # scripts/export_step_fixture.py writes it; the traces must still be the route's.
    step = fixture("lowpass_ac", "step.json")
    expected = SimulationResult.model_validate(fixture("lowpass_ac", "result_step.json"))
    result = SimulationResult.model_validate(
        client.post("/api/simulate", json=request("lowpass_ac", step)).json()
    )
    assert result.sweep == expected.sweep
    assert [s.value for s in result.steps] == [s.value for s in expected.steps]
    for got, want in zip(result.steps, expected.steps, strict=True):
        assert got.axis.values == pytest.approx(want.axis.values)
        for a, b in zip(got.traces, want.traces, strict=True):
            assert a.name == b.name
            assert a.values == pytest.approx(b.values, rel=1e-6, abs=1e-12)


def temperature_request() -> dict:
    # half_wave_rectifier/*_temperature.json: a .dc of V1 at -20, 27 and 80 °C (#611).
    return {
        "schematic": fixture("half_wave_rectifier", "schematic.json"),
        "analysis": fixture("half_wave_rectifier", "analysis_temperature.json"),
        "step": fixture("half_wave_rectifier", "step_temperature.json"),
    }


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_temperature_fixture_is_the_route_answer() -> None:
    expected = SimulationResult.model_validate(
        fixture("half_wave_rectifier", "result_temperature.json")
    )
    result = SimulationResult.model_validate(
        client.post("/api/simulate", json=temperature_request()).json()
    )
    assert result.errors == []
    assert result.sweep == expected.sweep
    assert [s.value for s in result.steps] == [s.value for s in expected.steps]
    for got, want in zip(result.steps, expected.steps, strict=True):
        assert got.axis.values == pytest.approx(want.axis.values)
        for a, b in zip(got.traces, want.traces, strict=True):
            assert a.name == b.name
            assert a.values == pytest.approx(b.values, rel=1e-6, abs=1e-12)


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_a_diode_loses_about_2_mv_per_degree() -> None:
    # #611 acceptance: the forward voltage of a silicon diode drops by about 2 mV/°C.
    result = SimulationResult.model_validate(
        client.post("/api/simulate", json=temperature_request()).json()
    )
    assert result.sweep is not None and result.sweep.unit == "°C"
    drops = {}
    for step in result.steps:
        values = {t.name: t.values for t in step.traces}
        drops[step.value] = values["v(in)"][-1] - values["v(out)"][-1]  # at V1 = 5 V
    assert drops[-20.0] > drops[27.0] > drops[80.0]
    slope = (drops[80.0] - drops[-20.0]) / 100  # V/°C
    assert -2.5e-3 < slope < -1.5e-3


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_the_progress_of_a_sweep_names_each_step() -> None:
    # #608: the editor shows "value 2 of 3"; the engine fills step / step_count (#727).
    schematic = Schematic.model_validate(fixture("rc_tran", "schematic.json"))
    analysis = TypeAdapter(Analysis).validate_python(fixture("rc_tran", "analysis.json"))
    step = ParameterStep.model_validate(component_step("c2", 1000, 2200, 4700))
    seen: list[SimulationProgress] = []
    netlist = generate_netlist(schematic, analysis)
    result = run_step(
        schematic, analysis, step, netlist, threading.Event(), on_progress=seen.append
    )
    assert result.errors == [] and len(result.steps) == 3
    assert {(p.step, p.step_count) for p in seen} == {(1, 3), (2, 3), (3, 3)}
