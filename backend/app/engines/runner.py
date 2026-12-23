"""Subprocess runner for executing SPICE netlists with bundled ngspice."""

import codecs
import contextlib
import ctypes
import functools
import math
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from collections import deque
from collections.abc import Callable, Collection, Iterable, Iterator, Mapping
from dataclasses import dataclass
from pathlib import Path

from app.engines.locator import NgspiceNotFoundError, locate_ngspice
from app.engines.memory import (
    DEFAULT_MAX_RAWFILE_BYTES,
    build_raw_too_large_diagnostic,
    estimate_rawfile_bytes,
    resolve_max_raw_bytes,
)
from app.engines.parser import parse_ngspice_output, resolve_source_name
from app.models.netlist import (
    ComponentTarget,
    Diagnostic,
    DiagnosticCode,
    NetlistResult,
    NetTarget,
    Target,
)
from app.models.simulation import (
    AcAnalysis,
    Analysis,
    DcAnalysis,
    OpAnalysis,
    SimulationProgress,
    SimulationResult,
    TranAnalysis,
)

ProgressCallback = Callable[[SimulationProgress], None]

# Last resort only (1 h): the Stop button kills ngspice (`cancel_event`), so a long simulation
# is the user's choice (#241, #409).
DEFAULT_TIMEOUT_SECONDS: float = 3600.0
_CANCEL_POLL_INITIAL_SECONDS: float = 0.002
_CANCEL_POLL_INTERVAL_SECONDS: float = 0.05
_RAW_SIZE_POLL_INTERVAL_SECONDS: float = 0.2
_STREAM_READ_CHUNK_BYTES: int = 4096
MAX_NETLIST_BYTES: int = 1_048_576
MAX_RAWFILE_BYTES: int = DEFAULT_MAX_RAWFILE_BYTES

_NGSPICE_ENV_ALLOWLIST: tuple[str, ...] = (
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "PATH",
    "TEMP",
    "TMP",
    "TMPDIR",
    "PATHEXT",
    "SYSTEMDRIVE",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "OMP_NUM_THREADS",
    "LC_ALL",
    "LANG",
    "HOME",
    "USERPROFILE",
)
_JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS = 9
_JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
_PROCESS_SET_QUOTA = 0x0100
_PROCESS_TERMINATE = 0x0001

_CIRCUIT_FILENAME = "circuit.cir"
_RAWFILE_FILENAME = "output.raw"
_SAVE_ITEMS_PER_LINE = 10
_REFERENCE_VALUE_RE = re.compile(
    r"Reference\s+value\s*:\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)"
)
_LINE_BREAK_RE = re.compile(r"[\r\n]")
_AC_SENSED_PREFIXES: tuple[str, ...] = ("r", "c", "d", "i", "s", "b", "f", "g")
_ALWAYS_SENSED_PREFIXES: tuple[str, ...] = ("s",)
_ALLOWED_DOT_DIRECTIVES: frozenset[str] = frozenset(
    {
        ".model",
        ".subckt",
        ".ends",
        ".param",
        ".ic",
        ".nodeset",
        ".temp",
        ".op",
        ".tran",
        ".ac",
        ".dc",
        ".tf",
        ".noise",
        ".end",
        ".save",
    }
)
_ALLOWED_MODEL_TYPES: frozenset[str] = frozenset(
    {"r", "c", "l", "d", "npn", "pnp", "nmos", "pmos", "njf", "pjf", "sw", "csw"}
)
_ALLOWED_ELEMENT_PREFIXES: frozenset[str] = frozenset(
    {"r", "c", "l", "v", "i", "d", "q", "m", "j", "b", "e", "f", "g", "h", "k", "s", "w", "x"}
)
_ANALYSIS_DIRECTIVES: frozenset[str] = frozenset({".op", ".tran", ".ac", ".dc", ".tf", ".noise"})
_ANALYSIS_KIND_TO_DIRECTIVE: dict[str, str] = {
    "op": ".op",
    "tran": ".tran",
    "ac": ".ac",
    "dc": ".dc",
}
_MODEL_TYPE_RE = re.compile(r"^[a-z0-9_]+")
_BSIM_OPENMP_LEVELS: frozenset[int] = frozenset({8, 14, 49, 54})
_MODEL_LEVEL_RE = re.compile(r"\blevel\s*=\s*(\d+)\b")
_AC_EXCITATION_TOKEN_RE = re.compile(r"\bac\b", re.IGNORECASE)
_NGSPICE_DEFAULT_PARAM_WARNING = "warning, ngspice assumes default parameter(s)"
_SPICE_SUFFIX_MULTIPLIERS: dict[str, float] = {
    "f": 1e-15,
    "p": 1e-12,
    "n": 1e-9,
    "u": 1e-6,
    "m": 1e-3,
    "k": 1e3,
    "meg": 1e6,
    "g": 1e9,
    "t": 1e12,
}
_SPICE_NUMBER_RE = re.compile(
    r"^(?P<number>[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)"
    r"(?P<suffix>meg|[fpnumkgt])?"
    r"(?P<unit>ohm|hz|v|a|s|h|f)?$",
    re.IGNORECASE,
)


class UnsafeNetlistError(ValueError):
    """Raised when a SPICE netlist contains unsafe or forbidden directives."""

    def __init__(self, message: str, *, user_message: str | None = None) -> None:
        super().__init__(message)
        self.user_message = user_message or message


_CHECK_BRANCH_RE = re.compile(r"check\s+nodes?\s+([A-Za-z0-9_]+)#branch\b", re.IGNORECASE)
_ANY_BRANCH_RE = re.compile(r"\b([A-Za-z0-9_]+)#branch\b", re.IGNORECASE)
_CHECK_NODE_RE = re.compile(r"check\s+nodes?\s+([^\s,;]+)", re.IGNORECASE)
_TROUBLE_INSTANCE_RE = re.compile(
    r"trouble\s+with\s+(?:[A-Za-z0-9_]+-)?instance\s+([A-Za-z0-9_]+)", re.IGNORECASE
)
_NON_INCREASING_PWL_RE = re.compile(
    r"(?:voltage|current)\s+source\s+([A-Za-z0-9_]+)\s+has\s+non-increasing\s+pwl\s+time\s+points",
    re.IGNORECASE,
)
_UNDEFINED_PARAM_RE = re.compile(r"undefined\s+parameter\s+\[([^\]]+)\]", re.IGNORECASE)
_NO_SUCH_FUNCTION_RE = re.compile(r"no\s+such\s+function\s+['\"]([^'\"]+)['\"]", re.IGNORECASE)
_NON_POSITIVE_DEFINITE_RE = re.compile(
    r"the\s+inductive\s+system\s+consisting\s+of\s+(.*?)\s+is\s+not\s+positive\s+definite",
    re.IGNORECASE | re.DOTALL,
)
_COUPLING_OUT_OF_RANGE_RE = re.compile(r"\|\s*([A-Za-z0-9_]+)\s*\|\s*>\s*1", re.IGNORECASE)
_UNSAFE_SAVE_ID_RE = re.compile(r"[\s\x00-\x1f\x7f;()]")


def _error_result(
    analysis: Analysis,
    code: DiagnosticCode,
    message: str,
    warnings: list[Diagnostic],
    *,
    targets: list[Target] | None = None,
    params: dict[str, str | float | int] | None = None,
) -> SimulationResult:
    """Build a failed SimulationResult preserving any netlist warnings."""
    return SimulationResult(
        analysis=analysis.kind,
        errors=[
            Diagnostic(
                code=code,
                message=message,
                targets=list(targets) if targets else [],
                params=params or {},
            )
        ],
        warnings=list(warnings),
    )


def _validate_save_identifier(identifier: str, *, en_kind: str, fr_kind: str) -> None:
    """Reject empty SPICE identifiers or those containing whitespace, control chars, or ';()'."""
    if not identifier or _UNSAFE_SAVE_ID_RE.search(identifier):
        raise UnsafeNetlistError(
            f"Unsafe SPICE {en_kind} name for .save: {identifier!r}.",
            user_message=(
                f"Un nom de {fr_kind} SPICE contient des caractères interdits "
                "pour des raisons de sécurité."
            ),
        )


def _validate_save_component_name(spice_name: str) -> None:
    """Reject SPICE component names containing unsafe characters."""
    _validate_save_identifier(spice_name, en_kind="component", fr_kind="composant")


def _non_vl_current_save_tokens(comp_lower: str) -> tuple[str, ...]:
    """Return ngspice @comp[...] .save tokens for non-V/L elements."""
    # 2-pin elements use their scalar ngspice current parameter, transistors (Q*, M*) emit one
    # token per schematic pin, subcircuits (X*) are excluded because `@x1[i]` is 0.0, and
    # switches (S*) use 0V sense sources because ngspice reports V/Roff for `@s[i]` in .op.
    if comp_lower.startswith(("r", "c", "b", "f", "g")):
        return (f"@{comp_lower}[i]",)
    if comp_lower.startswith("d"):
        return (f"@{comp_lower}[id]",)
    if comp_lower.startswith("i"):
        return (f"@{comp_lower}[current]",)
    if comp_lower.startswith("q"):
        return (f"@{comp_lower}[ic]", f"@{comp_lower}[ib]", f"@{comp_lower}[ie]")
    if comp_lower.startswith("m"):
        # Include [ib] because netlist ties bulk to source (M* d g s s), so schematic S = is + ib.
        return (
            f"@{comp_lower}[id]",
            f"@{comp_lower}[ig]",
            f"@{comp_lower}[is]",
            f"@{comp_lower}[ib]",
        )
    return ()


def _estimate_saved_vector_count(netlist_result: NetlistResult) -> int:
    """Estimate the number of vectors saved in the ngspice rawfile."""
    first_tokens_lower = {
        parts[0].lower().split(";", 1)[0]
        for line in netlist_result.netlist.splitlines()
        if (parts := line.split())
    }
    count = 1 + sum(1 for n in netlist_result.nets if n != "0")
    for spice_name in netlist_result.components:
        comp_lower = spice_name.strip().lower()
        if comp_lower.startswith(("v", "l", "s", "e", "h")):
            count += 1
        else:
            count += len(_non_vl_current_save_tokens(comp_lower))
        if comp_lower.startswith(("f", "h")) and f"v__psice_{comp_lower}" in first_tokens_lower:
            count += 1
    return max(2, count)


def _collect_save_tokens(
    components: Mapping[str, str],
    existing_tokens: set[str],
    *,
    nets: Mapping[str, list[str]] | None = None,
    is_ac: bool = False,
    current_aliases: Mapping[str, str] | None = None,
    present_components_lower: Collection[str] | None = None,
) -> list[str]:
    """Build missing .save tokens for node voltages and component branch currents."""
    needed: list[str] = []
    seen = set(existing_tokens)

    def _add(token: str) -> None:
        if token not in seen:
            needed.append(token)
            seen.add(token)

    has_explicit_nets = bool(nets)
    if has_explicit_nets:
        assert nets is not None
        for net_name in nets:
            _validate_save_identifier(net_name, en_kind="net", fr_kind="nœud")
            if net_name != "0":
                _add(f"v({net_name.lower()})")
    else:
        _add("all")

    sense_by_component: dict[str, str] = {}
    if has_explicit_nets and current_aliases:
        for sense_source, target_spice in current_aliases.items():
            _validate_save_component_name(sense_source)
            sense_by_component[target_spice.strip().lower()] = sense_source.strip().lower()

    for spice_name in components:
        _validate_save_component_name(spice_name)
        comp_lower = spice_name.lower()
        if (
            has_explicit_nets
            and present_components_lower is not None
            and comp_lower.startswith(("f", "h"))
            and f"v__psice_{comp_lower}" in present_components_lower
        ):
            _add(f"i(v__psice_{comp_lower})")
        if comp_lower.startswith(("v", "l", "e", "h")):
            if has_explicit_nets:
                _add(f"i({comp_lower})")
            continue
        if has_explicit_nets and (sense_source := sense_by_component.get(comp_lower)) is not None:
            _add(f"i({sense_source})")
            continue
        if is_ac:
            # In .ac, ngspice ignores/warns on @comp[i]; non-V/L elements use 0V sense sources
            # (already captured by `all` when `nets` is empty).
            continue
        for token in _non_vl_current_save_tokens(comp_lower):
            _add(token)

    return needed


def _format_save_lines(tokens: list[str]) -> list[str]:
    """Format .save tokens into SPICE lines, wrapping long lists with '+' continuations."""
    if not tokens:
        return []

    lines: list[str] = []
    for start in range(0, len(tokens), _SAVE_ITEMS_PER_LINE):
        chunk = " ".join(tokens[start : start + _SAVE_ITEMS_PER_LINE])
        prefix = ".save " if start == 0 else "+ "
        lines.append(f"{prefix}{chunk}")
    return lines


def _validate_dot_directive(tokens: list[str], first_token: str, base_token: str) -> None:
    """Validate that a '.' directive is strictly allowlisted and safe if '.model'."""
    if base_token not in _ALLOWED_DOT_DIRECTIVES:
        raise UnsafeNetlistError(
            f"Forbidden SPICE directive or command: {first_token!r}.",
            user_message=(
                f"La directive SPICE « {first_token} » n'est pas autorisée "
                "pour des raisons de sécurité."
            ),
        )
    if base_token != ".model":
        return

    if len(tokens) < 3:
        raise UnsafeNetlistError(
            "Incomplete .model SPICE directive.",
            user_message=(
                "La directive SPICE « .model » doit préciser un type de modèle autorisé "
                "pour des raisons de sécurité."
            ),
        )
    rest = " ".join(tokens[2:]).lower().lstrip(" \t\r\n(")
    match = _MODEL_TYPE_RE.match(rest)
    model_type = match.group(0) if match is not None else ""
    if model_type not in _ALLOWED_MODEL_TYPES:
        detail = model_type or tokens[2]
        raise UnsafeNetlistError(
            f"Forbidden SPICE model type: {detail!r}.",
            user_message=(
                f"Le type de modèle SPICE « {detail} » n'est pas autorisé "
                "pour des raisons de sécurité."
            ),
        )


def _unfold_spice_lines(raw_lines: Iterable[str]) -> tuple[list[str], list[str]]:
    """Unfold SPICE '+' continuations logically, ignoring '*' comment lines.

    Returns both standard space-joined logical lines and compact-joined lines (without
    inserting spaces when '+' has no following whitespace) to catch split tokens.
    """
    spaced_lines: list[str] = []
    compact_lines: list[str] = []

    for raw_line in raw_lines:
        stripped = raw_line.strip().lstrip("\ufeff").strip()
        if not stripped or stripped.startswith("*"):
            continue

        if stripped.startswith("+"):
            after_plus = stripped[1:]
            continuation = after_plus.strip().lstrip("\ufeff").strip()
            if not continuation:
                continue
            if spaced_lines:
                spaced_lines[-1] = f"{spaced_lines[-1]} {continuation}"
                if not after_plus[0].isspace():
                    compact_lines[-1] = f"{compact_lines[-1]}{continuation}"
                else:
                    compact_lines[-1] = f"{compact_lines[-1]} {continuation}"
            else:
                spaced_lines.append(continuation)
                compact_lines.append(continuation)
        else:
            spaced_lines.append(stripped)
            compact_lines.append(stripped)

    return spaced_lines, compact_lines


def validate_netlist_safety(netlist: str) -> None:
    """Validate that a SPICE netlist conforms to a strict directive and element allowlist.

    Raises:
        UnsafeNetlistError: If null bytes, non-allowlisted ``.`` directives,
            non-allowlisted ``.model`` types, ``shell`` commands, leading ``+`` on line 0,
            or non-allowlisted SPICE element prefixes (such as XSPICE ``A*``) are found.
    """
    if "\x00" in netlist:
        raise UnsafeNetlistError(
            "Null byte detected in SPICE netlist.",
            user_message="La netlist SPICE contient un caractère nul interdit.",
        )

    normalized = netlist.replace("\r\n", "\n").replace("\r", "\n")
    raw_lines = normalized.splitlines()
    if not raw_lines:
        return

    title_line = raw_lines[0].strip().lstrip("\ufeff").strip()
    if title_line and not title_line.startswith("*"):
        if title_line.startswith("+"):
            raise UnsafeNetlistError(
                "Unexpected '+' continuation on SPICE title line.",
                user_message=(
                    "La ligne de titre SPICE ne peut pas commencer par « + » "
                    "pour des raisons de sécurité."
                ),
            )
        title_tokens = title_line.split()
        first_title_token = title_tokens[0]
        base_title_token = first_title_token.lower().split(";", 1)[0]
        if base_title_token.startswith("."):
            _validate_dot_directive(title_tokens, first_title_token, base_title_token)
        elif base_title_token == "shell":
            raise UnsafeNetlistError(
                f"Forbidden SPICE directive or command: {first_title_token!r}.",
                user_message=(
                    f"La directive SPICE « {first_title_token} » n'est pas autorisée "
                    "pour des raisons de sécurité."
                ),
            )

    spaced_lines, compact_lines = _unfold_spice_lines(raw_lines[1:])
    for line in (*spaced_lines, *compact_lines):
        tokens = line.split()
        first_token = tokens[0]
        base_token = first_token.lower().split(";", 1)[0]
        if base_token.startswith("."):
            _validate_dot_directive(tokens, first_token, base_token)
        elif (
            not base_token
            or base_token == "shell"
            or base_token[0] not in _ALLOWED_ELEMENT_PREFIXES
        ):
            raise UnsafeNetlistError(
                f"Forbidden SPICE directive or command: {first_token!r}.",
                user_message=(
                    f"La directive ou le composant SPICE « {first_token} » n'est pas autorisé "
                    "pour des raisons de sécurité."
                ),
            )


def _allocate_unique_name(base: str, used_lower: set[str]) -> str:
    """Return a case-insensitively unique SPICE identifier and register it."""
    candidate = base
    suffix = 1
    while candidate.lower() in used_lower:
        candidate = f"{base}_{suffix}"
        suffix += 1
    used_lower.add(candidate.lower())
    return candidate


@dataclass(slots=True)
class _SpiceBlock:
    """Either raw trivia lines or a logical SPICE statement with its unfolded tokens."""

    lines: list[str]
    tokens: list[str] | None = None


def _is_finite_number(value: object) -> bool:
    return not isinstance(value, bool) and isinstance(value, int | float) and math.isfinite(value)


def _is_positive_finite(value: object) -> bool:
    return _is_finite_number(value) and value > 0


def _is_positive_int(value: object) -> bool:
    return not isinstance(value, bool) and isinstance(value, int) and value >= 1


def _format_spice_number(value: float) -> str:
    """Format a finite float cleanly for SPICE directives without '-0'."""
    normalized = 0.0 if value == 0.0 else float(value)
    return f"{normalized:.12g}"


def _unfold_block_tokens(lines: list[str]) -> list[str]:
    """Unfold physical head and '+' continuation lines into logical SPICE tokens."""
    parts: list[str] = []
    for idx, line in enumerate(lines):
        stripped = line.strip().lstrip("\ufeff").strip()
        if not stripped or stripped.startswith("*"):
            continue
        if idx > 0 and stripped.startswith("+"):
            cont = stripped[1:].strip().lstrip("\ufeff").strip()
            if cont:
                parts.append(cont)
        else:
            parts.append(stripped)
    return " ".join(parts).split()


def _parse_body_blocks(raw_lines: list[str]) -> list[_SpiceBlock]:
    """Group body lines (raw_lines[1:]) into trivia and logical statements up to .end."""
    blocks: list[_SpiceBlock] = []
    current_lines: list[str] | None = None
    pending_trivia: list[str] = []

    def _flush_current() -> None:
        nonlocal current_lines
        if current_lines is not None:
            blocks.append(
                _SpiceBlock(lines=current_lines, tokens=_unfold_block_tokens(current_lines))
            )
            current_lines = None

    for line in raw_lines[1:]:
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
                blocks.append(_SpiceBlock(lines=[*pending_trivia, line]))
                pending_trivia.clear()
            continue

        _flush_current()
        if pending_trivia:
            blocks.append(_SpiceBlock(lines=list(pending_trivia)))
            pending_trivia.clear()

        first_base = stripped.split(None, 1)[0].lower().split(";", 1)[0]
        if first_base == ".end":
            return blocks

        current_lines = [line]

    _flush_current()
    if pending_trivia:
        blocks.append(_SpiceBlock(lines=pending_trivia))
    return blocks


def _iter_top_level_statements(blocks: list[_SpiceBlock]) -> Iterator[list[str]]:
    """Yield unfolded token lists for top-level SPICE statements outside .subckt blocks."""
    subckt_depth = 0
    for block in blocks:
        if not block.tokens:
            continue
        base = block.tokens[0].lower().split(";", 1)[0]
        if base == ".subckt":
            subckt_depth += 1
            continue
        if base == ".ends":
            subckt_depth = max(0, subckt_depth - 1)
            continue
        if subckt_depth == 0:
            yield block.tokens


def _collect_top_level_directives(blocks: list[_SpiceBlock]) -> list[tuple[str, list[str]]]:
    """Return top-level analysis directives outside .subckt blocks."""
    directives: list[tuple[str, list[str]]] = []
    for tokens in _iter_top_level_statements(blocks):
        base = tokens[0].lower().split(";", 1)[0]
        if base in _ANALYSIS_DIRECTIVES:
            directives.append((base, tokens))
    return directives


def _extract_bsim_model_name(tokens: list[str]) -> str | None:
    """Return the lowercased model name if ``tokens`` defines a BSIM3/BSIM4 MOSFET model."""
    if len(tokens) < 3:
        return None
    model_name = tokens[1].lower().split(";", 1)[0]
    if not model_name:
        return None
    rest = " ".join(tokens[2:]).split(";", 1)[0].lower().lstrip(" \t\r\n(")
    type_match = _MODEL_TYPE_RE.match(rest)
    if type_match is None or type_match.group(0) not in {"nmos", "pmos"}:
        return None
    level_match = _MODEL_LEVEL_RE.search(rest)
    if level_match is None or int(level_match.group(1)) not in _BSIM_OPENMP_LEVELS:
        return None
    return model_name


def _extract_subckt_call_name(tokens: list[str]) -> str | None:
    """Return the lowercased subcircuit name from an ``X*`` instantiation statement."""
    call_tokens: list[str] = []
    for tok in tokens[1:]:
        head, sep, _ = tok.partition(";")
        if head:
            lowered = head.lower()
            if lowered == "params:" or "=" in lowered:
                break
            call_tokens.append(lowered)
        if sep:
            break
    if not call_tokens:
        return None
    return call_tokens[-1]


def _estimate_analysis_points(analysis: Analysis) -> int:
    """Estimate the number of simulation points for OpenMP thread selection."""
    if isinstance(analysis, OpAnalysis):
        return 1
    if isinstance(analysis, TranAnalysis):
        # ngspice computes the whole [0, stop_time] even with a tstart: count every step,
        # not only the recorded ones (which are what `points` asks for).
        recorded = analysis.recorded_time()
        scale = analysis.stop_time / recorded if recorded > 0 else 1.0
        estimates = [math.ceil(analysis.points * scale)] if analysis.points is not None else []
        if analysis.max_step is not None:
            estimates.append(math.ceil(analysis.stop_time / analysis.max_step))
        return max(estimates, default=math.ceil(1000 * scale))
    if isinstance(analysis, DcAnalysis):
        return int(abs(analysis.stop - analysis.start) / analysis.step) + 1
    return 100


def _select_ngspice_threads(
    blocks: list[_SpiceBlock],
    analysis: Analysis,
    *,
    cpu_count: int | None = None,
) -> int:
    """Choose the ngspice OpenMP thread count for BSIM3/BSIM4 workloads.

    In ngspice-47, OpenMP only accelerates BSIM3 (levels 8/49) and BSIM4 (levels 14/54)
    MOSFET evaluation; smaller or non-BSIM circuits run faster single-threaded.
    """
    bsim_models: set[str] = set()
    top_mosfet_models: list[str] = []
    top_subckt_calls: dict[str, int] = {}
    subckt_mosfet_models: dict[str, list[str]] = {}
    subckt_calls: dict[str, dict[str, int]] = {}
    subckt_stack: list[str] = []

    for block in blocks:
        if not block.tokens:
            continue
        tokens = block.tokens
        base = tokens[0].lower().split(";", 1)[0]

        if base == ".model":
            bsim_name = _extract_bsim_model_name(tokens)
            if bsim_name is not None:
                bsim_models.add(bsim_name)
            continue

        if base == ".subckt":
            if len(tokens) >= 2:
                subckt_name = tokens[1].lower().split(";", 1)[0]
                if subckt_name:
                    subckt_stack.append(subckt_name)
                    subckt_mosfet_models.setdefault(subckt_name, [])
                    subckt_calls.setdefault(subckt_name, {})
            continue

        if base == ".ends":
            if subckt_stack:
                subckt_stack.pop()
            continue

        if base.startswith("m") and len(tokens) >= 6:
            model_ref = tokens[5].lower().split(";", 1)[0]
            if subckt_stack:
                subckt_mosfet_models[subckt_stack[-1]].append(model_ref)
            else:
                top_mosfet_models.append(model_ref)
            continue

        if base.startswith("x"):
            called_subckt = _extract_subckt_call_name(tokens)
            if called_subckt is not None:
                if subckt_stack:
                    caller_calls = subckt_calls[subckt_stack[-1]]
                    caller_calls[called_subckt] = caller_calls.get(called_subckt, 0) + 1
                else:
                    top_subckt_calls[called_subckt] = top_subckt_calls.get(called_subckt, 0) + 1

    if not bsim_models:
        return 1

    cached_subckt_counts: dict[str, int] = {}

    def _count_subckt_bsim(name: str, visiting: set[str]) -> int:
        if name in cached_subckt_counts:
            return cached_subckt_counts[name]
        if name in visiting:
            return 0
        visiting.add(name)
        count = sum(1 for model in subckt_mosfet_models.get(name, ()) if model in bsim_models)
        for callee, mult in subckt_calls.get(name, {}).items():
            count += mult * _count_subckt_bsim(callee, visiting)
        visiting.remove(name)
        cached_subckt_counts[name] = count
        return count

    bsim_count = sum(1 for model in top_mosfet_models if model in bsim_models)
    for subckt_name, calls in top_subckt_calls.items():
        bsim_count += calls * _count_subckt_bsim(subckt_name, set())

    available_cpus = max(1, (os.cpu_count() or 1) if cpu_count is None else cpu_count)
    if bsim_count < 16:
        return 1
    if bsim_count < 32:
        return min(2, available_cpus) if _estimate_analysis_points(analysis) >= 5_000 else 1
    if bsim_count < 128:
        return min(4, available_cpus)
    return min(8, available_cpus)


def _validate_analysis_parameters(analysis: Analysis) -> str | None:
    """Validate numeric bounds of an Analysis model before preparing or invoking ngspice."""
    if isinstance(analysis, TranAnalysis):
        if not _is_positive_finite(analysis.stop_time):
            return "La durée de l'analyse transitoire doit être finie et strictement positive."
        if analysis.points is not None and not _is_positive_int(analysis.points):
            return (
                "Le nombre de points de l'analyse transitoire doit être "
                "un entier strictement positif."
            )
        if analysis.max_step is not None and not _is_positive_finite(analysis.max_step):
            return "Le pas maximal de l'analyse transitoire doit être fini et strictement positif."
        if analysis.start_time is not None and not (
            _is_finite_number(analysis.start_time) and 0 <= analysis.start_time < analysis.stop_time
        ):
            return (
                "Le début de l'enregistrement doit être fini, positif ou nul, "
                "et avant la fin de la simulation."
            )
        return None

    if isinstance(analysis, DcAnalysis):
        if not (
            _is_finite_number(analysis.start)
            and _is_finite_number(analysis.stop)
            and _is_positive_finite(analysis.step)
        ):
            return (
                "Les bornes et le pas de l'analyse DC doivent être finis, "
                "avec un pas strictement positif."
            )
        return None

    if isinstance(analysis, AcAnalysis):
        if not (
            _is_positive_finite(analysis.start_frequency)
            and _is_positive_finite(analysis.stop_frequency)
        ):
            return (
                "Les fréquences de début et de fin de l'analyse AC doivent être "
                "finies et strictement positives."
            )
        if analysis.start_frequency > analysis.stop_frequency:
            return "La fréquence de début de l'analyse AC ne peut pas dépasser la fréquence de fin."
        if not _is_positive_int(analysis.points_per_decade):
            return (
                "Le nombre de points par décade de l'analyse AC doit être "
                "un entier strictement positif."
            )
        return None

    return None


def _validate_top_level_directives(
    blocks: list[_SpiceBlock],
    analysis: Analysis,
    netlist_result: NetlistResult,
) -> str | None:
    """Validate top-level analysis directives against ``analysis`` before running ngspice."""
    directives = _collect_top_level_directives(blocks)
    if not directives:
        return None
    if len(directives) > 1:
        return "La netlist contient plusieurs directives d'analyse."

    dir_name, dir_tokens = directives[0]
    expected_dir = _ANALYSIS_KIND_TO_DIRECTIVE[analysis.kind]
    if dir_name != expected_dir:
        return (
            f"La directive SPICE « {dir_name} » ne correspond pas au type d'analyse "
            f"« {analysis.kind} »."
        )

    if isinstance(analysis, DcAnalysis):
        if len(dir_tokens) < 2:
            return "La directive SPICE « .dc » est incomplète."
        dc_source_name = resolve_source_name(analysis.source_id, netlist_result)
        if dc_source_name is not None and dir_tokens[1].lower() != dc_source_name.lower():
            return (
                f"La directive « .dc » balaie « {dir_tokens[1]} » au lieu de « {dc_source_name} »."
            )
    return None


def _format_analysis_directive(
    analysis: Analysis,
    netlist_result: NetlistResult,
) -> str | None:
    """Build a SPICE analysis directive matching ``analysis`` when omitted from the netlist."""
    if isinstance(analysis, OpAnalysis):
        return ".op"
    if isinstance(analysis, TranAnalysis):
        tstop = _format_spice_number(analysis.stop_time)
        tstart = _format_spice_number(analysis.start_time or 0.0)
        steps = [analysis.max_step] if analysis.max_step is not None else []
        if analysis.points is not None:
            steps.append(analysis.recorded_time() / analysis.points)
        max_step = min(steps, default=None)
        if max_step is None:
            tstep = _format_spice_number(analysis.recorded_time() / 1000.0)
            return (
                f".tran {tstep} {tstop} {tstart}"
                if analysis.start_time
                else f".tran {tstep} {tstop}"
            )
        step = _format_spice_number(max_step)
        return f".tran {step} {tstop} {tstart} {step}"
    if isinstance(analysis, AcAnalysis):
        start = _format_spice_number(analysis.start_frequency)
        stop = _format_spice_number(analysis.stop_frequency)
        return f".ac dec {analysis.points_per_decade} {start} {stop}"
    source_name = resolve_source_name(analysis.source_id, netlist_result)
    if source_name is None:
        return None
    step_val = -analysis.step if analysis.start > analysis.stop else analysis.step
    start = _format_spice_number(analysis.start)
    stop = _format_spice_number(analysis.stop)
    step = _format_spice_number(step_val)
    return f".dc {source_name} {start} {stop} {step}"


def _parse_spice_number(token: str) -> float | None:
    """Parse a SPICE numeric token (with optional SI suffix/unit) into a finite float."""
    match = _SPICE_NUMBER_RE.fullmatch(token.strip())
    if match is None:
        return None
    value = float(match["number"])
    suffix = match["suffix"]
    if suffix is not None:
        value *= _SPICE_SUFFIX_MULTIPLIERS[suffix.lower()]
    if not math.isfinite(value):
        return None
    return 0.0 if value == 0.0 else value


def _normalize_dc_step_line(tokens: list[str]) -> str | None:
    """Flip the .dc step sign when netlist bounds and step polarity disagree."""
    if len(tokens) < 5:
        return None
    netlist_start = _parse_spice_number(tokens[2])
    netlist_stop = _parse_spice_number(tokens[3])
    if netlist_start is None or netlist_stop is None or netlist_start == netlist_stop:
        return None

    step_val, sep, comment_tail = tokens[4].partition(";")
    step_num = _parse_spice_number(step_val)
    if step_num is None or step_num == 0.0:
        return None

    if netlist_start > netlist_stop and step_num > 0.0:
        normalized_step = f"-{step_val.lstrip('+')}"
    elif netlist_start < netlist_stop and step_num < 0.0:
        normalized_step = step_val.lstrip("-")
    else:
        return None

    return " ".join([*tokens[:4], f"{normalized_step}{sep}{comment_tail}", *tokens[5:]])


def _append_ac_excitation_to_block(
    lines: list[str],
    tokens: list[str],
) -> tuple[list[str], list[str]]:
    """Append 'AC 1' to a source statement when its specification lacks an AC token."""
    if len(tokens) < 3:
        return lines, tokens
    spec_before_comment = " ".join(tokens[3:]).split(";", 1)[0]
    if _AC_EXCITATION_TOKEN_RE.search(spec_before_comment):
        return lines, tokens

    updated_lines = list(lines)
    for idx in range(len(updated_lines) - 1, -1, -1):
        stripped = updated_lines[idx].strip().lstrip("\ufeff").strip()
        if not stripped or stripped.startswith("*"):
            continue
        if idx > 0 and stripped.startswith("+") and not stripped[1:].strip():
            continue
        raw = updated_lines[idx]
        if ";" in raw:
            head, sep, tail = raw.partition(";")
            updated_lines[idx] = f"{head.rstrip()} AC 1 {sep}{tail}"
        else:
            updated_lines[idx] = f"{raw.rstrip()} AC 1"
        break
    return updated_lines, _unfold_block_tokens(updated_lines)


def _rewrite_ac_sense_block(
    lines: list[str],
    tokens: list[str],
    sense_node: str,
) -> list[str]:
    """Rewrite a non-V/L element statement to connect its first terminal to ``sense_node``."""
    head_tokens = lines[0].strip().lstrip("\ufeff").strip().split()
    if len(head_tokens) >= 3:
        rewritten_head = f"{head_tokens[0]} {sense_node} {' '.join(head_tokens[2:])}"
        return [rewritten_head, *lines[1:]]

    comments = [line for line in lines[1:] if line.strip().lstrip("\ufeff").strip().startswith("*")]
    rewritten = f"{tokens[0]} {sense_node} {' '.join(tokens[2:])}"
    return [*comments, rewritten]


def _collect_existing_identifiers(
    blocks: list[_SpiceBlock],
    netlist_result: NetlistResult,
) -> tuple[set[str], set[str]]:
    """Collect existing lowercased node and component identifiers to avoid collisions."""
    used_nodes_lower = {net.strip().lower() for net in netlist_result.nets if net.strip()}
    used_components_lower = {
        name.strip().lower() for name in netlist_result.components if name.strip()
    }
    for tokens in _iter_top_level_statements(blocks):
        if tokens[0].startswith("."):
            continue
        used_components_lower.add(tokens[0].lower())
        for tok in tokens[1:]:
            used_nodes_lower.add(tok.lower())
    return used_nodes_lower, used_components_lower


def _validate_netlist_and_components_safety(netlist_result: NetlistResult) -> None:
    """Validate netlist lines, net keys, and component keys against SPICE injection rules."""
    validate_netlist_safety(netlist_result.netlist)
    for net_name in netlist_result.nets:
        _validate_save_identifier(net_name, en_kind="net", fr_kind="nœud")
    for spice_name in netlist_result.components:
        _validate_save_component_name(spice_name)


def _prepare_netlist_for_execution(
    netlist_result: NetlistResult,
    analysis: Analysis | None = None,
    *,
    _raw_lines: list[str] | None = None,
    _blocks: list[_SpiceBlock] | None = None,
    _already_validated: bool = False,
) -> tuple[str, dict[str, str], dict[str, str]]:
    """Prepare a netlist and return (prepared_text, current_aliases, node_aliases)."""
    if not netlist_result.netlist.strip():
        raise ValueError("Cannot prepare an empty netlist.")

    if not _already_validated:
        _validate_netlist_and_components_safety(netlist_result)

    if _raw_lines is None or _blocks is None:
        normalized = netlist_result.netlist.replace("\r\n", "\n").replace("\r", "\n")
        raw_lines = normalized.splitlines()
        blocks = _parse_body_blocks(raw_lines)
    else:
        raw_lines = _raw_lines
        blocks = _blocks

    is_ac = isinstance(analysis, AcAnalysis)
    sensed_prefixes = _AC_SENSED_PREFIXES if is_ac else _ALWAYS_SENSED_PREFIXES
    needs_sense_lookup = is_ac or any(
        name.strip().lower().startswith(_ALWAYS_SENSED_PREFIXES)
        for name in netlist_result.components
    )
    ac_source_lower: str | None = None
    used_nodes_lower: set[str] = set()
    used_components_lower: set[str] = set()
    component_index: dict[str, tuple[str, str]] | None = None
    if needs_sense_lookup:
        used_nodes_lower, used_components_lower = _collect_existing_identifiers(
            blocks, netlist_result
        )
        component_index = _build_component_index(netlist_result.components)
    if is_ac:
        ac_source_name = resolve_source_name(analysis.input_source_id, netlist_result)
        if ac_source_name is not None:
            ac_source_lower = ac_source_name.strip().lower()

    # Preserve line 0 intact because SPICE treats the first line as the circuit title.
    body_lines: list[str] = [raw_lines[0]]
    existing_save_tokens: set[str] = set()
    subckt_depth = 0
    has_analysis_directive = False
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

        if base_token == ".save":
            existing_save_tokens.update(tok.lower() for tok in tokens[1:])
            body_lines.extend(block_lines)
            continue

        if base_token in _ANALYSIS_DIRECTIVES:
            has_analysis_directive = True
            if base_token == ".dc" and (analysis is None or isinstance(analysis, DcAnalysis)):
                rewritten_dc = _normalize_dc_step_line(tokens)
                if rewritten_dc is not None:
                    body_lines.append(rewritten_dc)
                    continue
            body_lines.extend(block_lines)
            continue

        if base_token.startswith("."):
            body_lines.extend(block_lines)
            continue

        present_components_lower.add(base_token)

        if ac_source_lower is not None and base_token == ac_source_lower:
            block_lines, tokens = _append_ac_excitation_to_block(block_lines, tokens)

        if needs_sense_lookup and len(tokens) >= 3:
            resolved = _find_matching_component(
                tokens[0],
                netlist_result.components,
                component_index=component_index,
            )
            if resolved is not None:
                spice_name, _ = resolved
                comp_lower = spice_name.strip().lower()
                if comp_lower.startswith(sensed_prefixes) and (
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

    if (
        analysis is not None
        and not has_analysis_directive
        and isinstance(analysis, OpAnalysis | TranAnalysis | DcAnalysis | AcAnalysis)
    ):
        directive = _format_analysis_directive(analysis, netlist_result)
        if directive is not None:
            body_lines.append(directive)

    save_tokens = _collect_save_tokens(
        netlist_result.components,
        existing_save_tokens,
        nets=netlist_result.nets,
        is_ac=is_ac,
        current_aliases=current_aliases,
        present_components_lower=present_components_lower,
    )
    save_lines = _format_save_lines(save_tokens)
    body_lines.extend(save_lines)
    body_lines.append(".end")

    prepared = "\n".join(body_lines) + "\n"
    validate_netlist_safety(prepared)
    return prepared, current_aliases, node_aliases


def apply_temperature_to_netlist(netlist: str, temperature: float) -> str:
    """Inject or replace a top-level ``.temp`` directive in a SPICE netlist.

    Preserves the title line (line 0) and any ``.subckt``/``.ends`` blocks intact.
    """
    if not _is_finite_number(temperature) or temperature <= -273.15:
        raise ValueError(
            "La température de simulation doit être supérieure au zéro absolu (-273,15 °C)."
        )
    validate_netlist_safety(netlist)

    normalized = netlist.replace("\r\n", "\n").replace("\r", "\n")
    raw_lines = normalized.splitlines()
    if not raw_lines:
        raise ValueError("La netlist SPICE est vide.")

    title_line = raw_lines[0]
    blocks = _parse_body_blocks(raw_lines)
    temp_line = f".temp {_format_spice_number(float(temperature))}"

    out_lines: list[str] = [title_line]
    inserted = False
    subckt_depth = 0
    for block in blocks:
        tokens = block.tokens or _unfold_block_tokens(block.lines)
        if not tokens:
            out_lines.extend(block.lines)
            continue
        base_token = tokens[0].lower().split(";", 1)[0]
        if base_token == ".subckt":
            subckt_depth += 1
            out_lines.extend(block.lines)
            continue
        if base_token == ".ends":
            subckt_depth = max(0, subckt_depth - 1)
            out_lines.extend(block.lines)
            continue
        if subckt_depth > 0:
            out_lines.extend(block.lines)
            continue
        if base_token == ".temp":
            if not inserted:
                out_lines.append(temp_line)
                inserted = True
            continue
        out_lines.extend(block.lines)

    if not inserted:
        out_lines.append(temp_line)

    has_end = any(
        line.strip().lstrip("\ufeff").strip().split(None, 1)[0].lower().split(";", 1)[0] == ".end"
        for line in raw_lines[1:]
        if line.strip().lstrip("\ufeff").strip()
    )
    if has_end:
        out_lines.append(".end")

    result = "\n".join(out_lines) + "\n"
    validate_netlist_safety(result)
    return result


def prepare_netlist(
    netlist_result: NetlistResult,
    analysis: Analysis | None = None,
) -> str:
    """Prepare a netlist string for ngspice batch execution.

    Validates safety, preserves the SPICE title line and existing analysis directives,
    inserts 0V sense voltage sources for 2-terminal non-V/L elements in AC analysis,
    injects any missing ``.save`` tokens for node voltages and component branch currents
    before ``.end``, and terminates cleanly with ``.end``.
    """
    prepared, _, _ = _prepare_netlist_for_execution(netlist_result, analysis=analysis)
    return prepared


def _build_component_index(components: Mapping[str, str]) -> dict[str, tuple[str, str]]:
    """Build a case-insensitive lookup index preserving first-match semantics."""
    index: dict[str, tuple[str, str]] = {}
    for spice_name, component_id in components.items():
        key = spice_name.lower()
        if key and key not in index:
            index[key] = (spice_name, component_id)
    return index


def _find_matching_component(
    candidate: str,
    components: Mapping[str, str],
    *,
    component_index: Mapping[str, tuple[str, str]] | None = None,
) -> tuple[str, str] | None:
    """Resolve a case-insensitive SPICE element name to (spice_name, component_id)."""
    target = candidate.strip().lower()
    if component_index is not None:
        return component_index.get(target) if target else None
    for spice_name, component_id in components.items():
        if target and spice_name.lower() == target:
            return spice_name, component_id
    return None


def _find_matching_net(
    candidate: str,
    nets: dict[str, list[str]],
) -> str | None:
    """Resolve a case-insensitive SPICE node name to its key in NetlistResult.nets."""
    target = candidate.strip().lower()
    for net_name in nets:
        if target and net_name.lower() == target:
            return net_name
    return None


def _find_vl_loop_components(
    netlist: str,
    components: Mapping[str, str],
    seed_comp_ids: set[str],
    *,
    component_index: Mapping[str, tuple[str, str]] | None = None,
) -> list[tuple[str, str]]:
    """Find voltage sources and inductors participating in a SPICE loop via 2-core pruning."""
    resolved_index = (
        _build_component_index(components) if component_index is None else component_index
    )
    lines = netlist.replace("\r\n", "\n").replace("\r", "\n").splitlines()
    blocks = _parse_body_blocks(lines)
    edges: list[tuple[str, str, str, str]] = []
    for tokens in _iter_top_level_statements(blocks):
        if (
            tokens[0].startswith(".")
            or len(tokens) < 3
            or not tokens[0].lower().startswith(("v", "l", "e", "h"))
        ):
            continue
        resolved = _find_matching_component(
            tokens[0],
            components,
            component_index=resolved_index,
        )
        if resolved is not None:
            spice_name, comp_id = resolved
            edges.append((tokens[1].lower(), tokens[2].lower(), spice_name, comp_id))

    if not edges:
        return []

    adj: dict[str, list[tuple[int, str]]] = {}
    degree: dict[str, int] = {}
    for idx, (u, v, _, _) in enumerate(edges):
        adj.setdefault(u, []).append((idx, v))
        adj.setdefault(v, []).append((idx, u))
        degree[u] = degree.get(u, 0) + 1
        degree[v] = degree.get(v, 0) + 1

    active_edges = set(range(len(edges)))
    queue = deque(node for node, deg in degree.items() if deg <= 1)
    while queue:
        node = queue.popleft()
        if degree.get(node, 0) <= 0:
            continue
        for edge_idx, neighbor in adj[node]:
            if edge_idx not in active_edges:
                continue
            active_edges.remove(edge_idx)
            degree[node] -= 1
            degree[neighbor] -= 1
            if degree[neighbor] == 1:
                queue.append(neighbor)

    if not active_edges:
        return []

    selected_edges = active_edges
    if seed_comp_ids:
        seed_nodes: deque[str] = deque()
        for edge_idx in active_edges:
            u, v, _, comp_id = edges[edge_idx]
            if comp_id in seed_comp_ids:
                seed_nodes.extend((u, v))
        if seed_nodes:
            visited_nodes = set(seed_nodes)
            component_edges: set[int] = set()
            while seed_nodes:
                curr = seed_nodes.popleft()
                for edge_idx, neighbor in adj[curr]:
                    if edge_idx in active_edges:
                        component_edges.add(edge_idx)
                        if neighbor not in visited_nodes:
                            visited_nodes.add(neighbor)
                            seed_nodes.append(neighbor)
            selected_edges = component_edges

    seen_ids: set[str] = set()
    loop_components: list[tuple[str, str]] = []
    for edge_idx in sorted(selected_edges):
        _, _, spice_name, comp_id = edges[edge_idx]
        if comp_id not in seen_ids:
            seen_ids.add(comp_id)
            loop_components.append((spice_name, comp_id))
    return loop_components


def _is_ngspice_boilerplate_line(stripped: str) -> bool:
    """Return True for generic ngspice abort phrases and resource/banner boilerplate."""
    lowered = stripped.lower()
    generic_phrases = (
        "simulation interrupted due to error",
        "run simulation(s) aborted",
        "circuit not parsed",
        "no resource usage information",
        "or no active circuit available",
    )
    boilerplate_prefixes = (
        "current ngspice program size =",
        "maximum ngspice program size =",
        "total dram available =",
        "dram currently available =",
        "total analysis time",
        "total elapsed time",
        "shared ngspice pages =",
        "text (code) pages =",
        "stack =",
        "library pages =",
        "no. of data rows",
        "no. of data columns",
        "using sparse",
        "doing analysis at temp",
        "ascii raw file",
        "circuit:",
        "note: no compatibility mode selected",
    )
    return any(phrase in lowered for phrase in generic_phrases) or any(
        lowered.startswith(prefix) for prefix in boilerplate_prefixes
    )


def _extract_error_summary(stderr: str, stdout: str) -> str | None:
    """Extract the most informative raw error detail from ngspice stderr/stdout."""
    error_markers = (
        "error",
        "fatal",
        "unknown",
        "could not find",
        "unable to find",
        "invalid",
        _NGSPICE_DEFAULT_PARAM_WARNING,
    )
    candidates: list[str] = []
    for stream in (stderr, stdout):
        lines = stream.splitlines()
        for idx, line in enumerate(lines):
            stripped = line.strip()
            if not stripped or _is_ngspice_boilerplate_line(stripped):
                continue
            lowered = stripped.lower()
            if any(marker in lowered for marker in error_markers):
                if lowered.startswith(
                    ("error on line", "error in netlist line")
                ) and stripped.endswith(":"):
                    details = [stripped]
                    for follow in lines[idx + 1 : idx + 4]:
                        follow_stripped = follow.strip()
                        if not follow_stripped:
                            continue
                        if _is_ngspice_boilerplate_line(follow_stripped):
                            break
                        details.append(follow_stripped)
                        if len(details) >= 3:
                            break
                    candidates.append(" ".join(details))
                else:
                    candidates.append(stripped)

    if candidates:
        return candidates[0][:300]

    for stream in (stderr, stdout):
        lines = [
            stripped
            for line in stream.splitlines()
            if (stripped := line.strip()) and not _is_ngspice_boilerplate_line(stripped)
        ]
        if lines:
            return lines[-1][:300]

    return None


def _match_voltage_loop(
    combined: str,
    lowered: str,
    netlist_result: NetlistResult,
    *,
    component_index: Mapping[str, tuple[str, str]] | None = None,
) -> Diagnostic | None:
    """Detect voltage-source or inductor loop diagnostics from ngspice output."""
    has_loop_text = any(
        phrase in lowered
        for phrase in (
            "voltage source/inductor loop",
            "v-source/inductor loop",
            "loop of voltage sources",
            "zero-resistance loop",
        )
    )
    check_branch_matches = [m.group(1) for m in _CHECK_BRANCH_RE.finditer(combined)]
    if not has_loop_text and not ("singular matrix" in lowered and check_branch_matches):
        return None

    resolved_index = (
        _build_component_index(netlist_result.components)
        if component_index is None
        else component_index
    )
    resolved_matches: list[tuple[str, str]] = []
    seen_ids: set[str] = set()
    for candidate in check_branch_matches:
        resolved = _find_matching_component(
            candidate,
            netlist_result.components,
            component_index=resolved_index,
        )
        if resolved is not None and resolved[1] not in seen_ids:
            seen_ids.add(resolved[1])
            resolved_matches.append(resolved)

    loop_components = _find_vl_loop_components(
        netlist_result.netlist,
        netlist_result.components,
        seen_ids,
        component_index=resolved_index,
    )
    if not loop_components:
        if not resolved_matches:
            for match in _ANY_BRANCH_RE.finditer(combined):
                resolved = _find_matching_component(
                    match.group(1),
                    netlist_result.components,
                    component_index=resolved_index,
                )
                if resolved is not None and resolved[1] not in seen_ids:
                    seen_ids.add(resolved[1])
                    resolved_matches.append(resolved)
        loop_components = resolved_matches

    targets: list[Target] = [ComponentTarget(comp=comp_id) for _, comp_id in loop_components]
    names = [spice_name for spice_name, _ in loop_components]

    if len(names) == 1:
        message = f"Boucle de sources de tension ou d'inductance détectée autour de {names[0]}."
        params: dict[str, str | float | int] = {"variant": "one", "name": names[0]}
    elif len(names) > 1:
        joined = ", ".join(names)
        message = f"Boucle de sources de tension ou d'inductance détectée ({joined})."
        params = {"variant": "many", "names": joined}
    else:
        message = "Boucle de sources de tension (ou source court-circuitée) détectée."
        params = {}

    return Diagnostic(code="VOLTAGE_SOURCE_LOOP", message=message, targets=targets, params=params)


def _match_singular_matrix(
    combined: str,
    lowered: str,
    netlist_result: NetlistResult,
    *,
    node_aliases: dict[str, str] | None = None,
) -> Diagnostic | None:
    """Detect floating-node / singular-matrix diagnostics from ngspice output."""
    if not any(
        phrase in lowered for phrase in ("singular matrix", "no dc path to ground", "floating node")
    ):
        return None

    node_match = _CHECK_NODE_RE.search(combined)
    raw_node = node_match.group(1).rstrip(".,;:") if node_match is not None else ""
    display_node = (
        node_aliases.get(raw_node.lower(), raw_node) if (raw_node and node_aliases) else raw_node
    )
    resolved_net = _find_matching_net(display_node, netlist_result.nets) if display_node else None
    if resolved_net is not None:
        return Diagnostic(
            code="SINGULAR_MATRIX",
            message=(
                f"Matrice singulière : le nœud « {resolved_net} » est flottant "
                "ou sans chemin DC vers la masse."
            ),
            targets=[NetTarget(net=resolved_net)],
            params={"node": resolved_net},
        )
    if display_node:
        return Diagnostic(
            code="SINGULAR_MATRIX",
            message=(
                f"Matrice singulière : le nœud « {display_node} » est flottant "
                "ou sans chemin DC vers la masse."
            ),
            targets=[],
            params={"node": display_node},
        )
    return Diagnostic(
        code="SINGULAR_MATRIX",
        message=(
            "Matrice singulière : un nœud du circuit est flottant ou sans chemin DC vers la masse."
        ),
        targets=[],
    )


def _match_non_convergence(
    combined: str,
    lowered: str,
    netlist_result: NetlistResult,
    *,
    component_index: Mapping[str, tuple[str, str]] | None = None,
) -> Diagnostic | None:
    """Detect timestep/iteration convergence failures from ngspice output."""
    if not any(
        phrase in lowered
        for phrase in (
            "timestep too small",
            "gmin stepping failed",
            "source stepping failed",
            "no convergence",
            "did not converge",
            "convergence failed",
            "iteration limit reached",
            "operating point could not be simulated",
            "trouble with",
        )
    ):
        return None

    targets: list[Target] = []
    trouble_match = _TROUBLE_INSTANCE_RE.search(combined) or _ANY_BRANCH_RE.search(combined)
    if trouble_match is not None:
        resolved_index = (
            _build_component_index(netlist_result.components)
            if component_index is None
            else component_index
        )
        resolved_comp = _find_matching_component(
            trouble_match.group(1),
            netlist_result.components,
            component_index=resolved_index,
        )
        if resolved_comp is not None:
            targets = [ComponentTarget(comp=resolved_comp[1])]

    return Diagnostic(
        code="NO_CONVERGENCE",
        message=(
            "La simulation n'a pas convergé "
            "(pas de temps trop petit ou limite d'itérations atteinte)."
        ),
        targets=targets,
    )


def _match_syntax_or_model_error(
    lowered: str,
    stdout: str,
    stderr: str,
) -> Diagnostic | None:
    """Detect SPICE syntax, parameter, or missing-model errors from ngspice output."""
    if not any(
        phrase in lowered
        for phrase in (
            "error on line",
            "error in netlist line",
            "undefined parameter",
            "cannot compute substitute",
            "no such function",
            "could not find a valid modelname",
            "unable to find definition of model",
            "unknown subckt",
            "unknown parameter",
            "circuit not parsed",
            "tstep is invalid",
            "syntax error",
            _NGSPICE_DEFAULT_PARAM_WARNING,
        )
    ):
        return None

    combined = "\n".join(part for part in (stderr, stdout) if part)
    if "undefined parameter" in lowered:
        param_match = _UNDEFINED_PARAM_RE.search(combined)
        if param_match is not None:
            param_name = param_match.group(1).strip()
            return Diagnostic(
                code="SIMULATION_FAILED",
                message=f"Paramètre « {param_name} » non défini dans le circuit.",
                targets=[],
                params={"variant": "undefined_parameter", "name": param_name},
            )
        return Diagnostic(
            code="SIMULATION_FAILED",
            message="Un paramètre utilisé dans le circuit n'est pas défini.",
            targets=[],
            params={"variant": "undefined_parameter"},
        )
    if "no such function" in lowered:
        func_match = _NO_SUCH_FUNCTION_RE.search(combined)
        if func_match is not None:
            func_name = func_match.group(1).strip()
            return Diagnostic(
                code="SIMULATION_FAILED",
                message=f"Fonction « {func_name} » inconnue dans l'expression.",
                targets=[],
                params={"variant": "unknown_function", "name": func_name},
            )
        return Diagnostic(
            code="SIMULATION_FAILED",
            message="Fonction inconnue dans une expression de la netlist.",
            targets=[],
            params={"variant": "unknown_function"},
        )

    summary = _extract_error_summary(stderr, stdout)
    message = (
        f"Erreur dans la netlist SPICE : {summary}"
        if summary
        else "Erreur de syntaxe ou de modèle dans la netlist SPICE."
    )
    params: dict[str, str | float | int] = (
        {"variant": "syntax", "summary": summary} if summary else {"variant": "syntax"}
    )
    return Diagnostic(code="SIMULATION_FAILED", message=message, targets=[], params=params)


def _match_non_positive_definite(
    combined: str,
    netlist_result: NetlistResult,
    *,
    component_index: Mapping[str, tuple[str, str]] | None = None,
) -> Diagnostic:
    """Build a French diagnostic for invalid magnetic couplings (`K*`)."""
    resolved_index = (
        _build_component_index(netlist_result.components)
        if component_index is None
        else component_index
    )

    def _resolve_tokens(tokens: list[str]) -> list[tuple[str, str]]:
        seen_ids: set[str] = set()
        resolved: list[tuple[str, str]] = []
        for token in tokens:
            match = _find_matching_component(
                token,
                netlist_result.components,
                component_index=resolved_index,
            )
            if match is not None and match[1] not in seen_ids:
                seen_ids.add(match[1])
                resolved.append(match)
        return resolved

    out_of_range_tokens = _COUPLING_OUT_OF_RANGE_RE.findall(combined)
    system_match = _NON_POSITIVE_DEFINITE_RE.search(combined)
    system_k_tokens = (
        [tok for tok in system_match.group(1).split() if tok.lower().startswith("k")]
        if system_match is not None
        else []
    )

    params: dict[str, str | float | int] = {"variant": "non_positive_definite"}
    if out_of_range_tokens:
        resolved = _resolve_tokens(out_of_range_tokens) or _resolve_tokens(system_k_tokens)
        targets: list[Target] = [ComponentTarget(comp=cid) for _, cid in resolved]
        names = [sname for sname, _ in resolved]
        if len(names) == 1:
            params["name"] = names[0]
            message = (
                f"Le couplage magnétique « {names[0]} » est invalide "
                "(|K| doit être inférieur ou égal à 1)."
            )
        elif len(names) > 1:
            params["names"] = ", ".join(names)
            message = (
                f"Les couplages magnétiques ({params['names']}) sont invalides "
                "(|K| doit être inférieur ou égal à 1)."
            )
        else:
            message = "Le couplage magnétique est invalide (|K| doit être inférieur ou égal à 1)."
        return Diagnostic(code="SIMULATION_FAILED", message=message, targets=targets, params=params)

    resolved = _resolve_tokens(system_k_tokens)
    targets = [ComponentTarget(comp=cid) for _, cid in resolved]
    names = [sname for sname, _ in resolved]
    if len(names) == 1:
        params["name"] = names[0]
        message = (
            f"Le couplage magnétique « {names[0]} » n'est pas physiquement réalisable "
            "(matrice d'inductances non définie positive)."
        )
    elif len(names) > 1:
        params["names"] = ", ".join(names)
        message = (
            f"Les couplages magnétiques ({params['names']}) ne sont pas physiquement réalisables "
            "ensemble (matrice d'inductances non définie positive)."
        )
    else:
        message = (
            "Les couplages magnétiques ne sont pas physiquement réalisables "
            "(matrice d'inductances non définie positive)."
        )
    return Diagnostic(code="SIMULATION_FAILED", message=message, targets=targets, params=params)


def _match_structural_ngspice_diagnostic(
    stdout: str,
    stderr: str,
    netlist_result: NetlistResult,
    *,
    node_aliases: dict[str, str] | None = None,
    component_index: Mapping[str, tuple[str, str]] | None = None,
) -> Diagnostic | None:
    """Detect structural or default-parameter ngspice failures even on exit code 0."""
    combined = "\n".join(part for part in (stderr, stdout) if part)
    lowered = combined.lower()
    if "non-increasing pwl time points" in lowered:
        pwl_match = _NON_INCREASING_PWL_RE.search(combined)
        targets: list[Target] = []
        params: dict[str, str | float | int] = {"variant": "pwl_non_increasing"}
        message = "Les instants de la source PWL doivent être strictement croissants."
        if pwl_match is not None:
            resolved_index = (
                _build_component_index(netlist_result.components)
                if component_index is None
                else component_index
            )
            resolved_comp = _find_matching_component(
                pwl_match.group(1),
                netlist_result.components,
                component_index=resolved_index,
            )
            if resolved_comp is not None:
                spice_name, comp_id = resolved_comp
                targets = [ComponentTarget(comp=comp_id)]
                params["name"] = spice_name
                message = (
                    f"Les instants de la source PWL « {spice_name} » "
                    "doivent être strictement croissants."
                )
        return Diagnostic(code="SIMULATION_FAILED", message=message, targets=targets, params=params)
    if "is not positive definite" in lowered:
        return _match_non_positive_definite(
            combined,
            netlist_result,
            component_index=component_index,
        )
    loop_diag = _match_voltage_loop(
        combined,
        lowered,
        netlist_result,
        component_index=component_index,
    )
    if loop_diag is not None:
        return loop_diag
    singular_diag = _match_singular_matrix(
        combined, lowered, netlist_result, node_aliases=node_aliases
    )
    if singular_diag is not None:
        return singular_diag
    if _NGSPICE_DEFAULT_PARAM_WARNING in lowered:
        return _match_syntax_or_model_error(lowered, stdout, stderr)
    return None


def _match_ngspice_diagnostic(
    stdout: str,
    stderr: str,
    netlist_result: NetlistResult,
    *,
    node_aliases: dict[str, str] | None = None,
    component_index: Mapping[str, tuple[str, str]] | None = None,
) -> Diagnostic | None:
    """Translate known ngspice stderr/stdout errors into a French Diagnostic."""
    resolved_index = (
        _build_component_index(netlist_result.components)
        if component_index is None
        else component_index
    )
    structural = _match_structural_ngspice_diagnostic(
        stdout,
        stderr,
        netlist_result,
        node_aliases=node_aliases,
        component_index=resolved_index,
    )
    if structural is not None:
        return structural

    combined = "\n".join(part for part in (stderr, stdout) if part)
    lowered = combined.lower()
    convergence = _match_non_convergence(
        combined,
        lowered,
        netlist_result,
        component_index=resolved_index,
    )
    if convergence is not None:
        return convergence

    return _match_syntax_or_model_error(lowered, stdout, stderr)


def _build_failure_diagnostic(
    stdout: str,
    stderr: str,
    returncode: int,
    netlist_result: NetlistResult,
    *,
    node_aliases: dict[str, str] | None = None,
    component_index: Mapping[str, tuple[str, str]] | None = None,
) -> Diagnostic:
    """Return a known ngspice Diagnostic or a generic French failure message."""
    resolved_index = (
        _build_component_index(netlist_result.components)
        if component_index is None
        else component_index
    )
    matched = _match_ngspice_diagnostic(
        stdout,
        stderr,
        netlist_result,
        node_aliases=node_aliases,
        component_index=resolved_index,
    )
    if matched is not None:
        return matched
    summary = _extract_error_summary(stderr, stdout)
    message = (
        f"Échec de la simulation ngspice (code {returncode}) : {summary}"
        if summary
        else f"Échec de la simulation ngspice (code {returncode})."
    )
    params: dict[str, str | float | int] = (
        {"variant": "exit_code", "returncode": returncode, "summary": summary}
        if summary
        else {"variant": "exit_code", "returncode": returncode}
    )
    return Diagnostic(code="SIMULATION_FAILED", message=message, targets=[], params=params)


@functools.lru_cache(maxsize=16)
def _find_spice_scripts_dir(executable: Path) -> Path | None:
    """Return the ngspice scripts directory when ``spinit`` exists under the vendor root."""
    resolved = executable.resolve()
    for vendor_root in (resolved.parent.parent, resolved.parent):
        scripts_dir = vendor_root / "share" / "ngspice" / "scripts"
        if (scripts_dir / "spinit").is_file():
            return scripts_dir
    return None


class _JobObjectBasicLimitInformation(ctypes.Structure):
    """Windows JOBOBJECT_BASIC_LIMIT_INFORMATION structure."""

    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_int64),
        ("PerJobUserTimeLimit", ctypes.c_int64),
        ("LimitFlags", ctypes.c_uint32),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", ctypes.c_uint32),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", ctypes.c_uint32),
        ("SchedulingClass", ctypes.c_uint32),
    ]


class _IoCounters(ctypes.Structure):
    """Windows IO_COUNTERS structure."""

    _fields_ = [
        ("ReadOperationCount", ctypes.c_uint64),
        ("WriteOperationCount", ctypes.c_uint64),
        ("OtherOperationCount", ctypes.c_uint64),
        ("ReadTransferCount", ctypes.c_uint64),
        ("WriteTransferCount", ctypes.c_uint64),
        ("OtherTransferCount", ctypes.c_uint64),
    ]


class _JobObjectExtendedLimitInformation(ctypes.Structure):
    """Windows JOBOBJECT_EXTENDED_LIMIT_INFORMATION structure."""

    _fields_ = [
        ("BasicLimitInformation", _JobObjectBasicLimitInformation),
        ("IoInfo", _IoCounters),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


def _configure_job_kernel32(kernel32: object) -> None:
    """Configure ctypes argtypes/restype on real Win32 functions to avoid HANDLE truncation."""
    func_ptr_type = getattr(ctypes, "_FuncPtr", None)
    if func_ptr_type is None:
        return
    create_fn = getattr(kernel32, "CreateJobObjectW", None)
    if isinstance(create_fn, func_ptr_type):
        create_fn.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p]
        create_fn.restype = ctypes.c_void_p
    set_fn = getattr(kernel32, "SetInformationJobObject", None)
    if isinstance(set_fn, func_ptr_type):
        set_fn.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
        set_fn.restype = ctypes.c_int
    assign_fn = getattr(kernel32, "AssignProcessToJobObject", None)
    if isinstance(assign_fn, func_ptr_type):
        assign_fn.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        assign_fn.restype = ctypes.c_int
    open_fn = getattr(kernel32, "OpenProcess", None)
    if isinstance(open_fn, func_ptr_type):
        open_fn.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
        open_fn.restype = ctypes.c_void_p
    close_fn = getattr(kernel32, "CloseHandle", None)
    if isinstance(close_fn, func_ptr_type):
        close_fn.argtypes = [ctypes.c_void_p]
        close_fn.restype = ctypes.c_int


@contextlib.contextmanager
def _windows_job_object(proc: object) -> Iterator[None]:
    """Attach a Windows Job Object (KILL_ON_JOB_CLOSE) to ``proc`` on a best-effort basis."""
    if sys.platform != "win32":
        yield
        return

    win_dll = getattr(ctypes, "WinDLL", None)
    if win_dll is None:
        yield
        return
    kernel32 = win_dll("kernel32", use_last_error=True)

    raw_handle = getattr(proc, "_handle", None)
    pid = getattr(proc, "pid", None)
    if raw_handle is None and not (isinstance(pid, int) and not isinstance(pid, bool)):
        yield
        return

    job_handle: int | None = None
    try:
        _configure_job_kernel32(kernel32)
        created = kernel32.CreateJobObjectW(None, None)
        if not created:
            yield
            return
        job_handle = int(created)

        info = _JobObjectExtendedLimitInformation()
        info.BasicLimitInformation.LimitFlags = _JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not kernel32.SetInformationJobObject(
            job_handle,
            _JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
            ctypes.byref(info),
            ctypes.sizeof(info),
        ):
            kernel32.CloseHandle(job_handle)
            job_handle = None
        else:
            opened_proc_handle: int | None = None
            assigned = False
            try:
                if raw_handle is not None:
                    proc_handle: int | None = int(raw_handle)
                else:
                    open_process = getattr(kernel32, "OpenProcess", None)
                    opened = (
                        open_process(_PROCESS_SET_QUOTA | _PROCESS_TERMINATE, False, pid)
                        if open_process is not None
                        else None
                    )
                    if opened:
                        opened_proc_handle = int(opened)
                        proc_handle = opened_proc_handle
                    else:
                        proc_handle = None
                if proc_handle is not None:
                    assigned = bool(kernel32.AssignProcessToJobObject(job_handle, proc_handle))
            finally:
                if opened_proc_handle is not None:
                    with contextlib.suppress(OSError, AttributeError, TypeError, ValueError):
                        kernel32.CloseHandle(opened_proc_handle)
            if not assigned:
                kernel32.CloseHandle(job_handle)
                job_handle = None
    except (OSError, AttributeError, TypeError, ValueError, ctypes.ArgumentError):
        if job_handle is not None:
            with contextlib.suppress(OSError, AttributeError, TypeError, ValueError):
                kernel32.CloseHandle(job_handle)
            job_handle = None

    try:
        yield
    finally:
        if job_handle is not None:
            with contextlib.suppress(OSError, AttributeError, TypeError, ValueError):
                kernel32.CloseHandle(job_handle)


def _build_ngspice_env(executable: Path) -> dict[str, str]:
    """Build a minimal sanitized environment for batch ngspice execution."""
    env: dict[str, str] = {}
    for key in _NGSPICE_ENV_ALLOWLIST:
        val = os.environ.get(key)
        if val is not None:
            env[key] = val
    scripts_dir = _find_spice_scripts_dir(executable)
    if scripts_dir is not None:
        env["SPICE_SCRIPTS"] = str(scripts_dir)
    return env


def _build_progress(
    analysis: Analysis,
    value: float,
    *,
    dc_unit: str = "V",
) -> SimulationProgress | None:
    """Convert a raw ngspice ``Reference value`` into a ``SimulationProgress`` (#242)."""
    if not math.isfinite(value):
        return None
    if isinstance(analysis, OpAnalysis):
        return None
    if isinstance(analysis, TranAnalysis):
        target = analysis.stop_time
        fraction = max(0.0, min(1.0, value / target)) if target > 0 else None
        return SimulationProgress(fraction=fraction, value=value, target=target, unit="s")
    if isinstance(analysis, AcAnalysis):
        if value <= 0:
            return None
        start, stop = analysis.start_frequency, analysis.stop_frequency
        if start > 0 and stop > start:
            fraction: float | None = max(
                0.0, min(1.0, math.log(value / start) / math.log(stop / start))
            )
        elif stop == start:
            fraction = 1.0 if value >= stop else 0.0
        else:
            fraction = None
        return SimulationProgress(fraction=fraction, value=value, target=stop, unit="Hz")
    if isinstance(analysis, DcAnalysis):
        span = analysis.stop - analysis.start
        fraction = max(0.0, min(1.0, (value - analysis.start) / span)) if span != 0 else 1.0
        return SimulationProgress(
            fraction=fraction, value=value, target=analysis.stop, unit=dc_unit
        )
    return None


def _extract_progress_values(
    chunk_text: str,
    carry: str,
    *,
    final: bool = False,
) -> tuple[list[float], str]:
    """Extract ``Reference value`` floats from ``\\r``/``\\n``-delimited ngspice output."""
    combined = carry + chunk_text
    parts = _LINE_BREAK_RE.split(combined)
    if final:
        segments = parts
        next_carry = ""
    else:
        segments = parts[:-1]
        next_carry = parts[-1]
    values: list[float] = []
    for segment in segments:
        match = _REFERENCE_VALUE_RE.search(segment)
        if match is not None:
            values.append(float(match.group(1)))
    return values, next_carry


def _terminate_process(proc: subprocess.Popen[str]) -> None:
    """Kill a running ngspice subprocess and drain/wait so Windows releases file locks."""
    with contextlib.suppress(OSError):
        proc.kill()
    try:
        proc.communicate(timeout=2.0)
    except (OSError, subprocess.TimeoutExpired):
        with contextlib.suppress(OSError, subprocess.TimeoutExpired):
            proc.wait(timeout=1.0)


def _terminate_streaming_process(
    proc: subprocess.Popen[bytes],
    stdout_thread: threading.Thread,
    stderr_thread: threading.Thread,
) -> None:
    """Kill a streaming ngspice subprocess and join reader threads to release Windows locks."""
    with contextlib.suppress(OSError):
        proc.kill()
    with contextlib.suppress(OSError, subprocess.TimeoutExpired):
        proc.wait(timeout=2.0)
    stdout_thread.join(timeout=2.0)
    stderr_thread.join(timeout=2.0)
    for pipe in (proc.stdout, proc.stderr):
        if pipe is not None:
            with contextlib.suppress(OSError):
                pipe.close()


def _check_raw_size_exceeded(raw_path: Path | None, max_raw_bytes: int | None) -> int | None:
    """Return observed rawfile size if it exceeds ``max_raw_bytes``, else ``None``."""
    if raw_path is None or max_raw_bytes is None:
        return None
    try:
        size = raw_path.stat().st_size
    except OSError:
        return None
    return size if size > max_raw_bytes else None


def _observed_raw_bytes_after_abort(raw_path: Path, max_raw_bytes: int) -> int:
    """Return final on-disk size of ``raw_path`` after abort, or ``max_raw_bytes + 1``."""
    try:
        return raw_path.stat().st_size
    except OSError:
        return max_raw_bytes + 1


def _run_ngspice_subprocess_streaming(
    cmd: list[str],
    *,
    cwd: Path,
    env: dict[str, str],
    creationflags: int,
    timeout: float,
    cancel_event: threading.Event | None,
    on_stdout_progress: Callable[[float], None] | None = None,
    raw_path: Path | None = None,
    max_raw_bytes: int | None = None,
) -> tuple[int, str, str, str | None]:
    """Execute ngspice unbuffered in binary mode for live progress and/or raw size monitoring."""
    proc = subprocess.Popen(
        cmd,
        cwd=cwd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        bufsize=0,
        env=env,
        creationflags=creationflags,
        shell=False,
    )
    stdout_chunks: list[bytes] = []
    stderr_chunks: list[bytes] = []
    aborted = threading.Event()

    def _emit_progress(values: list[float]) -> None:
        if (
            on_stdout_progress is None
            or aborted.is_set()
            or (cancel_event is not None and cancel_event.is_set())
        ):
            return
        for val in values:
            # Never let a failing callback stop stdout draining and deadlock ngspice.
            with contextlib.suppress(Exception):
                on_stdout_progress(val)

    def _read_stdout() -> None:
        pipe = proc.stdout
        if pipe is None:
            return
        if on_stdout_progress is None:
            with contextlib.suppress(OSError):
                while True:
                    chunk = pipe.read(_STREAM_READ_CHUNK_BYTES)
                    if not chunk:
                        break
                    stdout_chunks.append(chunk)
            return
        decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        carry = ""
        try:
            while True:
                chunk = pipe.read(_STREAM_READ_CHUNK_BYTES)
                if not chunk:
                    break
                stdout_chunks.append(chunk)
                text = decoder.decode(chunk, final=False)
                values, carry = _extract_progress_values(text, carry, final=False)
                _emit_progress(values)
            tail = decoder.decode(b"", final=True)
            values, _ = _extract_progress_values(tail, carry, final=True)
            _emit_progress(values)
        except OSError:
            pass

    def _read_stderr() -> None:
        pipe = proc.stderr
        if pipe is None:
            return
        with contextlib.suppress(OSError):
            while True:
                chunk = pipe.read(_STREAM_READ_CHUNK_BYTES)
                if not chunk:
                    break
                stderr_chunks.append(chunk)

    stdout_thread = threading.Thread(target=_read_stdout, daemon=True)
    stderr_thread = threading.Thread(target=_read_stderr, daemon=True)
    stdout_thread.start()
    stderr_thread.start()

    deadline = time.monotonic() + timeout
    poll_interval = _CANCEL_POLL_INITIAL_SECONDS
    monitor_raw = raw_path is not None and max_raw_bytes is not None
    need_polling = cancel_event is not None or monitor_raw
    max_poll = (
        _CANCEL_POLL_INTERVAL_SECONDS
        if cancel_event is not None
        else _RAW_SIZE_POLL_INTERVAL_SECONDS
    )

    with _windows_job_object(proc):
        while True:
            if cancel_event is not None and cancel_event.is_set():
                aborted.set()
                _terminate_streaming_process(proc, stdout_thread, stderr_thread)
                return -1, "", "", "cancelled"
            if _check_raw_size_exceeded(raw_path, max_raw_bytes) is not None:
                aborted.set()
                _terminate_streaming_process(proc, stdout_thread, stderr_thread)
                return -1, "", "", "raw_too_large"
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                aborted.set()
                _terminate_streaming_process(proc, stdout_thread, stderr_thread)
                return -1, "", "", "timeout"
            step_timeout = min(poll_interval, remaining) if need_polling else remaining
            try:
                proc.wait(timeout=step_timeout)
                break
            except subprocess.TimeoutExpired:
                if not need_polling:
                    aborted.set()
                    _terminate_streaming_process(proc, stdout_thread, stderr_thread)
                    return -1, "", "", "timeout"
                poll_interval = min(poll_interval * 2.0, max_poll)

        stdout_thread.join(timeout=5.0)
        stderr_thread.join(timeout=5.0)
        for pipe in (proc.stdout, proc.stderr):
            if pipe is not None:
                with contextlib.suppress(OSError):
                    pipe.close()

    stdout_text = (
        b"".join(stdout_chunks)
        .decode("utf-8", errors="replace")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
    )
    stderr_text = (
        b"".join(stderr_chunks)
        .decode("utf-8", errors="replace")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
    )
    returncode = 0 if proc.returncode is None else proc.returncode
    return returncode, stdout_text, stderr_text, None


def _run_ngspice_subprocess(
    cmd: list[str],
    *,
    cwd: Path,
    env: dict[str, str],
    creationflags: int,
    timeout: float,
    cancel_event: threading.Event | None,
    on_stdout_progress: Callable[[float], None] | None = None,
    raw_path: Path | None = None,
    max_raw_bytes: int | None = None,
) -> tuple[int, str, str, str | None]:
    """Execute ngspice via Popen, supporting cancellation, timeout, live progress, and raw size cap.

    Returns ``(returncode, stdout, stderr, failure_kind)`` where ``failure_kind`` is
    ``None``, ``"cancelled"``, ``"timeout"``, or ``"raw_too_large"``.
    """
    if on_stdout_progress is not None or (raw_path is not None and max_raw_bytes is not None):
        return _run_ngspice_subprocess_streaming(
            cmd,
            cwd=cwd,
            env=env,
            creationflags=creationflags,
            timeout=timeout,
            cancel_event=cancel_event,
            on_stdout_progress=on_stdout_progress,
            raw_path=raw_path,
            max_raw_bytes=max_raw_bytes,
        )
    proc = subprocess.Popen(
        cmd,
        cwd=cwd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        creationflags=creationflags,
        shell=False,
    )
    deadline = time.monotonic() + timeout
    poll_interval = _CANCEL_POLL_INITIAL_SECONDS
    with _windows_job_object(proc):
        while True:
            if cancel_event is not None and cancel_event.is_set():
                _terminate_process(proc)
                return -1, "", "", "cancelled"
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                _terminate_process(proc)
                return -1, "", "", "timeout"
            step_timeout = min(poll_interval, remaining) if cancel_event is not None else remaining
            try:
                stdout_text, stderr_text = proc.communicate(timeout=step_timeout)
                returncode = 0 if proc.returncode is None else proc.returncode
                return returncode, stdout_text or "", stderr_text or "", None
            except subprocess.TimeoutExpired:
                if cancel_event is None:
                    _terminate_process(proc)
                    return -1, "", "", "timeout"
                poll_interval = min(poll_interval * 2.0, _CANCEL_POLL_INTERVAL_SECONDS)


def _run_raw_ngspice_job(
    prepared_netlist: str,
    netlist_result: NetlistResult,
    *,
    timeout: float,
    ngspice_path: Path | None,
    max_raw_bytes: int,
    cancel_event: threading.Event | None,
    node_aliases: Mapping[str, str] | None = None,
    num_threads: int = 1,
    on_stdout_progress: Callable[[float], None] | None = None,
    available_ram_bytes: int | None = None,
) -> tuple[bytes | None, list[Diagnostic], str, str]:
    """Execute ngspice on a prepared netlist and return ``(raw_bytes, errors, stdout, stderr)``."""
    if ngspice_path is None:
        try:
            executable = locate_ngspice()
        except NgspiceNotFoundError:
            return (
                None,
                [
                    Diagnostic(
                        code="SIMULATION_FAILED",
                        message=(
                            "Le simulateur ngspice est introuvable. "
                            "Vérifiez son installation dans backend/vendor/ngspice/."
                        ),
                        params={"variant": "ngspice_not_found"},
                    )
                ],
                "",
                "",
            )
    else:
        executable = ngspice_path

    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
    env = _build_ngspice_env(executable)

    with tempfile.TemporaryDirectory(
        prefix="psice_ngspice_", ignore_cleanup_errors=True
    ) as tmp_dir:
        tmp_path = Path(tmp_dir)
        circuit_path = tmp_path / _CIRCUIT_FILENAME
        raw_path = tmp_path / _RAWFILE_FILENAME
        circuit_path.write_text(prepared_netlist, encoding="utf-8", newline="\n")

        try:
            returncode, stdout_text, stderr_text, failure_kind = _run_ngspice_subprocess(
                [
                    str(executable),
                    "-n",
                    "-D",
                    f"num_threads={num_threads}",
                    "-b",
                    _CIRCUIT_FILENAME,
                    "-r",
                    _RAWFILE_FILENAME,
                ],
                cwd=tmp_path,
                env=env,
                creationflags=creationflags,
                timeout=timeout,
                cancel_event=cancel_event,
                on_stdout_progress=on_stdout_progress,
                raw_path=raw_path,
                max_raw_bytes=max_raw_bytes,
            )
        except OSError as exc:
            return (
                None,
                [
                    Diagnostic(
                        code="SIMULATION_FAILED",
                        message=f"Impossible d'exécuter le simulateur ngspice : {exc}.",
                        params={"variant": "os_error", "detail": str(exc)},
                    )
                ],
                "",
                "",
            )

        if failure_kind == "cancelled":
            return (
                None,
                [
                    Diagnostic(
                        code="SIMULATION_FAILED",
                        message="La simulation a été annulée.",
                        params={"variant": "cancelled"},
                    )
                ],
                stdout_text,
                stderr_text,
            )

        if failure_kind == "timeout":
            return (
                None,
                [
                    Diagnostic(
                        code="SIMULATION_TIMEOUT",
                        message=(
                            f"La simulation ngspice a dépassé le délai maximal de {timeout:g} s "
                            "et a été interrompue."
                        ),
                        params={"timeout": timeout},
                    )
                ],
                stdout_text,
                stderr_text,
            )

        if failure_kind == "raw_too_large":
            observed_bytes = _observed_raw_bytes_after_abort(raw_path, max_raw_bytes)
            return (
                None,
                [
                    build_raw_too_large_diagnostic(
                        observed_bytes,
                        max_raw_bytes,
                        available_ram_bytes,
                        estimated=False,
                    )
                ],
                stdout_text,
                stderr_text,
            )

        if returncode != 0:
            diagnostic = _build_failure_diagnostic(
                stdout_text,
                stderr_text,
                returncode,
                netlist_result,
                node_aliases=node_aliases,
            )
            return None, [diagnostic], stdout_text, stderr_text

        structural_diagnostic = _match_structural_ngspice_diagnostic(
            stdout_text,
            stderr_text,
            netlist_result,
            node_aliases=node_aliases,
        )
        if structural_diagnostic is not None:
            return None, [structural_diagnostic], stdout_text, stderr_text

        try:
            is_raw_file = raw_path.is_file()
            raw_size = raw_path.stat().st_size if is_raw_file else 0
        except OSError as exc:
            return (
                None,
                [
                    Diagnostic(
                        code="SIMULATION_FAILED",
                        message=(
                            "Impossible d'inspecter le fichier de résultats produit par "
                            f"ngspice : {exc}."
                        ),
                        params={"variant": "raw_inspect_error", "detail": str(exc)},
                    )
                ],
                stdout_text,
                stderr_text,
            )

        if not is_raw_file:
            diagnostic = _match_ngspice_diagnostic(
                stdout_text,
                stderr_text,
                netlist_result,
                node_aliases=node_aliases,
            )
            if diagnostic is not None:
                return None, [diagnostic], stdout_text, stderr_text
            summary = _extract_error_summary(stderr_text, stdout_text)
            message = (
                "La simulation ngspice s'est terminée sans produire de fichier de résultats : "
                f"{summary}"
                if summary
                else "La simulation ngspice s'est terminée sans produire de fichier de résultats."
            )
            no_raw_params: dict[str, str | float | int] = (
                {"variant": "no_raw_file", "summary": summary}
                if summary
                else {"variant": "no_raw_file"}
            )
            return (
                None,
                [
                    Diagnostic(
                        code="SIMULATION_FAILED",
                        message=message,
                        params=no_raw_params,
                    )
                ],
                stdout_text,
                stderr_text,
            )

        if raw_size > max_raw_bytes:
            return (
                None,
                [build_raw_too_large_diagnostic(raw_size, max_raw_bytes, available_ram_bytes)],
                stdout_text,
                stderr_text,
            )

        try:
            raw_bytes = raw_path.read_bytes()
        except OSError as exc:
            return (
                None,
                [
                    Diagnostic(
                        code="SIMULATION_FAILED",
                        message=f"Impossible de lire les résultats produits par ngspice : {exc}.",
                        params={"variant": "raw_read_error", "detail": str(exc)},
                    )
                ],
                stdout_text,
                stderr_text,
            )

    return raw_bytes, [], stdout_text, stderr_text


def run_simulation(
    netlist_result: NetlistResult,
    analysis: Analysis,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    ngspice_path: Path | None = None,
    max_points: int | None = None,
    max_raw_bytes: int | None = None,
    cancel_event: threading.Event | None = None,
    on_progress: ProgressCallback | None = None,
) -> SimulationResult:
    """Execute a SPICE netlist with ngspice in an isolated temporary directory.

    Predictable errors (netlist errors, unsafe directives, oversized inputs/outputs,
    missing binary, timeout, ngspice failure, or malformed output) are returned inside
    ``SimulationResult.errors`` as French ``Diagnostic`` entries rather than raising
    exceptions.
    """
    warnings = list(netlist_result.warnings)

    if netlist_result.errors:
        return SimulationResult(
            analysis=analysis.kind,
            errors=list(netlist_result.errors),
            warnings=warnings,
        )

    if not netlist_result.netlist.strip():
        return _error_result(
            analysis,
            "SIMULATION_FAILED",
            "La netlist SPICE est vide.",
            warnings,
            params={"variant": "empty_netlist"},
        )

    if not isinstance(analysis, OpAnalysis | TranAnalysis | DcAnalysis | AcAnalysis):
        return _error_result(
            analysis,
            "SIMULATION_FAILED",
            f"Le type d'analyse « {analysis.kind} » n'est pas encore pris en charge.",
            warnings,
            params={"variant": "unsupported_analysis", "kind": analysis.kind},
        )

    if not _is_positive_finite(timeout):
        return _error_result(
            analysis,
            "SIMULATION_FAILED",
            "Le délai maximal de simulation doit être strictement positif.",
            warnings,
            params={"variant": "bad_timeout"},
        )

    if max_points is not None and not _is_positive_int(max_points):
        return _error_result(
            analysis,
            "SIMULATION_FAILED",
            "Le nombre maximal de points de mesure doit être strictement positif.",
            warnings,
            params={"variant": "bad_max_points"},
        )

    if max_raw_bytes is not None and not _is_positive_int(max_raw_bytes):
        return _error_result(
            analysis,
            "SIMULATION_FAILED",
            "La taille maximale du fichier de résultats doit être strictement positive.",
            warnings,
            params={"variant": "bad_max_raw_bytes"},
        )

    analysis_error = _validate_analysis_parameters(analysis)
    if analysis_error is not None:
        return _error_result(
            analysis,
            "SIMULATION_FAILED",
            analysis_error,
            warnings,
        )

    if cancel_event is not None and cancel_event.is_set():
        return _error_result(
            analysis,
            "SIMULATION_FAILED",
            "La simulation a été annulée.",
            warnings,
            params={"variant": "cancelled"},
        )

    netlist_bytes = len(netlist_result.netlist.encode("utf-8"))
    if netlist_bytes > MAX_NETLIST_BYTES:
        return _error_result(
            analysis,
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
        _validate_netlist_and_components_safety(netlist_result)
    except UnsafeNetlistError as exc:
        return _error_result(
            analysis,
            "SIMULATION_FAILED",
            exc.user_message,
            warnings,
        )

    if (
        isinstance(analysis, AcAnalysis)
        and resolve_source_name(analysis.input_source_id, netlist_result) is None
    ):
        return _error_result(
            analysis,
            "AC_SOURCE_NOT_FOUND",
            "La source d'entrée de l'analyse AC est introuvable dans la netlist.",
            warnings,
            params={"variant": "not_in_netlist"},
        )

    dc_unit = "V"
    if isinstance(analysis, DcAnalysis):
        dc_source_name = resolve_source_name(analysis.source_id, netlist_result)
        if dc_source_name is None:
            return _error_result(
                analysis,
                "DC_SOURCE_NOT_FOUND",
                "La source balayée de l'analyse DC est introuvable dans la netlist.",
                warnings,
                params={"variant": "not_in_netlist"},
            )
        if dc_source_name.strip().upper().startswith("I"):
            dc_unit = "A"

    normalized = netlist_result.netlist.replace("\r\n", "\n").replace("\r", "\n")
    raw_lines = normalized.splitlines()
    blocks = _parse_body_blocks(raw_lines)
    directive_error = _validate_top_level_directives(blocks, analysis, netlist_result)
    if directive_error is not None:
        return _error_result(
            analysis,
            "SIMULATION_FAILED",
            directive_error,
            warnings,
        )

    try:
        prepared_netlist, current_aliases, node_aliases = _prepare_netlist_for_execution(
            netlist_result,
            analysis=analysis,
            _raw_lines=raw_lines,
            _blocks=blocks,
            _already_validated=True,
        )
    except UnsafeNetlistError as exc:
        return _error_result(
            analysis,
            "SIMULATION_FAILED",
            exc.user_message,
            warnings,
        )

    effective_max_raw_bytes, available_ram_bytes = resolve_max_raw_bytes(max_raw_bytes)
    if max_raw_bytes is None:
        estimated_bytes = estimate_rawfile_bytes(
            analysis,
            _estimate_saved_vector_count(netlist_result),
        )
        if estimated_bytes is not None and estimated_bytes > effective_max_raw_bytes:
            return SimulationResult(
                analysis=analysis.kind,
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

    if ngspice_path is None:
        try:
            executable = locate_ngspice()
        except NgspiceNotFoundError:
            return _error_result(
                analysis,
                "SIMULATION_FAILED",
                "Le simulateur ngspice est introuvable. "
                "Vérifiez son installation dans backend/vendor/ngspice/.",
                warnings,
                params={"variant": "ngspice_not_found"},
            )
    else:
        executable = ngspice_path

    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
    env = _build_ngspice_env(executable)
    num_threads = _select_ngspice_threads(blocks, analysis)

    on_stdout_progress: Callable[[float], None] | None = None
    if on_progress is not None and not isinstance(analysis, OpAnalysis):

        def _on_reference_value(value: float) -> None:
            progress = _build_progress(analysis, value, dc_unit=dc_unit)
            if progress is not None:
                on_progress(progress)

        on_stdout_progress = _on_reference_value

    with tempfile.TemporaryDirectory(
        prefix="psice_ngspice_", ignore_cleanup_errors=True
    ) as tmp_dir:
        tmp_path = Path(tmp_dir)
        circuit_path = tmp_path / _CIRCUIT_FILENAME
        raw_path = tmp_path / _RAWFILE_FILENAME
        circuit_path.write_text(prepared_netlist, encoding="utf-8", newline="\n")

        try:
            returncode, stdout_text, stderr_text, failure_kind = _run_ngspice_subprocess(
                [
                    str(executable),
                    "-n",
                    "-D",
                    f"num_threads={num_threads}",
                    "-b",
                    _CIRCUIT_FILENAME,
                    "-r",
                    _RAWFILE_FILENAME,
                ],
                cwd=tmp_path,
                env=env,
                creationflags=creationflags,
                timeout=timeout,
                cancel_event=cancel_event,
                on_stdout_progress=on_stdout_progress,
                raw_path=raw_path,
                max_raw_bytes=effective_max_raw_bytes,
            )
        except OSError as exc:
            return _error_result(
                analysis,
                "SIMULATION_FAILED",
                f"Impossible d'exécuter le simulateur ngspice : {exc}.",
                warnings,
                params={"variant": "os_error", "detail": str(exc)},
            )

        if failure_kind == "cancelled":
            return _error_result(
                analysis,
                "SIMULATION_FAILED",
                "La simulation a été annulée.",
                warnings,
                params={"variant": "cancelled"},
            )

        if failure_kind == "timeout":
            return _error_result(
                analysis,
                "SIMULATION_TIMEOUT",
                f"La simulation ngspice a dépassé le délai maximal de {timeout:g} s "
                "et a été interrompue.",
                warnings,
                params={"timeout": timeout},
            )

        if failure_kind == "raw_too_large":
            observed_bytes = _observed_raw_bytes_after_abort(raw_path, effective_max_raw_bytes)
            return SimulationResult(
                analysis=analysis.kind,
                errors=[
                    build_raw_too_large_diagnostic(
                        observed_bytes,
                        effective_max_raw_bytes,
                        available_ram_bytes,
                        estimated=False,
                    )
                ],
                warnings=warnings,
            )

        if returncode != 0:
            diagnostic = _build_failure_diagnostic(
                stdout_text,
                stderr_text,
                returncode,
                netlist_result,
                node_aliases=node_aliases or None,
            )
            return SimulationResult(
                analysis=analysis.kind,
                errors=[diagnostic],
                warnings=warnings,
            )

        structural_diagnostic = _match_structural_ngspice_diagnostic(
            stdout_text,
            stderr_text,
            netlist_result,
            node_aliases=node_aliases or None,
        )
        if structural_diagnostic is not None:
            return SimulationResult(
                analysis=analysis.kind,
                errors=[structural_diagnostic],
                warnings=warnings,
            )

        try:
            is_raw_file = raw_path.is_file()
            raw_size = raw_path.stat().st_size if is_raw_file else 0
        except OSError as exc:
            return _error_result(
                analysis,
                "SIMULATION_FAILED",
                f"Impossible d'inspecter le fichier de résultats produit par ngspice : {exc}.",
                warnings,
                params={"variant": "raw_inspect_error", "detail": str(exc)},
            )

        if not is_raw_file:
            diagnostic = _match_ngspice_diagnostic(
                stdout_text,
                stderr_text,
                netlist_result,
                node_aliases=node_aliases or None,
            )
            if diagnostic is not None:
                return SimulationResult(
                    analysis=analysis.kind,
                    errors=[diagnostic],
                    warnings=warnings,
                )
            summary = _extract_error_summary(stderr_text, stdout_text)
            message = (
                "La simulation ngspice s'est terminée sans produire de fichier de résultats : "
                f"{summary}"
                if summary
                else "La simulation ngspice s'est terminée sans produire de fichier de résultats."
            )
            no_raw_params: dict[str, str | float | int] = (
                {"variant": "no_raw_file", "summary": summary}
                if summary
                else {"variant": "no_raw_file"}
            )
            return _error_result(
                analysis,
                "SIMULATION_FAILED",
                message,
                warnings,
                params=no_raw_params,
            )

        if raw_size > effective_max_raw_bytes:
            return SimulationResult(
                analysis=analysis.kind,
                errors=[
                    build_raw_too_large_diagnostic(
                        raw_size,
                        effective_max_raw_bytes,
                        available_ram_bytes,
                    )
                ],
                warnings=warnings,
            )

        try:
            raw_bytes = raw_path.read_bytes()
        except OSError as exc:
            return _error_result(
                analysis,
                "SIMULATION_FAILED",
                f"Impossible de lire les résultats produits par ngspice : {exc}.",
                warnings,
                params={"variant": "raw_read_error", "detail": str(exc)},
            )

    parsed = parse_ngspice_output(
        raw_bytes,
        netlist_result,
        analysis,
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
                analysis=analysis.kind,
                errors=[diagnostic],
                warnings=warnings,
            )
        summary = _extract_error_summary(stderr_text, stdout_text)
        if summary:
            return _error_result(
                analysis,
                "SIMULATION_FAILED",
                f"{parsed.errors[0].message} : {summary}",
                warnings,
            )

    return parsed
