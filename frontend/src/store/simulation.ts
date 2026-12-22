// What the editor sends to the backend to simulate (the contract's `SimulationRequest`), and what
// it shows of the answer on the schematic.

import type {
  Schematic,
  SimulationProgress,
  SimulationRequest,
  SimulationResult,
} from "../api/client";
import { numberLocale, t, useLocaleStore, type MessageKey } from "../i18n";
import {
  normalizeContacts,
  partPath,
  pinPosition,
  type EditorDoc,
  type GridPoint,
} from "./document";
import { describeNet, describeNode, netItem } from "./netNames";
import { circuitNodes, type NodeItem } from "./nodes";
import { SPICE_VALUE_RE } from "./parameters";
import { valueProblem, type ValueProblem } from "./values";

/**
 * The editor document in the contract format (`Schematic`, docs/format-schema.md), with what
 * touches connected (`normalizeContacts`): the backend only follows the wires.
 */
export function toSchematic(doc: EditorDoc): Schematic {
  const copy = structuredClone(normalizeContacts(doc));
  return {
    version: 2,
    components: copy.components,
    junctions: copy.junctions,
    wires: copy.wires.map((w) => ({ id: w.id, from: w.from, to: w.to, points: w.points })),
    ...(copy.parameters.length > 0 ? { parameters: copy.parameters } : {}),
  };
}

// --- Analysis chosen by the user ----------------------------------------------------------------

/** Analyses offered by the Simulate button (#100, #222, #609, #610). */
export type AnalysisKind = "op" | "tran" | "ac" | "dc" | "tf" | "noise";

/** A component pin identifying a node for `.tf` / `.noise` (`PinTarget` in the contract). */
export interface PinRef {
  comp: string;
  pin: string;
}

/** The analysis as set in the toolbar: values as typed, with SPICE suffixes. */
export interface AnalysisSettings {
  kind: AnalysisKind;
  /** Transient: end of the simulation, in seconds ("10m"). */
  stopTime: string;
  /**
   * Transient, advanced: start of the recording, in seconds (#654). The simulation still starts
   * at 0, only the end (startTime to stopTime) is kept. Empty: from 0, not sent.
   */
  startTime: string;
  /**
   * Transient: number of time points, at least (#334), in the recorded part; the step is
   * (stopTime - startTime) / tranPoints. Empty: not sent, the backend takes `DEFAULT_TRAN_POINTS`.
   */
  tranPoints: string;
  /** Transient, advanced: largest time step, in seconds; empty for automatic. */
  maxStep: string;
  /** AC: id of the input source; empty or gone: the first source of the schematic. */
  acSource: string;
  /** AC: first and last frequency, in hertz ("10", "100k"). */
  acStart: string;
  acStop: string;
  /** AC: number of points per decade. */
  acPoints: string;
  /** DC sweep: id of the swept source; empty or gone: the first source of the schematic. */
  dcSource: string;
  /** DC sweep: first and last value, and step, in volts or amperes. */
  dcStart: string;
  dcStop: string;
  dcStep: string;
  /** Transfer function (.tf): id of the input source; empty or gone: the first source. */
  tfSource: string;
  /** Transfer function (.tf): whether the output is a node voltage or a voltage source current. */
  tfOutputKind: "voltage" | "current";
  /** Transfer function (.tf): pin on the output node when `tfOutputKind === "voltage"`. */
  tfOutputPin: PinRef | null;
  /** Transfer function (.tf): optional pin on the reference node (null: ground). */
  tfRefPin: PinRef | null;
  /** Transfer function (.tf): voltage source id when `tfOutputKind === "current"`. */
  tfOutputSource: string;
  /** Noise (.noise): id of the input source; empty or gone: the first source. */
  noiseSource: string;
  /** Noise (.noise): pin on the output node. */
  noiseOutputPin: PinRef | null;
  /** Noise (.noise): optional pin on the reference node (null: ground). */
  noiseRefPin: PinRef | null;
  /** Noise (.noise): first and last frequency, in hertz ("10", "100k"). */
  noiseStart: string;
  noiseStop: string;
  /** Noise (.noise): number of points per decade. */
  noisePoints: string;
}

type DcRange = Pick<AnalysisSettings, "dcStart" | "dcStop" | "dcStep">;

/** Default range of a DC sweep, by unit of the swept source: 0 to 5 V, or 0 to 10 mA. */
export const DC_DEFAULTS: Record<"V" | "A", DcRange> = {
  V: { dcStart: "0", dcStop: "5", dcStep: "100m" },
  A: { dcStart: "0", dcStop: "10m", dcStep: "100u" },
};

/**
 * The DC range to set when the swept source is in `unit`: the default of that unit if the range
 * is still the default of the other one (5 A would be far too much for a current source), else
 * nothing, so that a range typed by the user is kept.
 */
export function dcRangeFor(s: DcRange, unit: "V" | "A"): Partial<DcRange> {
  const other = DC_DEFAULTS[unit === "V" ? "A" : "V"];
  const untouched =
    s.dcStart === other.dcStart && s.dcStop === other.dcStop && s.dcStep === other.dcStep;
  return untouched ? { ...DC_DEFAULTS[unit] } : {};
}

/** Points of a transient analysis when none are typed: what ngspice took before #334. */
export const DEFAULT_TRAN_POINTS = 1000;

export const DEFAULT_ANALYSIS: AnalysisSettings = {
  kind: "op",
  stopTime: "10m",
  startTime: "",
  tranPoints: "",
  maxStep: "",
  acSource: "",
  acStart: "10",
  acStop: "100k",
  acPoints: "20",
  dcSource: "",
  ...DC_DEFAULTS.V,
  tfSource: "",
  tfOutputKind: "voltage",
  tfOutputPin: null,
  tfRefPin: null,
  tfOutputSource: "",
  noiseSource: "",
  noiseOutputPin: null,
  noiseRefPin: null,
  noiseStart: "10",
  noiseStop: "100k",
  noisePoints: "20",
};

/** Component types that `.ac` can excite and `.dc` can sweep. */
const SOURCE_TYPES: Record<string, "V" | "A"> = { voltage_source: "V", current_source: "A" };

/** A source of the schematic, as offered for `.ac` and `.dc`. */
export interface AnalysisSource {
  id: string;
  name: string;
  /** Unit of its value: "V" for a voltage source, "A" for a current source. */
  unit: "V" | "A";
}

/** The independent sources of the document, in drawing order. */
export function analysisSources(doc: EditorDoc): AnalysisSource[] {
  return doc.components.flatMap((c) => {
    const unit = SOURCE_TYPES[c.type];
    return unit ? [{ id: c.id, name: c.name ?? c.id, unit }] : [];
  });
}

/** The source chosen for `.ac`, `.dc`, `.tf`, or `.noise`: the one set if it still exists, else the first one. */
export function chosenSource(sources: AnalysisSource[], id: string): AnalysisSource | undefined {
  return sources.find((s) => s.id === id) ?? sources[0];
}

/** A non-ground electrical node of the schematic, selectable as output or reference. */
export interface AnalysisNode {
  /** Representative pin of this node, preferring a non-label component. */
  pin: PinRef;
  /** Stable `<select>` option value (`"${pin.comp}:${pin.pin}"`). */
  key: string;
  /** Readable name (`describeNode`), disambiguated if two nodes share the same name. */
  name: string;
  /** All pins on this node (used to match any pin on the same node, e.g. from fixtures). */
  pins: readonly PinRef[];
  /** True if this node has a named `label` component. */
  labelled: boolean;
  /**
   * True if a label on this node has `direction === "output"` or an output-like name (`out`,
   * `Vout`, `v_out2`, `output`, `sortie`, but not `outil` or `outer`).
   */
  outputHint: boolean;
}

/** An output-like node name: `out`, `vout` or `sortie`, not followed by a letter. */
const OUTPUT_LABEL_NAME = /^(v?_?out(put)?|sortie)(?!\p{L})/iu;

/**
 * Non-ground electrical nodes of `doc` with readable names, labelled nodes first and sorted
 * naturally. Duplicate node names are disambiguated by their representative pin.
 */
export function analysisNodes(doc: EditorDoc): AnalysisNode[] {
  const compById = new Map(doc.components.map((c) => [c.id, c]));
  const rawEntries: {
    pin: PinRef;
    rawName: string;
    pins: readonly PinRef[];
    labelled: boolean;
    outputHint: boolean;
  }[] = [];

  for (const node of circuitNodes(doc)) {
    if (node.pins.length === 0) continue;
    if (node.pins.some((p) => compById.get(p.comp)?.type === "ground")) continue;
    const rawName = describeNode(doc, node);
    if (rawName === null) continue;
    const pin = node.pins.find((p) => compById.get(p.comp)?.type !== "label") ?? node.pins[0];
    if (!pin) continue;
    const labels = node.pins.flatMap((p) => {
      const c = compById.get(p.comp);
      return c && c.type === "label" && (c.params.net ?? "").trim() !== "" ? [c] : [];
    });
    const labelled = labels.length > 0;
    const outputHint = labels.some(
      (c) => c.params.direction === "output" || OUTPUT_LABEL_NAME.test((c.params.net ?? "").trim()),
    );
    rawEntries.push({ pin, rawName, pins: node.pins, labelled, outputHint });
  }

  const nameCounts = new Map<string, number>();
  for (const entry of rawEntries) {
    nameCounts.set(entry.rawName, (nameCounts.get(entry.rawName) ?? 0) + 1);
  }

  const result: AnalysisNode[] = rawEntries.map((entry) => {
    const duplicate = (nameCounts.get(entry.rawName) ?? 0) > 1;
    const compName = compById.get(entry.pin.comp)?.name ?? entry.pin.comp;
    const name = duplicate ? `${entry.rawName} (${compName}.${entry.pin.pin})` : entry.rawName;
    return {
      pin: entry.pin,
      key: `${entry.pin.comp}:${entry.pin.pin}`,
      name,
      pins: entry.pins,
      labelled: entry.labelled,
      outputHint: entry.outputHint,
    };
  });

  const locale = useLocaleStore.getState().locale;
  result.sort((a, b) => {
    if (a.labelled !== b.labelled) return a.labelled ? -1 : 1;
    return a.name.localeCompare(b.name, locale, { numeric: true });
  });
  return result;
}

/** Finds the `AnalysisNode` that contains `pin`, or undefined if none matches. */
export function findNodeForPin(
  nodes: readonly AnalysisNode[],
  pin: PinRef | null,
): AnalysisNode | undefined {
  if (!pin) return undefined;
  return nodes.find((n) => n.pins.some((p) => p.comp === pin.comp && p.pin === pin.pin));
}

/**
 * The reference node of a `.tf` or `.noise` analysis: null for the ground, the node holding `pin`,
 * or "gone" when `pin` is on none of `nodes` (its component was deleted, or its node joined the
 * ground). A reference that is gone is not replaced by the ground without a word: the voltage
 * measured would no longer be the one the user chose.
 */
export function chosenRefNode(
  nodes: readonly AnalysisNode[],
  pin: PinRef | null,
): AnalysisNode | null | "gone" {
  if (!pin) return null;
  return findNodeForPin(nodes, pin) ?? "gone";
}

/**
 * Picks the output node: the node containing `pin` if still present, else a node hinted as an
 * output (`direction === "output"` or output-like name), else a node not touching `inputSourceId`,
 * else the first node.
 */
export function chosenOutputNode(
  nodes: readonly AnalysisNode[],
  pin: PinRef | null,
  inputSourceId?: string,
): AnalysisNode | undefined {
  const existing = findNodeForPin(nodes, pin);
  if (existing) return existing;
  const hinted = nodes.find((n) => n.outputHint);
  if (hinted) return hinted;
  if (inputSourceId) {
    const away = nodes.find((n) => !n.pins.some((p) => p.comp === inputSourceId));
    if (away) return away;
  }
  return nodes[0];
}

function resolvedPin(node: AnalysisNode, preferred: PinRef | null): PinRef {
  if (preferred && node.pins.some((p) => p.comp === preferred.comp && p.pin === preferred.pin)) {
    return preferred;
  }
  return node.pin;
}

/** Resolved output target of a `.tf` analysis, shared by the UI and `toAnalysis`. */
export type ChosenTfOutput =
  | { kind: "voltage"; node: AnalysisNode; pin: PinRef }
  | { kind: "current"; source: AnalysisSource };

/** Picks the active `.tf` output (voltage node or voltage source current), or null if none exists. */
export function chosenTfOutput(
  s: Pick<AnalysisSettings, "tfOutputKind" | "tfOutputPin" | "tfOutputSource">,
  sources: AnalysisSource[],
  nodes: readonly AnalysisNode[],
  inputSourceId?: string,
): ChosenTfOutput | null {
  if (s.tfOutputKind === "current") {
    const voltageSources = sources.filter((src) => src.unit === "V");
    const source = chosenSource(voltageSources, s.tfOutputSource);
    if (source) return { kind: "current", source };
  }
  const node = chosenOutputNode(nodes, s.tfOutputPin, inputSourceId);
  return node ? { kind: "voltage", node, pin: resolvedPin(node, s.tfOutputPin) } : null;
}

/** Power of ten of each SPICE suffix. */
const SUFFIXES: Record<string, number> = {
  f: -15,
  p: -12,
  n: -9,
  u: -6,
  m: -3,
  k: 3,
  meg: 6,
  g: 9,
  t: 12,
};

/**
 * "10m" -> 0.01, "1.5u" -> 1.5e-6, "100kHz" -> 1e5. Null if invalid. Reads what the values of the
 * components accept, as `parse_value` of `backend/app/netlist/values.py`: a unit may follow and is
 * ignored, so "5A" is 5 amperes (#766).
 */
export function parseSpiceNumber(text: string): number | null {
  const { number, suffix = "" } = SPICE_VALUE_RE.exec(text.trim())?.groups ?? {};
  if (!number) return null;
  // The suffix goes into the exponent of the text rather than in a product: "10u" is exactly 1e-5.
  const [mantissa, exponent = "0"] = number.toLowerCase().split("e");
  const power = Number(exponent) + (SUFFIXES[suffix.toLowerCase()] ?? 0);
  const value = Number(`${mantissa}e${power}`);
  return Number.isFinite(value) ? value : null;
}

/** Settings typed as SPICE values, by analysis. */
const VALUE_SETTINGS = {
  op: [],
  tran: ["stopTime", "startTime", "maxStep"],
  ac: ["acStart", "acStop"],
  dc: ["dcStart", "dcStop", "dcStep"],
  tf: [],
  noise: ["noiseStart", "noiseStop"],
} as const satisfies Record<AnalysisKind, readonly (keyof AnalysisSettings)[]>;

/** Values that may be left empty. */
const OPTIONAL_SETTINGS: readonly (keyof AnalysisSettings)[] = ["startTime", "maxStep"];

/** The number of points of the analyses that have one, a plain integer: how `toAnalysis` reads it. */
const POINTS_SETTINGS: Partial<
  Record<
    AnalysisKind,
    {
      setting: "tranPoints" | "acPoints" | "noisePoints";
      read: (text: string) => number | null | string;
    }
  >
> = {
  tran: { setting: "tranPoints", read: tranPoints },
  ac: { setting: "acPoints", read: pointsPerDecade },
  noise: { setting: "noisePoints", read: pointsPerDecade },
};

/**
 * What is wrong with the values typed for the chosen analysis, by setting, while they are typed
 * (#766): the same checks as the values of the components, "M" read as milli included, and those of
 * `toAnalysis` for a number of points. The backend gets numbers, so nothing else can warn about
 * "M". How the settings go together (a stop below the start...) is checked by `toAnalysis`.
 */
export function settingProblems(
  s: AnalysisSettings,
): Partial<Record<keyof AnalysisSettings, ValueProblem>> {
  const problems: Partial<Record<keyof AnalysisSettings, ValueProblem>> = {};
  for (const setting of VALUE_SETTINGS[s.kind]) {
    const text = s[setting] ?? "";
    if (text.trim() === "" && OPTIONAL_SETTINGS.includes(setting)) continue;
    const problem = valueProblem(text);
    if (problem) problems[setting] = problem;
  }
  const points = POINTS_SETTINGS[s.kind];
  const read = points?.read(s[points.setting] ?? "");
  if (points && typeof read === "string") {
    problems[points.setting] = { level: "error", message: read };
  }
  return problems;
}

type AnalysisOrError = { analysis: SimulationRequest["analysis"] } | { error: string };

/**
 * The analysis of the request, or the reason why the settings cannot be simulated. `sources` and
 * `nodes` are the schematic's sources (`analysisSources`) and non-ground nodes (`analysisNodes`).
 */
export function toAnalysis(
  s: AnalysisSettings,
  sources: AnalysisSource[] = [],
  nodes: AnalysisNode[] = [],
): AnalysisOrError {
  if (s.kind === "op") return { analysis: { kind: "op" } };
  if (s.kind === "ac") return toAc(s, sources);
  if (s.kind === "dc") return toDc(s, sources);
  if (s.kind === "tf") return toTf(s, sources, nodes);
  if (s.kind === "noise") return toNoise(s, sources, nodes);
  const stop = parseSpiceNumber(s.stopTime);
  if (stop === null || stop <= 0) {
    return { error: t("store.sim.tranStopInvalid") };
  }
  let start: number | null = null;
  if ((s.startTime ?? "").trim() !== "") {
    start = parseSpiceNumber(s.startTime);
    if (start === null || start < 0) return { error: t("store.sim.tranStartInvalid") };
    if (start >= stop) return { error: t("store.sim.tranStartTooLate") };
  }
  const points = tranPoints(s.tranPoints);
  if (typeof points === "string") return { error: points };
  // Empty settings are not sent: the requests of the examples stay those of the fixtures.
  const tran = {
    kind: "tran",
    stop_time: stop,
    ...(start ? { start_time: start } : {}),
    ...(points ? { points } : {}),
  } as const;
  if (s.maxStep.trim() === "") return { analysis: tran };
  const step = parseSpiceNumber(s.maxStep);
  if (step === null || step <= 0) {
    return { error: t("store.sim.tranMaxStepInvalid") };
  }
  if (step >= stop) return { error: t("store.sim.tranMaxStepTooLarge") };
  return { analysis: { ...tran, max_step: step } };
}

/** The number of points typed for `.tran`, or why it is wrong (#334). Empty: null. */
function tranPoints(text: string): number | null | string {
  if (text.trim() === "") return null;
  const points = Number(text.trim().replace(/[\s']/g, ""));
  if (!Number.isInteger(points) || points < 2) {
    return t("store.sim.tranPointsInvalid");
  }
  return points;
}

/** The number of points per decade typed for `.ac` and `.noise`, or why it is wrong. */
function pointsPerDecade(text: string): number | string {
  const points = Number(text.trim());
  if (!Number.isInteger(points) || points <= 0) {
    return t("store.sim.acPointsInvalid");
  }
  return points;
}

/**
 * The time step of a transient analysis, shown next to its settings (#334), as the backend
 * computes it (`tran_max_step` in `backend/app/netlist/writer.py`): the smaller of
 * `recorded / tranPoints` and the maximum step, the one given if only one is, else
 * `recorded / DEFAULT_TRAN_POINTS`, `recorded` being the time kept (stop - start, #654). Null
 * while a setting is invalid.
 */
export function tranStep(s: AnalysisSettings): number | null {
  const result = toAnalysis({ ...s, kind: "tran" });
  if (!("analysis" in result) || result.analysis.kind !== "tran") return null;
  const recorded = recordedTime(result.analysis);
  const { points, max_step } = result.analysis;
  const steps = [max_step, points ? recorded / points : null].filter((x) => x != null);
  return steps.length > 0 ? Math.min(...steps) : recorded / DEFAULT_TRAN_POINTS;
}

/** The time a transient analysis keeps: from its start (0 if none, #654) to its end. */
function recordedTime(a: { stop_time: number; start_time?: number | null }): number {
  return a.stop_time - (a.start_time ?? 0);
}

/**
 * Above this many points the simulation may be slow: the settings say so while they are typed,
 * as the backend does with a warning (`WARN_POINTS` in `backend/app/netlist/checks.py`, #409).
 */
export const SLOW_POINTS = 200_000;

/**
 * The fewest points the settings give, as `minimum_points` of the backend computes it (ngspice
 * may give more), or null while a setting is invalid.
 */
export function estimatedPoints(
  s: AnalysisSettings,
  sources: AnalysisSource[] = [],
  nodes: AnalysisNode[] = [],
): number | null {
  const result = toAnalysis(s, sources, nodes);
  if (!("analysis" in result)) return null;
  const a = result.analysis;
  if (a.kind === "tran") {
    const step = tranStep(s);
    return step === null ? null : recordedTime(a) / step;
  }
  if (a.kind === "dc") return Math.abs(a.stop - a.start) / a.step + 1;
  if (a.kind === "ac" || a.kind === "noise") {
    const low = Math.min(a.start_frequency, a.stop_frequency);
    const high = Math.max(a.start_frequency, a.stop_frequency);
    // Not log10(high / low): 1e300 / 1e-300 overflows, as in `minimum_points`.
    return (Math.log10(high) - Math.log10(low)) * (a.points_per_decade ?? 20) + 1;
  }
  return 1;
}

/** What to do to get fewer points, by analysis. */
const FEWER_POINTS: Record<"tran" | "ac" | "dc" | "noise", MessageKey> = {
  tran: "store.sim.fewerPoints.tran",
  ac: "store.sim.fewerPoints.ac",
  dc: "store.sim.fewerPoints.dc",
  noise: "store.sim.fewerPoints.ac",
};

/**
 * The warning shown next to the settings when they give more than `SLOW_POINTS` points, or null.
 * It asks for nothing: the simulation runs anyway, and Stop ends it.
 */
export function slowSimulationWarning(
  s: AnalysisSettings,
  sources: AnalysisSource[] = [],
  nodes: AnalysisNode[] = [],
): string | null {
  if (s.kind === "op" || s.kind === "tf") return null;
  const points = estimatedPoints(s, sources, nodes);
  if (points === null || points <= SLOW_POINTS) return null;
  const shown = Math.round(points).toLocaleString(numberLocale());
  return t("store.sim.slowWarning", { points: shown, advice: t(FEWER_POINTS[s.kind]) });
}

/**
 * The result without the backend's warning on the number of points (`SIMULATION_FAILED`, the
 * only warning of that code) when `slowSimulationWarning` already shows it next to the settings
 * (#461): the user reads it once, where it is fixed. Kept when the editor shows nothing, so that
 * a case its estimate misses still warns.
 */
export function withoutShownPointsWarning(
  result: SimulationResult,
  s: AnalysisSettings,
  sources: AnalysisSource[] = [],
  nodes: AnalysisNode[] = [],
): SimulationResult {
  const warnings = result.warnings ?? [];
  if (warnings.length === 0 || slowSimulationWarning(s, sources, nodes) === null) return result;
  const kept = warnings.filter((w) => w.code !== "SIMULATION_FAILED");
  return kept.length === warnings.length ? result : { ...result, warnings: kept };
}

function parseFrequencySweep(
  startText: string,
  stopText: string,
  pointsText: string,
): { start: number; stop: number; points: number } | { error: string } {
  const start = parseSpiceNumber(startText);
  if (start === null || start <= 0) {
    return { error: t("store.sim.acStartInvalid") };
  }
  const stop = parseSpiceNumber(stopText);
  if (stop === null || stop <= 0) {
    return { error: t("store.sim.acStopInvalid") };
  }
  if (stop <= start) {
    return { error: t("store.sim.acStopTooLow") };
  }
  const points = pointsPerDecade(pointsText);
  if (typeof points === "string") return { error: points };
  return { start, stop, points };
}

function toAc(s: AnalysisSettings, sources: AnalysisSource[]): AnalysisOrError {
  const source = chosenSource(sources, s.acSource);
  if (!source) {
    return { error: t("store.sim.acNeedSource") };
  }
  const sweep = parseFrequencySweep(s.acStart, s.acStop, s.acPoints);
  if ("error" in sweep) return sweep;
  return {
    analysis: {
      kind: "ac",
      input_source_id: source.id,
      start_frequency: sweep.start,
      stop_frequency: sweep.stop,
      points_per_decade: sweep.points,
    },
  };
}

function toTf(
  s: AnalysisSettings,
  sources: AnalysisSource[],
  nodes: AnalysisNode[],
): AnalysisOrError {
  const source = chosenSource(sources, s.tfSource);
  if (!source) return { error: t("store.sim.tfNeedSource") };
  const output = chosenTfOutput(s, sources, nodes, source.id);
  if (!output) return { error: t("store.sim.tfNeedOutputNode") };
  if (output.kind === "current") {
    return {
      analysis: {
        kind: "tf",
        input_source_id: source.id,
        output_source_id: output.source.id,
      },
    };
  }
  const refNode = chosenRefNode(nodes, s.tfRefPin);
  if (refNode === "gone") return { error: t("store.sim.refNodeGone") };
  if (refNode === output.node) return { error: t("store.sim.outputRefSame") };
  return {
    analysis: {
      kind: "tf",
      input_source_id: source.id,
      output_pin: output.pin,
      ...(refNode ? { output_ref_pin: resolvedPin(refNode, s.tfRefPin) } : {}),
    },
  };
}

function toNoise(
  s: AnalysisSettings,
  sources: AnalysisSource[],
  nodes: AnalysisNode[],
): AnalysisOrError {
  const source = chosenSource(sources, s.noiseSource);
  if (!source) return { error: t("store.sim.noiseNeedSource") };
  const outNode = chosenOutputNode(nodes, s.noiseOutputPin, source.id);
  if (!outNode) return { error: t("store.sim.noiseNeedOutputNode") };
  const refNode = chosenRefNode(nodes, s.noiseRefPin);
  if (refNode === "gone") return { error: t("store.sim.refNodeGone") };
  if (refNode === outNode) return { error: t("store.sim.outputRefSame") };
  const sweep = parseFrequencySweep(s.noiseStart, s.noiseStop, s.noisePoints);
  if ("error" in sweep) return sweep;
  return {
    analysis: {
      kind: "noise",
      input_source_id: source.id,
      output_pin: resolvedPin(outNode, s.noiseOutputPin),
      ...(refNode ? { output_ref_pin: resolvedPin(refNode, s.noiseRefPin) } : {}),
      start_frequency: sweep.start,
      stop_frequency: sweep.stop,
      points_per_decade: sweep.points,
    },
  };
}

function toDc(s: AnalysisSettings, sources: AnalysisSource[]): AnalysisOrError {
  const source = chosenSource(sources, s.dcSource);
  if (!source) return { error: t("store.sim.dcNeedSource") };
  const example = source.unit === "V" ? "5 (5 V)" : "10m (10 mA)";
  const start = parseSpiceNumber(s.dcStart);
  if (start === null) return { error: t("store.sim.dcStartInvalid", { example }) };
  const stop = parseSpiceNumber(s.dcStop);
  if (stop === null) return { error: t("store.sim.dcStopInvalid", { example }) };
  if (stop <= start) return { error: t("store.sim.dcStopTooLow") };
  const step = parseSpiceNumber(s.dcStep);
  if (step === null || step <= 0) {
    return { error: t("store.sim.dcStepInvalid") };
  }
  if (step > stop - start) {
    return { error: t("store.sim.dcStepTooLarge") };
  }
  return { analysis: { kind: "dc", source_id: source.id, start, stop, step } };
}

// --- Operating point shown on the schematic (#102) ----------------------------------------------

const PREFIXES: [number, string][] = [
  [1e9, "G"],
  [1e6, "M"],
  [1e3, "k"],
  [1, ""],
  [1e-3, "m"],
  [1e-6, "µ"],
  [1e-9, "n"],
  [1e-12, "p"],
];

/** 0.0045, "A" -> "4,5 mA" (FR) or "4.5 mA" (EN); 3 significant digits, SI prefixes. */
export function formatSI(value: number, unit: string): string {
  if (!Number.isFinite(value)) return "—";
  if (value === 0) return `0 ${unit}`;
  const abs = Math.abs(value);
  const [factor, prefix] = PREFIXES.find(([f]) => abs >= f * 0.9995) ?? [1e-12, "p"];
  const raw = String(Number((value / factor).toPrecision(3)));
  const shown = useLocaleStore.getState().locale === "fr" ? raw.replace(".", ",") : raw;
  return `${shown} ${prefix}${unit}`;
}

/** A value shown next to the schematic: the voltage of a node or the current of a component. */
export interface OperatingPointLabel {
  key: string;
  kind: "voltage" | "current";
  text: string;
  /** Where the text is anchored, in grid units. */
  position: GridPoint;
  /** Side of the anchor the text goes to. */
  side: "above" | "right" | "left" | "below";
  /**
   * Slant of the text, in degrees clockwise (between -90 and 90, so it reads left to right): the
   * text of a diagonal arrow follows it, centred on `position` (#290).
   */
  angle?: number;
}

/**
 * Potential labels of an operating point (.op) result: each node voltage on the longest segment of
 * one of its wires (`nets`, from the netlist, gives them), or next to one of its pins for a node
 * without a wire on screen (two pins touching). The ground (0 V) is not labelled. The currents
 * are drawn as arrows (`currentArrows`, #290).
 */
export function operatingPointLabels(
  doc: EditorDoc,
  result: SimulationResult,
  nets: Record<string, string[]>,
): OperatingPointLabel[] {
  if (result.analysis !== "op") return [];
  const labels: OperatingPointLabel[] = [];
  for (const trace of result.traces ?? []) {
    const value = trace.values[0];
    if (value === undefined || trace.kind !== "voltage" || !trace.net || trace.net === "0") {
      continue;
    }
    const key = `v:${trace.net}`;
    const text = formatSI(value, "V");
    const wire = (nets[trace.net] ?? [])
      .map((id) => doc.wires.find((w) => w.id === id))
      .find((w) => w !== undefined);
    if (!wire) {
      const item = netItem(doc, nets[trace.net] ?? []);
      const c = item && "comp" in item ? doc.components.find((x) => x.id === item.comp) : null;
      if (c && item && "comp" in item) {
        labels.push({
          key,
          kind: "voltage",
          text,
          position: pinPosition(c, item.pin),
          side: "right",
        });
      }
      continue;
    }
    const path = partPath(doc, wire);
    let best: [GridPoint, GridPoint] | null = null;
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i] as GridPoint;
      const b = path[i + 1] as GridPoint;
      const length = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      if (!best || length > Math.abs(best[1].x - best[0].x) + Math.abs(best[1].y - best[0].y)) {
        best = [a, b];
      }
    }
    if (!best) continue;
    const [a, b] = best;
    labels.push({
      key,
      kind: "voltage",
      text,
      position: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      side: a.y === b.y ? "above" : "right",
    });
  }
  return labels;
}

// --- Operating point table of the results panel (#292) ------------------------------------------

/** One line of the operating point table. */
export interface OperatingPointRow {
  key: string;
  /** What the value is about ("Base de Q1", "V1 fournit"…). */
  label: string;
  /** The value, formatted ("4,27 mA"). */
  value: string;
  /** What to highlight on the schematic while the line is hovered. */
  highlight: NodeItem | { component: string } | null;
}

/** A group of lines of the table, with its title. */
export interface OperatingPointGroup {
  title: string;
  rows: OperatingPointRow[];
}

/**
 * The values of an operating point (.op) result, as shown in the results panel: node potentials
 * named after the schematic (`describeNet`, never "n1"), sorted by name, then the voltages across
 * the transistors given in `terminals` (`terminalVoltageRows`, #290), then currents. A voltage
 * source's current is given as what it supplies (SPICE counts it negative then) or receives; the
 * other currents without sign, their direction being shown on the schematic. Empty groups are
 * left out.
 */
export function operatingPointTable(
  doc: EditorDoc,
  result: SimulationResult,
  nets: Record<string, string[]>,
  terminals: OperatingPointRow[] = [],
): OperatingPointGroup[] {
  if (result.analysis !== "op") return [];
  const potentials: OperatingPointRow[] = [];
  const currents: OperatingPointRow[] = [];
  for (const trace of result.traces ?? []) {
    const value = trace.values[0];
    if (value === undefined) continue;
    if (trace.kind === "voltage") {
      const net = trace.net ?? trace.name;
      const { name, item } = describeNet(doc, net, nets[net] ?? []);
      potentials.push({
        key: trace.name,
        label: name,
        value: formatSI(value, "V"),
        highlight: item,
      });
      continue;
    }
    const c = doc.components.find((x) => x.id === trace.component_id);
    const name = c?.name ?? trace.component_id ?? trace.name;
    const highlight = c ? { component: c.id } : null;
    const label =
      c?.type === "voltage_source"
        ? value <= 0
          ? t("store.sim.op.supplies", { name })
          : t("store.sim.op.receives", { name })
        : t("store.sim.op.currentIn", { name });
    currents.push({ key: trace.name, label, value: formatSI(Math.abs(value), "A"), highlight });
  }
  const locale = useLocaleStore.getState().locale;
  potentials.sort((a, b) => a.label.localeCompare(b.label, locale, { numeric: true }));
  return [
    { title: t("store.sim.op.group.potentials"), rows: potentials },
    { title: t("store.sim.op.group.transistors"), rows: terminals },
    { title: t("store.sim.op.group.currents"), rows: currents },
  ].filter((g) => g.rows.length > 0);
}

// --- Live progress of a running simulation (#242) -----------------------------------------------

/**
 * Live progress of a running simulation (#242), shown next to the Stop button. Re-exported from
 * the generated API contract (`SimulationProgress`).
 */
export type { SimulationProgress };

/** Ready-to-render representation of `SimulationProgress` (#242). */
export interface FormattedSimulationProgress {
  /** Floored percentage in `[0, 100]`, or null when `fraction` is unknown (avoids showing 100 % before completion). */
  percent: number | null;
  /** Formatted axis value, e.g. "4,2 ms / 10 ms" or "4,2 ms", or null when `value` is unknown. */
  detail: string | null;
  /** Short text in the active locale, e.g. "42 % · 4,2 ms / 10 ms" (FR) or "42% · 4.2 ms / 10 ms" (EN). */
  text: string;
}

function formatAxisValue(n: number, unit: string | null | undefined): string {
  if (typeof unit === "string" && unit.length > 0) return formatSI(n, unit);
  if (n === 0) return "0";
  const raw = String(Number(n.toPrecision(3)));
  return useLocaleStore.getState().locale === "fr" ? raw.replace(".", ",") : raw;
}

/** Formats live simulation progress into French text, or null when nothing is known. */
export function formatSimulationProgress(
  progress: SimulationProgress | null,
): FormattedSimulationProgress | null {
  if (progress === null) return null;
  const percent =
    typeof progress.fraction === "number" && Number.isFinite(progress.fraction)
      ? Math.floor(Math.min(1, Math.max(0, progress.fraction)) * 100)
      : null;
  let detail: string | null = null;
  if (typeof progress.value === "number" && Number.isFinite(progress.value)) {
    const current = formatAxisValue(progress.value, progress.unit);
    detail =
      typeof progress.target === "number" && Number.isFinite(progress.target)
        ? `${current} / ${formatAxisValue(progress.target, progress.unit)}`
        : current;
  }
  // During a parameter sweep (#608): which value is being simulated.
  const step =
    progress.step != null && progress.step_count != null
      ? t("store.sim.progressStep", { step: progress.step, count: progress.step_count })
      : null;
  if (percent === null && detail === null && step === null) return null;
  const parts = [
    step,
    percent !== null ? t("store.sim.progressPercent", { percent }) : null,
    detail,
  ].filter((part): part is string => part !== null);
  return { percent, detail, text: parts.join(" · ") };
}
