"""Pure SPICE3 ASCII/binary rawfile parser and SimulationResult trace mapper."""

import array
import math
import re
import sys
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Literal

from app.models.netlist import Diagnostic, DiagnosticCode, NetlistResult
from app.models.simulation import (
    AcAnalysis,
    Analysis,
    Axis,
    DcAnalysis,
    OpAnalysis,
    SimulationResult,
    Trace,
    TranAnalysis,
)


class RawParseError(ValueError):
    """Raised when SPICE3 ASCII rawfile text is empty, unsupported, or malformed."""

    def __init__(self, message: str, *, user_message: str | None = None) -> None:
        super().__init__(message)
        self.user_message = user_message or message


_LINE_RE = re.compile(r"[^\r\n\x0b\x0c\x1c-\x1e\x85\u2028\u2029]+")


def _validate_max_points(max_points: int | None) -> None:
    if max_points is None:
        return
    if isinstance(max_points, bool) or not isinstance(max_points, int) or max_points <= 0:
        raise RawParseError(
            f"max_points must be a positive integer, got {max_points!r}.",
            user_message=(
                "La limite maximale de points de simulation doit être "
                "un entier strictement positif."
            ),
        )


@dataclass(frozen=True, slots=True)
class RawVariable:
    """Variable descriptor declared in a SPICE3 ASCII rawfile header."""

    index: int
    name: str
    var_type: str


@dataclass(frozen=True, slots=True)
class RawPlot:
    """Parsed data from a single SPICE3 ASCII rawfile plot."""

    title: str
    date: str
    plotname: str
    flags: tuple[str, ...]
    variables: tuple[RawVariable, ...]
    num_points: int
    columns: dict[str, list[float]]
    imag_columns: dict[str, list[float]] = field(default_factory=dict)


def _is_ascii_uint(token: str) -> bool:
    return token.isascii() and token.isdigit()


def _parse_non_negative_int(raw_value: str, field_name: str) -> int:
    text = raw_value.strip()
    if not _is_ascii_uint(text):
        raise RawParseError(
            f"Invalid integer for '{field_name}': {raw_value!r}.",
            user_message=f"En-tête ngspice invalide pour « {field_name} » : {raw_value!r}.",
        )
    return int(text)


def _parse_float(token: str) -> float:
    try:
        value = float(token)
    except ValueError as exc:
        raise RawParseError(
            f"Invalid numeric value in rawfile: {token!r}.",
            user_message=f"Valeur numérique invalide dans la sortie ngspice : {token!r}.",
        ) from exc
    if not math.isfinite(value):
        raise RawParseError(
            f"Non-finite numeric value in rawfile: {token!r}.",
            user_message=f"Valeur non finie produite par ngspice : {token!r}.",
        )
    return 0.0 if value == 0.0 else value


def _parse_complex_token(token: str) -> tuple[float, float]:
    """Parse a SPICE3 ASCII complex token of the form 'real,imag'."""
    parts = token.split(",")
    if (
        len(parts) != 2
        or not parts[0]
        or not parts[1]
        or parts[0] != parts[0].strip()
        or parts[1] != parts[1].strip()
    ):
        raise RawParseError(
            f"Invalid complex numeric value in rawfile: {token!r}.",
            user_message=f"Valeur complexe invalide dans la sortie ngspice : {token!r}.",
        )
    return _parse_float(parts[0]), _parse_float(parts[1])


def _append_variable_line(variables: list[RawVariable], stripped_line: str) -> None:
    """Append a variable declaration or apply wrapped continuation metadata."""
    parts = stripped_line.split()
    if _is_ascii_uint(parts[0]):
        index = int(parts[0])
        if index != len(variables):
            raise RawParseError(
                f"Expected variable index {len(variables)}, got {index}.",
                user_message="La table des variables de ngspice est incohérente.",
            )
        if len(parts) < 2:
            raise RawParseError(
                f"Missing variable name on variable line: {stripped_line!r}.",
                user_message="Une variable ngspice est incomplète.",
            )
        var_type = parts[2] if len(parts) >= 3 else ""
        variables.append(RawVariable(index=index, name=parts[1], var_type=var_type))
        return

    if not variables:
        raise RawParseError(
            f"Malformed variable declaration line: {stripped_line!r}.",
            user_message="La section « Variables: » de ngspice est mal formée.",
        )

    # Tolerate wrapped variable metadata lines by filling a missing var_type if present.
    last = variables[-1]
    if not last.var_type:
        variables[-1] = RawVariable(index=last.index, name=last.name, var_type=parts[0])


def _find_raw_data_section_bytes(raw_bytes: bytes) -> tuple[bytes | None, int]:
    """Scan rawfile header bytes for 'Binary:' or 'Values:' without decoding payload bytes."""
    pos = 0
    length = len(raw_bytes)
    while pos < length:
        nl = raw_bytes.find(b"\n", pos)
        if nl == -1:
            line = raw_bytes[pos:]
            next_pos = length
        else:
            line = raw_bytes[pos:nl]
            next_pos = nl + 1
        stripped = line.strip().lower()
        if stripped == b"binary:":
            return b"binary:", next_pos
        if stripped == b"values:":
            return b"values:", next_pos
        pos = next_pos
    return None, length


def _parse_header_and_variables(
    raw_text: str,
    max_points: int | None = None,
    *,
    expected_section: Literal["values", "binary"] = "values",
) -> tuple[dict[str, str], tuple[str, ...], int, int, tuple[RawVariable, ...], int]:
    """Parse header metadata and variable declarations, returning the offset after the section."""
    metadata: dict[str, str] = {"title": "", "date": "", "plotname": ""}
    flags: tuple[str, ...] = ()
    num_vars: int | None = None
    num_points: int | None = None
    variables: list[RawVariable] = []
    in_variables = False
    target_token = "binary:" if expected_section == "binary" else "values:"
    target_label = "Binary:" if expected_section == "binary" else "Values:"

    for line_match in _LINE_RE.finditer(raw_text):
        raw_line = line_match.group(0)
        stripped = raw_line.strip()
        if not stripped:
            continue

        lowered = stripped.lower()
        if lowered == "binary:" and expected_section == "values":
            raise RawParseError(
                "Binary rawfile format is not supported; expected ASCII rawfile.",
                user_message=(
                    "Le format binaire ngspice n'est pas pris en charge (ASCII attendu)."
                ),
            )
        if lowered == "values:" and expected_section == "binary":
            raise RawParseError(
                "ASCII rawfile format is not supported by parse_raw_binary; "
                "expected binary rawfile.",
                user_message=(
                    "Le format ASCII ngspice n'est pas pris en charge par le parseur binaire."
                ),
            )

        if lowered == target_token:
            if not in_variables:
                raise RawParseError(
                    f"Missing 'Variables:' section before '{target_label}'.",
                    user_message="La section « Variables: » est absente de la sortie ngspice.",
                )
            if len(variables) != num_vars:
                raise RawParseError(
                    f"Expected {num_vars} variables in 'Variables:', found {len(variables)}.",
                    user_message="Le nombre de variables ngspice ne correspond pas à l'en-tête.",
                )
            return metadata, flags, num_vars, num_points, tuple(variables), line_match.end()

        if in_variables:
            _append_variable_line(variables, stripped)
            continue

        if ":" not in raw_line:
            raise RawParseError(
                f"Malformed rawfile header line: {raw_line!r}.",
                user_message="L'en-tête de la sortie ngspice est mal formé.",
            )

        key, _, value = raw_line.partition(":")
        norm_key = key.strip().lower()
        norm_val = value.strip()

        if norm_key in metadata:
            metadata[norm_key] = norm_val
        elif norm_key == "flags":
            flags = tuple(norm_val.lower().split())
        elif norm_key == "no. variables":
            num_vars = _parse_non_negative_int(norm_val, "No. Variables")
            if num_vars <= 0:
                raise RawParseError(
                    "Header 'No. Variables' must be greater than zero.",
                    user_message="La sortie ngspice ne déclare aucune variable.",
                )
        elif norm_key == "no. points":
            num_points = _parse_non_negative_int(norm_val, "No. Points")
            if max_points is not None and num_points > max_points:
                raise RawParseError(
                    f"Rawfile declares {num_points} points, exceeding maximum {max_points}.",
                    user_message=(
                        f"La simulation a produit trop de points de mesure "
                        f"({num_points} > {max_points})."
                    ),
                )
        elif norm_key == "variables":
            if num_vars is None or num_points is None:
                raise RawParseError(
                    "Header must define 'No. Variables' and 'No. Points' before 'Variables:'.",
                    user_message="L'en-tête ngspice est incomplet avant « Variables: ».",
                )
            in_variables = True

    if in_variables and num_points == 0:
        raise RawParseError(
            f"Ngspice rawfile has 0 points and no '{target_label}' section.",
            user_message="La simulation ngspice n'a produit aucun point.",
        )

    if expected_section == "binary":
        raise RawParseError(
            "Missing 'Binary:' section in SPICE3 binary rawfile.",
            user_message="La section « Binary: » est absente de la sortie ngspice.",
        )

    raise RawParseError(
        "Missing 'Values:' section in SPICE3 ASCII rawfile.",
        user_message="La section « Values: » est absente de la sortie ngspice.",
    )


def _check_finite_floats(values: list[float] | memoryview | array.array[float]) -> None:
    """Raise RawParseError if any float in values is NaN or infinite."""
    if not math.isfinite(sum(values)) and not all(map(math.isfinite, values)):
        raise RawParseError(
            "Non-finite numeric value in binary rawfile.",
            user_message="Valeur non finie produite par ngspice.",
        )


def _parse_single_binary_plot(
    raw_bytes: bytes,
    max_points: int | None = None,
    *,
    allow_trailing: bool = False,
) -> tuple[RawPlot, int]:
    """Parse one SPICE3 binary rawfile plot from ``raw_bytes``, returning ``(plot, consumed)``."""
    _validate_max_points(max_points)

    if not raw_bytes or (not raw_bytes[:64].strip() and not raw_bytes.strip()):
        raise RawParseError(
            "Ngspice raw output is empty.",
            user_message="La simulation ngspice n'a produit aucune donnée.",
        )

    section, data_offset = _find_raw_data_section_bytes(raw_bytes)
    if section == b"values:":
        raise RawParseError(
            "ASCII rawfile format is not supported by parse_raw_binary; expected binary rawfile.",
            user_message=(
                "Le format ASCII ngspice n'est pas pris en charge par le parseur binaire."
            ),
        )

    header_bytes = raw_bytes[:data_offset] if section == b"binary:" else raw_bytes
    header_text = header_bytes.decode("utf-8", errors="replace")
    metadata, flags, num_vars, num_points, variables, _ = _parse_header_and_variables(
        header_text,
        max_points=max_points,
        expected_section="binary",
    )

    if metadata["plotname"].lower() == "constants":
        raise RawParseError(
            "Rawfile contains only a 'constants' plot without simulation data.",
            user_message="La simulation ngspice n'a produit aucun résultat exploitable.",
        )

    if num_points == 0:
        raise RawParseError(
            "Ngspice binary rawfile has 0 points.",
            user_message="La simulation ngspice n'a produit aucun point.",
        )

    is_complex = "complex" in flags
    doubles_per_point = num_vars * (2 if is_complex else 1)
    expected_doubles = num_points * doubles_per_point
    expected_bytes = expected_doubles * 8

    remaining_bytes = len(raw_bytes) - data_offset
    if remaining_bytes < expected_bytes or (
        not allow_trailing and remaining_bytes != expected_bytes
    ):
        raise RawParseError(
            f"Expected {expected_bytes} bytes in 'Binary:' for {num_points} points and "
            f"{num_vars} variables, got {remaining_bytes}.",
            user_message="Les données numériques produites par ngspice sont incomplètes.",
        )

    payload_view = memoryview(raw_bytes)[data_offset : data_offset + expected_bytes]
    doubles_view: memoryview | None = None
    try:
        if sys.byteorder == "little":
            doubles_view = payload_view.cast("d")
            doubles: memoryview | array.array[float] = doubles_view
        else:
            arr = array.array("d")
            arr.frombytes(payload_view)
            arr.byteswap()
            doubles = arr

        columns: dict[str, list[float]] = {}
        imag_columns: dict[str, list[float]] = {}
        stride = num_vars * 2 if is_complex else num_vars

        for var_idx, var in enumerate(variables):
            real_start = var_idx * 2 if is_complex else var_idx
            real_slice = doubles[real_start::stride]
            if var.name in columns:
                _check_finite_floats(real_slice)
                if is_complex:
                    _check_finite_floats(doubles[real_start + 1 :: stride])
                continue

            real_col = real_slice.tolist()
            _check_finite_floats(real_col)
            columns[var.name] = real_col
            if is_complex:
                imag_col = doubles[real_start + 1 :: stride].tolist()
                _check_finite_floats(imag_col)
                imag_columns[var.name] = imag_col
    finally:
        if doubles_view is not None:
            doubles_view.release()
        payload_view.release()

    plot = RawPlot(
        title=metadata["title"],
        date=metadata["date"],
        plotname=metadata["plotname"],
        flags=flags,
        variables=variables,
        num_points=num_points,
        columns=columns,
        imag_columns=imag_columns,
    )
    return plot, data_offset + expected_bytes


def parse_raw_binary(raw_bytes: bytes, max_points: int | None = None) -> RawPlot:
    """Parse a SPICE3 binary rawfile byte buffer into a structured RawPlot.

    Supports both ``Flags: real`` (1 IEEE 754 float64 per variable per point) and
    ``Flags: complex`` (2 IEEE 754 float64s per variable per point). Only the ASCII
    header slice is decoded as UTF-8; the binary payload is read at C speed via
    :class:`memoryview` (or :class:`array.array` on big-endian hosts).

    Raises:
        RawParseError: If the rawfile is empty, ASCII, exceeds ``max_points`` (when
            set), has 0 points, or is malformed/truncated.
    """
    plot, _ = _parse_single_binary_plot(raw_bytes, max_points=max_points, allow_trailing=False)
    return plot


def parse_raw_binary_all(raw_bytes: bytes, max_points: int | None = None) -> list[RawPlot]:
    """Parse one or more concatenated SPICE3 binary rawfile plots from ``raw_bytes``."""
    _validate_max_points(max_points)

    if not raw_bytes or (not raw_bytes[:64].strip() and not raw_bytes.strip()):
        raise RawParseError(
            "Ngspice raw output is empty.",
            user_message="La simulation ngspice n'a produit aucune donnée.",
        )

    plots: list[RawPlot] = []
    offset = 0
    total = len(raw_bytes)
    while offset < total:
        if not raw_bytes[offset:].strip():
            break
        plot, consumed = _parse_single_binary_plot(
            raw_bytes[offset:],
            max_points=max_points,
            allow_trailing=True,
        )
        plots.append(plot)
        offset += consumed
    return plots


def _parse_single_ascii_plot(
    raw_text: str,
    max_points: int | None = None,
    *,
    allow_trailing: bool = False,
) -> tuple[RawPlot, int]:
    """Parse one SPICE3 ASCII rawfile plot from ``raw_text``, returning ``(plot, consumed)``."""
    _validate_max_points(max_points)

    if not raw_text or not raw_text.strip():
        raise RawParseError(
            "Ngspice raw output is empty.",
            user_message="La simulation ngspice n'a produit aucune donnée.",
        )

    metadata, flags, num_vars, num_points, variables, values_start = _parse_header_and_variables(
        raw_text,
        max_points=max_points,
    )

    if metadata["plotname"].lower() == "constants":
        raise RawParseError(
            "Rawfile contains only a 'constants' plot without simulation data.",
            user_message="La simulation ngspice n'a produit aucun résultat exploitable.",
        )

    expected_tokens = num_points * (1 + num_vars)
    is_complex = "complex" in flags
    series: list[list[float]] = [[] for _ in range(num_vars)]
    imag_series: list[list[float]] = [[] for _ in range(num_vars)] if is_complex else []

    point_idx = 0
    slot = 0
    token_count = 0
    consumed = values_start
    for line_match in _LINE_RE.finditer(raw_text, values_start):
        line_text = line_match.group(0)
        if allow_trailing and point_idx >= num_points and not line_text.strip():
            consumed = line_match.end()
            continue
        if allow_trailing and point_idx >= num_points:
            break
        for token in line_text.split():
            token_count += 1
            if point_idx >= num_points:
                raise RawParseError(
                    f"Expected {expected_tokens} tokens in 'Values:' for {num_points} points and "
                    f"{num_vars} variables, got at least {token_count}.",
                    user_message="Les données numériques produites par ngspice sont incomplètes.",
                )
            if slot == 0:
                if not _is_ascii_uint(token) or int(token) != point_idx:
                    raise RawParseError(
                        f"Expected point index {point_idx} in 'Values:', got {token!r}.",
                        user_message="Les points de mesure ngspice sont corrompus ou désordonnés.",
                    )
                slot = 1
            else:
                var_idx = slot - 1
                if is_complex:
                    real_val, imag_val = _parse_complex_token(token)
                    series[var_idx].append(real_val)
                    imag_series[var_idx].append(imag_val)
                else:
                    series[var_idx].append(_parse_float(token))
                if slot == num_vars:
                    point_idx += 1
                    slot = 0
                else:
                    slot += 1
        consumed = line_match.end()

    if token_count != expected_tokens:
        raise RawParseError(
            f"Expected {expected_tokens} tokens in 'Values:' for {num_points} points and "
            f"{num_vars} variables, got {token_count}.",
            user_message="Les données numériques produites par ngspice sont incomplètes.",
        )

    columns: dict[str, list[float]] = {}
    imag_columns: dict[str, list[float]] = {}
    for var_idx, var in enumerate(variables):
        if var.name not in columns:
            columns[var.name] = series[var_idx]
            if is_complex:
                imag_columns[var.name] = imag_series[var_idx]

    plot = RawPlot(
        title=metadata["title"],
        date=metadata["date"],
        plotname=metadata["plotname"],
        flags=flags,
        variables=variables,
        num_points=num_points,
        columns=columns,
        imag_columns=imag_columns,
    )
    return plot, consumed


def parse_raw_ascii(raw_text: str, max_points: int | None = None) -> RawPlot:
    """Parse a SPICE3 ASCII rawfile string into a structured RawPlot.

    Supports both ``Flags: real`` scalar values and ``Flags: complex`` (``real,imag``)
    values. When ``max_points`` is ``None`` (default), no arbitrary point-count cap is
    applied beyond the input text size itself.

    Raises:
        RawParseError: If the rawfile is empty, binary, exceeds ``max_points`` (when
            set), or is malformed.
    """
    plot, _ = _parse_single_ascii_plot(raw_text, max_points=max_points, allow_trailing=False)
    return plot


def parse_raw_ascii_all(raw_text: str, max_points: int | None = None) -> list[RawPlot]:
    """Parse one or more concatenated SPICE3 ASCII rawfile plots from ``raw_text``."""
    _validate_max_points(max_points)

    if not raw_text or not raw_text.strip():
        raise RawParseError(
            "Ngspice raw output is empty.",
            user_message="La simulation ngspice n'a produit aucune donnée.",
        )

    plots: list[RawPlot] = []
    offset = 0
    total = len(raw_text)
    while offset < total:
        remaining = raw_text[offset:]
        if not remaining.strip():
            break
        plot, consumed = _parse_single_ascii_plot(
            remaining,
            max_points=max_points,
            allow_trailing=True,
        )
        plots.append(plot)
        offset += consumed
    return plots


def parse_raw_all(raw_output: str | bytes, max_points: int | None = None) -> list[RawPlot]:
    """Parse one or more SPICE3 ASCII or binary rawfile plots from ``raw_output``."""
    if isinstance(raw_output, bytes):
        section, _ = _find_raw_data_section_bytes(raw_output)
        if section == b"binary:":
            return parse_raw_binary_all(raw_output, max_points=max_points)
        return parse_raw_ascii_all(
            raw_output.decode("utf-8", errors="replace"),
            max_points=max_points,
        )
    return parse_raw_ascii_all(raw_output, max_points=max_points)


def _extract_voltage_net(var_name: str) -> str | None:
    """Extract lowercase node name from a SPICE voltage vector such as 'v(out)'."""
    lowered = var_name.strip().lower()
    if lowered.startswith("v(") and lowered.endswith(")"):
        net = lowered[2:-1].strip()
        return net or None
    return None


_CONTROLLED_SOURCE_PREFIXES: tuple[str, ...] = ("e", "g", "f", "h")
_CONTROLLED_SOURCE_PINS: tuple[str, ...] = ("+", "-", "c+", "c-")


def _negate_values(values: list[float]) -> list[float]:
    """Negate a list of floats without introducing -0.0."""
    return [0.0 if value == 0.0 else -value for value in values]


def _extract_controlled_sense_sources(netlist: str) -> dict[str, str]:
    """Map F*/H* lowercase component names to their control sense voltage source name."""
    sense_sources: dict[str, str] = {}
    in_subckt = False
    for index, line in enumerate(netlist.replace("\r\n", "\n").replace("\r", "\n").splitlines()):
        if index == 0:
            continue
        stripped = line.strip()
        if not stripped or stripped.startswith("*"):
            continue
        tokens = stripped.split()
        first = tokens[0].lower()
        if first == ".subckt":
            in_subckt = True
            continue
        if first == ".ends":
            in_subckt = False
            continue
        if in_subckt or first.startswith("."):
            continue
        if first.startswith(("f", "h")) and len(tokens) >= 4:
            sense_sources[first] = tokens[3].lower()
    return sense_sources


_PIN_CURRENT_PARAMS: dict[str, tuple[tuple[str, str], ...]] = {
    "q": (("ic", "C"), ("ib", "B"), ("ie", "E")),
    "m": (("id", "D"), ("ig", "G"), ("is", "S")),
}

_PIN_PARAM_TO_PIN: dict[str, dict[str, str]] = {
    prefix: dict(pairs) for prefix, pairs in _PIN_CURRENT_PARAMS.items()
}
# MOSFET substrate (bulk) is tied to source in the netlist (M* d g s s); extract @m*[ib]
# internally under "B" and add it to the schematic S pin without emitting a separate B trace.
_PIN_PARAM_TO_PIN["m"]["ib"] = "B"


def _extract_at_pin_current(token: str) -> tuple[str, str] | None:
    """Extract (lowercase_component_name, pin_name) from '@comp[param]' for Q*/M* devices."""
    if not token.startswith("@") or not token.endswith("]") or "[" not in token:
        return None
    comp, _, param_part = token[1:-1].partition("[")
    comp = comp.strip()
    param = param_part.strip()
    if not comp or not param:
        return None
    pin_map = _PIN_PARAM_TO_PIN.get(comp[0])
    if pin_map is None:
        return None
    pin = pin_map.get(param)
    return (comp, pin) if pin is not None else None


def _extract_pin_current_match(var_name: str) -> tuple[str, str, int] | None:
    """Extract (lowercase_component_name, pin_name, priority) for transistor pin currents."""
    lowered = var_name.strip().lower()
    if lowered.startswith("i(") and lowered.endswith(")"):
        inner = lowered[2:-1].strip()
        if not inner.startswith("@"):
            return None
        extracted = _extract_at_pin_current(inner)
        return (extracted[0], extracted[1], 3) if extracted is not None else None

    extracted = _extract_at_pin_current(lowered)
    if extracted is not None:
        return (extracted[0], extracted[1], 4)
    return None


def _extract_pmos_components(netlist: str) -> set[str]:
    """Return lowercase names of top-level MOSFETs whose model is declared as PMOS.

    The title line and `.subckt` bodies are skipped: devices and models are local to a
    subcircuit, so a PMOS named `M1` inside one says nothing about the schematic's own `M1`.
    """
    logical_lines: list[str] = []
    for raw_line in netlist.splitlines()[1:]:
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("*"):
            continue
        code = stripped.split(";", 1)[0].strip()
        if not code:
            continue
        if code.startswith("+") and logical_lines:
            logical_lines[-1] = f"{logical_lines[-1]} {code[1:].strip()}"
        else:
            logical_lines.append(code)

    pmos_models: set[str] = {"pmos"}
    mosfet_lines: list[tuple[str, str]] = []
    subckt_depth = 0
    for line in logical_lines:
        tokens = line.split()
        head_lower = tokens[0].lower()
        if head_lower == ".subckt":
            subckt_depth += 1
        elif head_lower == ".ends":
            subckt_depth = max(0, subckt_depth - 1)
        elif subckt_depth > 0:
            continue
        elif head_lower == ".model" and len(tokens) >= 3:
            model_name = tokens[1].lower()
            model_spec = tokens[2].lower().lstrip("(")
            if model_spec == "pmos" or model_spec.startswith("pmos("):
                pmos_models.add(model_name)
        elif head_lower.startswith("m") and len(tokens) >= 6:
            mosfet_lines.append((head_lower, tokens[5].lower()))

    return {inst_name for inst_name, model_name in mosfet_lines if model_name in pmos_models}


def _extract_at_current_component(token: str) -> tuple[str, int] | None:
    """Extract (lowercase component name, priority offset) from an ngspice '@comp[param]' token."""
    if not token.startswith("@"):
        return None
    if token.endswith("[i]"):
        comp = token[1:-3].strip()
        return (comp, 0) if comp.startswith(("r", "c", "v", "l", "b", "e", "f", "g", "h")) else None
    if token.endswith("[id]"):
        comp = token[1:-4].strip()
        return (comp, 0) if comp.startswith("d") else None
    if token.endswith("[current]"):
        comp = token[1:-9].strip()
        return (comp, 0) if comp.startswith("i") else None
    if token.endswith("[c]"):
        comp = token[1:-3].strip()
        return (comp, 2) if comp.startswith("i") else None
    return None


def _extract_current_match(var_name: str) -> tuple[str, int] | None:
    """Extract (lowercase_component_name, priority) from a SPICE current vector.

    Lower priority numbers take precedence if ngspice emits multiple representations
    for the same component (e.g. both 'i(v1)' and 'i(@v1[i])', or '@i1[current]' and '@i1[c]').
    """
    lowered = var_name.strip().lower()
    if lowered.startswith("i(") and lowered.endswith(")"):
        inner = lowered[2:-1].strip()
        if not inner:
            return None
        if inner.startswith("@"):
            extracted = _extract_at_current_component(inner)
            return (extracted[0], 3 + extracted[1]) if extracted else None
        return (inner, 1)

    if lowered.endswith("#branch"):
        comp = lowered.removesuffix("#branch").strip()
        return (comp, 2) if comp else None

    extracted = _extract_at_current_component(lowered)
    if extracted is not None:
        return (extracted[0], 4 + extracted[1])

    return None


def _sum_mosfet_source_and_bulk(
    real: list[float],
    imag: list[float] | None,
    bulk_pin: tuple[int, list[float], list[float] | None],
) -> tuple[list[float], list[float] | None]:
    """Add MOSFET substrate current to source current (real and optional imaginary parts)."""
    _, bulk_real, bulk_imag = bulk_pin
    summed_real = (
        [s + b for s, b in zip(real, bulk_real, strict=True)]
        if len(bulk_real) == len(real)
        else real
    )
    summed_imag = (
        [s + b for s, b in zip(imag, bulk_imag, strict=True)]
        if imag is not None and bulk_imag is not None and len(bulk_imag) == len(imag)
        else imag
    )
    return summed_real, summed_imag


def _build_traces(
    plot: RawPlot,
    netlist_result: NetlistResult,
    *,
    include_imag: bool = False,
    current_aliases: Mapping[str, str] | None = None,
) -> list[Trace]:
    """Map rawfile columns to contract Trace objects in deterministic order."""
    alias_to_spice_lower: dict[str, str] = {}
    if current_aliases:
        for sense_name, spice_name in current_aliases.items():
            sense_key = sense_name.strip().lower()
            target_key = spice_name.strip().lower()
            if sense_key and target_key:
                alias_to_spice_lower[sense_key] = target_key

    voltage_by_lower: dict[str, tuple[list[float], list[float] | None]] = {}
    current_by_lower: dict[str, tuple[int, list[float], list[float] | None]] = {}
    pin_currents_by_lower: dict[tuple[str, str], tuple[int, list[float], list[float] | None]] = {}

    for var in plot.variables:
        col = plot.columns[var.name]
        imag_col = plot.imag_columns.get(var.name) if include_imag else None
        net_lower = _extract_voltage_net(var.name)
        if net_lower is not None:
            voltage_by_lower.setdefault(net_lower, (col, imag_col))
            continue

        current_match = _extract_current_match(var.name)
        if current_match is not None:
            comp_lower, priority = current_match
            resolved_lower = alias_to_spice_lower.get(comp_lower, comp_lower)
            existing = current_by_lower.get(resolved_lower)
            if existing is None or priority < existing[0]:
                current_by_lower[resolved_lower] = (priority, col, imag_col)
            continue

        pin_match = _extract_pin_current_match(var.name)
        if pin_match is not None:
            comp_lower, pin_name, priority = pin_match
            resolved_lower = alias_to_spice_lower.get(comp_lower, comp_lower)
            pin_key = (resolved_lower, pin_name)
            existing_pin = pin_currents_by_lower.get(pin_key)
            if existing_pin is None or priority < existing_pin[0]:
                pin_currents_by_lower[pin_key] = (priority, col, imag_col)

    traces: list[Trace] = []
    controlled_sense_sources = _extract_controlled_sense_sources(netlist_result.netlist)
    pmos_components = _extract_pmos_components(netlist_result.netlist)

    for net in netlist_result.nets:
        if net == "0":
            continue
        exact_key = f"v({net})"
        if exact_key in plot.columns:
            real_values: list[float] | None = plot.columns[exact_key]
            imag_values: list[float] | None = (
                plot.imag_columns.get(exact_key) if include_imag else None
            )
        else:
            pair = voltage_by_lower.get(net.lower())
            real_values, imag_values = pair if pair is not None else (None, None)

        if real_values is not None:
            traces.append(
                Trace.model_construct(
                    name=exact_key,
                    kind="voltage",
                    unit="V",
                    net=net,
                    component_id=None,
                    pin=None,
                    values=real_values,
                    imag=imag_values if include_imag and imag_values is not None else None,
                )
            )

    for spice_name, component_id in netlist_result.components.items():
        comp_lower = spice_name.lower()
        if comp_lower.startswith(_CONTROLLED_SOURCE_PREFIXES):
            matched = current_by_lower.get(comp_lower)
            if matched is None:
                continue
            _, out_real, raw_out_imag = matched
            out_imag = raw_out_imag if include_imag and raw_out_imag is not None else None
            n_points = len(out_real)
            if comp_lower.startswith(("e", "g")):
                ctrl_real = [0.0] * n_points
                ctrl_imag = [0.0] * n_points if include_imag else None
            else:
                ctrl_matched = current_by_lower.get(f"v__psice_{comp_lower}")
                if ctrl_matched is None:
                    fallback_name = controlled_sense_sources.get(comp_lower)
                    if fallback_name:
                        ctrl_matched = current_by_lower.get(fallback_name)
                if ctrl_matched is not None and len(ctrl_matched[1]) == n_points:
                    ctrl_real = ctrl_matched[1]
                    ctrl_imag = (
                        ctrl_matched[2]
                        if include_imag and ctrl_matched[2] is not None
                        else ([0.0] * n_points if include_imag else None)
                    )
                else:
                    ctrl_real = [0.0] * n_points
                    ctrl_imag = [0.0] * n_points if include_imag else None

            pin_series = (
                ("+", out_real, out_imag),
                (
                    "-",
                    _negate_values(out_real),
                    _negate_values(out_imag) if out_imag is not None else None,
                ),
                ("c+", ctrl_real, ctrl_imag),
                (
                    "c-",
                    _negate_values(ctrl_real),
                    _negate_values(ctrl_imag) if ctrl_imag is not None else None,
                ),
            )
            for pin_name, real_values, imag_values in pin_series:
                traces.append(
                    Trace.model_construct(
                        name=f"i({spice_name}:{pin_name})",
                        kind="current",
                        unit="A",
                        net=None,
                        component_id=component_id,
                        pin=pin_name,
                        values=real_values,
                        imag=imag_values,
                    )
                )
            continue

        matched = current_by_lower.get(comp_lower)
        if matched is not None:
            _, real_values, imag_values = matched
            traces.append(
                Trace.model_construct(
                    name=f"i({spice_name})",
                    kind="current",
                    unit="A",
                    net=None,
                    component_id=component_id,
                    pin=None,
                    values=real_values,
                    imag=imag_values if include_imag and imag_values is not None else None,
                )
            )
            continue

        pin_specs = _PIN_CURRENT_PARAMS.get(comp_lower[:1])
        if pin_specs is None:
            continue
        is_mosfet = comp_lower.startswith("m")
        bulk_pin = pin_currents_by_lower.get((comp_lower, "B")) if is_mosfet else None
        for _, pin_name in pin_specs:
            matched_pin = pin_currents_by_lower.get((comp_lower, pin_name))
            if matched_pin is None:
                continue
            _, real_values, imag_values = matched_pin
            merged_real = real_values
            merged_imag = imag_values if include_imag and imag_values is not None else None
            if is_mosfet and pin_name == "S" and bulk_pin is not None:
                merged_real, merged_imag = _sum_mosfet_source_and_bulk(
                    merged_real, merged_imag, bulk_pin
                )
            if is_mosfet and comp_lower in pmos_components:
                merged_real = _negate_values(merged_real)
                if merged_imag is not None:
                    merged_imag = _negate_values(merged_imag)
            traces.append(
                Trace.model_construct(
                    name=f"i({spice_name}:{pin_name})",
                    kind="current",
                    unit="A",
                    net=None,
                    component_id=component_id,
                    pin=pin_name,
                    values=merged_real,
                    imag=merged_imag,
                )
            )

    return traces


def _error_result(
    analysis: Analysis,
    message: str,
    warnings: list[Diagnostic],
    *,
    code: DiagnosticCode = "SIMULATION_FAILED",
    params: dict[str, str | float | int] | None = None,
) -> SimulationResult:
    return SimulationResult(
        analysis=analysis.kind,
        errors=[Diagnostic(code=code, message=message, targets=[], params=params or {})],
        warnings=list(warnings),
    )


def resolve_source_name(
    source_id: str,
    netlist_result: NetlistResult,
) -> str | None:
    """Resolve a SPICE V*/I* source name matching ``source_id``."""
    for spice_name, component_id in netlist_result.components.items():
        if component_id == source_id and spice_name.strip().upper().startswith(("V", "I")):
            return spice_name
    return None


def resolve_dc_source_name(
    analysis: DcAnalysis,
    netlist_result: NetlistResult,
) -> str | None:
    """Resolve the swept SPICE source name matching ``analysis.source_id``."""
    return resolve_source_name(analysis.source_id, netlist_result)


def _extract_dc_sweep_values(
    plot: RawPlot,
    columns_by_lower: dict[str, list[float]],
    spice_name: str,
) -> list[float] | None:
    """Extract the DC sweep axis vector from ngspice rawfile variables."""
    preferred_keys = (
        ("i(i-sweep)", "i-sweep", "sweep")
        if spice_name.strip().upper().startswith("I")
        else ("v(v-sweep)", "v-sweep", "sweep")
    )
    for key in preferred_keys:
        if key in columns_by_lower:
            return columns_by_lower[key]
    for var in plot.variables:
        if var.var_type.strip().lower() == "sweep":
            return plot.columns[var.name]
    return None


def map_plot_to_simulation_result(
    plot: RawPlot,
    netlist_result: NetlistResult,
    analysis: Analysis,
    current_aliases: Mapping[str, str] | None = None,
) -> SimulationResult:
    """Convert a parsed RawPlot into a SimulationResult matching the API contract."""
    warnings = list(netlist_result.warnings)

    if not isinstance(analysis, OpAnalysis | TranAnalysis | DcAnalysis | AcAnalysis):
        return _error_result(
            analysis,
            f"Le type d'analyse « {analysis.kind} » n'est pas encore pris en charge.",
            warnings,
            params={"variant": "unsupported_analysis", "kind": analysis.kind},
        )

    if plot.num_points == 0:
        return _error_result(analysis, "La simulation ngspice n'a produit aucun point.", warnings)

    is_complex = "complex" in plot.flags
    if not isinstance(analysis, AcAnalysis) and is_complex:
        return _error_result(
            analysis,
            "Les valeurs complexes ne sont pas prises en charge pour cette analyse.",
            warnings,
        )

    columns_by_lower = {var.name.lower(): plot.columns[var.name] for var in plot.variables}
    plotname_lower = plot.plotname.lower()

    axis: Axis | None = None
    if isinstance(analysis, OpAnalysis):
        if plot.num_points != 1:
            return _error_result(
                analysis,
                f"L'analyse .op attendait 1 point de mesure, mais ngspice en a retourné "
                f"{plot.num_points}.",
                warnings,
            )
        if (
            "time" in columns_by_lower
            or "frequency" in columns_by_lower
            or any(
                marker in plotname_lower for marker in ("transient", "ac analysis", "dc transfer")
            )
        ):
            return _error_result(
                analysis,
                "La sortie ngspice ne correspond pas à une analyse .op.",
                warnings,
            )
    elif isinstance(analysis, TranAnalysis):
        if any(
            marker in plotname_lower for marker in ("operating point", "ac analysis", "dc transfer")
        ):
            return _error_result(
                analysis,
                "La sortie ngspice ne correspond pas à une analyse .tran.",
                warnings,
            )
        time_values = columns_by_lower.get("time")
        if time_values is None:
            return _error_result(
                analysis,
                "L'axe temporel ('time') est absent des résultats ngspice.",
                warnings,
            )
        axis = Axis.model_construct(name="time", unit="s", values=time_values)
    elif isinstance(analysis, DcAnalysis):
        if (
            "time" in columns_by_lower
            or "frequency" in columns_by_lower
            or any(
                marker in plotname_lower
                for marker in ("operating point", "transient", "ac analysis")
            )
        ):
            return _error_result(
                analysis,
                "La sortie ngspice ne correspond pas à une analyse .dc.",
                warnings,
            )
        spice_name = resolve_dc_source_name(analysis, netlist_result)
        if spice_name is None:
            return _error_result(
                analysis,
                "La source balayée de l'analyse DC est introuvable dans la netlist.",
                warnings,
                code="DC_SOURCE_NOT_FOUND",
                params={"variant": "not_in_netlist"},
            )
        sweep_values = _extract_dc_sweep_values(plot, columns_by_lower, spice_name)
        if sweep_values is None:
            return _error_result(
                analysis,
                "L'axe de balayage DC est absent des résultats ngspice.",
                warnings,
            )
        axis_unit = "A" if spice_name.strip().upper().startswith("I") else "V"
        axis = Axis.model_construct(name=spice_name, unit=axis_unit, values=sweep_values)
    else:
        if not is_complex:
            return _error_result(
                analysis,
                "La sortie ngspice d'une analyse .ac doit contenir des valeurs complexes.",
                warnings,
            )
        if any(
            marker in plotname_lower for marker in ("operating point", "transient", "dc transfer")
        ):
            return _error_result(
                analysis,
                "La sortie ngspice ne correspond pas à une analyse .ac.",
                warnings,
            )
        freq_values = columns_by_lower.get("frequency")
        if freq_values is None:
            return _error_result(
                analysis,
                "L'axe fréquentiel ('frequency') est absent des résultats ngspice.",
                warnings,
            )
        axis = Axis.model_construct(name="frequency", unit="Hz", values=freq_values)

    is_ac = isinstance(analysis, AcAnalysis)
    traces = _build_traces(
        plot,
        netlist_result,
        include_imag=is_ac,
        current_aliases=current_aliases,
    )
    if is_ac:
        for trace in traces:
            if (
                trace.imag is None
                or len(trace.values) != plot.num_points
                or len(trace.imag) != len(trace.values)
            ):
                return _error_result(
                    analysis,
                    (
                        "Les composantes réelles et imaginaires sont incohérentes pour "
                        f"« {trace.name} »."
                    ),
                    warnings,
                )

    has_expected_targets = any(net != "0" for net in netlist_result.nets) or bool(
        netlist_result.components
    )
    if has_expected_targets and not traces:
        return _error_result(
            analysis,
            "Aucune grandeur électrique attendue n'a été trouvée dans la sortie ngspice.",
            warnings,
        )

    return SimulationResult.model_construct(
        analysis=analysis.kind,
        axis=axis,
        traces=traces,
        errors=[],
        warnings=warnings,
    )


def parse_ngspice_output(
    raw_output: str | bytes,
    netlist_result: NetlistResult,
    analysis: Analysis,
    max_points: int | None = None,
    current_aliases: Mapping[str, str] | None = None,
) -> SimulationResult:
    """Parse raw SPICE3 ASCII or binary output and map variables to a SimulationResult.

    This function is pure and never performs disk I/O or subprocess calls. Malformed
    rawfile output is returned as a Diagnostic error inside SimulationResult rather
    than raising an exception.
    """
    if netlist_result.errors:
        return SimulationResult(
            analysis=analysis.kind,
            errors=list(netlist_result.errors),
            warnings=list(netlist_result.warnings),
        )

    if not isinstance(analysis, OpAnalysis | TranAnalysis | DcAnalysis | AcAnalysis):
        return _error_result(
            analysis,
            f"Le type d'analyse « {analysis.kind} » n'est pas encore pris en charge.",
            list(netlist_result.warnings),
            params={"variant": "unsupported_analysis", "kind": analysis.kind},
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
        return _error_result(analysis, exc.user_message, list(netlist_result.warnings))

    return map_plot_to_simulation_result(
        plot,
        netlist_result,
        analysis,
        current_aliases=current_aliases,
    )
