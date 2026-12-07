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

DEFAULT_MAX_RAWFILE_BYTES: int = 200 * 1024 * 1024
MIN_RAWFILE_BYTES: int = 16 * 1024 * 1024
MAX_RAWFILE_CEILING_BYTES: int = 4 * 1024 * 1024 * 1024
RAM_TO_RAW_FACTOR: int = 10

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
            avail_kb = int(line.split()[1])
            break
        if line.startswith("MemFree:") and free_kb is None:
            free_kb = int(line.split()[1])
    chosen_kb = avail_kb if avail_kb is not None else free_kb
    if chosen_kb is None or chosen_kb <= 0:
        return None
    return chosen_kb * 1024


def _get_posix_available_ram_bytes() -> int | None:
    pages = os.sysconf("SC_AVPHYS_PAGES")
    page_size = os.sysconf("SC_PAGE_SIZE")
    avail = int(pages) * int(page_size)
    return avail if avail > 0 else None


def get_available_ram_bytes() -> int | None:
    """Return currently available physical RAM in bytes, or None if unavailable."""
    try:
        if sys.platform == "win32":
            return _get_windows_available_ram_bytes()
        if sys.platform.startswith("linux"):
            return _get_linux_available_ram_bytes()
        return _get_posix_available_ram_bytes()
    except (OSError, AttributeError, ValueError):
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


def estimate_rawfile_bytes(analysis: Analysis, num_vectors: int) -> int | None:
    """Estimate ngspice binary rawfile size in bytes before running the simulation."""
    vectors = max(1, num_vectors)
    if isinstance(analysis, OpAnalysis):
        return None
    if isinstance(analysis, TranAnalysis):
        if analysis.points is not None and analysis.max_step is not None:
            step_points = math.ceil(
                max(1.0, (analysis.stop_time / analysis.max_step) * (1.0 - 1e-12))
            )
            points = max(analysis.points, step_points) + 1
        elif analysis.points is not None:
            points = analysis.points + 1
        elif analysis.max_step is not None:
            step_points = math.ceil(
                max(1.0, (analysis.stop_time / analysis.max_step) * (1.0 - 1e-12))
            )
            points = step_points + 1
        else:
            points = _DEFAULT_TRAN_POINTS
        return points * vectors * 8
    if isinstance(analysis, AcAnalysis):
        if analysis.stop_frequency <= analysis.start_frequency:
            return None
        decades = math.log10(analysis.stop_frequency / analysis.start_frequency)
        points = math.ceil(decades * analysis.points_per_decade) + 1
        return points * vectors * 16
    if isinstance(analysis, DcAnalysis):
        points = math.floor(abs(analysis.stop - analysis.start) / analysis.step) + 1
        return points * vectors * 8
    return None


def format_byte_size(num_bytes: int) -> str:
    """Format a byte count as a human-readable French string."""
    if num_bytes < 1024:
        return f"{num_bytes} o"
    units = ("Ko", "Mo", "Go")
    value = float(num_bytes)
    for unit in units:
        value /= 1024.0
        if value < 1024.0 or unit == units[-1]:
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
) -> Diagnostic:
    """Build a ``SIMULATION_FAILED`` diagnostic when results exceed memory limits."""
    needed_ram = raw_size * RAM_TO_RAW_FACTOR
    if estimated:
        params: dict[str, str | float | int] = {
            "variant": "insufficient_memory",
            "estimated_bytes": raw_size,
            "max_bytes": max_raw_bytes,
            "needed_ram_bytes": needed_ram,
        }
        if available_ram_bytes is not None:
            params["available_ram_bytes"] = available_ram_bytes
            message = (
                "Mémoire insuffisante pour cette simulation : résultats estimés à "
                f"{format_byte_size(raw_size)} (environ {format_byte_size(needed_ram)} de RAM "
                f"nécessaires, {format_byte_size(available_ram_bytes)} disponibles). "
                "Réduis le nombre de points ou la durée de simulation."
            )
        else:
            message = (
                "Mémoire insuffisante pour cette simulation : résultats estimés à "
                f"{format_byte_size(raw_size)}, au-delà de la limite autorisée "
                f"({format_byte_size(max_raw_bytes)}). "
                "Réduis le nombre de points ou la durée de simulation."
            )
        return Diagnostic(code="SIMULATION_FAILED", message=message, params=params)

    if available_ram_bytes is not None:
        return Diagnostic(
            code="SIMULATION_FAILED",
            message=(
                "Le fichier de résultats ngspice est trop volumineux pour la mémoire disponible "
                f"({format_byte_size(raw_size)}, environ {format_byte_size(needed_ram)} de RAM "
                f"nécessaires pour {format_byte_size(available_ram_bytes)} disponibles ; "
                f"limite : {format_byte_size(max_raw_bytes)})."
            ),
            params={
                "variant": "raw_too_large",
                "bytes": raw_size,
                "max_bytes": max_raw_bytes,
                "needed_ram_bytes": needed_ram,
                "available_ram_bytes": available_ram_bytes,
            },
        )

    return Diagnostic(
        code="SIMULATION_FAILED",
        message=(
            "Le fichier de résultats ngspice dépasse la taille maximale autorisée "
            f"({raw_size} > {max_raw_bytes} octets)."
        ),
        params={
            "variant": "raw_too_large",
            "bytes": raw_size,
            "max_bytes": max_raw_bytes,
        },
    )
