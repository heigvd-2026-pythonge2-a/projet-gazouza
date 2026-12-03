// Tidying of a schematic imported from LTspice (#470).
//
// The backend keeps where LTspice puts the components, but not the path of its wires: each net
// comes as wires from pin to pin, or from each pin to one junction put on the first pin of the
// net. The symbols of Psice are not the size of LTspice's, so those straight lines often cross a
// symbol (a capacitor, the body of an op-amp), run over the wire of another net, or leave a node
// label in the middle of a line, where its flag has no room.
//
// A net drawn like that is drawn again, as by hand: a tree of wires grown from one pin, each
// other pin joining the nearest point of the tree by a route around the symbols, leaving its pin
// outwards and crossing the other nets only at right angles. A node label in the middle of its
// net is first lifted aside, at the end of a short wire. The other nets are left as they are.
// The pins of each net stay the same: if they did not, the imported document is kept as it was.

import {
  componentsOverlap,
  docIds,
  componentBox,
  nextIndexed,
  normalizeContacts,
  outward,
  samePoint,
  simplifyPath,
  splitWire,
  pinPosition,
  type EditorDoc,
  type EditorWire,
  type GridPoint,
  type PlacedComponent,
  type WireEnd,
} from "./document";
import { getDef } from "./library";
import { Heap, obstacles } from "./routing";
import { endKey, pinKey, wireGroups } from "./wireGroups";

const key = (p: GridPoint) => `${p.x},${p.y}`;
const add = (p: GridPoint, d: GridPoint): GridPoint => ({ x: p.x + d.x, y: p.y + d.y });

/** Extra cost of a bend, in grid steps. */
const BEND_COST = 3;
/** Extra cost of leaving a pin, or reaching one, from the side of its component. */
const SIDE_COST = 6;
/** Extra cost of joining a pin that already has a wire, rather than the middle of a wire. */
const PIN_TARGET_COST = 2;
/** Free space kept around the pins of a net, where its routes may go. */
const MARGIN = 6;
/** Above this many explored states, a route is given up (the net is then left as it was). */
const MAX_EXPANSIONS = 50_000;
/** How far a node label is lifted aside from the line it sits on, in grid steps. */
const LIFT = 2;

const DIRS: readonly GridPoint[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];

/** A pin of a net, where it is and the way a wire leaves it. */
interface Terminal {
  comp: string;
  pin: string;
  at: GridPoint;
  out: GridPoint | null;
  label: boolean;
}

/** Ids of the wires of each net (connected by wires and junctions), and its pins. */
interface Net {
  wires: Set<string>;
  junctions: Set<string>;
  pins: { comp: string; pin: string }[];
}

/** The nets of `doc`: what wires and junctions connect, with at least two pins. */
function netsOf(doc: EditorDoc): Net[] {
  const groups = wireGroups(doc.wires);
  const byRoot = new Map<string, Net>();
  const netOf = (k: string) => {
    const root = groups.find(k);
    let net = byRoot.get(root);
    if (!net) byRoot.set(root, (net = { wires: new Set(), junctions: new Set(), pins: [] }));
    return net;
  };
  for (const w of doc.wires) {
    const net = netOf(endKey(w.from, w.id, "from"));
    net.wires.add(w.id);
    for (const end of [w.from, w.to]) if ("junction" in end) net.junctions.add(end.junction);
  }
  const wired = new Set(
    doc.wires.flatMap((w) =>
      [w.from, w.to].flatMap((e) => ("comp" in e ? [pinKey(e.comp, e.pin)] : [])),
    ),
  );
  for (const c of doc.components) {
    for (const pin of getDef(c.type).pins) {
      if (wired.has(pinKey(c.id, pin.name)))
        netOf(pinKey(c.id, pin.name)).pins.push({ comp: c.id, pin: pin.name });
    }
  }
  return [...byRoot.values()].filter((n) => n.pins.length >= 2);
}

/** Components and junctions of a document by id, built once per document. */
const indexCache = new WeakMap<
  EditorDoc,
  { comps: Map<string, PlacedComponent>; junctions: Map<string, GridPoint> }
>();

function indexOf(doc: EditorDoc) {
  let index = indexCache.get(doc);
  if (!index) {
    index = {
      comps: new Map(doc.components.map((c) => [c.id, c])),
      junctions: new Map(doc.junctions.map((j) => [j.id, j.position])),
    };
    indexCache.set(doc, index);
  }
  return index;
}

/** Full path of a wire, like `wirePath`, without searching the lists of the document. */
function pathOf(doc: EditorDoc, w: EditorWire): GridPoint[] {
  const { comps, junctions } = indexOf(doc);
  const at = (end: WireEnd): GridPoint =>
    "comp" in end
      ? pinPosition(comps.get(end.comp) as PlacedComponent, end.pin)
      : "junction" in end
        ? (junctions.get(end.junction) as GridPoint)
        : end;
  return [at(w.from), ...w.points, at(w.to)];
}

interface Area {
  min: GridPoint;
  max: GridPoint;
}

const boxCache = new WeakMap<PlacedComponent, Area>();
const boxOf = (c: PlacedComponent): Area => {
  const cached = boxCache.get(c);
  if (cached) return cached;
  const box = componentBox(c);
  boxCache.set(c, box);
  return box;
};

const meets = (a: Area, b: Area) =>
  a.min.x <= b.max.x && b.min.x <= a.max.x && a.min.y <= b.max.y && b.min.y <= a.max.y;

/**
 * The part of `doc` around `area`: the components and the wires that reach into it (and the
 * components and junctions those wires are attached to). Enough to route inside the area.
 */
function nearby(doc: EditorDoc, area: Area): EditorDoc {
  const wires = doc.wires.filter((w) => {
    const path = pathOf(doc, w);
    const xs = path.map((p) => p.x);
    const ys = path.map((p) => p.y);
    const box = {
      min: { x: Math.min(...xs), y: Math.min(...ys) },
      max: { x: Math.max(...xs), y: Math.max(...ys) },
    };
    return meets(box, area);
  });
  const attached = new Set(
    wires.flatMap((w) => [w.from, w.to].flatMap((e) => ("comp" in e ? [e.comp] : []))),
  );
  return {
    ...doc,
    components: doc.components.filter((c) => attached.has(c.id) || meets(boxOf(c), area)),
    wires,
  };
}

const blockedCache = new WeakMap<EditorDoc, Set<string>>();

/**
 * Grid points a wire may not go through (see `obstacles`), except the flags of the node labels:
 * a flag turns away from its wire by itself (`orientLabels`), only the pin of a label counts.
 */
function blockedPoints(doc: EditorDoc): Set<string> {
  const cached = blockedCache.get(doc);
  if (cached) return cached;
  const labels = doc.components.filter((c) => c.type === "label");
  const blocked = new Set(
    obstacles({ ...doc, components: doc.components.filter((c) => c.type !== "label") }),
  );
  for (const label of labels) blocked.add(key(label.position));
  blockedCache.set(doc, blocked);
  return blocked;
}

/** Every grid point of a wire's path, with the way the wire goes through it: "h", "v" or "n". */
function pathPoints(path: readonly GridPoint[]): Map<string, "h" | "v" | "n"> {
  const out = new Map<string, "h" | "v" | "n">();
  const mark = (p: GridPoint, kind: "h" | "v" | "n") => {
    const k = key(p);
    const had = out.get(k);
    out.set(k, had === undefined || had === kind ? kind : "n");
  };
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i] as GridPoint;
    const b = path[i + 1] as GridPoint;
    const d = { x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) };
    if (d.x !== 0 && d.y !== 0) return new Map(); // not orthogonal: straightened later
    const kind = d.y === 0 ? "h" : "v";
    for (let p = add(a, d); !samePoint(p, b); p = add(p, d)) mark(p, kind);
  }
  // Ends and bends are nodes: nothing else may go through them.
  for (const p of path) out.set(key(p), "n");
  return out;
}

/** Where the wires of `ids` lie, merged: a point crossed both ways, or an end, is a node. */
function occupancy(doc: EditorDoc, ids: (id: string) => boolean): Map<string, "h" | "v" | "n"> {
  const out = new Map<string, "h" | "v" | "n">();
  for (const w of doc.wires) {
    if (!ids(w.id)) continue;
    for (const [k, kind] of pathPoints(simplifyPath(pathOf(doc, w)))) {
      const had = out.get(k);
      out.set(k, had === undefined || had === kind ? kind : "n");
    }
  }
  return out;
}

/** True if a wire of `net` crosses a symbol, or runs on another net's wire or node. */
function isTangled(
  doc: EditorDoc,
  net: Net,
  others: (k: string) => "h" | "v" | "n" | undefined,
): boolean {
  const blocked = blockedPoints(doc);
  for (const w of doc.wires) {
    if (!net.wires.has(w.id)) continue;
    const path = simplifyPath(pathOf(doc, w));
    const points = pathPoints(path);
    if (points.size === 0) return true;
    const ends = [path[0], path[path.length - 1]].map((p) => key(p as GridPoint));
    for (const [k, kind] of points) {
      if (!ends.includes(k) && blocked.has(k)) return true;
      const other = others(k);
      if (other !== undefined && (other === "n" || kind === "n" || other === kind)) return true;
    }
  }
  return false;
}

/** The pins of a net, with the way out of each one. */
function terminals(doc: EditorDoc, net: Net): Terminal[] {
  return net.pins.map(({ comp, pin }) => {
    const end: WireEnd = { comp, pin };
    const c = indexOf(doc).comps.get(comp) as PlacedComponent;
    return {
      comp,
      pin,
      at: pinPosition(c, pin),
      out: outward(doc, end),
      label: c.type === "label",
    };
  });
}

/**
 * A node label sitting in the line of its net (pins of the net on both sides, on about the same
 * row or column) is moved aside by `LIFT` steps, where nothing is, so that it hangs at the end of
 * a short wire. Returns the new position, or null to leave it.
 */
function liftedLabel(
  doc: EditorDoc,
  label: PlacedComponent,
  others: readonly Terminal[],
  taken: Map<string, "h" | "v" | "n">,
): GridPoint | null {
  const p = label.position;
  const near = (a: number, b: number) => Math.abs(a - b) <= 1;
  const row = others.filter((t) => near(t.at.y, p.y));
  const column = others.filter((t) => near(t.at.x, p.x));
  const inRow = row.some((t) => t.at.x < p.x) && row.some((t) => t.at.x > p.x);
  const inColumn = column.some((t) => t.at.y < p.y) && column.some((t) => t.at.y > p.y);
  const steps: GridPoint[] = inRow
    ? [
        { x: 0, y: -LIFT },
        { x: 0, y: LIFT },
      ]
    : inColumn
      ? [
          { x: LIFT, y: 0 },
          { x: -LIFT, y: 0 },
        ]
      : [];
  const blocked = blockedPoints(doc);
  for (const step of steps) {
    const q = add(p, step);
    const moved = { ...label, position: q };
    const free =
      !blocked.has(key(q)) &&
      !taken.has(key(q)) &&
      !doc.components.some((c) => c.id !== label.id && componentsOverlap(moved, c));
    if (free) return q;
  }
  return null;
}

/**
 * The part of the segment from `a` to `b` inside `box` (edges included), or null if it misses it
 * (Liang-Barsky clipping).
 */
function clipToBox(a: GridPoint, b: GridPoint, box: Area): [GridPoint, GridPoint] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const sides: [number, number][] = [
    [-dx, a.x - box.min.x],
    [dx, box.max.x - a.x],
    [-dy, a.y - box.min.y],
    [dy, box.max.y - a.y],
  ];
  for (const [p, q] of sides) {
    if (p === 0) {
      if (q < 0) return null;
    } else if (p < 0) t0 = Math.max(t0, q / p);
    else t1 = Math.min(t1, q / p);
  }
  if (t0 > t1) return null;
  const at = (t: number) => ({ x: a.x + t * dx, y: a.y + t * dy });
  return [at(t0), at(t1)];
}

/**
 * True if the symbol of `c` covers a wire of `doc` anywhere but at one of its pins: a wire drawn
 * under the triangle of a ground, for instance, which would look connected to it. Every segment
 * counts, the diagonal ones of an import included.
 */
function symbolCoversWire(doc: EditorDoc, c: PlacedComponent): boolean {
  const box = boxOf(c);
  const pins = getDef(c.type).pins.map((pin) => pinPosition(c, pin.name));
  return doc.wires.some((w) => {
    const path = pathOf(doc, w);
    for (let i = 0; i + 1 < path.length; i++) {
      const part = clipToBox(path[i] as GridPoint, path[i + 1] as GridPoint, box);
      if (!part) continue;
      const [from, to] = part;
      if (!(samePoint(from, to) && pins.some((p) => samePoint(p, from)))) return true;
    }
    return false;
  });
}

/**
 * New place of the ground of a net that joins a ground to one other pin: just under the way out
 * of that pin (one step out, then down), as one would draw it. Null to leave the ground where it
 * is: another net, a pin leaving upwards, or no free place there (for its pin and its symbol).
 */
function groundUnderPin(
  doc: EditorDoc,
  pins: readonly Terminal[],
  taken: Map<string, "h" | "v" | "n">,
): { id: string; at: GridPoint } | null {
  if (pins.length !== 2) return null;
  const isGround = (t: Terminal) => doc.components.find((c) => c.id === t.comp)?.type === "ground";
  const ground = pins.find(isGround);
  const pin = pins.find((t) => !isGround(t));
  if (!ground || !pin?.out || pin.out.y < 0) return null;
  const under = pin.out.y > 0 ? pin.at : add(pin.at, pin.out);
  const component = doc.components.find((c) => c.id === ground.comp) as PlacedComponent;
  const blocked = blockedPoints(doc);
  for (const drop of [2, 3]) {
    const at = { x: under.x, y: under.y + drop };
    if (samePoint(at, component.position)) return null;
    const moved = { ...component, position: at };
    const free =
      !blocked.has(key(at)) &&
      !taken.has(key(at)) &&
      !symbolCoversWire(doc, moved) &&
      !doc.components.some((c) => c.id !== component.id && componentsOverlap(moved, c));
    if (free) return { id: component.id, at };
  }
  return null;
}

/** What a route may end on: a pin of the tree, or a point of one of its wires. */
type Target =
  | { kind: "pin"; comp: string; pin: string; out: GridPoint | null; wired: boolean }
  | { kind: "wire"; wire: string };

/**
 * Cheapest route from `start` (leaving it towards `out`) to one of `targets`, on the free grid
 * points: not through a symbol or a pin, crossing the wires of `others` only straight across,
 * never through their ends or bends. Bends cost `BEND_COST`. Returns the full path, or null.
 */
function route(
  start: GridPoint,
  out: GridPoint | null,
  targets: ReadonlyMap<string, Target>,
  blocked: ReadonlySet<string>,
  others: ReadonlyMap<string, "h" | "v" | "n">,
  area: { min: GridPoint; max: GridPoint },
): GridPoint[] | null {
  interface State {
    p: GridPoint;
    dir: number;
    cost: number;
    prev: State | null;
  }
  const best = new Map<string, number>();
  const heap = new Heap<State>();
  heap.push(0, { p: start, dir: -1, cost: 0, prev: null });
  let expansions = 0;
  while (heap.size > 0 && expansions++ < MAX_EXPANSIONS) {
    const s = heap.pop() as State;
    if (s.dir !== -1 && targets.has(key(s.p))) {
      const path: GridPoint[] = [];
      for (let t: State | null = s; t; t = t.prev) path.push(t.p);
      return path.reverse();
    }
    if ((best.get(`${key(s.p)},${s.dir}`) ?? Infinity) < s.cost) continue;
    const crossing = s.dir !== -1 && others.has(key(s.p));
    DIRS.forEach((d, dir) => {
      if (crossing && dir !== s.dir) return; // straight across another net's wire
      const p = add(s.p, d);
      if (p.x < area.min.x || p.x > area.max.x || p.y < area.min.y || p.y > area.max.y) return;
      const k = key(p);
      let cost = s.cost + 1 + (s.dir !== -1 && s.dir !== dir ? BEND_COST : 0);
      if (s.dir === -1 && out && (d.x !== out.x || d.y !== out.y)) cost += SIDE_COST;
      const target = targets.get(k);
      if (target) {
        if (others.has(k)) return;
        if (target.kind === "pin") {
          if (target.out && (d.x !== -target.out.x || d.y !== -target.out.y)) cost += SIDE_COST;
          if (target.wired) cost += PIN_TARGET_COST;
        }
      } else {
        if (blocked.has(k)) return;
        const other = others.get(k);
        if (other === "n" || (other === "h" && d.y === 0) || (other === "v" && d.x === 0)) return;
      }
      const stateKey = `${k},${dir}`;
      if ((best.get(stateKey) ?? Infinity) <= cost) return;
      best.set(stateKey, cost);
      heap.push(cost, { p, dir, cost, prev: s });
    });
  }
  return null;
}

/** The points a new route of the net may end on: its pins in the tree, and its wires. */
function treeTargets(doc: EditorDoc, wires: ReadonlySet<string>, pins: readonly Terminal[]) {
  const targets = new Map<string, Target>();
  for (const w of doc.wires) {
    if (!wires.has(w.id)) continue;
    const path = simplifyPath(pathOf(doc, w));
    for (const k of pathPoints(path).keys()) targets.set(k, { kind: "wire", wire: w.id });
  }
  for (const t of pins) {
    const wired = doc.wires.some(
      (w) =>
        wires.has(w.id) &&
        [w.from, w.to].some((e) => "comp" in e && e.comp === t.comp && e.pin === t.pin),
    );
    targets.set(key(t.at), { kind: "pin", comp: t.comp, pin: t.pin, out: t.out, wired });
  }
  return targets;
}

/** Draws again the wires of `net` in `doc` (see the top of this file). Null if it cannot. */
function redrawNet(doc: EditorDoc, net: Net): EditorDoc | null {
  let out: EditorDoc = {
    ...doc,
    wires: doc.wires.filter((w) => !net.wires.has(w.id)),
    junctions: doc.junctions.filter((j) => !net.junctions.has(j.id)),
  };
  // Search area: around the pins of the net, so that a big schematic stays quick. Only what
  // reaches into it counts.
  const pins = terminals(out, net);
  const xs = pins.map((t) => t.at.x);
  const ys = pins.map((t) => t.at.y);
  const area = {
    min: { x: Math.min(...xs) - MARGIN, y: Math.min(...ys) - MARGIN },
    max: { x: Math.max(...xs) + MARGIN, y: Math.max(...ys) + MARGIN },
  };
  let local = nearby(out, area);
  const others = occupancy(local, () => true);
  /** Moves a component (a label or a ground of the net) in the document and in its part. */
  const move = (id: string, position: GridPoint) => {
    const moved = (doc: EditorDoc): EditorDoc => ({
      ...doc,
      components: doc.components.map((c) => (c.id === id ? { ...c, position } : c)),
    });
    out = moved(out);
    local = moved(local);
  };

  // Lift the labels sitting in the line of the net.
  let all = terminals(out, net);
  for (const t of all.filter((x) => x.label)) {
    const label = indexOf(out).comps.get(t.comp) as PlacedComponent;
    const to = liftedLabel(
      local,
      label,
      all.filter((x) => x !== t),
      others,
    );
    if (to) move(label.id, to);
  }
  // A ground on a single pin goes just under the way out of that pin.
  const ground = groundUnderPin(local, all, others);
  if (ground) move(ground.id, ground.at);
  all = terminals(out, net);

  // Grow the tree: the two closest pins first, then the pin closest to the tree; labels last.
  const blocked = blockedPoints(local);
  const distance = (a: GridPoint, b: GridPoint) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  const parts = all.filter((t) => !t.label);
  const seeds = parts.length > 0 ? parts : all;
  let first = seeds[0] as Terminal;
  let closest = Infinity;
  for (const a of seeds)
    for (const b of seeds)
      if (a !== b && distance(a.at, b.at) < closest) {
        closest = distance(a.at, b.at);
        first = a;
      }
  const inTree: Terminal[] = [first];
  const wires = new Set<string>();
  const left = all.filter((t) => t !== first);
  while (left.length > 0) {
    const pool = left.some((t) => !t.label) ? left.filter((t) => !t.label) : left;
    const treePoints = [...treeTargets(out, wires, inTree).keys()].map((k) => {
      const [x, y] = k.split(",").map(Number) as [number, number];
      return { x, y };
    });
    const near = (t: Terminal) => Math.min(...treePoints.map((p) => distance(p, t.at)));
    const next = pool.reduce((a, b) => (near(b) < near(a) ? b : a));
    left.splice(left.indexOf(next), 1);

    const targets = treeTargets(out, wires, inTree);
    if (targets.has(key(next.at))) {
      // On a pin of the tree (a contact, joined by `normalizeContacts`) or on one of its wires.
      if (targets.get(key(next.at))?.kind === "wire") return null;
      inTree.push(next);
      continue;
    }
    const path = route(next.at, next.out, targets, blocked, others, area);
    if (!path) return null;
    const end = path[path.length - 1] as GridPoint;
    const target = targets.get(key(end)) as Target;
    let to: WireEnd;
    if (target.kind === "pin") {
      to = { comp: target.comp, pin: target.pin };
    } else {
      const before = new Set(out.wires.map((w) => w.id));
      const split = splitWire(out, target.wire, end);
      out = split.doc;
      for (const w of out.wires) if (!before.has(w.id)) wires.add(w.id);
      to = { junction: split.junction };
    }
    const id = nextIndexed("w", docIds(out));
    const wire: EditorWire = {
      id,
      from: { comp: next.comp, pin: next.pin },
      to,
      points: simplifyPath(path).slice(1, -1),
    };
    out = { ...out, wires: [...out.wires, wire] };
    wires.add(id);
    inTree.push(next);
  }
  return out;
}

/** Groups of pins connected by wires once contacts are joined, as a comparable text. */
function connections(doc: EditorDoc): string {
  const normalized = normalizeContacts(doc);
  const groups = wireGroups(normalized.wires);
  const byRoot = new Map<string, string[]>();
  for (const c of normalized.components) {
    for (const pin of getDef(c.type).pins) {
      const k = pinKey(c.id, pin.name);
      const root = groups.find(k);
      byRoot.set(root, [...(byRoot.get(root) ?? []), k]);
    }
  }
  return [...byRoot.values()]
    .map((g) => g.sort().join(" "))
    .sort()
    .join("\n");
}

/**
 * An imported schematic with its tangled nets drawn again (see the top of this file). Returns
 * `doc` itself when no net is tangled, or when drawing them again would change what is connected.
 */
export function tidyImportedLayout(doc: EditorDoc): EditorDoc {
  const nets = netsOf(doc);
  const all = occupancy(doc, () => true);
  // Where the wires of each net lie, once: what the other nets have at a point is read from it.
  const byPoint = new Map<string, { net: Net; kind: "h" | "v" | "n" }[]>();
  for (const net of nets) {
    for (const [k, kind] of occupancy(doc, (id) => net.wires.has(id)))
      byPoint.set(k, [...(byPoint.get(k) ?? []), { net, kind }]);
  }
  const tangled = nets.filter((net) => {
    const others = (k: string) => {
      const kinds = (byPoint.get(k) ?? []).filter((o) => o.net !== net).map((o) => o.kind);
      if (kinds.length === 0) return undefined;
      return kinds.every((kind) => kind === kinds[0]) ? kinds[0] : "n";
    };
    const labelInLine = terminals(doc, net).some(
      (t) =>
        t.label &&
        liftedLabel(
          doc,
          doc.components.find((c) => c.id === t.comp) as PlacedComponent,
          terminals(doc, net).filter((x) => x.comp !== t.comp),
          all,
        ) !== null,
    );
    return labelInLine || isTangled(doc, net, others);
  });
  if (tangled.length === 0) return doc;

  // The smallest nets first: they are local, the long ones go around them.
  const size = (net: Net) => {
    const ts = terminals(doc, net);
    const xs = ts.map((t) => t.at.x);
    const ys = ts.map((t) => t.at.y);
    return Math.max(...xs) - Math.min(...xs) + (Math.max(...ys) - Math.min(...ys));
  };
  tangled.sort((a, b) => size(a) - size(b));

  let out = doc;
  for (const net of tangled) {
    // Drawing a net again changes only its own wires and junctions: the others keep their ids.
    const redrawn = redrawNet(out, net);
    if (redrawn) out = redrawn;
  }
  return connections(out) === connections(doc) ? out : doc;
}
