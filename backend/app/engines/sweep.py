"""Parametric sweep (`.step`) value generators, netlist rewriter, and runner."""

import contextlib
import math
import re
import threading
import time
from concurrent.futures import CancelledError, ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from app.engines.memory import (
    MAX_ESTIMATED_BYTES,
    build_raw_too_large_diagnostic,
    estimate_rawfile_bytes,
    resolve_max_raw_bytes,
)
from app.engines.runner import (
    DEFAULT_TIMEOUT_SECONDS,
    ProgressCallback,
    UnsafeNetlistError,
    _estimate_saved_vector_count,
    _format_spice_number,
    _is_finite_number,
    _is_positive_finite,
    _is_positive_int,
    _parse_spice_number,
    _unfold_block_tokens,
    apply_temperature_to_netlist,
    run_simulation,
    validate_netlist_safety,
)
from app.models import (
    Analysis,
    Diagnostic,
    NetlistResult,
    SimulationProgress,
    SimulationResult,
)

MAX_SWEEP_STEPS: int = 100

_PARAM_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_RCL_PREFIXES: frozenset[str] = frozenset({"r", "c", "l"})
_SOURCE_PREFIXES: frozenset[str] = frozenset({"v", "i"})


@dataclass(frozen=True, slots=True)
class StepSweepConfig:
    """Configuration for a single-variable parametric sweep (`.step`)."""

    target_kind: Literal["component", "param", "temp"]
    target: str
    values: tuple[float, ...]
    unit: str = ""
    max_steps: int = MAX_SWEEP_STEPS


@dataclass(frozen=True, slots=True)
class StepRunResult:
    """Simulation result for a single step in a parametric sweep."""

    step_index: int
    value: float
    result: SimulationResult


@dataclass(frozen=True, slots=True)
class StepSweepResult:
    """Aggregated results and diagnostics for a parametric sweep."""

    target_kind: Literal["component", "param", "temp"]
    target: str
    unit: str
    values: list[float]
    steps: list[StepRunResult]
    errors: list[Diagnostic] = field(default_factory=list)
    warnings: list[Diagnostic] = field(default_factory=list)


@dataclass(slots=True)
class _NetlistBlock:
    """Logical block in a SPICE netlist body."""

    lines: list[str]
    tokens: list[str] | None = None
    in_subckt: bool = False
    is_end: bool = False


def _clean_float(value: float) -> float:
    """Normalize float representation to avoid `-0.0` and binary rounding noise."""
    normalized = 0.0 if value == 0.0 else float(value)
    cleaned = float(f"{normalized:.12g}")
    return 0.0 if cleaned == 0.0 else cleaned


def generate_linear_sweep(
    start: float,
    stop: float,
    step: float,
    *,
    max_steps: int = MAX_SWEEP_STEPS,
) -> tuple[float, ...]:
    """Generate a linear sequence of sweep values from `start` to `stop`."""
    if not _is_finite_number(start) or not _is_finite_number(stop):
        raise ValueError("Les bornes du balayage linéaire doivent être des nombres finis.")
    if not _is_positive_finite(step):
        raise ValueError("Le pas du balayage linéaire doit être strictement positif.")
    if not _is_positive_int(max_steps):
        raise ValueError("Le nombre maximal d'étapes doit être strictement positif.")

    start_f = float(start)
    stop_f = float(stop)
    step_f = float(step)
    if start_f == stop_f:
        return (_clean_float(start_f),)

    span = abs(stop_f - start_f)
    n_intervals = math.floor(span / step_f + 1e-9)
    count = n_intervals + 1
    if count > max_steps:
        raise ValueError(
            f"Le balayage linéaire génère {count} étapes, ce qui dépasse la limite de {max_steps}."
        )

    sign = 1.0 if stop_f >= start_f else -1.0
    tol = 1e-9 * max(1.0, abs(stop_f), step_f)
    values: list[float] = []
    for idx in range(count):
        val = start_f + sign * idx * step_f
        if idx == n_intervals and abs(val - stop_f) <= tol:
            val = stop_f
        elif sign > 0:
            val = min(val, stop_f)
        else:
            val = max(val, stop_f)
        values.append(_clean_float(val))
    return tuple(values)


def generate_decade_sweep(
    start: float,
    stop: float,
    points_per_decade: int,
    *,
    max_steps: int = MAX_SWEEP_STEPS,
) -> tuple[float, ...]:
    """Generate a logarithmic decade sweep from `start` to `stop`."""
    if not _is_positive_finite(start):
        raise ValueError("La valeur de départ d'un balayage par décade doit être positive.")
    if not _is_finite_number(stop) or float(stop) <= float(start):
        raise ValueError("La valeur de fin doit être strictement supérieure à la valeur de départ.")
    if not _is_positive_int(points_per_decade):
        raise ValueError("Le nombre de points par décade doit être un entier positif.")
    if not _is_positive_int(max_steps):
        raise ValueError("Le nombre maximal d'étapes doit être strictement positif.")

    start_f = float(start)
    stop_f = float(stop)
    decades = math.log10(stop_f / start_f)
    n_intervals = math.floor(decades * points_per_decade + 1e-9)
    count = n_intervals + 1
    if count > max_steps:
        raise ValueError(
            f"Le balayage par décade génère {count} étapes, "
            f"ce qui dépasse la limite de {max_steps}."
        )

    values: list[float] = []
    for idx in range(count):
        val = start_f * (10.0 ** (idx / points_per_decade))
        if idx == n_intervals and abs(val - stop_f) <= 1e-9 * stop_f:
            val = stop_f
        else:
            val = min(val, stop_f)
        values.append(_clean_float(val))
    return tuple(values)


def generate_octave_sweep(
    start: float,
    stop: float,
    points_per_octave: int,
    *,
    max_steps: int = MAX_SWEEP_STEPS,
) -> tuple[float, ...]:
    """Generate a logarithmic octave sweep from `start` to `stop`."""
    if not _is_positive_finite(start):
        raise ValueError("La valeur de départ d'un balayage par octave doit être positive.")
    if not _is_finite_number(stop) or float(stop) <= float(start):
        raise ValueError("La valeur de fin doit être strictement supérieure à la valeur de départ.")
    if not _is_positive_int(points_per_octave):
        raise ValueError("Le nombre de points par octave doit être un entier positif.")
    if not _is_positive_int(max_steps):
        raise ValueError("Le nombre maximal d'étapes doit être strictement positif.")

    start_f = float(start)
    stop_f = float(stop)
    octaves = math.log2(stop_f / start_f)
    n_intervals = math.floor(octaves * points_per_octave + 1e-9)
    count = n_intervals + 1
    if count > max_steps:
        raise ValueError(
            f"Le balayage par octave génère {count} étapes, "
            f"ce qui dépasse la limite de {max_steps}."
        )

    values: list[float] = []
    for idx in range(count):
        val = start_f * (2.0 ** (idx / points_per_octave))
        if idx == n_intervals and abs(val - stop_f) <= 1e-9 * stop_f:
            val = stop_f
        else:
            val = min(val, stop_f)
        values.append(_clean_float(val))
    return tuple(values)


def _split_netlist_blocks(raw_lines: list[str]) -> tuple[list[_NetlistBlock], list[str]]:
    """Parse body lines (`raw_lines[1:]`) into logical blocks while preserving `.end`."""
    blocks: list[_NetlistBlock] = []
    trailing_lines: list[str] = []
    current_lines: list[str] | None = None
    pending_trivia: list[str] = []
    subckt_depth = 0
    seen_end = False

    def _flush_current() -> None:
        nonlocal current_lines, subckt_depth
        if current_lines is None:
            return
        tokens = _unfold_block_tokens(current_lines)
        first_base = tokens[0].lower().split(";", 1)[0] if tokens else ""
        if first_base == ".subckt":
            subckt_depth += 1
            blocks.append(_NetlistBlock(lines=current_lines, tokens=tokens, in_subckt=True))
        elif first_base == ".ends":
            blocks.append(_NetlistBlock(lines=current_lines, tokens=tokens, in_subckt=True))
            subckt_depth = max(0, subckt_depth - 1)
        else:
            blocks.append(
                _NetlistBlock(lines=current_lines, tokens=tokens, in_subckt=subckt_depth > 0)
            )
        current_lines = None

    for idx, line in enumerate(raw_lines[1:], start=1):
        stripped = line.strip().lstrip("\ufeff").strip()
        if not stripped or stripped.startswith("*"):
            pending_trivia.append(line)
            continue

        if stripped.startswith("+"):
            if current_lines is not None:
                current_lines.extend(pending_trivia)
                pending_trivia.clear()
                current_lines.append(line)
            else:
                blocks.append(
                    _NetlistBlock(lines=[*pending_trivia, line], in_subckt=subckt_depth > 0)
                )
                pending_trivia.clear()
            continue

        _flush_current()
        if pending_trivia:
            blocks.append(_NetlistBlock(lines=list(pending_trivia), in_subckt=subckt_depth > 0))
            pending_trivia.clear()

        first_base = stripped.split(None, 1)[0].lower().split(";", 1)[0]
        if first_base == ".end":
            blocks.append(_NetlistBlock(lines=[line], tokens=[stripped], is_end=True))
            trailing_lines = raw_lines[idx + 1 :]
            seen_end = True
            break

        current_lines = [line]

    if not seen_end:
        _flush_current()
        if pending_trivia:
            blocks.append(_NetlistBlock(lines=pending_trivia, in_subckt=subckt_depth > 0))

    return blocks, trailing_lines


def _apply_param(netlist: str, param_name: str, value: float) -> str:
    """Replace or insert a top-level `.param <param_name>=<value>` assignment."""
    cleaned_name = param_name.strip()
    if not _PARAM_NAME_RE.fullmatch(cleaned_name):
        raise ValueError(f"Nom de paramètre SPICE invalide : « {param_name} ».")

    normalized = netlist.replace("\r\n", "\n").replace("\r", "\n")
    raw_lines = normalized.splitlines()
    title_line = raw_lines[0]
    blocks, trailing_lines = _split_netlist_blocks(raw_lines)

    formatted_val = _format_spice_number(float(value))
    assignment_re = re.compile(
        rf"(?<![A-Za-z0-9_]){re.escape(cleaned_name)}\s*=\s*(?:\{{[^}}]*\}}|[^\s;]+)",
        re.IGNORECASE,
    )

    out_lines: list[str] = [title_line]
    replaced = False
    inserted = False

    for block in blocks:
        if block.in_subckt:
            out_lines.extend(block.lines)
            continue
        if block.is_end:
            if not replaced and not inserted:
                out_lines.append(f".param {cleaned_name}={formatted_val}")
                inserted = True
            out_lines.extend(block.lines)
            continue
        if not block.tokens:
            out_lines.extend(block.lines)
            continue

        base_token = block.tokens[0].lower().split(";", 1)[0]
        if base_token == ".param":
            unfolded = " ".join(block.tokens)
            updated, count = assignment_re.subn(f"{cleaned_name}={formatted_val}", unfolded)
            if count > 0:
                out_lines.append(updated)
                replaced = True
                continue
        out_lines.extend(block.lines)

    if not replaced and not inserted:
        out_lines.append(f".param {cleaned_name}={formatted_val}")
    out_lines.extend(trailing_lines)
    return "\n".join(out_lines) + "\n"


def _resolve_spice_element_name(target: str, components: dict[str, str]) -> str:
    """Resolve schematic component ID or SPICE element name (case-insensitive) to SPICE name."""
    cleaned = target.strip()
    if not cleaned:
        raise ValueError("Le nom du composant cible est vide.")
    target_lower = cleaned.lower()

    for spice_name in components:
        if spice_name.lower() == target_lower:
            return spice_name
    for spice_name, comp_id in components.items():
        if comp_id.lower() == target_lower:
            return spice_name

    raise ValueError(f"Le composant « {target} » est introuvable dans la netlist.")


def _replace_token_preserving_comment(token: str, formatted_val: str) -> str:
    """Replace the value part of a SPICE token while keeping any inline `;comment`."""
    _, sep, comment_tail = token.partition(";")
    return f"{formatted_val}{sep}{comment_tail}" if sep else formatted_val


def _rewrite_component_tokens(tokens: list[str], spice_name: str, value: float) -> list[str]:
    """Rewrite the primary swept value token in an element's token list."""
    prefix = spice_name[0].lower()
    formatted_val = _format_spice_number(float(value))
    updated = list(tokens)

    if prefix in _RCL_PREFIXES:
        if len(updated) < 4:
            raise ValueError(f"La ligne SPICE du composant « {spice_name} » est incomplète.")
        updated[3] = _replace_token_preserving_comment(updated[3], formatted_val)
        return updated

    if prefix in _SOURCE_PREFIXES:
        if len(updated) < 4:
            raise ValueError(f"La ligne SPICE de la source « {spice_name} » est incomplète.")
        for idx in range(3, len(updated)):
            token_base = updated[idx].split(";", 1)[0].lower()
            if token_base == "dc":
                if idx + 1 >= len(updated) or updated[idx + 1].startswith(";"):
                    raise ValueError(f"La valeur DC de la source « {spice_name} » est manquante.")
                updated[idx + 1] = _replace_token_preserving_comment(
                    updated[idx + 1], formatted_val
                )
                return updated

        first_val_base = updated[3].split(";", 1)[0]
        if _parse_spice_number(first_val_base) is not None:
            updated[3] = _replace_token_preserving_comment(updated[3], formatted_val)
            return updated

        raise ValueError(f"Impossible de modifier la valeur DC de la source « {spice_name} ».")

    raise ValueError(
        f"Le balayage paramétrique du composant « {spice_name} » "
        f"(type {spice_name[0].upper()}) n'est pas pris en charge."
    )


def _apply_component(netlist: str, target: str, components: dict[str, str], value: float) -> str:
    """Replace the value of a top-level R/C/L/V/I component in the SPICE netlist."""
    spice_name = _resolve_spice_element_name(target, components)
    spice_lower = spice_name.lower()

    normalized = netlist.replace("\r\n", "\n").replace("\r", "\n")
    raw_lines = normalized.splitlines()
    title_line = raw_lines[0]
    blocks, trailing_lines = _split_netlist_blocks(raw_lines)

    out_lines: list[str] = [title_line]
    found = False

    for block in blocks:
        if block.in_subckt or block.is_end or not block.tokens:
            out_lines.extend(block.lines)
            continue

        elem_token = block.tokens[0].lower().split(";", 1)[0]
        if not found and elem_token == spice_lower:
            rewritten_tokens = _rewrite_component_tokens(block.tokens, spice_name, value)
            out_lines.append(" ".join(rewritten_tokens))
            found = True
            continue
        out_lines.extend(block.lines)

    if not found:
        raise ValueError(
            f"Le composant « {spice_name} » est introuvable au niveau principal de la netlist."
        )

    out_lines.extend(trailing_lines)
    return "\n".join(out_lines) + "\n"


def apply_step_value_to_netlist(
    netlist_result: NetlistResult,
    config: StepSweepConfig,
    value: float,
) -> NetlistResult:
    """Apply a single sweep step value to `netlist_result` and return a new `NetlistResult`."""
    if not _is_finite_number(value):
        raise ValueError("La valeur de l'étape du balayage doit être un nombre fini.")
    if not netlist_result.netlist.strip():
        raise ValueError("La netlist SPICE est vide.")

    validate_netlist_safety(netlist_result.netlist)

    if config.target_kind == "temp":
        updated_netlist = apply_temperature_to_netlist(netlist_result.netlist, float(value))
    elif config.target_kind == "param":
        updated_netlist = _apply_param(netlist_result.netlist, config.target, float(value))
    elif config.target_kind == "component":
        updated_netlist = _apply_component(
            netlist_result.netlist, config.target, netlist_result.components, float(value)
        )
    else:
        raise ValueError(f"Type de cible de balayage inconnu : « {config.target_kind} ».")

    validate_netlist_safety(updated_netlist)
    return NetlistResult(
        netlist=updated_netlist,
        nets={k: list(v) for k, v in netlist_result.nets.items()},
        components=dict(netlist_result.components),
        errors=list(netlist_result.errors),
        warnings=list(netlist_result.warnings),
    )


def _sweep_error_result(
    config: StepSweepConfig,
    message: str,
    warnings: list[Diagnostic],
    *,
    code: Literal["SIMULATION_FAILED", "SIMULATION_TIMEOUT"] = "SIMULATION_FAILED",
    steps: list[StepRunResult] | None = None,
    params: dict[str, str | float | int] | None = None,
) -> StepSweepResult:
    """Build a failed `StepSweepResult` with a single French `Diagnostic`."""
    return StepSweepResult(
        target_kind=config.target_kind,
        target=config.target,
        unit=config.unit,
        values=[float(v) for v in config.values if _is_finite_number(v)],
        steps=steps or [],
        errors=[Diagnostic(code=code, message=message, params=params or {})],
        warnings=list(warnings),
    )


def run_parameter_sweep(
    netlist_result: NetlistResult,
    analysis: Analysis,
    config: StepSweepConfig,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    ngspice_path: Path | None = None,
    max_points: int | None = None,
    max_raw_bytes: int | None = None,
    cancel_event: threading.Event | None = None,
    max_workers: int | None = None,
    on_progress: ProgressCallback | None = None,
) -> StepSweepResult:
    """Execute a parametric sweep across `config.values`, returning ordered `StepRunResult`s."""
    warnings = list(netlist_result.warnings)

    if netlist_result.errors:
        return StepSweepResult(
            target_kind=config.target_kind,
            target=config.target,
            unit=config.unit,
            values=list(config.values),
            steps=[],
            errors=list(netlist_result.errors),
            warnings=warnings,
        )

    if not netlist_result.netlist.strip():
        return _sweep_error_result(
            config,
            "La netlist SPICE est vide.",
            warnings,
            params={"variant": "empty_netlist"},
        )

    if not _is_positive_int(config.max_steps):
        return _sweep_error_result(
            config,
            "Le nombre maximal d'étapes du balayage doit être strictement positif.",
            warnings,
            params={"variant": "bad_max_steps"},
        )

    if not config.values:
        return _sweep_error_result(
            config,
            "La liste des valeurs du balayage paramétrique est vide.",
            warnings,
            params={"variant": "empty_sweep_values"},
        )

    if len(config.values) > config.max_steps:
        return _sweep_error_result(
            config,
            f"Le balayage paramétrique dépasse la limite de {config.max_steps} étapes "
            f"({len(config.values)}).",
            warnings,
            params={
                "variant": "too_many_steps",
                "count": len(config.values),
                "max_steps": config.max_steps,
            },
        )

    if any(not _is_finite_number(v) for v in config.values):
        return _sweep_error_result(
            config,
            "Toutes les valeurs du balayage paramétrique doivent être des nombres finis.",
            warnings,
            params={"variant": "non_finite_sweep_values"},
        )

    if config.target_kind not in ("component", "param", "temp"):
        return _sweep_error_result(
            config,
            f"Type de cible de balayage inconnu : « {config.target_kind} ».",
            warnings,
            params={
                "variant": "unknown_sweep_target_kind",
                "target_kind": str(config.target_kind),
            },
        )

    if config.target_kind in ("component", "param") and not config.target.strip():
        return _sweep_error_result(
            config,
            "La cible du balayage paramétrique est vide.",
            warnings,
            params={"variant": "empty_sweep_target"},
        )

    if not _is_positive_finite(timeout):
        return _sweep_error_result(
            config,
            "Le délai maximal de simulation doit être strictement positif.",
            warnings,
            params={"variant": "bad_timeout"},
        )

    if max_points is not None and not _is_positive_int(max_points):
        return _sweep_error_result(
            config,
            "Le nombre maximal de points de mesure doit être strictement positif.",
            warnings,
            params={"variant": "bad_max_points"},
        )

    if max_raw_bytes is not None and not _is_positive_int(max_raw_bytes):
        return _sweep_error_result(
            config,
            "La taille maximale du fichier de résultats doit être strictement positive.",
            warnings,
            params={"variant": "bad_max_raw_bytes"},
        )

    step_count = max(1, len(config.values))
    effective_total_raw_bytes: int | None = None
    available_ram_bytes: int | None = None
    if max_raw_bytes is None:
        effective_total_raw_bytes, available_ram_bytes = resolve_max_raw_bytes(None)
        per_step_max_raw_bytes = max(1, effective_total_raw_bytes // step_count)
    else:
        per_step_max_raw_bytes = max_raw_bytes

    if max_workers is not None and not _is_positive_int(max_workers):
        return _sweep_error_result(
            config,
            "Le nombre maximal de tâches parallèles doit être strictement positif.",
            warnings,
            params={"variant": "bad_max_workers"},
        )

    if cancel_event is not None and cancel_event.is_set():
        return _sweep_error_result(
            config,
            "La simulation a été annulée.",
            warnings,
            params={"variant": "cancelled"},
        )

    step_netlists: list[NetlistResult] = []
    for val in config.values:
        try:
            step_netlists.append(apply_step_value_to_netlist(netlist_result, config, float(val)))
        except UnsafeNetlistError as exc:
            return _sweep_error_result(
                config,
                exc.user_message,
                warnings,
                params={"variant": "unsafe_netlist", "detail": exc.user_message},
            )
        except ValueError as exc:
            return _sweep_error_result(
                config,
                str(exc),
                warnings,
                params={"variant": "invalid_sweep_config", "detail": str(exc)},
            )

    values_list = [float(v) for v in config.values]
    if max_raw_bytes is None and effective_total_raw_bytes is not None:
        step_est = estimate_rawfile_bytes(analysis, _estimate_saved_vector_count(netlist_result))
        if step_est is not None:
            total_est = min(MAX_ESTIMATED_BYTES, step_est * step_count)
            if total_est > effective_total_raw_bytes:
                return StepSweepResult(
                    target_kind=config.target_kind,
                    target=config.target,
                    unit=config.unit,
                    values=values_list,
                    steps=[],
                    errors=[
                        build_raw_too_large_diagnostic(
                            total_est,
                            effective_total_raw_bytes,
                            available_ram_bytes,
                            estimated=True,
                            step_count=step_count,
                        )
                    ],
                    warnings=warnings,
                )

    deadline = time.monotonic() + float(timeout)
    cancelled = False
    timed_out = False
    stop_on_error = threading.Event()
    total_steps = len(step_netlists)
    is_parallel = max_workers is not None and max_workers > 1 and total_steps > 1
    progress_lock = threading.Lock()
    step_fractions = [0.0] * total_steps
    completed_steps = 0

    def _emit_progress(progress: SimulationProgress) -> None:
        if (
            on_progress is None
            or stop_on_error.is_set()
            or (cancel_event is not None and cancel_event.is_set())
        ):
            return
        with contextlib.suppress(Exception):
            on_progress(progress)

    def _run_one(step_index: int, val: float, step_netlist: NetlistResult) -> StepRunResult | None:
        nonlocal cancelled, timed_out, completed_steps
        if cancel_event is not None and cancel_event.is_set():
            cancelled = True
            return None
        if stop_on_error.is_set():
            return None
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            timed_out = True
            return None

        if on_progress is not None and not is_parallel:
            _emit_progress(
                SimulationProgress(
                    fraction=step_index / total_steps,
                    step=step_index + 1,
                    step_count=total_steps,
                )
            )

        step_on_progress: ProgressCallback | None = None
        if on_progress is not None:
            if not is_parallel:

                def _on_seq_progress(p: SimulationProgress) -> None:
                    inner_frac = p.fraction if p.fraction is not None else 0.0
                    overall = max(0.0, min(1.0, (step_index + inner_frac) / total_steps))
                    _emit_progress(
                        SimulationProgress(
                            fraction=overall,
                            value=p.value,
                            target=p.target,
                            unit=p.unit,
                            step=step_index + 1,
                            step_count=total_steps,
                        )
                    )

                step_on_progress = _on_seq_progress
            else:

                def _on_par_progress(p: SimulationProgress) -> None:
                    with progress_lock:
                        if p.fraction is not None:
                            step_fractions[step_index] = max(0.0, min(1.0, p.fraction))
                        overall = max(0.0, min(1.0, sum(step_fractions) / total_steps))
                        current_step = min(total_steps, completed_steps + 1)
                        _emit_progress(
                            SimulationProgress(
                                fraction=overall,
                                step=current_step,
                                step_count=total_steps,
                            )
                        )

                step_on_progress = _on_par_progress

        sim_result = run_simulation(
            step_netlist,
            analysis,
            timeout=remaining,
            ngspice_path=ngspice_path,
            max_points=max_points,
            max_raw_bytes=per_step_max_raw_bytes,
            cancel_event=cancel_event,
            on_progress=step_on_progress,
        )
        if max_raw_bytes is None and effective_total_raw_bytes is not None and sim_result.errors:
            updated_errors: list[Diagnostic] = []
            replaced = False
            for err in sim_result.errors:
                if (
                    err.code == "SIMULATION_FAILED"
                    and err.params.get("variant") == "raw_too_large"
                    and isinstance(err.params.get("bytes"), (int, float))
                ):
                    raw_size = int(err.params["bytes"])
                    updated_errors.append(
                        build_raw_too_large_diagnostic(
                            min(MAX_ESTIMATED_BYTES, raw_size * step_count),
                            effective_total_raw_bytes,
                            available_ram_bytes,
                            estimated=False,
                            step_count=step_count,
                        )
                    )
                    replaced = True
                else:
                    updated_errors.append(err)
            if replaced:
                sim_result = sim_result.model_copy(update={"errors": updated_errors})
        if sim_result.errors:
            if any(err.code == "SIMULATION_TIMEOUT" for err in sim_result.errors):
                timed_out = True
            stop_on_error.set()
        elif on_progress is not None:
            with progress_lock:
                step_fractions[step_index] = 1.0
                completed_steps += 1
                overall = max(0.0, min(1.0, sum(step_fractions) / total_steps))
                _emit_progress(
                    SimulationProgress(
                        fraction=overall,
                        step=min(total_steps, completed_steps),
                        step_count=total_steps,
                    )
                )
        return StepRunResult(step_index=step_index, value=val, result=sim_result)

    steps: list[StepRunResult] = []
    if is_parallel:
        assert max_workers is not None
        worker_count = min(max_workers, len(step_netlists))
        with ThreadPoolExecutor(max_workers=worker_count) as executor:
            futures = [
                executor.submit(_run_one, idx, val, step_nl)
                for idx, (val, step_nl) in enumerate(zip(values_list, step_netlists, strict=True))
            ]
            for future in as_completed(futures):
                try:
                    item = future.result()
                except CancelledError:
                    continue
                if item is not None:
                    steps.append(item)
                    if item.result.errors:
                        stop_on_error.set()
                        for pending in futures:
                            pending.cancel()
        steps.sort(key=lambda s: s.step_index)
    else:
        for idx, (val, step_nl) in enumerate(zip(values_list, step_netlists, strict=True)):
            item = _run_one(idx, val, step_nl)
            if item is None:
                break
            steps.append(item)
            if item.result.errors:
                break

    if cancel_event is not None and cancel_event.is_set():
        cancelled = True

    sweep_errors: list[Diagnostic] = []
    if cancelled:
        sweep_errors.append(
            Diagnostic(
                code="SIMULATION_FAILED",
                message="La simulation a été annulée.",
                params={"variant": "cancelled"},
            )
        )
    elif timed_out:
        sweep_errors.append(
            Diagnostic(
                code="SIMULATION_TIMEOUT",
                message="Le délai maximal du balayage paramétrique a été dépassé.",
                params={"variant": "sweep_timeout", "timeout": timeout},
            )
        )

    return StepSweepResult(
        target_kind=config.target_kind,
        target=config.target,
        unit=config.unit,
        values=values_list,
        steps=steps,
        errors=sweep_errors,
        warnings=warnings,
    )
