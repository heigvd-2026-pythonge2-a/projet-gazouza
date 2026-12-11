// Arrows of an operating point (.op) drawn on the schematic (#290): the direction of the current
// through each two-pin component, and the voltage across components, from the more positive
// terminal to the other one, the way the voltage drops (the convention taught in Switzerland and
// Germany: the same way as the current in a receiver, the other way in a source).
// V_CE / V_DS of the transistors are computed here from the node voltages (ground = 0 V).

import type { SimulationResult } from "../api/client";
import { t } from "../i18n";
import { captionRect, layoutCaptions, Obstacles, symbolRect } from "./captions";
import {
  pinPosition,
  type EditorDoc,
  type GridPoint,
  type GridRect,
  type PlacedComponent,
} from "./document";
import { getDef } from "./library";
import { netItem } from "./netNames";
import { nodeIndex, type NodeItem } from "./nodes";
import {
  formatSI,
  operatingPointLabels,
  type OperatingPointLabel,
  type OperatingPointRow,
} from "./simulation";

/** An arrow with its value, in grid units. */
export interface ValueArrow {
  key: string;
  kind: "current" | "voltage";
  /** The arrow goes from `from` to `to` (its head). */
  from: GridPoint;
  to: GridPoint;
  /** The value, placed beside the arrow. */
  label: OperatingPointLabel;
}

const pinKey = (comp: string, pin: string) => `${comp}/${pin}`;

/**
 * Potential of every pin of `doc` the result gives (key "comp/pin", in volts): the voltage of the
 * node each one is on, 0 for the ground node. Pins of a node the result does not give are left out.
 */
export function pinPotentials(
  doc: EditorDoc,
  result: SimulationResult,
  nets: Record<string, string[]>,
): Map<string, number> {
  const index = nodeIndex(doc);
  const out = new Map<string, number>();
  const setNode = (item: Parameters<typeof index>[0] | null, value: number) => {
    const node = item && index(item);
    for (const p of node?.pins ?? []) out.set(pinKey(p.comp, p.pin), value);
  };
  const ground = doc.components.find((c) => c.type === "ground");
  if (ground) setNode({ comp: ground.id, pin: getDef(ground.type).pins[0]?.name ?? "1" }, 0);
  for (const trace of result.traces ?? []) {
    const value = trace.values[0];
    if (trace.kind !== "voltage" || !trace.net || value === undefined) continue;
    setNode(netItem(doc, nets[trace.net] ?? []), value);
  }
  return out;
}

const sub = (a: GridPoint, b: GridPoint): GridPoint => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: GridPoint, b: GridPoint): GridPoint => ({ x: a.x + b.x, y: a.y + b.y });
const scale = (a: GridPoint, k: number): GridPoint => ({ x: a.x * k, y: a.y * k });
const unit = (a: GridPoint): GridPoint => {
  const length = Math.hypot(a.x, a.y);
  return length === 0 ? { x: 0, y: 0 } : scale(a, 1 / length);
};
const lerp = (a: GridPoint, b: GridPoint, t: number): GridPoint => add(a, scale(sub(b, a), t));

/** Side of a point a text goes to when it is pushed away along `direction`. */
function sideOf(direction: GridPoint): OperatingPointLabel["side"] {
  if (Math.abs(direction.x) >= Math.abs(direction.y)) return direction.x >= 0 ? "right" : "left";
  return direction.y >= 0 ? "below" : "above";
}

/**
 * Side of a two-pin component away from its caption: the caption is right of a vertical symbol
 * and above a horizontal one (see `captions.ts`), the values go left or below.
 */
function freeSide(a: GridPoint, b: GridPoint): GridPoint {
  return a.x === b.x ? { x: -1, y: 0 } : { x: 0, y: 1 };
}

/** Distance between a component's axis and the arrow of its voltage, in grid units. */
const VOLTAGE_OFFSET = 1;
/** The same for the V_CE / V_DS of a transistor, just outside its envelope. */
const TRANSISTOR_VOLTAGE_OFFSET = 0.6;
/** Distance between a diagonal arrow and the middle of its slanted value, in grid units. */
const SLANTED_TEXT_GAP = 0.5;
/** Distance between an arrow and its value, in grid units. */
const TEXT_GAP = 0.15;
/** Estimated size of a value written on the schematic (11 px bold), in grid units. */
const VALUE_CHAR_WIDTH = 0.33;
const VALUE_TEXT_HEIGHT = 0.65;
/**
 * A place is only given up for another one when that touches this much less (grid units squared):
 * the values do not change side for a stray wire.
 */
const MIN_GAIN = 0.05;

/** Box of a value as `Editor.tsx` draws it, from its anchor and its side. */
export function valueTextRect(l: OperatingPointLabel): GridRect {
  const w = Math.max(1, l.text.length) * VALUE_CHAR_WIDTH;
  const h = VALUE_TEXT_HEIGHT;
  const { x, y } = l.position;
  if (l.angle !== undefined) {
    return { min: { x: x - w / 2, y: y - h / 2 }, max: { x: x + w / 2, y: y + h / 2 } };
  }
  switch (l.side) {
    case "above":
      return { min: { x: x - w / 2, y: y - 0.8 }, max: { x: x + w / 2, y: y - 0.8 + h } };
    case "below":
      return { min: { x: x - w / 2, y: y + 0.2 }, max: { x: x + w / 2, y: y + 0.2 + h } };
    case "right":
      return { min: { x: x + 0.3, y: y - 0.3 }, max: { x: x + 0.3 + w, y: y - 0.3 + h } };
    case "left":
      return { min: { x: x - 0.1 - w, y: y - 0.3 }, max: { x: x - 0.1, y: y - 0.3 + h } };
  }
}

/** Thin box round an arrow. */
const arrowRect = (a: { from: GridPoint; to: GridPoint }): GridRect => ({
  min: { x: Math.min(a.from.x, a.to.x) - 0.1, y: Math.min(a.from.y, a.to.y) - 0.1 },
  max: { x: Math.max(a.from.x, a.to.x) + 0.1, y: Math.max(a.from.y, a.to.y) + 0.1 },
});

/**
 * What the values of an operating point must not cover (#379): the symbols, wires and free texts,
 * the names and values of the components, and the voltages of the nodes `labels`. Each arrow
 * placed with it is added to it, so the next ones keep clear of it.
 */
export function valueObstacles(doc: EditorDoc, labels: readonly OperatingPointLabel[]): Obstacles {
  const obstacles = new Obstacles(doc);
  for (const captions of layoutCaptions(doc).values()) {
    for (const caption of captions) obstacles.add(captionRect(caption.text, caption.centre));
  }
  for (const label of labels) obstacles.add(valueTextRect(label));
  return obstacles;
}

/**
 * The candidate that touches the least of `obstacles`, the first one (the usual place) unless
 * another one is clearly better, and records it as an obstacle. The first one without obstacles.
 */
function place(
  candidates: ValueArrow[],
  obstacles: Obstacles | undefined,
  own: PlacedComponent,
): ValueArrow {
  const first = candidates[0] as ValueArrow;
  if (!obstacles) return first;
  // The component's own symbol is not in the way of its values, and an arrow lies along the
  // wires of its pins.
  const skip = symbolRect(own);
  const touched = (a: ValueArrow) =>
    obstacles.overlapArea(arrowRect(a), { skip, wires: false }) +
    obstacles.overlapArea(valueTextRect(a.label), { skip });
  let best = first;
  let bestTouched = touched(first);
  for (const candidate of candidates.slice(1)) {
    const t = touched(candidate);
    if (t < bestTouched - MIN_GAIN) {
      best = candidate;
      bestTouched = t;
    }
  }
  obstacles.add(arrowRect(best));
  obstacles.add(valueTextRect(best.label));
  return best;
}

/** Sources that fix a voltage between their + and - pins: the zero currents start from them. */
const VOLTAGE_SOURCES = new Set(["voltage_source", "vcvs", "ccvs"]);

/**
 * Pins a current can go through, for the components that do not join all of theirs. The output of
 * a voltage source fixes a voltage, not a path; the control pins of E and G draw no current, like
 * a voltmeter, while those of F and H are a wire, like an ammeter.
 */
const CURRENT_PATHS: Record<string, [string, string][]> = {
  voltage_source: [],
  vcvs: [],
  ccvs: [["c+", "c-"]],
  vccs: [["+", "-"]],
  cccs: [
    ["+", "-"],
    ["c+", "c-"],
  ],
};

/**
 * Direction given to a zero current, so that the arrows of a circuit at rest (a sine source,
 * whose operating point is 0 V everywhere) follow one another round the loop instead of
 * depending on how each component is turned: the current enters a component by the pin that
 * comes first on the way from the + pin of a voltage source to its - pin (counted in components
 * crossed, voltage sources left out, E and H counted as voltage sources). Returns
 * whether it flows from `first` to `second`; with no way to tell (no source, same distance), it
 * does, as before.
 */
function zeroCurrentForward(
  doc: EditorDoc,
): (c: PlacedComponent, first: string, second: string) => boolean {
  const index = nodeIndex(doc);
  type Node = NonNullable<ReturnType<typeof index>>;
  // Nodes linked through each component: all its pins, or the paths of `CURRENT_PATHS`.
  const links = new Map<Node, Set<Node>>();
  const link = (a: Node, b: Node) => {
    if (a === b) return;
    links.set(a, (links.get(a) ?? new Set<Node>()).add(b));
    links.set(b, (links.get(b) ?? new Set<Node>()).add(a));
  };
  for (const c of doc.components) {
    const pins = getDef(c.type).pins.map((pin) => pin.name);
    const paths =
      CURRENT_PATHS[c.type] ??
      pins.flatMap((a, i) => pins.slice(i + 1).map((b): [string, string] => [a, b]));
    for (const [a, b] of paths) {
      const na = index({ comp: c.id, pin: a });
      const nb = index({ comp: c.id, pin: b });
      if (na && nb) link(na, nb);
    }
  }
  // Breadth-first distance of each node from the given pin of every voltage source.
  const distancesFrom = (sourcePin: "+" | "-") => {
    const distance = new Map<Node, number>();
    let frontier: Node[] = [];
    for (const c of doc.components) {
      if (!VOLTAGE_SOURCES.has(c.type)) continue;
      const start = index({ comp: c.id, pin: sourcePin });
      if (start && !distance.has(start)) {
        distance.set(start, 0);
        frontier.push(start);
      }
    }
    while (frontier.length > 0) {
      const next: Node[] = [];
      for (const node of frontier) {
        for (const other of links.get(node) ?? []) {
          if (distance.has(other)) continue;
          distance.set(other, (distance.get(node) ?? 0) + 1);
          next.push(other);
        }
      }
      frontier = next;
    }
    return distance;
  };
  const fromPlus = distancesFrom("+");
  const fromMinus = distancesFrom("-");
  // Place of a node along the way from a + pin (0) to a - pin (1). The distance from the + pins
  // alone is not enough: a part straight from + to the ground (a load on the source) brings the
  // ground near the + pins, and the current would then climb out of the ground.
  const rank = (c: PlacedComponent, pin: string) => {
    const node = index({ comp: c.id, pin });
    const plus = node ? fromPlus.get(node) : undefined;
    if (plus === undefined) return Infinity;
    const minus = fromMinus.get(node!);
    if (minus === undefined) return plus;
    return plus + minus === 0 ? 0 : plus / (plus + minus);
  };
  return (c, first, second) => !(rank(c, second) < rank(c, first));
}

/**
 * Current arrow of each two-pin component: a head on the lead of its first pin, in the actual
 * direction of the current, with the value without sign beside it (on the side away from the
 * caption). A positive SPICE current goes from the first pin to the second through the component.
 */
export function currentArrows(
  doc: EditorDoc,
  result: SimulationResult,
  obstacles?: Obstacles,
  only?: ReadonlySet<string>,
): ValueArrow[] {
  if (result.analysis !== "op") return [];
  const arrows: ValueArrow[] = [];
  let zeroForward: ReturnType<typeof zeroCurrentForward> | undefined;
  for (const trace of result.traces ?? []) {
    const value = trace.values[0];
    if (trace.kind !== "current" || !trace.component_id || value === undefined) continue;
    if (only && !only.has(trace.component_id)) continue;
    const c = doc.components.find((x) => x.id === trace.component_id);
    const [first, second] = c ? getDef(c.type).pins : [];
    if (!c || !first || !second || getDef(c.type).pins.length !== 2) continue;
    const p1 = pinPosition(c, first.name);
    const p2 = pinPosition(c, second.name);
    const usual = freeSide(p1, p2);
    // Positive: from the first pin to the second through the component. A zero current has no
    // direction: a voltage source then shows the one of a generator, out of its + pin, and any
    // other component the one a current from the + pins would take (see `zeroCurrentForward`).
    const forward =
      value > 0 ||
      (value === 0 &&
        c.type !== "voltage_source" &&
        (zeroForward ??= zeroCurrentForward(doc))(c, first.name, second.name));
    // On the lead of the first pin (the usual place) or of the second one, the text on either
    // side; the arrow keeps the real direction of the current wherever it is.
    const candidate = (onFirst: boolean, side: GridPoint): ValueArrow => {
      const [pin, other] = onFirst ? [p1, p2] : [p2, p1];
      const inward = unit(sub(other, pin));
      const outer = add(pin, scale(inward, 0.2));
      const inner = add(pin, scale(inward, 0.9));
      const flowsInward = onFirst === forward;
      const [from, to] = flowsInward ? [outer, inner] : [inner, outer];
      return {
        key: `i:${c.id}`,
        kind: "current",
        from,
        to,
        label: {
          key: `i:${c.id}`,
          kind: "current",
          text: formatSI(Math.abs(value), "A"),
          position: add(lerp(outer, inner, 0.5), scale(side, TEXT_GAP + 0.15)),
          side: sideOf(side),
        },
      };
    };
    const opposite = scale(usual, -1);
    arrows.push(
      place(
        [
          candidate(true, usual),
          candidate(true, opposite),
          candidate(false, usual),
          candidate(false, opposite),
        ],
        obstacles,
        c,
      ),
    );
  }
  return arrows;
}

/** Two pins of a transistor between which a voltage is shown, and the pin the text avoids. */
interface PinPair {
  plus: string;
  minus: string;
  away: string;
}

/** Pins between which a transistor's main voltage (V_CE, V_DS) is shown. */
const MAIN_VOLTAGE: Record<string, PinPair> = {
  npn: { plus: "C", minus: "E", away: "B" },
  pnp: { plus: "C", minus: "E", away: "B" },
  nmos: { plus: "D", minus: "S", away: "G" },
  pmos: { plus: "D", minus: "S", away: "G" },
};
/** Its control voltage (V_BE, V_GS), shown in the detail only. */
const CONTROL_VOLTAGE: Record<string, PinPair> = {
  npn: { plus: "B", minus: "E", away: "C" },
  pnp: { plus: "B", minus: "E", away: "C" },
  nmos: { plus: "G", minus: "S", away: "D" },
  pmos: { plus: "G", minus: "S", away: "D" },
};

/**
 * Name of the voltage between two pins, the more positive one first so the value is positive:
 * V_CE for a conducting NPN, V_EC for a PNP (whose collector is below its emitter).
 */
export const voltageName = (plus: string, minus: string, u: number): string =>
  u >= 0 ? `V_${plus}${minus}` : `V_${minus}${plus}`;

/**
 * Voltage arrow between pins `plus` and `minus` of `c`: along them, shortened, moved aside by
 * `offset` (away from `away`, a point the text must not cover), from the more positive pin to the other one.
 * With `named`, the value is prefixed by the name of the voltage ("V_CE = 4,3 V", see
 * `voltageName`). Null if a potential is unknown.
 */
function voltageArrow(
  c: PlacedComponent,
  pins: { plus: string; minus: string; named?: boolean },
  potentials: ReadonlyMap<string, number>,
  side: GridPoint,
  {
    offset = VOLTAGE_OFFSET,
    textAtPlus = false,
    textAtMinus = false,
  }: { offset?: number; textAtPlus?: boolean; textAtMinus?: boolean } = {},
): ValueArrow | null {
  const vPlus = potentials.get(pinKey(c.id, pins.plus));
  const vMinus = potentials.get(pinKey(c.id, pins.minus));
  if (vPlus === undefined || vMinus === undefined) return null;
  const u = vPlus - vMinus;
  const a = pinPosition(c, pins.plus);
  const b = pinPosition(c, pins.minus);
  const shift = scale(side, offset);
  const nearPlus = add(lerp(a, b, 0.2), shift);
  const nearMinus = add(lerp(a, b, 0.8), shift);
  // Along the voltage drop: from the more positive pin to the other one.
  const [from, to] = u >= 0 ? [nearPlus, nearMinus] : [nearMinus, nearPlus];
  const text = formatSI(Math.abs(u), "V");
  const key = `u:${c.id}:${pins.plus}-${pins.minus}`;
  // A diagonal arrow (V_BE, V_GS): a level text would cross it, so it is slanted along the arrow,
  // centred beside its middle.
  if (a.x !== b.x && a.y !== b.y) {
    let angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    if (angle > 90) angle -= 180;
    if (angle <= -90) angle += 180;
    return {
      key,
      kind: "voltage",
      from,
      to,
      label: {
        key,
        kind: "voltage",
        text: pins.named ? `${voltageName(pins.plus, pins.minus, u)} = ${text}` : text,
        position: add(lerp(nearPlus, nearMinus, 0.5), scale(side, SLANTED_TEXT_GAP)),
        side: sideOf(side),
        angle,
      },
    };
  }
  return {
    key,
    kind: "voltage",
    from,
    to,
    label: {
      key,
      kind: "voltage",
      text: pins.named ? `${voltageName(pins.plus, pins.minus, u)} = ${text}` : text,
      position: add(
        textAtMinus ? nearMinus : textAtPlus ? nearPlus : lerp(nearPlus, nearMinus, 0.5),
        scale(side, TEXT_GAP),
      ),
      side: sideOf(side),
    },
  };
}

/** Unit vector across segment [a, b], on the side away from point `p`. */
function awayFrom(a: GridPoint, b: GridPoint, p: GridPoint): GridPoint {
  const d = unit(sub(b, a));
  const normal = { x: -d.y, y: d.x };
  const toP = sub(p, lerp(a, b, 0.5));
  return normal.x * toP.x + normal.y * toP.y > 0 ? scale(normal, -1) : normal;
}

/**
 * Voltage arrows of the operating point: V_CE (or V_DS) of every transistor, always; and for the
 * components of `detail` (hovered or selected), the voltage across a two-pin component, or V_BE
 * (V_GS) of a transistor. Nothing for a component whose pin potentials are unknown.
 *
 * With `obstacles` (see `valueObstacles`, #379), each arrow takes the place that touches the least:
 * a two-pin component's voltage on either side of it; a transistor's arrow stays where it is
 * and only its text moves, to the collector (drain) end or the emitter (source) end, or to either
 * side of the diagonal of V_BE (V_GS). The transistors' main voltages are placed first, then the
 * voltages of `detail`, which fit around the others without moving them. With `only`, the other
 * components get no arrow (and so take no room).
 */
export function voltageArrows(
  doc: EditorDoc,
  result: SimulationResult,
  nets: Record<string, string[]>,
  detail: ReadonlySet<string> = new Set(),
  obstacles?: Obstacles,
  only?: ReadonlySet<string>,
): ValueArrow[] {
  if (result.analysis !== "op") return [];
  const potentials = pinPotentials(doc, result, nets);
  const arrows: ValueArrow[] = [];
  const sideOf2 = (c: PlacedComponent, pair: PinPair) =>
    awayFrom(pinPosition(c, pair.plus), pinPosition(c, pair.minus), pinPosition(c, pair.away));
  const candidatesOf = (list: (ValueArrow | null)[]): ValueArrow[] =>
    list.filter((a): a is ValueArrow => a !== null);

  // 1. V_CE / V_DS of every transistor, always shown.
  for (const c of doc.components) {
    const main = MAIN_VOLTAGE[c.type];
    if (!main || (only && !only.has(c.id))) continue;
    const side = sideOf2(c, main);
    // Close to the transistor, its text at the collector (drain) end: the transistor's name and
    // model are written on the same side, level with its middle. The other place is the end of
    // the emitter (source).
    const options = { offset: TRANSISTOR_VOLTAGE_OFFSET };
    const found = candidatesOf([
      voltageArrow(c, { ...main, named: true }, potentials, side, { ...options, textAtPlus: true }),
      voltageArrow(c, { ...main, named: true }, potentials, side, {
        ...options,
        textAtMinus: true,
      }),
    ]);
    if (found.length > 0) arrows.push(place(found, obstacles, c));
  }
  // 2. What the hovered and selected components add.
  for (const c of doc.components) {
    if (!detail.has(c.id)) continue;
    const control = CONTROL_VOLTAGE[c.type];
    if (control) {
      const side = sideOf2(c, control);
      const found = candidatesOf([
        voltageArrow(c, { ...control, named: true }, potentials, side),
        voltageArrow(c, { ...control, named: true }, potentials, scale(side, -1)),
      ]);
      if (found.length > 0) arrows.push(place(found, obstacles, c));
      continue;
    }
    const pins = getDef(c.type).pins;
    const [first, second] = pins;
    if (MAIN_VOLTAGE[c.type] || pins.length !== 2 || !first || !second) continue;
    if (c.type === "ground" || c.type === "label") continue;
    const usual = freeSide(pinPosition(c, first.name), pinPosition(c, second.name));
    const aside = (side: GridPoint): ValueArrow | null => {
      const arrow = voltageArrow(c, { plus: first.name, minus: second.name }, potentials, side);
      return arrow && { ...arrow, ...pushedAside(arrow, side) };
    };
    const found = candidatesOf([aside(usual), aside(scale(usual, -1))]);
    if (found.length > 0) arrows.push(place(found, obstacles, c));
  }
  return arrows;
}

/**
 * A two-pin component's voltage arrow moved further aside than its current value, whose text
 * lies along the same side near the first pin.
 */
function pushedAside(
  arrow: ValueArrow,
  side: GridPoint,
): Pick<ValueArrow, "from" | "to" | "label"> {
  const extra = scale(side, 0.4);
  return {
    from: add(arrow.from, extra),
    to: add(arrow.to, extra),
    label: { ...arrow.label, position: add(arrow.label.position, extra) },
  };
}

/**
 * Lines of the operating point table for the voltages across the transistors (#290): V_CE (or
 * V_EC, see `voltageName`) and V_BE of each bipolar transistor, V_DS and V_GS of each MOSFET, in
 * drawing order. Hovering one highlights its transistor.
 */
export function terminalVoltageRows(
  doc: EditorDoc,
  result: SimulationResult,
  nets: Record<string, string[]>,
): OperatingPointRow[] {
  if (result.analysis !== "op") return [];
  const potentials = pinPotentials(doc, result, nets);
  const rows: OperatingPointRow[] = [];
  for (const c of doc.components) {
    for (const pair of [MAIN_VOLTAGE[c.type], CONTROL_VOLTAGE[c.type]]) {
      if (!pair) continue;
      const vPlus = potentials.get(pinKey(c.id, pair.plus));
      const vMinus = potentials.get(pinKey(c.id, pair.minus));
      if (vPlus === undefined || vMinus === undefined) continue;
      const u = vPlus - vMinus;
      rows.push({
        key: `u:${c.id}:${pair.plus}-${pair.minus}`,
        label: t("store.sim.op.voltageOf", {
          voltage: voltageName(pair.plus, pair.minus, u),
          name: c.name ?? c.id,
        }),
        value: formatSI(Math.abs(u), "V"),
        highlight: { component: c.id },
      });
    }
  }
  return rows;
}

/** What the values shown without "Afficher toutes les valeurs" are about (#378). */
export interface ValueFocus {
  /** Hovered or selected components: their current, voltage and node voltages are shown. */
  components: ReadonlySet<string>;
  /** Hovered wire or pin: the voltage of its node is shown. */
  node?: NodeItem | null;
}

/**
 * The values of an operating point that concern `focus` only, for a schematic whose values are
 * hidden: for each component, its current arrow, the voltage across it (V_CE / V_DS and V_BE /
 * V_GS for a transistor) and the voltage of the node of each of its pins; for a hovered wire or
 * pin, the voltage of its node. Nothing for a result that is not an operating point.
 */
export function focusedValues(
  doc: EditorDoc,
  result: SimulationResult,
  nets: Record<string, string[]>,
  focus: ValueFocus,
): { arrows: ValueArrow[]; labels: OperatingPointLabel[] } {
  if (result.analysis !== "op") return { arrows: [], labels: [] };
  const index = nodeIndex(doc);
  const nodes = new Set<ReturnType<typeof index>>();
  for (const id of focus.components) {
    const c = doc.components.find((x) => x.id === id);
    if (!c) continue;
    for (const pin of getDef(c.type).pins) nodes.add(index({ comp: c.id, pin: pin.name }));
  }
  if (focus.node) nodes.add(index(focus.node));
  nodes.delete(null);
  const labels = operatingPointLabels(doc, result, nets).filter((label) => {
    const net = label.key.slice(2);
    const item = netItem(doc, nets[net] ?? []);
    const node = item && index(item);
    return node !== null && nodes.has(node);
  });
  // The arrows keep clear of the node voltages shown and of each other (#379).
  const obstacles = valueObstacles(doc, labels);
  const owner = (key: string) => key.split(":")[1] ?? "";
  const arrows = [
    ...currentArrows(doc, result, obstacles, focus.components),
    ...voltageArrows(doc, result, nets, focus.components, obstacles, focus.components),
  ].filter((a) => focus.components.has(owner(a.key)));
  return { arrows, labels };
}
