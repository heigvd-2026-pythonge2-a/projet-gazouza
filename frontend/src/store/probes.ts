// Interactive probe (#105): with the probe tool, a click on a wire gives the voltage of its node,
// a click on a component the current through it (on a label, the voltage of its node: #524). The
// store keeps the probed traces; the results panel (src/plot/) decides how to show them.

import type { SimulationResult } from "../api/client";
import { partPath, pinPosition, type EditorDoc, type GridPoint } from "./document";
import { getDef } from "./library";
import { netItem } from "./netNames";
import { nodeIndex } from "./nodes";

/**
 * What was clicked with the probe tool (`wire` may be the id of a junction dot, see `probeFor`).
 * A component gives its current, except a label, which gives the voltage of its node (#524).
 */
export type ProbeTarget = { wire: string } | { component: string };

/**
 * One term `sign * voltage * current` of the instantaneous power absorbed by a component.
 * Ground pins have 0 V potential and are omitted.
 */
export interface PowerTerm {
  voltage: string;
  current: string;
  sign: 1 | -1;
}

/** A voltage or current probe, optionally paired as a differential probe (#167). */
export interface SignalProbe {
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

/**
 * Instantaneous power probe on a component (`Alt` + click, in watts, #535).
 * `minus` is always `undefined` so callers that narrow on `!probe.minus` stay compatible with
 * `SignalProbe` without touching `src/plot/`.
 */
export interface PowerProbe {
  /** Name of the curve ("p(R1)"). */
  trace: string;
  kind: "power";
  at: { component: string };
  componentName: string;
  /** Terms summed to obtain instantaneous absorbed power (`v·i`). */
  terms: readonly PowerTerm[];
  minus?: undefined;
}

/** A probed trace of the last simulation, and where it was clicked on the schematic. */
export type Probe = SignalProbe | PowerProbe;

/** The probe's key and the name of its curve: "v(out)", "v(a) - v(b)", or "p(R1)". */
export function probeName(probe: Probe): string {
  return probe.kind !== "power" && probe.minus
    ? `${probe.trace} - ${probe.minus.trace}`
    : probe.trace;
}

/** The raw traces a probe needs from the simulation result. */
export function probeTraces(probe: Probe): string[] {
  if (probe.kind === "power") {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const term of probe.terms) {
      if (!seen.has(term.voltage)) {
        seen.add(term.voltage);
        out.push(term.voltage);
      }
      if (!seen.has(term.current)) {
        seen.add(term.current);
        out.push(term.current);
      }
    }
    return out;
  }
  return probe.minus ? [probe.trace, probe.minus.trace] : [probe.trace];
}

/**
 * Formats a `PowerProbe` into a human- and expression-bar-readable arithmetic formula in watts
 * (e.g. `"(v(in) - v(out)) * i(R1)"`, `"v(out) * i(C1)"`, or `"v(vc) * i(Q1:C) + v(vb) * i(Q1:B)"`).
 */
export function powerExpression(probe: PowerProbe): string {
  const { terms } = probe;
  if (terms.length === 0) return "0";
  const firstCurrent = terms[0]!.current;
  if (terms.every((t) => t.current === firstCurrent)) {
    if (terms.length === 1) {
      const only = terms[0]!;
      return only.sign === 1
        ? `${only.voltage} * ${firstCurrent}`
        : `-${only.voltage} * ${firstCurrent}`;
    }
    if (terms.length === 2) {
      const pos = terms.find((t) => t.sign === 1);
      const neg = terms.find((t) => t.sign === -1);
      if (pos && neg) return `(${pos.voltage} - ${neg.voltage}) * ${firstCurrent}`;
    }
  }
  return terms
    .map((t, index) => {
      const prod = `${t.voltage} * ${t.current}`;
      if (index === 0) return t.sign === -1 ? `-${prod}` : prod;
      return t.sign === -1 ? `- ${prod}` : `+ ${prod}`;
    })
    .join(" ");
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
export const PROBE_POWER_ANALYSIS =
  "La sonde de puissance n'est possible qu'en transitoire et en balayage DC.";
export const PROBE_POWER_COMPONENT = "Alt + clic sur un composant pour mesurer sa puissance.";
export const PROBE_POWER_GROUND =
  "Toutes les broches de ce composant sont à la masse : sa puissance vaut toujours 0 W.";

/** The probe for a click on `target`, or why there is none (in French, for the status bar). */
export function probeFor(
  simulation: ProbedSimulation | null,
  target: ProbeTarget,
): { probe: SignalProbe } | { error: string } {
  if (!simulation) return { error: PROBE_NO_SIMULATION };
  const { result, doc, nets } = simulation;
  // The voltage of the netlist node `net`, probed on `at`.
  const voltage = (
    net: string | undefined,
    at: ProbeTarget,
  ): { probe: SignalProbe } | { error: string } => {
    if (net === undefined) return { error: PROBE_NEW_ITEM };
    if (net === "0") return { error: PROBE_GROUND };
    const trace = (result.traces ?? []).find((t) => t.kind === "voltage" && t.net === net);
    if (!trace) return { error: PROBE_NO_TRACE };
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
  if (!component) return { error: PROBE_NEW_ITEM };
  if (component.type === "ground") return { error: PROBE_GROUND };
  if (component.type === "label") {
    // A label names a node (#524): its voltage, found through a wire of the node, or else
    // through the name of the label (a label with no wire, joined only by another label).
    const pin = getDef(component.type).pins[0];
    const node = pin ? nodeIndex(doc)({ comp: component.id, pin: pin.name }) : null;
    const viaWire = [...(node?.wires ?? [])].map(netOf).find((n) => n !== undefined);
    const name = (component.params.net ?? "").trim().toLowerCase();
    const viaName = Object.keys(nets).find((n) => n.toLowerCase() === name);
    const net = viaWire ?? viaName;
    return net === undefined ? { error: PROBE_NO_TRACE } : voltage(net, target);
  }
  // The first current of the component: the one of the whole component, before any per-pin one.
  const trace = (result.traces ?? []).find(
    (t) => t.kind === "current" && t.component_id === target.component,
  );
  if (!trace) return { error: PROBE_NO_TRACE };
  return { probe: { trace: trace.name, kind: "current", at: target } };
}

type PinVoltage = { kind: "ground" } | { kind: "trace"; name: string };

/** Resolves the voltage trace (or ground) of one pin of a component in a simulated circuit. */
function pinVoltageTrace(
  doc: EditorDoc,
  result: SimulationResult,
  nets: Record<string, string[]>,
  compId: string,
  pinName: string,
): PinVoltage | null {
  const index = nodeIndex(doc);
  const pinNode = index({ comp: compId, pin: pinName });
  if (!pinNode) return null;

  const isGroundByComponent = pinNode.pins.some(
    (p) => doc.components.find((c) => c.id === p.comp)?.type === "ground",
  );
  const groundItem = nets["0"] ? netItem(doc, nets["0"]) : null;
  if (isGroundByComponent || (groundItem !== null && index(groundItem) === pinNode)) {
    return { kind: "ground" };
  }

  const voltageTraces = (result.traces ?? []).filter((t) => t.kind === "voltage" && t.net);
  for (const trace of voltageTraces) {
    const item = netItem(doc, nets[trace.net!] ?? []);
    if (item && index(item) === pinNode) {
      return { kind: "trace", name: trace.name };
    }
  }

  // Fallback for label-only nodes without wires: match a label's net name against voltage traces.
  const labelNames = new Set(
    pinNode.pins
      .map((p) => doc.components.find((c) => c.id === p.comp))
      .filter((c) => c?.type === "label")
      .map((c) => (c?.params.net ?? "").trim().toLowerCase())
      .filter(Boolean),
  );
  if (labelNames.size > 0) {
    for (const trace of voltageTraces) {
      if (labelNames.has(trace.net!.toLowerCase())) {
        return { kind: "trace", name: trace.name };
      }
    }
  }

  return null;
}

/**
 * The instantaneous power probe (`Alt` + click) for a component, or why there is none (in French).
 * Only available in transient and DC sweep analyses, and for components whose pin voltages and
 * branch/pin currents are all present in the simulation result.
 */
export function powerProbeFor(
  simulation: ProbedSimulation | null,
  target: ProbeTarget,
): { probe: PowerProbe } | { error: string } {
  if (!simulation) return { error: PROBE_NO_SIMULATION };
  if (!("component" in target)) return { error: PROBE_POWER_COMPONENT };
  const { result, doc, nets } = simulation;
  const component = doc.components.find((c) => c.id === target.component);
  if (!component) return { error: PROBE_NEW_ITEM };
  if (component.type === "ground" || component.type === "label") {
    return { error: PROBE_POWER_COMPONENT };
  }
  if (result.analysis !== "tran" && result.analysis !== "dc") {
    return { error: PROBE_POWER_ANALYSIS };
  }

  const pins = getDef(component.type).pins;
  const traces = result.traces ?? [];
  const wholeCurrent = traces.find(
    (t) => t.kind === "current" && t.component_id === component.id && !t.pin,
  );
  const terms: PowerTerm[] = [];

  if (wholeCurrent && pins.length === 2) {
    const v0 = pinVoltageTrace(doc, result, nets, component.id, pins[0]!.name);
    const v1 = pinVoltageTrace(doc, result, nets, component.id, pins[1]!.name);
    if (!v0 || !v1) return { error: PROBE_NO_TRACE };
    if (v0.kind === "trace") terms.push({ voltage: v0.name, current: wholeCurrent.name, sign: 1 });
    if (v1.kind === "trace") terms.push({ voltage: v1.name, current: wholeCurrent.name, sign: -1 });
  } else {
    if (pins.length === 0) return { error: PROBE_NO_TRACE };
    for (const pin of pins) {
      const pinCurrent = traces.find(
        (t) => t.kind === "current" && t.component_id === component.id && t.pin === pin.name,
      );
      if (!pinCurrent) return { error: PROBE_NO_TRACE };
      const v = pinVoltageTrace(doc, result, nets, component.id, pin.name);
      if (!v) return { error: PROBE_NO_TRACE };
      if (v.kind === "trace") terms.push({ voltage: v.name, current: pinCurrent.name, sign: 1 });
    }
  }

  if (terms.length === 0) return { error: PROBE_POWER_GROUND };
  const componentName = component.name ?? component.id;
  return {
    probe: {
      trace: `p(${componentName})`,
      kind: "power",
      at: { component: component.id },
      componentName,
      terms,
    },
  };
}

/**
 * The probes after a click on `target`: every voltage/current probe that shows its trace is
 * removed if there was one (a second click, on the same wire, on another wire of the same node,
 * or on either mark of a differential probe), else the probe is added at the end.
 */
export function toggleProbe(
  probes: readonly Probe[],
  simulation: ProbedSimulation | null,
  target: ProbeTarget,
): { probes: Probe[] } | { error: string } {
  const found = probeFor(simulation, target);
  if ("error" in found) return found;
  const { probe } = found;
  const shows = (p: Probe) => p.kind !== "power" && probeTraces(p).includes(probe.trace);
  return probes.some(shows)
    ? { probes: probes.filter((p) => !shows(p)) }
    : { probes: [...probes, probe] };
}

/**
 * The probes after an `Alt` + click on `target` (#535): removes an existing power probe on that
 * component, or adds `p(name)`. Coexists independently with voltage/current probes on the same part.
 */
export function togglePowerProbe(
  probes: readonly Probe[],
  simulation: ProbedSimulation | null,
  target: ProbeTarget,
): { probes: Probe[] } | { error: string } {
  const found = powerProbeFor(simulation, target);
  if ("error" in found) return found;
  const { probe } = found;
  const same = (p: Probe) => p.kind === "power" && p.trace === probe.trace;
  return probes.some(same)
    ? { probes: probes.filter((p) => !same(p)) }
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
  plus: SignalProbe | null,
): { probes: Probe[]; plus: SignalProbe | null } | { error: string } {
  const found = probeFor(simulation, target);
  if ("error" in found) return found;
  const { probe } = found;
  const analysis = simulation?.result.analysis;
  if (analysis !== "tran" && analysis !== "dc") return { error: PROBE_DIFF_ANALYSIS };
  if (!plus) return { probes: [...probes], plus: probe };
  if (probe.trace === plus.trace) return { probes: [...probes], plus: null };
  if (probe.kind !== plus.kind) return { error: PROBE_DIFF_KIND };
  const pair: SignalProbe = { ...plus, minus: { trace: probe.trace, at: probe.at } };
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
 * functions as the click (`toggleProbe`, `pairProbe`, `togglePowerProbe`), so that they cannot
 * disagree. With `power` (`Alt` held), previews the power probe; with `plus`, previews the
 * differential probe.
 */
export function probePreview(
  probes: readonly Probe[],
  simulation: ProbedSimulation | null,
  target: ProbeTarget,
  plus: SignalProbe | null = null,
  power = false,
): ProbePreview {
  if (power) {
    const next = togglePowerProbe(probes, simulation, target);
    if ("error" in next) return { text: next.error, kind: "error" };
    const removed = probes.find((p) => !next.probes.includes(p));
    if (removed) return { text: `Alt + clic : retirer ${probeName(removed)}`, kind: "remove" };
    const added = next.probes[next.probes.length - 1] as PowerProbe;
    return {
      text: `Alt + clic : puissance dans ${added.componentName} — ${added.trace}`,
      kind: "add",
    };
  }
  if (plus) {
    const next = pairProbe(probes, simulation, target, plus);
    if ("error" in next) return { text: next.error, kind: "error" };
    if (next.plus === null && next.probes.length === probes.length)
      return { text: `Ctrl + clic : oublier le point + ${plus.trace}`, kind: "remove" };
    const removed = probes.find((p) => !next.probes.includes(p));
    if (removed) return { text: `Ctrl + clic : retirer ${probeName(removed)}`, kind: "remove" };
    const added = next.probes[next.probes.length - 1]!;
    return { text: `Ctrl + clic : ${probeName(added)}`, kind: "add" };
  }
  const next = toggleProbe(probes, simulation, target);
  if ("error" in next) return { text: next.error, kind: "error" };
  const removed = probes.filter((p) => !next.probes.includes(p));
  if (removed.length > 0)
    return { text: `Retirer ${removed.map(probeName).join(", ")}`, kind: "remove" };
  const added = next.probes[next.probes.length - 1]!;
  const trace = simulation?.result.traces?.find((t) => t.name === added.trace);
  if (added.kind === "voltage") {
    const net = trace?.net ?? null;
    return { text: `${net ? `Tension du nœud ${net}` : "Tension"} — ${added.trace}`, kind: "add" };
  }
  const id = "component" in added.at ? added.at.component : null;
  const component = simulation?.doc.components.find((c) => c.id === id);
  const name = component?.name ?? id;
  return { text: `${name ? `Courant dans ${name}` : "Courant"} — ${added.trace}`, kind: "add" };
}

/**
 * The probes still meaningful for a new result: those whose traces are all still in it (both for
 * a differential probe and a power probe, which also need a transient or a DC sweep). A result
 * without any trace (a simulation that failed) keeps them all, for the next one.
 */
export function keptProbes(probes: readonly Probe[], result: SimulationResult | null): Probe[] {
  if (!result || (result.traces ?? []).length === 0) return [...probes];
  const names = new Set((result.traces ?? []).map((t) => t.name));
  const tranOrDc = result.analysis === "tran" || result.analysis === "dc";
  return probes.filter(
    (p) =>
      (tranOrDc || (p.kind !== "power" && !p.minus)) && probeTraces(p).every((t) => names.has(t)),
  );
}

/** A mark of a probe on the schematic (#167): where to draw it, and what to write next to it. */
export interface ProbeMark {
  /** `probeName` of its probe: the name of its curve, written next to the mark. */
  name: string;
  /**
   * A flag on a wire for a voltage, a ring on the first pin of the component for a current, or a
   * diamond on the component centre for power.
   */
  kind: "voltage" | "current" | "power";
  /** Point of a differential probe (or the `+` point waiting for its pair); null for a plain one. */
  sign: "+" | "-" | null;
  at: GridPoint;
}

/**
 * Where a probe target is drawn: the middle of the longest segment of the wire, the centre of the
 * component for power, or the first pin of the component (its current flows in there). Null when
 * the item is no longer in `doc`.
 */
function targetPoint(doc: EditorDoc, target: ProbeTarget, kind: Probe["kind"]): GridPoint | null {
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
  if (!component) return null;
  if (kind === "power") return component.position;
  const pin = getDef(component.type).pins[0];
  return pin ? pinPosition(component, pin.name) : null;
}

/**
 * The marks of the probes on `doc`: one per plain/power probe, two (`+` and `-`) per differential
 * one, and the `+` point still waiting for its pair. A probe on an item deleted since has no mark.
 */
export function probeMarks(
  doc: EditorDoc,
  probes: readonly Probe[],
  plus: SignalProbe | null = null,
): ProbeMark[] {
  const marks: ProbeMark[] = [];
  const add = (name: string, kind: Probe["kind"], sign: ProbeMark["sign"], at: ProbeTarget) => {
    const point = targetPoint(doc, at, kind);
    if (point) marks.push({ name, kind, sign, at: point });
  };
  for (const p of probes) {
    const name = probeName(p);
    add(name, p.kind, p.kind !== "power" && p.minus ? "+" : null, p.at);
    if (p.kind !== "power" && p.minus) add(name, p.kind, "-", p.minus.at);
  }
  if (plus) add(plus.trace, plus.kind, "+", plus.at);
  return marks;
}
