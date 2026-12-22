// Parameter sweep (`.step`, #608, #611): the analysis is run once per value of a component or of
// the temperature. What the user types in the toolbar, and the `step` of the request built from it.

import type { SimulationRequest } from "../api/client";
import { t } from "../i18n";
import type { EditorDoc } from "./document";
import { parseSpiceNumber } from "./parameters";
import {
  analysisSources,
  chosenSource,
  type AnalysisKind,
  type AnalysisSettings,
} from "./simulation";
import { valueProblem } from "./values";

/** The `step` of a `SimulationRequest` (docs/format-schema.md, section 6). */
export type ParameterStep = NonNullable<SimulationRequest["step"]>;
export type StepMode = ParameterStep["values"]["kind"];
export type StepTarget = ParameterStep["target"];

/** Most values of a sweep: `MAX_SWEEP_STEPS` of `backend/app/engines/sweep.py`. */
export const MAX_STEP_VALUES = 100;

/** The sweep as set in the toolbar: values as typed, with SPICE suffixes. */
export interface StepSettings {
  /** Off: the request has no `step`, a single simulation is run. */
  enabled: boolean;
  target: StepTarget;
  /** Id of the swept component; empty or gone: the sweep is to fix (no other one is taken). */
  componentId: string;
  mode: StepMode;
  /** `list`: the values, separated by spaces or ";" ("1k 2.2k 4.7k"). */
  list: string;
  /** `linear`, `decade`, `octave`: first and last value. */
  start: string;
  stop: string;
  /** `linear`: the step between two values. */
  step: string;
  /** `decade`, `octave`: values per decade or per octave. */
  points: string;
}

/** Values offered for the temperature, in degrees Celsius. */
const TEMPERATURE_VALUES: Pick<StepSettings, "list" | "start" | "stop" | "step"> = {
  list: "-20 27 85",
  start: "-20",
  stop: "80",
  step: "20",
};

export const DEFAULT_STEP: StepSettings = {
  enabled: false,
  target: "component",
  componentId: "",
  mode: "list",
  list: "500 1k 2k",
  start: "500",
  stop: "2k",
  step: "500",
  points: "3",
};

/** Modes offered for the temperature: it can be negative, so no decade or octave. */
export const TEMPERATURE_MODES: StepMode[] = ["list", "linear"];

/**
 * Component types whose value can be swept, the parameter that holds it and its unit. The engine
 * changes the value of a resistor, capacitor or inductor, and the DC value of a source
 * (`_rewrite_component_tokens` in `backend/app/engines/sweep.py`).
 */
const STEPPABLE: Record<string, { param: string; unit: string }> = {
  resistor: { param: "resistance", unit: "Ω" },
  capacitor: { param: "capacitance", unit: "F" },
  inductor: { param: "inductance", unit: "H" },
  voltage_source: { param: "dc", unit: "V" },
  current_source: { param: "dc", unit: "A" },
};

/** A component whose value can be swept, as offered in the toolbar. */
export interface SteppableComponent {
  id: string;
  name: string;
  /** "Ω", "F", "H", "V" or "A". */
  unit: string;
  /** Its value as typed in the schematic ("4.7k"). */
  value: string;
  /** A resistor, capacitor or inductor: only positive values make sense. */
  positive: boolean;
}

/**
 * The source a `.dc` analysis sweeps: the engine cannot sweep it a second time (`dc_source` in
 * `backend/app/api/step.py`), so it is not offered. Undefined for the other analyses.
 */
export function dcSweptSource(analysis: AnalysisSettings, doc: EditorDoc): string | undefined {
  return analysis.kind === "dc"
    ? chosenSource(analysisSources(doc), analysis.dcSource)?.id
    : undefined;
}

/**
 * The components of the document whose value can be swept, in drawing order. A source is offered
 * only with a DC waveform: a pulse or a sine has no single value to change. `exclude`: the source
 * of a `.dc` analysis (see `dcSweptSource`).
 */
export function steppableComponents(doc: EditorDoc, exclude?: string): SteppableComponent[] {
  return doc.components.flatMap((c) => {
    const kind = STEPPABLE[c.type];
    if (!kind || c.id === exclude) return [];
    if (kind.param === "dc" && (c.params.waveform ?? "dc") !== "dc") return [];
    return [
      {
        id: c.id,
        name: c.name ?? c.id,
        unit: kind.unit,
        value: c.params[kind.param] ?? "",
        positive: kind.param !== "dc",
      },
    ];
  });
}

/**
 * The swept component, if it can still be swept. No other one is taken in its place: the values
 * were chosen for it (1k for a resistor would be 1 kF for a capacitor).
 */
export function chosenStepComponent(
  components: SteppableComponent[],
  id: string,
): SteppableComponent | undefined {
  return components.find((c) => c.id === id);
}

/** Powers of ten written with a SPICE suffix, from the largest. */
const SPICE_SUFFIXES: [number, string][] = [
  [6, "meg"],
  [3, "k"],
  [0, ""],
  [-3, "m"],
  [-6, "u"],
  [-9, "n"],
  [-12, "p"],
];

/**
 * 2200 -> "2.2k", 5e-7 -> "500n": a value as the user would type it. 12 digits, as `format_value`
 * of the backend: enough to give back any typed value, without the noise of the division.
 */
export function spiceText(value: number): string {
  if (value === 0) return "0";
  const magnitude = Math.abs(value);
  const [exponent, suffix] = SPICE_SUFFIXES.find(([e]) => magnitude >= 10 ** e) ?? [-12, "p"];
  return `${Number((value / 10 ** exponent).toPrecision(12))}${suffix}`;
}

/** Usual value of each unit, when the value of a component cannot be read. */
const USUAL_VALUE: Record<string, number> = { Ω: 1e3, F: 1e-6, H: 1e-3, V: 5, A: 1e-3 };

/**
 * The values offered when a component is chosen: half, the same and twice its value, so that the
 * values typed for another component (1k for a capacitor…) are never kept.
 */
export function suggestedValues(
  component: SteppableComponent,
): Pick<StepSettings, "list" | "start" | "stop" | "step"> {
  const typed = parseSpiceNumber(component.value);
  const value = typed !== null && typed !== 0 ? typed : (USUAL_VALUE[component.unit] ?? 1);
  return {
    list: [value / 2, value, value * 2].map(spiceText).join(" "),
    start: spiceText(value / 2),
    stop: spiceText(value * 2),
    step: spiceText(Math.abs(value) / 2),
  };
}

/** The settings to change when the user sweeps `target` (`component` id, or the temperature). */
export function retarget(
  s: StepSettings,
  target: StepTarget,
  component?: SteppableComponent,
): Partial<StepSettings> {
  if (target === "temperature") {
    const mode = TEMPERATURE_MODES.includes(s.mode) ? s.mode : "list";
    return { target, mode, ...TEMPERATURE_VALUES };
  }
  return { target, componentId: component?.id ?? "", ...(component && suggestedValues(component)) };
}

/**
 * The number of values of a sweep, as `backend/app/engines/sweep.py` generates them (same
 * rounding): both ends included, the last value at most `stop`.
 */
export function stepValueCount(values: ParameterStep["values"]): number {
  if (values.kind === "list") return values.values.length;
  if (values.kind === "linear") {
    if (values.start === values.stop) return 1;
    return Math.floor(Math.abs(values.stop - values.start) / values.step + 1e-9) + 1;
  }
  // Not the logarithm of stop / start, which can overflow, as in `estimatedPoints`.
  const log = values.kind === "decade" ? Math.log10 : Math.log2;
  const span = log(values.stop) - log(values.start);
  return Math.floor(span * values.points + 1e-9) + 1;
}

type StepOrError = { step: ParameterStep | null } | { error: string };

/** Whether `.step` parameter sweeps are supported for `kind` (`.tf` and `.noise` do not support them yet). */
export function supportsParameterStep(kind: AnalysisKind): boolean {
  return kind !== "tf" && kind !== "noise";
}

/**
 * The `step` of the request (null when the sweep is off), or why it cannot be simulated.
 * Everything the backend would refuse (`STEP_INVALID`) is caught here first, with a message that
 * says which field to fix. `analysis`: the analysis set with it, for the source of a `.dc`.
 */
export function toParameterStep(
  s: StepSettings,
  doc: EditorDoc,
  analysis?: AnalysisSettings,
): StepOrError {
  if (!s.enabled || (analysis && !supportsParameterStep(analysis.kind))) return { step: null };
  if (s.target === "temperature") {
    if (!TEMPERATURE_MODES.includes(s.mode)) return { error: t("store.step.temperatureMode") };
    const values = stepValues(s, false);
    return "error" in values ? values : { step: { target: "temperature", values: values.values } };
  }
  const dcSource = analysis && dcSweptSource(analysis, doc);
  if (dcSource !== undefined && s.componentId === dcSource) {
    return { error: t("store.step.dcSource") };
  }
  const components = steppableComponents(doc, dcSource);
  const component = chosenStepComponent(components, s.componentId);
  if (!component) {
    return {
      error: t(components.length === 0 ? "store.step.noComponent" : "store.step.componentGone"),
    };
  }
  const values = stepValues(s, component.positive);
  if ("error" in values) return values;
  return { step: { target: "component", component_id: component.id, values: values.values } };
}

/** The values typed as a list, separated by spaces or ";". */
const listItems = (list: string) => list.split(/[\s;]+/).filter((item) => item !== "");

/**
 * The first value of the sweep that is probably not what the user meant ("M" read as milli, "f"
 * read as femto for a capacitor), or null (#766). `unit`: the one of the swept component. The
 * backend gets numbers, so nothing else can warn about it; errors come from `toParameterStep`.
 */
export function stepWarning(s: StepSettings, unit: string): string | null {
  const texts =
    s.mode === "list"
      ? listItems(s.list)
      : [s.start, s.stop, ...(s.mode === "linear" ? [s.step] : [])];
  for (const text of texts) {
    const problem = valueProblem(text, unit);
    if (problem?.level === "warning") return problem.message;
  }
  return null;
}

type ValuesOrError = { values: ParameterStep["values"] } | { error: string };

/** The values of the sweep, checked; `positive`: a resistance, capacitance or inductance. */
function stepValues(s: StepSettings, positive: boolean): ValuesOrError {
  const values = typedValues(s, positive);
  if ("error" in values) return values;
  const count = stepValueCount(values.values);
  if (count > MAX_STEP_VALUES) {
    return { error: t("store.step.tooMany", { count, max: MAX_STEP_VALUES }) };
  }
  return values;
}

function typedValues(s: StepSettings, positive: boolean): ValuesOrError {
  const notPositive = (n: number) => positive && n <= 0;
  if (s.mode === "list") {
    const items = listItems(s.list);
    if (items.length === 0) return { error: t("store.step.listEmpty") };
    const values: number[] = [];
    for (const item of items) {
      // "2,2k": the comma of French decimals, which SPICE does not read.
      if (item.includes(",")) return { error: t("store.step.listComma", { value: item }) };
      const value = parseSpiceNumber(item);
      if (value === null) return { error: t("store.step.valueInvalid", { value: item }) };
      if (notPositive(value)) return { error: t("store.step.valuePositive") };
      values.push(value);
    }
    return { values: { kind: "list", values } };
  }
  const start = parseSpiceNumber(s.start);
  if (start === null) return { error: t("store.step.startInvalid") };
  const stop = parseSpiceNumber(s.stop);
  if (stop === null) return { error: t("store.step.stopInvalid") };
  if (s.mode === "linear") {
    if (notPositive(start) || notPositive(stop)) return { error: t("store.step.valuePositive") };
    const step = parseSpiceNumber(s.step);
    if (step === null || step <= 0) return { error: t("store.step.stepInvalid") };
    // A sweep may go down (stop < start): the engine takes the step in that direction.
    return { values: { kind: "linear", start, stop, step } };
  }
  if (start <= 0 || stop <= 0) return { error: t("store.step.logPositive") };
  if (stop <= start) return { error: t("store.step.stopTooLow") };
  const points = Number(s.points.trim());
  if (!Number.isInteger(points) || points <= 0) return { error: t("store.step.pointsInvalid") };
  return { values: { kind: s.mode, start, stop, points } };
}
