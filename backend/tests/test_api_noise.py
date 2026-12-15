"""Noise analysis (`.noise`, #610): checks, netlist line, route and engine."""

import json
import math
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api import noise
from app.api.noise import run_noise
from app.engines.noise import NoiseResult
from app.main import app
from app.models import Axis, Diagnostic, NetlistResult, NoiseAnalysis, Schematic, SimulationResult
from app.netlist.checks import minimum_points
from app.netlist.generate import generate_netlist

DIVIDER = Path(__file__).resolve().parents[2] / "shared" / "fixtures" / "divider_op"
client = TestClient(app)
BOLTZMANN = 1.380649e-23
ROOM = 300.15  # 27 °C, the default temperature of ngspice


def divider() -> Schematic:
    return Schematic.model_validate_json((DIVIDER / "schematic.json").read_text(encoding="utf-8"))


def noise_analysis(**fields: object) -> NoiseAnalysis:
    base = {"input_source_id": "c1", "output_net": "out", "start_frequency": 10.0,
            "stop_frequency": 1e5, "points_per_decade": 2}  # fmt: skip
    return NoiseAnalysis.model_validate({**base, **fields})


def errors(analysis: NoiseAnalysis) -> list[tuple[str, dict]]:
    return [(e.code, e.params) for e in generate_netlist(divider(), analysis).errors]


def body(analysis: dict, **extra: object) -> dict:
    schematic = json.loads((DIVIDER / "schematic.json").read_text(encoding="utf-8"))
    return {"schematic": schematic, "analysis": analysis, **extra}


# --- Netlist ---------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("ref", "line"),
    [
        (None, ".noise v(out) V1 dec 2 10 100k"),
        ("0", ".noise v(out) V1 dec 2 10 100k"),
        ("in", ".noise v(out,in) V1 dec 2 10 100k"),
    ],
)
def test_the_netlist_ends_with_the_noise_line(ref: str | None, line: str) -> None:
    result = generate_netlist(divider(), noise_analysis(output_ref_net=ref))
    assert result.errors == []
    assert result.netlist.splitlines()[-2:] == [line, ".end"]


def test_the_input_source_gets_an_ac_value() -> None:
    # Without it ngspice stops on 'ac input not found'.
    netlist = generate_netlist(divider(), noise_analysis()).netlist
    assert "V1 in 0 DC 10 AC 1" in netlist.splitlines()


def test_the_points_are_counted_like_an_ac() -> None:
    assert minimum_points(noise_analysis()) == pytest.approx(9)


# --- Checks ---------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("fields", "variant"),
    [
        ({"input_source_id": "c2"}, "input_source"),  # a resistor
        ({"input_source_id": "zz"}, "input_source"),
        ({"output_net": "0"}, "ground"),
        ({"output_ref_net": "out"}, "same_net"),
    ],
)
def test_impossible_settings_are_refused(fields: dict, variant: str) -> None:
    assert errors(noise_analysis(**fields)) == [("NOISE_INVALID", {"variant": variant})]


@pytest.mark.parametrize("fields", [{"output_net": "zz"}, {"output_ref_net": "zz"}])
def test_an_unknown_output_node_is_named(fields: dict) -> None:
    expected = [("NOISE_INVALID", {"variant": "output_net", "net": "zz"})]
    assert errors(noise_analysis(**fields)) == expected


@pytest.mark.parametrize("stop", [10.0, 1.0])
def test_the_frequencies_must_go_up(stop: float) -> None:
    expected = [("NOISE_INVALID", {"variant": "range", "start": 10.0, "stop": stop})]
    assert errors(noise_analysis(stop_frequency=stop)) == expected


# --- Route without ngspice ------------------------------------------------------------------


def test_a_noise_with_a_step_is_refused() -> None:
    step = {"target": "temperature", "values": {"kind": "list", "values": [0, 50]}}
    analysis = noise_analysis().model_dump()
    result = client.post("/api/simulate", json=body(analysis, step=step)).json()
    assert [(e["code"], e["params"]) for e in result["errors"]] == [
        ("NOISE_INVALID", {"variant": "step"})
    ]
    assert result["noise"] is None


def test_netlist_errors_come_back_without_ngspice(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(noise, "run_noise_analysis", pytest.fail)
    error = Diagnostic(code="NO_GROUND", message="Pas de masse.")
    result = run_noise(NetlistResult(errors=[error]), noise_analysis(), threading.Event())
    assert result.errors == [error] and result.noise is None


@pytest.mark.parametrize(
    ("engine", "code"),
    [
        (NoiseResult(), "SIMULATION_FAILED"),  # no axis and no error: never half a result
        (NoiseResult(errors=[Diagnostic(code="NO_CONVERGENCE", message="x")]), "NO_CONVERGENCE"),
    ],
)
def test_an_engine_failure_gives_no_spectra(
    monkeypatch: pytest.MonkeyPatch, engine: NoiseResult, code: str
) -> None:
    monkeypatch.setattr(noise, "run_noise_analysis", lambda *_a, **_k: engine)
    netlist = NetlistResult(netlist="* x\n.end\n", components={"V1": "c1"})
    result = run_noise(netlist, noise_analysis(), threading.Event())
    assert result.noise is None and [e.code for e in result.errors] == [code]


def test_a_current_input_gives_a_current_noise(monkeypatch: pytest.MonkeyPatch) -> None:
    engine = NoiseResult(
        axis=Axis(name="frequency", unit="Hz", values=[10.0]),
        onoise_spectrum=[1e-9], inoise_spectrum=[1e-12], inoise_unit="A/√Hz",
        onoise_total=1e-8, inoise_total=1e-11, inoise_total_unit="A",
    )  # fmt: skip
    monkeypatch.setattr(noise, "run_noise_analysis", lambda *_a, **_k: engine)
    netlist = NetlistResult(netlist="* x\n.end\n", components={"I1": "c1"})
    result = run_noise(netlist, noise_analysis(output_ref_net="0"), threading.Event())
    assert result.noise is not None
    assert (result.noise.input_unit, result.noise.input_total_unit) == ("A/√Hz", "A")
    assert (result.noise.output, result.noise.input_source) == ("v(out)", "I1")


def test_the_fixture_matches_the_contract() -> None:
    NoiseAnalysis.model_validate_json((DIVIDER / "analysis_noise.json").read_text("utf-8"))
    result = SimulationResult.model_validate_json(
        (DIVIDER / "result_noise.json").read_text(encoding="utf-8")
    )
    assert result.noise is not None and result.axis is not None and result.errors == []
    assert len(result.noise.output_spectrum) == len(result.axis.values)


# --- With ngspice ---------------------------------------------------------------------------


@pytest.mark.ngspice
def test_the_divider_gives_the_fixture() -> None:
    analysis = json.loads((DIVIDER / "analysis_noise.json").read_text(encoding="utf-8"))
    expected = json.loads((DIVIDER / "result_noise.json").read_text(encoding="utf-8"))
    assert client.post("/api/simulate", json=body(analysis)).json() == expected


@pytest.mark.ngspice
def test_the_noise_of_resistors_is_the_thermal_noise() -> None:
    # #610: the output sees R1 // R2 = 500 Ω, whose noise is sqrt(4 k T R).
    analysis = noise_analysis().model_dump()
    result = client.post("/api/simulate", json=body(analysis)).json()
    expected = math.sqrt(4 * BOLTZMANN * ROOM * 500)
    assert result["noise"]["output_spectrum"] == pytest.approx([expected] * 9, rel=1e-5)
    # The input sees half of the output: the divider's gain is 0.5.
    assert result["noise"]["input_spectrum"][0] == pytest.approx(2 * expected, rel=1e-5)
