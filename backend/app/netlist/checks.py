"""Circuit checks: every mistake becomes a Diagnostic (docs/format-schema.md, section 8).

All problems are collected before answering (not only the first one), with a French message
for the student and `targets` for the editor to highlight.
"""

import math
import re
from collections import Counter
from dataclasses import dataclass, field

from app.models import (
    AcAnalysis,
    Analysis,
    Component,
    ComponentTarget,
    DcAnalysis,
    Diagnostic,
    DiagnosticCode,
    FreeEnd,
    JunctionEnd,
    JunctionTarget,
    NetTarget,
    PinEnd,
    PinTarget,
    Schematic,
    Target,
    TranAnalysis,
    WireTarget,
)
from app.netlist.connectivity import Nodes, touches
from app.netlist.library import SUBCIRCUIT_PREFIX, ComponentType, spice_name
from app.netlist.timestep import tran_step_warnings
from app.netlist.values import InvalidValueError, as_mega, has_milli_suffix, parse_value
from app.netlist.writer import tran_max_step

LABEL_NAME = re.compile(r"[A-Za-z][A-Za-z0-9_]*")
AUTOMATIC_NAME = re.compile(r"n\d+", re.IGNORECASE)
SOURCE_TYPES = ("voltage_source", "current_source")
MAX_SHOWN = 30  # characters of a typed value quoted in a message
GROUND_NODE = "0"

# Above this many points, a warning says the simulation may be slow (#409). Not a limit.
WARN_POINTS = 200_000

# Errors after which the nodes cannot be built safely.
BLOCKING: set[DiagnosticCode] = {
    "DUPLICATE_ID",
    "UNKNOWN_TYPE",
    "UNKNOWN_ENDPOINT",
    "BAD_LABEL_NAME",
}


@dataclass
class Report:
    errors: list[Diagnostic] = field(default_factory=list)
    warnings: list[Diagnostic] = field(default_factory=list)

    def error(self, code: DiagnosticCode, message: str, *targets: Target) -> None:
        self.errors.append(Diagnostic(code=code, message=message, targets=list(targets)))

    def warning(self, code: DiagnosticCode, message: str, *targets: Target) -> None:
        self.warnings.append(Diagnostic(code=code, message=message, targets=list(targets)))

    @property
    def blocking(self) -> bool:
        return any(e.code in BLOCKING for e in self.errors)


def describe(comp: Component) -> str:
    """How a component is called in a message: 'R1', 'la masse', "l'étiquette out"."""
    if comp.type == "ground":
        return "la masse"
    if comp.type == "label":
        return f"l'étiquette {comp.params.get('net', '')}".rstrip()
    return comp.name or f"le composant {comp.id}"


def shown(value: str) -> str:
    """A value typed by the student, as quoted in a message: cut after MAX_SHOWN characters, so
    a value of thousands of characters does not fill the screen (#314)."""
    return value if len(value) <= MAX_SHOWN else value[:MAX_SHOWN] + "…"


def capitalize(text: str) -> str:
    return text[:1].upper() + text[1:]


def check_structure(
    schematic: Schematic, analysis: Analysis, library: dict[str, ComponentType]
) -> Report:
    """Checks that do not need the nodes."""
    report = Report()
    components = {c.id: c for c in schematic.components}
    junctions = {j.id for j in schematic.junctions}

    # Ids: components, junctions and wires share one id space.
    ids = Counter(
        [c.id for c in schematic.components]
        + [j.id for j in schematic.junctions]
        + [w.id for w in schematic.wires]
    )
    for duplicate in (i for i, n in ids.items() if n > 1):
        targets: list[Target] = []
        if duplicate in components:
            targets.append(ComponentTarget(comp=duplicate))
        if duplicate in junctions:
            targets.append(JunctionTarget(junction=duplicate))
        if any(w.id == duplicate for w in schematic.wires):
            targets.append(WireTarget(wire=duplicate))
        report.error(
            "DUPLICATE_ID", f"Deux éléments ont le même identifiant {duplicate}.", *targets
        )

    if not any(c.type == "ground" for c in schematic.components):
        report.error("NO_GROUND", "Le circuit n'a pas de masse.")

    for comp in schematic.components:
        ctype = library.get(comp.type)
        if ctype is None:
            report.error(
                "UNKNOWN_TYPE",
                f"Le type « {comp.type} » n'existe pas dans la bibliothèque.",
                ComponentTarget(comp=comp.id),
            )
            continue
        _check_name(report, comp, ctype)
        _check_params(report, comp, ctype)

    _check_duplicate_names(report, schematic, library)
    _check_wires(report, schematic, components, junctions, library)
    _check_analysis(report, analysis, components)
    if isinstance(analysis, TranAnalysis) and _finite(analysis):
        report.warnings += tran_step_warnings(schematic, analysis)
    return report


def _finite(analysis: Analysis) -> bool:
    """JSON accepts 1e999, Infinity or NaN: such a number cannot be written in a netlist."""
    numbers = [v for v in analysis.model_dump().values() if isinstance(v, float)]
    return all(math.isfinite(v) for v in numbers)


def _check_name(report: Report, comp: Component, ctype: ComponentType) -> None:
    if ctype.prefix is None:
        return  # ground and label have no name
    target = ComponentTarget(comp=comp.id)
    if not comp.name:
        report.error("MISSING_NAME", f"Un composant « {ctype.label} » n'a pas de nom.", target)
    elif ctype.prefix == SUBCIRCUIT_PREFIX:
        # An op-amp can be called U1, as in LTspice: the netlist writes XU1 (#417).
        if not LABEL_NAME.fullmatch(comp.name):
            report.error(
                "BAD_PREFIX",
                f"{comp.name} n'est pas un nom valide pour « {ctype.label} » : il doit commencer "
                "par une lettre et ne contenir que des lettres, des chiffres et _ (par ex. U1).",
                target,
            )
    elif not comp.name.upper().startswith(ctype.prefix) or not LABEL_NAME.fullmatch(comp.name):
        report.error(
            "BAD_PREFIX",
            f"{comp.name} n'est pas un nom valide pour « {ctype.label} » : il doit commencer "
            f"par {ctype.prefix} et ne contenir que des lettres, des chiffres et _.",
            target,
        )


def _check_params(report: Report, comp: Component, ctype: ComponentType) -> None:
    target = ComponentTarget(comp=comp.id)
    who = capitalize(describe(comp))
    for param in ctype.used_params(comp.params):
        value = comp.params.get(param.name, "").strip()
        if not value:
            if ctype.spice is None and param.kind == "choice":
                # Drawing only (the direction of a label): never in the netlist, and files
                # saved before the parameter existed lack it. Absent means its default.
                continue
            report.error("MISSING_PARAM", f"{who} : « {param.label} » n'est pas renseigné.", target)
        elif param.kind == "choice":
            if value not in {o.value for o in param.options}:
                report.error(
                    "BAD_VALUE", f"{who} : « {shown(value)} » n'est pas un choix possible.", target
                )
        elif param.kind == "text":
            if not LABEL_NAME.fullmatch(value) or AUTOMATIC_NAME.fullmatch(value):
                report.error(
                    "BAD_LABEL_NAME",
                    f"« {shown(value)} » n'est pas un nom de nœud valide : lettres, chiffres et "
                    "_, en commençant par une lettre, et pas n1, n2… (réservés aux noms "
                    "automatiques).",
                    target,
                )
        else:
            try:
                parse_value(value)
            except InvalidValueError:
                report.error(
                    "BAD_VALUE",
                    f"{who} : « {shown(value)} » n'est pas une valeur valide pour "
                    f"« {param.label} ».",
                    target,
                )
                continue
            if has_milli_suffix(value):
                report.warning(
                    "MILLI_SUFFIX",
                    f"{who} : « {value} » se lit « milli » en SPICE. Pour « méga », écris "
                    f"« {as_mega(value)} ».",
                    target,
                )


def _check_duplicate_names(
    report: Report, schematic: Schematic, library: dict[str, ComponentType]
) -> None:
    # Grouped by name in the netlist, where SPICE ignores case: an op-amp "U1" and another
    # "XU1" would both be the element XU1 (#417).
    by_name: dict[str, list[Component]] = {}
    for comp in schematic.components:
        ctype = library.get(comp.type)
        if comp.name and ctype is not None and ctype.prefix is not None:
            by_name.setdefault(spice_name(comp.name, ctype.prefix).upper(), []).append(comp)
    for same in by_name.values():
        if len(same) < 2:
            continue
        shown = sorted({c.name or "" for c in same})
        if len({name.upper() for name in shown}) == 1:
            message = f"Plusieurs composants s'appellent {same[0].name}."
        else:
            spice = spice_name(same[0].name or "", SUBCIRCUIT_PREFIX)
            message = (
                f"{' et '.join(shown)} donnent le même nom {spice} dans la netlist : "
                "renomme l'un des deux."
            )
        report.error("DUPLICATE_NAME", message, *(ComponentTarget(comp=c.id) for c in same))


def _check_wires(
    report: Report,
    schematic: Schematic,
    components: dict[str, Component],
    junctions: set[str],
    library: dict[str, ComponentType],
) -> None:
    junction_wires: Counter[str] = Counter()
    for wire in schematic.wires:
        target = WireTarget(wire=wire.id)
        for end in (wire.from_, wire.to):
            if isinstance(end, PinEnd):
                comp = components.get(end.comp)
                ctype = library.get(comp.type) if comp else None
                known = comp is not None and (
                    ctype is None or end.pin in {p.name for p in ctype.pins}
                )
                if not known:
                    report.error(
                        "UNKNOWN_ENDPOINT",
                        f"Le fil {wire.id} est accroché à un composant ou une broche qui "
                        "n'existe pas.",
                        target,
                    )
            elif isinstance(end, JunctionEnd):
                junction_wires[end.junction] += 1
                if end.junction not in junctions:
                    report.error(
                        "UNKNOWN_ENDPOINT",
                        f"Le fil {wire.id} est accroché à une jonction qui n'existe pas.",
                        target,
                    )
        if isinstance(wire.from_, FreeEnd) or isinstance(wire.to, FreeEnd):
            report.warning(
                "WIRE_DANGLING", f"Le fil {wire.id} a un bout qui n'est relié à rien.", target
            )
    for junction in schematic.junctions:
        if junction_wires[junction.id] < 2:
            report.warning(
                "JUNCTION_DANGLING",
                f"La jonction {junction.id} est reliée à moins de 2 fils.",
                JunctionTarget(junction=junction.id),
            )


def _check_analysis(report: Report, analysis: Analysis, components: dict[str, Component]) -> None:
    def is_source(comp_id: str) -> bool:
        comp = components.get(comp_id)
        return comp is not None and comp.type in SOURCE_TYPES

    if isinstance(analysis, AcAnalysis) and not is_source(analysis.input_source_id):
        report.error(
            "AC_SOURCE_NOT_FOUND",
            "La source d'entrée de l'analyse AC n'existe pas ou n'est pas une source.",
        )
    if isinstance(analysis, DcAnalysis) and not is_source(analysis.source_id):
        report.error(
            "DC_SOURCE_NOT_FOUND", "La source balayée n'existe pas ou n'est pas une source."
        )

    if not _finite(analysis):
        report.error("BAD_VALUE", "L'analyse contient une valeur infinie ou invalide.")
        return
    _check_points(report, analysis)


def minimum_points(analysis: Analysis) -> float:
    """The fewest points ngspice can give for this analysis (#241). With an adaptive step a
    `.tran` may give more, never fewer: refusing on this number never blocks a simulation that
    could have worked."""
    if isinstance(analysis, TranAnalysis):
        # Without a maximum step, ngspice takes stop_time / 1000 (writer.analysis_line).
        max_step = tran_max_step(analysis)
        return analysis.stop_time / max_step if max_step else 1000
    if isinstance(analysis, DcAnalysis):
        return abs(analysis.stop - analysis.start) / analysis.step + 1
    if isinstance(analysis, AcAnalysis):
        low, high = sorted((analysis.start_frequency, analysis.stop_frequency))
        return math.log10(high / low) * analysis.points_per_decade + 1
    return 1


def _thousands(value: float) -> str:
    """10000000 -> '10 000 000', with the narrow no-break space of French."""
    return f"{value:,.0f}".replace(",", " ")


def _tran_advice(analysis: TranAnalysis) -> str:
    """Name the setting that sets the step: the number of points (#334) or the maximum step."""
    by_points = analysis.points is not None and (
        analysis.max_step is None or analysis.stop_time / analysis.points <= analysis.max_step
    )
    if by_points:
        return "réduis le nombre de points ou la durée"
    return "augmente le pas maximal ou réduis la durée"


def _check_points(report: Report, analysis: Analysis) -> None:
    points = minimum_points(analysis)
    if points > WARN_POINTS:
        if isinstance(analysis, TranAnalysis):
            advice = _tran_advice(analysis)
        elif isinstance(analysis, DcAnalysis):
            advice = "augmente le pas du balayage"
        else:
            advice = "réduis le nombre de points par décade ou la plage de fréquences"
        # A warning, not an error: the simulation runs anyway (#409).
        report.warning(
            "SIMULATION_FAILED",
            f"La simulation produira au moins {_thousands(points)} points : elle peut être "
            f"lente et les courbes lourdes à afficher. Pour aller plus vite, {advice}.",
        )


def check_nodes(
    report: Report, schematic: Schematic, nodes: Nodes, library: dict[str, ComponentType]
) -> None:
    """Checks that need the nodes: pins left alone, conflicting labels."""
    components = {c.id: c for c in schematic.components}
    for comp in schematic.components:
        for pin in library[comp.type].pins:
            if not touches(nodes, comp, pin.name):
                where = (
                    capitalize(describe(comp))
                    if len(library[comp.type].pins) == 1
                    else f"La broche {pin.name} de {describe(comp)}"
                )
                report.error(
                    "PIN_NOT_CONNECTED",
                    f"{where} n'est reliée à rien.",
                    PinTarget(comp=comp.id, pin=pin.name),
                )
    for label_ids in nodes.label_conflicts:
        names = " et ".join(sorted({components[i].params["net"] for i in label_ids}))
        report.error(
            "LABEL_CONFLICT",
            f"Le nœud porte plusieurs noms : {names}.",
            *(ComponentTarget(comp=i) for i in label_ids),
        )
    for label_id in nodes.labels_on_ground:
        report.error(
            "LABEL_ON_GROUND",
            f"{capitalize(describe(components[label_id]))} est reliée à la masse.",
            ComponentTarget(comp=label_id),
        )
    for comp in schematic.components:
        _check_shorted(report, comp, nodes, library[comp.type])


def _check_shorted(report: Report, comp: Component, nodes: Nodes, ctype: ComponentType) -> None:
    """SHORTED_COMPONENT (#262): every pin of a component on one node, so it has no effect.

    Not for a voltage source (ngspice already fails with VOLTAGE_SOURCE_LOOP), nor for a
    component with one pin (ground, label), nor for one whose pins are only partly shorted (a
    transistor wired as a diode is on purpose).
    """
    if ctype.spice is None or comp.type == "voltage_source" or len(ctype.pins) < 2:
        return
    if not all(touches(nodes, comp, pin.name) for pin in ctype.pins):
        return  # PIN_NOT_CONNECTED already says what is wrong
    shared = {nodes.pin_node.get((comp.id, pin.name)) for pin in ctype.pins}
    if len(shared) != 1 or None in shared:
        return
    node = shared.pop()
    where = "à la masse" if node == GROUND_NODE else f"au même nœud ({node})"
    report.warning(
        "SHORTED_COMPONENT",
        f"{capitalize(describe(comp))} est court-circuité : toutes ses broches sont reliées "
        f"{where}, il n'a aucun effet.",
        ComponentTarget(comp=comp.id),
        NetTarget(net=node),
    )
