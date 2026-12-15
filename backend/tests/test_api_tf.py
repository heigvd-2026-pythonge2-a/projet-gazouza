"""Transfer function (`.tf`, #609): checks, netlist line, route and engine."""

import json
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api import transfer
from app.api.transfer import run_tf
from app.engines.transfer import TransferFunctionResult
from app.main import app
from app.models import Diagnostic, NetlistResult, Schematic, SimulationResult, TfAnalysis
from app.netlist.connectivity import Nodes
from app.netlist.generate import generate_netlist, netlist_and_nodes

DIVIDER = Path(__file__).resolve().parents[2] / "shared" / "fixtures" / "divider_op"
client = TestClient(app)


def divider() -> Schematic:
    text = (DIVIDER / "schematic.json").read_text(encoding="utf-8")
    return Schematic.model_validate_json(text)


OUT = {"comp": "c3", "pin": "1"}  # R2's pin on node 'out'
IN = {"comp": "c2", "pin": "1"}  # R1's pin on node 'in'
GROUND = {"comp": "c3", "pin": "2"}  # R2's pin on the ground


def tf(**fields: object) -> TfAnalysis:
    return TfAnalysis.model_validate({"input_source_id": "c1", **fields})


def netlist() -> NetlistResult:
    return generate_netlist(divider(), tf(output_pin=OUT))


def nodes() -> Nodes:
    return netlist_and_nodes(divider(), tf(output_pin=OUT))[1]  # type: ignore[return-value]


def errors(analysis: TfAnalysis) -> list[tuple[str, dict]]:
    return [(e.code, e.params) for e in generate_netlist(divider(), analysis).errors]


# --- Netlist line ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("fields", "line"),
    [
        ({"output_pin": OUT}, ".tf v(out) V1"),
        ({"output_pin": OUT, "output_ref_pin": IN}, ".tf v(out,in) V1"),
        ({"output_pin": OUT, "output_ref_pin": GROUND}, ".tf v(out) V1"),
        ({"output_source_id": "c1"}, ".tf i(V1) V1"),
    ],
)
def test_the_netlist_ends_with_the_tf_line(fields: dict, line: str) -> None:
    result = generate_netlist(divider(), tf(**fields))
    assert result.errors == []
    assert result.netlist.splitlines()[-2:] == [line, ".end"]


# --- Checks ---------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("fields", "variant"),
    [
        ({"input_source_id": "c2", "output_pin": OUT}, "input_source"),  # a resistor
        ({"input_source_id": "zz", "output_pin": OUT}, "input_source"),
        ({"output_source_id": "c2"}, "output_source"),
        ({"output_source_id": "zz"}, "output_source"),
        ({"output_pin": GROUND}, "ground"),
        # Two pins of the same node: R1's pin 2 is on 'out' too.
        ({"output_pin": OUT, "output_ref_pin": {"comp": "c2", "pin": "2"}}, "same_net"),
        # A pin that does not exist, even an empty one (review of #729).
        ({"output_pin": {"comp": "zz", "pin": "1"}}, "output_pin"),
        ({"output_pin": {"comp": "c3", "pin": "9"}}, "output_pin"),
        ({"output_pin": {"comp": "", "pin": ""}}, "output_pin"),
        ({"output_pin": OUT, "output_ref_pin": {"comp": "zz", "pin": "1"}}, "output_pin"),
    ],
)
def test_impossible_settings_are_refused(fields: dict, variant: str) -> None:
    assert errors(tf(**fields)) == [("TF_INVALID", {"variant": variant})]


def test_a_bad_input_source_is_highlighted_when_it_exists() -> None:
    [error] = generate_netlist(divider(), tf(input_source_id="c2", output_pin=OUT)).errors
    assert [t.model_dump() for t in error.targets] == [{"comp": "c2"}]


# --- Route without ngspice ------------------------------------------------------------------


def test_a_tf_with_a_step_is_refused() -> None:
    body = {
        "schematic": json.loads((DIVIDER / "schematic.json").read_text(encoding="utf-8")),
        "analysis": {"kind": "tf", "input_source_id": "c1", "output_pin": OUT},
        "step": {"target": "temperature", "values": {"kind": "list", "values": [0, 50]}},
    }
    result = client.post("/api/simulate", json=body).json()
    assert [(e["code"], e["params"]) for e in result["errors"]] == [
        ("TF_INVALID", {"variant": "step"})
    ]
    assert result["transfer"] is None


def test_the_circuit_errors_come_before_the_step_refusal() -> None:
    # Review of #730: like run_step, the circuit is checked first and its warnings are kept.
    schematic = divider()
    schematic.components = [c for c in schematic.components if c.type != "ground"]
    body = {
        "schematic": schematic.model_dump(mode="json"),
        "analysis": {"kind": "tf", "input_source_id": "c1", "output_pin": OUT},
        "step": {"target": "temperature", "values": {"kind": "list", "values": [0, 50]}},
    }
    result = client.post("/api/simulate", json=body).json()
    assert "NO_GROUND" in [e["code"] for e in result["errors"]]
    assert "TF_INVALID" not in [e["code"] for e in result["errors"]]


def test_the_step_refusal_keeps_the_circuit_warnings() -> None:
    warning = Diagnostic(code="WIRE_DANGLING", message="Fil.")
    netlist = NetlistResult(netlist="* x\n.end\n", warnings=[warning])
    result = run_tf(netlist, None, tf(output_pin=OUT), threading.Event(), stepped=True)
    assert result.warnings == [warning]
    assert [e.params["variant"] for e in result.errors] == ["step"]


def test_netlist_errors_come_back_without_ngspice(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(transfer, "run_transfer_function", pytest.fail)
    error = Diagnostic(code="NO_GROUND", message="Pas de masse.")
    result = run_tf(NetlistResult(errors=[error]), None, tf(output_pin=OUT), threading.Event())
    assert result.errors == [error] and result.transfer is None


@pytest.mark.parametrize(
    "engine",
    [
        TransferFunctionResult(gain=None, gain_unit="V/V", input_resistance=1, output_resistance=1),
        TransferFunctionResult(gain=1, gain_unit="?", input_resistance=1, output_resistance=1),
    ],
)
def test_a_half_result_is_a_failure(
    monkeypatch: pytest.MonkeyPatch, engine: TransferFunctionResult
) -> None:
    monkeypatch.setattr(transfer, "run_transfer_function", lambda *_a, **_k: engine)
    result = run_tf(netlist(), nodes(), tf(output_pin=OUT), threading.Event())
    assert result.transfer is None
    assert [(e.code, e.params) for e in result.errors] == [
        ("SIMULATION_FAILED", {"variant": "tf_missing"})
    ]


def test_an_engine_error_is_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    error = Diagnostic(code="SINGULAR_MATRIX", message="Matrice singulière.")
    engine = TransferFunctionResult(errors=[error])
    monkeypatch.setattr(transfer, "run_transfer_function", lambda *_a, **_k: engine)
    result = run_tf(netlist(), nodes(), tf(output_pin=OUT), threading.Event())
    assert result.errors == [error] and result.transfer is None


def test_the_fixture_matches_the_contract() -> None:
    TfAnalysis.model_validate_json((DIVIDER / "analysis_tf.json").read_text(encoding="utf-8"))
    result = SimulationResult.model_validate_json(
        (DIVIDER / "result_tf.json").read_text(encoding="utf-8")
    )
    assert result.transfer is not None and result.errors == []


# --- With ngspice ---------------------------------------------------------------------------


@pytest.mark.ngspice
def test_the_divider_gives_the_fixture() -> None:
    # Compared field by field (review of #730): a new optional field of SimulationResult or
    # a last digit from another ngspice must not break it.
    body = {
        "schematic": json.loads((DIVIDER / "schematic.json").read_text(encoding="utf-8")),
        "analysis": json.loads((DIVIDER / "analysis_tf.json").read_text(encoding="utf-8")),
    }
    result = SimulationResult.model_validate(client.post("/api/simulate", json=body).json())
    expected = SimulationResult.model_validate_json(
        (DIVIDER / "result_tf.json").read_text(encoding="utf-8")
    )
    assert result.errors == expected.errors == []
    assert result.transfer is not None and expected.transfer is not None
    got, want = result.transfer, expected.transfer
    assert (got.gain_unit, got.output, got.input_source) == (
        want.gain_unit, want.output, want.input_source,
    )  # fmt: skip
    values = (got.gain, got.input_resistance, got.output_resistance)
    assert values == pytest.approx((want.gain, want.input_resistance, want.output_resistance))


@pytest.mark.ngspice
def test_an_output_current_gives_a_transconductance() -> None:
    body = {
        "schematic": json.loads((DIVIDER / "schematic.json").read_text(encoding="utf-8")),
        "analysis": {"kind": "tf", "input_source_id": "c1", "output_source_id": "c1"},
    }
    transfer_function = client.post("/api/simulate", json=body).json()["transfer"]
    assert transfer_function["gain_unit"] == "S"
    assert transfer_function["gain"] == pytest.approx(-1 / 2000)
    assert transfer_function["output"] == "i(V1)"
