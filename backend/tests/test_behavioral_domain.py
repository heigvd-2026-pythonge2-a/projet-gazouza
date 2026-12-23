"""The formula of a B source that leaves its domain during the simulation (#765)."""

import threading

import pytest

from app.main import simulate_request
from app.models import (
    AcAnalysis,
    Analysis,
    ComponentTarget,
    DcAnalysis,
    Diagnostic,
    OpAnalysis,
    ParameterStep,
    PinTarget,
    Schematic,
    SimulationRequest,
    SimulationResult,
    StepList,
    TfAnalysis,
    Trace,
    TranAnalysis,
)
from app.models.simulation import StepResult
from app.netlist.behavioral import formula_warnings, partial_function
from app.netlist.connectivity import build_nodes
from app.netlist.library import get_library
from tests.test_spice_models import has_ngspice, part, wire

DC_5V = {"waveform": "dc", "dc": "5"}
SINE = {"waveform": "sin", "offset": "0", "amplitude": "5", "frequency": "1k", "sin_delay": "0",
        "damping": "0", "phase": "0"}  # fmt: skip


def circuit(
    formula: str, kind: str = "voltage", source: dict[str, str] = DC_5V, minus: str = "g.1"
) -> Schematic:
    """V1 on 'in'; the B source, its '-' pin on `minus`, drives R1 (1k) from the node 'out'."""
    components = [
        part("v", "voltage_source", "V1", **source),
        part("b", f"behavioral_{kind}", "B1", expression=formula),
        part("r", "resistor", "R1", resistance="1k"),
        part("g", "ground"),
        part("li", "label", net="in"),
        part("lo", "label", net="out"),
    ]
    ends = [("v.+", "li.1"), ("v.-", "g.1"), ("b.+", "lo.1"), ("b.-", minus), ("r.1", "b.+"),
            ("r.2", "g.1")]  # fmt: skip
    wires = [wire(f"w{i}", a, b) for i, (a, b) in enumerate(ends)]
    return Schematic.model_validate({"components": components, "wires": wires})


def voltage(net: str, *values: float, imag: list[float] | None = None) -> Trace:
    return Trace(name=f"v({net})", kind="voltage", unit="V", net=net, values=values, imag=imag)


def current(*values: float) -> Trace:
    return Trace(name="i(B1)", kind="current", unit="A", component_id="b", values=values)


def warned(schematic: Schematic, *traces: Trace, **extra: object) -> list[tuple[object, ...]]:
    """(variant, number or function) of each warning."""
    result = SimulationResult.model_validate({"analysis": "tran", "traces": list(traces), **extra})
    warnings = formula_warnings(schematic, result, build_nodes(schematic, get_library()))
    assert all((w.code, w.targets) == ("BAD_VALUE", [ComponentTarget(comp="b")]) for w in warnings)
    return [(w.params["variant"], w.params.get("number", w.params.get("name"))) for w in warnings]


# --- Without ngspice --------------------------------------------------------------------------


def test_a_huge_voltage_is_reported_once_with_its_worst_point() -> None:
    traces = [voltage("in", 0, 5), voltage("out", 1e31, -5e32)]
    assert warned(circuit("1/v(in)"), *traces) == [("expression_huge", "5e32 V")]


def test_a_large_but_possible_value_is_not_reported() -> None:
    assert warned(circuit("1/v(in)"), voltage("in", 1e-9), voltage("out", 1e9)) == []


def test_a_current_source_is_judged_on_its_current() -> None:
    schematic = circuit("1/v(in)", "current")
    assert warned(schematic, voltage("out", 1e35), current(1e32)) == [("expression_huge", "1e32 A")]
    # 1 mA in a node almost open: a huge voltage, but the formula is right.
    assert warned(schematic, voltage("out", 1e20), current(1e-3)) == []
    # Only a current trace gives a current.
    other = voltage("out", 1e32).model_copy(update={"component_id": "b"})
    assert warned(schematic, other, current(1e-3)) == []


def test_the_voltage_is_the_one_between_the_two_pins() -> None:
    # The '-' pin on 'in', which another source drives far away: the formula gives 1 V.
    schematic = circuit("1", minus="li.1")
    assert warned(schematic, voltage("in", 1e20), voltage("out", 1e20)) == []
    assert warned(schematic, voltage("in", -4e20), voltage("out", 4e20)) == [
        ("expression_huge", "8e20 V")
    ]


def test_the_imaginary_part_of_an_ac_counts() -> None:
    out = voltage("out", 0, imag=[-1e32])
    assert warned(circuit("1/v(in)"), out) == [("expression_huge", "1e32 V")]


def test_every_step_of_a_sweep_is_read() -> None:
    steps = [StepResult(value=v, traces=[voltage("out", out)]) for v, out in ((4, 1), (5, 1e32))]
    assert warned(circuit("1/v(in)"), voltage("out", 1), steps=steps) == [
        ("expression_huge", "1e32 V")
    ]


def test_missing_traces_and_missing_nodes_give_no_warning() -> None:
    schematic = circuit("1/v(in)")
    assert warned(schematic) == []
    assert formula_warnings(schematic, SimulationResult(analysis="op"), None) == []


def test_another_error_does_not_blame_the_formula() -> None:
    errors = [Diagnostic(code="SIMULATION_TIMEOUT", message="")]
    assert warned(circuit("ln(v(in))"), errors=errors) == []


@pytest.mark.parametrize(
    ("formula", "function"),
    [
        ("ln(v(in)-6)", "ln"),
        ("2*SQRT( v(in) )", "sqrt"),
        ("max(0, log10(v(in)))", "log10"),
        ("sqrt(2)*acos(v(in))", "acos"),  # sqrt(2) never changes
        ("sqrt((1+2)*(time-1m))", "sqrt"),
        ("ln(i(V1))", "ln"),
        ("sqrt(2)*v(in)", None),
        ("ln(2)*(v(in)+1)", None),
        ("1/v(in)", None),  # does not stop ngspice
        ("v(ln)*2", None),  # a node
        ("ln(v(max))", "ln"),  # a node too: not a guard
        ("ln(max(v(in), 1u))", None),  # already protected, as the message advises
        ("sqrt(abs(v(in)))", None),
        ("acos(max(-1, min(1, v(in))))", None),
        ("v(in) > 0 ? ln(v(in)) : 0", None),
        ("ln(max(v(in), 1u)) + sqrt(v(in))", "sqrt"),  # only one of the two is
        ("sqrt(uramp(v(in)))", None),
        ("acos(u2(v(in)))", None),
        ("ln(v(in)-1u)", "ln"),  # a suffix, not the function u()
        ("ln(hertz-100)", "ln"),
        ("ln(v(in) > 0 ? v(in) : 1u)", None),
        ("v(in) > 6 ? 2*(1+ln(v(in)-6)) : 0", None),
        # A '?' that protects something else.
        ("(v(in) > 0 ? 1 : 2) + ln(v(in)-6)", "ln"),
        ("ln((v(in) > 6 ? 1 : 0) + v(in)-6)", "ln"),
        ("max(v(in) > 0 ? 1 : 2, ln(v(in)-6))", "ln"),
        ("ln(v(in)-6) > 0 ? 1 : 0", "ln"),
    ],
)
def test_the_function_that_may_leave_its_domain(formula: str, function: str | None) -> None:
    assert partial_function(formula) == function


# --- With ngspice -----------------------------------------------------------------------------


def simulate(
    schematic: Schematic, analysis: Analysis, step: ParameterStep | None = None
) -> SimulationResult:
    request = SimulationRequest(schematic=schematic, analysis=analysis, step=step)
    return simulate_request(request, threading.Event())


def with_marks(func):
    skip = pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
    return pytest.mark.ngspice(skip(func))


@with_marks
@pytest.mark.parametrize(
    ("formula", "kind", "source", "analysis", "number"),
    [
        ("1/(v(in)-5)", "voltage", DC_5V, OpAnalysis(), "1e32 V"),
        ("1/(v(in)-5)", "current", DC_5V, OpAnalysis(), "1e32 A"),
        ("1/v(in)", "voltage", SINE, TranAnalysis(stop_time=2e-3), "1e32 V"),
        ("ln(time)", "voltage", DC_5V, TranAnalysis(stop_time=2e-3), "1e99 V"),
        ("exp(1000*v(in))", "voltage", DC_5V, OpAnalysis(), "1e99 V"),
        ("1/v(in)", "voltage", DC_5V, DcAnalysis(source_id="v", start=-1, stop=1, step=0.5),
         "1e32 V"),
        ("1/(v(in)-5)", "voltage", DC_5V,
         AcAnalysis(input_source_id="v", start_frequency=10, stop_frequency=100), "1e32 V"),
    ],
)  # fmt: skip
def test_a_division_by_zero_is_said(
    formula: str, kind: str, source: dict[str, str], analysis: Analysis, number: str
) -> None:
    result = simulate(circuit(formula, kind, source), analysis)
    assert result.errors == []
    assert [(w.code, w.params["variant"], w.params["number"]) for w in result.warnings] == [
        ("BAD_VALUE", "expression_huge", number)
    ]
    assert result.warnings[0].message.startswith(f"B1 : la formule atteint {number}")


@with_marks
def test_only_one_value_of_a_sweep_is_enough() -> None:
    step = ParameterStep(target="component", component_id="v", values=StepList(values=[4, 5, 6]))
    result = simulate(circuit("1/(v(in)-5)"), OpAnalysis(), step)
    assert len(result.steps) == 3
    assert [w.params["variant"] for w in result.warnings] == ["expression_huge"]


@with_marks
@pytest.mark.parametrize(
    ("formula", "function"),
    [
        ("ln(v(in)-6)", "ln"),
        ("sqrt(v(in)-6)", "sqrt"),
        ("acos(v(in))", "acos"),
        ("ln(v(in)-4)", "ln"),  # ln(1) at the end, but ngspice starts from v(in) = 0
    ],
)
@pytest.mark.parametrize(
    "analysis",
    [OpAnalysis(), TfAnalysis(input_source_id="v", output_pin=PinTarget(comp="r", pin="1"))],
)
def test_a_formula_that_stops_ngspice_is_named(
    formula: str, function: str, analysis: Analysis
) -> None:
    result = simulate(circuit(formula), analysis)
    assert [e.code for e in result.errors] == ["NO_CONVERGENCE"]
    assert [(w.params["variant"], w.params["name"]) for w in result.warnings] == [
        ("expression_domain", function)
    ]
    assert f"{function}() n'a pas de résultat" in result.warnings[0].message


@with_marks
@pytest.mark.parametrize(
    "formula",
    [
        "ln(hertz-100)",  # the operating point comes first, with hertz = 0
        "(v(in) > 0 ? 1 : 2) + ln(v(in)-6)",
        "ln((v(in) > 6 ? 1 : 0) + v(in)-6)",
        "max(v(in) > 0 ? 1 : 2, ln(v(in)-6))",
    ],
)
def test_an_ac_stopped_by_a_formula_names_it(formula: str) -> None:
    analysis = AcAnalysis(input_source_id="v", start_frequency=10, stop_frequency=100)
    result = simulate(circuit(formula), analysis)
    assert [e.code for e in result.errors] == ["NO_CONVERGENCE"]
    assert [(w.params["variant"], w.params["name"]) for w in result.warnings] == [
        ("expression_domain", "ln")
    ]


@with_marks
def test_a_protected_formula_is_not_blamed_for_another_one() -> None:
    schematic = circuit("ln(v(in)-6)").model_dump(by_alias=True)
    schematic["components"] += [
        part("b2", "behavioral_voltage", "B2", expression="ln(max(v(in), 1u))"),
        part("r2", "resistor", "R2", resistance="1k"),
    ]
    schematic["wires"] += [wire("x1", "b2.+", "r2.1"), wire("x2", "b2.-", "g.1"),
                           wire("x3", "r2.2", "g.1")]  # fmt: skip
    result = simulate(Schematic.model_validate(schematic), OpAnalysis())
    assert [e.code for e in result.errors] == ["NO_CONVERGENCE"]
    assert [w.params["subject_name"] for w in result.warnings] == ["B1"]


@with_marks
@pytest.mark.parametrize(
    "formula",
    [
        "1/max(v(in), 1m)",
        "ln(max(v(in), 1u))",
        "sqrt(max(v(in), 0))",
        "ln(max(v(in)-4, 1u))",
        "sqrt(uramp(v(in)))",
        "acos(u2(v(in)))",
        "ln(v(in) > 0 ? v(in) : 1u)",
    ],
)
def test_a_protected_formula_simulates_without_a_warning(formula: str) -> None:
    result = simulate(circuit(formula, source=SINE), TranAnalysis(stop_time=2e-3))
    assert (result.errors, result.warnings) == ([], [])
