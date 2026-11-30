"""Build a Psice schematic in Python and save it as a file the editor opens.

Usage (from the repository root):

    uv run --project backend python my_circuit.py

where `my_circuit.py` does:

    import sys; sys.path.insert(0, ".claude/skills/creer-circuit")
    from circuit import Circuit

    c = Circuit("Filtre RC")
    v1 = c.add("voltage_source", 0, 4, name="V1", waveform="dc", dc="5")
    ...
    c.wire(v1["+"], r1["1"])
    c.save("C:/Users/<me>/Documents/filtre.psice.json")

`save` checks the schematic with the backend (contract + netlist) and refuses to write a file
that has errors.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO / "backend"))

from app.models.schematic import Schematic
from app.models.simulation import OpAnalysis
from app.netlist.generate import generate_netlist
from app.netlist.library import get_library

LIBRARY = get_library()


def place(x: int, y: int, rotation: int, mirror: bool) -> tuple[int, int]:
    """Pin offset at rotation 0 -> offset once placed (mirror first, then clockwise, y down)."""
    if mirror:
        x = -x
    if rotation == 0:
        return x, y
    if rotation == 90:
        return -y, x
    if rotation == 180:
        return -x, -y
    if rotation == 270:
        return y, -x
    raise ValueError("Only rotations 0, 90, 180 and 270 are supported here.")


class Part:
    """A placed component: `part["+"]` is the end of a wire on its pin `+`."""

    def __init__(self, data: dict) -> None:
        self.data = data
        self.id = data["id"]

    def __getitem__(self, pin: str) -> dict:
        names = [p.name for p in LIBRARY[self.data["type"]].pins]
        if pin not in names:
            raise KeyError(f"{self.data['type']} has no pin {pin!r} (pins: {names})")
        return {"comp": self.id, "pin": pin}

    def pin_at(self, pin: str) -> tuple[int, int]:
        """Absolute grid position of a pin."""
        p = next(p for p in LIBRARY[self.data["type"]].pins if p.name == pin)
        dx, dy = place(p.x, p.y, self.data["rotation"], self.data["mirror"])
        pos = self.data["position"]
        return pos["x"] + dx, pos["y"] + dy


class Circuit:
    def __init__(self, title: str) -> None:
        self.title = title
        self.parts: dict[str, Part] = {}
        self.junctions: dict[str, tuple[int, int]] = {}
        self.wires: list[dict] = []

    def add(
        self,
        ctype: str,
        x: int,
        y: int,
        rotation: int = 0,
        mirror: bool = False,
        name: str | None = None,
        **params: str,
    ) -> Part:
        """Place a component. Params are strings, as typed in the editor ('4.7k', '10u')."""
        if ctype not in LIBRARY:
            raise KeyError(f"Unknown type {ctype!r} (types: {sorted(LIBRARY)})")
        known = {p.name for p in LIBRARY[ctype].params}
        unknown = set(params) - known
        if unknown:
            raise KeyError(
                f"{ctype} has no parameter {sorted(unknown)} (params: {sorted(known)})"
            )
        cid = f"c{len(self.parts) + 1}"
        data = {
            "id": cid,
            "type": ctype,
            "position": {"x": x, "y": y},
            "rotation": rotation,
            "mirror": mirror,
            # Library defaults first, as the editor does when it places a component.
            "params": {
                **{p.name: p.default for p in LIBRARY[ctype].params},
                **{k: str(v) for k, v in params.items()},
            },
        }
        if name:
            data["name"] = name
        part = Part(data)
        self.parts[cid] = part
        return part

    def junction(self, x: int, y: int) -> dict:
        """A 'T' point where three wires or more meet away from a pin."""
        jid = f"j{len(self.junctions) + 1}"
        self.junctions[jid] = (x, y)
        return {"junction": jid}

    def _at(self, end: dict) -> tuple[int, int]:
        if "junction" in end:
            return self.junctions[end["junction"]]
        return self.parts[end["comp"]].pin_at(end["pin"])

    def wire(self, a: dict, b: dict, *bends: tuple[int, int]) -> None:
        """Wire two ends. Without bends, an L is drawn when the ends are not aligned."""
        if not bends:
            (ax, ay), (bx, by) = self._at(a), self._at(b)
            if ax != bx and ay != by:
                bends = ((bx, ay),)
        self.wires.append(
            {
                "id": f"w{len(self.wires) + 1}",
                "from": a,
                "to": b,
                "points": [{"x": x, "y": y} for x, y in bends],
            }
        )

    def doc(self) -> dict:
        return {
            "version": 2,
            "title": self.title,
            "components": [p.data for p in self.parts.values()],
            "junctions": [
                {"id": j, "position": {"x": x, "y": y}}
                for j, (x, y) in self.junctions.items()
            ],
            "wires": self.wires,
            "texts": [],
        }

    def check(self) -> None:
        """Validate with the backend; raise if the netlist has errors, print warnings."""
        schematic = Schematic.model_validate(self.doc())
        result = generate_netlist(schematic, OpAnalysis())
        for w in result.warnings:
            print(f"Avertissement {w.code} : {w.message}")
        if result.errors:
            raise ValueError(
                "Le schéma a des erreurs :\n"
                + "\n".join(f"- {e.code} : {e.message}" for e in result.errors)
            )
        print(result.netlist)

    def save(self, path: str) -> None:
        """Check, then write the file the editor opens (envelope psice-schematic v1)."""
        self.check()
        envelope = {"format": "psice-schematic", "version": 1, "doc": self.doc()}
        Path(path).write_text(
            json.dumps(envelope, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(f"Écrit : {path}")
