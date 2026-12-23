"""Parameter sweep (`.step`, #608): from the request's `step` to one result per value.

The engine (`engines/sweep.py`, Antoine) runs the analysis once per value. This module only
checks the request, turns the `values` into numbers, and gathers the results in the shape of
the contract (`SimulationResult.sweep` / `.steps`).
"""

import math
import threading
from collections.abc import Callable, Iterable

from app.engines import (
    MAX_SWEEP_STEPS,
    StepSweepConfig,
    StepSweepResult,
    generate_decade_sweep,
    generate_linear_sweep,
    generate_octave_sweep,
    run_parameter_sweep,
)
from app.engines.runner import ProgressCallback
from app.models import (
    Analysis,
    ComponentTarget,
    DcAnalysis,
    Diagnostic,
    NetlistResult,
    ParameterStep,
    Schematic,
    SimulationResult,
    StepDecade,
    StepLinear,
    StepList,
    StepResult,
    StepValues,
    SweepInfo,
)
from app.netlist.library import get_library

# The Psice types whose main value the engine can rewrite, and the unit of that value.
# A source is swept only with a DC waveform: a PULSE or SIN has no single value to change.
STEPPABLE_UNITS = {
    "resistor": "Ω",
    "capacitor": "F",
    "inductor": "H",
    "voltage_source": "V",
    "current_source": "A",
}

# The values of R, C and L are above zero; a source or a temperature can be zero or less.
POSITIVE_UNITS = {"Ω", "F", "H"}

SweepRunner = Callable[..., StepSweepResult]


def run_step(
    schematic: Schematic,
    analysis: Analysis,
    step: ParameterStep,
    netlist: NetlistResult,
    cancel: threading.Event,
    runner: SweepRunner = run_parameter_sweep,
    on_progress: ProgressCallback | None = None,
) -> SimulationResult:
    """Simulate `analysis` once per value of `step`. Always a result, never an exception.

    `on_progress` gets the engine's progress, with `step` (the value being simulated, from 1)
    and `step_count` filled in: POST /api/simulate/stream sends it to the editor (#608)."""
    if netlist.errors:  # the circuit itself is wrong: same answer as without a step
        return SimulationResult(
            analysis=analysis.kind, errors=list(netlist.errors), warnings=list(netlist.warnings)
        )
    target = _target(schematic, analysis, step, netlist)
    if isinstance(target, Diagnostic):
        return SimulationResult(analysis=analysis.kind, errors=[target], warnings=netlist.warnings)
    info, spice_name = target
    values = step_values(step.values)
    if isinstance(values, Diagnostic):
        return SimulationResult(analysis=analysis.kind, errors=[values], warnings=netlist.warnings)

    if info.unit in POSITIVE_UNITS and min(values, default=1) <= 0:
        # Same rule as for the value of the component (POSITIVE_PARAMS in checks.py, #765).
        message = (
            f"{info.name} ne peut prendre que des valeurs plus grandes que zéro : change celles "
            "du balayage."
        )
        params: dict[str, str | float | int] = {"variant": "not_positive", "name": info.name}
        targets = [ComponentTarget(comp=info.component_id)] if info.component_id else []
        error = Diagnostic(code="STEP_INVALID", message=message, targets=targets, params=params)
        return SimulationResult(analysis=analysis.kind, errors=[error], warnings=netlist.warnings)

    config = StepSweepConfig(
        target_kind="temp" if step.target == "temperature" else "component",
        target=spice_name,
        values=values,
        unit=info.unit,
    )
    sweep = runner(netlist, analysis, config, cancel_event=cancel, on_progress=on_progress)
    return gather(analysis, info, sweep)


def gather(analysis: Analysis, info: SweepInfo, sweep: StepSweepResult) -> SimulationResult:
    """The engine's steps -> the contract. All or nothing: if one value fails, the whole sweep
    fails with its errors (the same error for every value is said once), like a single run."""
    errors = list(sweep.errors)
    warnings = list(sweep.warnings)
    steps: list[StepResult] = []
    for run in sweep.steps:
        add_new(errors, run.result.errors)
        add_new(warnings, run.result.warnings)
        result = run.result
        steps.append(StepResult(value=run.value, axis=result.axis, traces=result.traces))
    if errors:
        steps = []
    first = steps[0] if steps else None
    return SimulationResult(
        analysis=analysis.kind,
        axis=first.axis if first else None,
        traces=list(first.traces) if first else [],
        sweep=info,
        steps=steps,
        errors=errors,
        warnings=warnings,
    )


def add_new(into: list[Diagnostic], items: Iterable[Diagnostic]) -> None:
    """Append the diagnostics of `items` that `into` does not have yet (same code and
    message)."""
    for item in items:
        if all((d.code, d.message) != (item.code, item.message) for d in into):
            into.append(item)


def _target(
    schematic: Schematic, analysis: Analysis, step: ParameterStep, netlist: NetlistResult
) -> tuple[SweepInfo, str] | Diagnostic:
    """What is swept, and its name in the netlist (the engine's `target`)."""
    if step.target == "temperature":
        return SweepInfo(target="temperature", name="temp", unit="°C"), "temp"
    component = next((c for c in schematic.components if c.id == step.component_id), None)
    spice_name = next((n for n, i in netlist.components.items() if i == step.component_id), None)
    if component is None or spice_name is None:
        return Diagnostic(
            code="STEP_INVALID",
            message="Le composant balayé n'existe pas : choisis-le à nouveau dans la fenêtre "
            "d'analyse.",
            params={"variant": "component_not_found", "component_id": step.component_id or ""},
        )
    if isinstance(analysis, DcAnalysis) and analysis.source_id == component.id:
        name = component.name or spice_name
        return Diagnostic(
            code="STEP_INVALID",
            message=f"{name} est déjà la source balayée par l'analyse DC : balaie un autre "
            "composant, sinon toutes les courbes seraient identiques.",
            targets=[ComponentTarget(comp=component.id)],
            params={"variant": "dc_source", "name": name},
        )
    unit = STEPPABLE_UNITS.get(component.type)
    is_source = component.type in ("voltage_source", "current_source")
    waveform = component.params.get("waveform", "dc").strip()  # the checks strip it too
    if unit is None or (is_source and waveform != "dc"):
        name = component.name or spice_name
        return Diagnostic(
            code="STEP_INVALID",
            message=f"{name} n'a pas de valeur à balayer : choisis une résistance, un "
            "condensateur, une bobine ou une source continue.",
            targets=[ComponentTarget(comp=component.id)],
            params={"variant": "not_steppable", "name": name, "type": _label(component.type)},
        )
    info = SweepInfo(
        target="component", component_id=component.id, name=component.name or spice_name, unit=unit
    )
    return info, spice_name


def _label(psice_type: str) -> str:
    entry = get_library().get(psice_type)
    return entry.label if entry is not None else psice_type


def step_values(values: StepValues) -> tuple[float, ...] | Diagnostic:
    """The swept values, in order, or STEP_INVALID (too many values, impossible bounds)."""
    count = _count(values)
    if count is None or count > MAX_SWEEP_STEPS:
        given = "beaucoup trop de" if count is None else str(count)
        params: dict[str, str | int] = {"variant": "too_many_values", "max": MAX_SWEEP_STEPS}
        if count is not None:  # without a count, the frontend shows this message as is
            params["count"] = count
        return Diagnostic(
            code="STEP_INVALID",
            message=f"Le balayage donne {given} valeurs : {MAX_SWEEP_STEPS} au plus. Réduis "
            "l'intervalle ou le nombre de points.",
            params=params,
        )
    try:
        if isinstance(values, StepList):
            return tuple(values.values)
        if isinstance(values, StepLinear):
            return generate_linear_sweep(values.start, values.stop, values.step)
        if isinstance(values, StepDecade):
            return generate_decade_sweep(values.start, values.stop, values.points)
        return generate_octave_sweep(values.start, values.stop, values.points)
    except ValueError as error:  # bounds the engine refuses (stop before start...)
        return Diagnostic(
            code="STEP_INVALID",
            message=f"Balayage impossible : {error}",
            params={"variant": "bad_values", "detail": str(error)},
        )


def _count(values: StepValues) -> int | None:
    """How many values the sweep gives, without building them (a typo can ask for 10⁹).

    None when the count is too large for a float (a step of 1e-320): more than any limit.
    """
    if isinstance(values, StepList):
        return len(values.values)
    try:
        if isinstance(values, StepLinear):
            ratio = abs(values.stop - values.start) / values.step
        elif values.stop <= values.start:
            return 1  # refused by the generator, with its own message
        else:
            # A difference of logs, not the log of a ratio: 1e300 / 1e-300 overflows.
            per = math.log10 if isinstance(values, StepDecade) else math.log2
            ratio = (per(values.stop) - per(values.start)) * values.points
    except OverflowError:  # an int `points` too large for a float
        return None
    if not math.isfinite(ratio):
        return None
    return math.floor(ratio + 1e-9) + 1
