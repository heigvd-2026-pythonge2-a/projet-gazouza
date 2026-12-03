"""Frontend audit (#458): RC ladders of growing size, to measure the editor.

Run from the repository root:
    uv run --project backend python docs/audit-frontend/gen_ladder.py 100 300 500
It writes ladder-<n>.psice in the current folder (n = sources, resistors and capacitors; each
part also brings its labels, grounds and wires, see the report).
"""

import json
import sys
from pathlib import Path

sys.path.insert(
    0, str(Path(__file__).resolve().parents[2] / ".claude/skills/creer-circuit")
)
from circuit import Circuit


def build(parts: int, out: str) -> None:
    # RC ladder drawn with c.place: each part brings its wires, labels and grounds.
    c = Circuit(f"Echelle RC {parts}", columns=10)
    c.place(
        "voltage_source",
        {"+": "s0", "-": "0"},
        waveform="sin",
        amplitude="1",
        frequency="1k",
    )
    i = 0
    placed = 1
    while placed < parts:
        c.place("resistor", {"1": f"s{i}", "2": f"s{i + 1}"}, resistance="1k")
        c.place("capacitor", {"1": f"s{i + 1}", "2": "0"}, capacitance="10n")
        placed += 2
        i += 1
    c.check()
    d = c.doc()
    envelope = {"format": "psice-schematic", "version": 1, "doc": d}
    Path(out).write_text(json.dumps(envelope, ensure_ascii=False), encoding="utf-8")
    kinds = {}
    for comp in d["components"]:
        kinds[comp["type"]] = kinds.get(comp["type"], 0) + 1
    print(out, "components", len(d["components"]), kinds, "wires", len(d["wires"]))


for n in (int(a) for a in sys.argv[1:]):
    build(n, f"ladder-{n}.psice")
