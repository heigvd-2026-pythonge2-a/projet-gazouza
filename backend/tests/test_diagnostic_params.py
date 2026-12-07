"""Structured `Diagnostic.params` tests across netlist checks, warnings, engine, and models."""

from types import SimpleNamespace
from typing import cast

from fastapi.testclient import TestClient

from app.engines import runner as runner_module
from app.engines.runner import run_simulation
from app.main import app
from app.models import (
    AcAnalysis,
    Analysis,
    DcAnalysis,
    NetlistResult,
    OpAnalysis,
    Schematic,
    SimulationResult,
    Trace,
    TranAnalysis,
)
from app.netlist.generate import generate_netlist
from app.netlist.leds import led_warnings
from app.netlist.timestep import tran_step_warnings


def _comp(comp_id: str, comp_type: str, name: str | None = None, **params: str) -> dict:
    return {
        "id": comp_id,
        "type": comp_type,
        "name": name,
        "position": {"x": 0, "y": 0},
        "params": params,
    }


def _pin_wire(wire_id: str, comp_a: str, pin_a: str, comp_b: str, pin_b: str) -> dict:
    return {
        "id": wire_id,
        "from": {"comp": comp_a, "pin": pin_a},
        "to": {"comp": comp_b, "pin": pin_b},
    }


def _schema(components: list[dict], wires: list[dict], junctions: list[dict] = ()) -> Schematic:
    return Schematic.model_validate(
        {"components": components, "wires": wires, "junctions": list(junctions)}
    )


def test_checks_populate_structured_params() -> None:
    s = _schema(
        [
            _comp("dup", "ground"),
            _comp("dup", "resistor", "X1", resistance="oops"),
            _comp("u_bad", "unknown_part", "U1"),
            _comp("no_name", "resistor", None, resistance="1m"),
            _comp("missing_p", "resistor", "R2"),
            _comp("bad_choice", "diode", "D1", model="NOPE"),
            _comp("bad_lbl", "label", None, net="n1"),
            _comp("milli", "resistor", "R3", resistance="10M"),
            _comp("op1", "opamp", "U1"),
            _comp("op2", "opamp", "XU1"),
            _comp("r_dup1", "resistor", "R9", resistance="1k"),
            _comp("r_dup2", "resistor", "R9", resistance="1k"),
            _comp("lbl_a", "label", None, net="a"),
            _comp("lbl_b", "label", None, net="b"),
            _comp("lbl_g", "label", None, net="gnd"),
            _comp("r_short", "resistor", "R4", resistance="1k"),
            _comp("g", "ground"),
        ],
        [
            _pin_wire("w1", "op1", "+", "g", "1"),
            _pin_wire("w2", "lbl_a", "1", "lbl_b", "1"),
            _pin_wire("w3", "lbl_g", "1", "g", "1"),
            _pin_wire("w4", "r_short", "1", "r_short", "2"),
            {"id": "w_free", "from": {"x": 0, "y": 0}, "to": {"x": 2, "y": 0}},
            {
                "id": "w_bad_end",
                "from": {"comp": "missing_comp", "pin": "1"},
                "to": {"junction": "missing_j"},
            },
        ],
        [{"id": "j_lone", "position": {"x": 4, "y": 4}}],
    )

    res = generate_netlist(
        s, AcAnalysis(input_source_id="missing", start_frequency=1, stop_frequency=10)
    )
    by_code: dict[str, list[dict]] = {}
    for d in [*res.errors, *res.warnings]:
        by_code.setdefault(d.code, []).append(d.params)

    assert {"id": "dup"} in by_code["DUPLICATE_ID"]
    assert {"type": "unknown_part"} in by_code["UNKNOWN_TYPE"]
    assert {"type": "resistor", "label": "Résistance"} in by_code["MISSING_NAME"]
    assert any(p.get("prefix") == "R" and p.get("name") == "X1" for p in by_code["BAD_PREFIX"])
    assert any(
        p.get("comp_type") == "resistor" and p.get("param") == "resistance"
        for p in by_code["MISSING_PARAM"]
    )
    assert any(
        p.get("variant") == "choice" and p.get("value") == "NOPE" for p in by_code["BAD_VALUE"]
    )
    assert any(
        p.get("variant") == "param" and p.get("param") == "resistance" for p in by_code["BAD_VALUE"]
    )
    assert {"value": "n1"} in by_code["BAD_LABEL_NAME"]
    assert any(
        p.get("value") == "10M" and p.get("mega") == "10Meg" for p in by_code["MILLI_SUFFIX"]
    )
    assert any(
        p.get("variant") == "same" and p.get("name") == "R9" for p in by_code["DUPLICATE_NAME"]
    )
    assert any(
        p.get("variant") == "spice" and p.get("spice") == "XU1" for p in by_code["DUPLICATE_NAME"]
    )
    assert {"wire": "w_bad_end", "variant": "pin"} in by_code["UNKNOWN_ENDPOINT"]
    assert {"wire": "w_bad_end", "variant": "junction"} in by_code["UNKNOWN_ENDPOINT"]
    assert {"wire": "w_free"} in by_code["WIRE_DANGLING"]
    assert {"junction": "j_lone"} in by_code["JUNCTION_DANGLING"]
    assert {"variant": "missing"} in by_code["AC_SOURCE_NOT_FOUND"]

    # Second schematic (no blocking errors) for node-level checks
    s_nodes = _schema(
        [
            _comp("v1", "voltage_source", "V1", waveform="dc", dc="5"),
            _comp("r1", "resistor", "R1", resistance="1k"),
            _comp("la", "label", None, net="a"),
            _comp("lb", "label", None, net="b"),
            _comp("lg", "label", None, net="zero"),
            _comp("g", "ground"),
        ],
        [
            _pin_wire("w1", "r1", "1", "r1", "2"),
            _pin_wire("w2", "la", "1", "lb", "1"),
            _pin_wire("w3", "lg", "1", "g", "1"),
        ],
    )
    res_nodes = generate_netlist(
        s_nodes, DcAnalysis(source_id="nope", start=0, stop=1000, step=0.001)
    )
    node_codes: dict[str, list[dict]] = {}
    for d in [*res_nodes.errors, *res_nodes.warnings]:
        node_codes.setdefault(d.code, []).append(d.params)

    assert {"variant": "missing"} in node_codes["DC_SOURCE_NOT_FOUND"]
    assert any(
        p.get("variant") == "many_points" and p.get("advice") == "dc_step"
        for p in node_codes["SIMULATION_FAILED"]
    )
    assert any(
        p.get("variant") == "pin" and p.get("subject_name") == "V1"
        for p in node_codes["PIN_NOT_CONNECTED"]
    )
    assert {"names": "a, b"} in node_codes["LABEL_CONFLICT"]
    assert {"subject_kind": "label", "subject_name": "zero"} in node_codes["LABEL_ON_GROUND"]
    assert any(
        p.get("variant") == "node" and p.get("subject_name") == "R1"
        for p in node_codes["SHORTED_COMPONENT"]
    )

    res_tran_points = generate_netlist(s_nodes, TranAnalysis(stop_time=1e-3, points=300_000))
    assert any(
        w.code == "SIMULATION_FAILED"
        and w.params == {"variant": "many_points", "points": 300_000, "advice": "tran_points"}
        for w in res_tran_points.warnings
    )
    res_tran_step = generate_netlist(s_nodes, TranAnalysis(stop_time=10, max_step=1e-6))
    assert any(
        w.code == "SIMULATION_FAILED"
        and w.params == {"variant": "many_points", "points": 10_000_000, "advice": "tran_max_step"}
        for w in res_tran_step.warnings
    )
    res_tran_overflow = generate_netlist(s_nodes, TranAnalysis(stop_time=1e300, max_step=1e-100))
    assert any(
        w.code == "SIMULATION_FAILED"
        and w.params == {"variant": "too_many_points", "advice": "tran_max_step"}
        for w in res_tran_overflow.warnings
    )


def test_leds_and_timestep_populate_params() -> None:
    led_schema = _schema(
        [
            _comp("v1", "voltage_source", "V1", waveform="dc", dc="10"),
            _comp("d1", "led", "D1", model="D_LED_RED"),
            _comp("g", "ground"),
        ],
        [
            _pin_wire("w1", "v1", "+", "d1", "K"),
            _pin_wire("w2", "d1", "A", "g", "1"),
            _pin_wire("w3", "v1", "-", "g", "1"),
        ],
    )
    sim_res = SimulationResult(
        analysis="op",
        traces=[
            Trace(name="v(n1)", kind="voltage", unit="V", net="n1", values=[10.0]),
            Trace(name="I(D1)", kind="current", unit="A", component_id="d1", values=[0.04]),
        ],
    )
    warnings = led_warnings(led_schema, sim_res)
    assert warnings[0].code == "LED_OVERCURRENT"
    assert warnings[0].params == {"name": "D1", "current_ma": 40}
    assert warnings[1].code == "LED_REVERSE_VOLTAGE"
    assert warnings[1].params == {"name": "D1", "voltage_v": 10.0}

    sin_schema = _schema(
        [
            _comp(
                "v1",
                "voltage_source",
                "V1",
                waveform="sin",
                frequency="10k",
                amplitude="5",
                offset="0",
            ),
            _comp(
                "v2",
                "voltage_source",
                "V2",
                waveform="pulse",
                width="10u",
                period="100u",
                rise="1n",
                fall="1n",
                delay="0",
            ),
            _comp("g", "ground"),
        ],
        [_pin_wire("w1", "v1", "-", "g", "1"), _pin_wire("w2", "v2", "-", "g", "1")],
    )
    ts_warnings = tran_step_warnings(sin_schema, TranAnalysis(stop_time=1.0, points=100))
    assert ts_warnings[0].code == "TRAN_STEP_TOO_LARGE"
    assert ts_warnings[0].params["comp"] == "V1"
    assert ts_warnings[0].params["source_kind"] == "sin"
    assert ts_warnings[0].params["variant"] == "min_points"
    assert ts_warnings[0].params["min_points"] == 200_000
    assert ts_warnings[1].params["source_kind"] == "pulse_high"
    assert ts_warnings[1].params["variant"] == "min_points"

    fast_sin = _schema(
        [
            _comp(
                "v1",
                "voltage_source",
                "V1",
                waveform="sin",
                frequency="1e12",
                amplitude="5",
                offset="0",
            ),
            _comp("g", "ground"),
        ],
        [_pin_wire("w1", "v1", "-", "g", "1")],
    )
    too_many_warnings = tran_step_warnings(fast_sin, TranAnalysis(stop_time=1.0, points=100))
    assert too_many_warnings[0].code == "TRAN_STEP_TOO_LARGE"
    assert too_many_warnings[0].params["variant"] == "too_many"
    assert "min_points" not in too_many_warnings[0].params


def test_runner_and_models_populate_params(monkeypatch) -> None:
    empty_nl = NetlistResult(netlist="   ")
    res_empty = run_simulation(empty_nl, OpAnalysis())
    assert res_empty.errors[0].params == {"variant": "empty_netlist"}

    valid_nl = NetlistResult(
        netlist="* divider\nV1 n1 0 DC 5\nR1 n1 0 1k\n.op\n.end\n",
        nets={"n1": ["w1"], "0": ["w2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    res_bad_kind = run_simulation(valid_nl, cast(Analysis, SimpleNamespace(kind="op")))
    assert res_bad_kind.errors[0].params == {"variant": "unsupported_analysis", "kind": "op"}

    monkeypatch.setattr(
        runner_module,
        "locate_ngspice",
        lambda: (_ for _ in ()).throw(runner_module.NgspiceNotFoundError("missing")),
    )
    res_no_ngspice = run_simulation(valid_nl, OpAnalysis())
    assert res_no_ngspice.errors[0].params == {"variant": "ngspice_not_found"}

    client = TestClient(app)
    resp = client.post("/api/models", json={"file_name": "bad.json", "text": "not json"})
    payload = resp.json()
    assert payload["errors"][0]["code"] == "MODEL_FILE_INVALID"
    assert "reason" in payload["errors"][0]["params"]
