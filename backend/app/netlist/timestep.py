"""Warning when the step of a `.tran` is too large for the sources of the circuit (#350).

Pure function of the schematic and the analysis: no ngspice here. A warning, not an error: the
simulation runs anyway, but the curve would be wrong (e.g. a 10 kHz sine wave simulated 1 s
with 1000 points: 10 periods between two points).
"""

import math
from collections.abc import Mapping

from app.models import Component, ComponentTarget, Diagnostic, Schematic, TranAnalysis
from app.netlist.expression import braced
from app.netlist.formula import ExpressionError, read_formula
from app.netlist.values import InvalidValueError, parse_value
from app.netlist.writer import tran_max_step

SOURCE_TYPES = ("voltage_source", "current_source")
# ngspice draws a sine wave point by point: at least 20 points per period.
POINTS_PER_PERIOD = 20
# ngspice always puts a point on each edge of a pulse (breakpoints), so short edges are drawn
# right whatever the step. What a large step spoils is the response of the circuit during the
# flat parts: at least 10 points during the high and the low part.
POINTS_PER_PLATEAU = 10
# Without `points` nor `max_step`, the writer asks ngspice for 1000 points (of the recorded part).
DEFAULT_POINTS = 1000

_PREFIXES = {-12: "p", -9: "n", -6: "µ", -3: "m", 0: "", 3: "k", 6: "M", 9: "G"}


def french_si(value: float, unit: str) -> str:
    """0.0001, 's' -> '100 µs'; 2500.0, 'Hz' -> '2,5 kHz' (3 significant digits at most).
    Outside the prefixes (below 1 p or from 1000 G): '1e-300 s', not '1e-288 ps'."""
    if not math.isfinite(value):
        return f"{value} {unit}"
    exponent = 0 if value == 0 else math.floor(math.log10(abs(value)) / 3) * 3
    if not -12 <= exponent <= 9:
        return f"{value:.3g}".replace(".", ",") + f" {unit}"
    mantissa = float(f"{value / 10**exponent:.3g}")
    if abs(mantissa) >= 1000 and exponent < 9:
        exponent += 3
        mantissa /= 1000
    return f"{mantissa:g}".replace(".", ",") + f" {_PREFIXES[exponent]}{unit}"


def thousands(value: float) -> str:
    """20000 -> '20 000', with the narrow no-break space of French."""
    return f"{value:,.0f}".replace(",", " ")


def tran_step(analysis: TranAnalysis) -> float:
    """The largest step ngspice may take (writer.analysis_line)."""
    step = tran_max_step(analysis)
    return step if step is not None else analysis.recorded_time() / DEFAULT_POINTS


# The parameters of the schematic (#612): name in lower case -> value, None if unknown.
Values = Mapping[str, float | None]


def _number(comp: Component, name: str, values: Values) -> float | None:
    """A parameter as a float, computed if it is a formula ('{2*f0}'); None when absent or
    invalid (already reported by checks.py)."""
    text = comp.params.get(name, "")
    formula = braced(text)
    try:
        value = parse_value(text) if formula is None else read_formula(formula, values).value
    except (InvalidValueError, ExpressionError):
        return None
    return value if value is not None and math.isfinite(value) else None


def _pulse_times(comp: Component, values: Values) -> list[float] | None:
    """Delay, rise, fall, width and period of a pulse; None if one of them is invalid."""
    times = [_number(comp, n, values) for n in ("delay", "rise", "fall", "width", "period")]
    return None if any(t is None for t in times) else [t or 0 for t in times]


def _limit(
    comp: Component, stop_time: float, values: Values
) -> tuple[float, str, dict[str, str | float]] | None:
    """The largest step that draws this source right, its description, and i18n params."""
    waveform = comp.params.get("waveform")
    if waveform == "sin":
        frequency, delay = (
            _number(comp, "frequency", values),
            _number(comp, "sin_delay", values) or 0,
        )
        if frequency is None or frequency <= 0 or delay >= stop_time:
            return None
        return (
            1 / frequency / POINTS_PER_PERIOD,
            f"sinusoïde de {french_si(frequency, 'Hz')}",
            {"source_kind": "sin", "frequency": frequency},
        )
    if waveform == "pulse":
        if (times := _pulse_times(comp, values)) is None:
            return None
        delay, rise, fall, width, period = times
        if delay >= stop_time:
            return None
        plateaus = [("durée haute", "pulse_high", width)]
        if period > 0:
            plateaus.append(("durée basse", "pulse_low", period - width - rise - fall))
        # Negative edges (-1e308) can push the low part to infinity: not a usable plateau.
        positive = [p for p in plateaus if 0 < p[2] < math.inf]
        if not positive:
            return None
        label, source_kind, plateau = min(positive, key=lambda p: p[2])
        return (
            plateau / POINTS_PER_PLATEAU,
            f"impulsion, {label} {french_si(plateau, 's')}",
            {"source_kind": source_kind, "plateau": plateau},
        )
    return None


def pulse_warnings(
    schematic: Schematic, analysis: TranAnalysis, values: Values | None = None
) -> list[Diagnostic]:
    """BAD_VALUE (`pulse_period`) for each pulse longer than its period. ngspice cuts it at the
    end of the period: it goes down for an instant, or never, depending on the step (LTspice
    makes the period longer instead). Not when the simulation ends before the second pulse: a
    step written as a long pulse is right.
    """
    shortest_edge = tran_step(analysis)  # what ngspice takes for a rise or a fall of zero
    warnings: list[Diagnostic] = []
    for comp in schematic.components:
        if comp.type not in SOURCE_TYPES or comp.params.get("waveform") != "pulse":
            continue
        if (times := _pulse_times(comp, values or {})) is None:
            continue
        delay, rise, fall, width, period = times
        duration = rise + width + fall
        # Only for a pulse without a low part: with one, TRAN_STEP_TOO_LARGE already says that
        # the step is too large, and a longer period is not the answer.
        if duration >= period * (1 - 1e-9):
            duration = (rise or shortest_edge) + width + (fall or shortest_edge)
        repeated = period > 0 and delay + period < analysis.stop_time
        # Negative times are errors already; a sum that overflows says nothing.
        if min(rise, width, fall) < 0 or not repeated or not math.isfinite(duration):
            continue
        if duration <= period * (1 + 1e-9):  # rounding of the sum
            continue
        name = comp.name or comp.id
        warnings.append(
            Diagnostic(
                code="BAD_VALUE",
                message=(
                    f"{name} : l'impulsion (montée, durée haute et descente : "
                    f"{french_si(duration, 's')}) est plus longue que sa période "
                    f"({french_si(period, 's')}), elle est coupée avant d'être redescendue. "
                    "Augmente la période, ou écris 0 pour une seule impulsion."
                ),
                targets=[ComponentTarget(comp=comp.id)],
                params={
                    "variant": "pulse_period",
                    "comp": name,
                    "duration": duration,
                    "period": period,
                },
            )
        )
    return warnings


# Beyond this, a number of points says nothing to the student (#409).
MAX_ADVISED_POINTS = 1e9


def tran_step_warnings(
    schematic: Schematic, analysis: TranAnalysis, values: Values | None = None
) -> list[Diagnostic]:
    """TRAN_STEP_TOO_LARGE for each source too fast for the step of the analysis. `values`: the
    parameters of the schematic."""
    step = tran_step(analysis)
    warnings: list[Diagnostic] = []
    for comp in schematic.components:
        if comp.type not in SOURCE_TYPES:
            continue
        found = _limit(comp, analysis.stop_time, values or {})
        if found is None or step <= found[0] * (1 + 1e-9):  # rounding of stop_time / points
            continue
        limit, what, limit_params = found
        # A float first: with extreme values (1e300 Hz over 1e10 s) the division overflows to
        # infinity, which math.ceil refuses, and a number of 300 digits says nothing anyway.
        # A limit of 0 (a plateau of 5e-324 s divided by 10 underflows): no number of points.
        needed = analysis.recorded_time() / limit * (1 - 1e-9) if limit > 0 else math.inf
        params: dict[str, str | float | int] = {
            "comp": comp.name or comp.id,
            "step": step,
            **limit_params,
        }
        if needed <= MAX_ADVISED_POINTS:
            min_points = math.ceil(needed)
            advice = f"Demande au moins {thousands(min_points)} points."
            params["variant"] = "min_points"
            params["min_points"] = min_points
        else:
            advice = "Il faudrait un nombre de points démesuré : réduis la durée de la simulation."
            params["variant"] = "too_many"
        warnings.append(
            Diagnostic(
                code="TRAN_STEP_TOO_LARGE",
                message=f"{comp.name or comp.id} ({what}) : un point toutes les "
                f"{french_si(step, 's')}, la courbe sera mal dessinée. {advice}",
                targets=[ComponentTarget(comp=comp.id)],
                params=params,
            )
        )
    return warnings
