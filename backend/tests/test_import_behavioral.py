"""LTspice B sources (bv, bi, bi2) on .asc import (#614)."""

import threading

import pytest

from app.engines import run_simulation
from app.importers.asc import AscImport, import_asc
from app.main import simulate_request
from app.models import OpAnalysis, SimulationRequest
from app.netlist.generate import generate_netlist
from tests.test_import_asc import has_ngspice

HEADER = "Version 4\nSHEET 1 880 680\n"


def circuit(symbol: str = "bv", value: str | None = "V=2*V(in)") -> str:
    """V1 = 1 V on 'in'; the B source at (200, 0), its top pin on 'out', drives R1 (1k)."""
    top, bottom = {"bv": (16, 96), "bi": (0, 80), "bi2": (0, 80)}[symbol]
    lines = [
        "FLAG 0 16 in",
        "FLAG 0 96 0",
        f"FLAG 200 {top} out",
        f"FLAG 200 {bottom} 0",
        f"WIRE 200 {top} 316 16",
        "FLAG 316 96 0",
        "SYMBOL voltage 0 0 R0",
        "SYMATTR InstName V1",
        "SYMATTR Value 1",
        f"SYMBOL {symbol} 200 0 R0",
        "SYMATTR InstName B1",
        *([f"SYMATTR Value {value}"] if value is not None else []),
        "SYMBOL res 300 0 R0",
        "SYMATTR InstName R1",
        "SYMATTR Value 1k",
        "TEXT 0 200 Left 2 !.op",
    ]
    return HEADER + "\n".join(lines) + "\n"


def b1(result: AscImport) -> dict[str, str] | None:
    found = [c for c in result.schematic.components if c.name == "B1"]
    return {"type": found[0].type, **found[0].params} if found else None


@pytest.mark.parametrize(
    ("symbol", "value", "psice_type", "formula"),
    [
        ("bv", "V=2*V(in)", "behavioral_voltage", "2*V(in)"),
        ("bv", "v = V(in)**2", "behavioral_voltage", "V(in)^2"),  # LTspice's power
        ("bi", "I=1m*V(in)", "behavioral_current", "1m*V(in)"),
        ("bi2", "I=I(V1)", "behavioral_current", "I(V1)"),
    ],
)
def test_formulas_are_kept(symbol: str, value: str, psice_type: str, formula: str) -> None:
    result = import_asc(circuit(symbol, value))
    assert b1(result) == {"type": psice_type, "expression": formula}
    assert (result.errors, result.warnings) == ([], [])


@pytest.mark.parametrize(
    ("symbol", "value", "cause"),
    [
        ("bv", "V=if(V(in)>1,1,0)", {"reason": "expression_name", "detail": "if"}),  # LTspice
        ("bv", "V=.5+2.5*Random(time/50n)", {"reason": "expression_name", "detail": "Random"}),
        ("bv", "V=V(in)*{gain}", {"reason": "expression_char", "detail": "{"}),  # a parameter
        ("bv", "V=V(nowhere)", {"reason": "expression_node", "detail": "nowhere"}),  # no label
        ("bv", "V=V(in)*I(R1)", {"reason": "expression_source", "detail": "I(R1)"}),
        ("bv", "V=", {"reason": "expression_empty"}),  # nothing after the '=' (review of #681)
        ("bv", "I=1m", {}),  # a current on the voltage symbol
        ("bi", "V=1", {}),
        ("bv", "2*V(in)", {}),  # no 'V='
    ],
)
def test_other_formulas_are_left_out(symbol: str, value: str, cause: dict) -> None:
    result = import_asc(circuit(symbol, value))
    assert b1(result) is None
    assert result.error_params == [
        {"variant": "behavioral_value", "name": "B1", "value": value, **cause}
    ]


def test_the_message_says_why_a_formula_is_left_out() -> None:
    result = import_asc(circuit("bv", "V=2*V(N001)"))
    assert "le nœud « N001 » n'existe pas" in result.errors[0]


def test_a_b_source_without_value_says_so_once() -> None:
    result = import_asc(circuit("bv", None))
    assert b1(result) is None
    assert result.error_params == [{"variant": "behavioral_missing", "name": "B1"}]
    assert result.warnings == []


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
@pytest.mark.parametrize(
    ("symbol", "value", "out"),
    [
        ("bv", "V=2*V(in)", 2.0),
        # bi: + at the top (on 'out'): 1 mA flows down inside the source, pulled from 'out'.
        ("bi", "I=1m*V(in)", -1.0),
        # bi2 is bi upside down: + at the bottom, the current comes out on 'out'.
        ("bi2", "I=1m*V(in)", 1.0),
    ],
)
def test_imported_b_sources_simulate_like_ltspice(symbol: str, value: str, out: float) -> None:
    result = import_asc(circuit(symbol, value))
    netlist = generate_netlist(result.schematic, OpAnalysis())
    assert netlist.errors == []
    traces = run_simulation(netlist, OpAnalysis()).traces
    assert next(t for t in traces if t.net == "out").values == [pytest.approx(out)]


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_a_formula_reads_a_node_whose_name_has_a_sign() -> None:
    # '+15' keeps its name on import (#741), so the formula finds it; the answer names it too.
    text = circuit("bv", "V=2*V(+15)").replace("FLAG 0 16 in", "FLAG 0 16 +15")
    result = import_asc(text)
    assert (result.errors, result.warnings) == ([], [])
    request = SimulationRequest(schematic=result.schematic, analysis=OpAnalysis())
    simulation = simulate_request(request, threading.Event())
    assert simulation.errors == []
    values = {t.net: t.values for t in simulation.traces if t.net}
    assert values == {"+15": [pytest.approx(1)], "out": [pytest.approx(2)]}
