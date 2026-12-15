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
from app.netlist.generate import generate_netlist

DIVIDER = Path(__file__).resolve().parents[2] / "shared" / "fixtures" / "divider_op"
client = TestClient(app)


def divider() -> Schematic:
    text = (DIVIDER / "schematic.json").read_text(encoding="utf-8")
    return Schematic.model_validate_json(text)


def tf(**fields: str) -> TfAnalysis:
    return TfAnalysis.model_validate({"input_source_id": "c1", **fields})


def errors(analysis: TfAnalysis) -> list[tuple[str, dict]]:
    return [(e.code, e.params) for e in generate_netlist(divider(), analysis).errors]


# --- Netlist line ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("fields", "line"),
    [
        ({"output_net": "out"}, ".tf v(out) V1"),
        ({"output_net": "out", "output_ref_net": "in"}, ".tf v(out,in) V1"),
        ({"output_net": "out", "output_ref_net": "0"}, ".tf v(out) V1"),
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
        ({"input_source_id": "c2", "output_net": "out"}, "input_source"),  # a resistor
        ({"input_source_id": "zz", "output_net": "out"}, "input_source"),
        ({"output_source_id": "c2"}, "output_source"),
        ({"output_source_id": "zz"}, "output_source"),
        ({"output_net": "0"}, "ground"),
        ({"output_net": "out", "output_ref_net": "out"}, "same_net"),
    ],
)
def test_impossible_settings_are_refused(fields: dict, variant: str) -> None:
    assert errors(tf(**fields)) == [("TF_INVALID", {"variant": variant})]


@pytest.mark.parametrize(
    "fields", [{"output_net": "zz"}, {"output_net": "out", "output_ref_net": "zz"}]
)
def test_an_unknown_output_node_is_named(fields: dict) -> None:
    assert errors(tf(**fields)) == [("TF_INVALID", {"variant": "output_net", "net": "zz"})]


def test_a_bad_input_source_is_highlighted_when_it_exists() -> None:
    [error] = generate_netlist(divider(), tf(input_source_id="c2", output_net="out")).errors
    assert [t.model_dump() for t in error.targets] == [{"comp": "c2"}]


# --- Route without ngspice ------------------------------------------------------------------


def test_a_tf_with_a_step_is_refused() -> None:
    body = {
        "schematic": json.loads((DIVIDER / "schematic.json").read_text(encoding="utf-8")),
        "analysis": {"kind": "tf", "input_source_id": "c1", "output_net": "out"},
        "step": {"target": "temperature", "values": {"kind": "list", "values": [0, 50]}},
    }
    result = client.post("/api/simulate", json=body).json()
    assert [(e["code"], e["params"]) for e in result["errors"]] == [
        ("TF_INVALID", {"variant": "step"})
    ]
    assert result["transfer"] is None


def test_netlist_errors_come_back_without_ngspice(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(transfer, "run_transfer_function", pytest.fail)
    error = Diagnostic(code="NO_GROUND", message="Pas de masse.")
    result = run_tf(NetlistResult(errors=[error]), tf(output_net="out"), threading.Event())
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
    result = run_tf(NetlistResult(netlist="* x\n.end\n"), tf(output_net="out"), threading.Event())
    assert result.transfer is None
    assert [(e.code, e.params) for e in result.errors] == [
        ("SIMULATION_FAILED", {"variant": "tf_missing"})
    ]


def test_an_engine_error_is_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    error = Diagnostic(code="SINGULAR_MATRIX", message="Matrice singulière.")
    engine = TransferFunctionResult(errors=[error])
    monkeypatch.setattr(transfer, "run_transfer_function", lambda *_a, **_k: engine)
    result = run_tf(NetlistResult(netlist="* x\n.end\n"), tf(output_net="out"), threading.Event())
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
    body = {
        "schematic": json.loads((DIVIDER / "schematic.json").read_text(encoding="utf-8")),
        "analysis": json.loads((DIVIDER / "analysis_tf.json").read_text(encoding="utf-8")),
    }
    expected = json.loads((DIVIDER / "result_tf.json").read_text(encoding="utf-8"))
    assert client.post("/api/simulate", json=body).json() == expected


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
