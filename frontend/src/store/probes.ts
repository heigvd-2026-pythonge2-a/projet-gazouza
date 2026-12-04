// Interactive probe (#105): with the probe tool, a click on a wire gives the voltage of its node,
// a click on a component the current through it (on a label, the voltage of its node: #524). The
// store keeps the probed traces; the results panel (src/plot/) decides how to show them.

import type { SimulationResult } from "../api/client";
import { t } from "../i18n";
import { partPath, pinPosition, type EditorDoc, type GridPoint } from "./document";
import { getDef } from "./library";
import { nodeIndex } from "./nodes";

/**
 * What was clicked with the probe tool (`wire` may be the id of a junction dot, see `probeFor`).
 * A component gives its current, except a label, which gives the voltage of its node (#524).
 */
export type ProbeTarget = { wire: string } | { component: string };

/** A probed trace of the last simulation, and where it was clicked on the schematic. */
export interface Probe {
  /** Name of the trace in `SimulationResult.traces` ("v(out)", "i(R1)"). */
  trace: string;
  kind: "voltage" | "current";
  /** The wire or the component clicked, for marks on the schematic (#167). */
  at: ProbeTarget;
  /**
   * Differential probe (#167, Ctrl + two clicks): the trace subtracted from `trace`, of the same
   * kind, and where it was clicked. The probe then shows `trace - minus.trace`.
   */
  minus?: { trace: string; at: ProbeTarget };
}

/** The probe's key and the name of its curve: "v(out)", or "v(a) - v(b)" for a differential one. */
export function probeName(probe: Probe): string {
  return probe.minus ? `${probe.trace} - ${probe.minus.trace}` : probe.trace;
}

/** The traces a probe needs from the result: one, or two for a differential probe. */
export function probeTraces(probe: Probe): string[] {
  return probe.minus ? [probe.trace, probe.minus.trace] : [probe.trace];
}

/** The last simulation, as kept by the store. */
interface ProbedSimulation {
  result: SimulationResult;
  /** Document the simulation was run on. */
  doc: EditorDoc;
  /** Netlist node -> its wires (`NetlistResult.nets`). */
  nets: Record<string, string[]>;
}

export const PROBE_NO_SIMULATION = "Lance d'abord une simulation pour sonder le circuit.";
export const PROBE_NEW_ITEM =
  "Cet élément n'existait pas lors de la dernière simulation : relance-la pour le sonder.";
export const PROBE_GROUND = "C'est la masse : sa tension vaut toujours 0 V.";
export const PROBE_NO_TRACE = "La simulation n'a pas de courbe pour cet élément.";
export const PROBE_DIFF_ANALYSIS =
  "La différence de deux sondes n'est possible qu'en transitoire et en balayage DC.";
export const PROBE_DIFF_KIND =
  "On ne peut soustraire que deux tensions ou deux courants : choisis le même genre de sonde.";
export const PROBE_DIFF_PLUS =
  "Premier point de la différence placé : Ctrl + clic sur le point à soustraire.";

/** The probe for a click on `target`, or why there is none (for the status bar). */
export function probeFor(
  simulation: ProbedSimulation | null,
  target: ProbeTarget,
): { probe: Probe } | { error: string } {
  if (!simulation) return { error: t("store.probe.noSimulation") };
  const { result, doc, nets } = simulation;
  // The voltage of the netlist node `net`, probed on `at`.
  const voltage = (
    net: string | undefined,
    at: ProbeTarget,
  ): { probe: Probe } | { error: string } => {
    if (net === undefined) return { error: t("store.probe.newItem") };
    if (net === "0") return { error: t("store.probe.ground") };
    const trace = (result.traces ?? []).find((tr) => tr.kind === "voltage" && tr.net === net);
    if (!trace) return { error: t("store.probe.noTrace") };
    return { probe: { trace: trace.name, kind: "voltage", at } };
  };
  const netOf = (wire: string) => Object.keys(nets).find((n) => nets[n]?.includes(wire));
  if ("wire" in target) {
    // A junction dot gives its own id (#523): probe its node through a wire that ends on it.
    const wire = doc.wires.some((w) => w.id === target.wire)
      ? target.wire
      : (doc.wires.find((w) =>
          [w.from, w.to].some((end) => "junction" in end && end.junction === target.wire),
        )?.id ?? target.wire);
    // A wire drawn since the simulation has no node yet.
    return voltage(netOf(wire), { wire });
  }
  const component = doc.components.find((c) => c.id === target.component);
  if (!component) return { error: t("store.probe.newItem") };
  if (component.type === "ground") return { error: t("store.probe.ground") };
  if (component.type === "label") {
    // A label names a node (#524): its voltage, found through a wire of the node, or else
    // through the name of the label (a label with no wire, joined only by another label).
    const pin = getDef(component.type).pins[0];
    const node = pin ? nodeIndex(doc)({ comp: component.id, pin: pin.name }) : null;
    const viaWire = [...(node?.wires ?? [])].map(netOf).find((n) => n !== undefined);
    const name = (component.params.net ?? "").trim().toLowerCase();
    const viaName = Object.keys(nets).find((n) => n.toLowerCase() === name);
    const net = viaWire ?? viaName;
    return net === undefined ? { error: t("store.probe.noTrace") } : voltage(net, target);
  }
  // The first current of the component: the one of the whole component, before any per-pin one.
  const trace = (result.traces ?? []).find(
    (tr) => tr.kind === "current" && tr.component_id === target.component,
  );
  if (!trace) return { error: t("store.probe.noTrace") };
  return { probe: { trace: trace.name, kind: "current", at: target } };
}

/**
 * The probes after a click on `target`: every probe that shows its trace is removed if there was
 * one (a second click, on the same wire, on another wire of the same node, or on either mark of a
 * differential probe), else the probe is added at the end.
 */
export function toggleProbe(
  probes: readonly Probe[],
  simulation: ProbedSimulation | null,
  target: ProbeTarget,
): { probes: Probe[] } | { error: string } {
  const found = probeFor(simulation, target);
  if ("error" in found) return found;
  const { probe } = found;
  const shows = (p: Probe) => probeTraces(p).includes(probe.trace);
  return probes.some(shows)
    ? { probes: probes.filter((p) => !shows(p)) }
    : { probes: [...probes, probe] };
}

/**
 * A Ctrl + click on `target` for a differential probe (#167). The first click gives the `+`
 * point (`plus`, kept by the tool until the second click, nothing is plotted yet); the second
 * one, on a probe of the same kind, adds `plus - target`, or removes it if it was already there.
 * A second click on the `+` point itself forgets it. Only in transient and DC sweep: an AC
 * result gives a magnitude and a phase, whose difference is not the difference of the curves.
 */
export function pairProbe(
  probes: readonly Probe[],
  simulation: ProbedSimulation | null,
  target: ProbeTarget,
  plus: Probe | null,
): { probes: Probe[]; plus: Probe | null } | { error: string } {
  const found = probeFor(simulation, target);
  if ("error" in found) return found;
  const { probe } = found;
  const analysis = simulation?.result.analysis;
  if (analysis !== "tran" && analysis !== "dc") return { error: t("store.probe.diffAnalysis") };
  if (!plus) return { probes: [...probes], plus: probe };
  if (probe.trace === plus.trace) return { probes: [...probes], plus: null };
  if (probe.kind !== plus.kind) return { error: t("store.probe.diffKind") };
  const pair: Probe = { ...plus, minus: { trace: probe.trace, at: probe.at } };
  const name = probeName(pair);
  return probes.some((p) => probeName(p) === name)
    ? { probes: probes.filter((p) => probeName(p) !== name), plus: null }
    : { probes: [...probes, pair], plus: null };
}

/** What a click would do, shown near the pointer before it (#522). */
export interface ProbePreview {
  /** In French: what would be measured, or removed, or why nothing would be. */
  text: string;
  /** `error`: the click would probe nothing (the text says why). */
  kind: "add" | "remove" | "error";
}

/**
 * The preview of a click on `target` with the probe tool (#522), worked out by the same
 * functions as the click (`toggleProbe`, `pairProbe`), so that they cannot disagree. With a `+`
 * point waiting for its pair (`plus`), it is the difference a Ctrl + click would give.
 */
export function probePreview(
  probes: readonly Probe[],
  simulation: ProbedSimulation | null,
  target: ProbeTarget,
  plus: Probe | null = null,
): ProbePreview {
  if (plus) {
    const next = pairProbe(probes, simulation, target, plus);
    if ("error" in next) return { text: next.error, kind: "error" };
    if (next.plus === null && next.probes.length === probes.length)
      return {
        text: t("store.probe.preview.forgetPlus", { trace: plus.trace }),
        kind: "remove",
      };
    const removed = probes.find((p) => !next.probes.includes(p));
    if (removed)
      return {
        text: t("store.probe.preview.diffRemove", { name: probeName(removed) }),
        kind: "remove",
      };
    const added = next.probes[next.probes.length - 1]!;
    return { text: t("store.probe.preview.diffAdd", { name: probeName(added) }), kind: "add" };
  }
  const next = toggleProbe(probes, simulation, target);
  if ("error" in next) return { text: next.error, kind: "error" };
  const removed = probes.filter((p) => !next.probes.includes(p));
  if (removed.length > 0)
    return {
      text: t("store.probe.preview.remove", { names: removed.map(probeName).join(", ") }),
      kind: "remove",
    };
  const added = next.probes[next.probes.length - 1]!;
  const trace = simulation?.result.traces?.find((tr) => tr.name === added.trace);
  if (added.kind === "voltage") {
    const net = trace?.net ?? null;
    return {
      text: net
        ? t("store.probe.preview.voltageNet", { net, trace: added.trace })
        : t("store.probe.preview.voltage", { trace: added.trace }),
      kind: "add",
    };
  }
  const id = "component" in added.at ? added.at.component : null;
  const component = simulation?.doc.components.find((c) => c.id === id);
  const name = component?.name ?? id;
  return {
    text: name
      ? t("store.probe.preview.currentComp", { name, trace: added.trace })
      : t("store.probe.preview.current", { trace: added.trace }),
    kind: "add",
  };
}

/**
 * The probes still meaningful for a new result: those whose traces are all still in it (both for
 * a differential probe, which also needs a transient or a DC sweep). A result without any trace
 * (a simulation that failed) keeps them all, for the next one.
 */
export function keptProbes(probes: readonly Probe[], result: SimulationResult | null): Probe[] {
  if (!result || (result.traces ?? []).length === 0) return [...probes];
  const names = new Set((result.traces ?? []).map((t) => t.name));
  const differences = result.analysis === "tran" || result.analysis === "dc";
  return probes.filter(
    (p) => (differences || !p.minus) && probeTraces(p).every((t) => names.has(t)),
  );
}

/** A mark of a probe on the schematic (#167): where to draw it, and what to write next to it. */
export interface ProbeMark {
  /** `probeName` of its probe: the name of its curve, written next to the mark. */
  name: string;
  /** A flag on a wire for a voltage, a ring on the first pin of the component for a current. */
  kind: "voltage" | "current";
  /** Point of a differential probe (or the `+` point waiting for its pair); null for a plain one. */
  sign: "+" | "-" | null;
  at: GridPoint;
}

/**
 * Where a probe target is drawn: the middle of the longest segment of the wire, or the first pin
 * of the component (its current flows in there). Null when the item is no longer in `doc`.
 */
function targetPoint(doc: EditorDoc, target: ProbeTarget): GridPoint | null {
  if ("wire" in target) {
    const wire = doc.wires.find((w) => w.id === target.wire);
    if (!wire) return null;
    const path = partPath(doc, wire);
    let best: [GridPoint, GridPoint] | null = null;
    let longest = -1;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!;
      const b = path[i]!;
      const length = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      if (length > longest) [best, longest] = [[a, b], length];
    }
    if (!best) return path[0] ?? null;
    return { x: (best[0].x + best[1].x) / 2, y: (best[0].y + best[1].y) / 2 };
  }
  const component = doc.components.find((c) => c.id === target.component);
  const pin = component && getDef(component.type).pins[0];
  return component && pin ? pinPosition(component, pin.name) : null;
}

/**
 * The marks of the probes on `doc`: one per plain probe, two (`+` and `-`) per differential one,
 * and the `+` point still waiting for its pair. A probe on an item deleted since has no mark.
 */
export function probeMarks(
  doc: EditorDoc,
  probes: readonly Probe[],
  plus: Probe | null = null,
): ProbeMark[] {
  const marks: ProbeMark[] = [];
  const add = (name: string, kind: Probe["kind"], sign: ProbeMark["sign"], at: ProbeTarget) => {
    const point = targetPoint(doc, at);
    if (point) marks.push({ name, kind, sign, at: point });
  };
  for (const p of probes) {
    const name = probeName(p);
    add(name, p.kind, p.minus ? "+" : null, p.at);
    if (p.minus) add(name, p.kind, "-", p.minus.at);
  }
  if (plus) add(plus.trace, plus.kind, "+", plus.at);
  return marks;
}
