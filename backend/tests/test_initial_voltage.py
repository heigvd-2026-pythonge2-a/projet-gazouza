"""Initial voltage of a node, carried by its label (#653): checks, netlist, ngspice, import."""

import threading

import pytest

from app.engines import run_simulation
from app.importers.asc import import_asc
from app.main import simulate_request
from app.models import OpAnalysis, Schematic, SimulationRequest, TranAnalysis
from app.netlist.generate import generate_netlist
from app.netlist.library import ComponentType, load_library
from tests.test_spice_models import has_ngspice, part, wire

TRAN = TranAnalysis(stop_time=5e-3, max_step=1e-5)


def rc(*ics: str) -> Schematic:
    """C and R in parallel to ground, on the node 'out' (one label per initial voltage)."""
    labels = [part(f"l{i}", "label", net="out", ic=ic) for i, ic in enumerate(ics or ("",))]
    return Schematic.model_validate(
        {
            "components": [
                part("c", "capacitor", "C1", capacitance="1u"),
                part("r", "resistor", "R1", resistance="1k"),
                part("g", "ground"),
                *labels,
            ],
            "wires": [
                wire("w1", "c.1", "r.1"),
                wire("w2", "c.2", "g.1"),
                wire("w3", "r.2", "g.1"),
                *(wire(f"wl{i}", "c.1", f"l{i}.1") for i in range(len(labels))),
            ],
        }
    )


# --- Library and checks ----------------------------------------------------------------------


def test_the_label_has_an_optional_initial_voltage() -> None:
    ic = next(p for p in load_library()["label"].params if p.name == "ic")
    assert (ic.kind, ic.unit, ic.default, ic.optional) == ("value", "V", "", True)


@pytest.mark.parametrize(
    ("param", "error"),
    [
        ({"name": "x", "label": "X", "default": "", "optional": True, "kind": "text"},
         "only a 'value' parameter can be optional"),
        ({"name": "x", "label": "X", "default": ""}, "is not a SPICE number"),
    ],
)  # fmt: skip
def test_only_an_optional_value_may_be_empty(param: dict, error: str) -> None:
    data = {"type": "t", "label": "T", "prefix": None, "pins": [{"name": "1", "x": 0, "y": 0}],
            "params": [param], "spice": None}  # fmt: skip
    with pytest.raises(ValueError, match=error):
        ComponentType.model_validate(data)


def test_without_initial_voltage_nothing_changes() -> None:
    result = generate_netlist(rc(), TRAN)
    assert (result.errors, result.warnings) == ([], [])
    assert ".ic" not in result.netlist


def test_initial_voltage_is_an_ic_line_of_the_tran() -> None:
    result = generate_netlist(rc("5"), TRAN)
    assert result.errors == []
    lines = result.netlist.splitlines()
    # Just before the analysis line: no `uic`, the operating point is still computed.
    assert lines[-3] == ".ic v(out)=5"
    assert lines[-2].startswith(".tran") and "uic" not in lines[-2]


def test_labels_of_one_node_that_agree_give_one_voltage() -> None:
    result = generate_netlist(rc("5", "5.0"), TRAN)
    assert result.errors == []
    assert result.netlist.count("v(out)=") == 1


def test_labels_of_one_node_that_disagree_are_an_error() -> None:
    result = generate_netlist(rc("5", "3"), TRAN)
    assert [(e.code, e.params["variant"]) for e in result.errors] == [
        ("INITIAL_VOLTAGE", "conflict")
    ]
    assert {t.comp for t in result.errors[0].targets} == {"l0", "l1"}  # type: ignore[union-attr]


def test_initial_voltage_must_be_a_number() -> None:
    result = generate_netlist(rc("cinq"), TRAN)
    assert [(e.code, e.params["param"]) for e in result.errors] == [("BAD_VALUE", "ic")]


def test_invalid_initial_voltage_outside_a_tran_is_only_a_bad_value() -> None:
    result = generate_netlist(rc("cinq"), OpAnalysis())
    assert [(e.code, e.params["param"]) for e in result.errors] == [("BAD_VALUE", "ic")]
    assert result.warnings == []


def test_initial_voltage_outside_a_tran_is_ignored_with_a_warning() -> None:
    result = generate_netlist(rc("5"), OpAnalysis())
    assert result.errors == []
    assert ".ic" not in result.netlist
    assert [(w.code, w.params["variant"]) for w in result.warnings] == [
        ("INITIAL_VOLTAGE", "not_tran")
    ]


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_capacitor_discharges_from_its_initial_voltage() -> None:
    result = run_simulation(generate_netlist(rc("5"), TRAN), TRAN)
    assert result.errors == []
    out = next(t for t in result.traces if t.name == "v(out)").values
    assert out[0] == pytest.approx(5, rel=1e-3)
    assert out[-1] < 0.05  # 5 time constants of 1 ms: discharged


# --- Import of .ic ---------------------------------------------------------------------------

HEADER = "Version 4\nSHEET 1 880 680\n"


def imported(*directives: str):
    lines = ["FLAG 0 0 bout", "FLAG 0 64 Out+", "FLAG 0 128 0"]
    lines += [f"TEXT 0 {300 + 40 * i} Left 2 !{d}" for i, d in enumerate(directives)]
    return import_asc(HEADER + "\n".join(lines) + "\n")


def label_ics(result) -> dict[str, str]:
    return {
        c.params["net"]: c.params.get("ic", "")
        for c in result.schematic.components
        if c.type == "label"
    }


def test_ic_of_a_named_node_goes_on_its_label() -> None:
    result = imported(".ic V(bout)=1uV v( out+ ) = -2")
    assert label_ics(result) == {"bout": "1e-06", "Out+": "-2"}
    assert result.warnings == []


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_ic_of_a_node_with_a_sign_simulates() -> None:
    # 'Out+' keeps its name on import (#741): the '.ic' line needs its SPICE name too.
    lines = ["SYMBOL cap 0 0 R0", "SYMATTR InstName C1", "SYMATTR Value 1u",
             "SYMBOL res 200 0 R0", "SYMATTR InstName R1", "SYMATTR Value 1k",
             "WIRE 16 0 216 16", "FLAG 16 0 Out+", "FLAG 16 64 0", "FLAG 216 96 0",
             "TEXT 0 300 Left 2 !.ic V(out+)=-2", "TEXT 0 340 Left 2 !.tran 5m"]  # fmt: skip
    result = import_asc(HEADER + "\n".join(lines) + "\n")
    assert result.analysis is not None
    assert ".ic v(Out_p)=-2" in generate_netlist(result.schematic, result.analysis).netlist
    request = SimulationRequest(schematic=result.schematic, analysis=result.analysis)
    simulation = simulate_request(request, threading.Event())
    assert simulation.errors == []
    out = next(t for t in simulation.traces if t.net == "Out+").values
    assert out[0] == pytest.approx(-2, rel=1e-3)
    assert abs(out[-1]) < 0.05  # 5 time constants later


def test_ic_of_a_renamed_node_is_found_by_its_ltspice_name() -> None:
    result = import_asc(HEADER + "FLAG 0 0 n1\nTEXT 0 300 Left 2 !.ic V(n1)=3\n")
    assert label_ics(result) == {"N_n1": "3"}
    assert [p["variant"] for p in result.warning_params] == ["node_renamed"]


@pytest.mark.parametrize(
    ("directive", "variant", "ic"),
    [
        (".ic V(N001)=1", "ic_unknown_node", ""),  # a node LTspice named itself
        (".ic V(0)=1", "ic_unknown_node", ""),
        (".ic I(L1)=10m V(bout)=2", "ic_part_ignored", "2"),
        (".ic V(bout,out+)=1", "ic_part_ignored", ""),
        (".ic V(bout)=abc", "ic_part_ignored", ""),
        (".ic", "directive_unreadable", ""),
    ],
)
def test_ic_parts_psice_cannot_keep_are_reported(directive: str, variant: str, ic: str) -> None:
    result = imported(directive)
    assert [p["variant"] for p in result.warning_params] == [variant]
    assert label_ics(result)["bout"] == ic
