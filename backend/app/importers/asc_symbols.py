"""Step 20b: the LTspice symbols Psice understands, and where their pins are.

LTspice describes each symbol in its own `.asy` files, which we cannot copy. So the pin
positions of the supported symbols are written here, in LTspice units (16 per grid step),
relative to the symbol origin, at orientation R0.

Orientation: `Rn` = rotation by n degrees clockwise (y axis down), `Mn` = the same rotation,
then a horizontal mirror (x -> -x). Psice mirrors first (format-schema.md): see
`parse_orientation` for the conversion.
"""

from dataclasses import dataclass

from app.importers.opamp_pinouts import PINOUTS

GRID = 16  # LTspice units per grid step


@dataclass(frozen=True)
class SymbolDef:
    psice_type: str
    pins: tuple[tuple[str, int, int], ...]  # (Psice pin name, x, y) at R0
    value_param: str | None = None  # where `SYMATTR Value` goes ("resistance"...)
    # The Psice symbol is the LTspice one upside down (the PNP: collector at the bottom in
    # Psice, at the top in LTspice): turned over on import so the wires do not cross it.
    flipped: bool = False
    # Pins of the LTspice symbol that the Psice component does not have (SHDN...).
    extra: tuple[tuple[str, int, int], ...] = ()


_DIODE_PINS = (("A", 16, 0), ("K", 16, 64))
# Transistors (#140): pin positions read in the npn, pnp and nmos symbols of LTspice. The
# PNP has the same outline as the NPN in LTspice, collector at the top.
_BJT_PINS = (("C", 64, 0), ("B", 0, 48), ("E", 64, 96))
_MOS_PINS = (("D", 48, 0), ("G", 0, 80), ("S", 48, 96))

SYMBOLS: dict[str, SymbolDef] = {
    "res": SymbolDef("resistor", (("1", 16, 16), ("2", 16, 96)), "resistance"),
    "cap": SymbolDef("capacitor", (("1", 16, 0), ("2", 16, 64)), "capacitance"),
    "ind": SymbolDef("inductor", (("1", 16, 16), ("2", 16, 96)), "inductance"),
    "voltage": SymbolDef("voltage_source", (("+", 0, 16), ("-", 0, 96))),
    "current": SymbolDef("current_source", (("+", 0, 0), ("-", 0, 80))),
    # B sources (#614): their value is 'V=formula' or 'I=formula' (asc._behavioral_sources).
    "bv": SymbolDef("behavioral_voltage", (("+", 0, 16), ("-", 0, 96)), "expression"),
    "bi": SymbolDef("behavioral_current", (("+", 0, 0), ("-", 0, 80)), "expression"),
    "bi2": SymbolDef("behavioral_current", (("+", 0, 80), ("-", 0, 0)), "expression"),
    "diode": SymbolDef("diode", _DIODE_PINS, "model"),
    "zener": SymbolDef("zener", _DIODE_PINS, "model"),
    "led": SymbolDef("led", _DIODE_PINS, "model"),
    # Battery (Misc\cell): "+" at the origin. Positions checked on real LTspice files.
    "cell": SymbolDef("voltage_source", (("+", 0, 0), ("-", 0, 64))),
    # LTspice ideal op-amp: same outline as the real ones; its supply pins are not used.
    "opamp": SymbolDef("opamp", (("+", -32, 80), ("-", -32, 48), ("out", 32, 64)), "model"),
    "npn": SymbolDef("npn", _BJT_PINS, "model"),
    "npn2": SymbolDef("npn", _BJT_PINS, "model"),
    "pnp": SymbolDef("pnp", _BJT_PINS, "model", flipped=True),
    "pnp2": SymbolDef("pnp", _BJT_PINS, "model", flipped=True),
    "nmos": SymbolDef("nmos", _MOS_PINS, "model"),
    # Same outline as nmos in LTspice (drain at the top); in Psice the source is at the top,
    # like the PNP: turned over on import.
    "pmos": SymbolDef("pmos", _MOS_PINS, "model", flipped=True),
    # Variants with the same pins as a symbol above (read in their .asy files). SPICE has no
    # polarity for a capacitor, and a Schottky diode gets a generic Psice diode model (with
    # the usual "model replaced" warning).
    "polcap": SymbolDef("capacitor", (("1", 16, 0), ("2", 16, 64)), "capacitance"),
    "ind2": SymbolDef("inductor", (("1", 16, 16), ("2", 16, 96)), "inductance"),
    "schottky": SymbolDef("diode", _DIODE_PINS, "model"),
    "battery": SymbolDef("voltage_source", (("+", 0, 16), ("-", 0, 96))),  # Misc\battery
    "res2": SymbolDef("resistor", (("1", 16, 0), ("2", 16, 64)), "resistance"),  # shorter
    "npn3": SymbolDef("npn", _BJT_PINS, "model"),
    # European drawings (Misc\EuropeanResistor...): same pins as res, cap and polcap (#635).
    "europeanresistor": SymbolDef("resistor", (("1", 16, 16), ("2", 16, 96)), "resistance"),
    "europeancap": SymbolDef("capacitor", (("1", 16, 0), ("2", 16, 64)), "capacitance"),
    "europeanpolcap": SymbolDef("capacitor", (("1", 16, 0), ("2", 16, 64)), "capacitance"),
    # Controlled sources (#615), pins read in e.asy, e2.asy, g.asy, g2.asy, f.asy and h.asy.
    # LTspice's G has its "+" at the bottom; e2 and g2 swap the control pins.
    "e": SymbolDef("vcvs", (("+", 0, 16), ("-", 0, 96), ("c+", -48, 32), ("c-", -48, 80)), "gain"),
    "e2": SymbolDef("vcvs", (("+", 0, 16), ("-", 0, 96), ("c+", -48, 80), ("c-", -48, 32)), "gain"),
    "g": SymbolDef(
        "vccs", (("+", 0, 96), ("-", 0, 16), ("c+", -48, 32), ("c-", -48, 80)), "transconductance"
    ),
    "g2": SymbolDef(
        "vccs", (("+", 0, 96), ("-", 0, 16), ("c+", -48, 80), ("c-", -48, 32)), "transconductance"
    ),
    # F and H have two pins: their value names the voltage source the control current flows
    # through ('V1 10'). Their c+ and c- are placed on that source (asc._controlled_sources).
    "f": SymbolDef("cccs", (("+", 0, 0), ("-", 0, 80)), "gain"),
    "h": SymbolDef("ccvs", (("+", 0, 16), ("-", 0, 96)), "transresistance"),
    # Comparator of the library (#740), pins read in Comparators\LT1018.asy: the op-amp
    # layout of REAL_OPAMP, moved up (same five pins as Psice's opamp_real). The model is
    # the symbol's name (asc._values). Not LT1011: its symbol has GND, BAL and STROBE pins
    # that the Psice model does not have.
    "lt1018": SymbolDef(
        "opamp_real",
        (("+", -32, 16), ("-", -32, -16), ("out", 32, 0), ("V+", 0, -32), ("V-", 0, 32)),
        "model",
    ),
}

# Real op-amps of the LTspice library (OpAmps\LT1055, OpAmps\opamp2...) share one outline.
# Psice has one generic real model: the LTspice part is replaced by it, with a warning.
REAL_OPAMP = SymbolDef(
    "opamp_real",
    (("+", -32, 80), ("-", -32, 48), ("out", 32, 64), ("V+", 0, 32), ("V-", 0, 96)),
    "model",
)
# The op-amps drawn otherwise (UniversalOpamp2, LT1818...), by name.
OTHER_OPAMPS: dict[str, SymbolDef] = {
    name: SymbolDef("opamp_real", pins, "model", extra=extra)
    for pins, extra, names in PINOUTS
    for name in names.split()
}

# A diode whose `.model` is in the file, with a breakdown voltage: the ideal Zener of Psice,
# with that voltage (see asc._ideal_zener). Same pins as the LTspice diode and zener.
ZENER_IDEAL = SymbolDef("zener_ideal", _DIODE_PINS)


# First letter of a SPICE name, by Psice type. LTspice calls op-amps U1, U2..., but a SPICE
# subcircuit must start with X: such names are renamed on import (U1 -> XU1).
PREFIXES = {
    "resistor": "R",
    "capacitor": "C",
    "inductor": "L",
    "voltage_source": "V",
    "current_source": "I",
    "diode": "D",
    "zener": "D",
    "zener_ideal": "D",
    "led": "D",
    "opamp": "X",
    "opamp_real": "X",
    "npn": "Q",
    "pnp": "Q",
    "nmos": "M",
    "pmos": "M",
    "vcvs": "E",
    "vccs": "G",
    "cccs": "F",
    "ccvs": "H",
    "behavioral_voltage": "B",
    "behavioral_current": "B",
}


def turned_over(rotation: int, mirror: bool) -> tuple[int, bool]:
    """The orientation of a symbol drawn upside down: a vertical flip is a horizontal mirror
    then a half turn, and a half turn commutes with everything."""
    return (rotation + 180) % 360, not mirror


def symbol_key(name: str) -> str:
    """'Misc\\\\res' or 'RES' -> 'res': LTspice may prefix the library folder."""
    return name.replace("/", "\\").split("\\")[-1].lower()


def find_symbol(name: str) -> SymbolDef | None:
    """The Psice definition of an LTspice symbol, or None if it is not supported."""
    key = symbol_key(name)
    if key in SYMBOLS:
        return SYMBOLS[key]
    if name.replace("/", "\\").lower().startswith("opamps\\"):
        return OTHER_OPAMPS.get(key, REAL_OPAMP)
    return None


def parse_orientation(orientation: str) -> tuple[int, bool]:
    """LTspice orientation -> Psice (rotation, mirror). Raises ValueError if unknown.

    'Rn' is n degrees clockwise. 'Mn' is n degrees clockwise THEN the mirror (checked with
    LTspice itself, `LTspice.exe -netlist`), while Psice mirrors first: the same drawing is a
    mirror then n degrees counterclockwise. So 'M90' -> (270, True) and 'M270' -> (90, True);
    'M0' and 'M180' are the same either way.
    """
    kind, angle = orientation[:1].upper(), orientation[1:]
    if kind not in ("R", "M") or angle not in ("0", "90", "180", "270"):
        raise ValueError(f"unknown orientation {orientation!r}")
    if kind == "R":
        return int(angle), False
    return (360 - int(angle)) % 360, True


def place(dx: int, dy: int, rotation: int, mirror: bool) -> tuple[int, int]:
    """Offset of a pin once the symbol is mirrored, then rotated clockwise."""
    if mirror:
        dx = -dx
    for _ in range(rotation // 90):
        dx, dy = -dy, dx  # 90 degrees clockwise, y axis down
    return dx, dy
