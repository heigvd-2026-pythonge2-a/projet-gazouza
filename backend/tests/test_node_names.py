"""Labels ngspice cannot read as written, 'v+', '-15', '5V' (#741): the netlist gives them
another name, and the answers name them as the student did."""

import pytest
from fastapi.testclient import TestClient

from app.engines import NgspiceNotFoundError, locate_ngspice
from app.main import app
from app.mcp.tools import build_netlist, simulate
from app.models import (
    Diagnostic,
    OpAnalysis,
    Schematic,
    SchematicParameter,
    SimulationResult,
    Trace,
)
from app.models.netlist import ComponentTarget, NetTarget
from app.netlist.generate import generate_netlist, netlist_and_nodes
from app.netlist.node_names import NODE_NAME, restore_result, spice_nodes

client = TestClient(app)


def has_ngspice() -> bool:
    try:
        locate_ngspice()
    except NgspiceNotFoundError:
        return False
    return True


ngspice = [
    pytest.mark.ngspice,
    pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available"),
]


def circuit(top: str = "v+", mid: str = "v-", formula: str = "v(v+, v-)") -> Schematic:
    """V1 (10 V) -> node `top` -> R1 -> node `mid` -> R2 -> ground, and a B source on `sum`."""

    def part(comp_id: str, comp_type: str, name: str | None = None, **params: str) -> dict:
        return {"id": comp_id, "type": comp_type, "name": name, "position": {"x": 0, "y": 0},
                "params": params}  # fmt: skip

    components = [
        part("v1", "voltage_source", "V1", waveform="dc", dc="10"),
        part("r1", "resistor", "R1", resistance="1k"),
        part("r2", "resistor", "R2", resistance="3k"),
        part("b1", "behavioral_voltage", "B1", expression=formula),
        part("r3", "resistor", "R3", resistance="1k"),
        part("lt", "label", net=top),
        part("lm", "label", net=mid),
        part("ls", "label", net="sum"),
        part("g", "ground"),
    ]
    ends = [
        ("v1", "+", "lt", "1"), ("r1", "1", "lt", "1"), ("r1", "2", "lm", "1"),
        ("r2", "1", "lm", "1"), ("r2", "2", "g", "1"), ("v1", "-", "g", "1"),
        ("b1", "+", "ls", "1"), ("r3", "1", "ls", "1"), ("b1", "-", "g", "1"),
        ("r3", "2", "g", "1"),
    ]  # fmt: skip
    wires = [
        {"id": f"w{n}", "from": {"comp": a, "pin": pa}, "to": {"comp": b, "pin": pb}}
        for n, (a, pa, b, pb) in enumerate(ends)
    ]
    return Schematic.model_validate({"components": components, "wires": wires})


def body(analysis: dict, schematic: Schematic | None = None, **extra: object) -> dict:
    schematic = schematic or circuit()
    return {"schematic": schematic.model_dump(mode="json", by_alias=True), "analysis": analysis,
            **extra}  # fmt: skip


# --- Names -----------------------------------------------------------------------------------


@pytest.mark.parametrize("name", ["v+", "v-", "+15", "-15", "5V", "out", "a-b", "_a", "IN+_2"])
def test_accepted_names(name: str) -> None:
    assert NODE_NAME.fullmatch(name)


@pytest.mark.parametrize("name", ["", "0", "15", "+", "_", "a b", "a,b", "v(a)", "é", "a\n", "a.b"])
def test_refused_names(name: str) -> None:
    assert not NODE_NAME.fullmatch(name)


def test_spice_names() -> None:
    names = ["0", "out", "n1", "v+", "v-", "+15", "-15", "5V"]
    assert spice_nodes(names) == {
        "v+": "v_p", "v-": "v_m", "+15": "n_p15", "-15": "n_m15", "5V": "n_5V",
    }  # fmt: skip


def test_two_names_never_become_one() -> None:
    assert spice_nodes(["v+", "V_P"]) == {"v+": "v_p_2"}
    assert spice_nodes(["v+", "v_p", "V_p_2"]) == {"v+": "v_p_3"}
    assert spice_nodes(["5V", "_5V"]) == {"5V": "n_5V", "_5V": "n_5V_2"}
    assert spice_nodes(["v+"], taken=["V_P"]) == {"v+": "v_p_2"}  # a source named V_P


# --- Netlist ---------------------------------------------------------------------------------


def test_the_netlist_has_safe_names_and_the_nets_the_typed_ones() -> None:
    result = generate_netlist(circuit(), OpAnalysis())
    assert result.errors == []
    lines = result.netlist.splitlines()
    assert "V1 v_p 0 DC 10" in lines
    assert "R1 v_p v_m 1k" in lines
    assert "B1 sum 0 V=v(v_p,v_m)" in [line.replace(", ", ",") for line in lines]
    assert set(result.nets) == {"v+", "v-", "sum", "0"}
    engine, nodes = netlist_and_nodes(circuit(), OpAnalysis())
    assert set(engine.nets) == {"v_p", "v_m", "sum", "0"}
    assert nodes is not None and nodes.shown == {"v_p": "v+", "v_m": "v-"}


def test_v_plus_and_v_p_stay_two_nodes() -> None:
    result = generate_netlist(circuit("v+", "v_p", "v(V+) - v(v_p)"), OpAnalysis())
    assert "R1 v_p_2 v_p 1k" in result.netlist.splitlines()
    assert set(result.nets) == {"v+", "v_p", "sum", "0"}


def with_parameter(name: str, value: str) -> Schematic:
    schematic = circuit(formula=f"v(v+)*{name}")
    parameter = SchematicParameter(name=name, value=value)
    return schematic.model_copy(update={"parameters": [parameter]})


@pytest.mark.parametrize("name", ["v_p", "V_P"])
def test_a_parameter_keeps_its_name(name: str) -> None:
    schematic = with_parameter(name, "1M")
    engine, nodes = netlist_and_nodes(schematic, OpAnalysis())
    assert nodes is not None and nodes.shown["v_p_2"] == "v+"
    assert f"B1 sum 0 V=v(v_p_2)*{name}" in engine.netlist.splitlines()
    # The warning on the parameter ('1M' is milli) goes through restore_result() too.
    result = SimulationResult(analysis="op", traces=[], errors=[], warnings=engine.warnings)
    (warning,) = restore_result(result, nodes.shown).warnings
    assert warning.params["parameter"] == name
    assert f"« {name} »" in warning.message and "v+" not in warning.message


def test_an_unknown_node_is_still_refused_in_a_formula() -> None:
    errors = generate_netlist(circuit(formula="v(v+) + v(w-)"), OpAnalysis()).errors
    assert [(e.code, e.params["variant"], e.params["node"]) for e in errors] == [
        ("BAD_VALUE", "expression_node", "w-")
    ]


def test_a_node_named_5m_is_not_a_milli_number() -> None:
    result = generate_netlist(circuit("5M", "v-", "v(5M)"), OpAnalysis())
    assert (result.errors, result.warnings) == ([], [])


# --- Results ---------------------------------------------------------------------------------


def test_restore_every_place_that_names_a_node() -> None:
    diagnostic = Diagnostic(
        code="SINGULAR_MATRIX",
        message="Matrice singulière : le nœud « v_p » est flottant, pas v_p_2 ni xv_p.",
        targets=[NetTarget(net="v_p"), ComponentTarget(comp="v_p")],
        params={"node": "V_P", "count": 2},
    )
    traces = [
        Trace(name="v(v_p)", kind="voltage", unit="V", net="v_p", values=[1]),
        Trace(name="i(R1)", kind="current", unit="A", component_id="r1", values=[1]),
    ]
    result = SimulationResult(analysis="op", traces=traces, errors=[diagnostic])
    restored = restore_result(result, {"v_p": "v+"})
    assert [(t.name, t.net) for t in restored.traces] == [("v(v+)", "v+"), ("i(R1)", None)]
    error = restored.errors[0]
    assert "« v+ »" in error.message and "v_p_2 ni xv_p" in error.message
    assert error.params == {"node": "v+", "count": 2}
    assert error.targets == [NetTarget(net="v+"), ComponentTarget(comp="v_p")]
    assert restore_result(result, {}) is result


# --- With the real ngspice -------------------------------------------------------------------


def with_marks(func):
    for mark in ngspice:
        func = mark(func)
    return func


def post(payload: dict) -> dict:
    answer = client.post("/api/simulate", json=payload).json()
    assert answer["errors"] == []
    return answer


@with_marks
@pytest.mark.parametrize(
    ("top", "mid"), [("v+", "v-"), ("+15", "-15"), ("v+", "v_p"), ("5V", "V+")]
)
def test_simulation_with_the_typed_names(top: str, mid: str) -> None:
    result = post(body({"kind": "op"}, circuit(top, mid, f"v({top}) - 2*v({mid})")))
    voltages = {t["net"]: t["values"][0] for t in result["traces"] if t["kind"] == "voltage"}
    assert voltages == pytest.approx({top: 10, mid: 7.5, "sum": -5})
    assert {f"v({top})", f"v({mid})", "v(sum)"} <= {t["name"] for t in result["traces"]}


@with_marks
def test_step_noise_and_tf_name_the_typed_nodes() -> None:
    values = {"kind": "list", "values": [1000, 3000]}
    result = post(
        body({"kind": "op"}, step={"target": "component", "component_id": "r2", "values": values})
    )
    assert [{t["net"] for t in s["traces"] if t["net"]} for s in result["steps"]] == [
        {"v+", "v-", "sum"}
    ] * 2
    pins = {"input_source_id": "v1", "output_pin": {"comp": "r2", "pin": "1"},
            "output_ref_pin": {"comp": "r1", "pin": "1"}}  # fmt: skip
    noise = {"kind": "noise", "start_frequency": 10, "stop_frequency": 1000,
             "points_per_decade": 2, **pins}  # fmt: skip
    assert post(body(noise))["noise"]["output"] == "v(v-,v+)"
    assert post(body({"kind": "tf", **pins}))["transfer"]["output"].replace(" ", "") == "v(v-,v+)"


@with_marks
def test_led_warning_on_a_typed_name() -> None:
    schematic = circuit()
    data = schematic.model_dump(mode="json", by_alias=True)
    data["components"].append(
        {"id": "d1", "type": "led", "name": "D1", "position": {"x": 0, "y": 0},
         "params": {"model": "D_LED_RED"}}
    )  # fmt: skip
    for pin, comp in (("K", "lt"), ("A", "g")):
        data["wires"].append(
            {"id": f"d{pin}", "from": {"comp": "d1", "pin": pin}, "to": {"comp": comp, "pin": "1"}}
        )
    result = post({"schematic": data, "analysis": {"kind": "op"}})
    assert [w["code"] for w in result["warnings"]] == ["LED_REVERSE_VOLTAGE"]


@with_marks
def test_mcp_finds_a_signal_by_its_typed_name() -> None:
    arguments = body({"kind": "op"})
    assert set(build_netlist(arguments)["nets"]) == {"v+", "v-", "sum", "0"}
    result = simulate({**arguments, "signals": ["v(v+)", "v-"]})
    assert [t["name"] for t in result["traces"]] == ["v(v+)", "v(v-)"]
    assert "unknown_signals" not in result
