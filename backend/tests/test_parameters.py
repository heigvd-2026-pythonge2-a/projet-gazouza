"""Parameters of the schematic and values written as a formula, '.param' (#612)."""

import pytest

from app.engines import run_simulation
from app.models import OpAnalysis, Schematic
from app.netlist.expression import (
    ExpressionError,
    check_value_formula,
    formula_names,
    parameter_formula,
)
from app.netlist.generate import generate_netlist
from tests.test_behavioral_sources import circuit as b_circuit
from tests.test_spice_models import has_ngspice, part, wire


def divider(r1: str, r2: str = "1k", **parameters: str) -> Schematic:
    """V1 = 10 V on 'in', R1 from 'in' to 'out', R2 from 'out' to the ground."""
    components = [
        part("v", "voltage_source", "V1", waveform="dc", dc="10"),
        part("r1", "resistor", "R1", resistance=r1),
        part("r2", "resistor", "R2", resistance=r2),
        part("g", "ground"),
        part("lo", "label", net="out"),
    ]
    wires = [
        wire("w1", "v.+", "r1.1"),
        wire("w2", "r1.2", "r2.1"),
        wire("w3", "r2.2", "g.1"),
        wire("w4", "v.-", "g.1"),
        wire("w5", "r1.2", "lo.1"),
    ]
    params = [{"name": n, "value": v} for n, v in parameters.items()]
    return Schematic.model_validate({"components": components, "wires": wires,
                                     "parameters": params})  # fmt: skip


def errors(schematic: Schematic) -> list[tuple[str, dict]]:
    result = generate_netlist(schematic, OpAnalysis())
    return [(e.code, e.params) for e in result.errors]


# --- Contract -------------------------------------------------------------------------------


def test_a_file_without_parameters_still_opens() -> None:
    schematic = Schematic.model_validate({"components": []})
    assert schematic.parameters == []


# --- Netlist --------------------------------------------------------------------------------


def test_parameters_become_param_lines_before_the_components() -> None:
    result = generate_netlist(divider("{ 2 * Rbase }", "{Rbase}", Rbase="1k", Gain="{Rbase/2}"),
                              OpAnalysis())  # fmt: skip
    assert result.errors == []
    lines = result.netlist.splitlines()
    assert lines[1:3] == [".param Rbase=1k", ".param Gain={Rbase/2}"]
    assert any(line.startswith("R1 ") and line.endswith(" {2*Rbase}") for line in lines)
    assert any(line.startswith("R2 ") and line.endswith("{Rbase}") for line in lines)


@pytest.mark.parametrize(
    ("value", "written"),
    [("1k", "1k"), ("2.2meg", "2.2Meg"), ("-5", "-5"), ("2*Rbase", "{2*Rbase}"),
     ("{ Rbase }", "{Rbase}")],
)  # fmt: skip
def test_a_parameter_value_is_a_number_or_a_formula(value: str, written: str) -> None:
    result = generate_netlist(divider("{Rbase}", R2=value, Rbase="1k"), OpAnalysis())
    assert result.errors == []
    assert f".param R2={written}" in result.netlist.splitlines()


def test_a_value_without_formula_is_unchanged() -> None:
    assert errors(divider("1k")) == []


def test_a_b_source_reads_a_parameter() -> None:
    schematic = b_circuit("behavioral_voltage", "Gain*v(in)")
    schematic.parameters = Schematic.model_validate(
        {"parameters": [{"name": "Gain", "value": "3"}]}
    ).parameters
    result = generate_netlist(schematic, OpAnalysis())
    assert result.errors == []
    assert "B1 out 0 V=Gain*v(in)" in result.netlist


# --- Diagnostics ----------------------------------------------------------------------------


def test_an_unknown_parameter_is_a_french_error_on_the_component() -> None:
    result = generate_netlist(divider("{2*Rbase}"), OpAnalysis())
    [error] = result.errors
    assert (error.code, error.params["variant"], error.params["name"]) == (
        "BAD_VALUE", "expression_name", "Rbase",
    )  # fmt: skip
    assert error.message == "R1 : « Rbase » n'est pas connu dans une formule."
    assert [t.comp for t in error.targets] == ["r1"]  # type: ignore[union-attr]


@pytest.mark.parametrize(
    ("formula", "variant"),
    [
        ("2*v(out)", "expression_probe_value"),  # computed before the simulation
        ("time*2", "expression_name"),
        ("2*pi", "expression_name"),  # ngspice 47: « pi » non défini in a .param
        ("u(1)", "expression_name"),
        ("2Rbase", "expression_number"),
        ("", "expression_empty"),
        ("Rbase;x", "expression_char"),
        # Written without spaces, two signs in a row are refused by ngspice (review of #717).
        ("1k - -500", "expression_syntax"),
        ("Rbase + + 1", "expression_syntax"),
        ("1k - + 500", "expression_syntax"),
    ],
)
def test_a_value_formula_that_ngspice_would_refuse(formula: str, variant: str) -> None:
    [(code, params)] = errors(divider("{" + formula + "}", Rbase="1k"))
    assert (code, params["variant"]) == ("BAD_VALUE", variant)


@pytest.mark.parametrize(
    ("name", "variant"),
    [("2x", "name"), ("R base", "name"), ("", "name"), ("R_é", "name"), ("R_µ", "name"),
     ("pi", "reserved"), ("SIN", "reserved"), ("time", "reserved")],
)  # fmt: skip
def test_a_parameter_needs_a_free_valid_name(name: str, variant: str) -> None:
    schematic = divider("1k")
    schematic.parameters = Schematic.model_validate(
        {"parameters": [{"name": name, "value": "1"}]}
    ).parameters
    [(code, params)] = errors(schematic)
    assert (code, params["variant"]) == ("BAD_PARAMETER", variant)


def test_two_parameters_cannot_share_a_name_whatever_the_case() -> None:
    schematic = divider("{Rbase}")
    schematic.parameters = Schematic.model_validate(
        {"parameters": [{"name": "Rbase", "value": "1k"}, {"name": "RBASE", "value": "2k"}]}
    ).parameters
    [(code, params)] = errors(schematic)
    assert (code, params) == ("BAD_PARAMETER", {"parameter": "RBASE", "variant": "duplicate"})


def test_a_parameter_value_is_checked_like_a_formula() -> None:
    [(code, params)] = errors(divider("{A}", A="2*v(out)"))
    assert (code, params["parameter"], params["variant"]) == (
        "BAD_PARAMETER", "A", "expression_probe_value",
    )  # fmt: skip


@pytest.mark.parametrize(
    ("parameters", "loop"),
    [
        ({"A": "{B}", "B": "A*2"}, "A → B → A"),
        ({"A": "A+1"}, "A → A"),
        ({"A": "B", "B": "C", "C": "a"}, "A → B → C → A"),
    ],
)
def test_parameters_that_read_each_other_in_a_loop(parameters: dict, loop: str) -> None:
    [(code, params)] = errors(divider("{A}", **parameters))
    assert (code, params["variant"], params["cycle"]) == ("BAD_PARAMETER", "cycle", loop)


def test_no_value_formula_on_a_part_outside_the_netlist() -> None:
    # The initial voltage of a label goes into '.ic', not through ngspice's parameters.
    schematic = divider("1k", A="1")
    label = next(c for c in schematic.components if c.type == "label")
    label.params["ic"] = "{A}"
    assert [code for code, _ in errors(schematic)] == ["BAD_VALUE"]


# --- Helpers --------------------------------------------------------------------------------


def test_formula_helpers() -> None:
    assert parameter_formula("1k") is None
    assert parameter_formula(" {2*R} ") == "2*R"
    assert parameter_formula("2*R") == "2*R"
    assert formula_names("max(a, 2*Rb) + 1k + 1e3 + .5u") == {"a", "rb"}
    with pytest.raises(ExpressionError):
        check_value_formula("c", {"a"})


# --- With ngspice ---------------------------------------------------------------------------


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
@pytest.mark.parametrize(
    ("r1", "parameters", "out"),
    [
        ("{2*Rbase}", {"Rbase": "1k"}, 10 / 3),  # the criterion of #612: R1 = 2 kOhm
        ("{R2}", {"R2": "2*Rbase", "Rbase": "500"}, 5.0),  # defined before what it reads
        ("{max(Rbase, 3k)}", {"Rbase": "1k"}, 2.5),
    ],
)
def test_ngspice_computes_the_values(r1: str, parameters: dict, out: float) -> None:
    netlist = generate_netlist(divider(r1, **parameters), OpAnalysis())
    assert netlist.errors == []
    result = run_simulation(netlist, OpAnalysis())
    assert result.errors == []
    assert next(t for t in result.traces if t.net == "out").values == [pytest.approx(out)]


@pytest.mark.parametrize(
    "formula", ["1k - (-500)", "-Rbase + 2k", "2 * -Rbase + 3k", "max(1, -Rbase)"]
)
def test_one_sign_after_an_operator_is_still_fine(formula: str) -> None:
    assert errors(divider("{" + formula + "}", Rbase="1k")) == []


NGSPICE_WORDS = ["dc", "ac", "var", "sqr", "agauss", "aunif", "gauss", "unif", "limit",
                 "ternary_fcn", "DC"]  # fmt: skip


@pytest.mark.parametrize("name", NGSPICE_WORDS)
def test_a_parameter_named_like_a_word_of_ngspice_is_refused(name: str) -> None:
    """ngspice stopped on "Error in netlist line no. 6" (#765)."""
    found = errors(divider("{" + name + "}", **{name: "1k"}))
    assert ("BAD_PARAMETER", {"parameter": name, "variant": "reserved"}) in found


@pytest.mark.parametrize("net", ["temper", "TEMPER", "alli"])
def test_a_label_named_like_a_word_of_ngspice_is_refused(net: str) -> None:
    """'temper' crashed ngspice, and the curve of 'alli' was lost without a word (#765)."""
    schematic = divider("1k")
    schematic.components[-1].params["net"] = net
    assert ("BAD_LABEL_NAME", {"value": net, "variant": "reserved"}) in errors(schematic)
