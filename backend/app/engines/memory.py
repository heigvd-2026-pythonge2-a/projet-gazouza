"""Available RAM detection and dynamic simulation result size limits."""

import ctypes
import math
import os
import sys
from pathlib import Path

from app.models.netlist import Diagnostic
from app.models.simulation import (
    AcAnalysis,
    Analysis,
    DcAnalysis,
    OpAnalysis,
    TranAnalysis,
)

# Measured on 200k-point 10-vector binary .raw: parse_raw_binary ~4.00x, SimulationResult ~5.00x,
# model_dump_json() ~2.60x of raw_bytes (backend ~11.20x + HTTP ~2.6x + WebView2/V8 ~5x => ~19x).
# V8 v8::String::kMaxLength (~512 MiB) / 2.60 ~= 197 MiB worst-case JSON limit.
DEFAULT_MAX_RAWFILE_BYTES: int = 128 * 1024 * 1024
MIN_RAWFILE_BYTES: int = 16 * 1024 * 1024
MAX_RAWFILE_CEILING_BYTES: int = 192 * 1024 * 1024
RAM_TO_RAW_FACTOR: int = 20
MAX_ESTIMATED_BYTES: int = (
    1024**5
)  # 1 PiB: safely above any RAM/ceiling and below JS MAX_SAFE_INTEGER

_DEFAULT_TRAN_POINTS: int = 1001


class _MemoryStatusEx(ctypes.Structure):
    """Windows MEMORYSTATUSEX structure for GlobalMemoryStatusEx."""

    _fields_ = [
        ("dwLength", ctypes.c_uint32),
        ("dwMemoryLoad", ctypes.c_uint32),
        ("ullTotalPhys", ctypes.c_uint64),
        ("ullAvailPhys", ctypes.c_uint64),
        ("ullTotalPageFile", ctypes.c_uint64),
        ("ullAvailPageFile", ctypes.c_uint64),
        ("ullTotalVirtual", ctypes.c_uint64),
        ("ullAvailVirtual", ctypes.c_uint64),
        ("ullAvailExtendedVirtual", ctypes.c_uint64),
    ]


def _get_windows_available_ram_bytes() -> int | None:
    windll = getattr(ctypes, "windll", None)
    if windll is None:
        return None
    status = _MemoryStatusEx()
    status.dwLength = ctypes.sizeof(_MemoryStatusEx)
    if not windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
        return None
    avail = int(status.ullAvailPhys)
    return avail if avail > 0 else None


def _get_linux_available_ram_bytes() -> int | None:
    meminfo = Path("/proc/meminfo").read_text(encoding="utf-8")
    avail_kb: int | None = None
    free_kb: int | None = None
    for line in meminfo.splitlines():
        if line.startswith("MemAvailable:"):
            parts = line.split()
            if len(parts) >= 2:
                avail_kb = int(parts[1])
                break
        if line.startswith("MemFree:") and free_kb is None:
            parts = line.split()
            if len(parts) >= 2:
                free_kb = int(parts[1])
    chosen_kb = avail_kb if avail_kb is not None else free_kb
    if chosen_kb is None or chosen_kb <= 0:
        return None
    return chosen_kb * 1024


def _get_posix_available_ram_bytes() -> int | None:
    pages = int(os.sysconf("SC_AVPHYS_PAGES"))
    page_size = int(os.sysconf("SC_PAGE_SIZE"))
    if pages <= 0 or page_size <= 0:
        return None
    return pages * page_size


def get_available_ram_bytes() -> int | None:
    """Return currently available physical RAM in bytes, or None if unavailable."""
    try:
        if sys.platform == "win32":
            return _get_windows_available_ram_bytes()
        if sys.platform.startswith("linux"):
            return _get_linux_available_ram_bytes()
        return _get_posix_available_ram_bytes()
    except (OSError, AttributeError, ValueError, IndexError):
        return None


def compute_max_raw_bytes(available_ram_bytes: int | None) -> int:
    """Compute the maximum ngspice rawfile size from available physical RAM."""
    if available_ram_bytes is None or available_ram_bytes <= 0:
        return DEFAULT_MAX_RAWFILE_BYTES
    budget = available_ram_bytes // RAM_TO_RAW_FACTOR
    floor = min(MIN_RAWFILE_BYTES, max(1, available_ram_bytes // 2))
    return min(MAX_RAWFILE_CEILING_BYTES, max(floor, budget))


def resolve_max_raw_bytes(max_raw_bytes: int | None = None) -> tuple[int, int | None]:
    """Return ``(effective_max_raw_bytes, available_ram_bytes)``.

    When ``max_raw_bytes`` is explicitly provided, ``available_ram_bytes`` is ``None``
    so callers preserve explicit-limit diagnostic formatting.
    """
    if max_raw_bytes is not None:
        return max_raw_bytes, None
    available_ram_bytes = get_available_ram_bytes()
    return compute_max_raw_bytes(available_ram_bytes), available_ram_bytes


def _clamp_estimated_bytes(raw_bytes: int) -> int:
    """Clamp estimated size to ``MAX_ESTIMATED_BYTES`` to avoid huge ints/JSON overflow."""
    return min(MAX_ESTIMATED_BYTES, max(0, raw_bytes))


def _safe_ceil_ratio(numerator: float, denominator: float) -> int | None:
    """Return ``ceil(max(1.0, (numerator / denominator) * (1 - 1e-12)))``, or None on overflow."""
    if denominator <= 0.0 or not math.isfinite(numerator) or not math.isfinite(denominator):
        return None
    ratio = numerator / denominator
    if not math.isfinite(ratio):
        return None
    scaled = max(1.0, ratio * (1.0 - 1e-12))
    if not math.isfinite(scaled):
        return None
    try:
        return math.ceil(scaled)
    except OverflowError:
        return None


def estimate_rawfile_bytes(analysis: Analysis, num_vectors: int) -> int | None:
    """Estimate ngspice binary rawfile size in bytes before running the simulation."""
    vectors = max(1, num_vectors)
    if isinstance(analysis, OpAnalysis):
        return None
    if isinstance(analysis, TranAnalysis):
        if analysis.points is not None and analysis.max_step is not None:
            step_points = _safe_ceil_ratio(analysis.recorded_time(), analysis.max_step)
            if step_points is None:
                return MAX_ESTIMATED_BYTES
            points = max(analysis.points, step_points) + 1
        elif analysis.points is not None:
            points = analysis.points + 1
        elif analysis.max_step is not None:
            step_points = _safe_ceil_ratio(analysis.recorded_time(), analysis.max_step)
            if step_points is None:
                return MAX_ESTIMATED_BYTES
            points = step_points + 1
        else:
            points = _DEFAULT_TRAN_POINTS
        return _clamp_estimated_bytes(points * vectors * 8)
    if isinstance(analysis, AcAnalysis):
        if analysis.start_frequency <= 0.0 or analysis.stop_frequency <= analysis.start_frequency:
            return None
        decades = math.log10(analysis.stop_frequency) - math.log10(analysis.start_frequency)
        try:
            raw_points = decades * analysis.points_per_decade
            if not math.isfinite(raw_points):
                return MAX_ESTIMATED_BYTES
            points = math.ceil(raw_points) + 1
        except OverflowError:
            return MAX_ESTIMATED_BYTES
        return _clamp_estimated_bytes(points * vectors * 16)
    if isinstance(analysis, DcAnalysis):
        span = abs(analysis.stop - analysis.start)
        if not math.isfinite(span) or analysis.step <= 0.0:
            return MAX_ESTIMATED_BYTES
        ratio = span / analysis.step
        if not math.isfinite(ratio):
            return MAX_ESTIMATED_BYTES
        points = math.floor(ratio) + 1
        return _clamp_estimated_bytes(points * vectors * 8)
    return None


def estimate_noise_rawfile_bytes(
    start_frequency: float,
    stop_frequency: float,
    points_per_decade: int,
    variation: str,
) -> int | None:
    """Estimate ngspice binary rawfile size in bytes for a ``.noise`` analysis."""
    if start_frequency <= 0.0 or stop_frequency <= start_frequency or points_per_decade <= 0:
        return None
    if variation == "dec":
        decades = math.log10(stop_frequency) - math.log10(start_frequency)
        try:
            raw_points = decades * points_per_decade
            if not math.isfinite(raw_points):
                return MAX_ESTIMATED_BYTES
            points = math.ceil(raw_points) + 1
        except OverflowError:
            return MAX_ESTIMATED_BYTES
    elif variation == "oct":
        octaves = math.log2(stop_frequency) - math.log2(start_frequency)
        try:
            raw_points = octaves * points_per_decade
            if not math.isfinite(raw_points):
                return MAX_ESTIMATED_BYTES
            points = math.ceil(raw_points) + 1
        except OverflowError:
            return MAX_ESTIMATED_BYTES
    elif variation == "lin":
        points = points_per_decade
    else:
        return None
    return _clamp_estimated_bytes(points * 3 * 8)


def estimate_temp_sweep_rawfile_bytes(
    start_temp: float,
    stop_temp: float,
    step_temp: float,
    num_vectors: int,
) -> int | None:
    """Estimate ngspice binary rawfile size in bytes for a ``.dc temp`` sweep."""
    span = abs(stop_temp - start_temp)
    if not math.isfinite(span) or step_temp <= 0.0 or not math.isfinite(step_temp):
        return MAX_ESTIMATED_BYTES
    ratio = span / step_temp
    if not math.isfinite(ratio):
        return MAX_ESTIMATED_BYTES
    points = math.floor(ratio) + 1
    return _clamp_estimated_bytes(points * max(1, num_vectors) * 8)


def format_byte_size(num_bytes: int) -> str:
    """Format a byte count as a human-readable French binary-unit string."""
    if num_bytes < 1024:
        return f"{num_bytes} o"
    if num_bytes >= 1024**5:
        return "> 1 024 Tio"
    units = ("Kio", "Mio", "Gio", "Tio")
    value = float(num_bytes)
    for index, unit in enumerate(units):
        value /= 1024.0
        if round(value, 1) < 1024.0 or index == len(units) - 1:
            formatted = f"{value:.1f}".replace(".", ",")
            if formatted.endswith(",0"):
                formatted = formatted[:-2]
            return f"{formatted} {unit}"
    return f"{num_bytes} o"


def build_raw_too_large_diagnostic(
    raw_size: int,
    max_raw_bytes: int,
    available_ram_bytes: int | None = None,
    *,
    estimated: bool = False,
    step_count: int | None = None,
) -> Diagnostic:
    """Build a ``SIMULATION_FAILED`` diagnostic when results exceed memory limits."""
    needed_ram = raw_size * RAM_TO_RAW_FACTOR
    ceiling_hit = (
        max_raw_bytes == MAX_RAWFILE_CEILING_BYTES
        and available_ram_bytes is not None
        and needed_ram <= available_ram_bytes
    )
    sweep_suffix = (
        f" pour les {step_count} étapes du balayage"
        if step_count is not None and step_count > 1
        else ""
    )

    if estimated:
        params: dict[str, str | float | int] = {
            "variant": "insufficient_memory",
            "estimated_bytes": raw_size,
            "max_bytes": max_raw_bytes,
            "needed_ram_bytes": needed_ram,
        }
        if step_count is not None and step_count > 1:
            params["step_count"] = step_count
        if available_ram_bytes is not None:
            params["available_ram_bytes"] = available_ram_bytes
            if ceiling_hit:
                params["reason"] = "ceiling"
                message = (
                    f"Résultats estimés trop volumineux{sweep_suffix} : "
                    f"{format_byte_size(raw_size)}, au-delà du plafond de sécurité "
                    f"de l'application ({format_byte_size(max_raw_bytes)}). "
                    "Réduis le nombre de points ou la durée de simulation."
                )
            else:
                message = (
                    f"Mémoire insuffisante pour cette simulation{sweep_suffix} : "
                    f"résultats estimés à {format_byte_size(raw_size)} "
                    f"(environ {format_byte_size(needed_ram)} de RAM nécessaires, "
                    f"{format_byte_size(available_ram_bytes)} disponibles). "
                    "Réduis le nombre de points ou la durée de simulation."
                )
        else:
            message = (
                f"Mémoire insuffisante pour cette simulation{sweep_suffix} : "
                f"résultats estimés à {format_byte_size(raw_size)}, au-delà de la limite "
                f"autorisée ({format_byte_size(max_raw_bytes)}). "
                "Réduis le nombre de points ou la durée de simulation."
            )
        return Diagnostic(code="SIMULATION_FAILED", message=message, params=params)

    if available_ram_bytes is not None:
        params = {
            "variant": "raw_too_large",
            "bytes": raw_size,
            "max_bytes": max_raw_bytes,
            "needed_ram_bytes": needed_ram,
            "available_ram_bytes": available_ram_bytes,
        }
        if step_count is not None and step_count > 1:
            params["step_count"] = step_count
        if ceiling_hit:
            params["reason"] = "ceiling"
            message = (
                f"Le fichier de résultats ngspice{sweep_suffix} dépasse le plafond de sécurité "
                f"de l'application ({format_byte_size(raw_size)} > "
                f"{format_byte_size(max_raw_bytes)})."
            )
        else:
            message = (
                f"Le fichier de résultats ngspice{sweep_suffix} est trop volumineux pour la "
                f"mémoire disponible ({format_byte_size(raw_size)}, environ "
                f"{format_byte_size(needed_ram)} de RAM nécessaires pour "
                f"{format_byte_size(available_ram_bytes)} disponibles ; "
                f"limite : {format_byte_size(max_raw_bytes)})."
            )
        return Diagnostic(code="SIMULATION_FAILED", message=message, params=params)

    fallback_params: dict[str, str | float | int] = {
        "variant": "raw_too_large",
        "bytes": raw_size,
        "max_bytes": max_raw_bytes,
    }
    if step_count is not None and step_count > 1:
        fallback_params["step_count"] = step_count

    return Diagnostic(
        code="SIMULATION_FAILED",
        message=(
            f"Le fichier de résultats ngspice{sweep_suffix} dépasse la taille maximale autorisée "
            f"({raw_size} > {max_raw_bytes} octets)."
        ),
        params=fallback_params,
    )
