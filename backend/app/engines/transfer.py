"""DC Transfer Function (``.tf``) simulation engine and rawfile parser."""

import math
import re
import threading
from dataclasses import dataclass, field
from pathlib import Path

from app.engines.parser import RawParseError, RawPlot, parse_raw_all, resolve_source_name
from app.engines.runner import (
    _ANALYSIS_DIRECTIVES,
    DEFAULT_TIMEOUT_SECONDS,
    MAX_NETLIST_BYTES,
    MAX_RAWFILE_BYTES,
    UnsafeNetlistError,
    _extract_error_summary,
    _format_spice_number,
    _is_positive_finite,
    _is_positive_int,
    _match_ngspice_diagnostic,
    _parse_body_blocks,
    _run_raw_ngspice_job,
    _validate_netlist_and_components_safety,
    validate_netlist_safety,
)
from app.models.netlist import Diagnostic, NetlistResult

_UNSAFE_IDENTIFIER_RE = re.compile(r"[\s\x00-\x1f\x7f;()]")


@dataclass(frozen=True, slots=True)
class TransferFunctionConfig:
    """Configuration for a DC small-signal transfer function (``.tf``) analysis."""

    input_source_id: str
    output_node: str | None = None
    output_ref_node: str | None = None
    output_source_id: str | None = None
    temperature: float | None = None


@dataclass(frozen=True, slots=True)
class TransferFunctionResult:
    """Result of a DC small-signal transfer function (``.tf``) simulation."""

    gain: float | None = None
    gain_unit: str = ""
    input_resistance: float | None = None
    output_resistance: float | None = None
    input_source: str | None = None
    output_expr: str | None = None
    errors: list[Diagnostic] = field(default_factory=list)
    warnings: list[Diagnostic] = field(default_factory=list)


def _validate_identifier(identifier: str, *, label: str) -> str:
    """Validate and return a SPICE identifier without whitespace, control chars, or ';()'."""
    if not identifier or _UNSAFE_IDENTIFIER_RE.search(identifier):
        raise ValueError(
            f"Le {label} SPICE {identifier!r} contient des caractères interdits ou est vide."
        )
    return identifier


def _resolve_tf_endpoints(
    netlist_result: NetlistResult,
    config: TransferFunctionConfig,
) -> tuple[str, str, bool, bool]:
    """Resolve and validate ``.tf`` output expression, input source, and I/O kinds.

    Returns ``(output_expr, input_source, is_voltage_out, is_voltage_in)``.
    """
    has_output_node = config.output_node is not None and bool(config.output_node.strip())
    has_output_source = config.output_source_id is not None and bool(
        config.output_source_id.strip()
    )
    if has_output_node == has_output_source:
        raise ValueError(
            "L'analyse de fonction de transfert (.tf) requiert exactement un nœud de sortie "
            "ou une source de tension de sortie."
        )

    if has_output_node:
        assert config.output_node is not None
        out_node = _validate_identifier(config.output_node, label="nœud de sortie")
        if out_node == "0":
            raise ValueError("Le nœud de sortie ne peut pas être la masse (0).")
        if out_node not in netlist_result.nets:
            raise ValueError(f"Le nœud de sortie « {out_node} » est introuvable dans la netlist.")

        if config.output_ref_node is not None and config.output_ref_node != "":
            ref_node = _validate_identifier(
                config.output_ref_node, label="nœud de référence de sortie"
            )
            if ref_node not in netlist_result.nets:
                raise ValueError(
                    f"Le nœud de référence « {ref_node} » est introuvable dans la netlist."
                )
            if ref_node == out_node:
                raise ValueError(
                    "Le nœud de référence de sortie doit être différent du nœud de sortie."
                )
            output_expr = f"v({out_node},{ref_node})"
        else:
            output_expr = f"v({out_node})"
        is_voltage_out = True
    else:
        assert config.output_source_id is not None
        out_source = resolve_source_name(config.output_source_id, netlist_result)
        if out_source is None:
            raise ValueError(
                f"La source de sortie « {config.output_source_id} » est introuvable "
                "dans la netlist."
            )
        out_source = _validate_identifier(out_source, label="nom de source de sortie")
        if not out_source.strip().upper().startswith("V"):
            raise ValueError(
                "La mesure d'un courant de sortie en analyse .tf requiert une source de tension."
            )
        output_expr = f"i({out_source})"
        is_voltage_out = False

    if not config.input_source_id or not config.input_source_id.strip():
        raise ValueError("La source d'entrée de l'analyse .tf est requise.")

    input_source = resolve_source_name(config.input_source_id, netlist_result)
    if input_source is None or not input_source.strip().upper().startswith(("V", "I")):
        raise ValueError(
            f"La source d'entrée « {config.input_source_id} » est introuvable dans la netlist "
            "ou n'est pas une source V/I."
        )
    input_source = _validate_identifier(input_source, label="nom de source d'entrée")
    is_voltage_in = input_source.strip().upper().startswith("V")
    return output_expr, input_source, is_voltage_out, is_voltage_in


def _gain_unit(is_voltage_out: bool, is_voltage_in: bool) -> str:
    """Return the physical unit string for the ``.tf`` transfer gain."""
    if is_voltage_out and is_voltage_in:
        return "V/V"
    if is_voltage_out and not is_voltage_in:
        return "Ω"
    if not is_voltage_out and is_voltage_in:
        return "S"
    return "A/A"


def prepare_tf_netlist(
    netlist_result: NetlistResult,
    config: TransferFunctionConfig,
) -> str:
    """Prepare a SPICE netlist for ngspice ``.tf`` batch execution.

    Validates safety and endpoints, strips existing top-level analysis directives and ``.end``
    while preserving the title line and ``.subckt``/``.ends`` blocks, optionally applies
    ``.temp``, and appends ``.tf <output_expr> <input_source>`` and ``.end`` without ``.save``.
    """
    if not netlist_result.netlist.strip():
        raise ValueError("La netlist SPICE est vide.")

    _validate_netlist_and_components_safety(netlist_result)
    output_expr, input_source, _, _ = _resolve_tf_endpoints(netlist_result, config)

    if config.temperature is not None and (
        isinstance(config.temperature, bool)
        or not isinstance(config.temperature, int | float)
        or not math.isfinite(config.temperature)
        or config.temperature <= -273.15
    ):
        raise ValueError(
            "La température de simulation doit être supérieure au zéro absolu (-273,15 °C)."
        )

    normalized = netlist_result.netlist.replace("\r\n", "\n").replace("\r", "\n")
    raw_lines = normalized.splitlines()
    if not raw_lines:
        raise ValueError("La netlist SPICE est vide.")

    title_line = raw_lines[0]
    blocks = _parse_body_blocks(raw_lines)

    body_lines: list[str] = [title_line]
    subckt_depth = 0
    for block in blocks:
        if not block.tokens:
            body_lines.extend(block.lines)
            continue
        base = block.tokens[0].lower().split(";", 1)[0]
        if base == ".subckt":
            subckt_depth += 1
            body_lines.extend(block.lines)
            continue
        if base == ".ends":
            subckt_depth = max(0, subckt_depth - 1)
            body_lines.extend(block.lines)
            continue
        if subckt_depth == 0 and (
            base in _ANALYSIS_DIRECTIVES
            or base == ".end"
            or (config.temperature is not None and base == ".temp")
        ):
            continue
        body_lines.extend(block.lines)

    if config.temperature is not None:
        body_lines.append(f".temp {_format_spice_number(float(config.temperature))}")

    body_lines.append(f".tf {output_expr} {input_source}")
    body_lines.append(".end")
    prepared = "\n".join(body_lines) + "\n"
    validate_netlist_safety(prepared)
    return prepared


def _select_tf_plot(plots: list[RawPlot]) -> RawPlot:
    """Select the Transfer Function plot from parsed rawfile plots."""
    for plot in plots:
        if "transfer function" in plot.plotname.lower():
            return plot
    if len(plots) == 1 and plots[0].num_points == 1:
        return plots[0]
    raise ValueError("Aucun tracé « Transfer Function » trouvé dans la sortie ngspice.")


def parse_tf_output(
    raw_output: str | bytes,
    netlist_result: NetlistResult,
    config: TransferFunctionConfig,
) -> TransferFunctionResult:
    """Parse an ngspice ``.tf`` rawfile into a :class:`TransferFunctionResult`."""
    warnings = list(netlist_result.warnings)
    try:
        output_expr, input_source, is_voltage_out, is_voltage_in = _resolve_tf_endpoints(
            netlist_result, config
        )
        plots = parse_raw_all(raw_output)
        plot = _select_tf_plot(plots)
        if plot.num_points != 1:
            raise ValueError(
                f"Le tracé « Transfer Function » doit contenir exactement 1 point "
                f"(reçu : {plot.num_points})."
            )

        gain: float | None = None
        input_resistance: float | None = None
        output_resistance: float | None = None

        for var in plot.variables:
            lowered = var.name.lower()
            values = plot.columns.get(var.name)
            if not values:
                continue
            val = float(values[0])
            if "transfer_function" in lowered:
                gain = val
            elif "input_impedance" in lowered:
                input_resistance = val
            elif "output_impedance" in lowered:
                output_resistance = val

        if gain is None:
            raise ValueError("La variable « transfer_function » est absente des résultats ngspice.")

        return TransferFunctionResult(
            gain=gain,
            gain_unit=_gain_unit(is_voltage_out, is_voltage_in),
            input_resistance=input_resistance,
            output_resistance=output_resistance,
            input_source=input_source,
            output_expr=output_expr,
            warnings=warnings,
        )
    except RawParseError as exc:
        return TransferFunctionResult(
            errors=[Diagnostic(code="SIMULATION_FAILED", message=exc.user_message)],
            warnings=warnings,
        )
    except ValueError as exc:
        return TransferFunctionResult(
            errors=[Diagnostic(code="SIMULATION_FAILED", message=str(exc))],
            warnings=warnings,
        )


def run_transfer_function(
    netlist_result: NetlistResult,
    config: TransferFunctionConfig,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    ngspice_path: Path | None = None,
    max_raw_bytes: int = MAX_RAWFILE_BYTES,
    cancel_event: threading.Event | None = None,
) -> TransferFunctionResult:
    """Run a DC small-signal transfer function (``.tf``) simulation using ngspice."""
    warnings = list(netlist_result.warnings)

    if netlist_result.errors:
        return TransferFunctionResult(
            errors=list(netlist_result.errors),
            warnings=warnings,
        )

    if not netlist_result.netlist.strip():
        return TransferFunctionResult(
            errors=[Diagnostic(code="SIMULATION_FAILED", message="La netlist SPICE est vide.")],
            warnings=warnings,
        )

    if not _is_positive_finite(timeout):
        return TransferFunctionResult(
            errors=[
                Diagnostic(
                    code="SIMULATION_FAILED",
                    message="Le délai maximal de simulation doit être strictement positif.",
                )
            ],
            warnings=warnings,
        )

    if not _is_positive_int(max_raw_bytes):
        return TransferFunctionResult(
            errors=[
                Diagnostic(
                    code="SIMULATION_FAILED",
                    message=(
                        "La taille maximale du fichier de résultats doit être strictement positive."
                    ),
                )
            ],
            warnings=warnings,
        )

    if cancel_event is not None and cancel_event.is_set():
        return TransferFunctionResult(
            errors=[Diagnostic(code="SIMULATION_FAILED", message="La simulation a été annulée.")],
            warnings=warnings,
        )

    netlist_bytes = len(netlist_result.netlist.encode("utf-8"))
    if netlist_bytes > MAX_NETLIST_BYTES:
        return TransferFunctionResult(
            errors=[
                Diagnostic(
                    code="SIMULATION_FAILED",
                    message=(
                        "La netlist SPICE dépasse la taille maximale autorisée "
                        f"({netlist_bytes} > {MAX_NETLIST_BYTES} octets)."
                    ),
                )
            ],
            warnings=warnings,
        )

    try:
        prepared_netlist = prepare_tf_netlist(netlist_result, config)
    except UnsafeNetlistError as exc:
        return TransferFunctionResult(
            errors=[Diagnostic(code="SIMULATION_FAILED", message=exc.user_message)],
            warnings=warnings,
        )
    except ValueError as exc:
        return TransferFunctionResult(
            errors=[Diagnostic(code="SIMULATION_FAILED", message=str(exc))],
            warnings=warnings,
        )

    raw_bytes, job_errors, stdout_text, stderr_text = _run_raw_ngspice_job(
        prepared_netlist,
        netlist_result,
        timeout=timeout,
        ngspice_path=ngspice_path,
        max_raw_bytes=max_raw_bytes,
        cancel_event=cancel_event,
    )
    if job_errors:
        return TransferFunctionResult(errors=job_errors, warnings=warnings)
    if raw_bytes is None:
        return TransferFunctionResult(
            errors=[
                Diagnostic(
                    code="SIMULATION_FAILED",
                    message="La simulation ngspice n'a produit aucun résultat.",
                )
            ],
            warnings=warnings,
        )

    parsed = parse_tf_output(raw_bytes, netlist_result, config)
    if parsed.errors:
        matched = _match_ngspice_diagnostic(stdout_text, stderr_text, netlist_result)
        if matched is not None:
            return TransferFunctionResult(errors=[matched], warnings=warnings)
        summary = _extract_error_summary(stderr_text, stdout_text)
        if summary:
            return TransferFunctionResult(
                errors=[
                    Diagnostic(
                        code="SIMULATION_FAILED",
                        message=f"{parsed.errors[0].message} ({summary})",
                    )
                ],
                warnings=warnings,
            )
    return parsed
