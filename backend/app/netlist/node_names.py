"""Node names a student writes ('v+', '-15', '5V') against those ngspice can read (#741).

ngspice reads `v(v+)` as an addition, so a name that is not one plain word gets another one in
the netlist: 'v+' -> 'v_p', '-15' -> 'n_m15'. Only the netlist and the engine see it:

1. the checks run on the schematic, with the names of the student;
2. `rename()` gives the nodes and the formulas their SPICE names, just before the netlist is
   written;
3. `restore_nets()` and `restore_result()` put the names of the student back in the answers.
"""

import re
from collections.abc import Iterable, Mapping
from dataclasses import replace

from app.models import Diagnostic, Schematic, SimulationResult, Trace
from app.models.netlist import NetTarget
from app.netlist.connectivity import Nodes
from app.netlist.formula import PROBE
from app.netlist.library import LABEL_NAME, ComponentType

# Letters, digits, '_', '+' and '-': not only digits (ngspice's own numbers, 0 is the ground),
# and at least one letter or digit.
NODE_NAME = re.compile(r"(?!\d+$)(?=.*[A-Za-z0-9])[A-Za-z0-9_+\-]+")


def spice_nodes(names: Iterable[str], taken: Iterable[str] = ()) -> dict[str, str]:
    """Name of the student -> SPICE name, for the names that need another one. Two names never
    get the same one, nor one of `taken` (any case), nor an automatic name (n1, n2...)."""
    names = list(names)
    used = {n.lower() for n in names} | {n.lower() for n in taken}
    renamed: dict[str, str] = {}
    for name in names:
        if name == "0" or LABEL_NAME.fullmatch(name):
            continue
        base = name.replace("+", "_p").replace("-", "_m")
        if not LABEL_NAME.fullmatch(base):  # starts with a digit, '+' or '-'
            base = f"n_{base.lstrip('_')}"
        candidate, number = base, 2
        while candidate.lower() in used:
            candidate, number = f"{base}_{number}", number + 1
        used.add(candidate.lower())
        renamed[name] = candidate
    return renamed


def rename(
    schematic: Schematic, nodes: Nodes, library: dict[str, ComponentType]
) -> tuple[Schematic, Nodes]:
    """The checked schematic and its nodes with SPICE names; `Nodes.shown` maps them back."""
    # The names of the components and of the parameters too: `restore_result` must not mistake a
    # source V_p, or a parameter v_p, for v+.
    taken = [c.name for c in schematic.components if c.name]
    taken += [p.name.strip() for p in schematic.parameters]
    names = dict.fromkeys([*nodes.pin_node.values(), *nodes.nets])
    renamed = spice_nodes(names, taken)
    if not renamed:
        return schematic, nodes
    nodes = replace(
        nodes,
        pin_node={pin: renamed.get(node, node) for pin, node in nodes.pin_node.items()},
        nets={renamed.get(node, node): wires for node, wires in nodes.nets.items()},
        shown={spice: name for name, spice in renamed.items()},
    )
    by_lower = {name.lower(): spice for name, spice in renamed.items()}

    def probe(match: re.Match[str]) -> str:
        if match[1].lower() != "v":
            return match[0]
        args = (arg.strip() for arg in match[2].split(","))
        return f"{match[1]}({','.join(by_lower.get(arg.lower(), arg) for arg in args)})"

    changed = []
    for comp in schematic.components:
        formulas = {
            p.name: PROBE.sub(probe, comp.params[p.name])
            for p in library[comp.type].used_params(comp.params)
            if p.kind == "expression"
        }
        if formulas:
            comp = comp.model_copy(update={"params": {**comp.params, **formulas}})
        changed.append(comp)
    return schematic.model_copy(update={"components": changed}), nodes


def restore_nets(nets: Mapping[str, list[str]], shown: Mapping[str, str]) -> dict[str, list[str]]:
    """`NetlistResult.nets` with the names of the student."""
    return {shown.get(node, node): wires for node, wires in nets.items()}


def restore_result(result: SimulationResult, shown: Mapping[str, str]) -> SimulationResult:
    """The names of the student in every place of a result that names a node."""
    if not shown:
        return result
    by_lower = {spice.lower(): name for spice, name in shown.items()}
    words = "|".join(sorted(map(re.escape, by_lower), key=len, reverse=True))
    pattern = re.compile(rf"(?<!\w)(?:{words})(?!\w)", re.IGNORECASE)

    def text(value: str) -> str:
        return pattern.sub(lambda match: by_lower[match[0].lower()], value)

    def traces(items: list[Trace]) -> list[Trace]:
        return [
            t if t.net is None else t.model_copy(update={"name": text(t.name), "net": text(t.net)})
            for t in items
        ]

    def diagnostics(items: list[Diagnostic]) -> list[Diagnostic]:
        return [
            d.model_copy(
                update={
                    "message": text(d.message),
                    "params": {
                        k: text(v) if isinstance(v, str) else v for k, v in d.params.items()
                    },
                    "targets": [
                        NetTarget(net=text(t.net)) if isinstance(t, NetTarget) else t
                        for t in d.targets
                    ],
                }
            )
            for d in items
        ]

    update: dict[str, object] = {
        "traces": traces(result.traces),
        "steps": [s.model_copy(update={"traces": traces(s.traces)}) for s in result.steps],
        "errors": diagnostics(result.errors),
        "warnings": diagnostics(result.warnings),
    }
    if result.transfer is not None:
        update["transfer"] = result.transfer.model_copy(
            update={"output": text(result.transfer.output)}
        )
    if result.noise is not None:
        update["noise"] = result.noise.model_copy(update={"output": text(result.noise.output)})
    return result.model_copy(update=update)
