"""Sources given by a formula, the ngspice B source (#614): library, checks, netlist, ngspice."""

import pytest

from app.engines import run_simulation
from app.models import OpAnalysis, Schematic
from app.netlist.expression import ExpressionError, check_expression
from app.netlist.generate import generate_netlist
from app.netlist.library import get_library
from tests.test_spice_models import has_ngspice, part, wire


def circuit(psice_type: str, expression: str, name: str = "B1") -> Schematic:
    """V1 = 1 V on 'in' (R1 1k to ground); the B source drives R2 (1k), node 'out'."""
    components = [
        part("v", "voltage_source", "V1", waveform="dc", dc="1"),
        part("r1", "resistor", "R1", resistance="1k"),
        part("r2", "resistor", "R2", resistance="1k"),
        part("g", "ground"),
        part("b", psice_type, name, expression=expression),
        part("li", "label", net="in"),
        part("lo", "label", net="out"),
    ]
    wires = [
        wire("w1", "v.+", "r1.1"),
        wire("w2", "v.-", "g.1"),
        wire("w3", "r1.2", "g.1"),
        wire("w4", "b.+", "r2.1"),
        wire("w5", "r2.2", "g.1"),
        wire("w6", "b.-", "g.1"),
        wire("w7", "v.+", "li.1"),
        wire("w8", "b.+", "lo.1"),
    ]
    return Schematic.model_validate({"components": components, "wires": wires})


@pytest.mark.parametrize("psice_type", ["behavioral_voltage", "behavioral_current"])
def test_two_pins_one_formula(psice_type: str) -> None:
    entry = get_library()[psice_type]
    assert (entry.prefix, [p.name for p in entry.pins]) == ("B", ["+", "-"])
    assert [(p.name, p.kind) for p in entry.params] == [("expression", "expression")]


@pytest.mark.parametrize(
    ("psice_type", "line"),
    [
        ("behavioral_voltage", "B1 out 0 V=2*v(in)"),
        ("behavioral_current", "B1 out 0 I=2*v(in)"),
    ],
)
def test_netlist_line(psice_type: str, line: str) -> None:
    result = generate_netlist(circuit(psice_type, " 2*v(in) "), OpAnalysis())
    assert (result.errors, result.warnings) == ([], [])
    assert line in result.netlist.splitlines()


@pytest.mark.parametrize(
    "text",
    [
        "2*v(in)",
        "v(in, out) + v(IN,0)",
        "1m*sin(2*pi*50*time)",
        "i(V1)*1k",
        "max(v(in), 0.5) + u(time - 1m) * 2.5meg + 1e-3 + .5",
        "v(in) > 0.5 ? 5 : 0",
        "pow(v(in), 2) + abs(-1)",
        "2*-v(in) + !0",  # unary operators
        "v(in) >= 1 && v(out) != 0 || time ** 2 == 0",  # two-character operators
        "1k*i(V1)",  # a SPICE prefix stays allowed
    ],
)
def test_good_formulas(text: str) -> None:
    check_expression(text, nodes={"0", "in", "out"}, sources={"v1"})


@pytest.mark.parametrize(
    ("text", "variant", "params"),
    [
        ("2*{R}", "expression_char", {"char": "{"}),
        ("v(in); .end", "expression_char", {"char": ";"}),
        ('"5"', "expression_char", {"char": '"'}),
        ("2*(v(in)", "expression_parens", {}),
        ("v(in))(", "expression_parens", {}),
        ("v(in, out, 0)", "expression_probe", {"probe": "v(in, out, 0)"}),
        ("2*v(sortie)", "expression_node", {"node": "sortie"}),
        ("i(R1)", "expression_source", {"probe": "i(R1)"}),
        ("i(V1, V2)", "expression_source", {"probe": "i(V1, V2)"}),
        ("2*x", "expression_name", {"name": "x"}),
        ("sinus(time)", "expression_name", {"name": "sinus"}),
        ("time(1)", "expression_name", {"name": "time"}),
        # Review of #680: names ending in v or i are not probes.
        ("deriv(in)", "expression_name", {"name": "deriv"}),
        ("div(in, 2)", "expression_name", {"name": "div"}),
        # An empty formula (also the 'V=' of an LTspice import, #681).
        ("", "expression_empty", {}),
        ("   ", "expression_empty", {}),
        # A formula ngspice cannot read, or reads otherwise (review of #680).
        ("2*v(in)+", "expression_syntax", {"near": "+"}),
        ("v(in) i(V1)", "expression_syntax", {"near": "i(V1)"}),
        ("*2", "expression_syntax", {"near": "*"}),
        ("sin()", "expression_syntax", {"near": ")"}),
        ("(v(in))(2)", "expression_syntax", {"near": "("}),
        ("v(in) = 1", "expression_syntax", {"near": "="}),
        ("2v(in)", "expression_number", {"number": "2v"}),
        ("2pi*time", "expression_number", {"number": "2pi"}),
        ("1ms", "expression_number", {"number": "1ms"}),
    ],
)
def test_bad_formulas(text: str, variant: str, params: dict) -> None:
    with pytest.raises(ExpressionError) as caught:
        check_expression(text, nodes={"0", "in", "out"}, sources={"v1"})
    assert (caught.value.variant, caught.value.params) == (variant, params)
    assert not str(caught.value)[0].isupper()  # follows "Source B1 : "


def test_a_bad_formula_is_a_bad_value_on_its_source() -> None:
    result = generate_netlist(circuit("behavioral_voltage", "2*v(sortie)"), OpAnalysis())
    assert result.netlist == ""
    [error] = result.errors
    assert error.code == "BAD_VALUE"
    assert error.params["variant"] == "expression_node"
    assert error.params["node"] == "sortie"
    assert error.message.endswith("le nœud « sortie » n'existe pas : nomme-le avec une étiquette.")


def test_an_empty_formula_is_missing() -> None:
    result = generate_netlist(circuit("behavioral_voltage", "  "), OpAnalysis())
    assert [e.code for e in result.errors] == ["MISSING_PARAM"]


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
@pytest.mark.parametrize(
    ("psice_type", "expression", "out"),
    [
        ("behavioral_voltage", "2*v(in)", 2.0),  # the criterion of #614: twice the input
        ("behavioral_voltage", "i(V1)*1k", -1.0),  # 1 mA flows out of V1+: i(V1) is -1 mA
        # The current flows from + to - inside the source, like a current source: it pulls
        # 2 mA out of 'out', through R2: -2 V.
        ("behavioral_current", "2m*v(in)", -2.0),
    ],
)
def test_ngspice(psice_type: str, expression: str, out: float) -> None:
    netlist = generate_netlist(circuit(psice_type, expression), OpAnalysis())
    assert netlist.errors == []
    traces = run_simulation(netlist, OpAnalysis()).traces
    assert next(t for t in traces if t.net == "out").values == [pytest.approx(out)]
