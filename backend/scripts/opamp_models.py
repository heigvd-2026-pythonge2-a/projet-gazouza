"""Write the op-amp and comparator models of `app/netlist/library/opamp_real.json`.

Each model is built from the typical values of the manufacturer's datasheet (link next to each
part), not copied from a manufacturer's macro-model: those are often encrypted (LTspice) or use
elements the engine refuses (`B` sources). The same small macro-model is used for every op-amp:

- input: offset voltage, input resistance and bias currents;
- first stage: transconductance whose output is clamped, which limits the current charging the
  compensation capacitor, hence the slew rate (SR = I_max / Cc);
- second stage: integrator (Cc) with a finite DC gain (Rint): open-loop gain and
  gain-bandwidth product;
- output: clamped at the datasheet's swing from each supply rail, then a series resistance;
- the supply current is drawn from V+ to V-.

Comparators use the same input stage, a fast high-gain stage and an NPN output transistor:
open collector (an external pull-up resistor is needed) or with a pull-up current.

Run after changing a value below, then `uv run python scripts/export_library.py`:

    uv run python scripts/opamp_models.py
"""

import json
import math
import re
from dataclasses import dataclass
from pathlib import Path

LIBRARY_FILE = (
    Path(__file__).resolve().parents[1] / "app" / "netlist" / "library" / "opamp_real.json"
)

SMALL_OBJECT = re.compile(r'\{\n(\s*"(?:name|value)"[^{}\[\]]*?)\n\s*\}')

# Compensation capacitor of every macro-model: the other values follow from it.
CC = 10e-12
# Diode used for the clamps: an almost ideal switch (forward drop of a few mV).
DIODE = ".model DLIM D(Is=1e-15 N=0.01)"


@dataclass(frozen=True)
class OpAmp:
    """Typical datasheet values of an op-amp (SI units)."""

    name: str
    label: str
    source: str
    aol: float  # open-loop DC gain (V/V)
    gbw: float  # gain-bandwidth product (Hz)
    slew: float  # slew rate (V/s)
    swing_high: float  # output: lowest distance to V+ (V), at the datasheet's load
    swing_low: float  # output: lowest distance to V- (V)
    rin: float  # differential input resistance (ohm)
    rout: float  # open-loop output resistance (ohm)
    offset: float  # input offset voltage (V)
    bias: float  # input bias current (A)
    supply_current: float  # supply current of one amplifier (A)


@dataclass(frozen=True)
class Comparator:
    """Typical datasheet values of a comparator (SI units).

    The output is an NPN transistor that pulls `out` down when `inp` is below `inn`. Its emitter
    is at ground (LT1011: GND pin at 0 V) or at V- (LT1018). An optional current source pulls
    the output up to V+ (LT1018); without it, the output needs an external pull-up resistor.
    """

    name: str
    label: str
    source: str
    gain: float  # voltage gain (V/V)
    response: float  # response time (s) ...
    overdrive: float  # ... for this input overdrive (V)
    rin: float
    offset: float
    bias: float
    supply_current: float
    emitter_at_ground: bool
    sat_resistance: float  # output low: slope of V_OL against the sink current (ohm)
    sat_offset: float  # output low: V_OL at a very small sink current (V)
    pull_up: float = 0.0  # current of the output pull-up (A), 0 for an open collector
    pull_up_drop: float = 0.0  # output high: lowest distance to V+ (V)
    # Output to decision node (F): the output then takes a few microseconds to change, instead of
    # jumping within one time step, which made it bounce in circuits with positive feedback.
    feedback: float = 0.0


def _input(offset: float, rin: float, bias: float) -> list[str]:
    return [
        f"Vos inp in1 DC {offset:g}",
        f"Rin in1 inn {rin:g}",
        f"Ibp in1 0 DC {bias:g}",
        f"Ibn inn 0 DC {bias:g}",
    ]


def opamp_text(a: OpAmp) -> str:
    gm2 = 2 * math.pi * a.gbw * CC
    rint = a.aol / gm2
    vlim = a.slew * CC / gm2  # = SR / (2 pi GBW)
    lines = [
        f".subckt {a.name} inp inn out vp vn",
        *_input(a.offset, a.rin, a.bias),
        f"Iq vp vn DC {a.supply_current:g}",
        "G1 0 a in1 inn 1",
        "R1 a 0 1",
        f"Va1 la 0 DC {vlim:.6g}",
        f"Va2 0 lb DC {vlim:.6g}",
        "Da1 a la DLIM",
        "Da2 lb a DLIM",
        f"G2 0 int a 0 {gm2:.6g}",
        f"Rint int 0 {rint:.6g}",
        f"Cc int 0 {CC:g}",
        f"Vcp vp cp DC {a.swing_high:g}",
        f"Vcn cn vn DC {a.swing_low:g}",
        "Dp int cp DLIM",
        "Dn cn int DLIM",
        "Eout o1 0 int 0 1",
        f"Rout o1 out {a.rout:g}",
        DIODE,
        f".ends {a.name}",
    ]
    return "\n".join(lines)


def comparator_text(c: Comparator) -> str:
    # The decision node `int` swings from 0 to 1.5 V and drives the base of the output
    # transistor, which turns on near 0.75 V: with the datasheet's overdrive, `int` gets there
    # after the response time (gm = 0.75 V * C / (response * overdrive)). The output
    # changes over about 1/100 of that swing, hence Rint for the datasheet's gain.
    cint = 1e-12
    gm = 0.75 * (cint + c.feedback) / (c.response * c.overdrive)
    rint = c.gain / (100 * gm)
    emitter = "0" if c.emitter_at_ground else "vn"
    lines = [
        f".subckt {c.name} inp inn out vp vn",
        *_input(c.offset, c.rin, c.bias),
        f"Iq vp vn DC {c.supply_current:g}",
        f"G1 0 int inn in1 {gm:.6g}",
        f"Rint int 0 {rint:.6g}",
        f"Cint int 0 {cint:g}",
        "Vh hi 0 DC 1.5",
        *([f"Cfb out int {c.feedback:g}"] if c.feedback else []),
        "Dh int hi DLIM",
        "Dl 0 int DLIM",
        "Eb b1 e int 0 1",
        "Rb b1 b 100",
        f"Ve e {emitter} DC {c.sat_offset:g}",
        "Qo out b e QOUT",
    ]
    if c.pull_up:
        lines += [
            f"Iup vp out DC {c.pull_up:g}",
            f"Vcp vp cp DC {c.pull_up_drop:g}",
            "Dcp out cp DLIM",
        ]
    lines += [
        f".model QOUT NPN(Is=1e-14 Bf=100 Rc={c.sat_resistance:g} Cjc=2p Tf=1n)",
        DIODE,
        f".ends {c.name}",
    ]
    return "\n".join(lines)


TI = "https://www.ti.com/lit/ds/symlink/"
ADI = "https://www.analog.com/media/en/technical-documentation/data-sheets/"

# Typical values at +-15 V (MCP6002: 5 V), output swing at a 10 kOhm load.
OPAMPS: list[OpAmp] = [
    # Classic 741 values: the 2026 revision of TI's datasheet gives no bandwidth.
    OpAmp(
        "UA741",
        "UA741 (TI, bipolaire, 1 MHz)",
        TI + "ua741.pdf",
        aol=2e5,
        gbw=1e6,
        slew=0.5e6,
        swing_high=1.0,
        swing_low=1.0,
        rin=2e6,
        rout=75,
        offset=1e-3,
        bias=80e-9,
        supply_current=1.7e-3,
    ),
    OpAmp(
        "LF356",
        "LF356 (TI, entrée JFET, 5 MHz)",
        TI + "lf356.pdf",
        aol=2e5,
        gbw=5e6,
        slew=12e6,
        swing_high=2.0,
        swing_low=2.0,
        rin=1e12,
        rout=50,
        offset=3e-3,
        bias=30e-12,
        supply_current=5e-3,
    ),
    OpAmp(
        "LT1055",
        "LT1055 (Analog Devices, entrée JFET, 5 MHz)",
        ADI + "10556fc.pdf",
        aol=4e5,
        gbw=5e6,
        slew=13e6,
        swing_high=1.8,
        swing_low=1.8,
        rin=1e12,
        rout=50,
        offset=70e-6,
        bias=10e-12,
        supply_current=2.8e-3,
    ),
    OpAmp(
        "AD820",
        "AD820 (Analog Devices, rail-to-rail, 1,8 MHz)",
        ADI + "AD820.pdf",
        aol=5e5,
        gbw=1.8e6,
        slew=3e6,
        swing_high=0.01,
        swing_low=0.005,
        rin=1e13,
        rout=40,
        offset=0.4e-3,
        bias=2e-12,
        supply_current=0.62e-3,
    ),
    OpAmp(
        "TL072",
        "TL072 (TI, entrée JFET, 3 MHz)",
        TI + "tl072.pdf",
        aol=2e5,
        gbw=3e6,
        slew=13e6,
        swing_high=1.5,
        swing_low=1.5,
        rin=1e12,
        rout=50,
        offset=3e-3,
        bias=65e-12,
        supply_current=1.4e-3,
    ),
    # PNP input: the bias current flows out of the inputs, the output goes down to V-.
    OpAmp(
        "LM358",
        "LM358 (TI, alimentation simple, 0,7 MHz)",
        TI + "lm358.pdf",
        aol=1e5,
        gbw=0.7e6,
        slew=0.3e6,
        swing_high=1.5,
        swing_low=0.005,
        rin=10e6,
        rout=50,
        offset=3e-3,
        bias=-20e-9,
        supply_current=0.35e-3,
    ),
    OpAmp(
        "NE5532",
        "NE5532 (TI, audio faible bruit, 10 MHz)",
        TI + "ne5532.pdf",
        aol=1e5,
        gbw=10e6,
        slew=9e6,
        swing_high=2.0,
        swing_low=2.0,
        rin=300e3,
        rout=30,
        offset=0.5e-3,
        bias=200e-9,
        supply_current=4e-3,
    ),
    OpAmp(
        "OP07",
        "OP07 (TI, précision, 0,6 MHz)",
        TI + "op07.pdf",
        aol=4e5,
        gbw=0.6e6,
        slew=0.3e6,
        swing_high=2.0,
        swing_low=2.0,
        rin=33e6,
        rout=60,
        offset=60e-6,
        bias=1.8e-9,
        supply_current=2.7e-3,
    ),
    # Datasheet: no typical offset (only a +-4.5 mV limit), so none here.
    OpAmp(
        "MCP6002",
        "MCP6002 (Microchip, rail-to-rail 1,8-5,5 V, 1 MHz)",
        "https://ww1.microchip.com/downloads/en/DeviceDoc/MCP6001-1R-1U-2-4-1-MHz-Low-Power"
        "-Op-Amp-DS20001733L.pdf",
        aol=4e5,
        gbw=1e6,
        slew=0.6e6,
        swing_high=0.025,
        swing_low=0.025,
        rin=1e13,
        rout=50,
        offset=0,
        bias=1e-12,
        supply_current=100e-6,
    ),
]

COMPARATORS: list[Comparator] = [
    # V_OL: 0.25 V at 8 mA, 0.7 V at 50 mA: 0.16 V + 10.7 ohm.
    Comparator(
        "LT1011",
        "LT1011 (comparateur, collecteur ouvert, GND à la masse)",
        ADI + "lt1011.pdf",
        gain=5e5,
        response=150e-9,
        overdrive=5e-3,
        rin=10e6,
        offset=0.3e-3,
        bias=15e-9,
        supply_current=3.2e-3,
        emitter_at_ground=True,
        sat_resistance=10.7,
        sat_offset=0.14,
    ),
    # Micropower: V_OL 120 mV at 10 mA. Output source current (LT1018 column): 250 uA typical
    # at 40 V, 140 uA at 1.2 V; 75 uA is its minimum, and the typical value of the LT1017.
    # The datasheet gives no response time, only curves and scope traces (2 us/div with 10 mV of
    # overdrive): 10 us is an order of magnitude. With `feedback`, it is slow enough for an
    # oscillator to change state only once per threshold with steps of up to 2 us (#743).
    Comparator(
        "LT1018",
        "LT1018 (comparateur micropuissance, sortie avec tirage)",
        ADI + "10178fd.pdf",
        gain=3.2e5,
        response=10e-6,
        overdrive=10e-3,
        rin=10e6,
        offset=0.4e-3,
        bias=15e-9,
        supply_current=110e-6,
        emitter_at_ground=False,
        sat_resistance=8,
        sat_offset=0.03,
        pull_up=250e-6,
        pull_up_drop=0.035,
        feedback=4e-12,
    ),
]


def models() -> list[tuple[str, str, str]]:
    """(value, label, text) of every generated model, in the order of the list."""
    out = [(a.name, a.label, opamp_text(a)) for a in OPAMPS]
    out += [(c.name, c.label, comparator_text(c)) for c in COMPARATORS]
    return out


def main() -> None:
    data = json.loads(LIBRARY_FILE.read_text(encoding="utf-8"))
    choice = next(p for p in data["params"] if p["name"] == "model")
    generated = {value for value, _, _ in models()}
    choice["options"] = [o for o in choice["options"] if o["value"] not in generated]
    for value, label, text in models():
        choice["options"].append({"value": value, "label": label})
        data["models"][value] = text
    text = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    # Same layout as the other library files: one line per pin and per option.
    text = SMALL_OBJECT.sub(lambda m: "{ " + re.sub(r"\s*\n\s*", " ", m[1]).strip() + " }", text)
    LIBRARY_FILE.write_text(text, encoding="utf-8", newline="\n")
    print(f"{len(generated)} models written to {LIBRARY_FILE}")


if __name__ == "__main__":
    main()
