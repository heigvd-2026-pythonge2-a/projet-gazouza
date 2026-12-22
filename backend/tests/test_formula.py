"""Formulas computed and rewritten by Psice before ngspice reads them (#765)."""

import math
import threading

import pytest

from app.api.step import run_step
from app.engines import StepSweepResult, run_simulation
from app.models import (
    Diagnostic,
    NetlistResult,
    OpAnalysis,
    ParameterStep,
    Schematic,
    TranAnalysis,
)
from app.netlist.checks import _sort_parameters
from app.netlist.expression import check_expression, check_value_formula, milli_number
from app.netlist.formula import MAX_DEPTH, ExpressionError, read_formula
from app.netlist.generate import generate_netlist
from tests.test_parameters import divider
from tests.test_spice_models import has_ngspice, part, wire

VALUES = {"a": 5.0, "b": -2.0}

# Formula, its value with a = 5 and b = -2, and its text in the netlist.
FORMULAS = [
    ("1 + 2*3", 7, "1+2*3"),
    ("7-3-2", 2, "7-3-2"),
    ("10/4*2", 5, "10/4*2"),
    ("-a^2", -25, "-a^2"),
    ("2^3^2", 64, "2^3^2"),  # from left to right, like ngspice
    ("(-2)^3", 8, "(-2)^3"),  # on the absolute value, like ngspice
    ("pow(-2, 3)", -8, "pow(-2,3)"),
    ("2.5meg", 2.5e6, "2.5meg"),
    ("2*(a + 1)", 12, "2*(a+1)"),
    ("nint(2.5) + int(-2.7)", 0, "nint(2.5)+int(-2.7)"),
    ("!a + 1", 1, "!a+1"),
    ("!-a", 0, "!(-a)"),
    ("a > 3 && b > 0 || a == 5", 1, "a>3&&b>0||a==5"),
    ("2 < 1 != 2", 1, "2<1!=2"),  # comparisons all on one level, like ngspice
    ("a > 3 ? 1 : 2", 1, "a>3?1:2"),
    ("1 ? 2 : 1/0", 2, "1?2:1/0"),
    # What ngspice computes wrong, or refuses, when it is written as is:
    ("2*-a^2", -50, "2*(-a^2)"),
    ("2 / -a*3", -1.2, "2/(-a)*3"),
    ("2*-sqrt(4)", -4, "2*(-sqrt(4))"),
    ("2*+a", 10, "2*a"),
    ("2^-1", 0.5, "2^(-1)"),
    ("1 ? -a : 0", -5, "1?(-a):0"),
    ("1 ? 0 ? 4 : 5 : 6", 5, "1?(0?4:5):6"),
    ("0 ? 1 : 0 ? 4 : 5", 5, "0?1:(0?4:5)"),
    ("max(1, 2, 0)", 2, "max(max(1,2),0)"),
    ("min(3, 1, 2)", 1, "min(min(3,1),2)"),
    ("1mil", 25.4e-6, "2.54e-05"),
]


@pytest.mark.parametrize(("formula", "value", "text"), FORMULAS)
def test_value_and_text(formula: str, value: float, text: str) -> None:
    check_value_formula(formula, set(VALUES))
    result = read_formula(formula, VALUES)
    assert result.value == pytest.approx(value)
    assert result.text == text


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="needs the ngspice binaries")
def test_ngspice_computes_the_same_values() -> None:
    components = [part("g", "ground")]
    wires = []
    for i, (formula, _, _) in enumerate(FORMULAS):
        dc = "{" + formula + "}"
        components += [
            part(f"v{i}", "voltage_source", f"V{i}", waveform="dc", dc=dc),
            part(f"r{i}", "resistor", f"R{i}", resistance="1k"),
            part(f"l{i}", "label", net=f"out{i}"),
        ]
        wires += [
            wire(f"a{i}", f"v{i}.+", f"r{i}.1"),
            wire(f"b{i}", f"r{i}.1", f"l{i}.1"),
            wire(f"c{i}", f"r{i}.2", "g.1"),
            wire(f"d{i}", f"v{i}.-", "g.1"),
        ]
    parameters = [{"name": "a", "value": "5"}, {"name": "b", "value": "-2"}]
    schematic = Schematic.model_validate(
        {"components": components, "wires": wires, "parameters": parameters}
    )
    netlist = generate_netlist(schematic, OpAnalysis())
    assert netlist.errors == []
    traces = {t.net: t.values[0] for t in run_simulation(netlist, OpAnalysis()).traces if t.net}
    for i, (formula, value, _) in enumerate(FORMULAS):
        assert traces[f"out{i}"] == pytest.approx(value, abs=1e-12), formula


@pytest.mark.parametrize(
    "formula",
    ["1/0", "-1/0", "0/0", "sqrt(-1)", "ln(0)", "log10(-1)", "exp(1000)", "0^-1", "pow(0, -1)",
     "pow(-2, 0.5)", "atanh(1)", "asin(2)", "1e999", "0*(1/0)", "int(1/0)"],
)  # fmt: skip
def test_no_result(formula: str) -> None:
    assert read_formula(formula).impossible


def test_what_depends_on_the_simulation_is_unknown() -> None:
    assert read_formula("2*v(in)").value is None
    assert read_formula("v(in) > 0 ? 1 : 1/0").value is None  # may well be 1
    assert math.isnan(read_formula("v(in)/0").value or 0)
    assert read_formula("v(in) > 0 ? 1/0 : ln(0)").impossible
    assert read_formula("(1/0 - 1/0) ? 1 : 2").impossible


@pytest.mark.parametrize(
    ("formula", "variant"),
    [
        ("1 ? 2", "expression_ternary"),
        ("1 : 2", "expression_syntax"),
        ("1 ? 2 : 3 : 4", "expression_syntax"),
        ("(1 : 2)", "expression_syntax"),
        ("sqrt(4, 9)", "expression_args"),
        ("pow(2)", "expression_args"),
        ("max(1)", "expression_args"),
        ("(" * (MAX_DEPTH + 1) + "1" + ")" * (MAX_DEPTH + 1), "expression_deep"),
        ("!" * 5000 + "1", "expression_deep"),
    ],
)
def test_refused(formula: str, variant: str) -> None:
    with pytest.raises(ExpressionError) as error:
        check_value_formula(formula, set())
    assert error.value.variant == variant


@pytest.mark.parametrize(
    ("formula", "variant"),
    [("int(2.5)", "expression_name"), ("max(1, 2, 3)", "expression_args")],
)
def test_refused_in_a_b_source(formula: str, variant: str) -> None:
    with pytest.raises(ExpressionError) as error:
        check_expression(formula, {"0"}, set())
    assert error.value.variant == variant


def test_a_long_sum_is_fine() -> None:
    assert read_formula("+".join(["1"] * 5000)).value == 5000


def test_milli_number() -> None:
    assert milli_number("2*Rb + 1M") == "1M"
    assert milli_number("2*R1M + 1m + 3Meg") is None  # a name, a real milli, a mega


# --- In a schematic --------------------------------------------------------------------------


def codes(diagnostics: list[Diagnostic]) -> list[tuple[str, object]]:
    return [(d.code, d.params.get("variant")) for d in diagnostics]


def checked(schematic: Schematic) -> NetlistResult:
    return generate_netlist(schematic, OpAnalysis())


@pytest.mark.parametrize("value", ["0", "-500", "{0}", "{Rbase - 1k}", "{-Rbase}"])
def test_a_resistor_of_zero_or_less_is_refused(value: str) -> None:
    result = checked(divider(value, Rbase="1k"))
    assert codes(result.errors) == [("BAD_VALUE", "positive")]
    assert "plus grande que zéro" in result.errors[0].message
    assert str(result.errors[0].params["value"]).startswith(value)


def with_part(kind: str, name: str, **params: str) -> Schematic:
    """V1, R1 and R2 of `divider`, and one more two-pin part from 'out' to the ground."""
    base = divider("1k").model_dump(by_alias=True)
    plus, minus = ("+", "-") if kind.endswith(("source", "current")) else ("1", "2")
    if kind == "zener_ideal":
        plus, minus = "K", "A"
    base["components"].append(part("x", kind, name, **params))
    base["wires"] += [wire("x1", f"x.{plus}", "r1.2"), wire("x2", f"x.{minus}", "g.1")]
    return Schematic.model_validate(base)


@pytest.mark.parametrize(
    ("kind", "name", "params"),
    [
        ("capacitor", "C1", {"capacitance": "0"}),
        ("capacitor", "C1", {"capacitance": "-1u"}),
        ("inductor", "L1", {"inductance": "0"}),
        ("inductor", "L1", {"inductance": "-1m"}),
        ("zener_ideal", "D1", {"vz": "{-5}"}),
    ],
)
def test_other_values_of_zero_or_less(kind: str, name: str, params: dict[str, str]) -> None:
    errors = checked(with_part(kind, name, **params)).errors
    assert ("BAD_VALUE", "positive") in codes(errors)


@pytest.mark.parametrize("frequency", ["0", "{0}"])
def test_a_sine_of_0_hz_is_refused(frequency: str) -> None:
    sine = {"waveform": "sin", "offset": "0", "amplitude": "1", "frequency": frequency,
            "sin_delay": "0", "damping": "0", "phase": "0"}  # fmt: skip
    errors = checked(with_part("current_source", "I1", **sine)).errors
    assert codes(errors) == [("BAD_VALUE", "positive")]


def test_a_formula_without_result() -> None:
    assert codes(checked(divider("{1/0}")).errors) == [("BAD_VALUE", "expression_result")]
    # Said once, on the parameter, not again on what reads it.
    result = checked(divider("{2*a}", a="b", b="sqrt(-1)"))
    assert codes(result.errors) == [("BAD_PARAMETER", "expression_result")]
    assert result.errors[0].params["parameter"] == "b"


@pytest.mark.parametrize("formula", ["1/0", "v(out) + ln(0)", "sqrt(-Rb)"])
def test_a_b_source_without_result(formula: str) -> None:
    base = with_part("behavioral_current", "B1", expression=formula).model_dump(by_alias=True)
    base["parameters"] = [{"name": "Rb", "value": "1k"}]
    errors = checked(Schematic.model_validate(base)).errors
    assert codes(errors) == [("BAD_VALUE", "expression_result")]


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="needs the ngspice binaries")
def test_a_parameter_before_not_equal_in_a_b_source() -> None:
    base = with_part("behavioral_current", "B1", expression="p!=2 ? 1m : 0")
    base = base.model_copy(update={"parameters": divider("1k", p="5").parameters})
    netlist = generate_netlist(base, OpAnalysis())
    assert "p != 2" in netlist.netlist
    assert run_simulation(netlist, OpAnalysis()).errors == []


def test_milli_in_formulas_and_parameters() -> None:
    result = checked(divider("{1M}", r2="{P}", P="1M", Q="2*1M"))
    assert result.errors == []
    milli = [d for d in result.warnings if d.code == "MILLI_SUFFIX"]
    assert [d.params.get("parameter", d.params.get("subject_name")) for d in milli] == [
        "P", "Q", "R1",
    ]  # fmt: skip
    assert {(d.params["value"], d.params["mega"]) for d in milli} == {("1M", "1Meg")}
    assert milli[0].message.startswith("Paramètre « P » : « 1M » se lit « milli »")

    source = with_part("behavioral_current", "B1", expression="v(out)*1M")
    assert codes(checked(source).warnings) == [("MILLI_SUFFIX", None)]


def test_a_fast_source_written_as_a_formula_warns() -> None:
    sine = {"waveform": "sin", "offset": "0", "amplitude": "1m", "frequency": "{10*f0}",
            "sin_delay": "0", "damping": "0", "phase": "0"}  # fmt: skip
    base = with_part("current_source", "I1", **sine).model_dump(by_alias=True)
    base["parameters"] = [{"name": "f0", "value": "1k"}]
    schematic = Schematic.model_validate(base)
    result = generate_netlist(schematic, TranAnalysis(stop_time=1))
    assert [d.code for d in result.warnings] == ["TRAN_STEP_TOO_LARGE"]
    assert result.warnings[0].params["frequency"] == 10_000


def test_a_chain_of_parameters() -> None:
    chain = {f"p{i}": f"p{i + 1}" for i in range(150)} | {"p150": "2k"}
    schematic = divider("{p0 - 2k}", **chain)
    assert codes(checked(schematic).errors) == [("BAD_VALUE", "positive")]  # p0 is 2k


def test_thousands_of_parameters_do_not_overflow_the_stack() -> None:
    reads = {f"p{i}": {f"p{i + 1}"} for i in range(3000)} | {"p3000": set()}
    order, cycles = _sort_parameters(reads)
    assert (order[0], order[-1], cycles) == ("p3000", "p0", [])
    order, cycles = _sort_parameters({**reads, "p3000": {"p0"}})
    assert [len(c) for c in cycles] == [3001]


@pytest.mark.parametrize("values", [[1000.0, 0.0], [-1.0]])
def test_a_sweep_of_a_resistor_through_zero_is_refused(values: list[float]) -> None:
    schematic = divider("1k")
    step = ParameterStep.model_validate(
        {"target": "component", "component_id": "r1", "values": {"kind": "list", "values": values}}
    )

    def never(*_args: object, **_kwargs: object) -> StepSweepResult:
        raise AssertionError("the engine must not run")

    netlist = generate_netlist(schematic, OpAnalysis())
    result = run_step(schematic, OpAnalysis(), step, netlist, threading.Event(), never)
    assert codes(result.errors) == [("STEP_INVALID", "not_positive")]
