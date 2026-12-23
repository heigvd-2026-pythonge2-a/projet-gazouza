"""Write app/importers/opamp_pinouts.py: where LTspice draws the pins of its real op-amps.

Most op-amps of LTspice share the outline of `asc_symbols.REAL_OPAMP`. About 150 have their
five pins elsewhere, often with one more (SHDN, COMP...). This reads the pin positions in the
`.asy` files of an installed LTspice and keeps the parts that Psice's real op-amp can stand for:
two inputs, one output, two supplies. An instrumentation or differential amplifier is left out.

    uv run python scripts/opamp_pinouts.py ["C:/.../LTspice/lib/sym/OpAmps"]
"""

import os
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

from app.importers.asc_symbols import REAL_OPAMP  # noqa: E402

OUTPUT = BACKEND_DIR / "app" / "importers" / "opamp_pinouts.py"

ROLES = {
    "IN+": "+", "+IN": "+", "IN-": "-", "-IN": "-", "OUT": "out",
    "V+": "V+", "VCC": "V+", "VDD": "V+", "V-": "V-", "VEE": "V-",
}  # fmt: skip
# Pins the amplifier works without. Any other one (REF, GND, FB, RG1...) means another part.
EXTRA = {
    "SHDN", "_SHDN", "SHDN_L", "SHTDN", "_SHTDN", "SD", "_SD", "SDCOM", "EN", "_EN", "EN_L",
    "ENA", "COMP", "COMP1", "COMP2",
}  # fmt: skip
PSICE_PINS = ("+", "-", "out", "V+", "V-")

Pins = tuple[tuple[str, int, int], ...]


def read_text(path: Path) -> str:
    data = path.read_bytes()
    return data.decode("utf-16-le" if data[1:2] == b"\0" else "cp1252")


def raw_pins(path: Path) -> Pins:
    """(name, x, y) of each pin of an .asy file."""
    pins: list[tuple[str, int, int]] = []
    for line in read_text(path).splitlines():
        words = line.split()
        if words[:1] == ["PIN"]:
            pins.append(("", int(words[1]), int(words[2])))
        elif words[:2] == ["PINATTR", "PinName"] and pins:
            pins[-1] = (" ".join(words[2:]), *pins[-1][1:])
    return tuple(pins)


def opamp_pins(pins: Pins) -> tuple[Pins, Pins] | None:
    """The five pins of Psice's op-amp in order, and the extra ones. None for another part."""
    found: dict[str, tuple[str, int, int]] = {}
    extra: list[tuple[str, int, int]] = []
    for name, x, y in pins:
        role = ROLES.get(name.upper())
        if role is None and name.upper() in EXTRA:
            extra.append((name, x, y))
        elif role is None or role in found:
            return None
        else:
            found[role] = (role, x, y)
    if set(found) != set(PSICE_PINS):
        return None
    return tuple(found[p] for p in PSICE_PINS), tuple(sorted(extra))


def pinouts(folder: Path) -> dict[tuple[Pins, Pins], list[str]]:
    """Each outline that differs from the common one -> the names of its op-amps."""
    outlines: dict[tuple[Pins, Pins], list[str]] = {}
    for path in sorted(folder.glob("*.asy")):
        read = opamp_pins(raw_pins(path))
        if read is not None and read != (REAL_OPAMP.pins, ()):
            outlines.setdefault(read, []).append(path.stem.lower())
    return outlines


def module_text(outlines: dict[tuple[Pins, Pins], list[str]]) -> str:
    lines = [
        '"""Pin positions of the LTspice op-amps drawn unlike `asc_symbols.REAL_OPAMP`.',
        "",
        "Written by scripts/opamp_pinouts.py from the symbols of LTspice: do not edit by hand.",
        '"""',
        "",
        "# (the five pins of Psice's opamp_real, the pins it does not have, the names)",
        "Pins = tuple[tuple[str, int, int], ...]",
        "PINOUTS: tuple[tuple[Pins, Pins, str], ...] = (",
    ]
    for (pins, extra), names in sorted(outlines.items(), key=lambda item: item[1]):
        lines += [f"({pins!r}, {extra!r}, ("]
        lines += [f'"{" ".join(names[i : i + 4])} "' for i in range(0, len(names), 4)]
        lines += [")),"]
    return "\n".join([*lines, ")", ""])


def main() -> None:
    default = Path(os.environ.get("LOCALAPPDATA", "")) / "LTspice" / "lib" / "sym" / "OpAmps"
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else default
    outlines = pinouts(folder)
    if not outlines:
        sys.exit(f"No op-amp symbol in {folder}: is LTspice installed?")
    OUTPUT.write_text(module_text(outlines), encoding="utf-8", newline="\n")
    print(f"{sum(map(len, outlines.values()))} op-amps, {len(outlines)} outlines: {OUTPUT}")
    print("Then: uv run ruff format app/importers/opamp_pinouts.py")


if __name__ == "__main__":
    main()
