"""Schematic + analysis -> NetlistResult: the whole netlist pipeline.

1. check the circuit (all errors at once)          -> checks.py
2. group pins into nodes and name them             -> connectivity.py
3. write one line per component + the analysis     -> writer.py
"""

import re

from app.models import (
    AcAnalysis,
    Analysis,
    Component,
    NetlistResult,
    NoiseAnalysis,
    Schematic,
    TranAnalysis,
)
from app.netlist.checks import check_nodes, check_output_nodes, check_structure, initial_voltages
from app.netlist.connectivity import Nodes, build_nodes
from app.netlist.library import ComponentType, get_library, spice_name
from app.netlist.node_names import rename, restore_nets
from app.netlist.writer import analysis_line, component_line, parameter_line

# Control characters, \r and \n included, plus the Unicode line breaks. A title containing one
# would start a new SPICE line: anyone could hide directives in a schematic file.
LINE_BREAKS = re.compile(r"[\x00-\x1f\x7f\x85\u2028\u2029]")


def upgrade_params(schematic: Schematic) -> Schematic:
    """Files saved before #165 kept the delay of a sine in `delay` (shared with the pulse): it
    becomes `sin_delay`, so these files still simulate as before."""
    old = [
        c
        for c in schematic.components
        if c.params.get("waveform") == "sin" and "delay" in c.params and "sin_delay" not in c.params
    ]
    if not old:
        return schematic
    upgraded = {c.id: c.model_copy(update={"params": {**c.params, "sin_delay": c.params["delay"]}})
                for c in old}  # fmt: skip
    return schematic.model_copy(
        update={"components": [upgraded.get(c.id, c) for c in schematic.components]}
    )


def header(title: str | None) -> str:
    """The first line of the netlist ('* Circuit RC'), always on a single line."""
    return "* " + (LINE_BREAKS.sub(" ", title or "").strip() or "Psice")


def used_models(comp: Component, ctype: ComponentType) -> dict[str, str]:
    """The models of `ctype` this component uses: the value of its 'choice' parameters (the
    'model' choice) and the words written as is in the template.

    Not the whole SPICE line: a node named like another model (a label "DLED" next to a
    D1N4148 diode) must not add that model. The text comes from the library only.
    """
    names = ctype.fixed_tokens() | {
        comp.params[p.name].strip().lower()
        for p in ctype.used_params(comp.params)
        if p.kind == "choice"
    }
    return {
        name.lower(): text.strip() for name, text in ctype.models.items() if name.lower() in names
    }


def initial_conditions_line(schematic: Schematic, nodes: Nodes) -> str | None:
    """'.ic v(out)=5 v(bias)=1u': the initial voltages of the labels (#653), one per node.

    Without `uic`: ngspice still computes the operating point, with these nodes held at their
    voltage, then lets them go at t=0, as LTspice does. The checks made sure the labels of one
    node agree, and the values are checked SPICE numbers.
    """
    by_node = initial_voltages(schematic, nodes)
    if not by_node:
        return None
    return ".ic " + " ".join(
        f"v({node})={labels[0].params['ic'].strip()}" for node, labels in by_node.items()
    )


def generate_netlist(
    schematic: Schematic,
    analysis: Analysis,
    library: dict[str, ComponentType] | None = None,
) -> NetlistResult:
    """Translate a schematic into a SPICE netlist runnable by ngspice.

    Predictable mistakes are returned in `errors` / `warnings`, never raised. If there is an
    error, `netlist` is empty.
    """
    result, nodes = netlist_and_nodes(schematic, analysis, library)
    if nodes is None or not nodes.shown:
        return result
    return result.model_copy(update={"nets": restore_nets(result.nets, nodes.shown)})


def netlist_and_nodes(
    schematic: Schematic,
    analysis: Analysis,
    library: dict[str, ComponentType] | None = None,
) -> tuple[NetlistResult, Nodes | None]:
    """generate_netlist(), plus the nodes it computed (None if the checks stopped before):
    the LED warnings after the simulation reuse them instead of computing them again (#534).

    Both hold the names of the netlist ('v_p' for the label 'v+', #741), which the engine needs:
    give `Nodes.shown` to `restore_result` before showing the results."""
    library = get_library() if library is None else library
    schematic = upgrade_params(schematic)

    report = check_structure(schematic, analysis, library)
    if report.blocking:
        return NetlistResult(errors=report.errors, warnings=report.warnings), None

    nodes = build_nodes(schematic, library)
    check_nodes(report, schematic, nodes, library)
    check_output_nodes(report, analysis, nodes)
    if report.errors:
        return NetlistResult(errors=report.errors, warnings=report.warnings), nodes

    schematic, nodes = rename(schematic, nodes, library)

    # Names in the netlist: an op-amp "U1" is the element "XU1" (#417). `components` maps them
    # back to the schematic, so the results of ngspice find their component.
    names = {
        c.id: spice_name(c.name or "", library[c.type].prefix)
        for c in schematic.components
        if library[c.type].spice is not None
    }
    # ngspice needs 'AC 1' on the input of a .noise too, or stops on 'ac input not found'.
    ac_input = (
        analysis.input_source_id if isinstance(analysis, AcAnalysis | NoiseAnalysis) else None
    )

    lines = [header(schematic.title), *map(parameter_line, schematic.parameters)]
    models: dict[str, str] = {}  # model name (lower case) -> text, each written once
    for comp in schematic.components:
        if comp.id not in names:
            continue
        ctype = library[comp.type]
        line = component_line(comp, ctype, nodes.pin_node, ac_input=comp.id == ac_input)
        lines.append(line)
        models.update(used_models(comp, ctype))
    lines += models.values()
    if isinstance(analysis, TranAnalysis) and (ic := initial_conditions_line(schematic, nodes)):
        lines.append(ic)
    lines += [analysis_line(analysis, names, nodes.pin_node), ".end"]

    result = NetlistResult(
        netlist="\n".join(lines) + "\n",
        nets=nodes.nets,
        components={name: comp_id for comp_id, name in names.items()},
        warnings=report.warnings,
    )
    return result, nodes
