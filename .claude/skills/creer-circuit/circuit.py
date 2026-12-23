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
    c.save("C:/Users/<me>/Documents/filtre.psice")

For a big circuit, `c.place(type, {pin: net})` puts parts on a grid and ties each pin to a
label (or a ground for net "0"): no coordinates, no wires to draw.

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
from app.netlist.checks import AUTOMATIC_NAME, RESERVED_NODE_NAMES
from app.netlist.generate import generate_netlist
from app.netlist.library import LABEL_NAME, SUBCIRCUIT_PREFIX, get_library, spice_name
from app.netlist.node_names import NODE_NAME

LIBRARY = get_library()


def offset(x: int, y: int, rotation: int, mirror: bool) -> tuple[int, int]:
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
        dx, dy = offset(p.x, p.y, self.data["rotation"], self.data["mirror"])
        pos = self.data["position"]
        return pos["x"] + dx, pos["y"] + dy


# Grid used by `Circuit.place`: wide enough for a transistor or an op-amp and its stubs.
COL_W = 12
ROW_H = 16


def check_net(net: str) -> None:
    """Raise early on a label name the backend refuses (BAD_LABEL_NAME)."""
    if net.lower() in RESERVED_NODE_NAMES:
        raise ValueError(
            f"Invalid net name {net!r}: {', '.join(sorted(RESERVED_NODE_NAMES))} are reserved by "
            "the simulator (any case). For the ground, use net '0' in `place` or a 'ground' part."
        )
    if not NODE_NAME.fullmatch(net) or AUTOMATIC_NAME.fullmatch(net):
        raise ValueError(
            f"Invalid net name {net!r}: letters, digits, _, + and -, with at least one letter or "
            "digit, but not only digits, and not n1, n2... (reserved for automatic names). "
            "Try 'vinv', 'v+', '-15'..."
        )


class Circuit:
    def __init__(self, title: str, columns: int = 8) -> None:
        self.title = title
        self.parts: dict[str, Part] = {}
        self.junctions: dict[str, tuple[int, int]] = {}
        self.wires: list[dict] = []
        self.columns = columns  # parts per row for `place`
        self._row = 0
        self._col = 0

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
        """Place a component. Params are strings, as typed in the editor ('4.7k', '10u').

        Without `name`, the next free one is used (R1, R2...; U1 for an op-amp, T1 for a
        transformer, D1 for a LED).
        """
        if ctype not in LIBRARY:
            raise KeyError(f"Unknown type {ctype!r} (types: {sorted(LIBRARY)})")
        prefix = LIBRARY[ctype].prefix
        if prefix is None:
            name = None
        elif name is None:
            name = self._free_name(prefix, ctype)
        elif not LABEL_NAME.fullmatch(name) or (
            prefix != SUBCIRCUIT_PREFIX and not name.upper().startswith(prefix)
        ):
            raise ValueError(
                f"Invalid name {name!r} for {ctype}: it must start with {prefix} "
                "(R, C, L, V, I, D for diode/zener/led, Q, M, S; an op-amp's or transformer's "
                "name is free, U1 / T1 as in LTspice) and hold only letters, digits and _."
            )
        elif spice_name(name, prefix).upper() in self._spice_names():
            raise ValueError(f"Name {name!r} is already used (in the netlist, U1 is XU1).")
        if ctype == "label" and "net" in params:
            check_net(str(params["net"]))
        known = {p.name for p in LIBRARY[ctype].params}
        unknown = set(params) - known
        if unknown:
            raise KeyError(f"{ctype} has no parameter {sorted(unknown)} (params: {sorted(known)})")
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

    def _spice_names(self) -> set[str]:
        """Names of the parts in the netlist, upper case: an op-amp U1 is XU1 (#417)."""
        return {
            spice_name(p.data["name"], LIBRARY[p.data["type"]].prefix).upper()
            for p in self.parts.values()
            if p.data.get("name")
        }

    def _free_name(self, prefix: str, ctype: str = "") -> str:
        """R1, R2...; U1, U2... for an op-amp, as in LTspice and in the editor (#417); T1 for a
        transformer (#613)."""
        letter = prefix
        if prefix == SUBCIRCUIT_PREFIX:
            letter = "T" if ctype == "transformer" else "U"
        used = self._spice_names()
        n = 1
        while spice_name(f"{letter}{n}", prefix).upper() in used:
            n += 1
        return f"{letter}{n}"

    def place(
        self,
        ctype: str,
        nets: dict[str, str],
        rotation: int = 0,
        name: str | None = None,
        **params: str,
    ) -> Part:
        """Put a part on the next grid slot and tie each pin to a net by a short stub.

        Net "0" draws a ground, any other name a label: same name = same node, so no wire to
        route. Parts fill rows of `columns` slots; `new_row()` starts a row (one per block).
        """
        # Check first: a mistake (unknown type, missing pin, bad name or parameter) must leave
        # the circuit and the grid as they were.
        if ctype not in LIBRARY:
            raise KeyError(f"Unknown type {ctype!r} (types: {sorted(LIBRARY)})")
        names = [p.name for p in LIBRARY[ctype].pins]
        if set(nets) != set(names):
            raise KeyError(f"{ctype}: give one net per pin (pins: {names}, got: {sorted(nets)})")
        row, col = (self._row + 1, 0) if self._col >= self.columns else (self._row, self._col)
        x, y = 6 + col * COL_W, 6 + row * ROW_H
        part = self.add(ctype, x, y, rotation=rotation, name=name, **params)
        self._row, self._col = row, col + 1  # the slot is used only once the part is placed
        for pin, net in nets.items():
            px, py = part.pin_at(pin)
            dx, dy = px - x, py - y
            if abs(dx) >= abs(dy):  # stub of 2 units, away from the part's body
                sx, sy = px + (2 if dx > 0 else -2), py
            else:
                sx, sy = px, py + (2 if dy > 0 else -2)
            if net == "0" and sy < py:
                # Ground on a top pin: go up, aside, and put the ground beside the part.
                gnd = self.add("ground", px + 3, py + 1)
                self.wire(part[pin], gnd["1"], (px, py - 2), (px + 3, py - 2))
                continue
            end = self.add("ground", sx, sy) if net == "0" else self.add("label", sx, sy, net=net)
            self.wire(part[pin], end["1"])
        return part

    def new_row(self) -> None:
        """Start a new row of the `place` grid (skipped if the current one is empty)."""
        if self._col:
            self._row += 1
            self._col = 0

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
                {"id": j, "position": {"x": x, "y": y}} for j, (x, y) in self.junctions.items()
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
