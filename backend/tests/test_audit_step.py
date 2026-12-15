"""Parameter sweeps and the simulation stream, from the S11-12 backend audit (#697)."""

import json
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app.main as main_module
from app.api.step import run_step
from app.engines import StepSweepConfig, StepSweepResult
from app.main import _keep_worst, app
from app.models import (
    ComponentTarget,
    Diagnostic,
    NetlistResult,
    OpAnalysis,
    ParameterStep,
    Schematic,
)

FIXTURES = Path(__file__).parents[2] / "shared" / "fixtures"
client = TestClient(app)


def fixture(circuit: str, name: str) -> dict:
    return json.loads((FIXTURES / circuit / name).read_text(encoding="utf-8"))


def test_a_dc_source_with_spaces_around_its_waveform_is_swept() -> None:
    seen: list[StepSweepConfig] = []

    def runner(netlist, analysis, config, cancel_event, on_progress=None):  # type: ignore[no-untyped-def]
        seen.append(config)
        return StepSweepResult(config.target_kind, config.target, config.unit, [], [])

    data = fixture("divider_op", "schematic.json")
    source = next(c for c in data["components"] if c["id"] == "c1")
    source["params"]["waveform"] = " dc "  # the netlist checks accept it: so must the sweep
    netlist = NetlistResult.model_validate(fixture("divider_op", "netlist.json"))
    step = ParameterStep.model_validate(
        {"target": "component", "component_id": "c1", "values": {"kind": "list", "values": [1, 2]}}
    )
    result = run_step(
        Schematic.model_validate(data), OpAnalysis(), step, netlist, threading.Event(), runner
    )
    assert result.errors == []
    assert [c.target for c in seen] == ["V1"]


def led(code: str, comp: str, **params: float) -> Diagnostic:
    return Diagnostic(code=code, message=f"{comp} {params}", targets=[ComponentTarget(comp=comp)],
                      params=params)  # fmt: skip


def test_one_led_warning_per_led_with_the_worst_value() -> None:
    warnings: list[Diagnostic] = []
    for current in (40, 90, 60):
        _keep_worst(warnings, led("LED_OVERCURRENT", "d1", current_ma=current))
    _keep_worst(warnings, led("LED_OVERCURRENT", "d2", current_ma=35))
    _keep_worst(warnings, led("LED_REVERSE_VOLTAGE", "d1", voltage_v=6))
    _keep_worst(warnings, led("LED_REVERSE_VOLTAGE", "d1", voltage_v=5.5))
    assert [(w.code, w.targets[0].comp, w.params) for w in warnings] == [  # type: ignore[union-attr]
        ("LED_OVERCURRENT", "d1", {"current_ma": 90}),
        ("LED_OVERCURRENT", "d2", {"current_ma": 35}),
        ("LED_REVERSE_VOLTAGE", "d1", {"voltage_v": 6}),
    ]


def test_an_unexpected_error_ends_the_stream_with_a_failed_result(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("bug")

    monkeypatch.setattr(main_module, "_simulate", broken)
    body = {
        "schematic": fixture("divider_op", "schematic.json"),
        "analysis": fixture("divider_op", "analysis.json"),
    }
    response = client.post("/api/simulate/stream", json=body)
    assert response.status_code == 200
    events = [json.loads(line) for line in response.text.splitlines()]
    assert events[-1]["type"] == "result"
    [error] = events[-1]["result"]["errors"]
    assert (error["code"], error["params"]) == ("SIMULATION_FAILED", {"variant": "unexpected"})


def test_a_sweep_through_the_route_keeps_one_warning_per_led(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The wiring in _simulate(): each step's LED warnings go through _keep_worst."""
    from app.engines import StepRunResult
    from app.models import SimulationRequest, SimulationResult, Trace
    from tests.test_led_warnings import led_circuit

    def runner(netlist, analysis, config, cancel_event, on_progress=None):  # type: ignore[no-untyped-def]
        steps = []
        for index, (value, amps) in enumerate(zip(config.values, (0.04, 0.09, 0.06), strict=True)):
            traces = [
                Trace(name="i(D1)", kind="current", unit="A", component_id="d1", values=[amps]),
                Trace(name="v(a)", kind="voltage", unit="V", net="a", values=[2.0]),
            ]
            steps.append(
                StepRunResult(index, value, SimulationResult(analysis="op", traces=traces))
            )
        return StepSweepResult(config.target_kind, config.target, config.unit, [], steps)

    original = main_module.run_step
    monkeypatch.setattr(main_module, "run_step", lambda *a, **kw: original(*a, **kw, runner=runner))
    request = SimulationRequest.model_validate(
        {
            "schematic": led_circuit("5", "100").model_dump(by_alias=True),
            "analysis": {"kind": "op"},
            "step": {
                "target": "component",
                "component_id": "r1",
                "values": {"kind": "list", "values": [10, 20, 30]},
            },  # fmt: skip
        }
    )
    result = main_module._simulate(request, threading.Event())
    overcurrent = [w for w in result.warnings if w.code == "LED_OVERCURRENT"]
    assert [w.params["current_ma"] for w in overcurrent] == [90]
