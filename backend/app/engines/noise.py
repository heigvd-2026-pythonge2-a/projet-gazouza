"""SPICE small-signal noise analysis (``.noise``) preparation, execution, and parsing."""

import math
import re
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from app.engines.memory import (
    build_raw_too_large_diagnostic,
    estimate_noise_rawfile_bytes,
    resolve_max_raw_bytes,
)
from app.engines.parser import RawParseError, RawPlot, parse_raw_all, resolve_source_name
from app.engines.runner import (
    _ANALYSIS_DIRECTIVES,
    DEFAULT_TIMEOUT_SECONDS,
    MAX_NETLIST_BYTES,
    ProgressCallback,
    UnsafeNetlistError,
    _extract_error_summary,
    _format_spice_number,
    _is_finite_number,
    _is_positive_finite,
    _is_positive_int,
    _match_ngspice_diagnostic,
    _parse_body_blocks,
    _run_raw_ngspice_job,
    _unfold_block_tokens,
    _validate_netlist_and_components_safety,
    apply_temperature_to_netlist,
    validate_netlist_safety,
)
from app.models import Axis, Diagnostic, NetlistResult, SimulationProgress

_VALID_VARIATIONS: frozenset[str] = frozenset({"dec", "oct", "lin"})
_UNSAFE_IDENTIFIER_RE = re.compile(r"[\s\x00-\x1f\x7f;()]")


@dataclass(frozen=True, slots=True)
class NoiseAnalysisConfig:
    """Configuration for a SPICE small-signal noise analysis (``.noise``)."""

    output_node: str
    input_source_id: str
    start_frequency: float
    stop_frequency: float
    points_per_decade: int = 20
    variation: Literal["dec", "oct", "lin"] = "dec"
    output_ref_node: str | None = None
    temperature: float | None = None


@dataclass(frozen=True, slots=True)
class NoiseResult:
    """Parsed output and diagnostics from a SPICE ``.noise`` simulation."""

    axis: Axis | None = None
    onoise_spectrum: list[float] = field(default_factory=list)
    inoise_spectrum: list[float] = field(default_factory=list)
    onoise_unit: str = "V/√Hz"
    inoise_unit: str = "V/√Hz"
    onoise_total: float | None = None
    inoise_total: float | None = None
    inoise_total_unit: str = "V"
    errors: list[Diagnostic] = field(default_factory=list)
    warnings: list[Diagnostic] = field(default_factory=list)


def _noise_error_result(
    message: str,
    warnings: list[Diagnostic],
    *,
    code: Literal["SIMULATION_FAILED", "SIMULATION_TIMEOUT"] = "SIMULATION_FAILED",
    params: dict[str, str | float | int] | None = None,
) -> NoiseResult:
    """Build a failed ``NoiseResult`` preserving any netlist warnings."""
    return NoiseResult(
        errors=[Diagnostic(code=code, message=message, params=params or {})],
        warnings=list(warnings),
    )


def _validate_node_identifier(node: str, *, role: str) -> None:
    """Reject empty or unsafe SPICE node identifiers."""
    if not node or _UNSAFE_IDENTIFIER_RE.search(node):
        raise UnsafeNetlistError(
            f"Unsafe SPICE {role} node name: {node!r}.",
            user_message=(
                f"Le nom du nœud {role} SPICE contient des caractères interdits "
                "pour des raisons de sécurité."
            ),
        )


def _validate_noise_config(
    netlist_result: NetlistResult,
    config: NoiseAnalysisConfig,
) -> str:
    """Validate ``config`` against ``netlist_result`` and return the resolved SPICE source."""
    if not _is_positive_finite(config.start_frequency):
        raise ValueError(
            "La fréquence de départ de l'analyse de bruit doit être strictement positive."
        )
    if (
        not _is_positive_finite(config.stop_frequency)
        or config.stop_frequency <= config.start_frequency
    ):
        raise ValueError(
            "La fréquence d'arrêt de l'analyse de bruit doit être strictement supérieure "
            "à la fréquence de départ."
        )
    if not _is_positive_int(config.points_per_decade):
        raise ValueError(
            "Le nombre de points par décade de l'analyse de bruit doit être "
            "un entier strictement positif."
        )
    if config.variation not in _VALID_VARIATIONS:
        raise ValueError(
            "Le type de balayage de l'analyse de bruit doit être « dec », « oct » ou « lin »."
        )
    if config.temperature is not None and (
        not _is_finite_number(config.temperature) or config.temperature <= -273.15
    ):
        raise ValueError(
            "La température de simulation doit être supérieure au zéro absolu (-273,15 °C)."
        )

    _validate_node_identifier(config.output_node, role="de sortie")
    if config.output_node == "0":
        raise ValueError("Le nœud de sortie de l'analyse de bruit ne peut pas être la masse (0).")
    if config.output_node not in netlist_result.nets:
        raise ValueError(
            f"Le nœud de sortie « {config.output_node} » est introuvable dans la netlist."
        )

    if config.output_ref_node is not None:
        _validate_node_identifier(config.output_ref_node, role="de référence")
        if config.output_ref_node == config.output_node:
            raise ValueError(
                "Le nœud de référence de l'analyse de bruit doit être différent du nœud de sortie."
            )
        if config.output_ref_node not in netlist_result.nets:
            raise ValueError(
                f"Le nœud de référence « {config.output_ref_node} » "
                "est introuvable dans la netlist."
            )

    input_source = resolve_source_name(config.input_source_id, netlist_result)
    if input_source is None:
        raise ValueError(
            f"La source d'entrée « {config.input_source_id} » de l'analyse de bruit "
            "est introuvable dans la netlist."
        )
    _validate_node_identifier(input_source, role="de source d'entrée")
    return input_source


def prepare_noise_netlist(
    netlist_result: NetlistResult,
    config: NoiseAnalysisConfig,
) -> str:
    """Prepare a SPICE netlist for ngspice ``.noise`` batch execution.

    Strips any existing top-level analysis directives and ``.end``, preserves the title line
    and ``.subckt``/``.ends`` blocks, optionally applies ``.temp``, and appends ``.noise``
    followed by ``.end`` without injecting ``.save`` (which breaks ``.noise`` in ngspice).
    """
    if not netlist_result.netlist.strip():
        raise ValueError("La netlist SPICE est vide.")

    _validate_netlist_and_components_safety(netlist_result)
    input_source = _validate_noise_config(netlist_result, config)

    normalized = netlist_result.netlist.replace("\r\n", "\n").replace("\r", "\n")
    raw_lines = normalized.splitlines()
    title_line = raw_lines[0]
    blocks = _parse_body_blocks(raw_lines)

    body_lines: list[str] = [title_line]
    subckt_depth = 0
    for block in blocks:
        tokens = block.tokens if block.tokens is not None else _unfold_block_tokens(block.lines)
        if not tokens:
            body_lines.extend(block.lines)
            continue
        base = tokens[0].lower().split(";", 1)[0]
        if base == ".subckt":
            subckt_depth += 1
            body_lines.extend(block.lines)
            continue
        if base == ".ends":
            subckt_depth = max(0, subckt_depth - 1)
            body_lines.extend(block.lines)
            continue
        if subckt_depth == 0 and (base in _ANALYSIS_DIRECTIVES or base == ".end"):
            continue
        body_lines.extend(block.lines)

    output_expr = (
        f"v({config.output_node},{config.output_ref_node})"
        if config.output_ref_node is not None
        else f"v({config.output_node})"
    )
    noise_directive = (
        f".noise {output_expr} {input_source} {config.variation} "
        f"{config.points_per_decade} "
        f"{_format_spice_number(float(config.start_frequency))} "
        f"{_format_spice_number(float(config.stop_frequency))}"
    )
    body_lines.append(noise_directive)
    body_lines.append(".end")

    prepared = "\n".join(body_lines) + "\n"
    if config.temperature is not None:
        prepared = apply_temperature_to_netlist(prepared, float(config.temperature))

    validate_netlist_safety(prepared)
    return prepared


def _extract_plot_column(
    plot: RawPlot,
    candidate_names: tuple[str, ...],
    *,
    var_type: str | None = None,
) -> tuple[str, str, list[float]] | None:
    """Return ``(var_name, var_type, values)`` for the first matching variable in ``plot``."""
    vars_by_lower = {var.name.lower(): var for var in plot.variables}
    for candidate in candidate_names:
        var = vars_by_lower.get(candidate.lower())
        if var is not None and var.name in plot.columns:
            return var.name, var.var_type, plot.columns[var.name]
    if var_type is not None:
        target_type = var_type.strip().lower()
        for var in plot.variables:
            if var.var_type.strip().lower() == target_type and var.name in plot.columns:
                return var.name, var.var_type, plot.columns[var.name]
    return None


def parse_noise_output(
    raw_output: str | bytes,
    netlist_result: NetlistResult,
    config: NoiseAnalysisConfig,
    *,
    max_points: int | None = None,
) -> NoiseResult:
    """Parse ngspice ``.noise`` rawfile output into a ``NoiseResult``."""
    warnings = list(netlist_result.warnings)
    try:
        plots = parse_raw_all(raw_output, max_points=max_points)
    except RawParseError as exc:
        return _noise_error_result(
            exc.user_message,
            warnings,
            params={"variant": "raw_parse_error", "detail": exc.user_message},
        )
    except ValueError as exc:
        return _noise_error_result(
            str(exc),
            warnings,
            params={"variant": "noise_parse_error", "detail": str(exc)},
        )

    if not plots:
        return _noise_error_result(
            "La sortie ngspice ne contient aucun tracé d'analyse de bruit.",
            warnings,
            params={"variant": "noise_no_plot"},
        )

    spectrum_plot = plots[0]
    freq_match = _extract_plot_column(spectrum_plot, ("frequency",), var_type="frequency")
    onoise_match = _extract_plot_column(
        spectrum_plot,
        ("onoise_spectrum", "v(onoise_spectrum)"),
    )
    inoise_match = _extract_plot_column(
        spectrum_plot,
        ("inoise_spectrum", "v(inoise_spectrum)", "i(inoise_spectrum)"),
    )

    if freq_match is None or onoise_match is None or inoise_match is None:
        return _noise_error_result(
            "Les vecteurs de densité spectrale de bruit attendus sont absents "
            "de la sortie ngspice.",
            warnings,
            params={"variant": "noise_missing_vectors"},
        )

    _, _, freq_values = freq_match
    _, _, onoise_values = onoise_match
    _, inoise_var_type, inoise_values = inoise_match

    input_source = resolve_source_name(config.input_source_id, netlist_result)
    input_is_current = input_source is not None and input_source.strip().upper().startswith("I")
    inoise_is_current = "current-density" in inoise_var_type.strip().lower() or input_is_current
    inoise_unit = "A/√Hz" if inoise_is_current else "V/√Hz"

    onoise_total: float | None = None
    inoise_total: float | None = None
    inoise_total_is_current = inoise_is_current

    if len(plots) >= 2:
        total_plot = plots[1]
        onoise_total_match = _extract_plot_column(
            total_plot,
            ("v(onoise_total)", "onoise_total"),
        )
        if onoise_total_match is not None and onoise_total_match[2]:
            onoise_total = float(onoise_total_match[2][0])

        inoise_total_match = _extract_plot_column(
            total_plot,
            ("v(inoise_total)", "i(inoise_total)", "inoise_total"),
        )
        if inoise_total_match is not None and inoise_total_match[2]:
            inoise_total_name, inoise_total_type, inoise_total_vals = inoise_total_match
            inoise_total = float(inoise_total_vals[0])
            if (
                inoise_total_name.lower() == "i(inoise_total)"
                or inoise_total_type.strip().lower() == "current"
            ):
                inoise_total_is_current = True

    inoise_total_unit = "A" if inoise_total_is_current else "V"

    return NoiseResult(
        axis=Axis(name="frequency", unit="Hz", values=list(freq_values)),
        onoise_spectrum=list(onoise_values),
        inoise_spectrum=list(inoise_values),
        onoise_unit="V/√Hz",
        inoise_unit=inoise_unit,
        onoise_total=onoise_total,
        inoise_total=inoise_total,
        inoise_total_unit=inoise_total_unit,
        errors=[],
        warnings=warnings,
    )


def _build_noise_progress(
    config: NoiseAnalysisConfig,
    value: float,
) -> SimulationProgress | None:
    """Convert a raw ngspice ``Reference value`` into a ``SimulationProgress`` for ``.noise``."""
    if not math.isfinite(value) or value <= 0:
        return None
    if config.variation == "lin":
        span = config.stop_frequency - config.start_frequency
        fraction = max(0.0, min(1.0, (value - config.start_frequency) / span)) if span > 0 else 1.0
    else:
        log_span = math.log(config.stop_frequency / config.start_frequency)
        fraction = (
            max(0.0, min(1.0, math.log(value / config.start_frequency) / log_span))
            if log_span > 0
            else 1.0
        )
    return SimulationProgress(
        fraction=fraction,
        value=value,
        target=config.stop_frequency,
        unit="Hz",
    )


def run_noise_analysis(
    netlist_result: NetlistResult,
    config: NoiseAnalysisConfig,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    ngspice_path: Path | None = None,
    max_points: int | None = None,
    max_raw_bytes: int | None = None,
    cancel_event: threading.Event | None = None,
    on_progress: ProgressCallback | None = None,
) -> NoiseResult:
    """Execute a SPICE ``.noise`` analysis with ngspice and return ``NoiseResult``."""
    warnings = list(netlist_result.warnings)

    if netlist_result.errors:
        return NoiseResult(errors=list(netlist_result.errors), warnings=warnings)

    if not netlist_result.netlist.strip():
        return _noise_error_result(
            "La netlist SPICE est vide.",
            warnings,
            params={"variant": "empty_netlist"},
        )

    if not _is_positive_finite(timeout):
        return _noise_error_result(
            "Le délai maximal de simulation doit être strictement positif.",
            warnings,
            params={"variant": "bad_timeout"},
        )

    if max_points is not None and not _is_positive_int(max_points):
        return _noise_error_result(
            "Le nombre maximal de points de mesure doit être strictement positif.",
            warnings,
            params={"variant": "bad_max_points"},
        )

    if max_raw_bytes is not None and not _is_positive_int(max_raw_bytes):
        return _noise_error_result(
            "La taille maximale du fichier de résultats doit être strictement positive.",
            warnings,
            params={"variant": "bad_max_raw_bytes"},
        )

    effective_max_raw_bytes, available_ram_bytes = resolve_max_raw_bytes(max_raw_bytes)

    if cancel_event is not None and cancel_event.is_set():
        return _noise_error_result(
            "La simulation a été annulée.",
            warnings,
            params={"variant": "cancelled"},
        )

    netlist_bytes = len(netlist_result.netlist.encode("utf-8"))
    if netlist_bytes > MAX_NETLIST_BYTES:
        return _noise_error_result(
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
        prepared_netlist = prepare_noise_netlist(netlist_result, config)
    except UnsafeNetlistError as exc:
        return _noise_error_result(
            exc.user_message,
            warnings,
            params={"variant": "unsafe_netlist", "detail": exc.user_message},
        )
    except ValueError as exc:
        return _noise_error_result(
            str(exc),
            warnings,
            params={"variant": "invalid_noise_config", "detail": str(exc)},
        )

    prepared_bytes = len(prepared_netlist.encode("utf-8"))
    if prepared_bytes > MAX_NETLIST_BYTES:
        return _noise_error_result(
            f"La netlist SPICE préparée dépasse la taille maximale autorisée "
            f"({prepared_bytes} > {MAX_NETLIST_BYTES} octets).",
            warnings,
            params={
                "variant": "netlist_too_large",
                "bytes": prepared_bytes,
                "max_bytes": MAX_NETLIST_BYTES,
            },
        )

    if max_raw_bytes is None:
        estimated_bytes = estimate_noise_rawfile_bytes(
            config.start_frequency,
            config.stop_frequency,
            config.points_per_decade,
            config.variation,
        )
        if estimated_bytes is not None and estimated_bytes > effective_max_raw_bytes:
            return NoiseResult(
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
            progress = _build_noise_progress(config, value)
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
        on_stdout_progress=on_stdout_progress,
        available_ram_bytes=available_ram_bytes,
    )
    if job_errors or raw_bytes is None:
        if job_errors:
            return NoiseResult(errors=job_errors, warnings=warnings)
        diag = _match_ngspice_diagnostic(stdout_text, stderr_text, netlist_result)
        if diag is not None:
            return NoiseResult(errors=[diag], warnings=warnings)
        summary = _extract_error_summary(stderr_text, stdout_text)
        message = (
            f"La simulation de bruit ngspice a échoué : {summary}"
            if summary
            else "La simulation de bruit ngspice a échoué sans produire de résultats."
        )
        noise_failed_params: dict[str, str | float | int] = (
            {"variant": "noise_failed", "summary": summary}
            if summary
            else {"variant": "noise_failed"}
        )
        return _noise_error_result(message, warnings, params=noise_failed_params)

    return parse_noise_output(
        raw_bytes,
        netlist_result,
        config,
        max_points=max_points,
    )
