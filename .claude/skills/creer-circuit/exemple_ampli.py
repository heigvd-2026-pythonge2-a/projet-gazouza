"""Example: common-emitter NPN amplifier (11 components).

uv run --project backend python .claude/skills/creer-circuit/exemple_ampli.py <output.psice.json>
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from circuit import Circuit

c = Circuit("Amplificateur à émetteur commun")

# Supply: a "vcc" label on V1 +, and the same label wherever 12 V is needed.
v1 = c.add("voltage_source", -6, 4, name="V1", waveform="dc", dc="12")
c.wire(c.add("label", -6, 0, net="vcc")["1"], v1["+"])
c.wire(v1["-"], c.add("ground", -6, 8)["1"])

# Input: 10 mV sine at 1 kHz, through C1 (horizontal: rotation 90, pin 1 on the right).
v2 = c.add(
    "voltage_source",
    0,
    4,
    name="V2",
    waveform="sin",
    offset="0",
    amplitude="10m",
    frequency="1k",
)
c.wire(v2["-"], c.add("ground", 0, 8)["1"])
c1 = c.add("capacitor", 5, 0, rotation=90, name="C1", capacitance="10u")
c.wire(v2["+"], c1["2"], (0, 0))
c.wire(c.add("label", 3, -2, net="in")["1"], c1["2"])

# Bias divider, meeting C1 and the base at a junction.
r1 = c.add("resistor", 8, -6, name="R1", resistance="47k")
r2 = c.add("resistor", 8, 6, name="R2", resistance="10k")
base = c.junction(8, 0)
q1 = c.add("npn", 12, 0, name="Q1", model="Q_NPN_GP")
for end in (c1["1"], r1["2"], r2["1"]):
    c.wire(end, base)
c.wire(base, q1["B"])
c.wire(c.add("label", 8, -10, net="vcc")["1"], r1["1"])
c.wire(r2["2"], c.add("ground", 8, 10)["1"])

# Collector and emitter.
rc = c.add("resistor", 13, -6, name="RC", resistance="4.7k")
c.wire(c.add("label", 13, -10, net="vcc")["1"], rc["1"])
c.wire(rc["2"], q1["C"])
re = c.add("resistor", 13, 6, name="RE", resistance="1k")
c.wire(q1["E"], re["1"])
c.wire(re["2"], c.add("ground", 13, 10)["1"])
ce = c.add("capacitor", 17, 6, name="CE", capacitance="100u")
c.wire(re["1"], ce["1"])
c.wire(ce["2"], c.add("ground", 17, 10)["1"])

# Output through C2 into the load.
c2 = c.add("capacitor", 16, -2, rotation=90, name="C2", capacitance="10u")
c.wire(q1["C"], c2["2"])
out = c.add("label", 20, -2, net="out")
c.wire(c2["1"], out["1"])
rl = c.add("resistor", 20, 2, name="RL", resistance="10k")
c.wire(out["1"], rl["1"])
c.wire(rl["2"], c.add("ground", 20, 6)["1"])

c.save(sys.argv[1])
