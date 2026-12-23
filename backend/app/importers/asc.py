"""LTspice `.asc` -> Psice schematic (+ the analysis of the file, if any).

    read_asc  (20a, asc_reader.py)  lines -> wires, flags, symbols, directives
    SYMBOLS   (20b, asc_symbols.py) where the pins of each symbol are
    _connect  (20c, here)           LTspice is geometric: whatever touches is connected.
                                    Psice wires are explicit: one wire per connection.
    _values / _analysis (20d, here) component values, sources, .tran / .op / .ac / .dc

Nothing from the file is ever copied into a netlist as is: the result is a normal schematic,
checked by the netlist module like any schematic drawn in the editor.
"""

import math
import re
from bisect import bisect_left, bisect_right
from collections import defaultdict
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Literal

from app.importers.asc_params import number_text, read_params, substitute
from app.importers.asc_reader import AscFile, AscFormatError, AscSymbol, AscWire, decode, read_asc
from app.importers.asc_symbols import (
    GRID,
    PREFIXES,
    REAL_OPAMP,
    ZENER_IDEAL,
    SymbolDef,
    find_symbol,
    parse_orientation,
    place,
    turned_over,
)
from app.models import (
    AcAnalysis,
    Analysis,
    Component,
    DcAnalysis,
    Junction,
    JunctionEnd,
    NoiseAnalysis,
    OpAnalysis,
    PinEnd,
    PinTarget,
    Point,
    Schematic,
    Text,
    TfAnalysis,
    TranAnalysis,
    Wire,
)
from app.models.schematic import TextAlign, TextSize
from app.netlist.checks import RESERVED_NODE_NAMES
from app.netlist.connectivity import Nodes, UnionFind, build_nodes
from app.netlist.expression import ExpressionError, check_expression
from app.netlist.library import SUBCIRCUIT_PREFIX, get_library, spice_name
from app.netlist.node_names import NODE_NAME
from app.netlist.pwl import PointsError, format_points, parse_points
from app.netlist.values import InvalidValueError, format_value, parse_value

__all__ = ["AscFormatError", "AscImport", "import_asc"]

GROUND_NAMES = {"0", "gnd"}

Params = dict[str, str | float | int]


@dataclass(frozen=True)
class _IdealZener:
    """A diode or Zener imported as Psice's ideal Zener: its voltage, and where it was read."""

    voltage: float
    from_model: bool  # True: the `.model` of the file; False: the part's name


@dataclass
class AscImport:
    schematic: Schematic
    analysis: Analysis | None = None
    warnings: list[str] = field(default_factory=list)  # French, for the student
    errors: list[str] = field(default_factory=list)  # what could not be imported
    ac_sources: list[str] = field(default_factory=list)  # ids of the sources marked "AC ..."
    # Ids of the labels of each LTspice node name, in lower case: `.ic V(name)` finds them.
    labels_by_name: dict[str, list[str]] = field(default_factory=dict)
    # `.model` names of the file whose breakdown an ideal Zener took, in upper case: these
    # directives are used, not ignored.
    used_models: set[str] = field(default_factory=set)
    # Same order as `warnings` / `errors`: the case of each message (`variant`) and its values,
    # so the editor can translate it (Diagnostic.params, #521).
    warning_params: list[Params] = field(default_factory=list)
    error_params: list[Params] = field(default_factory=list)

    def warn(self, message: str, variant: str, **params: str | float | int) -> None:
        """A part adapted to Psice (IMPORT_CHANGED)."""
        self.warnings.append(message)
        self.warning_params.append({"variant": variant, **params})

    def skip(self, message: str, variant: str, **params: str | float | int) -> None:
        """A part left out (IMPORT_SKIPPED)."""
        self.errors.append(message)
        self.error_params.append({"variant": variant, **params})


@dataclass
class _Placed:
    """A component with the absolute LTspice position of each of its pins."""

    component: Component
    pins: dict[str, tuple[int, int]]
    symbol: str = ""  # LTspice symbol name, for the messages
    # Pins of the LTspice symbol that Psice's component does not have ('SHDN').
    extra: dict[str, tuple[int, int]] = field(default_factory=dict)


def import_asc(data: bytes | str, title: str | None = None) -> AscImport:
    """Convert an LTspice schematic. Raises AscFormatError if the file is not readable."""
    asc = read_asc(decode(data) if isinstance(data, bytes) else data)
    result = AscImport(schematic=Schematic(title=title))

    _apply_params(asc, result)
    placed = _components(asc, result)
    placed += _flags(asc, len(placed), result)
    placed = _controlled_sources(asc, placed, result)
    placed = _couplings(asc, placed, result)
    placed = _behavioral_sources(placed, result)
    components = [p.component for p in placed]
    junctions, wires = _connect(asc, placed)
    _check_opamp_pinout(placed, wires, result)
    _check_extra_pins(asc, placed, result)

    result.schematic = Schematic(
        title=title, components=components, junctions=junctions, wires=wires
    )

    _merge_labels(result.schematic, result)
    _initial_conditions(asc, components, result)
    result.analysis = _analysis(asc, components, result)
    result.schematic.texts = _texts(asc)
    return result


# --- Parameters ------------------------------------------------------------------------------


def _apply_params(asc: AscFile, result: AscImport) -> None:
    """Write the number of each `{R}` of the values and analyses, from the `.param` of the
    file (".tran 0 {T*10}" -> ".tran 0 0.01"). A constant like `{1300+160}` needs no `.param`:
    it is computed too."""
    params, unresolved = read_params(asc.directives)
    for item in unresolved:
        result.warn(
            f"Le paramètre « {item} » n'a pas pu être calculé : les valeurs qui l'utilisent "
            "restent à corriger.",
            "param_unresolved",
            param=item,
        )
    for symbol in asc.symbols:
        for key in ("Value", "Value2"):
            if key in symbol.attributes:
                symbol.attributes[key] = substitute(symbol.attributes[key], params)
    asc.directives = [
        d if d.split()[0].lower() in (".param", ".params") else substitute(d, params)
        for d in asc.directives
    ]
    if not params:
        return
    values = ", ".join(f"{name} = {number_text(value)}" for name, value in params.items())
    result.warn(
        f"Les paramètres du fichier ({values}) sont remplacés par leur valeur dans les composants "
        "et les analyses. Pour les régler à nouveau, crée-les avec « Paramètres (.param) ».",
        "params_replaced",
        values=values,
    )


# --- Components (20b + 20d) -----------------------------------------------------------------


def _grid(value: float) -> int:
    return round(value / GRID)


def _components(asc: AscFile, result: AscImport) -> list[_Placed]:
    placed: list[_Placed] = []
    # Names already taken, in upper case, kept up to date as the parts are placed (#534): a
    # renamed component must not take the name of another one of the file, and an op-amp must
    # not take the name, or the netlist name, of a part placed before it.
    taken_by_file = {n.upper() for s in asc.symbols if (n := s.attributes.get("InstName"))}
    taken_in_netlist: set[str] = set()  # placed names and their netlist names ('XU1')
    breakdowns = _file_breakdowns(asc.directives)
    for symbol in asc.symbols:
        name = symbol.attributes.get("InstName", "?")
        definition = find_symbol(symbol.name)
        if definition is None and _library_opamp(symbol.name):
            definition = REAL_OPAMP
        ideal = _ideal_zener(definition, symbol, breakdowns) if definition else None
        if ideal is not None:
            definition = ZENER_IDEAL
        if definition is None:
            result.skip(
                f"Le symbole « {symbol.name} » ({name}) n'est pas pris en charge par Psice.",
                "unknown_symbol",
                symbol=symbol.name,
                name=name,
            )
            continue
        try:
            rotation, mirror = parse_orientation(symbol.orientation)
        except ValueError:
            result.skip(
                f"{name} : orientation « {symbol.orientation} » inconnue.",
                "bad_orientation",
                name=name,
                orientation=symbol.orientation,
            )
            continue

        def positions(
            offsets: tuple[tuple[str, int, int], ...],
            turn: tuple[int, bool] = (rotation, mirror),
            origin: tuple[int, int] = (symbol.x, symbol.y),
        ) -> dict[str, tuple[int, int]]:
            moved = {pin: place(dx, dy, *turn) for pin, dx, dy in offsets}
            return {pin: (origin[0] + x, origin[1] + y) for pin, (x, y) in moved.items()}

        pins, extra = positions(definition.pins), positions(definition.extra)
        center_x = sum(x for x, _ in pins.values()) / len(pins)
        center_y = sum(y for _, y in pins.values()) / len(pins)
        if definition.flipped:  # the pins stay where LTspice puts them, the drawing turns
            rotation, mirror = turned_over(rotation, mirror)

        prefix = PREFIXES[definition.psice_type]
        if prefix == SUBCIRCUIT_PREFIX:
            # An op-amp keeps its name (#417): it only has to differ, in the netlist, from the
            # parts placed before it (the first one keeps its name).
            new_name = _spice_name(name, prefix, taken_in_netlist)
            if new_name != name:
                result.warn(
                    f"{name} est renommé {new_name} : un autre composant porte déjà ce nom "
                    "dans la netlist.",
                    "renamed_taken",
                    name=name,
                    new_name=new_name,
                )
        else:
            new_name = _spice_name(name, prefix, taken_by_file)
            if new_name.upper() in taken_in_netlist:  # the same InstName twice in the file
                base, number = new_name, 2
                while new_name.upper() in taken_by_file | taken_in_netlist:
                    new_name, number = f"{base}_{number}", number + 1
                result.warn(
                    f"{name} est renommé {new_name} : un autre composant porte déjà ce nom "
                    "dans la netlist.",
                    "renamed_taken",
                    name=name,
                    new_name=new_name,
                )
            elif new_name != name:
                result.warn(
                    f"{name} est renommé {new_name} : en SPICE, le nom de ce composant doit "
                    f"commencer par {prefix}.",
                    "renamed_prefix",
                    name=name,
                    new_name=new_name,
                    prefix=prefix,
                )
        component = Component(
            id=f"c{len(placed) + 1}",
            type=definition.psice_type,
            name=new_name,
            position=Point(x=_grid(center_x), y=_grid(center_y)),
            rotation=rotation,
            mirror=mirror,
            params=_values(definition, symbol, name, result, ideal),
        )
        if definition.psice_type in ("voltage_source", "current_source") and _has_ac(
            symbol.attributes
        ):
            result.ac_sources.append(component.id)
        placed.append(_Placed(component, pins, symbol.name, extra))
        taken_by_file.add(new_name.upper())
        taken_in_netlist |= {new_name.upper(), spice_name(new_name, prefix).upper()}
    return placed


# The parameter that takes the value of a controlled source. A value nobody has set is the
# letter of the symbol ('E'), as LTspice shows it.
CONTROLLED_PARAM = {
    "vcvs": "gain",
    "vccs": "transconductance",
    "cccs": "gain",
    "ccvs": "transresistance",
}


def _controlled_sources(asc: AscFile, placed: list[_Placed], result: AscImport) -> list[_Placed]:
    """E and G keep a numeric gain. F and H ('V1 10') take the place of the voltage source
    they name, which must be a 0 V source (an ammeter): their c+ and c- go on its pins, and
    the source goes, since Psice's F and H have their own 0 V source between c+ and c-.
    Anything else (an expression, a table, POLY, another source) is left out, with a message.
    """
    by_name = {p.component.name.upper(): p for p in placed if p.component.name}
    swept = _dc_swept(asc)
    replaced: set[str] = set()  # ids of the 0 V sources taken over by an F or H
    kept: list[_Placed] = []
    for item in placed:
        comp = item.component
        param = CONTROLLED_PARAM.get(comp.type)
        if param is None:
            kept.append(item)
            continue
        name = comp.name or "?"
        value = comp.params[param].strip()
        letter = PREFIXES[comp.type]
        if comp.type in ("vcvs", "vccs"):
            if value.upper() == letter:
                comp.params[param] = _defaults(comp.type)[param]
                result.warn(
                    f"{name} n'a pas de valeur : valeur par défaut utilisée.", "no_value", name=name
                )
            elif not _is_number(value):
                _skip_controlled_value(name, value, result)
                continue
            kept.append(item)
            continue

        if not value:  # an F or H placed without its 'Vs 10'
            result.skip(
                f"{name} n'a pas de source de commande. Place le F ou le H de Psice à la main.",
                "controlling_missing",
                name=name,
            )
            continue
        words = value.split()
        if len(words) != 2 or not _is_number(words[1]):
            _skip_controlled_value(name, value, result)
            continue
        source = by_name.get(words[0].upper())
        if (
            source is None
            or not _is_zero_source(source, result)
            or source.component.id in replaced
            or words[0].upper() in swept
        ):
            result.skip(
                f"{name} : la source de commande « {words[0]} » doit être une source de tension "
                "de 0 V, utilisée par un seul F ou H. Place le F ou le H de Psice à la main.",
                "controlling_source",
                name=name,
                source=words[0],
            )
            continue
        comp.params[param] = words[1]
        item.pins["c+"], item.pins["c-"] = source.pins["+"], source.pins["-"]
        replaced.add(source.component.id)
        kept.append(item)
    return [p for p in kept if p.component.id not in replaced]


COUPLING = re.compile(r"K\w*", re.IGNORECASE)  # 'K1 L1 L2 1': coupled inductors
MIN_COUPLING = 0.95  # below, the inductors are not a transformer (loosely coupled circuits)


def _couplings(asc: AscFile, placed: list[_Placed], result: AscImport) -> list[_Placed]:
    """'K1 L1 L2 1': two coupled inductors become one Psice transformer (#613), with the
    ratio sqrt(L1/L2) and L1 as its primary inductance. P1 and S1 are the first pins of L1 and
    L2, the dotted ends in SPICE. Psice's coupling is perfect: K from 0.95 to 1 is taken as 1,
    with a warning. Three inductors, a looser coupling, a value that is not a number: the
    inductors stay, uncoupled, and the directive is reported as ignored.
    """
    inductors = {
        p.component.name.upper(): p
        for p in placed
        if p.component.type == "inductor" and p.component.name
    }
    used: set[str] = set()
    transformers: dict[str, _Placed] = {}  # id of the primary inductor -> its transformer
    for directive in asc.directives:
        tokens = directive.split()
        if not COUPLING.fullmatch(tokens[0]):
            continue
        made = _transformer(tokens, inductors, used, result)
        if made is None:
            continue  # _transformer said why
        if made is False:
            result.warn(
                f"La directive « {directive} » est ignorée.",
                "directive_ignored",
                directive=directive,
            )
            continue
        primary, secondary, transformer = made
        replaced = used | {primary.component.id, secondary.component.id}
        _unique_transformer_name(transformer, placed, replaced, transformers, result)
        used |= {primary.component.id, secondary.component.id}
        transformers[primary.component.id] = transformer
    return [
        transformers.get(p.component.id, p)
        for p in placed
        if p.component.id not in used or p.component.id in transformers
    ]


def _unique_transformer_name(
    transformer: _Placed,
    placed: list[_Placed],
    replaced: set[str],
    transformers: dict[str, _Placed],
    result: AscImport,
) -> None:
    """Rename `transformer` ('K1' -> 'K1_2') if its name or its netlist name ('XK1') is the
    name or the netlist name of a part kept in the schematic. `replaced`: ids of the coupled
    inductors, which leave the schematic."""
    component = transformer.component
    library = get_library()
    others = [p.component for p in placed if p.component.id not in replaced]
    others += [t.component for t in transformers.values()]
    taken = {
        n.upper()
        for c in others
        if c.name
        for n in (c.name, spice_name(c.name, library[c.type].prefix))
    }
    name = base = component.name or "K"
    number = 2
    while name.upper() in taken or spice_name(name, "X").upper() in taken:
        name, number = f"{base}_{number}", number + 1
    if name != component.name:
        result.warn(
            f"{component.name} est renommé {name} : un autre composant porte déjà ce nom "
            "dans la netlist.",
            "renamed_taken",
            name=component.name or "?",
            new_name=name,
        )
        component.name = name


def _transformer(
    tokens: list[str], inductors: dict[str, _Placed], used: set[str], result: AscImport
) -> tuple[_Placed, _Placed, _Placed] | Literal[False] | None:
    """The transformer of 'K1 L1 L2 1' and its two inductors. None: it cannot be one, and a
    message says why. False: it cannot be one, for no reason worth a message of its own.
    """
    name = tokens[0]
    if len(tokens) > 4 and all(t.upper() in inductors for t in tokens[1:-1]):
        result.warn(
            f"{name} couple plus de deux bobines : le transformateur de Psice n'en a que deux, "
            "les bobines restent sans couplage.",
            "coupling_many",
            name=name,
        )
        return None
    if len(tokens) != 4 or not _is_number(tokens[3]):
        return False
    coupling = parse_value(tokens[3])
    primary, secondary = (inductors.get(t.upper()) for t in tokens[1:3])
    if primary is None or secondary is None or primary is secondary:
        return False
    taken = next((p for p in (primary, secondary) if p.component.id in used), None)
    if taken is not None:
        inductor = taken.component.name or "?"
        result.warn(
            f"{name} : {inductor} est déjà couplée par un autre K, {name} est ignoré.",
            "coupling_taken",
            name=name,
            inductor=inductor,
        )
        return None
    if 0 < coupling < MIN_COUPLING:
        result.warn(
            f"{name} : le couplage {tokens[3]} est trop faible pour un transformateur (au moins "
            "0,95) : les bobines restent sans couplage.",
            "coupling_weak",
            name=name,
            coupling=tokens[3],
        )
        return None
    lp, ls = (p.component.params.get("inductance", "") for p in (primary, secondary))
    if not (MIN_COUPLING <= coupling <= 1 and _is_number(lp) and _is_number(ls)):
        return False
    if parse_value(lp) <= 0 or parse_value(ls) <= 0:
        return False

    square = parse_value(lp) / parse_value(ls)
    if not 0 < square < math.inf:  # 1e300 / 1e-300: no ratio to show
        return False
    # 4 significant digits: 1.414 rather than 1.41421356237 in the editor.
    ratio = format_value(float(f"{math.sqrt(square):.4g}"))
    pins = {
        "P1": primary.pins["1"],
        "P2": primary.pins["2"],
        "S1": secondary.pins["1"],
        "S2": secondary.pins["2"],
    }
    center_x = sum(x for x, _ in pins.values()) / len(pins)
    center_y = sum(y for _, y in pins.values()) / len(pins)
    component = Component(
        id=primary.component.id,
        type="transformer",
        name=name,
        position=Point(x=_grid(center_x), y=_grid(center_y)),
        params={"ratio": ratio, "inductance": lp},
    )
    p_name, s_name = primary.component.name or "?", secondary.component.name or "?"
    result.warn(
        f"{p_name} et {s_name}, couplées par {name}, deviennent le transformateur {name} "
        f"(rapport {ratio}, inductance du primaire {lp}).",
        "coupled_transformer",
        name=name,
        primary=p_name,
        secondary=s_name,
        ratio=ratio,
        inductance=lp,
    )
    if coupling != 1:
        result.warn(
            f"{name} : le couplage {tokens[3]} devient 1, car le transformateur de Psice est "
            "parfait.",
            "coupling_rounded",
            name=name,
            coupling=tokens[3],
        )
    return primary, secondary, _Placed(component, pins, "K")


def _is_number(text: str) -> bool:
    try:
        parse_value(text)
    except InvalidValueError:
        return False
    return True


def _dc_swept(asc: AscFile) -> set[str]:
    """Names (upper case) of the sources swept by a '.dc' directive: not ammeters."""
    swept: set[str] = set()
    for directive in asc.directives:
        tokens = directive.split()
        if not tokens or tokens[0].lower() != ".dc":
            continue
        args = [t for t in tokens[1:] if t.lower() not in ("lin", "dec", "oct")]
        swept.update(t.upper() for t in args[::4])  # V1 start stop step [V2 start stop step]
    return swept


def _is_zero_source(item: _Placed, result: AscImport) -> bool:
    """A DC voltage source of 0 V, which is not the input of an .ac analysis."""
    params = item.component.params
    return (
        item.component.type == "voltage_source"
        and params.get("waveform") == "dc"
        and _is_number(params.get("dc", ""))
        and parse_value(params["dc"]) == 0
        and item.component.id not in result.ac_sources
    )


def _skip_controlled_value(name: str, value: str, result: AscImport) -> None:
    result.skip(
        f"{name} : la valeur « {value} » d'une source commandée n'est pas prise en charge "
        "(seulement un gain, et pour F ou H le nom de la source de commande).",
        "controlled_value",
        name=name,
        value=value,
    )


def _spice_name(name: str, prefix: str, taken: set[str]) -> str:
    """'D1' for a LED stays, 'Load' for a resistor -> 'RLoad', unique among the names.

    An op-amp keeps its name ('U1'): the netlist adds the X of the subcircuits itself (#417).
    It only changes if it would give the netlist name of another part ('U1' next to 'XU1'):
    for an op-amp, `taken` holds the names of the placed parts and their netlist names.
    `taken` is in upper case: SPICE names ignore the case.
    """
    if prefix == SUBCIRCUIT_PREFIX:
        candidate, number = name, 2
        while candidate.upper() in taken or spice_name(candidate.upper(), prefix) in taken:
            candidate, number = f"{name}_{number}", number + 1
        return candidate
    if name.upper().startswith(prefix):
        return name
    candidate, number = f"{prefix}{name}", 2
    while candidate.upper() in taken:
        candidate, number = f"{prefix}{name}_{number}", number + 1
    return candidate


# LTspice port direction (IOPIN) -> direction of a Psice label. Only changes the drawing.
IOPIN_DIRECTIONS = {"in": "input", "out": "output", "bidir": "bidir"}


def _flags(asc: AscFile, first: int, result: AscImport) -> list[_Placed]:
    """FLAG 0 -> ground ; any other FLAG -> label with that node name, and the direction of the
    IOPIN at the same point (#234), else "auto" (#471: an absent direction reads as "none")."""
    placed: list[_Placed] = []
    directions = {
        (pin.x, pin.y): IOPIN_DIRECTIONS[pin.direction.lower()]
        for pin in asc.iopins
        if pin.direction.lower() in IOPIN_DIRECTIONS
    }
    names: dict[str, str] = {}  # LTspice name (lower case) -> Psice name
    taken: set[str] = set()  # the Psice names, in lower case (#534: not rebuilt for each flag)
    for flag in asc.flags:
        comp_id = f"c{first + len(placed) + 1}"
        position = Point(x=_grid(flag.x), y=_grid(flag.y))
        if flag.name.lower() in GROUND_NAMES:
            component = Component(id=comp_id, type="ground", position=position)
        else:
            known = flag.name.lower() in names
            if not known:
                names[flag.name.lower()] = _label_name(flag.name, taken)
                taken.add(names[flag.name.lower()].lower())
            net = names[flag.name.lower()]
            if net != flag.name and not known:
                result.warn(
                    f"Le nœud « {flag.name} » est renommé « {net} » (lettres, chiffres, _, "
                    "+ et - seulement).",
                    "node_renamed",
                    node=flag.name,
                    new_name=net,
                )
            params = {"net": net, "direction": directions.get((flag.x, flag.y), "auto")}
            component = Component(id=comp_id, type="label", position=position, params=params)
            result.labels_by_name.setdefault(flag.name.lower(), []).append(comp_id)
        placed.append(_Placed(component, {"1": (flag.x, flag.y)}))
    return placed


def _merge_labels(schematic: Schematic, result: AscImport) -> None:
    """LTspice makes one node of labels that touch (a wire, or the same name), and calls 0 a
    node that touches the ground. Psice refuses both (LABEL_CONFLICT, LABEL_ON_GROUND): do as
    LTspice, and say so. LTspice's choice of the name kept is not simple (checked with
    `LTspice.exe -netlist`): Psice keeps the first label of the file."""
    groups = UnionFind()

    def key(end: object) -> tuple[object, ...]:
        if isinstance(end, PinEnd):
            return ("pin", end.comp, end.pin)
        assert isinstance(end, JunctionEnd)  # the importer draws only pins and junctions
        return ("junction", end.junction)

    for wire in schematic.wires:
        groups.union(key(wire.from_), key(wire.to))
    labels = [c for c in schematic.components if c.type == "label"]
    for component in schematic.components:
        if component.type == "ground":
            groups.union(("pin", component.id, "1"), "ground")
        elif component.type == "label":
            groups.union(("pin", component.id, "1"), ("net", component.params["net"].lower()))
    nodes: dict[object, list[Component]] = defaultdict(list)
    for label in labels:
        nodes[groups.find(("pin", label.id, "1"))].append(label)
    for root, members in nodes.items():
        names = list(dict.fromkeys(label.params["net"] for label in members))
        quoted = ", ".join(f"« {name} »" for name in names)
        if root == groups.find("ground"):
            for label in members:
                label.type, label.params = "ground", {}
            result.warn(
                f"Étiquette {quoted} reliée à la masse : LTspice appelle ce nœud 0, elle "
                "devient une masse."
                if len(names) == 1
                else f"Étiquettes {quoted} reliées à la masse : LTspice appelle ce nœud 0, "
                "elles deviennent des masses.",
                "label_on_ground",
                names=", ".join(names),
                count=len(names),
            )
        elif len(names) > 1:
            for label in members:
                label.params["net"] = names[0]
            result.warn(
                f"Les étiquettes {quoted} sont sur le même nœud : LTspice n'en fait qu'un, "
                f"Psice garde le nom « {names[0]} ».",
                "labels_merged",
                names=", ".join(names),
                kept=names[0],
            )


def _label_name(name: str, taken: set[str]) -> str:
    """The LTspice name if Psice accepts it ('out', '+15', 'v-', '2x': #741), else a valid one
    close to it: 'V out' -> 'V_out', '15' -> 'N_15', 'n3' -> 'N_n3'. Two different LTspice names
    never give the same one (that would join two nodes). `taken` is in lower case."""
    cleaned = re.sub(r"[^A-Za-z0-9_+\-]", "_", name)
    if (
        not NODE_NAME.fullmatch(cleaned)
        or re.fullmatch(r"n\d+", cleaned, re.IGNORECASE)
        or cleaned.lower() in RESERVED_NODE_NAMES  # 'time' -> 'N_time' (review of #705)
    ):
        cleaned = f"N_{cleaned}"
    candidate, number = cleaned, 2
    while candidate.lower() in taken:
        candidate, number = f"{cleaned}_{number}", number + 1
    return candidate


# --- Values and sources (20d) ----------------------------------------------------------------

FUNCTION = re.compile(r"(?P<kind>\w+)\s*\((?P<args>[^)]*)\)", re.IGNORECASE)
WAVEFORM_ARGS = {
    "pulse": ("1", "2", "delay", "rise", "fall", "width", "period"),
    "sin": ("offset", "amplitude", "frequency", "sin_delay", "damping", "phase"),
}


def _spice_text(value: str) -> str:
    """LTspice accepts 'µ' for micro; SPICE (and Psice) write 'u'."""
    return value.replace("µ", "u").replace("μ", "u").strip()


def _defaults(psice_type: str) -> dict[str, str]:
    entry = get_library().get(psice_type)
    return {p.name: p.default for p in entry.params} if entry else {}


# Series resistance Psice writes in every inductor (library/inductor.json, #392), like LTspice.
INDUCTOR_RSER = 1e-3


def _inductor_spice_line(spice_line: str, name: str, result: AscImport) -> str:
    """The SpiceLine of an inductor without its 'Rser=' (#392): Psice already puts 1 mOhm in
    series, LTspice's default, so 'Rser=1m' needs no warning; another value gets its own."""
    kept = []
    for token in spice_line.split():
        key, _, value = token.partition("=")
        if key.lower() != "rser":
            kept.append(token)
            continue
        try:
            same = math.isclose(parse_value(_spice_text(value)), INDUCTOR_RSER)
        except InvalidValueError:
            same = False
        if not same:
            result.warn(
                f"{name} : la résistance série « {token} » est remplacée par 1 mΩ, celle que "
                "Psice met dans toutes les bobines (comme LTspice par défaut).",
                "inductor_rser",
                name=name,
                token=token,
            )
    return " ".join(kept)


def _values(
    definition: SymbolDef,
    symbol: AscSymbol,
    name: str,
    result: AscImport,
    ideal: _IdealZener | None = None,
) -> dict[str, str]:
    """Like the editor, write every default first, then what the file says.
    `ideal`: for an ideal Zener, its voltage (_ideal_zener)."""
    attributes = symbol.attributes
    params = _defaults(definition.psice_type)
    value = _spice_text(attributes.get("Value", "").strip('"'))
    spice_line = attributes.get("SpiceLine", "")
    if definition.psice_type == "inductor":
        spice_line = _inductor_spice_line(spice_line, name, result)
    if spice_line.strip():
        result.warn(
            f"{name} : les paramètres LTspice « {spice_line} » sont ignorés.",
            "spice_line_ignored",
            name=name,
            spice_line=spice_line,
        )

    if definition.psice_type in ("voltage_source", "current_source"):
        params.update(_source(f"{value} {attributes.get('Value2', '')}", definition, name, result))
    elif definition.psice_type == "opamp":
        params["model"] = "OA_IDEAL"
    elif definition.psice_type == "opamp_real":
        ltspice_symbol = symbol.name.replace("/", "\\").split("\\")[-1]
        # The symbol names the part (OpAmps\LT1055); a generic symbol (opamp2) names it in
        # its value. Keep the real model when the library has it (#636).
        for candidate in (ltspice_symbol, value):
            if match := _library_model("opamp_real", candidate):
                params["model"] = _matched(match, candidate, name, result)
                return params
        params["model"] = "OA_GENERIC"
        result.warn(
            f"{name} : l'ampli-op LTspice « {ltspice_symbol} » est remplacé par "
            "le modèle générique Psice OA_GENERIC.",
            "opamp_generic",
            name=name,
            symbol=ltspice_symbol,
            model="OA_GENERIC",
        )
    elif definition.psice_type in TRANSISTOR_MODELS:
        params["model"] = _transistor_model(definition.psice_type, value, name, result)
    elif definition.psice_type == "zener_ideal" and ideal is not None:
        voltage = number_text(ideal.voltage)
        params["vz"] = voltage
        becomes = f"{name} : la diode LTspice « {value} » devient une diode Zener idéale de "
        if ideal.from_model:
            result.used_models.add(value.upper())
            result.warn(
                f"{becomes}{voltage} V, la tension de son .model.",
                "zener_ideal",
                name=name,
                ltspice_model=value,
                voltage=voltage,
            )
        else:
            result.warn(
                f"{becomes}{voltage} V, la tension lue dans son nom.",
                "zener_ideal_name",
                name=name,
                ltspice_model=value,
                voltage=voltage,
            )
    elif definition.value_param == "model":
        params["model"] = _diode_model(definition.psice_type, value, name, result)
    elif definition.value_param is not None:
        if value:
            params[definition.value_param] = value
        elif definition.psice_type in ("cccs", "ccvs"):
            params[definition.value_param] = ""  # no controlling source: _controlled_sources
        elif definition.psice_type in BEHAVIORAL:
            params[definition.value_param] = ""  # no formula: _behavioral_sources says so
        else:
            result.warn(
                f"{name} n'a pas de valeur : valeur par défaut utilisée.", "no_value", name=name
            )
    return params


# A source whose waveform Psice cannot take (EXP, PWL REPEAT...): set to 0 rather than left at
# the library's default (5 V), which would be a value nobody wrote. The message says it.
SKIPPED_WAVEFORM = {"waveform": "dc", "dc": "0"}


def _source(text: str, definition: SymbolDef, name: str, result: AscImport) -> dict[str, str]:
    """'PULSE(0 5 0 1n 1n 5m 10m) AC 1' or 'DC 5' or '5' -> Psice source parameters."""
    letter = "v" if definition.psice_type == "voltage_source" else "i"
    params: dict[str, str] = {}
    text = _strip_ac(text)  # .ac input: see _has_ac
    if re.match(r"\s*PWL\b", text, re.IGNORECASE):
        return _pwl(text, name, result)
    function = FUNCTION.search(text)
    if function is None:
        number = re.sub(r"^\s*DC\s+", "", text, flags=re.IGNORECASE).split()
        params.update({"waveform": "dc", "dc": number[0] if number else "0"})
        return params

    kind = function["kind"].lower()
    if kind == "sine":  # the LTspice editor writes SINE(...), SPICE and Psice say SIN
        kind = "sin"
    if kind not in WAVEFORM_ARGS:
        result.skip(
            f"{name} : la forme d'onde {function['kind'].upper()} n'est pas prise en charge "
            "(seulement DC, PULSE, SIN et PWL).",
            "unsupported_waveform",
            name=name,
            waveform=function["kind"].upper(),
        )
        return dict(SKIPPED_WAVEFORM)
    params["waveform"] = kind
    args = function["args"].replace(",", " ").split()
    for slot, arg in zip(WAVEFORM_ARGS[kind], args, strict=False):
        key = f"{letter}{slot}" if slot in ("1", "2") else slot
        params[key] = arg
    if len(args) > len(WAVEFORM_ARGS[kind]):
        result.warn(
            f"{name} : le nombre de cycles de {kind.upper()} est ignoré.",
            "cycles_ignored",
            name=name,
            waveform=kind.upper(),
        )
    return params


PWL_PLAIN = re.compile(r"\s*PWL\s*\((?P<args>[^()]*)\)\s*", re.IGNORECASE)


def _pwl(text: str, name: str, result: AscImport) -> dict[str, str]:
    """'PWL(0 0 1m 5)' -> points '0 0 1m 5' (#616). LTspice's '+1m' is a time relative to the
    previous point: it becomes an absolute time. REPEAT, file=, scale factors: not taken."""
    plain = PWL_PLAIN.fullmatch(text)
    if plain is None:
        # Quote the option as written (a file name keeps its case): the one before the
        # parenthesis, or else what follows it ('PWL(...) TIME_SCALE_FACTOR=2', 'Trigger=').
        words = text.split("(")[0].split()
        after = text.partition(")")[2].split()
        if len(words) > 1:
            variant = f"PWL {words[1]}"
        elif after:
            variant = f"PWL … {after[0]}"
        else:
            variant = "PWL"
        result.skip(
            f"{name} : la forme d'onde {variant} n'est pas prise en charge "
            "(seulement DC, PULSE, SIN et PWL).",
            "unsupported_waveform",
            name=name,
            waveform=variant,
        )
        return dict(SKIPPED_WAVEFORM)
    # '+ 10m' (seen in LTspice's own examples) is the relative time '+10m'.
    tokens = re.sub(r"\+\s+", "+", plain["args"].replace(",", " ")).split()
    try:
        times: list[str] = []
        for token in tokens[::2]:
            if token.startswith("+") and times:  # relative to the previous point
                times.append(repr(parse_value(times[-1]) + parse_value(token[1:])))
            else:
                times.append(token)
        absolute = [x for pair in zip(times, tokens[1::2], strict=False) for x in pair]
        absolute += tokens[len(absolute) :]  # an odd last number, reported by the checks
        points = format_points(parse_points(" ".join(absolute)))
    except (InvalidValueError, PointsError):
        points = " ".join(tokens)  # kept as written: the checks will say what is wrong
    return {"waveform": "pwl", "points": points}


AC_SPEC = re.compile(r"\bAC\s+\S+(?P<phase>\s+\S+)?", re.IGNORECASE)


def _strip_ac(text: str) -> str:
    """Remove 'AC <mag> [<phase>]'. The phase is optional: the token after the magnitude is
    only taken if it is a number, so 'AC 1 PULSE(...)' keeps its waveform."""

    def replace(match: re.Match[str]) -> str:
        phase = match["phase"]
        if phase is None:
            return ""
        try:
            parse_value(phase)
        except InvalidValueError:
            return phase  # not a phase: it belongs to the source, keep it
        return ""

    return AC_SPEC.sub(replace, text)


def _has_ac(attributes: dict[str, str]) -> bool:
    text = f"{attributes.get('Value', '')} {attributes.get('Value2', '')}"
    return re.search(r"\bAC\s+\S+", text, re.IGNORECASE) is not None


def _models(psice_type: str) -> set[str]:
    """The models offered by the library for a type (its `model` choice)."""
    entry = get_library()[psice_type]
    return {o.value for p in entry.params if p.name == "model" for o in p.options}


# LED colour named in an LTspice model -> Psice model. Red when no colour is recognised.
LED_COLOURS = {
    "GREEN": "D_LED_GREEN", "VERT": "D_LED_GREEN",
    "YELLOW": "D_LED_YELLOW", "JAUNE": "D_LED_YELLOW", "AMBER": "D_LED_YELLOW",
    "BLUE": "D_LED_BLUE", "BLEU": "D_LED_BLUE",
    "WHITE": "D_LED_WHITE", "BLANC": "D_LED_WHITE",
}  # fmt: skip

# Psice has one generic model per transistor type (#140).
TRANSISTOR_MODELS = {"npn": "Q_NPN_GP", "pnp": "Q_PNP_GP", "nmos": "M_NMOS_GP", "pmos": "M_PMOS_GP"}


# Comparators of the library (opamp_real.json): LTspice resolves 'SYMBOL LT1011' to its
# comparator symbol, not to an op-amp outline (checked in LTspice's lib\sym\Comparators).
# The LT1018 has its own entry in SYMBOLS (#740), found before this check.
COMPARATORS = {"LT1011"}


@dataclass(frozen=True)
class _Match:
    model: str
    exact: bool  # False: a close variant (2N2222 -> Q2N2222A), said in a warning


def _normalized(name: str) -> str:
    """'BC337-40' -> 'BC33740': LTspice and Psice do not write the punctuation alike."""
    return re.sub(r"[^A-Z0-9]", "", name.upper())


def _library_model(psice_type: str, ltspice_name: str) -> _Match | None:
    """The library model of a part named in LTspice, if Psice has it (#636).

    Compared without case nor punctuation, in this order: the same name ('LT1055'), the same
    name with the SPICE letter Psice puts first ('1N4148' -> 'D1N4148'), then a close variant
    with one grade letter more or less ('2N2222' -> 'Q2N2222A', 'BC547' -> 'QBC547B'). The
    user's own model files are in the library too, so they are found the same way.
    """
    wanted = _normalized(ltspice_name)
    if not wanted:
        return None
    models = {_normalized(m): m for m in sorted(_models(psice_type))}
    names = [wanted]
    if (letter := PREFIXES[psice_type]) != SUBCIRCUIT_PREFIX:
        names.append(letter + wanted)
    for candidate in names:
        if candidate in models:
            return _Match(models[candidate], exact=True)
    for candidate in names:
        for key, model in models.items():
            longer, shorter = (key, candidate) if len(key) > len(candidate) else (candidate, key)
            if len(longer) == len(shorter) + 1 and longer[:-1] == shorter and longer[-1].isalpha():
                return _Match(model, exact=False)
    return None


def _matched(match: _Match, ltspice_model: str, name: str, result: AscImport) -> str:
    """The model found in the library; a close variant is not the same part: say so."""
    if not match.exact:
        result.warn(
            f"{name} : le modèle LTspice « {ltspice_model} » est remplacé par le modèle Psice "
            f"le plus proche, {match.model}.",
            "model_closest",
            name=name,
            ltspice_model=ltspice_model,
            model=match.model,
        )
    return match.model


def _library_opamp(symbol_name: str) -> bool:
    """A symbol written without its folder ('LT1055' instead of 'OpAmps\\LT1055') that is a
    real op-amp of the library. Not the comparators: LTspice draws them with their own symbol
    (Comparators\\LT1011), whose pins are not those of an op-amp."""
    name = symbol_name.replace("/", "\\")
    if "\\" in name or name.upper() in COMPARATORS:
        return False
    match = _library_model("opamp_real", name)
    return bool(match and match.exact)


def _transistor_model(psice_type: str, ltspice_model: str, name: str, result: AscImport) -> str:
    """The library model of the part, or the generic one, with a warning unless the file
    already names it."""
    if match := _library_model(psice_type, ltspice_model):
        return _matched(match, ltspice_model, name, result)
    chosen = TRANSISTOR_MODELS[psice_type]
    if ltspice_model.upper() != chosen:
        result.warn(
            f"{name} : le modèle LTspice « {ltspice_model or '(aucun)'} » est remplacé par le "
            f"modèle générique Psice {chosen}.",
            "model_generic",
            name=name,
            ltspice_model=ltspice_model,
            model=chosen,
        )
    return chosen


# A breakdown voltage in a diode model: 'BV=15' (SPICE) or 'Vrev=6.95' (LTspice's own diode).
BREAKDOWN = re.compile(r"\b(?P<key>BV|VREV)\s*=\s*(?P<value>[^\s()]+)", re.IGNORECASE)
MODEL_DIRECTIVE = re.compile(r"^\.model\s+(?P<name>\S+)\s+D\b(?P<params>.*)$", re.IGNORECASE)
# The voltage written in a Zener's name, as the makers write it (names of LTspice's own
# library): after the tolerance letter of a BZX/BZT ('BZX84C12L' 12 V, 'BZX84B8V2LY' 8.2 V)
# or after the Z / ZV / ZLV of the family ('EDZV6_2B' 6.2 V, 'KDZLV130', 'DFLZ33', 'MMBZ15VALY'),
# with V or _ as the decimal point.
FAMILY_VOLTAGE = re.compile(r"(?:^BZ[A-Z]\d+[BC]|Z|ZV|ZLV)(?P<units>\d+)(?:[V_](?P<tenths>\d+))?")
# Else anywhere: '3V3', 'RSA6_1J4', 'ZEN12V'.
VOLTAGE_IN_NAME = re.compile(r"(?P<units>\d+)[V_](?P<tenths>\d+)|(?P<whole>\d+(?:\.\d+)?)V(?!\d)")


@dataclass(frozen=True)
class _Breakdown:
    """The breakdown of a diode `.model` of the file."""

    voltage: float
    ideal_diode: bool  # written 'Vrev=', LTspice's ideal diode; False: 'BV=' (SPICE)


def _breakdown(text: str) -> _Breakdown | None:
    """The breakdown of a diode model text ('D(Ron=1 Vrev=6.95)' -> 6.95, ideal diode)."""
    if (found := BREAKDOWN.search(text)) is None:
        return None
    try:
        voltage = parse_value(_spice_text(found["value"]))
    except InvalidValueError:
        return None
    return _Breakdown(voltage, ideal_diode=found["key"].upper() == "VREV")


def _file_breakdowns(directives: list[str]) -> dict[str, _Breakdown]:
    """The breakdown of each diode `.model` of the file, by upper-case model name."""
    breakdowns = {}
    for directive in directives:
        model = MODEL_DIRECTIVE.match(directive.strip())
        if model is not None and (breakdown := _breakdown(model["params"])) is not None:
            breakdowns[model["name"].upper()] = breakdown
    return breakdowns


# Above this breakdown voltage, LTspice's ideal diode drawn as a plain diode is an ordinary
# diode, not a Zener.
ZENER_MAX_BREAKDOWN = 50.0


def _model_name(symbol: AscSymbol) -> str:
    return _spice_text(symbol.attributes.get("Value", "").strip('"'))


def _ideal_zener(
    definition: SymbolDef, symbol: AscSymbol, breakdowns: dict[str, _Breakdown]
) -> _IdealZener | None:
    """The ideal Zener the part becomes, if its Zener voltage is known, else None.

    Its exact voltage is kept, where a Zener of the library would only be close (5.1 V for a
    6.2 V one). It is read in the `.model` of the file ('.model Zen_Ideal D(... Vrev=2V)'), for
    a diode or a Zener, else in the name of a Zener ('BZX84C6V2': 6.2 V). Drawn as a plain
    diode (or a Schottky), only with 'Vrev=' (LTspice's ideal diode) up to ZENER_MAX_BREAKDOWN:
    a SPICE 'BV=' is in the model of almost every rectifier and Schottky diode, which are not
    Zeners. A part the library has (1N4728A) keeps its real model.
    """
    if definition.psice_type not in ("diode", "zener"):
        return None
    model = _model_name(symbol)
    if _library_model(definition.psice_type, model):
        return None
    if (breakdown := breakdowns.get(model.upper())) is not None:
        voltage = breakdown.voltage
        if voltage <= 0 or (
            definition.psice_type == "diode"
            and (not breakdown.ideal_diode or voltage > ZENER_MAX_BREAKDOWN)
        ):
            return None
        return _IdealZener(voltage, from_model=True)
    if definition.psice_type == "zener" and (voltage := _zener_voltage(model)) is not None:
        return _IdealZener(voltage, from_model=False) if voltage > 0 else None
    return None


def _zener_voltage(ltspice_model: str) -> float | None:
    """The Zener voltage written in the name of an LTspice part, if any."""
    upper = ltspice_model.upper()
    found = FAMILY_VOLTAGE.search(upper) or VOLTAGE_IN_NAME.search(upper)
    if found is None:
        return 12.0 if "12" in upper else None  # the rule before #647, kept as a last resort
    if found["units"] is not None:
        return float(f"{found['units']}.{found['tenths'] or 0}")
    return float(found["whole"])


def _diode_model(psice_type: str, ltspice_model: str, name: str, result: AscImport) -> str:
    """The library model of the part ('1N4148' -> 'D1N4148'), or else the closest generic
    model, with a warning."""
    if match := _library_model(psice_type, ltspice_model):
        return _matched(match, ltspice_model, name, result)
    upper = ltspice_model.upper()
    if psice_type == "zener":
        chosen = "D_Z5V1"  # no voltage known (with one, it is an ideal Zener): the default
    elif psice_type == "led":
        colours = (model for word, model in LED_COLOURS.items() if word in upper)
        chosen = next(colours, "D_LED_RED")
    else:
        chosen = "D_RECT" if re.search(r"400[1-7]|RECT", upper) else "D_SIGNAL"
    result.warn(
        f"{name} : le modèle LTspice « {ltspice_model or '(aucun)'} » est remplacé par le "
        f"modèle Psice {chosen}.",
        "model_replaced",
        name=name,
        ltspice_model=ltspice_model,
        model=chosen,
    )
    return chosen


# --- Comments -------------------------------------------------------------------------------

# LTspice size index -> Psice size. 2 is LTspice's default (1.5x), the size of a normal text.
TEXT_SIZES: dict[int, TextSize] = {0: "small", 1: "small", 2: "normal", 3: "large"}
TEXT_ALIGNS: dict[str, TextAlign] = {"Left": "left", "Right": "right"}  # Center, Top, Bottom


def _texts(asc: AscFile) -> list[Text]:
    """The comments (";" texts) of LTspice, kept as free texts with their size and alignment.

    The position is LTspice's anchor point on the grid: close to where the text was, not exact
    (LTspice anchors a text by its alignment, Psice by its top-left corner).
    """
    texts: list[Text] = []
    for text in asc.texts:
        if not text.content.strip():
            continue
        vertical = text.alignment.startswith("V")
        alignment = text.alignment[1:] if vertical else text.alignment
        texts.append(
            Text(
                id=f"t{len(texts) + 1}",
                position=Point(x=_grid(text.x), y=_grid(text.y)),
                content=text.content[:2000],
                size=TEXT_SIZES.get(text.size, "title"),
                align=TEXT_ALIGNS.get(alignment, "center"),
                rotation=90 if vertical else 0,
            )
        )
    return texts


# --- Connections (20c) ------------------------------------------------------------------------


def _on_segment(point: tuple[int, int], wire: AscWire) -> bool:
    """True if `point` lies on the wire, strictly between its two ends."""
    (x, y), (x1, y1, x2, y2) = point, (wire.x1, wire.y1, wire.x2, wire.y2)
    if (x, y) in ((x1, y1), (x2, y2)):
        return False
    collinear = (x2 - x1) * (y - y1) == (y2 - y1) * (x - x1)
    inside = min(x1, x2) <= x <= max(x1, x2) and min(y1, y2) <= y <= max(y1, y2)
    return collinear and inside


def _diagonal_points(points: set[tuple[int, int]], wire: AscWire) -> list[tuple[int, int]]:
    """The points of `points` strictly inside a diagonal wire. A point on it has whole
    coordinates: there are gcd(dx, dy) - 1 such places. Whichever is fewer, those places or
    the points, is checked, so thousands of diagonal wires do not take minutes."""
    dx, dy = wire.x2 - wire.x1, wire.y2 - wire.y1
    steps = math.gcd(dx, dy)
    if steps - 1 <= len(points):
        places = ((wire.x1 + dx // steps * i, wire.y1 + dy // steps * i) for i in range(1, steps))
        return [place for place in places if place in points]
    return [point for point in points if _on_segment(point, wire)]


def _touching(
    points: set[tuple[int, int]], wires: list[AscWire]
) -> Iterator[tuple[tuple[int, int], AscWire]]:
    """Every (point, wire) where the point lies strictly inside the wire.

    Comparing each point with each wire takes minutes for a big file (40 000 wires fit in the
    1 MiB limit). LTspice wires are almost always horizontal or vertical: the points of each
    row and column are sorted once, and a wire finds its points by bisection.
    """
    rows: dict[int, list[int]] = defaultdict(list)
    columns: dict[int, list[int]] = defaultdict(list)
    for x, y in points:
        rows[y].append(x)
        columns[x].append(y)
    for line in (*rows.values(), *columns.values()):
        line.sort()
    for wire in wires:
        if wire.y1 == wire.y2:
            xs, (low, high) = rows.get(wire.y1, []), sorted((wire.x1, wire.x2))
            for x in xs[bisect_right(xs, low) : bisect_left(xs, high)]:
                yield (x, wire.y1), wire
        elif wire.x1 == wire.x2:
            ys, (low, high) = columns.get(wire.x1, []), sorted((wire.y1, wire.y2))
            for y in ys[bisect_right(ys, low) : bisect_left(ys, high)]:
                yield (wire.x1, y), wire
        else:  # a diagonal wire: rare, but a file may hold thousands of them
            yield from ((point, wire) for point in _diagonal_points(points, wire))


def _connect(asc: AscFile, placed: list[_Placed]) -> tuple[list[Junction], list[Wire]]:
    """Group everything that touches (wire ends, pins, flags), then draw explicit wires.

    In LTspice two things are connected when they touch: a wire end on a pin, a pin or a wire
    end in the middle of a wire (a "T"), two pins at the same place. Psice wires say what they
    are attached to, so each group of touching pins becomes either one wire (2 pins) or one
    junction with a wire to each pin (3 pins or more).
    """
    groups = UnionFind()
    points: set[tuple[int, int]] = set()
    for wire in asc.wires:
        a, b = (wire.x1, wire.y1), (wire.x2, wire.y2)
        groups.union(a, b)
        points.update((a, b))
    for item in placed:
        for pin, point in item.pins.items():
            groups.union(("pin", item.component.id, pin), point)
            points.add(point)
    for point, wire in _touching(points, asc.wires):  # touching the middle of a wire
        groups.union(point, (wire.x1, wire.y1))

    members: dict[object, list[tuple[str, str]]] = defaultdict(list)
    where: dict[object, tuple[int, int]] = {}
    for item in placed:
        for pin, point in item.pins.items():
            root = groups.find(("pin", item.component.id, pin))
            members[root].append((item.component.id, pin))
            where.setdefault(root, point)

    junctions: list[Junction] = []
    wires: list[Wire] = []
    for root, pins in members.items():
        ends = [PinEnd(comp=comp, pin=pin) for comp, pin in pins]
        if len(ends) == 2:
            wires.append(Wire(id=f"w{len(wires) + 1}", from_=ends[0], to=ends[1]))
        elif len(ends) > 2:
            x, y = where[root]
            junction = Junction(id=f"j{len(junctions) + 1}", position=Point(x=_grid(x), y=_grid(y)))
            junctions.append(junction)
            for end in ends:
                wires.append(
                    Wire(id=f"w{len(wires) + 1}", from_=end, to=JunctionEnd(junction=junction.id))
                )
    return junctions, wires


BEHAVIORAL = {"behavioral_voltage": "V", "behavioral_current": "I"}
B_VALUE = re.compile(r"([VI])\s*=(.*)", re.IGNORECASE | re.DOTALL)


def _behavioral_sources(placed: list[_Placed], result: AscImport) -> list[_Placed]:
    """B sources (#614): 'V=2*V(in)' -> the formula '2*V(in)', kept if Psice can check it
    (its nodes are labels, its functions known to ngspice). LTspice writes a power '**':
    it becomes '^'. A formula with an LTspice function (if, Random, absdelay...), a parameter
    {X} or a current I(R1) is left out, with a message.
    """
    nodes = {"0"} | {
        p.component.params.get("net", "").lower() for p in placed if p.component.type == "label"
    }
    sources = {
        (p.component.name or "").lower() for p in placed if p.component.type == "voltage_source"
    }
    kept: list[_Placed] = []
    for item in placed:
        comp = item.component
        letter = BEHAVIORAL.get(comp.type)
        if letter is None:
            kept.append(item)
            continue
        value = comp.params.get("expression", "").strip()
        if not value:
            name = comp.name or "?"
            result.skip(
                f"{name} n'a pas de formule. Place une source à formule de Psice à la main.",
                "behavioral_missing",
                name=name,
            )
            continue
        match = B_VALUE.fullmatch(value)
        formula = match[2].strip().replace("**", "^") if match else ""
        name = comp.name or "?"
        if match is None or match[1].upper() != letter:  # 'I=' on a voltage source...
            result.skip(
                f"{name} : la valeur « {value} » n'est pas une formule "
                f"« {letter}=… » que Psice sait reprendre. Place une source à formule de "
                "Psice à la main.",
                "behavioral_value",
                name=name,
                value=value,
            )
            continue
        try:
            check_expression(formula, nodes, sources)
        except ExpressionError as error:
            # Say what is wrong (review of #681): most often a node without a label, V(N001).
            result.skip(
                f"{name} : la formule « {value} » n'est pas reprise : {error}. Place une source "
                "à formule de Psice à la main.",
                "behavioral_value",
                name=name,
                value=value,
                reason=error.variant,
                # The one value the cause names (the node, the name, the character...), if any.
                **({"detail": next(iter(error.params.values()))} if error.params else {}),
            )
            continue
        comp.params["expression"] = formula
        kept.append(item)
    return kept


def _check_opamp_pinout(placed: list[_Placed], wires: list[Wire], result: AscImport) -> None:
    """Some symbols of LTspice's OpAmps folder are not in OTHER_OPAMPS (LT1167 is an
    instrumentation amplifier, LTC6363 has two outputs). Their pins land beside the wires: say
    why, instead of leaving only "pin not connected" errors that the student cannot explain."""
    ends = [end for w in wires for end in (w.from_, w.to) if isinstance(end, PinEnd)]
    wired = {(end.comp, end.pin) for end in ends}
    for item in placed:
        if item.component.type != "opamp_real":
            continue
        lone = [pin for pin in item.pins if (item.component.id, pin) not in wired]
        if lone:
            pins = (
                f"la broche {lone[0]} n'est reliée"
                if len(lone) == 1
                else f"les broches {', '.join(lone)} ne sont reliées"
            )
            result.warn(
                f"{item.component.name} : {pins} à rien. "
                f"Le symbole LTspice « {item.symbol} » n'a peut-être pas le brochage habituel "
                "des amplis-op : vérifie ses liaisons dans Psice.",
                "opamp_pinout",
                name=item.component.name or "",
                pins=", ".join(lone),
                count=len(lone),
                symbol=item.symbol,
            )


def _check_extra_pins(asc: AscFile, placed: list[_Placed], result: AscImport) -> None:
    """A pin the Psice op-amp does not have (SHDN, COMP...), with something attached to it in
    LTspice: that wire is not imported."""
    used = {(w.x1, w.y1) for w in asc.wires} | {(w.x2, w.y2) for w in asc.wires}
    used |= {(flag.x, flag.y) for flag in asc.flags}
    used |= {point for item in placed for point in item.pins.values()}
    for item in placed:
        pins = [pin for pin, point in item.extra.items() if point in used]
        if pins:
            result.warn(
                f"{item.component.name} : l'ampli-op de Psice n'a pas "
                f"{'la broche' if len(pins) == 1 else 'les broches'} {', '.join(pins)} de "
                "LTspice. Ce qui y est branché n'a plus d'effet sur lui.",
                "opamp_extra_pin",
                name=item.component.name or "",
                pins=", ".join(pins),
                count=len(pins),
            )


# --- Directives (20d) -------------------------------------------------------------------------

# One initial condition of an `.ic` directive: 'V(out)=5', 'v( bias ) = 1uV', 'I(L1)=10m'.
IC_ITEM = re.compile(r"(?P<kind>[VI])\(\s*(?P<node>[^()]*?)\s*\)\s*=\s*(?P<value>[^\s()]+)", re.I)


def _initial_conditions(asc: AscFile, components: list[Component], result: AscImport) -> None:
    """`.ic V(name)=value` -> the initial voltage of the labels of that node (#653).

    Psice keeps a node voltage only on a named node (a label): `V(N001)`, a node LTspice named
    itself, has no label to carry it. Neither the currents (`I(L1)`) nor a voltage between two
    nodes (`V(a,b)`, which ngspice does not accept) are kept: each such part is reported.
    """
    by_id = {c.id: c for c in components}
    for directive in asc.directives:
        command, _, rest = directive.partition(" ")
        if command.lower() != ".ic":
            continue
        items = list(IC_ITEM.finditer(rest))
        if not items:
            result.warn(
                f"La directive « {directive} » n'a pas pu être lue.",
                "directive_unreadable",
                directive=directive,
            )
        for item in items:
            labels = [
                by_id[i]
                for i in result.labels_by_name.get(item["node"].lower(), [])
                if by_id[i].type == "label"  # not one that became a ground
            ]
            try:
                value = number_text(parse_value(_spice_text(item["value"])))
            except InvalidValueError:
                value = ""
            if item["kind"].upper() != "V" or "," in item["node"] or not value:
                result.warn(
                    f"« {item[0]} » de la directive .ic est ignoré : Psice ne reprend que la "
                    "tension d'un nœud par rapport à la masse.",
                    "ic_part_ignored",
                    item=item[0],
                )
            elif not labels:
                result.warn(
                    f"La tension initiale « {item[0]} » est ignorée : le nœud « {item['node']} » "
                    "n'a pas d'étiquette dans le schéma pour la porter.",
                    "ic_unknown_node",
                    item=item[0],
                    node=item["node"],
                )
            else:
                for label in labels:
                    label.params["ic"] = value


TRAN_OPTIONS = {"startup", "uic", "steady", "nodiscard"}


def _numbers(tokens: list[str]) -> list[float]:
    values = []
    for token in tokens:
        try:
            values.append(parse_value(_spice_text(token)))
        except InvalidValueError:
            return []
    return values


def _analysis(asc: AscFile, components: list[Component], result: AscImport) -> Analysis | None:
    found: list[Analysis] = []
    by_name = {(c.name or "").lower(): c for c in components}
    for directive in asc.directives:
        known_warnings = len(result.warnings)
        tokens = directive.split()
        command = tokens[0].lower()
        args = [t for t in tokens[1:] if t.lower() not in TRAN_OPTIONS]
        analysis: Analysis | None = None
        if command == ".op":
            analysis = OpAnalysis()
        elif command == ".tran":
            # LTspice accepts ".tran Tstop" and ".tran Tstep Tstop [Tstart [Tmax]]".
            values = _numbers(args)
            if len(values) == 1 and values[0] > 0:
                analysis = TranAnalysis(stop_time=values[0])
            elif len(values) >= 2 and values[1] > 0:
                max_step = values[3] if len(values) >= 4 and values[3] > 0 else None
                start = values[2] if len(values) >= 3 and values[2] > 0 else None
                if start is not None and start >= values[1]:
                    result.warn(
                        f"Le début de l'enregistrement de « {directive} » n'est pas avant la "
                        "fin de la simulation : il est ignoré.",
                        "tran_start_ignored",
                        directive=directive,
                    )
                    start = None
                analysis = TranAnalysis(stop_time=values[1], start_time=start, max_step=max_step)
        elif command == ".ac":
            analysis = _ac(args, result)
        elif command in (".tf", ".noise"):
            analysis = _small_signal(directive, by_name, result)
        elif command == ".dc":
            args = _dc_args(args, result)
            source = by_name.get(args[0].lower()) if args else None
            values = _numbers(args[1:4])
            if source is not None and source.type not in ("voltage_source", "current_source"):
                result.warn(
                    f"Analyse .dc : {source.name} n'est pas une source, elle ne peut pas être "
                    "balayée.",
                    "directive_unreadable",
                    directive=directive,
                )
                source = None
            if source is not None and len(values) == 3 and values[2] > 0:
                analysis = DcAnalysis(
                    source_id=source.id, start=values[0], stop=values[1], step=values[2]
                )
        elif command in (".param", ".params"):
            continue  # already written in the values (_apply_params)
        elif COUPLING.fullmatch(tokens[0]):
            continue  # coupled inductors: _couplings
        elif command == ".ic":
            continue  # on the labels (_initial_conditions)
        elif command == ".model" and len(tokens) > 1 and tokens[1].upper() in result.used_models:
            continue  # its breakdown voltage is the voltage of an ideal Zener
        else:
            result.warn(
                f"La directive « {directive} » est ignorée.",
                "directive_ignored",
                directive=directive,
            )
            continue
        if analysis is None:
            if len(result.warnings) == known_warnings:  # no precise message yet
                result.warn(
                    f"La directive « {directive} » n'a pas pu être lue.",
                    "directive_unreadable",
                    directive=directive,
                )
        else:
            found.append(analysis)
    if len(found) > 1:
        result.warn("Plusieurs analyses : seule la première est gardée.", "several_analyses")
    return found[0] if found else None


# '.tf V(out) V1', '.tf V(a,b) I1', '.tf I(V2) V1' and
# '.noise V(out[,ref]) V1 dec|oct|lin <points> <start> <stop>' (#609, #610).
SMALL_SIGNAL = re.compile(
    r"\.(?P<kind>tf|noise)\s+"
    r"(?:[vV]\(\s*(?P<out>[^,()\s]+)\s*(?:,\s*(?P<ref>[^,()\s]+)\s*)?\)"
    r"|[iI]\(\s*(?P<current>[^,()\s]+)\s*\))"
    r"\s+(?P<source>\S+)(?P<sweep>(?:\s+\S+){4})?\s*",
    re.IGNORECASE,
)


def _small_signal(
    directive: str, by_name: dict[str, Component], result: AscImport
) -> Analysis | None:
    """A `.tf` or a `.noise`: the output node becomes a pin on it (the contract names pins,
    not nodes), the source a component id. None (and the caller's 'unreadable' warning) when
    something cannot be found."""
    match = SMALL_SIGNAL.fullmatch(directive.strip())
    if match is None or result.schematic is None:
        return None
    source = by_name.get(match["source"].lower())
    if source is None or source.type not in ("voltage_source", "current_source"):
        return None
    if match["kind"].lower() == "tf" and match["sweep"]:  # '.tf' has no frequencies
        return None
    if match["current"] is not None:  # the current through a voltage source: .tf only
        output = by_name.get(match["current"].lower())
        if match["kind"].lower() != "tf" or output is None or output.type != "voltage_source":
            return None
        return TfAnalysis(input_source_id=source.id, output_source_id=output.id)
    # The importer draws existing ends and valid labels: the nodes can be named without the
    # checks and the netlist of generate_netlist(), once every type is in the library
    # (build_nodes reads their pins there).
    library = get_library()
    if any(c.type not in library for c in result.schematic.components):
        return None
    nodes = build_nodes(result.schematic, library)
    out_node = _node_named(match["out"], nodes, result)
    ref_node = _node_named(match["ref"], nodes, result) if match["ref"] else "0"
    # Not the ground as output, nor the output as its own reference (TF_INVALID / NOISE_INVALID
    # at the simulation): 'V(out,0)' and 'V(out,gnd)' are 'V(out)'.
    if out_node is None or out_node == "0" or ref_node is None or ref_node == out_node:
        return None
    out = _pin_on_node(out_node, nodes, result.schematic)
    ref = None if ref_node == "0" else _pin_on_node(ref_node, nodes, result.schematic)
    if match["kind"].lower() == "tf":
        return TfAnalysis(input_source_id=source.id, output_pin=out, output_ref_pin=ref)
    sweep_args = (match["sweep"] or "").split()
    if len(sweep_args) != 4 or sweep_args[0].lower() not in ("dec", "oct", "lin"):
        return None
    values = _numbers(sweep_args[1:])
    if len(values) != 3 or values[0] < 1 or values[1] <= 0 or values[2] <= values[1]:
        return None
    return NoiseAnalysis(
        input_source_id=source.id,
        output_pin=out,
        output_ref_pin=ref,
        start_frequency=values[1],
        stop_frequency=values[2],
        points_per_decade=_per_decade(sweep_args[0].lower(), values[0], values[1], values[2]),
    )


def _node_named(name: str, nodes: Nodes, result: AscImport) -> str | None:
    """The Psice node of the node LTspice calls `name`: '0' for the ground, None when no label
    of the file carries that name ('N001', a node LTspice named itself, is not kept).

    Found through the labels, as `.ic` does, never by the node's name in Psice: a label renamed
    on import ('V out' -> 'V_out', 'n1' -> 'N_n1') or merged into another one keeps its LTspice
    name there, and the nodes Psice numbers itself ('n1', 'n2'...) are never found."""
    if name.lower() in GROUND_NAMES:
        return "0"
    label_ids = result.labels_by_name.get(name.lower())
    if not label_ids:
        return None
    return nodes.pin_node.get((label_ids[0], "1"))  # '0' for a label that became a ground


def _pin_on_node(node: str, nodes: Nodes, schematic: Schematic) -> PinTarget:
    """A pin on the Psice node `node`, one of `nodes`: a component's pin before a label's."""
    labels = {c.id for c in schematic.components if c.type == "label"}
    _, comp, pin = min(
        (comp in labels, comp, pin) for (comp, pin), name in nodes.pin_node.items() if name == node
    )
    return PinTarget(comp=comp, pin=pin)


def _per_decade(sweep: str, points: float, start: float, stop: float) -> int:
    """LTspice sweep -> points per decade. `oct`: N per octave is N x log2(10) per decade.
    `lin`: N points in all, spread on a log scale: the same number of points in all."""
    decades = math.log10(stop) - math.log10(start)  # not stop / start: it can overflow
    if sweep == "oct":
        return max(1, round(points * math.log2(10)))
    if sweep == "lin":
        return max(1, math.ceil((points - 1) / decades))
    return max(1, round(points))


def _dc_args(args: list[str], result: AscImport) -> list[str]:
    """`.dc [lin] V1 start stop step [V2 ...]` -> the first sweep. Psice sweeps one source,
    linearly: a sweep it cannot do gives [] (and a warning that says why)."""
    if args and args[0].lower() == "lin":  # the default sweep of LTspice, written out
        args = args[1:]
    if args and args[0].lower() in ("dec", "oct"):
        result.warn(
            "Analyse .dc : seul le balayage linéaire est pris en charge (pas « dec » ni « oct »).",
            "dc_linear_only",
        )
        return []
    if args and args[0].lower() == "temp":
        result.warn(
            "Analyse .dc : le balayage en température n'est pas pris en charge, Psice balaie "
            "une source.",
            "dc_temperature",
        )
        return []
    if len(args) > 4:
        result.warn(
            f"Analyse .dc : seul le premier balayage ({args[0]}) est gardé, Psice ne balaie "
            "qu'une source à la fois.",
            "dc_first_sweep",
            source=args[0],
        )
    return args[:4]


def _ac(args: list[str], result: AscImport) -> Analysis | None:
    sweep = args[0].lower() if args else ""
    if len(args) != 4 or sweep not in ("dec", "oct", "lin"):
        result.warn(
            "Seules les analyses .ac « dec », « oct » et « lin » sont prises en charge.",
            "ac_sweep_unsupported",
        )
        return None
    values = _numbers(args[1:])
    if len(values) != 3:
        return None
    if values[0] < 1 or values[1] <= 0 or values[2] <= values[1]:
        result.warn(
            "Analyse .ac : il faut au moins 1 point et 0 < fréquence de départ < fréquence de fin.",
            "ac_bad_range",
        )
        return None
    per_decade = _per_decade(sweep, values[0], values[1], values[2])
    if sweep != "dec":
        result.warn(
            f"Analyse .ac « {sweep} {args[1]} » : Psice compte les points par décade, elle "
            f"devient {per_decade} points par décade.",
            "ac_per_decade",
            sweep=sweep,
            points=args[1],
            per_decade=per_decade,
        )
    if not result.ac_sources:
        result.warn("Analyse .ac : aucune source n'a d'amplitude « AC ».", "ac_no_source")
        return None
    if len(result.ac_sources) > 1:
        names = {c.id: c.name for c in result.schematic.components}
        sources = ", ".join(str(names[i]) for i in result.ac_sources)
        result.warn(
            f"Analyse .ac : plusieurs sources ont une amplitude « AC » ({sources}) ; Psice "
            f"n'en utilise qu'une : {names[result.ac_sources[0]]} sert d'entrée.",
            "ac_many_sources",
            sources=sources,
            input=str(names[result.ac_sources[0]]),
        )
    return AcAnalysis(
        input_source_id=result.ac_sources[0],
        points_per_decade=per_decade,
        start_frequency=values[1],
        stop_frequency=values[2],
    )
