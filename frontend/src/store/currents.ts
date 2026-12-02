// Currents to animate on the schematic, from a simulation result: the current of each component
// (given by the simulator) and of each wire (deduced with Kirchhoff's current law).

import type { SimulationResult } from "../api/client";
import { pinPosition, wirePath, type EditorDoc, type GridPoint } from "./document";
import { getDef } from "./library";
import { parseSpiceNumber } from "./simulation";

/**
 * Something current flows through, from node `from` to node `to`. A positive current flows
 * from `from` to `to`, along `path` (grid units).
 * - "component": a two-pin component, from its first pin (SPICE n+) to its second;
 * - "wire": a wire, from its `from` end to its `to` end;
 * - "link": an invisible connection by name: a ground to the ground net, a label to its net.
 */
export interface FlowEdge {
  id: string;
  kind: "component" | "wire" | "link";
  from: string;
  to: string;
  path: GridPoint[];
}

/** Wires and pins meet at grid points: a node is a grid position (or a named net). */
const nodeAt = (p: GridPoint) => `${p.x},${p.y}`;

/** The conductors of `doc` and how they are connected. */
export function flowNetwork(doc: EditorDoc): FlowEdge[] {
  const edges: FlowEdge[] = [];
  for (const c of doc.components) {
    const pins = getDef(c.type).pins;
    const [first, second] = pins;
    if (pins.length === 2 && first && second) {
      const a = pinPosition(c, first.name);
      const b = pinPosition(c, second.name);
      edges.push({ id: c.id, kind: "component", from: nodeAt(a), to: nodeAt(b), path: [a, b] });
    } else if (first && (c.type === "ground" || c.type === "label")) {
      const net = c.type === "ground" ? "0" : (c.params.net ?? "");
      const p = pinPosition(c, first.name);
      edges.push({ id: c.id, kind: "link", from: nodeAt(p), to: `net:${net}`, path: [] });
    }
  }
  for (const w of doc.wires) {
    const path = wirePath(doc, w);
    const a = path[0];
    const b = path[path.length - 1];
    if (a && b) edges.push({ id: w.id, kind: "wire", from: nodeAt(a), to: nodeAt(b), path });
  }
  return edges;
}

/** One application of Kirchhoff's current law: at `node`, `edge` is the only unknown current. */
interface FlowStep {
  edge: FlowEdge;
  node: string;
  /** Every edge that meets at `node`, `edge` included. */
  incident: readonly FlowEdge[];
}

/**
 * Order in which the currents of a network are deduced, given which components have a known
 * current. It only depends on the network, not on the values: an animation computes it once and
 * then only replays the additions with `applyFlowPlan` on every frame.
 */
export interface FlowPlan {
  /** Edges whose current is given. */
  known: readonly string[];
  /**
   * Edges set to 0 A: wires with both ends at the same point, and one edge of each loop made only
   * of wires (and links), where the split is unknown.
   */
  zero: readonly string[];
  steps: readonly FlowStep[];
}

/** Length of an edge's path, in grid units (0 for a link). */
function pathLength(e: FlowEdge): number {
  let length = 0;
  for (let i = 0; i + 1 < e.path.length; i++) {
    const a = e.path[i] as GridPoint;
    const b = e.path[i + 1] as GridPoint;
    length += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
  }
  return length;
}

/**
 * Plans the deduction of the currents of `edges` when those of `knownIds` are given. Kirchhoff's
 * current law is applied again and again at each node where a single current is unknown. In a
 * loop made only of wires (and links), the split is unknown (#258): the longest edge of each such
 * loop carries nothing, so the current goes the shortest way and stays visible from end to end.
 */
export function flowPlan(edges: readonly FlowEdge[], knownIds: ReadonlySet<string>): FlowPlan {
  const known: string[] = [];
  const zero: string[] = [];
  const solved = new Set<string>();
  for (const e of edges) {
    if (knownIds.has(e.id)) known.push(e.id);
    else if (e.from === e.to) zero.push(e.id);
    else continue;
    solved.add(e.id);
  }
  // A spanning forest of the unknown edges, shortest first: an edge closing a loop is set to 0,
  // and the forest left is solved node by node below.
  const parent = new Map<string, string>();
  const find = (n: string): string => {
    let root = n;
    while (parent.has(root)) root = parent.get(root) as string;
    return root;
  };
  const unknown = edges
    .filter((e) => !solved.has(e.id))
    .map((e, i) => ({ e, i, length: pathLength(e) }))
    .sort((a, b) => a.length - b.length || a.i - b.i);
  for (const { e } of unknown) {
    const a = find(e.from);
    const b = find(e.to);
    if (a === b) {
      zero.push(e.id);
      solved.add(e.id);
    } else {
      parent.set(a, b);
    }
  }
  const byNode = new Map<string, FlowEdge[]>();
  for (const e of edges) {
    for (const n of [e.from, e.to]) {
      const list = byNode.get(n);
      if (list) list.push(e);
      else byNode.set(n, [e]);
    }
  }
  const steps: FlowStep[] = [];
  for (let changed = true; changed;) {
    changed = false;
    for (const [node, incident] of byNode) {
      const unknown = incident.filter((e) => !solved.has(e.id));
      const e = unknown[0];
      if (!e || unknown.length > 1) continue;
      steps.push({ edge: e, node, incident });
      solved.add(e.id);
      changed = true;
    }
  }
  return { known, zero, steps };
}

/** Currents of the edges `plan` determines, from those of the components (id -> A). */
export function applyFlowPlan(
  plan: FlowPlan,
  known: ReadonlyMap<string, number>,
): Map<string, number> {
  const values = new Map<string, number>();
  for (const id of plan.known) values.set(id, known.get(id) ?? 0);
  for (const id of plan.zero) values.set(id, 0);
  for (const { edge, node, incident } of plan.steps) {
    // Current flowing into the node through the known edges.
    let inflow = 0;
    for (const k of incident) {
      if (k === edge) continue;
      const v = values.get(k.id) as number;
      if (k.to === node) inflow += v;
      if (k.from === node) inflow -= v;
    }
    // The unknown edge must take it away: out of the node if it starts there.
    values.set(edge.id, edge.from === node ? inflow : -inflow);
  }
  return values;
}

/**
 * Current of every edge that `known` (component id -> current, in A) determines (see
 * `flowPlan`). To solve the same network many times, keep the plan instead.
 */
export function solveFlows(
  edges: readonly FlowEdge[],
  known: ReadonlyMap<string, number>,
): Map<string, number> {
  return applyFlowPlan(flowPlan(edges, new Set(known.keys())), known);
}

/** Analyses whose currents can be animated: a steady state, or currents that vary with time. */
export const animatable = (r: SimulationResult): boolean =>
  r.analysis === "op" || (r.analysis === "tran" && r.axis !== null && r.axis !== undefined);

/** On-screen time of one period of a sine source, at playback speed 1 (#342). */
export const SECONDS_PER_PERIOD = 1;
/** The playback of a sine circuit is kept between these durations, however many periods. */
export const MIN_PLAYBACK_SECONDS = 2;
export const MAX_PLAYBACK_SECONDS = 30;

/**
 * Lowest frequency of the sine sources of `doc` (Hz), or null when there is none (or it cannot
 * be read): the period the animation follows.
 */
export function sineFrequency(doc: EditorDoc): number | null {
  let lowest: number | null = null;
  for (const c of doc.components) {
    if (c.type !== "voltage_source" && c.type !== "current_source") continue;
    if (c.params.waveform !== "sin") continue;
    const f = parseSpiceNumber(c.params.frequency ?? "");
    if (f !== null && Number.isFinite(f) && f > 0 && (lowest === null || f < lowest)) lowest = f;
  }
  return lowest;
}

/**
 * Real duration of the playback of a transient simulation at speed 1, in seconds (#342). With a
 * sine source, about `SECONDS_PER_PERIOD` per period of the source, so each alternation goes by at
 * the same pace whatever the frequency, between `MIN_PLAYBACK_SECONDS` and `MAX_PLAYBACK_SECONDS`.
 * Without one (pulses, a simulation of a few edges), `fallback`.
 */
export function playbackSeconds(doc: EditorDoc, [start, end]: [number, number], fallback: number) {
  const f = sineFrequency(doc);
  if (f === null || !(end > start)) return fallback;
  const periods = (end - start) * f;
  return Math.min(
    MAX_PLAYBACK_SECONDS,
    Math.max(MIN_PLAYBACK_SECONDS, periods * SECONDS_PER_PERIOD),
  );
}

/** Simulated time span of a transient result, in seconds ([0, 0] for an operating point). */
export function timeSpan(r: SimulationResult): [number, number] {
  const t = r.axis?.values ?? [];
  return [t[0] ?? 0, t[t.length - 1] ?? 0];
}

/** Current of each component (id -> A) at time `t` (linear interpolation between samples). */
export function componentCurrents(r: SimulationResult, t = 0): Map<string, number> {
  const times = r.axis?.values ?? [];
  // Index of the last sample at or before t (binary search: called on every animation frame),
  // and how far t is towards the next one.
  let i = 0;
  let hi = times.length - 1;
  while (i < hi) {
    const mid = (i + hi + 1) >> 1;
    if ((times[mid] as number) <= t) i = mid;
    else hi = mid - 1;
  }
  const t0 = times[i] ?? 0;
  const t1 = times[i + 1];
  const f = t1 !== undefined && t1 > t0 ? Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : 0;
  const out = new Map<string, number>();
  for (const trace of r.traces ?? []) {
    if (trace.kind !== "current" || !trace.component_id) continue;
    const a = trace.values[i] ?? 0;
    const b = trace.values[i + 1] ?? a;
    out.set(trace.component_id, a + (b - a) * f);
  }
  return out;
}

/** Largest current magnitude of the result, over all components and times (A). */
export function maxCurrent(r: SimulationResult): number {
  let max = 0;
  for (const trace of r.traces ?? []) {
    if (trace.kind !== "current") continue;
    for (const v of trace.values) max = Math.max(max, Math.abs(v));
  }
  return max;
}

/** Speed of the dots for the largest current of the simulation, in grid units per second. */
export const MAX_DOT_SPEED = 4;
/** Slowest speed of a dot of an operating point, so that a small current stays visible. */
export const MIN_DOT_SPEED = 0.4;
/** Below this fraction of the largest current, a current counts as zero. */
export const ZERO_CURRENT_FRACTION = 1e-3;

/** At most this many samples are read to find the largest current of each conductor. */
const PEAK_SAMPLES = 2000;

/**
 * Largest current magnitude of every conductor of `plan` over a transient result (edge id -> A),
 * read on its samples (at most `PEAK_SAMPLES` of them, evenly spread).
 */
export function peakFlows(plan: FlowPlan, r: SimulationResult): Map<string, number> {
  const times = r.axis?.values ?? [];
  const stride = Math.max(1, Math.ceil(times.length / PEAK_SAMPLES));
  const peaks = new Map<string, number>();
  for (let k = 0; k < times.length; k += stride) {
    for (const [id, v] of applyFlowPlan(plan, componentCurrents(r, times[k] as number))) {
      peaks.set(id, Math.max(peaks.get(id) ?? 0, Math.abs(v)));
    }
  }
  return peaks;
}

/**
 * Speed of the dots of a conductor carrying `current` (grid units per second), or null when it
 * shows no dots. `imax` is the largest current of the simulation.
 * - Operating point: no dots for a zero current; otherwise at least `MIN_DOT_SPEED`.
 * - Transient (#341): the speed follows the current down to zero, so the dots slow down and stop
 *   when it vanishes (a diode that blocks) instead of disappearing. A conductor keeps its dots as
 *   long as it carries a current at some time of the simulation (`peak`, see `peakFlows`).
 */
export function dotSpeed(
  current: number | undefined,
  imax: number,
  transient: boolean,
  peak = 0,
): number | null {
  if (current === undefined || imax === 0) return null;
  const zero = imax * ZERO_CURRENT_FRACTION;
  const magnitude = Math.abs(current);
  if (transient) return peak < zero ? null : (MAX_DOT_SPEED * magnitude) / imax;
  if (magnitude < zero) return null;
  return Math.max(MIN_DOT_SPEED, (MAX_DOT_SPEED * magnitude) / imax);
}
