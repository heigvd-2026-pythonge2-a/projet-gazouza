"""Warnings after a simulation: the formula of a B source that left its domain (#765).

The checks refuse a formula that never has a result ('1/0'), but '1/(v(in)-5)' is only wrong when
v(in) is 5. ngspice 47 then does one of two things, without naming the formula:

- it goes on with a huge number: 1e32 for a division by zero, -1e99 for ln(0);
- it stops, for the functions of `PARTIAL_FUNCTIONS`: "Error: -6 out of range for ln" on its
  output, which reaches the student as NO_CONVERGENCE.

Not seen: the few cases where ngspice answers an ordinary number, which nothing tells from a right
one. A negative power of 0 ('pow(x,-1)' gives 0, 'x^-1' about 1e11) and '0/0', which gives 0.

Pure function of the schematic and the simulation result: no ngspice here.
"""

import re

from app.models import ComponentTarget, Diagnostic, Schematic, SimulationResult, Trace
from app.netlist.connectivity import Nodes
from app.netlist.formula import NAME, PROBE

GROUND = "0"
# Volts or amps. Above it, a 64-bit number cannot even tell 1 V more or less: no real circuit
# gets there, and a division by zero goes far beyond ('1/0' is 1e32, '1n/0' is 1e23).
HUGE = 1e15
# The functions that stop ngspice outside their domain. Not pow() nor '^', which give a number.
PARTIAL_FUNCTIONS = re.compile(
    r"(?<![A-Za-z0-9_])(ln|log10|log|sqrt|acosh|acos|asin|atanh)\s*\(", re.IGNORECASE
)
# Known only during the simulation, with v() and i().
CHANGING_NAMES = {"time", "temper", "hertz"}
# What a student writes to keep a value in the domain, as the messages say: 'ln(max(v(in), 1u))'.
# Not u(): NAME also finds the suffix of '1u'.
GUARDS = {"max", "abs", "uramp", "u2"}


def formula_warnings(
    schematic: Schematic, result: SimulationResult, nodes: Nodes | None
) -> list[Diagnostic]:
    """BAD_VALUE warnings, at most one per B source, with the `variant`:

    - `expression_huge`: its voltage or its current goes over `HUGE`, in any step of a sweep;
    - `expression_domain`: ngspice did not converge, and the formula has a function that can be
      the cause. Beside the error, which stays: something else may have caused it.

    Nothing for the numbers of a `.tf` or a `.noise`, which do not say which source is wrong.
    """
    sources = [
        c for c in schematic.components if c.type in ("behavioral_voltage", "behavioral_current")
    ]
    if not sources or nodes is None:
        return []
    warnings = []
    if result.errors:
        if any(e.code == "NO_CONVERGENCE" for e in result.errors):
            for source in sources:
                if function := partial_function(source.params.get("expression", "")):
                    warnings.append(_domain_warning(source.id, source.name or source.id, function))
        return warnings
    runs = [step.traces for step in result.steps] or [result.traces]
    for source in sources:
        if source.type == "behavioral_current":
            unit = "A"
            peak = max(_current_peak(source.id, traces) for traces in runs)
        else:
            unit = "V"
            plus, minus = (nodes.pin_node.get((source.id, pin)) for pin in ("+", "-"))
            peak = max(_voltage_peak(plus, minus, traces) for traces in runs)
        if peak > HUGE:
            warnings.append(_huge_warning(source.id, source.name or source.id, peak, unit))
    return warnings


def partial_function(formula: str) -> str | None:
    """The first function of the formula that may leave its domain during the simulation: 'ln'
    for '2*ln(v(in))'. Not the one of 'sqrt(2)*v(in)', which never changes, nor one the student
    already protects: 'ln(max(v(in), 1u))', 'v(in) > 0 ? ln(v(in)) : 0'."""
    for match in PARTIAL_FUNCTIONS.finditer(formula):
        argument = _argument(formula, match.end())
        names = {name.lower() for name in NAME.findall(PROBE.sub("0", argument))}
        guarded = names & GUARDS or _in_ternary(argument) or _in_ternary(formula[: match.start()])
        if not guarded and (PROBE.search(argument) or names & CHANGING_NAMES):
            return match[1].lower()
    return None


def _in_ternary(text: str) -> bool:
    """Whether the end of `text` is still inside a '? :', whatever the brackets opened since:
    'v(in) > 0 ? 2*(1 + '. Not once its own bracket is closed, '(v(in) > 0 ? 1 : 2) + ', nor in
    the next value of a function, 'max(v(in) > 0 ? 1 : 2, '."""
    levels = [False]  # one per open bracket
    for character in text:
        if character == "(":
            levels.append(False)
        elif character == ")":
            levels.pop()
        elif character in "?,":
            levels[-1] = character == "?"
    return any(levels)


def _argument(formula: str, start: int) -> str:
    """What is between the bracket opened just before `start` and the one that closes it."""
    depth = 1
    for position in range(start, len(formula)):
        depth += {"(": 1, ")": -1}.get(formula[position], 0)
        if depth == 0:
            return formula[start:position]
    return formula[start:]


def _current_peak(component_id: str, traces: list[Trace]) -> float:
    trace = next(
        (t for t in traces if t.kind == "current" and t.component_id == component_id), None
    )
    return max(map(abs, _values(trace)), default=0.0) if trace else 0.0


def _voltage_peak(plus: str | None, minus: str | None, traces: list[Trace]) -> float:
    """The largest voltage between two nodes. 0 when one of them has no trace."""
    by_net = {t.net: t for t in traces if t.kind == "voltage" and t.net}
    ends = []
    for node in (plus, minus):
        if node != GROUND:
            trace = by_net.get(node) if node else None
            if trace is None:
                return 0.0
            ends.append(_values(trace))
    if not ends:
        return 0.0
    if len(ends) == 1:
        return max(map(abs, ends[0]), default=0.0)
    return max((abs(a - b) for a, b in zip(*ends, strict=False)), default=0.0)


def _values(trace: Trace) -> list[float] | list[complex]:
    if trace.imag is None:
        return trace.values
    return [complex(real, imag) for real, imag in zip(trace.values, trace.imag, strict=False)]


def _huge_warning(component_id: str, name: str, peak: float, unit: str) -> Diagnostic:
    number = f"{peak:.2g}".replace("e+", "e") + f" {unit}"
    return _warning(
        component_id,
        name,
        f"{name} : la formule atteint {number} pendant la simulation, ce qui n'a pas de sens. Elle "
        "divise par zéro, prend le logarithme de zéro ou grandit sans limite : borne sa valeur, "
        "par exemple 1/max(v(in), 1m).",
        variant="expression_huge",
        number=number,
    )


def _domain_warning(component_id: str, name: str, function: str) -> Diagnostic:
    return _warning(
        component_id,
        name,
        f"{name} : la formule est peut-être la cause, car {function}() n'a pas de résultat pour "
        "toutes les valeurs. Elle doit pouvoir se calculer à tout instant, et aussi à 0 V, d'où "
        "part ngspice : borne la valeur, par exemple ln(max(v(in), 1u)).",
        variant="expression_domain",
        name=function,
    )


def _warning(component_id: str, subject: str, message: str, **params: str) -> Diagnostic:
    return Diagnostic(
        code="BAD_VALUE",
        message=message,
        targets=[ComponentTarget(comp=component_id)],
        params={"subject_kind": "named", "subject_name": subject, **params},
    )
