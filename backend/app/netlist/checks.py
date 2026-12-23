"""Circuit checks: every mistake becomes a Diagnostic (docs/format-schema.md, section 8).

All problems are collected before answering (not only the first one), with a French message
for the student and `targets` for the editor to highlight.
"""

import math
import re
from collections import Counter
from collections.abc import Mapping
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
    NoiseAnalysis,
    PinEnd,
    PinTarget,
    Schematic,
    Target,
    TfAnalysis,
    TranAnalysis,
    WireTarget,
)
from app.netlist.connectivity import Nodes, touches
from app.netlist.expression import (
    NAME,
    RESERVED_NAMES,
    braced,
    check_expression,
    check_value_formula,
    formula_names,
    milli_number,
    parameter_formula,
)
from app.netlist.formula import ExpressionError, read_formula
from app.netlist.library import (
    LABEL_NAME,
    SUBCIRCUIT_PREFIX,
    ComponentType,
    ParamDef,
    spice_name,
)
from app.netlist.node_names import NODE_NAME
from app.netlist.pwl import SEPARATORS, PointsError, parse_points
from app.netlist.timestep import french_si, pulse_warnings, tran_step_warnings
from app.netlist.values import (
    InvalidValueError,
    as_mega,
    format_value,
    is_milli,
    parse_value_and_suffix,
)
from app.netlist.writer import tran_max_step

AUTOMATIC_NAME = re.compile(r"n\d+", re.IGNORECASE)
# Node names ngspice gives a meaning of its own: 'gnd' is the ground (a label 'gnd' would
# short its node to it), 'time' and 'frequency' are the x axis of a .tran and a .ac
# (v(time) would be lost, and an .op or .dc read as another analysis). 'temper' crashes it, and
# '.save v(alli)' saves every current instead of that voltage (#765).
RESERVED_NODE_NAMES = frozenset({"gnd", "time", "frequency", "temper", "alli"})
# The netlist adds sources named V__psice_<name> to read some currents (app/engines): a
# component may not take such a name.
SYNTHETIC_NAME_PART = "__psice_"
SOURCE_TYPES = ("voltage_source", "current_source")
MAX_SHOWN = 30  # characters of a typed value quoted in a message
# Parameters that must be above zero, or ngspice stops with an unclear message: a breakdown
# voltage of 0 V or less makes the operating point fail; a transformer ratio of 0 divides by
# zero ('inf unknown parameter'). Or it gives a wrong result without a word (#765): a resistor
# of 0 ohm breaks Kirchhoff's current law by 9 %, and a sine of 0 Hz is drawn at 1 / duration.
POSITIVE_PARAMS = {
    ("resistor", "resistance"),
    ("capacitor", "capacitance"),
    ("inductor", "inductance"),
    ("voltage_source", "frequency"),
    ("current_source", "frequency"),
    ("zener_ideal", "vz"),
    ("transformer", "ratio"),
    ("transformer", "inductance"),
}
# Durations of a pulse: ngspice accepts them below zero and draws another curve, without a word
# (a negative width: high all the time). Zero has a meaning: the shortest edge, a single pulse.
# Not `delay`, `sin_delay` nor `damping`: below zero, ngspice draws what is asked (the curve is
# ahead by that time, or grows).
NOT_NEGATIVE_PARAMS = {"rise", "fall", "width", "period"}
GROUND_NODE = "0"
IMPOSSIBLE = (
    "le calcul n'a pas de résultat (division par zéro, racine ou logarithme d'un nombre "
    "négatif, résultat trop grand…)."
)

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

    def error(
        self,
        code: DiagnosticCode,
        message: str,
        *targets: Target,
        params: dict[str, str | float | int] | None = None,
    ) -> None:
        self.errors.append(
            Diagnostic(code=code, message=message, targets=list(targets), params=params or {})
        )

    def warning(
        self,
        code: DiagnosticCode,
        message: str,
        *targets: Target,
        params: dict[str, str | float | int] | None = None,
    ) -> None:
        self.warnings.append(
            Diagnostic(code=code, message=message, targets=list(targets), params=params or {})
        )

    @property
    def blocking(self) -> bool:
        return any(e.code in BLOCKING for e in self.errors)


def _subject_params(comp: Component) -> dict[str, str]:
    """Structured subject fields mirroring `describe(comp)` for frontend i18n."""
    if comp.type == "ground":
        return {"subject_kind": "ground"}
    if comp.type == "label":
        return {"subject_kind": "label", "subject_name": comp.params.get("net", "")}
    if comp.name:
        return {"subject_kind": "named", "subject_name": comp.name}
    return {"subject_kind": "unnamed", "subject_name": comp.id}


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
            "DUPLICATE_ID",
            f"Deux éléments ont le même identifiant {duplicate}.",
            *targets,
            params={"id": duplicate},
        )

    if not any(c.type == "ground" for c in schematic.components):
        report.error("NO_GROUND", "Le circuit n'a pas de masse.")

    parameters = _check_parameters(report, schematic)
    for comp in schematic.components:
        ctype = library.get(comp.type)
        if ctype is None:
            report.error(
                "UNKNOWN_TYPE",
                f"Le type « {comp.type} » n'existe pas dans la bibliothèque.",
                ComponentTarget(comp=comp.id),
                params={"type": comp.type},
            )
            continue
        _check_name(report, comp, ctype)
        _check_params(report, comp, ctype, parameters)

    _check_duplicate_names(report, schematic, library)
    _check_expressions(report, schematic, library, parameters)
    _check_wires(report, schematic, components, junctions, library)
    _check_analysis(report, analysis, components)
    if not isinstance(analysis, TranAnalysis):
        for label in initial_voltage_labels(schematic):
            if not _valid_initial_voltage(label):
                continue  # already a BAD_VALUE: one message is enough
            report.warning(
                "INITIAL_VOLTAGE",
                f"La tension initiale de l'étiquette {label.params.get('net', '')} ne sert "
                "qu'en simulation temporelle (.tran) : elle est ignorée.",
                ComponentTarget(comp=label.id),
                params={"variant": "not_tran", "net": label.params.get("net", "")},
            )
    if isinstance(analysis, TranAnalysis) and _finite(analysis):
        report.warnings += pulse_warnings(schematic, analysis, parameters)
        report.warnings += tran_step_warnings(schematic, analysis, parameters)
    return report


def _finite(analysis: Analysis) -> bool:
    """JSON accepts 1e999, Infinity or NaN: such a number cannot be written in a netlist.
    Nor can a whole number too large for a float (points=10**400): it would overflow in
    every computation that uses it."""
    for value in analysis.model_dump().values():
        if isinstance(value, bool) or not isinstance(value, int | float):
            continue
        try:
            if not math.isfinite(float(value)):
                return False
        except OverflowError:
            return False
    return True


def _check_name(report: Report, comp: Component, ctype: ComponentType) -> None:
    if ctype.prefix is None:
        return  # ground and label have no name
    target = ComponentTarget(comp=comp.id)
    if not comp.name:
        report.error(
            "MISSING_NAME",
            f"Un composant « {ctype.label} » n'a pas de nom.",
            target,
            params={"type": comp.type, "label": ctype.label},
        )
    elif SYNTHETIC_NAME_PART in comp.name.lower():
        report.error(
            "BAD_PREFIX",
            f"{comp.name} n'est pas un nom valide pour « {ctype.label} » : "
            f"« {SYNTHETIC_NAME_PART} » est réservé aux noms ajoutés par Psice.",
            target,
            params={
                "name": comp.name,
                "type": comp.type,
                "label": ctype.label,
                "variant": "reserved",
            },
        )
    elif ctype.prefix == SUBCIRCUIT_PREFIX:
        # An op-amp can be called U1, as in LTspice: the netlist writes XU1 (#417).
        if not LABEL_NAME.fullmatch(comp.name):
            report.error(
                "BAD_PREFIX",
                f"{comp.name} n'est pas un nom valide pour « {ctype.label} » : il doit commencer "
                "par une lettre et ne contenir que des lettres, des chiffres et _ (par ex. U1).",
                target,
                params={
                    "name": comp.name,
                    "type": comp.type,
                    "label": ctype.label,
                    "variant": "subcircuit",
                },
            )
    elif not comp.name.upper().startswith(ctype.prefix) or not LABEL_NAME.fullmatch(comp.name):
        report.error(
            "BAD_PREFIX",
            f"{comp.name} n'est pas un nom valide pour « {ctype.label} » : il doit commencer "
            f"par {ctype.prefix} et ne contenir que des lettres, des chiffres et _.",
            target,
            params={
                "name": comp.name,
                "type": comp.type,
                "label": ctype.label,
                "prefix": ctype.prefix,
            },
        )


def _check_parameters(report: Report, schematic: Schematic) -> dict[str, float | None]:
    """The parameters of the schematic (#612): a valid name, given once, and a value that is a
    number or a formula of the others, without a loop. Returns the names (lower case) the
    component values may use, each with its value (None if it is wrong)."""
    names = {p.name.strip().lower() for p in schematic.parameters}
    values: dict[str, float | None] = {}
    formulas: dict[str, str] = {}
    reads: dict[str, set[str]] = {}
    shown_names: dict[str, str] = {}

    def error(parameter: str, message: str, variant: str, /, **params: str) -> None:
        report.error(
            "BAD_PARAMETER",
            f"Paramètre « {shown(parameter)} » : {message}",
            params={"parameter": shown(parameter), "variant": variant, **params},
        )

    for param in schematic.parameters:
        name = param.name.strip()
        key = name.lower()
        if not NAME.fullmatch(name):
            error(name, "un nom s'écrit avec des lettres, des chiffres et _, en commençant "
                  "par une lettre ou _.", "name")  # fmt: skip
            continue
        if key in RESERVED_NAMES:
            message = "ce nom est réservé (fonction, constante des formules ou mot du simulateur)."
            error(name, message, "reserved")
            continue
        if key in values:
            error(name, "un autre paramètre porte déjà ce nom (les majuscules ne comptent pas).",
                  "duplicate")  # fmt: skip
            continue
        values[key] = None
        shown_names[key] = name
        formula = parameter_formula(param.value)
        if formula is None:
            values[key], suffix = parse_value_and_suffix(param.value)
            if is_milli(suffix):
                _warn_milli(report, param.value.strip(), parameter=name)
            continue
        try:
            check_value_formula(formula, names)
        except ExpressionError as problem:
            error(name, str(problem), problem.variant, **problem.params)
            continue
        formulas[key] = formula
        reads[key] = formula_names(formula) & names
        if number := milli_number(formula):
            _warn_milli(report, number, parameter=name)

    order, cycles = _sort_parameters(reads)
    for cycle in cycles:
        loop = " → ".join(shown_names.get(n, n) for n in [*cycle, cycle[0]])
        report.error(
            "BAD_PARAMETER",
            f"Les paramètres {loop} dépendent les uns des autres : aucun ne peut être calculé.",
            params={"parameter": shown_names.get(cycle[0], cycle[0]), "variant": "cycle",
                    "cycle": loop},
        )  # fmt: skip
    for key in order:
        if key not in formulas:
            continue  # a number, or already an error
        result = read_formula(formulas[key], values)
        if result.impossible:  # said once: what reads this one has an unknown value
            error(shown_names[key], IMPOSSIBLE, "expression_result")
        else:
            values[key] = result.value
    return values


def _sort_parameters(reads: dict[str, set[str]]) -> tuple[list[str], list[list[str]]]:
    """The graph 'parameter -> the parameters its formula reads': its names, each after the
    ones it reads, and its loops, each once. Without recursion: a chain of thousands of
    parameters must not overflow the stack (#765)."""
    order: list[str] = []
    cycles: list[list[str]] = []
    done: set[str] = set()
    for start in sorted(reads):
        if start in done:
            continue
        path = [start]
        position = {start: 0}  # of the names of `path`
        todo = [iter(sorted(reads[start]))]
        while path:
            other = next(todo[-1], None)
            if other is None:  # everything this one reads is done
                todo.pop()
                name = path.pop()
                del position[name]
                done.add(name)
                order.append(name)
            elif other in position:
                cycles.append(path[position[other] :])
            elif other not in done:
                position[other] = len(path)
                path.append(other)
                todo.append(iter(sorted(reads.get(other, ()))))
    return order, cycles


def _warn_milli(
    report: Report, value: str, *, comp: Component | None = None, parameter: str = ""
) -> None:
    """MILLI_SUFFIX for a value of `comp`, or else of the parameter of the schematic."""
    subject: dict[str, str | float | int]
    if comp is not None:
        who, subject = capitalize(describe(comp)), {**_subject_params(comp)}
    else:
        who, subject = f"Paramètre « {shown(parameter)} »", {"parameter": shown(parameter)}
    mega = as_mega(value)
    report.warning(
        "MILLI_SUFFIX",
        f"{who} : « {value} » se lit « milli » en SPICE. Pour « méga », écris « {mega} ».",
        *([ComponentTarget(comp=comp.id)] if comp is not None else []),
        params={**subject, "value": value, "mega": mega},
    )


def _check_positive(
    report: Report, comp: Component, param: ParamDef, number: float, value: str
) -> None:
    """BAD_VALUE for a value of zero or less where ngspice needs more (POSITIVE_PARAMS), or a
    negative duration of a pulse (NOT_NEGATIVE_PARAMS)."""
    if number <= 0 and (comp.type, param.name) in POSITIVE_PARAMS:
        variant = "positive"
        rule = f"n'accepte qu'une valeur plus grande que zéro, pas « {value} »."
    elif number < 0 and comp.type in SOURCE_TYPES and param.name in NOT_NEGATIVE_PARAMS:
        variant = "negative"
        rule = f"n'accepte pas une valeur négative (« {value} »)."
    else:
        return
    report.error(
        "BAD_VALUE",
        f"{capitalize(describe(comp))} : « {param.label} » {rule}",
        ComponentTarget(comp=comp.id),
        params={
            **_subject_params(comp),
            "variant": variant,
            "value": value,
            "comp_type": comp.type,
            "param": param.name,
            "param_label": param.label,
        },
    )


def _check_params(
    report: Report,
    comp: Component,
    ctype: ComponentType,
    parameters: Mapping[str, float | None],
) -> None:
    target = ComponentTarget(comp=comp.id)
    who = capitalize(describe(comp))
    subject = _subject_params(comp)
    for param in ctype.used_params(comp.params):
        value = comp.params.get(param.name, "").strip()
        if param.kind == "points" and not SEPARATORS.sub("", value):
            value = ""  # ',,,' left after erasing the numbers: no point at all, so missing
        if not value:
            if param.optional:
                continue  # empty means "none" (no initial voltage on a label, #653)
            if ctype.spice is None and param.kind == "choice":
                # Drawing only (the direction of a label): never in the netlist, and files
                # saved before the parameter existed lack it. Absent means its default.
                continue
            report.error(
                "MISSING_PARAM",
                f"{who} : « {param.label} » n'est pas renseigné.",
                target,
                params={
                    **subject,
                    "comp_type": comp.type,
                    "param": param.name,
                    "param_label": param.label,
                },
            )
        elif param.kind == "choice":
            if value not in {o.value for o in param.options}:
                report.error(
                    "BAD_VALUE",
                    f"{who} : « {shown(value)} » n'est pas un choix possible.",
                    target,
                    params={**subject, "variant": "choice", "value": shown(value)},
                )
        elif param.kind == "text":
            if value.lower() in RESERVED_NODE_NAMES:
                report.error(
                    "BAD_LABEL_NAME",
                    f"« {shown(value)} » n'est pas un nom de nœud valide : gnd, time, "
                    "frequency, temper et alli sont réservés par le simulateur (pour la masse, "
                    "utilise le symbole de masse).",
                    target,
                    params={"value": shown(value), "variant": "reserved"},
                )
            elif not NODE_NAME.fullmatch(value) or AUTOMATIC_NAME.fullmatch(value):
                report.error(
                    "BAD_LABEL_NAME",
                    f"« {shown(value)} » n'est pas un nom de nœud valide : lettres, chiffres, _, "
                    "+ et -, mais pas seulement des chiffres, ni n1, n2… (réservés aux noms "
                    "automatiques).",
                    target,
                    params={"value": shown(value)},
                )
        elif param.kind == "expression":
            continue  # needs the whole schematic: _check_expressions
        elif param.kind == "points":
            try:
                parse_points(value)
            except PointsError as error:
                report.error(
                    "BAD_VALUE",
                    f"{who} : {error}",
                    target,
                    params={**subject, "variant": error.variant, **error.params},
                )
        elif ctype.spice is not None and (formula := braced(value)) is not None:
            # A value computed by ngspice from the parameters (#612): '{2*Rbase}'.
            try:
                check_value_formula(formula, set(parameters))
                result = read_formula(formula, parameters)
                if result.impossible:
                    raise ExpressionError("expression_result", IMPOSSIBLE)
            except ExpressionError as error:
                report.error(
                    "BAD_VALUE",
                    f"{who} : {error}",
                    target,
                    params={**subject, "variant": error.variant, **error.params},
                )
                continue
            if result.value is not None:
                computed = f"{shown(value)} = {format_value(result.value)}"
                _check_positive(report, comp, param, result.value, computed)
            if milli := milli_number(formula):
                _warn_milli(report, milli, comp=comp)
        else:
            try:
                number, suffix = parse_value_and_suffix(value)
            except InvalidValueError:
                report.error(
                    "BAD_VALUE",
                    f"{who} : « {shown(value)} » n'est pas une valeur valide pour "
                    f"« {param.label} ».",
                    target,
                    params={
                        **subject,
                        "variant": "param",
                        "value": shown(value),
                        "comp_type": comp.type,
                        "param": param.name,
                        "param_label": param.label,
                    },
                )
                continue
            _check_positive(report, comp, param, number, shown(value))
            if is_milli(suffix):
                _warn_milli(report, value, comp=comp)


def _check_expressions(
    report: Report,
    schematic: Schematic,
    library: dict[str, ComponentType],
    parameters: Mapping[str, float | None],
) -> None:
    """The formulas of the B sources (#614): v() names a labelled node, i() a voltage source."""
    nodes = {"0"} | {
        c.params.get("net", "").strip().lower() for c in schematic.components if c.type == "label"
    }
    sources = {
        spice_name(c.name, library[c.type].prefix).lower()
        for c in schematic.components
        if c.type == "voltage_source" and c.name and c.type in library
    }
    for comp in schematic.components:
        ctype = library.get(comp.type)
        if ctype is None:
            continue
        for param in ctype.used_params(comp.params):
            value = comp.params.get(param.name, "").strip()
            if param.kind != "expression" or not value:
                continue  # empty: MISSING_PARAM already
            try:
                check_expression(value, nodes, sources, set(parameters))
                # '1/0', 'v(in) + ln(0)': ngspice would give 1e32 V or -1e99 V without a word.
                if read_formula(value, {**parameters, "pi": math.pi}).impossible:
                    raise ExpressionError("expression_result", IMPOSSIBLE)
            except ExpressionError as error:
                report.error(
                    "BAD_VALUE",
                    f"{capitalize(describe(comp))} : {error}",
                    ComponentTarget(comp=comp.id),
                    params={**_subject_params(comp), "variant": error.variant, **error.params},
                )
            else:
                if milli := milli_number(value):
                    _warn_milli(report, milli, comp=comp)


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
            params: dict[str, str | float | int] = {
                "variant": "same",
                "name": same[0].name or "",
            }
        else:
            spice = spice_name(same[0].name or "", SUBCIRCUIT_PREFIX)
            message = (
                f"{' et '.join(shown)} donnent le même nom {spice} dans la netlist : "
                "renomme l'un des deux."
            )
            params = {"variant": "spice", "names": ", ".join(shown), "spice": spice}
        report.error(
            "DUPLICATE_NAME",
            message,
            *(ComponentTarget(comp=c.id) for c in same),
            params=params,
        )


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
                        params={"wire": wire.id, "variant": "pin"},
                    )
            elif isinstance(end, JunctionEnd):
                junction_wires[end.junction] += 1
                if end.junction not in junctions:
                    report.error(
                        "UNKNOWN_ENDPOINT",
                        f"Le fil {wire.id} est accroché à une jonction qui n'existe pas.",
                        target,
                        params={"wire": wire.id, "variant": "junction"},
                    )
        if isinstance(wire.from_, FreeEnd) or isinstance(wire.to, FreeEnd):
            report.warning(
                "WIRE_DANGLING",
                f"Le fil {wire.id} a un bout qui n'est relié à rien.",
                target,
                params={"wire": wire.id},
            )
    for junction in schematic.junctions:
        if junction_wires[junction.id] < 2:
            report.warning(
                "JUNCTION_DANGLING",
                f"La jonction {junction.id} est reliée à moins de 2 fils.",
                JunctionTarget(junction=junction.id),
                params={"junction": junction.id},
            )


def _check_analysis(report: Report, analysis: Analysis, components: dict[str, Component]) -> None:
    def is_source(comp_id: str) -> bool:
        comp = components.get(comp_id)
        return comp is not None and comp.type in SOURCE_TYPES

    if isinstance(analysis, AcAnalysis) and not is_source(analysis.input_source_id):
        report.error(
            "AC_SOURCE_NOT_FOUND",
            "La source d'entrée de l'analyse AC n'existe pas ou n'est pas une source.",
            params={"variant": "missing"},
        )
    if isinstance(analysis, DcAnalysis) and not is_source(analysis.source_id):
        report.error(
            "DC_SOURCE_NOT_FOUND",
            "La source balayée n'existe pas ou n'est pas une source.",
            params={"variant": "missing"},
        )
    if isinstance(analysis, TfAnalysis | NoiseAnalysis):
        _check_small_signal(report, analysis, components)

    if not _finite(analysis):
        report.error(
            "BAD_VALUE",
            "L'analyse contient une valeur infinie ou invalide.",
            params={"variant": "analysis"},
        )
        return
    if (
        isinstance(analysis, TranAnalysis)
        and analysis.start_time is not None
        and analysis.start_time >= analysis.stop_time
    ):
        report.error(
            "BAD_VALUE",
            f"Le début de l'enregistrement ({french_si(analysis.start_time, 's')}) doit être "
            f"avant la fin de la simulation ({french_si(analysis.stop_time, 's')}).",
            params={
                "variant": "tran_start",
                "start": analysis.start_time,
                "stop": analysis.stop_time,
            },
        )
        return
    if isinstance(analysis, AcAnalysis) and analysis.start_frequency > analysis.stop_frequency:
        report.error(
            "BAD_VALUE",
            f"La fréquence de début ({french_si(analysis.start_frequency, 'Hz')}) doit être "
            "inférieure ou égale à la fréquence de fin "
            f"({french_si(analysis.stop_frequency, 'Hz')}).",
            params={
                "variant": "ac_range",
                "start": analysis.start_frequency,
                "stop": analysis.stop_frequency,
            },
        )
        return
    if isinstance(analysis, NoiseAnalysis) and analysis.start_frequency >= analysis.stop_frequency:
        report.error(
            "NOISE_INVALID",
            f"La fréquence de début ({french_si(analysis.start_frequency, 'Hz')}) doit être "
            f"plus basse que la fréquence de fin ({french_si(analysis.stop_frequency, 'Hz')}).",
            params={
                "variant": "range",
                "start": analysis.start_frequency,
                "stop": analysis.stop_frequency,
            },
        )
        return  # no "many points" warning on top (review of #733), as for a .ac
    if isinstance(analysis, TranAnalysis) and (
        analysis.recorded_time() / 1000 == 0 or tran_max_step(analysis) == 0
    ):
        # A duration so short (1e-320 s) that its step rounds to 0: ngspice refuses a zero step.
        report.error(
            "BAD_VALUE",
            "L'analyse contient une valeur infinie ou invalide.",
            params={"variant": "analysis"},
        )
        return
    _check_points(report, analysis)


def minimum_points(analysis: Analysis) -> float:
    """The fewest points ngspice can give for this analysis (#241). With an adaptive step a
    `.tran` may give more, never fewer: refusing on this number never blocks a simulation that
    could have worked."""
    if isinstance(analysis, TranAnalysis):
        # Without a maximum step, ngspice takes 1000 points (writer.analysis_line). Only the
        # recorded part counts (#654): ngspice keeps nothing before start_time.
        max_step = tran_max_step(analysis)
        return analysis.recorded_time() / max_step if max_step else 1000
    if isinstance(analysis, DcAnalysis):
        return abs(analysis.stop - analysis.start) / analysis.step + 1
    if isinstance(analysis, AcAnalysis | NoiseAnalysis):  # same frequency sweep
        low, high = sorted((analysis.start_frequency, analysis.stop_frequency))
        # Not log10(high / low): 1e300 / 1e-300 overflows to inf.
        return (math.log10(high) - math.log10(low)) * analysis.points_per_decade + 1
    return 1


def _thousands(value: float) -> str:
    """10000000 -> '10 000 000', with the narrow no-break space of French."""
    return f"{value:,.0f}".replace(",", " ")


def _tran_advice(analysis: TranAnalysis) -> tuple[str, str]:
    """Name the setting that sets the step: the number of points (#334) or the maximum step."""
    by_points = analysis.points is not None and (
        analysis.max_step is None or analysis.recorded_time() / analysis.points <= analysis.max_step
    )
    if by_points:
        return "réduis le nombre de points ou la durée", "tran_points"
    return "augmente le pas maximal ou réduis la durée", "tran_max_step"


def _check_points(report: Report, analysis: Analysis) -> None:
    points = minimum_points(analysis)
    if points > WARN_POINTS:
        if isinstance(analysis, TranAnalysis):
            advice, advice_key = _tran_advice(analysis)
        elif isinstance(analysis, DcAnalysis):
            advice, advice_key = "augmente le pas du balayage", "dc_step"
        else:
            advice, advice_key = (
                "réduis le nombre de points par décade ou la plage de fréquences",
                "ac_points",
            )
        # A warning, not an error: the simulation runs anyway (#409).
        if math.isfinite(points):
            params: dict[str, str | float | int] = {
                "variant": "many_points",
                "points": round(points),
                "advice": advice_key,
            }
        else:
            params = {"variant": "too_many_points", "advice": advice_key}
        report.warning(
            "SIMULATION_FAILED",
            f"La simulation produira au moins {_thousands(points)} points : elle peut être "
            f"lente et les courbes lourdes à afficher. Pour aller plus vite, {advice}.",
            params=params,
        )


# What a `.tf` (#609) and a `.noise` (#610) are called in a message, and their error code.
_SMALL_SIGNAL: dict[str, tuple[DiagnosticCode, str]] = {
    "tf": ("TF_INVALID", "de la fonction de transfert"),
    "noise": ("NOISE_INVALID", "de l'analyse de bruit"),
}


def _check_small_signal(
    report: Report, analysis: TfAnalysis | NoiseAnalysis, components: dict[str, Component]
) -> None:
    """The sources of a `.tf` or a `.noise`: an input source, and for a `.tf` a voltage source
    for an output current (ngspice measures a current only through a voltage source)."""
    code, of = _SMALL_SIGNAL[analysis.kind]
    source = components.get(analysis.input_source_id)
    if source is None or source.type not in SOURCE_TYPES:
        report.error(
            code,
            f"La source d'entrée {of} n'existe pas ou n'est pas une source : choisis-la à "
            "nouveau dans la fenêtre d'analyse.",
            *([ComponentTarget(comp=source.id)] if source else []),
            params={"variant": "input_source"},
        )
    if not isinstance(analysis, TfAnalysis) or analysis.output_source_id is None:
        return
    output = components.get(analysis.output_source_id)
    if output is None or output.type != "voltage_source":
        report.error(
            code,
            "Une sortie en courant se mesure dans une source de tension du schéma : "
            "choisis-la à nouveau dans la fenêtre d'analyse.",
            *([ComponentTarget(comp=output.id)] if output else []),
            params={"variant": "output_source"},
        )


def check_output_nodes(report: Report, analysis: Analysis, nodes: Nodes) -> None:
    """The output pins of a `.tf` (#609) or a `.noise` (#610) exist, the output is not the
    ground, and the reference is on another node. The ground is node '0'."""
    if not isinstance(analysis, TfAnalysis | NoiseAnalysis) or analysis.output_pin is None:
        return
    code, of = _SMALL_SIGNAL[analysis.kind]
    pins = [p for p in (analysis.output_pin, analysis.output_ref_pin) if p is not None]
    if any((p.comp, p.pin) not in nodes.pin_node for p in pins):
        report.error(
            code,
            "La broche de sortie ou de référence n'existe plus : choisis-la à nouveau dans la "
            "fenêtre d'analyse.",
            params={"variant": "output_pin"},
        )
        return
    output, *ref = (nodes.pin_node[(p.comp, p.pin)] for p in pins)
    if output == "0":
        report.error(
            code,
            f"La sortie {of} ne peut pas être la masse.",
            PinTarget(comp=analysis.output_pin.comp, pin=analysis.output_pin.pin),
            params={"variant": "ground"},
        )
    elif ref and ref[0] == output:
        report.error(
            code,
            "La référence est reliée au même nœud que la sortie : choisis une broche d'un "
            "autre nœud.",
            params={"variant": "same_net"},
        )


def check_nodes(
    report: Report, schematic: Schematic, nodes: Nodes, library: dict[str, ComponentType]
) -> None:
    """Checks that need the nodes: pins left alone, conflicting labels."""
    components = {c.id: c for c in schematic.components}
    for comp in schematic.components:
        subject = _subject_params(comp)
        for pin in library[comp.type].pins:
            if not touches(nodes, comp, pin.name):
                single = len(library[comp.type].pins) == 1
                where = (
                    capitalize(describe(comp))
                    if single
                    else f"La broche {pin.name} de {describe(comp)}"
                )
                params: dict[str, str | float | int] = (
                    {**subject, "variant": "single"}
                    if single
                    else {**subject, "variant": "pin", "pin": pin.name}
                )
                report.error(
                    "PIN_NOT_CONNECTED",
                    f"{where} n'est reliée à rien.",
                    PinTarget(comp=comp.id, pin=pin.name),
                    params=params,
                )
    for label_ids in nodes.label_conflicts:
        sorted_names = sorted({components[i].params["net"] for i in label_ids})
        names = " et ".join(sorted_names)
        report.error(
            "LABEL_CONFLICT",
            f"Le nœud porte plusieurs noms : {names}.",
            *(ComponentTarget(comp=i) for i in label_ids),
            params={"names": ", ".join(sorted_names)},
        )
    for label_id in nodes.labels_on_ground:
        comp = components[label_id]
        report.error(
            "LABEL_ON_GROUND",
            f"{capitalize(describe(comp))} est reliée à la masse.",
            ComponentTarget(comp=label_id),
            params=_subject_params(comp),
        )
    for comp in schematic.components:
        _check_shorted(report, comp, nodes, library[comp.type])
    _check_initial_voltages(report, schematic, nodes)


def initial_voltage_labels(schematic: Schematic) -> list[Component]:
    """The labels given an initial voltage (#653), in the order of the schematic."""
    return [c for c in schematic.components if c.type == "label" and c.params.get("ic", "").strip()]


def _valid_initial_voltage(label: Component) -> bool:
    try:
        parse_value_and_suffix(label.params["ic"])
    except InvalidValueError:
        return False
    return True


def initial_voltages(schematic: Schematic, nodes: Nodes) -> dict[str, list[Component]]:
    """The labels with an initial voltage, by node. Not the ground (LABEL_ON_GROUND)."""
    by_node: dict[str, list[Component]] = {}
    for label in initial_voltage_labels(schematic):
        node = nodes.pin_node.get((label.id, "1"))
        if node is not None and node != GROUND_NODE:
            by_node.setdefault(node, []).append(label)
    return by_node


def _check_initial_voltages(report: Report, schematic: Schematic, nodes: Nodes) -> None:
    """Two labels of one node with different initial voltages: which one would ngspice take?"""
    for node, labels in initial_voltages(schematic, nodes).items():
        try:
            values = {parse_value_and_suffix(c.params["ic"])[0] for c in labels}
        except InvalidValueError:
            continue  # already a BAD_VALUE
        if len(values) > 1:
            shown_values = ", ".join(c.params["ic"].strip() for c in labels)
            report.error(
                "INITIAL_VOLTAGE",
                f"Le nœud {node} a plusieurs tensions initiales ({shown_values}) : garde-en une.",
                *(ComponentTarget(comp=c.id) for c in labels),
                params={"variant": "conflict", "net": node, "values": shown_values},
            )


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
    params: dict[str, str | float | int] = (
        {**_subject_params(comp), "variant": "ground"}
        if node == GROUND_NODE
        else {**_subject_params(comp), "variant": "node", "node": node}
    )
    report.warning(
        "SHORTED_COMPONENT",
        f"{capitalize(describe(comp))} est court-circuité : toutes ses broches sont reliées "
        f"{where}, il n'a aucun effet.",
        ComponentTarget(comp=comp.id),
        NetTarget(net=node),
        params=params,
    )
