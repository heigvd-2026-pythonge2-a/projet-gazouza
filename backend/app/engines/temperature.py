"""Temperature sweep (``.dc temp``) preparation, parsing, and execution."""

import math
import re
import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path

from app.engines.memory import (
    build_raw_too_large_diagnostic,
    estimate_temp_sweep_rawfile_bytes,
    resolve_max_raw_bytes,
)
from app.engines.parser import (
    RawParseError,
    RawPlot,
    _build_traces,
    _find_raw_data_section_bytes,
    parse_raw_ascii,
    parse_raw_binary,
)
from app.engines.runner import (
    _ALWAYS_SENSED_PREFIXES,
    _ANALYSIS_DIRECTIVES,
    DEFAULT_TIMEOUT_SECONDS,
    MAX_NETLIST_BYTES,
    ProgressCallback,
    UnsafeNetlistError,
    _allocate_unique_name,
    _collect_existing_identifiers,
    _collect_save_tokens,
    _estimate_saved_vector_count,
    _extract_error_summary,
    _format_save_lines,
    _format_spice_number,
    _is_finite_number,
    _is_positive_finite,
    _is_positive_int,
    _match_ngspice_diagnostic,
    _parse_body_blocks,
    _rewrite_ac_sense_block,
    _run_raw_ngspice_job,
    _validate_netlist_and_components_safety,
    validate_netlist_safety,
)
from app.models import Axis, Diagnostic, NetlistResult, SimulationProgress, SimulationResult
from app.models.netlist import DiagnosticCode

_ABSOLUTE_ZERO_C: float = -273.15
_TEMP_AXIS_COLUMNS: tuple[str, ...] = ("temp-sweep", "temp", "v(temp-sweep)")


@dataclass(frozen=True, slots=True)
class TempSweepConfig:
    """Configuration for a SPICE temperature sweep (``.dc temp``)."""

    start_temp: float
    stop_temp: float
    step_temp: float


def _error_result(
    code: DiagnosticCode,
    message: str,
    warnings: list[Diagnostic],
    *,
    params: dict[str, str | float | int] | None = None,
) -> SimulationResult:
    """Build a failed DC SimulationResult preserving any netlist warnings."""
    return SimulationResult(
        analysis="dc",
        errors=[Diagnostic(code=code, message=message, params=params or {})],
        warnings=list(warnings),
    )


def _validate_temp_sweep_config(config: TempSweepConfig) -> str | None:
    """Validate temperature sweep bounds and return a French error message if invalid."""
    if not _is_finite_number(config.start_temp) or config.start_temp <= _ABSOLUTE_ZERO_C:
        return "La température de départ doit être supérieure au zéro absolu (-273,15 °C)."
    if not _is_finite_number(config.stop_temp) or config.stop_temp <= _ABSOLUTE_ZERO_C:
        return "La température de fin doit être supérieure au zéro absolu (-273,15 °C)."
    if config.start_temp == config.stop_temp:
        return "Les températures de départ et de fin doivent être différentes."
    if not _is_positive_finite(config.step_temp):
        return "Le pas de température doit être un nombre positif non nul."
    return None


def _build_component_lookup(components: Mapping[str, str]) -> dict[str, str]:
    """Map lowercased SPICE component names to their canonical names."""
    lookup: dict[str, str] = {}
    for spice_name in components:
        key = spice_name.strip().lower()
        if key and key not in lookup:
            lookup[key] = spice_name
    return lookup


def _prepare_temp_sweep_netlist_for_execution(
    netlist_result: NetlistResult,
    config: TempSweepConfig,
) -> tuple[str, dict[str, str], dict[str, str]]:
    """Prepare a ``.dc temp`` netlist and return ``(prepared, current_aliases, node_aliases)``."""
    config_error = _validate_temp_sweep_config(config)
    if config_error is not None:
        raise ValueError(config_error)

    if not netlist_result.netlist.strip():
        raise ValueError("La netlist SPICE est vide.")

    _validate_netlist_and_components_safety(netlist_result)

    normalized = netlist_result.netlist.replace("\r\n", "\n").replace("\r", "\n")
    raw_lines = normalized.splitlines()
    blocks = _parse_body_blocks(raw_lines)

    needs_sense_lookup = any(
        name.strip().lower().startswith(_ALWAYS_SENSED_PREFIXES)
        for name in netlist_result.components
    )
    used_nodes_lower: set[str] = set()
    used_components_lower: set[str] = set()
    component_lookup: dict[str, str] = {}
    if needs_sense_lookup:
        used_nodes_lower, used_components_lower = _collect_existing_identifiers(
            blocks, netlist_result
        )
        component_lookup = _build_component_lookup(netlist_result.components)

    # Preserve line 0 intact because SPICE treats the first line as the circuit title.
    body_lines: list[str] = [raw_lines[0]]
    subckt_depth = 0
    current_aliases: dict[str, str] = {}
    node_aliases: dict[str, str] = {}
    instrumented_lower: set[str] = set()
    present_components_lower: set[str] = set()

    for block in blocks:
        if not block.tokens:
            body_lines.extend(block.lines)
            continue

        block_lines = block.lines
        tokens = block.tokens
        base_token = tokens[0].lower().split(";", 1)[0]

        if base_token == ".subckt":
            subckt_depth += 1
            body_lines.extend(block_lines)
            continue

        if base_token == ".ends":
            subckt_depth = max(0, subckt_depth - 1)
            body_lines.extend(block_lines)
            continue

        if subckt_depth > 0:
            body_lines.extend(block_lines)
            continue

        if base_token in _ANALYSIS_DIRECTIVES or base_token in {".save", ".end"}:
            continue

        if base_token.startswith("."):
            body_lines.extend(block_lines)
            continue

        present_components_lower.add(base_token)

        if needs_sense_lookup and len(tokens) >= 3:
            spice_name = component_lookup.get(tokens[0].strip().lower())
            if spice_name is not None:
                comp_lower = spice_name.strip().lower()
                if comp_lower.startswith(_ALWAYS_SENSED_PREFIXES) and (
                    comp_lower not in instrumented_lower
                ):
                    instrumented_lower.add(comp_lower)
                    safe_suffix = re.sub(r"[^a-z0-9_]", "_", comp_lower)
                    sense_node = _allocate_unique_name(
                        f"__psice_sense_{safe_suffix}", used_nodes_lower
                    )
                    sense_source = _allocate_unique_name(
                        f"V__psice_sense_{safe_suffix}", used_components_lower
                    )
                    current_aliases[sense_source.lower()] = spice_name
                    if tokens[1] != "0":
                        node_aliases[sense_node.lower()] = tokens[1]
                    sense_line = f"{sense_source} {tokens[1]} {sense_node} DC 0"
                    rewritten_lines = _rewrite_ac_sense_block(block_lines, tokens, sense_node)
                    body_lines.append(sense_line)
                    body_lines.extend(rewritten_lines)
                    continue

        body_lines.extend(block_lines)

    while len(body_lines) > 1 and not body_lines[-1].strip():
        body_lines.pop()

    signed_step = -config.step_temp if config.start_temp > config.stop_temp else config.step_temp
    directive = (
        f".dc temp {_format_spice_number(float(config.start_temp))} "
        f"{_format_spice_number(float(config.stop_temp))} "
        f"{_format_spice_number(float(signed_step))}"
    )
    body_lines.append(directive)

    save_tokens = _collect_save_tokens(
        netlist_result.components,
        set(),
        nets=netlist_result.nets,
        is_ac=False,
        current_aliases=current_aliases,
        present_components_lower=present_components_lower,
    )
    body_lines.extend(_format_save_lines(save_tokens))
    body_lines.append(".end")

    prepared = "\n".join(body_lines) + "\n"
    validate_netlist_safety(prepared)
    return prepared, current_aliases, node_aliases


def prepare_temp_sweep_netlist(netlist_result: NetlistResult, config: TempSweepConfig) -> str:
    """Prepare a SPICE netlist for a ``.dc temp`` temperature sweep."""
    prepared, _, _ = _prepare_temp_sweep_netlist_for_execution(netlist_result, config)
    return prepared


def _map_temp_plot_to_result(
    plot: RawPlot,
    netlist_result: NetlistResult,
    *,
    current_aliases: Mapping[str, str] | None = None,
) -> SimulationResult:
    """Map a parsed ngspice RawPlot from ``.dc temp`` into a SimulationResult."""
    warnings = list(netlist_result.warnings)

    if plot.num_points == 0:
        return _error_result(
            "SIMULATION_FAILED",
            "La simulation ngspice n'a produit aucun point.",
            warnings,
        )

    if "complex" in plot.flags:
        return _error_result(
            "SIMULATION_FAILED",
            "Les valeurs complexes ne sont pas prises en charge pour un balayage en température.",
            warnings,
        )

    columns_by_lower = {var.name.lower(): plot.columns[var.name] for var in plot.variables}
    plotname_lower = plot.plotname.lower()
    if (
        "time" in columns_by_lower
        or "frequency" in columns_by_lower
        or any(
            marker in plotname_lower for marker in ("operating point", "transient", "ac analysis")
        )
    ):
        return _error_result(
            "SIMULATION_FAILED",
            "La sortie ngspice ne correspond pas à un balayage en température.",
            warnings,
            params={"variant": "temp_invalid_plot"},
        )

    temp_values: list[float] | None = None
    for candidate in _TEMP_AXIS_COLUMNS:
        if candidate in columns_by_lower:
            temp_values = columns_by_lower[candidate]
            break

    if temp_values is None:
        return _error_result(
            "SIMULATION_FAILED",
            "L'axe de température ('temp-sweep') est absent des résultats ngspice.",
            warnings,
            params={"variant": "temp_missing_axis"},
        )

    axis = Axis.model_construct(name="temp", unit="°C", values=temp_values)
    traces = _build_traces(
        plot,
        netlist_result,
        include_imag=False,
        current_aliases=current_aliases,
    )

    has_expected_targets = any(net != "0" for net in netlist_result.nets) or bool(
        netlist_result.components
    )
    if has_expected_targets and not traces:
        return _error_result(
            "SIMULATION_FAILED",
            "Aucune grandeur électrique attendue n'a été trouvée dans la sortie ngspice.",
            warnings,
            params={"variant": "no_traces"},
        )

    return SimulationResult.model_construct(
        analysis="dc",
        axis=axis,
        traces=traces,
        errors=[],
        warnings=warnings,
    )


def parse_temp_sweep_output(
    raw_output: str | bytes,
    netlist_result: NetlistResult,
    config: TempSweepConfig,
    *,
    max_points: int | None = None,
    current_aliases: Mapping[str, str] | None = None,
) -> SimulationResult:
    """Parse raw SPICE3 ASCII or binary output from a ``.dc temp`` sweep."""
    del config  # Reserved for caller symmetry and future sweep metadata checks.
    warnings = list(netlist_result.warnings)

    if netlist_result.errors:
        return SimulationResult(
            analysis="dc",
            errors=list(netlist_result.errors),
            warnings=warnings,
        )

    try:
        if isinstance(raw_output, bytes):
            section, _ = _find_raw_data_section_bytes(raw_output)
            if section == b"binary:":
                plot = parse_raw_binary(raw_output, max_points=max_points)
            else:
                plot = parse_raw_ascii(
                    raw_output.decode("utf-8", errors="replace"),
                    max_points=max_points,
                )
        else:
            plot = parse_raw_ascii(raw_output, max_points=max_points)
    except RawParseError as exc:
        return _error_result(
            "SIMULATION_FAILED",
            exc.user_message,
            warnings,
            params={"variant": "raw_parse_error", "detail": exc.user_message},
        )

    return _map_temp_plot_to_result(
        plot,
        netlist_result,
        current_aliases=current_aliases,
    )


def _build_temp_sweep_progress(
    config: TempSweepConfig,
    value: float,
) -> SimulationProgress | None:
    """Convert a raw ngspice ``Reference value`` into a ``SimulationProgress`` for ``.dc temp``."""
    if not math.isfinite(value):
        return None
    span = config.stop_temp - config.start_temp
    fraction = max(0.0, min(1.0, (value - config.start_temp) / span)) if span != 0 else 1.0
    return SimulationProgress(
        fraction=fraction,
        value=value,
        target=config.stop_temp,
        unit="°C",
    )


def run_temperature_sweep(
    netlist_result: NetlistResult,
    config: TempSweepConfig,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    ngspice_path: Path | None = None,
    max_points: int | None = None,
    max_raw_bytes: int | None = None,
    cancel_event: threading.Event | None = None,
    on_progress: ProgressCallback | None = None,
) -> SimulationResult:
    """Execute a ``.dc temp`` temperature sweep with ngspice in a temporary directory."""
    warnings = list(netlist_result.warnings)

    if netlist_result.errors:
        return SimulationResult(
            analysis="dc",
            errors=list(netlist_result.errors),
            warnings=warnings,
        )

    if not netlist_result.netlist.strip():
        return _error_result(
            "SIMULATION_FAILED",
            "La netlist SPICE est vide.",
            warnings,
            params={"variant": "empty_netlist"},
        )

    if not _is_positive_finite(timeout):
        return _error_result(
            "SIMULATION_FAILED",
            "Le délai maximal de simulation doit être strictement positif.",
            warnings,
            params={"variant": "bad_timeout"},
        )

    if max_points is not None and not _is_positive_int(max_points):
        return _error_result(
            "SIMULATION_FAILED",
            "Le nombre maximal de points de mesure doit être strictement positif.",
            warnings,
            params={"variant": "bad_max_points"},
        )

    if max_raw_bytes is not None and not _is_positive_int(max_raw_bytes):
        return _error_result(
            "SIMULATION_FAILED",
            "La taille maximale du fichier de résultats doit être strictement positive.",
            warnings,
            params={"variant": "bad_max_raw_bytes"},
        )

    effective_max_raw_bytes, available_ram_bytes = resolve_max_raw_bytes(max_raw_bytes)

    config_error = _validate_temp_sweep_config(config)
    if config_error is not None:
        return _error_result(
            "SIMULATION_FAILED",
            config_error,
            warnings,
            params={"variant": "invalid_temp_config", "detail": config_error},
        )

    if cancel_event is not None and cancel_event.is_set():
        return _error_result(
            "SIMULATION_FAILED",
            "La simulation a été annulée.",
            warnings,
            params={"variant": "cancelled"},
        )

    netlist_bytes = len(netlist_result.netlist.encode("utf-8"))
    if netlist_bytes > MAX_NETLIST_BYTES:
        return _error_result(
            "SIMULATION_FAILED",
            f"La netlist SPICE dépasse la taille maximale autorisée "
            f"({netlist_bytes} > {MAX_NETLIST_BYTES} octets).",
            warnings,
            params={
                "variant": "netlist_too_large",
                "bytes": netlist_bytes,
                "max_bytes": MAX_NETLIST_BYTES,
            },
        )

    try:
        prepared_netlist, current_aliases, node_aliases = _prepare_temp_sweep_netlist_for_execution(
            netlist_result, config
        )
    except UnsafeNetlistError as exc:
        return _error_result(
            "SIMULATION_FAILED",
            exc.user_message,
            warnings,
            params={"variant": "unsafe_netlist", "detail": exc.user_message},
        )

    if max_raw_bytes is None:
        estimated_bytes = estimate_temp_sweep_rawfile_bytes(
            config.start_temp,
            config.stop_temp,
            config.step_temp,
            _estimate_saved_vector_count(netlist_result),
        )
        if estimated_bytes is not None and estimated_bytes > effective_max_raw_bytes:
            return SimulationResult(
                analysis="dc",
                errors=[
                    build_raw_too_large_diagnostic(
                        estimated_bytes,
                        effective_max_raw_bytes,
                        available_ram_bytes,
                        estimated=True,
                    )
                ],
                warnings=warnings,
            )

    on_stdout_progress: Callable[[float], None] | None = None
    if on_progress is not None:

        def _on_reference_value(value: float) -> None:
            progress = _build_temp_sweep_progress(config, value)
            if progress is not None:
                on_progress(progress)

        on_stdout_progress = _on_reference_value

    raw_bytes, job_errors, stdout_text, stderr_text = _run_raw_ngspice_job(
        prepared_netlist,
        netlist_result,
        timeout=timeout,
        ngspice_path=ngspice_path,
        max_raw_bytes=effective_max_raw_bytes,
        cancel_event=cancel_event,
        node_aliases=node_aliases or None,
        on_stdout_progress=on_stdout_progress,
        available_ram_bytes=available_ram_bytes,
    )
    if job_errors or raw_bytes is None:
        return SimulationResult(
            analysis="dc",
            errors=job_errors
            or [
                Diagnostic(
                    code="SIMULATION_FAILED",
                    message="La simulation ngspice a échoué sans produire de résultats.",
                    params={"variant": "no_raw_file"},
                )
            ],
            warnings=warnings,
        )

    parsed = parse_temp_sweep_output(
        raw_bytes,
        netlist_result,
        config,
        max_points=max_points,
        current_aliases=current_aliases or None,
    )
    if parsed.errors:
        diagnostic = _match_ngspice_diagnostic(
            stdout_text,
            stderr_text,
            netlist_result,
            node_aliases=node_aliases or None,
        )
        if diagnostic is not None:
            return SimulationResult(
                analysis="dc",
                errors=[diagnostic],
                warnings=warnings,
            )
        summary = _extract_error_summary(stderr_text, stdout_text)
        if summary:
            return _error_result(
                "SIMULATION_FAILED",
                f"{parsed.errors[0].message} : {summary}",
                warnings,
                params={**parsed.errors[0].params, "summary": summary},
            )

    return parsed
