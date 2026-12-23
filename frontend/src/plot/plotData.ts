// Pure data transformation, cursor math, and zoom helpers for simulation plots (.tran, .ac, .dc).

import type uPlot from "uplot";

import type { SimulationResult } from "../api/client";
import { t } from "../i18n";
import { parseSpiceNumber, probeName, type Probe } from "../store";
import { formatSI, formatSignedSI } from "./siFormat";

export {
  MIN_DECIMATE_BUCKETS,
  decimatePlotDataForView,
  decimateSampledSeriesForView,
  type DecimateViewOptions,
  type DecimatedPlotView,
} from "./decimate";

/** High-contrast color palette for traces on light and dark backgrounds. */
export const TRACE_COLORS = [
  "#2563eb", // blue
  "#dc2626", // red
  "#16a34a", // green
  "#d97706", // amber
  "#9333ea", // purple
  "#0891b2", // cyan
  "#db2777", // pink
  "#4f46e5", // indigo
] as const;

export const CURSOR_COLORS = {
  c1: "#2563eb",
  c2: "#d97706",
} as const;

export type PlotUnit =
  | "V"
  | "A"
  | "W"
  | "Ω"
  | "F"
  | "H"
  | "°C"
  | "s"
  | "Hz"
  | "V/s"
  | "A/s"
  | "W/s"
  | "V·s"
  | "A·s"
  | "J"
  | "dB"
  | "V/V"
  | "°"
  | "V/√Hz"
  | "A/√Hz"
  | "";

export type BodeGainUnit = "db" | "linear";

/** Convert gain in decibels (`20·log10(|H|)`) to linear magnitude (`|H|`). */
export function dbToLinear(db: number): number {
  return 10 ** (db / 20);
}

/** Convert strictly positive finite magnitude (`|H|`) to decibels (`20·log10(|H|)`). */
export function linearToDb(mag: number): number | null {
  return mag > 0 && Number.isFinite(mag) ? 20 * Math.log10(mag) : null;
}

export interface PlotAxisMeta {
  scale: PlotUnit;
  label: string;
}

export interface PlotSeriesMeta {
  /** Index in `uPlot.AlignedData` (1-based, since index 0 is the X axis). */
  seriesIndex: number;
  name: string;
  /** Unstepped signal or equation name (equals `name` when not expanded by `.step`). */
  baseName?: string;
  /** Zero-based index among valid simulation steps when expanded by `.step`. */
  stepIndex?: number;
  /** Human-readable `.step` parameter value label (e.g. `R1 = 1 kΩ` or `T = 25 °C`). */
  stepLabel?: string;
  kind: "voltage" | "current" | "computed";
  unit: PlotUnit;
  color: string;
  /** True when the trace was defined by a user equation rather than a raw simulation trace. */
  isEquation?: boolean;
}

/** A raw simulation trace or a synthetic probe trace (e.g. instantaneous power in watts). */
export type PlotTrace = Omit<NonNullable<SimulationResult["traces"]>[number], "kind" | "unit"> & {
  kind: "voltage" | "current" | "computed";
  unit: PlotUnit;
};

/** One `.step` point in a `PlotSimulationResult`. */
export type PlotStepResult = Omit<NonNullable<SimulationResult["steps"]>[number], "traces"> & {
  traces?: PlotTrace[];
};

/** `SimulationResult` extended with plot-level synthetic traces (such as `p(R1)` in watts). */
export type PlotSimulationResult = Omit<SimulationResult, "traces" | "steps"> & {
  traces?: PlotTrace[];
  steps?: PlotStepResult[];
};

export interface ComputedTraceInput {
  name: string;
  unit: PlotUnit;
  values: readonly (number | null)[];
  /** Per-step computed arrays aligned with `result.steps` for stepped simulations. */
  stepValues?: readonly (readonly (number | null)[])[];
}

/** The X/Y samples of one series (`xValues` ascending). */
export interface SeriesSamples {
  xValues: readonly number[];
  yValues: ArrayLike<number | null | undefined>;
}

export interface TranPlotData {
  xLabel: string;
  xUnit: string;
  xLog: boolean;
  xValues: number[];
  leftAxis: PlotAxisMeta | null;
  rightAxis: PlotAxisMeta | null;
  series: PlotSeriesMeta[];
  data: uPlot.AlignedData;
  xMin: number;
  xMax: number;
  hasVoltage: boolean;
  hasCurrent: boolean;
  /**
   * Large `.step` sweeps only: the simulated samples of each series (index `seriesIndex - 1`), on
   * the time points of its own step. `data` then holds the merged X axis alone, because
   * interpolating every series onto it would take hundreds of MB. Read the values of a series
   * through `seriesSamples`, which covers both cases.
   */
  samples?: readonly SeriesSamples[];
  /**
   * Base-10 logarithmic Y scales (`.noise` spectral densities). A value `<= 0` has no place on
   * such an axis: the chart and the image export leave a gap there.
   */
  yLog?: boolean;
}

export interface BodePlotData {
  gain: TranPlotData;
  phase: TranPlotData;
  /** Raw linear magnitudes (`|H|`) aligned with `gain.series` (`seriesIndex - 1`). */
  linearMagnitudes?: (number | null)[][];
}

export interface CursorTraceDelta {
  name: string;
  unit: PlotUnit;
  color: string;
  v1: number | null;
  v2: number | null;
  delta: number | null;
}

export interface CursorReadout {
  x1: number;
  x2: number;
  dx: number;
  freqHz: number | null;
  traces: CursorTraceDelta[];
}

type RawTrace = NonNullable<SimulationResult["traces"]>[number];

function resolveDifferentialTraces(
  baseTraces: readonly RawTrace[],
  probe: Extract<Probe, { kind: "voltage" | "current" }>,
): { plus: RawTrace; minus: RawTrace } | null {
  if (!probe.minus) return null;
  const plus = baseTraces.find((t) => t.name === probe.trace && t.kind === probe.kind);
  const minus = baseTraces.find((t) => t.name === probe.minus!.trace && t.kind === probe.kind);
  return plus && minus ? { plus, minus } : null;
}

function buildDifferentialTrace(
  baseTraces: readonly RawTrace[],
  probe: Extract<Probe, { kind: "voltage" | "current" }>,
  name: string,
): RawTrace | null {
  const pair = resolveDifferentialTraces(baseTraces, probe);
  if (!pair) return null;
  const { plus, minus } = pair;

  const len = Math.min(plus.values.length, minus.values.length);
  const values = new Array<number>(len);
  for (let i = 0; i < len; i++) {
    const a = plus.values[i]!;
    const b = minus.values[i]!;
    values[i] = Number.isFinite(a) && Number.isFinite(b) ? a - b : Number.NaN;
  }

  return {
    name,
    kind: probe.kind,
    unit: plus.unit,
    net: null,
    component_id: null,
    pin: null,
    values,
    imag: null,
  };
}

function resolvePowerTerms(
  baseTraces: readonly RawTrace[],
  probe: Extract<Probe, { kind: "power" }>,
): {
  terms: Array<{ voltage: RawTrace; current: RawTrace; sign: 1 | -1 }>;
  len: number;
} | null {
  if (probe.terms.length === 0) return null;

  const terms: Array<{ voltage: RawTrace; current: RawTrace; sign: 1 | -1 }> = [];
  let len = Infinity;

  for (const term of probe.terms) {
    const current = baseTraces.find((t) => t.name === term.current && t.kind === "current");
    const voltage = baseTraces.find((t) => t.name === term.voltage && t.kind === "voltage");
    if (!current || !voltage) return null;
    len = Math.min(len, current.values.length, voltage.values.length);
    terms.push({ voltage, current, sign: term.sign });
  }

  return Number.isFinite(len) && len > 0 ? { terms, len } : null;
}

function buildPowerTrace(
  baseTraces: readonly RawTrace[],
  probe: Extract<Probe, { kind: "power" }>,
  name: string,
): PlotTrace | null {
  const resolved = resolvePowerTerms(baseTraces, probe);
  if (!resolved) return null;

  const values = new Array<number>(resolved.len);
  for (let i = 0; i < resolved.len; i++) {
    let sum = 0;
    let valid = true;
    for (const term of resolved.terms) {
      const v = term.voltage.values[i]!;
      const cur = term.current.values[i]!;
      if (!Number.isFinite(v) || !Number.isFinite(cur)) {
        valid = false;
        break;
      }
      sum += term.sign * v * cur;
    }
    values[i] = valid && Number.isFinite(sum) ? sum : Number.NaN;
  }

  return {
    name,
    kind: "computed",
    unit: "W",
    net: null,
    component_id: null,
    pin: null,
    values,
    imag: null,
  };
}

function deriveExtraTraces(
  baseTraces: readonly NonNullable<SimulationResult["traces"]>[number][],
  probes: readonly Probe[],
): PlotTrace[] {
  if (baseTraces.length === 0 || probes.length === 0) return [];
  const extra: PlotTrace[] = [];
  const seen = new Set(baseTraces.map((t) => t.name));

  for (const probe of probes) {
    const name = probeName(probe);
    if (seen.has(name)) continue;

    const trace =
      probe.kind === "power"
        ? buildPowerTrace(baseTraces, probe, name)
        : buildDifferentialTrace(baseTraces, probe, name);
    if (!trace) continue;

    seen.add(name);
    extra.push(trace);
  }
  return extra;
}

/**
 * Append synthetic traces for active differential probes (`values(plus) - values(minus)`) and
 * instantaneous power probes (`sum(sign * v * i)`, in watts) in `.tran`, `.dc`, and stepped `.op`
 * analyses, including on every `.step` entry when present.
 * Returns `result` untouched for other analyses (`.ac`, unstepped `.op`) or when no derived probe applies.
 */
export function withDerivedProbes(
  result: SimulationResult,
  probes: readonly Probe[],
): PlotSimulationResult {
  const isSteppedOp = result.analysis === "op" && isSteppedResult(result);
  if (
    (result.analysis !== "tran" && result.analysis !== "dc" && !isSteppedOp) ||
    probes.length === 0
  ) {
    return result;
  }

  const baseTraces = result.traces ?? [];
  const extra = deriveExtraTraces(baseTraces, probes);
  let stepsChanged = false;
  const nextSteps: PlotStepResult[] | undefined = result.steps?.map((step) => {
    const stepBase = step.traces ?? [];
    const stepExtra = deriveExtraTraces(stepBase, probes);
    if (stepExtra.length === 0) return step;
    stepsChanged = true;
    return { ...step, traces: [...stepBase, ...stepExtra] };
  });

  if (extra.length === 0 && !stepsChanged) return result;
  return {
    ...result,
    ...(extra.length > 0 ? { traces: [...baseTraces, ...extra] } : {}),
    ...(stepsChanged ? { steps: nextSteps } : {}),
  };
}

/**
 * Return the deterministic `TRACE_COLORS` color assigned to `name` in plots and legends,
 * matching raw traces as well as synthetic differential and power probes for `result` and `probes`.
 * For stepped sweeps, aligns with the color of the signal's first step curve.
 */
export function colorForTrace(
  result: SimulationResult | null,
  probes: readonly Probe[],
  name: string,
): string {
  if (!result) return TRACE_COLORS[0];

  let stepCount = 1;
  let baseTraces: readonly Pick<PlotTrace, "name" | "kind" | "unit">[] = result.traces ?? [];
  const stepTraceLists: (readonly RawTrace[])[] = [];

  if (isSteppedResult(result)) {
    const steps = result.steps!;
    if (result.analysis === "op") {
      const sorted = sortSteppedEntries(steps);
      const collected = collectStepBaseTraces(
        sorted.map(({ step }) => step) as readonly { traces?: PlotTrace[] }[],
      );
      if (collected.length > 0) {
        stepCount = 1;
        baseTraces = collected;
      }
      for (const { step } of sorted) {
        if (step.traces && step.traces.length > 0) stepTraceLists.push(step.traces);
      }
    } else if (result.analysis === "ac") {
      const validSteps = steps.filter(
        (s) =>
          s.axis && (s.traces?.length ?? 0) > 0 && positiveAcIndices(s.axis, s.traces!) !== null,
      );
      if (validSteps.length > 0) {
        stepCount = validSteps.length;
        baseTraces = collectStepBaseTraces(validSteps as readonly { traces?: PlotTrace[] }[]);
      }
    } else if (result.analysis === "tran" || result.analysis === "dc") {
      const validSteps = steps.filter((s) => s.axis && s.axis.values.length > 0);
      if (validSteps.length > 0) {
        stepCount = validSteps.length;
        baseTraces = collectStepBaseTraces(validSteps as readonly { traces?: PlotTrace[] }[]);
      }
      for (const step of validSteps) {
        if (step.traces && step.traces.length > 0) stepTraceLists.push(step.traces);
      }
    }
  }

  const baseIdx = baseTraces.findIndex((t) => t.name === name);
  if (baseIdx >= 0) {
    return TRACE_COLORS[(baseIdx * stepCount) % TRACE_COLORS.length] ?? TRACE_COLORS[0];
  }

  const canDerive =
    result.analysis === "tran" ||
    result.analysis === "dc" ||
    (result.analysis === "op" && isSteppedResult(result));
  if (!canDerive || baseTraces.length === 0 || probes.length === 0) {
    return TRACE_COLORS[0];
  }

  const candidateLists: (readonly RawTrace[])[] =
    stepTraceLists.length > 0 ? stepTraceLists : [result.traces ?? []];
  const seen = new Set(baseTraces.map((t) => t.name));
  let nextIdx = baseTraces.length;

  for (const probe of probes) {
    const derivedName = probeName(probe);
    if (seen.has(derivedName)) continue;

    const valid = candidateLists.some((traceList) =>
      probe.kind === "power"
        ? resolvePowerTerms(traceList, probe) !== null
        : resolveDifferentialTraces(traceList, probe) !== null,
    );
    if (!valid) continue;

    if (derivedName === name) {
      return TRACE_COLORS[(nextIdx * stepCount) % TRACE_COLORS.length] ?? TRACE_COLORS[0];
    }
    seen.add(derivedName);
    nextIdx++;
  }

  return TRACE_COLORS[0];
}

function axisLabelFor(name: string, unit: string): string {
  const label =
    name === "time"
      ? t("plot.axis.time")
      : name === "frequency"
        ? t("plot.axis.frequency")
        : name === "temp" && unit === "°C"
          ? t("plot.axis.temperatureShort")
          : name;
  return unit ? `${label} (${unit})` : label;
}

export function axisLabelForUnit(unit: PlotUnit): string {
  switch (unit) {
    case "V":
      return t("plot.axis.voltage");
    case "A":
      return t("plot.axis.current");
    case "W":
      return t("plot.axis.power");
    case "Ω":
      return t("plot.axis.resistance");
    case "F":
      return t("plot.axis.capacitance");
    case "H":
      return t("plot.axis.inductance");
    case "°C":
      return t("plot.axis.temperature");
    case "s":
      return t("plot.axis.timeSeconds");
    case "Hz":
      return t("plot.axis.frequencyHz");
    case "V/s":
      return t("plot.axis.slopeVs");
    case "A/s":
      return t("plot.axis.slopeAs");
    case "W/s":
      return t("plot.axis.slopeWs");
    case "V·s":
      return t("plot.axis.flux");
    case "A·s":
      return t("plot.axis.charge");
    case "J":
      return t("plot.axis.energy");
    case "dB":
      return t("plot.axis.gainDb");
    case "V/V":
      return t("plot.axis.gainLinear");
    case "°":
      return t("plot.axis.phase");
    case "V/√Hz":
      return t("plot.axis.noiseVoltage");
    case "A/√Hz":
      return t("plot.axis.noiseCurrent");
    case "":
      return t("plot.axis.none");
    default:
      return unit;
  }
}

/**
 * Noise densities (`V/√Hz`, `A/√Hz`) give much longer tick labels (`2,88 nV/√Hz`) than `5 V` or
 * `10 mA`: their Y axes need a wider margin so the labels do not run into the axis title.
 */
export function isNoiseDensityUnit(unit: string): boolean {
  return unit === "V/√Hz" || unit === "A/√Hz";
}

function buildAxesForSeries(series: readonly Pick<PlotSeriesMeta, "unit">[]): {
  leftAxis: PlotAxisMeta | null;
  rightAxis: PlotAxisMeta | null;
  hasVoltage: boolean;
  hasCurrent: boolean;
} {
  let hasVoltage = false;
  let hasCurrent = false;
  const extraUnits: PlotUnit[] = [];

  for (const s of series) {
    if (s.unit === "V") hasVoltage = true;
    else if (s.unit === "A") hasCurrent = true;
    else if (!extraUnits.includes(s.unit)) extraUnits.push(s.unit);
  }

  let leftAxis: PlotAxisMeta | null = hasVoltage
    ? { scale: "V", label: t("plot.axis.voltage") }
    : null;
  let rightAxis: PlotAxisMeta | null = hasCurrent
    ? { scale: "A", label: t("plot.axis.current") }
    : null;
  for (const extra of extraUnits) {
    if (!leftAxis) {
      leftAxis = { scale: extra, label: axisLabelForUnit(extra) };
    } else if (!rightAxis) {
      rightAxis = { scale: extra, label: axisLabelForUnit(extra) };
    }
  }
  return { leftAxis, rightAxis, hasVoltage, hasCurrent };
}

/**
 * Return true when `series` has a graduated vertical axis (`leftAxis` or `rightAxis`) on `plotData`.
 */
export function seriesHasGraduatedAxis(
  plotData: TranPlotData,
  series: Pick<PlotSeriesMeta, "unit">,
): boolean {
  return plotData.leftAxis?.scale === series.unit || plotData.rightAxis?.scale === series.unit;
}

/**
 * Return series in `plotData` (optionally filtered to `visibleNames`) whose unit has no
 * graduated vertical axis because the chart already displays two other axes.
 */
export function ungraduatedSeries(
  plotData: TranPlotData,
  visibleNames?: ReadonlySet<string>,
): PlotSeriesMeta[] {
  return plotData.series.filter(
    (s) => (!visibleNames || visibleNames.has(s.name)) && !seriesHasGraduatedAxis(plotData, s),
  );
}

/** Return true when `result` holds a multi-step parameter or temperature sweep (2+ steps). */
export function isSteppedResult(
  result: Pick<SimulationResult, "steps"> | Pick<PlotSimulationResult, "steps"> | null | undefined,
): boolean {
  return Boolean(result?.steps && result.steps.length >= 2);
}

/** Step entry paired with its original index in `result.steps`. */
export interface SteppedEntry<T extends { value: number } = PlotStepResult> {
  step: T;
  stepIndex: number;
}

/** Return finite `.step` entries sorted by ascending swept value (preserving ties order). */
export function sortSteppedEntries<T extends { value: number }>(
  steps: readonly T[],
): SteppedEntry<T>[] {
  return steps
    .map((step, stepIndex) => ({ step, stepIndex }))
    .filter(({ step }) => Number.isFinite(step.value))
    .sort((a, b) => a.step.value - b.step.value || a.stepIndex - b.stepIndex);
}

/** Format a numeric `.step` value with the sweep's unit (e.g. `1 kΩ`, `100 nF`, `25 °C`). */
export function formatStepValue(
  value: number,
  sweep?: SimulationResult["sweep"] | null,
  maxFractionDigits = 3,
): string {
  return formatSI(value, sweep?.unit ?? "", maxFractionDigits);
}

/** Format a `.step` legend label (e.g. `R1 = 1 kΩ` or `T = 25 °C`). */
export function formatStepLabel(
  value: number,
  sweep?: SimulationResult["sweep"] | null,
  maxFractionDigits = 3,
): string {
  const formatted = formatStepValue(value, sweep, maxFractionDigits);
  if (!sweep) return formatted;
  if (sweep.target === "temperature") {
    return t("plot.step.temperatureLabel", { value: formatted });
  }
  return `${sweep.name} = ${formatted}`;
}

/**
 * Build unique human-readable labels for `steps`, widening digit precision and indexing ties
 * only when needed so every step label stays unambiguous across series keys and CSV columns.
 */
export function buildStepLabels(
  steps: readonly { value: number }[],
  sweep?: SimulationResult["sweep"] | null,
): string[] {
  const raw = steps.map((s) => formatStepLabel(s.value, sweep));
  const counts = new Map<string, number>();
  for (const label of raw) counts.set(label, (counts.get(label) ?? 0) + 1);
  if ([...counts.values()].every((c) => c === 1)) return raw;

  const precise = steps.map((s, idx) =>
    (counts.get(raw[idx]!) ?? 0) <= 1 ? raw[idx]! : formatStepLabel(s.value, sweep, 6),
  );
  const finalCounts = new Map<string, number>();
  for (const label of precise) finalCounts.set(label, (finalCounts.get(label) ?? 0) + 1);
  const seen = new Map<string, number>();
  return precise.map((label) => {
    if ((finalCounts.get(label) ?? 0) <= 1) return label;
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    return `${label} #${n}`;
  });
}

/** Format the legend/header name for one stepped series (`<signal> (<step>)`). */
export function formatStepSeriesName(baseName: string, stepLabel: string): string {
  return `${baseName} (${stepLabel})`;
}

function axesEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Merge multiple sorted-ascending finite X axes into a single strictly-increasing grid.
 * Reuses the first axis directly when all axes already match element-for-element.
 */
export function alignStepAxes(axes: readonly (readonly number[])[]): number[] {
  if (axes.length === 0) return [];
  const first = axes[0]!;
  if (axes.length === 1) return first.slice();
  if (axes.every((ax) => axesEqual(ax, first))) {
    return first.slice();
  }
  const merged: number[] = [];
  for (const ax of axes) {
    for (let i = 0; i < ax.length; i++) {
      const v = ax[i];
      if (typeof v === "number" && Number.isFinite(v)) merged.push(v);
    }
  }
  if (merged.length === 0) return [];
  merged.sort((a, b) => a - b);
  const out: number[] = [merged[0]!];
  for (let i = 1; i < merged.length; i++) {
    const v = merged[i]!;
    const prev = out[out.length - 1]!;
    const eps = Math.max(Math.abs(v), Math.abs(prev), 1e-30) * 1e-12;
    if (v - prev > eps) {
      out.push(v);
    }
  }
  return out;
}

/** Above this many values (about 32 MB), series are no longer copied onto a merged X axis. */
export const MAX_ALIGNED_VALUES = 4_000_000;

/** Whether aligning `seriesCount` series over distinct `axes` onto `merged` takes too much memory. */
function exceedsAlignedBudget(
  axes: readonly (readonly number[])[],
  merged: readonly number[],
  seriesCount: number,
): boolean {
  return (
    merged.length * seriesCount > MAX_ALIGNED_VALUES &&
    axes.some((axis) => axis.length !== merged.length)
  );
}

/** Samples of the series at `seriesIndex` (`>= 1`), or `null` when `plotData` has no such series. */
export function seriesSamples(plotData: TranPlotData, seriesIndex: number): SeriesSamples | null {
  if (plotData.samples) return plotData.samples[seriesIndex - 1] ?? null;
  const yValues = plotData.data[seriesIndex];
  return yValues ? { xValues: plotData.xValues, yValues } : null;
}

/**
 * Resample `srcY` (over sorted-ascending `srcX`) onto `targetX` in O(|srcX| + |targetX|) time.
 * Samples outside `[srcX[0], srcX[last]]` or adjacent to missing/non-finite samples yield `null`.
 */
export function resampleSeriesToAxis(
  srcX: readonly number[],
  srcY: ArrayLike<number | null | undefined>,
  targetX: readonly number[],
  log = false,
): (number | null)[] {
  const srcLen = Math.min(srcX.length, srcY.length);
  if (srcLen === 0) return new Array<number | null>(targetX.length).fill(null);

  if (axesEqual(srcX, targetX) && srcY.length >= targetX.length) {
    const exact = new Array<number | null>(targetX.length);
    for (let i = 0; i < targetX.length; i++) exact[i] = finiteNumber(srcY[i]);
    return exact;
  }

  const out = new Array<number | null>(targetX.length);
  const srcMin = srcX[0]!;
  const srcMax = srcX[srcLen - 1]!;
  if (srcLen === 1) {
    const y0 = finiteNumber(srcY[0]);
    for (let i = 0; i < targetX.length; i++) {
      const x = targetX[i]!;
      const eps = Math.max(Math.abs(x), Math.abs(srcMin), 1e-30) * 1e-12;
      out[i] = Math.abs(x - srcMin) <= eps ? y0 : null;
    }
    return out;
  }

  let j = 0;
  for (let i = 0; i < targetX.length; i++) {
    const x = targetX[i]!;
    const epsMin = Math.max(Math.abs(x), Math.abs(srcMin), 1e-30) * 1e-12;
    const epsMax = Math.max(Math.abs(x), Math.abs(srcMax), 1e-30) * 1e-12;
    if (x < srcMin - epsMin || x > srcMax + epsMax) {
      out[i] = null;
      continue;
    }
    if (x <= srcMin + epsMin) {
      out[i] = finiteNumber(srcY[0]);
      continue;
    }
    if (x >= srcMax - epsMax) {
      out[i] = finiteNumber(srcY[srcLen - 1]);
      continue;
    }
    while (j + 1 < srcLen - 1 && srcX[j + 1]! <= x) {
      j++;
    }
    const x0 = srcX[j]!;
    const x1 = srcX[j + 1]!;
    const eps0 = Math.max(Math.abs(x), Math.abs(x0), 1e-30) * 1e-12;
    const eps1 = Math.max(Math.abs(x), Math.abs(x1), 1e-30) * 1e-12;
    if (Math.abs(x - x0) <= eps0) {
      out[i] = finiteNumber(srcY[j]);
      continue;
    }
    if (Math.abs(x1 - x) <= eps1) {
      out[i] = finiteNumber(srcY[j + 1]);
      continue;
    }
    const y0 = finiteNumber(srcY[j]);
    const y1 = finiteNumber(srcY[j + 1]);
    if (y0 === null || y1 === null || x1 <= x0) {
      out[i] = null;
      continue;
    }
    let tFrac: number;
    if (log && x > 0 && x0 > 0 && x1 > 0) {
      const l0 = Math.log10(x0);
      const l1 = Math.log10(x1);
      tFrac = l1 > l0 ? (Math.log10(x) - l0) / (l1 - l0) : 0;
    } else {
      tFrac = (x - x0) / (x1 - x0);
    }
    out[i] = y0 + tFrac * (y1 - y0);
  }
  return out;
}

/**
 * Align `(x, yArrays)` to a common length and reverse all arrays if `x` is descending
 * (e.g. a decreasing `.dc` sweep), since uPlot and binary search require ascending X.
 * Reuses input arrays directly without copying when X is already ascending and lengths match.
 */
function normalizeOrderedArrays<T>(
  axisValues: number[],
  yArrays: readonly (readonly T[])[],
): { xValues: number[]; yArrays: (readonly T[])[] } | null {
  let pointCount = axisValues.length;
  for (const arr of yArrays) {
    if (arr.length < pointCount) pointCount = arr.length;
  }
  if (pointCount === 0) return null;

  const isDescending = pointCount >= 2 && (axisValues[pointCount - 1] ?? 0) < (axisValues[0] ?? 0);

  if (!isDescending) {
    const xValues = axisValues.length === pointCount ? axisValues : axisValues.slice(0, pointCount);
    const alignedY = yArrays.map((arr) =>
      arr.length === pointCount ? arr : arr.slice(0, pointCount),
    );
    return { xValues, yArrays: alignedY };
  }

  const xValues = axisValues.slice(0, pointCount).reverse();
  const alignedY = yArrays.map((arr) => arr.slice(0, pointCount).reverse());
  return { xValues, yArrays: alignedY };
}

/**
 * Convert a `.tran` or `.dc` `SimulationResult` (and optional computed equation traces) into
 * aligned arrays and series metadata for uPlot. Returns `null` when there is no axis or no points.
 */
interface NormalizedStepData {
  step: PlotStepResult;
  origIdx: number;
  xValues: number[];
  traces: PlotTrace[];
  yArrays: (readonly (number | null)[])[];
  computedYMap: Map<number, readonly (number | null)[]>;
}

function collectStepBaseTraces(
  steps: readonly { traces?: readonly PlotTrace[] }[],
): Pick<PlotTrace, "name" | "kind" | "unit">[] {
  const byName = new Map<string, Pick<PlotTrace, "name" | "kind" | "unit">>();
  for (const step of steps) {
    for (const tr of step.traces ?? []) {
      if (!byName.has(tr.name)) {
        byName.set(tr.name, { name: tr.name, kind: tr.kind, unit: tr.unit });
      }
    }
  }
  return [...byName.values()];
}

function buildSteppedPlotData(
  result: PlotSimulationResult,
  computedTraces: readonly ComputedTraceInput[],
): TranPlotData | null {
  const steps = result.steps ?? [];
  const validSteps: NormalizedStepData[] = [];
  for (let origIdx = 0; origIdx < steps.length; origIdx++) {
    const step = steps[origIdx]!;
    if (!step.axis || step.axis.values.length === 0) continue;
    const stepTraces = step.traces ?? [];
    const presentComputed: Array<{ cIdx: number; values: readonly (number | null)[] }> = [];
    computedTraces.forEach((c, cIdx) => {
      const sv = c.stepValues?.[origIdx];
      if (sv && sv.length > 0) {
        presentComputed.push({ cIdx, values: sv });
      }
    });
    const normalized = normalizeOrderedArrays(step.axis.values, [
      ...stepTraces.map((t) => t.values),
      ...presentComputed.map((c) => c.values),
    ]);
    if (!normalized) continue;
    const computedYMap = new Map<number, readonly (number | null)[]>();
    presentComputed.forEach((c, idx) => {
      computedYMap.set(c.cIdx, normalized.yArrays[stepTraces.length + idx]!);
    });
    validSteps.push({
      step,
      origIdx,
      xValues: normalized.xValues,
      traces: stepTraces,
      yArrays: normalized.yArrays,
      computedYMap,
    });
  }
  if (validSteps.length === 0) return null;

  const baseTraces = collectStepBaseTraces(validSteps);
  if (baseTraces.length === 0 && computedTraces.length === 0) return null;

  const stepAxes = validSteps.map((s) => s.xValues);
  const xValues = alignStepAxes(stepAxes);
  if (xValues.length === 0) return null;

  const stepLabels = buildStepLabels(
    validSteps.map((s) => s.step),
    result.sweep,
  );
  const series: PlotSeriesMeta[] = [];
  const seriesCount =
    baseTraces.length * validSteps.length +
    computedTraces.reduce((n, c) => n + (c.stepValues ? validSteps.length : 1), 0);
  const keepOwnSamples = exceedsAlignedBudget(stepAxes, xValues, seriesCount);
  const alignedYArrays: (readonly (number | null)[])[] = [];
  const samples: SeriesSamples[] = [];
  const addValues = (srcX: readonly number[], srcY: readonly (number | null)[] | undefined) => {
    if (keepOwnSamples) {
      samples.push(srcY ? { xValues: srcX, yValues: srcY } : { xValues: [], yValues: [] });
    } else {
      alignedYArrays.push(
        srcY
          ? resampleSeriesToAxis(srcX, srcY, xValues, false)
          : new Array<number | null>(xValues.length).fill(null),
      );
    }
  };

  for (const base of baseTraces) {
    for (let k = 0; k < validSteps.length; k++) {
      const sData = validSteps[k]!;
      const trIdx = sData.traces.findIndex((t) => t.name === base.name);
      const stepLabel = stepLabels[k]!;
      const seriesIdx = series.length;
      series.push({
        seriesIndex: seriesIdx + 1,
        name: formatStepSeriesName(base.name, stepLabel),
        baseName: base.name,
        stepIndex: k,
        stepLabel,
        kind: base.kind,
        unit: base.unit,
        color: TRACE_COLORS[seriesIdx % TRACE_COLORS.length] ?? "#2563eb",
      });
      addValues(sData.xValues, trIdx >= 0 ? sData.yArrays[trIdx] : undefined);
    }
  }

  computedTraces.forEach((computed, cIdx) => {
    if (computed.stepValues) {
      for (let k = 0; k < validSteps.length; k++) {
        const sData = validSteps[k]!;
        const stepLabel = stepLabels[k]!;
        const seriesIdx = series.length;
        series.push({
          seriesIndex: seriesIdx + 1,
          name: formatStepSeriesName(computed.name, stepLabel),
          baseName: computed.name,
          stepIndex: k,
          stepLabel,
          kind: "computed",
          unit: computed.unit,
          color: TRACE_COLORS[seriesIdx % TRACE_COLORS.length] ?? "#2563eb",
          isEquation: true,
        });
        addValues(sData.xValues, sData.computedYMap.get(cIdx));
      }
      return;
    }

    const baseAxis = result.axis?.values ?? validSteps[0]!.step.axis?.values ?? [];
    const normSingle = normalizeOrderedArrays(baseAxis, [computed.values]);
    const seriesIdx = series.length;
    series.push({
      seriesIndex: seriesIdx + 1,
      name: computed.name,
      baseName: computed.name,
      kind: "computed",
      unit: computed.unit,
      color: TRACE_COLORS[seriesIdx % TRACE_COLORS.length] ?? "#2563eb",
      isEquation: true,
    });
    addValues(normSingle?.xValues ?? [], normSingle?.yArrays[0]);
  });

  if (series.length === 0) return null;

  const axisMeta = validSteps[0]!.step.axis ?? result.axis!;
  const xMin = xValues[0] ?? 0;
  const xMax = xValues[xValues.length - 1] ?? xMin;
  const { leftAxis, rightAxis, hasVoltage, hasCurrent } = buildAxesForSeries(series);

  return {
    xLabel: axisLabelFor(axisMeta.name, axisMeta.unit),
    xUnit: axisMeta.unit,
    xLog: false,
    xValues,
    leftAxis,
    rightAxis,
    series,
    data: [xValues, ...alignedYArrays] as uPlot.AlignedData,
    ...(keepOwnSamples ? { samples } : {}),
    xMin,
    xMax,
    hasVoltage,
    hasCurrent,
  };
}

/**
 * Convert a `.tran` or `.dc` `SimulationResult` (and optional computed equation traces) into
 * aligned arrays and series metadata for uPlot. Expands multi-step `.step` sweeps into one series
 * per `(signal, step)` aligned onto a common X grid. Returns `null` when no axis or points exist.
 */
export function buildPlotData(
  result: PlotSimulationResult,
  computedTraces: readonly ComputedTraceInput[] = [],
): TranPlotData | null {
  if (isSteppedResult(result)) {
    const stepped = buildSteppedPlotData(result, computedTraces);
    if (stepped) return stepped;
  }

  const traces = result.traces ?? [];
  if (
    !result.axis ||
    result.axis.values.length === 0 ||
    (traces.length === 0 && computedTraces.length === 0)
  ) {
    return null;
  }

  const allValues: Array<readonly (number | null)[]> = [
    ...traces.map((t) => t.values),
    ...computedTraces.map((t) => t.values),
  ];
  const normalized = normalizeOrderedArrays(result.axis.values, allValues);
  if (!normalized) return null;

  const { xValues, yArrays } = normalized;
  const xMin = xValues[0] ?? 0;
  const xMax = xValues[xValues.length - 1] ?? xMin;

  const series: PlotSeriesMeta[] = [];

  traces.forEach((trace, idx) => {
    series.push({
      seriesIndex: idx + 1,
      name: trace.name,
      kind: trace.kind,
      unit: trace.unit,
      color: TRACE_COLORS[idx % TRACE_COLORS.length] ?? "#2563eb",
    });
  });

  computedTraces.forEach((trace, idx) => {
    const seriesIdx = traces.length + idx;
    series.push({
      seriesIndex: seriesIdx + 1,
      name: trace.name,
      kind: "computed",
      unit: trace.unit,
      color: TRACE_COLORS[seriesIdx % TRACE_COLORS.length] ?? "#2563eb",
      isEquation: true,
    });
  });

  const { leftAxis, rightAxis, hasVoltage, hasCurrent } = buildAxesForSeries(series);

  return {
    xLabel: axisLabelFor(result.axis.name, result.axis.unit),
    xUnit: result.axis.unit,
    xLog: false,
    xValues,
    leftAxis,
    rightAxis,
    series,
    data: [xValues, ...yArrays] as uPlot.AlignedData,
    xMin,
    xMax,
    hasVoltage,
    hasCurrent,
  };
}

/**
 * Convert a multi-step `.op` sweep into `TranPlotData` plotting every trace against the swept
 * parameter or temperature sorted ascending along X. Returns `null` with fewer than 2 steps.
 */
export function buildSteppedOpPlotData(
  result: PlotSimulationResult,
  computedTraces: readonly ComputedTraceInput[] = [],
): TranPlotData | null {
  if (result.analysis !== "op" || !isSteppedResult(result)) return null;
  const sorted = sortSteppedEntries(result.steps!);
  if (sorted.length < 2) return null;

  const baseTraces = collectStepBaseTraces(sorted.map(({ step }) => step));
  if (baseTraces.length === 0 && computedTraces.length === 0) return null;

  const xValues = sorted.map(({ step }) => step.value);
  const xMin = xValues[0] ?? 0;
  const xMax = xValues[xValues.length - 1] ?? xMin;
  const sweep = result.sweep;
  const xUnit = sweep?.unit ?? "";
  const xLabel = sweep
    ? axisLabelFor(sweep.target === "temperature" ? "temp" : sweep.name, sweep.unit)
    : t("plot.axis.step");

  const series: PlotSeriesMeta[] = [];
  const yArrays: (readonly (number | null)[])[] = [];

  baseTraces.forEach((base, idx) => {
    const values = sorted.map(({ step }) => {
      const tr = step.traces?.find((t) => t.name === base.name);
      return tr ? finiteNumber(tr.values[0]) : null;
    });
    series.push({
      seriesIndex: idx + 1,
      name: base.name,
      baseName: base.name,
      kind: base.kind,
      unit: base.unit,
      color: TRACE_COLORS[idx % TRACE_COLORS.length] ?? "#2563eb",
    });
    yArrays.push(values);
  });

  computedTraces.forEach((computed, idx) => {
    const seriesIdx = baseTraces.length + idx;
    const values = xValues.map((_, pointIdx) => finiteNumber(computed.values[pointIdx]));
    series.push({
      seriesIndex: seriesIdx + 1,
      name: computed.name,
      baseName: computed.name,
      kind: "computed",
      unit: computed.unit,
      color: TRACE_COLORS[seriesIdx % TRACE_COLORS.length] ?? "#2563eb",
      isEquation: true,
    });
    yArrays.push(values);
  });

  const { leftAxis, rightAxis, hasVoltage, hasCurrent } = buildAxesForSeries(series);

  return {
    xLabel,
    xUnit,
    xLog: false,
    xValues,
    leftAxis,
    rightAxis,
    series,
    data: [xValues, ...yArrays] as uPlot.AlignedData,
    xMin,
    xMax,
    hasVoltage,
    hasCurrent,
  };
}

function computeAcTraceCurves(
  trace: NonNullable<SimulationResult["traces"]>[number],
  indices: readonly number[],
  gainUnit: BodeGainUnit,
): {
  gains: (number | null)[];
  phases: (number | null)[];
  linearMags: (number | null)[];
} {
  const imag = trace.imag;
  const gains: (number | null)[] = [];
  const phases: (number | null)[] = [];
  const linearMags: (number | null)[] = new Array(indices.length);
  const reVals: (number | null)[] = new Array(indices.length);
  const imVals: (number | null)[] = new Array(indices.length);
  let maxMag = 0;

  for (let k = 0; k < indices.length; k++) {
    const i = indices[k]!;
    const re = finiteNumber(trace.values[i]);
    const im = imag ? finiteNumber(imag[i]) : null;
    if (re === null || im === null) {
      linearMags[k] = null;
      reVals[k] = null;
      imVals[k] = null;
      continue;
    }
    const mag = Math.hypot(re, im);
    if (!Number.isFinite(mag)) {
      linearMags[k] = null;
      reVals[k] = null;
      imVals[k] = null;
      continue;
    }
    linearMags[k] = mag;
    reVals[k] = re;
    imVals[k] = im;
    if (mag > maxMag) maxMag = mag;
  }

  // Suppress phase unwrapping across numerical zeros so rounding noise cannot offset subsequent phase by ±360°.
  const phaseFloor = Math.max(maxMag * 1e-12, 1e-15);
  let prevPhase: number | null = null;

  for (let k = 0; k < indices.length; k++) {
    const mag = linearMags[k]!;
    if (mag === null) {
      gains.push(null);
      phases.push(null);
      continue;
    }
    gains.push(gainUnit === "linear" ? mag : linearToDb(mag));
    if (mag <= phaseFloor) {
      phases.push(null);
      continue;
    }
    let deg = (Math.atan2(imVals[k]!, reVals[k]!) * 180) / Math.PI;
    if (prevPhase !== null) {
      while (deg - prevPhase > 180) deg -= 360;
      while (deg - prevPhase < -180) deg += 360;
    }
    prevPhase = deg;
    phases.push(deg);
  }

  return { gains, phases, linearMags };
}

function positiveAcIndices(
  axis: NonNullable<SimulationResult["axis"]>,
  traces: readonly NonNullable<SimulationResult["traces"]>[number][],
): { xValues: number[]; indices: number[] } | null {
  if (axis.values.length === 0 || traces.length === 0) return null;
  let pointCount = axis.values.length;
  for (const trace of traces) {
    pointCount = Math.min(pointCount, trace.values.length);
  }
  if (pointCount === 0) return null;

  // Keep only strictly positive frequencies because log10(f) requires f > 0.
  const rawX = axis.values.slice(0, pointCount);
  const indices: number[] = [];
  for (let i = 0; i < pointCount; i++) {
    const f = rawX[i];
    if (typeof f === "number" && Number.isFinite(f) && f > 0) indices.push(i);
  }
  if (indices.length === 0) return null;

  if (indices.length >= 2 && (rawX[indices[indices.length - 1]!] ?? 0) < (rawX[indices[0]!] ?? 0)) {
    indices.reverse();
  }
  return { xValues: indices.map((i) => rawX[i]!), indices };
}

function buildSteppedBodePlotData(
  result: SimulationResult,
  gainUnit: BodeGainUnit,
): BodePlotData | null {
  interface AcStepPrepared {
    step: NonNullable<SimulationResult["steps"]>[number];
    axis: NonNullable<SimulationResult["axis"]>;
    xValues: number[];
    curves: Map<string, ReturnType<typeof computeAcTraceCurves>>;
    traces: NonNullable<SimulationResult["traces"]>;
  }

  const prepared: AcStepPrepared[] = [];
  for (const step of result.steps ?? []) {
    const stepTraces = step.traces ?? [];
    if (!step.axis || stepTraces.length === 0) continue;
    const pos = positiveAcIndices(step.axis, stepTraces);
    if (!pos) continue;
    const curves = new Map<string, ReturnType<typeof computeAcTraceCurves>>();
    for (const tr of stepTraces) {
      curves.set(tr.name, computeAcTraceCurves(tr, pos.indices, gainUnit));
    }
    prepared.push({ step, axis: step.axis, xValues: pos.xValues, curves, traces: stepTraces });
  }
  if (prepared.length === 0) return null;

  const baseTraces = collectStepBaseTraces(prepared as readonly { traces?: PlotTrace[] }[]);
  if (baseTraces.length === 0) return null;

  const xValues = alignStepAxes(prepared.map((p) => p.xValues));
  if (xValues.length === 0) return null;

  const stepLabels = buildStepLabels(
    prepared.map((p) => p.step),
    result.sweep,
  );
  const xMin = xValues[0] ?? 1;
  const xMax = xValues[xValues.length - 1] ?? xMin;
  const firstAxis = prepared[0]!.axis;
  const xLabel = axisLabelFor(firstAxis.name, firstAxis.unit);

  const gainArrays: (number | null)[][] = [];
  const phaseArrays: (number | null)[][] = [];
  const linearMagnitudes: (number | null)[][] = [];
  const gainSeries: PlotSeriesMeta[] = [];
  const phaseSeries: PlotSeriesMeta[] = [];
  const missingY = () => new Array<number | null>(xValues.length).fill(null);
  const exactGrids = prepared.map((p) => axesEqual(p.xValues, xValues));

  for (const base of baseTraces) {
    const isCurrent = base.kind === "current" || base.unit === "A";
    const traceGainUnit: PlotUnit = gainUnit === "linear" ? (isCurrent ? "A" : "V/V") : "dB";

    for (let k = 0; k < prepared.length; k++) {
      const p = prepared[k]!;
      const curve = p.curves.get(base.name);
      const exactGrid = exactGrids[k]!;
      let gains: (number | null)[];
      let phases: (number | null)[];
      let linearMags: (number | null)[];

      if (!curve) {
        gains = missingY();
        phases = missingY();
        linearMags = missingY();
      } else if (exactGrid) {
        gains = curve.gains;
        phases = curve.phases;
        linearMags = curve.linearMags;
      } else {
        linearMags = resampleSeriesToAxis(p.xValues, curve.linearMags, xValues, true);
        gains =
          gainUnit === "linear"
            ? linearMags
            : linearMags.map((m) => (m === null ? null : linearToDb(m)));
        phases = resampleSeriesToAxis(p.xValues, curve.phases, xValues, true);
      }

      const stepLabel = stepLabels[k]!;
      const seriesIdx = gainSeries.length;
      const color = TRACE_COLORS[seriesIdx % TRACE_COLORS.length] ?? "#2563eb";
      const seriesName = formatStepSeriesName(base.name, stepLabel);

      gainArrays.push(gains);
      phaseArrays.push(phases);
      linearMagnitudes.push(linearMags);
      gainSeries.push({
        seriesIndex: seriesIdx + 1,
        name: seriesName,
        baseName: base.name,
        stepIndex: k,
        stepLabel,
        kind: base.kind,
        unit: traceGainUnit,
        color,
      });
      phaseSeries.push({
        seriesIndex: seriesIdx + 1,
        name: seriesName,
        baseName: base.name,
        stepIndex: k,
        stepLabel,
        kind: base.kind,
        unit: "°",
        color,
      });
    }
  }

  const gainAxes =
    gainUnit === "linear"
      ? buildAxesForSeries(gainSeries)
      : {
          leftAxis: { scale: "dB" as const, label: t("plot.axis.gainDb") },
          rightAxis: null,
          hasVoltage: false,
          hasCurrent: false,
        };
  const hasVoltageTrace = baseTraces.some((tr) => tr.kind !== "current" && tr.unit !== "A");
  const hasCurrentTrace = baseTraces.some((tr) => tr.kind === "current" || tr.unit === "A");

  return {
    linearMagnitudes,
    gain: {
      xLabel,
      xUnit: firstAxis.unit,
      xLog: true,
      xValues,
      leftAxis: gainAxes.leftAxis,
      rightAxis: gainAxes.rightAxis,
      series: gainSeries,
      data: [xValues, ...gainArrays],
      xMin,
      xMax,
      hasVoltage: gainUnit === "linear" ? hasVoltageTrace : true,
      hasCurrent: gainUnit === "linear" ? hasCurrentTrace : false,
    },
    phase: {
      xLabel,
      xUnit: firstAxis.unit,
      xLog: true,
      xValues,
      leftAxis: { scale: "°", label: t("plot.axis.phase") },
      rightAxis: null,
      series: phaseSeries,
      data: [xValues, ...phaseArrays],
      xMin,
      xMax,
      hasVoltage: true,
      hasCurrent: false,
    },
  };
}

/**
 * Convert an `.ac` `SimulationResult` into linked Gain (`dB` or linear `V/V`) and Phase (`°`)
 * datasets on a logarithmic frequency axis. Phase is unwrapped across adjacent frequencies per step.
 */
export function buildBodePlotData(
  result: SimulationResult,
  gainUnit: BodeGainUnit = "db",
): BodePlotData | null {
  if (isSteppedResult(result)) {
    const stepped = buildSteppedBodePlotData(result, gainUnit);
    if (stepped) return stepped;
  }

  const traces = result.traces ?? [];
  if (!result.axis) return null;
  const pos = positiveAcIndices(result.axis, traces);
  if (!pos) return null;

  const { xValues, indices } = pos;
  const xMin = xValues[0] ?? 1;
  const xMax = xValues[xValues.length - 1] ?? xMin;
  const xLabel = axisLabelFor(result.axis.name, result.axis.unit);

  const gainArrays: (number | null)[][] = [];
  const phaseArrays: (number | null)[][] = [];
  const linearMagnitudes: (number | null)[][] = [];
  const gainSeries: PlotSeriesMeta[] = [];
  const phaseSeries: PlotSeriesMeta[] = [];

  traces.forEach((trace, idx) => {
    const color = TRACE_COLORS[idx % TRACE_COLORS.length] ?? "#2563eb";
    const isCurrent = trace.kind === "current" || trace.unit === "A";
    const traceGainUnit: PlotUnit = gainUnit === "linear" ? (isCurrent ? "A" : "V/V") : "dB";
    const { gains, phases, linearMags } = computeAcTraceCurves(trace, indices, gainUnit);

    gainArrays.push(gains);
    phaseArrays.push(phases);
    linearMagnitudes.push(linearMags);
    gainSeries.push({
      seriesIndex: idx + 1,
      name: trace.name,
      kind: trace.kind,
      unit: traceGainUnit,
      color,
    });
    phaseSeries.push({
      seriesIndex: idx + 1,
      name: trace.name,
      kind: trace.kind,
      unit: "°",
      color,
    });
  });

  const gainAxes =
    gainUnit === "linear"
      ? buildAxesForSeries(gainSeries)
      : {
          leftAxis: { scale: "dB" as const, label: t("plot.axis.gainDb") },
          rightAxis: null,
          hasVoltage: false,
          hasCurrent: false,
        };
  const hasVoltageTrace = traces.some((tr) => tr.kind !== "current" && tr.unit !== "A");
  const hasCurrentTrace = traces.some((tr) => tr.kind === "current" || tr.unit === "A");

  return {
    linearMagnitudes,
    gain: {
      xLabel,
      xUnit: result.axis.unit,
      xLog: true,
      xValues,
      leftAxis: gainAxes.leftAxis,
      rightAxis: gainAxes.rightAxis,
      series: gainSeries,
      data: [xValues, ...gainArrays],
      xMin,
      xMax,
      hasVoltage: gainUnit === "linear" ? hasVoltageTrace : true,
      hasCurrent: gainUnit === "linear" ? hasCurrentTrace : false,
    },
    phase: {
      xLabel,
      xUnit: result.axis.unit,
      xLog: true,
      xValues,
      leftAxis: { scale: "°", label: t("plot.axis.phase") },
      rightAxis: null,
      series: phaseSeries,
      data: [xValues, ...phaseArrays],
      xMin,
      xMax,
      hasVoltage: true,
      hasCurrent: false,
    },
  };
}

/**
 * Compute group delay `τ_g(ω) = -dφ/dω` (in seconds) from strictly increasing frequencies
 * (`freqsHz`) and unwrapped phase angles (`phasesDeg`). Uses a 2nd-order Lagrange derivative on
 * non-uniform grids for interior points, falling back to one-sided differences at boundaries or
 * next to missing/null phase samples.
 */
export function computeGroupDelay(
  freqsHz: readonly number[],
  phasesDeg: ArrayLike<number | null | undefined>,
): (number | null)[] {
  const n = Math.min(freqsHz.length, phasesDeg.length);
  const out = new Array<number | null>(n).fill(null);
  if (n < 2) return out;

  const degToRad = Math.PI / 180;
  const twoPi = 2 * Math.PI;
  const omega = new Array<number | null>(n);
  const phi = new Array<number | null>(n);
  for (let i = 0; i < n; i++) {
    const f = finiteNumber(freqsHz[i]);
    const p = finiteNumber(phasesDeg[i]);
    omega[i] = f !== null && f > 0 ? twoPi * f : null;
    phi[i] = p !== null ? p * degToRad : null;
  }

  for (let i = 0; i < n; i++) {
    const w = omega[i] ?? null;
    const p = phi[i] ?? null;
    if (w === null || p === null) continue;

    const wPrev = i > 0 ? (omega[i - 1] ?? null) : null;
    const pPrev = i > 0 ? (phi[i - 1] ?? null) : null;
    const wNext = i + 1 < n ? (omega[i + 1] ?? null) : null;
    const pNext = i + 1 < n ? (phi[i + 1] ?? null) : null;

    const hasPrev = wPrev !== null && pPrev !== null && w > wPrev;
    const hasNext = wNext !== null && pNext !== null && wNext > w;

    if (hasPrev && hasNext) {
      const hMinus = w - wPrev;
      const hPlus = wNext - w;
      const dPhi =
        (hPlus * ((p - pPrev) / hMinus) + hMinus * ((pNext - p) / hPlus)) / (hMinus + hPlus);
      out[i] = Number.isFinite(dPhi) ? -dPhi : null;
    } else if (hasNext) {
      const dPhi = (pNext - p) / (wNext - w);
      out[i] = Number.isFinite(dPhi) ? -dPhi : null;
    } else if (hasPrev) {
      const dPhi = (p - pPrev) / (w - wPrev);
      out[i] = Number.isFinite(dPhi) ? -dPhi : null;
    }
  }
  return out;
}

/**
 * Convert an `.ac` `SimulationResult` (single or multi-step `.step`) into a log-frequency
 * group-delay dataset (`τ_g = -dφ/dω` in seconds) compatible with `TranChart`.
 */
export function buildGroupDelayPlotData(result: SimulationResult): TranPlotData | null {
  const bode = buildBodePlotData(result, "db");
  if (!bode || bode.phase.xValues.length < 2) return null;

  const delaySeries: PlotSeriesMeta[] = [];
  const delayArrays: (number | null)[][] = [];

  for (const s of bode.phase.series) {
    const phaseArr = bode.phase.data[s.seriesIndex];
    const delays = phaseArr
      ? computeGroupDelay(bode.phase.xValues, phaseArr)
      : new Array<number | null>(bode.phase.xValues.length).fill(null);
    delaySeries.push({
      ...s,
      unit: "s",
    });
    delayArrays.push(delays);
  }

  return {
    xLabel: bode.phase.xLabel,
    xUnit: bode.phase.xUnit,
    xLog: true,
    xValues: bode.phase.xValues,
    leftAxis: { scale: "s", label: t("plot.axis.groupDelay") },
    rightAxis: null,
    series: delaySeries,
    data: [bode.phase.xValues, ...delayArrays],
    xMin: bode.phase.xMin,
    xMax: bode.phase.xMax,
    hasVoltage: true,
    hasCurrent: false,
  };
}

export interface NyquistPoint {
  freq: number;
  re: number;
  im: number;
}

export interface NyquistSeriesData {
  name: string;
  baseName?: string;
  stepIndex?: number;
  stepLabel?: string;
  kind: "voltage" | "current" | "computed";
  unit: PlotUnit;
  color: string;
  points: (NyquistPoint | null)[];
}

export interface NyquistPlotData {
  series: NyquistSeriesData[];
}

export interface NyquistBounds {
  reMin: number;
  reMax: number;
  imMin: number;
  imMax: number;
}

/**
 * Convert an `.ac` `SimulationResult` (single or multi-step `.step`) into complex-plane
 * Nyquist series `(Re, Im)` ordered by ascending frequency, matching `buildBodePlotData` colors.
 */
export function buildNyquistData(result: SimulationResult): NyquistPlotData | null {
  if (isSteppedResult(result)) {
    const prepared: Array<{
      step: NonNullable<SimulationResult["steps"]>[number];
      xValues: number[];
      indices: number[];
      traces: NonNullable<SimulationResult["traces"]>;
    }> = [];
    for (const step of result.steps ?? []) {
      const stepTraces = step.traces ?? [];
      if (!step.axis || stepTraces.length === 0) continue;
      const pos = positiveAcIndices(step.axis, stepTraces);
      if (!pos) continue;
      prepared.push({ step, xValues: pos.xValues, indices: pos.indices, traces: stepTraces });
    }
    if (prepared.length > 0) {
      const baseTraces = collectStepBaseTraces(prepared as readonly { traces?: PlotTrace[] }[]);
      if (baseTraces.length === 0) return null;
      const stepLabels = buildStepLabels(
        prepared.map((p) => p.step),
        result.sweep,
      );
      const series: NyquistSeriesData[] = [];
      for (const base of baseTraces) {
        for (let k = 0; k < prepared.length; k++) {
          const p = prepared[k]!;
          const tr = p.traces.find((item) => item.name === base.name);
          const points: (NyquistPoint | null)[] = tr
            ? p.indices.map((rawIdx, posIdx) => {
                const re = finiteNumber(tr.values[rawIdx]);
                const im = tr.imag ? finiteNumber(tr.imag[rawIdx]) : null;
                if (re === null || im === null) return null;
                return { freq: p.xValues[posIdx]!, re, im };
              })
            : [];
          const stepLabel = stepLabels[k]!;
          const seriesIdx = series.length;
          series.push({
            name: formatStepSeriesName(base.name, stepLabel),
            baseName: base.name,
            stepIndex: k,
            stepLabel,
            kind: base.kind,
            unit: base.unit,
            color: TRACE_COLORS[seriesIdx % TRACE_COLORS.length] ?? "#2563eb",
            points,
          });
        }
      }
      return series.length > 0 ? { series } : null;
    }
  }

  const traces = result.traces ?? [];
  if (!result.axis) return null;
  const pos = positiveAcIndices(result.axis, traces);
  if (!pos) return null;

  const series: NyquistSeriesData[] = traces.map((tr, idx) => ({
    name: tr.name,
    kind: tr.kind,
    unit: tr.unit,
    color: TRACE_COLORS[idx % TRACE_COLORS.length] ?? "#2563eb",
    points: pos.indices.map((rawIdx, posIdx) => {
      const re = finiteNumber(tr.values[rawIdx]);
      const im = tr.imag ? finiteNumber(tr.imag[rawIdx]) : null;
      if (re === null || im === null) return null;
      return { freq: pos.xValues[posIdx]!, re, im };
    }),
  }));

  return series.length > 0 ? { series } : null;
}

/**
 * Compute padded `(Re, Im)` viewport bounds for visible Nyquist series.
 */
export function computeNyquistBounds(
  nyquist: NyquistPlotData,
  visibleNames: ReadonlySet<string>,
): NyquistBounds | null {
  let reMin = Infinity;
  let reMax = -Infinity;
  let imMin = Infinity;
  let imMax = -Infinity;

  for (const s of nyquist.series) {
    if (!visibleNames.has(s.name)) continue;
    for (const pt of s.points) {
      if (!pt) continue;
      if (pt.re < reMin) reMin = pt.re;
      if (pt.re > reMax) reMax = pt.re;
      if (pt.im < imMin) imMin = pt.im;
      if (pt.im > imMax) imMax = pt.im;
    }
  }
  if (!Number.isFinite(reMin) || !Number.isFinite(imMin)) return null;

  const reSpan = reMax - reMin;
  const imSpan = imMax - imMin;
  const rePad = reSpan > 0 ? reSpan * 0.1 : Math.max(Math.abs(reMin) * 0.2, 0.5);
  const imPad = imSpan > 0 ? imSpan * 0.1 : Math.max(Math.abs(imMin) * 0.2, 0.5);
  return {
    reMin: reMin - rePad,
    reMax: reMax + rePad,
    imMin: imMin - imPad,
    imMax: imMax + imPad,
  };
}

/**
 * Build RFC 4180 CSV content for visible Nyquist traces (`Fréquence (Hz)`, `Re`, `Im`).
 */
export function buildNyquistCsv(
  nyquist: NyquistPlotData,
  visibleNames: ReadonlySet<string>,
): string | null {
  const visible = nyquist.series.filter((s) => visibleNames.has(s.name));
  if (visible.length === 0) return null;

  const freqSet = new Set<number>();
  const lookup = visible.map((s) => {
    const byFreq = new Map<number, NyquistPoint>();
    for (const pt of s.points) {
      if (!pt) continue;
      freqSet.add(pt.freq);
      byFreq.set(pt.freq, pt);
    }
    return byFreq;
  });
  if (freqSet.size === 0) return null;

  const freqs = [...freqSet].sort((a, b) => a - b);
  const headerCells = [csvCell(axisLabelFor("frequency", "Hz"))];
  for (const s of visible) {
    headerCells.push(
      csvCell(s.unit ? `${s.name} Re (${s.unit})` : `${s.name} Re`),
      csvCell(s.unit ? `${s.name} Im (${s.unit})` : `${s.name} Im`),
    );
  }
  const rows = freqs.map((f) => {
    const cells = [formatCsvNumber(f)];
    for (const byFreq of lookup) {
      const pt = byFreq.get(f);
      cells.push(formatCsvNumber(pt?.re), formatCsvNumber(pt?.im));
    }
    return cells.join(",");
  });
  return [headerCells.join(","), ...rows].join("\n");
}

/**
 * Return the index of the sample in sorted ascending `xValues` closest to `targetX`.
 * When `log` is true, distances are compared in log10 space (for Bode frequency axes).
 */
export function nearestIndex(xValues: readonly number[], targetX: number, log = false): number {
  const n = xValues.length;
  if (n <= 1) return 0;
  if (targetX <= (xValues[0] ?? 0)) return 0;
  if (targetX >= (xValues[n - 1] ?? 0)) return n - 1;

  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((xValues[mid] ?? 0) <= targetX) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const xLo = xValues[lo] ?? 0;
  const xHi = xValues[hi] ?? 0;
  if (log && targetX > 0 && xLo > 0 && xHi > 0) {
    const dLo = Math.abs(Math.log10(targetX) - Math.log10(xLo));
    const dHi = Math.abs(Math.log10(xHi) - Math.log10(targetX));
    return dLo <= dHi ? lo : hi;
  }
  return Math.abs(targetX - xLo) <= Math.abs(xHi - targetX) ? lo : hi;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function interpolateSeriesValue(
  xValues: readonly number[],
  yValues: ArrayLike<number | null | undefined>,
  x: number,
  log: boolean,
  yLog: boolean,
  skipNonPositiveY: boolean,
): number | null {
  if (!Number.isFinite(x)) return null;
  const n = Math.min(xValues.length, yValues.length);
  if (n === 0) return null;

  const usableY = (v: unknown): number | null => {
    const num = finiteNumber(v);
    return num === null || (skipNonPositiveY && num <= 0) ? null : num;
  };

  const firstX = xValues[0];
  const lastX = xValues[n - 1];
  if (
    firstX === undefined ||
    lastX === undefined ||
    !Number.isFinite(firstX) ||
    !Number.isFinite(lastX)
  ) {
    return null;
  }
  if (x < firstX || x > lastX) return null;
  if (n === 1) return x === firstX ? usableY(yValues[0]) : null;

  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((xValues[mid] ?? 0) <= x) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const x0 = xValues[lo];
  const x1 = xValues[hi];
  if (x0 === undefined || x1 === undefined || !Number.isFinite(x0) || !Number.isFinite(x1)) {
    return null;
  }
  if (x === x0) return usableY(yValues[lo]);
  if (x === x1) return usableY(yValues[hi]);

  const y0 = usableY(yValues[lo]);
  const y1 = usableY(yValues[hi]);
  if (y0 === null || y1 === null) return null;
  if (x1 === x0) return y0;

  const t =
    log && x > 0 && x0 > 0 && x1 > 0
      ? (Math.log10(x) - Math.log10(x0)) / (Math.log10(x1) - Math.log10(x0))
      : (x - x0) / (x1 - x0);
  if (yLog && y0 > 0 && y1 > 0) {
    return 10 ** (Math.log10(y0) + t * (Math.log10(y1) - Math.log10(y0)));
  }
  return y0 + t * (y1 - y0);
}

/**
 * Linearly interpolate `yValues` at continuous `x` over sorted ascending `xValues`.
 * When `log` is true and endpoints are strictly positive, interpolates linearly in `log10(x)`.
 * When `yLog` is true and both enclosing values are strictly positive, interpolates `log10(y)`,
 * so the value lies on the straight segment drawn on a logarithmic Y axis.
 * Returns `null` when `x` is out of bounds or enclosing samples are missing/non-finite.
 */
export function interpolateAt(
  xValues: readonly number[],
  yValues: ArrayLike<number | null | undefined>,
  x: number,
  log = false,
  yLog = false,
): number | null {
  return interpolateSeriesValue(xValues, yValues, x, log, yLog, false);
}

/**
 * Same as `interpolateAt`, except that on a logarithmic Y axis (`yLog === true`) any `<= 0` sample
 * is treated as a gap so cursor dots are not drawn in mid-air where the trace is broken.
 */
export function interpolateDrawnAt(
  xValues: readonly number[],
  yValues: ArrayLike<number | null | undefined>,
  x: number,
  log = false,
  yLog = false,
): number | null {
  return interpolateSeriesValue(xValues, yValues, x, log, yLog, yLog);
}

/**
 * Value of one series at `x`, interpolated between its samples (`null` outside of them).
 * With `drawn`, a `<= 0` sample on a logarithmic Y axis is a gap, as for `interpolateDrawnAt`.
 */
export function seriesValueAt(
  plotData: TranPlotData,
  seriesIndex: number,
  x: number,
  drawn = false,
): number | null {
  const own = seriesSamples(plotData, seriesIndex);
  if (!own) return null;
  const interpolate = drawn ? interpolateDrawnAt : interpolateAt;
  return interpolate(
    own.xValues,
    own.yValues,
    snapToEnds(own.xValues, x),
    plotData.xLog,
    plotData.yLog,
  );
}

/**
 * Steps end on the same time point up to rounding: bring `x` back to the first or last sample when
 * it is within that rounding, as `resampleSeriesToAxis` does, so a cursor there reads a value.
 */
function snapToEnds(xValues: readonly number[], x: number): number {
  for (const end of [xValues[0], xValues[xValues.length - 1]]) {
    if (end !== undefined && Math.abs(x - end) <= Math.max(Math.abs(x), Math.abs(end)) * 1e-12) {
      return end;
    }
  }
  return x;
}

export type CursorInputResult =
  { kind: "x"; value: number } | { kind: "y"; value: number; unit: PlotUnit } | { error: string };

export interface CursorInputContext {
  xUnit: string;
  yUnits?: readonly PlotUnit[];
}

const NO_SI_PREFIX_UNITS = new Set(["dB", "°", "°C", "V/V"]);
const UNIT_INPUT_RE =
  /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(?:\s*(meg|[afpnumkgt])([va]\/(?:√hz|sqrt\(hz\))|v\/v|v\/s|a\/s|w\/s|v[·.*]s|a[·.*]s|hz|db|ohm|ω|\u2126|°c|°|j|v|a|w|s|f|h)|\s*([va]\/(?:√hz|sqrt\(hz\))|v\/v|v\/s|a\/s|w\/s|v[·.*]s|a[·.*]s|hz|db|ohm|ω|\u2126|°c|°|j|v|a|w|s|f|h))$/i;

function canonicalUnit(rawUnit: string): PlotUnit | null {
  switch (rawUnit.toLowerCase()) {
    case "v/√hz":
    case "v/sqrt(hz)":
      return "V/√Hz";
    case "a/√hz":
    case "a/sqrt(hz)":
      return "A/√Hz";
    case "v/v":
      return "V/V";
    case "v/s":
      return "V/s";
    case "a/s":
      return "A/s";
    case "w/s":
      return "W/s";
    case "v·s":
    case "v.s":
    case "v*s":
      return "V·s";
    case "a·s":
    case "a.s":
    case "a*s":
      return "A·s";
    case "hz":
      return "Hz";
    case "db":
      return "dB";
    case "ohm":
    case "ω":
      return "Ω";
    case "f":
      return "F";
    case "h":
      return "H";
    case "°c":
      return "°C";
    case "°":
      return "°";
    case "j":
      return "J";
    case "v":
      return "V";
    case "a":
      return "A";
    case "w":
      return "W";
    case "s":
      return "s";
    default:
      return null;
  }
}

/**
 * Parse a numeric cursor input with optional SI suffix and unit (e.g. `5ms`, `4,5ms`, `5V`,
 * `10mA`, `1kHz`, `-3dB`, `0,707 V/V`, `25°C`, `100nF`, `-45°`, `5nV/√Hz` or `5nV/sqrt(Hz)`). Bare
 * numbers or numbers matching
 * `xUnit` target an X position; values ending with a trace unit target a Y level crossing.
 */
export function parseCursorInput(
  raw: string,
  expected: string | CursorInputContext,
): CursorInputResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { error: t("plot.cursor.emptyInput") };
  }

  const xUnit = typeof expected === "string" ? expected : expected.xUnit;
  const defaultYUnits: readonly PlotUnit[] =
    xUnit.toLowerCase() === "hz" ? ["dB", "V/V", "°"] : ["V", "A"];
  const yUnits = typeof expected === "string" ? defaultYUnits : (expected.yUnits ?? defaultYUnits);

  const normalized = trimmed.replace(/,/g, ".").replace(/[µμ]/g, "u");
  const match = UNIT_INPUT_RE.exec(normalized);
  // Keep bare `f` as the femto SI suffix (1e-15) unless the chart axis itself uses Farads.
  const isBareFemtoConflict = Boolean(
    match &&
    !match[2] &&
    (match[3] ?? match[4])?.toLowerCase() === "f" &&
    xUnit.toLowerCase() !== "f" &&
    !yUnits.includes("F"),
  );

  if (match && !isBareFemtoConflict) {
    const num = match[1]!;
    const prefix = match[2] ?? "";
    const unitRaw = (match[3] ?? match[4])!;
    const unit = canonicalUnit(unitRaw);
    if (!unit) {
      return { error: t("plot.cursor.invalidValue", { value: trimmed }) };
    }
    if (prefix && NO_SI_PREFIX_UNITS.has(unit)) {
      return { error: t("plot.cursor.noPrefixAllowed", { value: trimmed, unit }) };
    }
    // Before an explicit unit (e.g. "5MHz", "2MV"), uppercase "M" means mega (1e6), while "m" stays milli (1e-3).
    // Handle atto ("a", 1e-18) locally so `.noise` cursor jumps work without relying on store parsing.
    let value: number | null;
    if (prefix.toLowerCase() === "a") {
      const base = parseSpiceNumber(num);
      value = base === null ? null : base * 1e-18;
    } else {
      const spicePrefix = prefix === "M" ? "meg" : prefix;
      value = parseSpiceNumber(`${num}${spicePrefix}`);
    }
    if (value === null) {
      return { error: t("plot.cursor.invalidValue", { value: trimmed }) };
    }

    if (unit.toLowerCase() === xUnit.toLowerCase()) {
      return { kind: "x", value };
    }
    if (yUnits.includes(unit as PlotUnit)) {
      return { kind: "y", value, unit: unit as PlotUnit };
    }
    return { error: t("plot.cursor.wrongUnit", { unit }) };
  }

  const value = parseSpiceNumber(normalized);
  if (value === null) {
    return { error: t("plot.cursor.invalidValue", { value: trimmed }) };
  }
  return { kind: "x", value };
}

export type CrossingDirection = "next" | "prev";
export type CrossingEdge = "both" | "rising" | "falling";

export type CrossingResult = { status: "found"; x: number; wrapped?: true } | { status: "never" };

/**
 * Find the next or previous exact X crossing where `yValues` crosses `targetY` relative to `fromX`,
 * using linear interpolation between enclosing samples (or log10 interpolation when `log` is true).
 * When `yLog` is true and the level and both samples are positive, the level is placed in
 * `log10(y)`, matching the segments drawn on a logarithmic Y axis (and `interpolateAt`).
 */
export function findCrossing(
  xValues: readonly number[],
  yValues: ArrayLike<number | null | undefined>,
  targetY: number,
  fromX: number,
  direction: CrossingDirection = "next",
  edge: CrossingEdge = "both",
  log = false,
  yLog = false,
): CrossingResult {
  if (!Number.isFinite(targetY) || !Number.isFinite(fromX)) return { status: "never" };
  const n = Math.min(xValues.length, yValues.length);
  if (n === 0) return { status: "never" };

  const xFirst = finiteNumber(xValues[0]);
  const xLast = finiteNumber(xValues[n - 1]);
  const span = xFirst !== null && xLast !== null ? Math.abs(xLast - xFirst) : 0;
  const dedupEps = Math.max(span, 1e-30) * 1e-12;

  const crossings: number[] = [];
  const pushCrossing = (xCross: number) => {
    const prev = crossings[crossings.length - 1];
    if (prev !== undefined && Math.abs(xCross - prev) <= dedupEps) return;
    crossings.push(xCross);
  };

  let i = 0;
  while (i < n) {
    const x0 = finiteNumber(xValues[i]);
    const y0 = finiteNumber(yValues[i]);
    if (x0 === null || y0 === null) {
      i++;
      continue;
    }

    const d0 = y0 - targetY;
    if (d0 === 0) {
      // Group contiguous vertices at targetY so vertex/plateau touches are evaluated once.
      let j = i;
      while (j + 1 < n) {
        const xCurr = finiteNumber(xValues[j]);
        const xNext = finiteNumber(xValues[j + 1]);
        const yNext = finiteNumber(yValues[j + 1]);
        if (xCurr === null || xNext === null || xNext < xCurr || yNext !== targetY) break;
        j++;
      }

      const prevX = i > 0 ? finiteNumber(xValues[i - 1]) : null;
      const prevY = i > 0 && prevX !== null && prevX <= x0 ? finiteNumber(yValues[i - 1]) : null;
      const xRunEnd = finiteNumber(xValues[j])!;
      const nextX = j + 1 < n ? finiteNumber(xValues[j + 1]) : null;
      const nextY =
        j + 1 < n && nextX !== null && nextX >= xRunEnd ? finiteNumber(yValues[j + 1]) : null;

      const prevD = prevY !== null ? prevY - targetY : null;
      const nextD = nextY !== null ? nextY - targetY : null;

      if (prevD !== null && nextD !== null) {
        if (prevD < 0 && nextD > 0) {
          if (edge === "both" || edge === "rising") pushCrossing(x0);
        } else if (prevD > 0 && nextD < 0) {
          if (edge === "both" || edge === "falling") pushCrossing(x0);
        } else if (edge === "both") {
          // Tangent extremum touch (same side before and after): never rising or falling.
          pushCrossing(x0);
        }
      } else if (edge === "both") {
        pushCrossing(x0);
      }

      i = j + 1;
      continue;
    }

    if (i + 1 < n) {
      const x1 = finiteNumber(xValues[i + 1]);
      const y1 = finiteNumber(yValues[i + 1]);
      if (x1 !== null && y1 !== null && x1 >= x0) {
        const d1 = y1 - targetY;
        if ((d0 < 0 && d1 > 0) || (d0 > 0 && d1 < 0)) {
          const segEdge: "rising" | "falling" = d1 > d0 ? "rising" : "falling";
          if (edge === "both" || edge === segEdge) {
            const t =
              yLog && targetY > 0 && y0 > 0 && y1 > 0
                ? (Math.log10(targetY) - Math.log10(y0)) / (Math.log10(y1) - Math.log10(y0))
                : (targetY - y0) / (y1 - y0);
            let xCross: number;
            if (log && x0 > 0 && x1 > 0) {
              const l0 = Math.log10(x0);
              const l1 = Math.log10(x1);
              xCross = 10 ** (l0 + t * (l1 - l0));
            } else {
              xCross = x0 + t * (x1 - x0);
            }
            pushCrossing(xCross);
          }
        }
      }
    }
    i++;
  }

  if (crossings.length === 0) return { status: "never" };

  // Past the last crossing, "next" wraps around to the first one (and "prev" to the last one).
  const eps = Math.max(Math.abs(fromX), span, 1e-30) * 1e-9;
  if (direction === "next") {
    const found = crossings.find((c) => c > fromX + eps);
    return found !== undefined
      ? { status: "found", x: found }
      : { status: "found", x: crossings[0]!, wrapped: true };
  }
  for (let i = crossings.length - 1; i >= 0; i--) {
    if (crossings[i]! < fromX - eps) {
      return { status: "found", x: crossings[i]! };
    }
  }
  return { status: "found", x: crossings[crossings.length - 1]!, wrapped: true };
}

export interface CursorTargetSeries {
  name: string;
  unit: PlotUnit;
  xValues: readonly number[];
  yValues: ArrayLike<number | null | undefined>;
  xLog: boolean;
  /** Logarithmic Y axis: a level jump lands where the drawn log segment reaches the level. */
  yLog?: boolean;
}

export type CursorJumpResult = { x: number; matchedTraceName?: string } | { error: string };

/**
 * Resolve a typed cursor input (X coordinate or Y level crossing) into a concrete X position
 * or a user-facing French validation error without moving the cursor.
 */
export function resolveCursorJump(params: {
  rawInput: string;
  xUnit: string;
  xMin: number;
  xMax: number;
  fromX: number;
  direction: CrossingDirection;
  edge: CrossingEdge;
  targetSeries: readonly CursorTargetSeries[];
  availableYUnits?: readonly PlotUnit[];
  preferredTraceName?: string;
}): CursorJumpResult {
  const {
    rawInput,
    xUnit,
    xMin,
    xMax,
    fromX,
    direction,
    edge,
    targetSeries,
    availableYUnits,
    preferredTraceName,
  } = params;

  const yUnits = availableYUnits ?? Array.from(new Set(targetSeries.map((s) => s.unit)));
  const parsed = parseCursorInput(rawInput, { xUnit, yUnits });
  if ("error" in parsed) return { error: parsed.error };

  if (parsed.kind === "x") {
    if (parsed.value < xMin) {
      return {
        error: t("plot.cursor.beforeStart", {
          value: formatSI(parsed.value, xUnit),
          min: formatSI(xMin, xUnit),
        }),
      };
    }
    if (parsed.value > xMax) {
      return {
        error: t("plot.cursor.afterEnd", {
          value: formatSI(parsed.value, xUnit),
          max: formatSI(xMax, xUnit),
        }),
      };
    }
    return { x: parsed.value };
  }

  const chosen =
    targetSeries.find((s) => s.name === preferredTraceName && s.unit === parsed.unit) ??
    targetSeries.find((s) => s.unit === parsed.unit);
  if (!chosen) {
    return { error: t("plot.cursor.noVisibleTrace", { unit: parsed.unit }) };
  }

  const crossing = findCrossing(
    chosen.xValues,
    chosen.yValues,
    parsed.value,
    fromX,
    direction,
    edge,
    chosen.xLog,
    chosen.yLog ?? false,
  );
  if (crossing.status === "found") {
    return { x: crossing.x, matchedTraceName: chosen.name };
  }
  const edgeNote =
    edge === "rising"
      ? t("plot.cursor.edge.risingNote")
      : edge === "falling"
        ? t("plot.cursor.edge.fallingNote")
        : "";
  return {
    error: t("plot.cursor.neverReached", {
      value: formatSI(parsed.value, parsed.unit),
      trace: chosen.name,
      edge: edgeNote,
    }),
  };
}

/**
 * Compute cursor 1, cursor 2, and delta (`C2 - C1`) values for all currently visible traces
 * using continuous X coordinates and linear (or log10) interpolation.
 */
export function computeCursorReadout(
  plotData: TranPlotData,
  c1X: number,
  c2X: number,
  visibleNames: ReadonlySet<string>,
): CursorReadout {
  if (plotData.xValues.length === 0) {
    return { x1: 0, x2: 0, dx: 0, freqHz: null, traces: [] };
  }
  const clampX = (x: number) =>
    Number.isFinite(x) ? Math.min(Math.max(x, plotData.xMin), plotData.xMax) : plotData.xMin;
  const x1 = clampX(c1X);
  const x2 = clampX(c2X);
  const dx = x2 - x1;
  const freqHz = dx !== 0 && plotData.xUnit === "s" ? 1 / Math.abs(dx) : null;

  const traces: CursorTraceDelta[] = plotData.series
    .filter((s) => visibleNames.has(s.name))
    .map((s) => {
      const v1 = seriesValueAt(plotData, s.seriesIndex, x1);
      const v2 = seriesValueAt(plotData, s.seriesIndex, x2);
      const delta = v1 !== null && v2 !== null ? v2 - v1 : null;
      return {
        name: s.name,
        unit: s.unit,
        color: s.color,
        v1,
        v2,
        delta,
      };
    });

  return { x1, x2, dx, freqHz, traces };
}

export type CursorMode = "vertical" | "horizontal" | "cross";
export type CursorDragAxis = "x" | "y" | "xy";

export interface CursorHit {
  which: "c1" | "c2";
  axis: CursorDragAxis;
}

export interface CursorScreenPosition {
  xPos: number | null;
  yPos: number | null;
}

export interface HorizontalCursorReadout {
  y1: number;
  y1Unit: PlotUnit;
  y2: number;
  y2Unit: PlotUnit;
  dy: number | null;
  deltaUnit: PlotUnit | null;
}

export interface CrossCursorReadout {
  x1: number;
  x2: number;
  dx: number;
  freqHz: number | null;
  y1: number;
  y1Unit: PlotUnit;
  y2: number;
  y2Unit: PlotUnit;
  dy: number | null;
  deltaYUnit: PlotUnit | null;
  slope: number | null;
  slopeUnit: string | null;
}

/**
 * Return the ordered Y-axis units (`leftAxis` then `rightAxis`) that currently have at least one
 * visible trace, falling back to all declared axes when no trace is visible.
 */
export function visibleYAxes(
  plotData: TranPlotData,
  visibleNames: ReadonlySet<string>,
): PlotUnit[] {
  const axes: PlotUnit[] = [];
  if (
    plotData.leftAxis &&
    plotData.series.some((s) => s.unit === plotData.leftAxis!.scale && visibleNames.has(s.name))
  ) {
    axes.push(plotData.leftAxis.scale);
  }
  if (
    plotData.rightAxis &&
    plotData.series.some((s) => s.unit === plotData.rightAxis!.scale && visibleNames.has(s.name))
  ) {
    axes.push(plotData.rightAxis.scale);
  }
  if (axes.length > 0) return axes;
  if (plotData.leftAxis) axes.push(plotData.leftAxis.scale);
  if (plotData.rightAxis) axes.push(plotData.rightAxis.scale);
  return axes;
}

/**
 * Pick `preferred` when it exists in `available`, otherwise default to the first available axis
 * (normally the left voltage axis) or `"V"`.
 */
export function resolveCursorYAxis(
  preferred: PlotUnit | undefined,
  available: readonly PlotUnit[],
): PlotUnit {
  if (preferred && available.includes(preferred)) return preferred;
  return available[0] ?? "V";
}

/**
 * Compute `[min, max]` data bounds for `unit` across visible series (falling back to all series of
 * `unit` if none are visible). Pads flat signals symmetrically so default cursors stay distinct.
 */
export function computeAxisDataBounds(
  plotData: TranPlotData,
  unit: PlotUnit,
  visibleNames: ReadonlySet<string>,
): { min: number; max: number } | null {
  const matching = plotData.series.filter((s) => s.unit === unit);
  if (matching.length === 0) return null;
  const visible = matching.filter((s) => visibleNames.has(s.name));
  const pool = visible.length > 0 ? visible : matching;

  let min = Infinity;
  let max = -Infinity;
  for (const s of pool) {
    const yArr = seriesSamples(plotData, s.seriesIndex)?.yValues;
    if (!yArr) continue;
    for (let i = 0; i < yArr.length; i++) {
      const y = yArr[i];
      if (typeof y === "number" && Number.isFinite(y)) {
        if (y < min) min = y;
        if (y > max) max = y;
      }
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  if (min === max) {
    const pad = min === 0 ? 1 : Math.max(0.5, Math.abs(min) * 0.1);
    return { min: min - pad, max: max + pad };
  }
  return { min, max };
}

/** Default vertical cursor positions at 20 % and 75 % of the X samples. */
export function computeDefaultVerticalPositions(plotData: TranPlotData): {
  x1: number;
  x2: number;
} {
  const pointCount = plotData.xValues.length;
  const idx1 = Math.floor(pointCount * 0.2);
  const idx2 = Math.max(idx1, Math.floor(pointCount * 0.75));
  return {
    x1: plotData.xValues[idx1] ?? plotData.xMin,
    x2: plotData.xValues[idx2] ?? plotData.xMax,
  };
}

/** Default horizontal cursor levels at 25 % and 75 % of the active Y axis span. */
export function computeDefaultHorizontalPositions(
  plotData: TranPlotData,
  unit: PlotUnit,
  visibleNames: ReadonlySet<string>,
): { y1: number; y2: number } {
  const bounds = computeAxisDataBounds(plotData, unit, visibleNames);
  if (!bounds) return { y1: 0, y2: 1 };
  const span = bounds.max - bounds.min;
  return {
    y1: bounds.min + 0.25 * span,
    y2: bounds.min + 0.75 * span,
  };
}

/**
 * Map a physical data value `val` within `[min, max]` to a pixel coordinate in `[originPx, originPx + spanPx]`.
 * Set `invert` to `true` for Y axes where larger values are toward smaller pixel coordinates (top).
 */
export function valueToPixel(
  val: number,
  min: number,
  max: number,
  originPx: number,
  spanPx: number,
  options: { invert?: boolean; log?: boolean } = {},
): number | null {
  if (
    !Number.isFinite(val) ||
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    !Number.isFinite(originPx) ||
    !Number.isFinite(spanPx) ||
    spanPx <= 0 ||
    max <= min
  ) {
    return null;
  }
  let t: number;
  if (options.log) {
    if (val <= 0 || min <= 0 || max <= 0) return null;
    const lMin = Math.log10(min);
    const lMax = Math.log10(max);
    if (lMax <= lMin) return null;
    t = (Math.log10(val) - lMin) / (lMax - lMin);
  } else {
    t = (val - min) / (max - min);
  }
  return options.invert ? originPx + (1 - t) * spanPx : originPx + t * spanPx;
}

/**
 * Inverse of `valueToPixel`: convert a pixel coordinate `px` into a physical value on `[min, max]`.
 */
export function pixelToValue(
  px: number,
  min: number,
  max: number,
  originPx: number,
  spanPx: number,
  options: { invert?: boolean; log?: boolean; clampToBounds?: boolean } = {},
): number | null {
  if (
    !Number.isFinite(px) ||
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    !Number.isFinite(originPx) ||
    !Number.isFinite(spanPx) ||
    spanPx <= 0 ||
    max <= min
  ) {
    return null;
  }
  const effectivePx = options.clampToBounds
    ? Math.min(Math.max(px, originPx), originPx + spanPx)
    : px;
  const frac = (effectivePx - originPx) / spanPx;
  const t = options.invert ? 1 - frac : frac;
  if (options.log) {
    if (min <= 0 || max <= 0) return null;
    const lMin = Math.log10(min);
    const lMax = Math.log10(max);
    return 10 ** (lMin + t * (lMax - lMin));
  }
  return min + t * (max - min);
}

/**
 * Compute horizontal cursor readout (`H1`, `H2`, and `ΔY = H2 - H1` when both share the same unit).
 */
export function computeHorizontalCursorReadout(
  y1: number,
  y1Unit: PlotUnit,
  y2: number,
  y2Unit: PlotUnit,
): HorizontalCursorReadout {
  const safeY1 = Number.isFinite(y1) ? y1 : 0;
  const safeY2 = Number.isFinite(y2) ? y2 : 0;
  const sameUnit = y1Unit === y2Unit;
  const dy = sameUnit && Number.isFinite(y1) && Number.isFinite(y2) ? safeY2 - safeY1 : null;
  return {
    y1: safeY1,
    y1Unit,
    y2: safeY2,
    y2Unit,
    dy,
    deltaUnit: sameUnit ? y1Unit : null,
  };
}

/**
 * Compute crosshair cursor readout (`X1/Y1`, `X2/Y2`, `ΔX`, `1/|ΔX|` for time, `ΔY`, and `ΔY/ΔX`).
 * `ΔY` and slope are `null` when cursors are bound to different Y axes (or `ΔX === 0` for slope).
 */
export function computeCrossCursorReadout(
  plotData: TranPlotData,
  c1X: number,
  c1Y: number,
  c1YUnit: PlotUnit,
  c2X: number,
  c2Y: number,
  c2YUnit: PlotUnit,
): CrossCursorReadout {
  const clampX = (x: number) =>
    plotData.xValues.length === 0
      ? 0
      : Number.isFinite(x)
        ? Math.min(Math.max(x, plotData.xMin), plotData.xMax)
        : plotData.xMin;
  const x1 = clampX(c1X);
  const x2 = clampX(c2X);
  const dx = x2 - x1;
  const freqHz = dx !== 0 && plotData.xUnit === "s" ? 1 / Math.abs(dx) : null;
  const safeY1 = Number.isFinite(c1Y) ? c1Y : 0;
  const safeY2 = Number.isFinite(c2Y) ? c2Y : 0;
  const sameYAxis = c1YUnit === c2YUnit;
  const dy = sameYAxis && Number.isFinite(c1Y) && Number.isFinite(c2Y) ? safeY2 - safeY1 : null;
  const slope = dy !== null && dx !== 0 ? dy / dx : null;
  const slopeUnit =
    sameYAxis && slope !== null
      ? plotData.xUnit
        ? `${c1YUnit}/${plotData.xUnit}`
        : c1YUnit
      : null;

  return {
    x1,
    x2,
    dx,
    freqHz,
    y1: safeY1,
    y1Unit: c1YUnit,
    y2: safeY2,
    y2Unit: c2YUnit,
    dy,
    deltaYUnit: sameYAxis ? c1YUnit : null,
    slope,
    slopeUnit,
  };
}

/** Format a signed slope `ΔY/ΔX` with SI prefixes (e.g. `+5 kV/s`), or `—` when undefined. */
export function formatSlope(slope: number | null, yUnit: PlotUnit | null, xUnit: string): string {
  if (slope === null || !Number.isFinite(slope) || !yUnit) return "—";
  const unit = xUnit ? `${yUnit}/${xUnit}` : yUnit;
  return formatSignedSI(slope, unit);
}

/**
 * Hit-test cursor lines and crosshair intersections at pointer `(px, py)` in CSS pixels.
 * In `cross` mode, intersections (`xy`) take priority over individual vertical (`x`) or
 * horizontal (`y`) lines when the pointer is within `thresholdPx` of both lines of a cursor.
 */
export function hitTestCursors(
  px: number,
  py: number,
  mode: CursorMode,
  c1: CursorScreenPosition,
  c2: CursorScreenPosition,
  thresholdPx = 8,
): CursorHit | null {
  if (!Number.isFinite(px) || !Number.isFinite(py) || thresholdPx < 0) return null;

  const distX = (pos: CursorScreenPosition) =>
    pos.xPos !== null && Number.isFinite(pos.xPos) ? Math.abs(px - pos.xPos) : Infinity;
  const distY = (pos: CursorScreenPosition) =>
    pos.yPos !== null && Number.isFinite(pos.yPos) ? Math.abs(py - pos.yPos) : Infinity;

  if (mode === "vertical") {
    const d1 = distX(c1);
    const d2 = distX(c2);
    if (Math.min(d1, d2) > thresholdPx) return null;
    return { which: d1 <= d2 ? "c1" : "c2", axis: "x" };
  }

  if (mode === "horizontal") {
    const d1 = distY(c1);
    const d2 = distY(c2);
    if (Math.min(d1, d2) > thresholdPx) return null;
    return { which: d1 <= d2 ? "c1" : "c2", axis: "y" };
  }

  const dx1 = distX(c1);
  const dy1 = distY(c1);
  const dx2 = distX(c2);
  const dy2 = distY(c2);

  const hitCross1 = dx1 <= thresholdPx && dy1 <= thresholdPx;
  const hitCross2 = dx2 <= thresholdPx && dy2 <= thresholdPx;
  if (hitCross1 || hitCross2) {
    const dist1 = hitCross1 ? Math.hypot(dx1, dy1) : Infinity;
    const dist2 = hitCross2 ? Math.hypot(dx2, dy2) : Infinity;
    return { which: dist1 <= dist2 ? "c1" : "c2", axis: "xy" };
  }

  const candidates: Array<{ which: "c1" | "c2"; axis: "x" | "y"; dist: number }> = [];
  if (dx1 <= thresholdPx) candidates.push({ which: "c1", axis: "x", dist: dx1 });
  if (dy1 <= thresholdPx) candidates.push({ which: "c1", axis: "y", dist: dy1 });
  if (dx2 <= thresholdPx) candidates.push({ which: "c2", axis: "x", dist: dx2 });
  if (dy2 <= thresholdPx) candidates.push({ which: "c2", axis: "y", dist: dy2 });
  if (candidates.length === 0) return null;

  candidates.sort((a, b) => a.dist - b.dist);
  const best = candidates[0]!;
  return { which: best.which, axis: best.axis };
}

/** Return the CSS cursor name corresponding to a cursor hit-test result. */
export function hoverCursorForHit(hit: CursorHit | null): string {
  if (!hit) return "";
  switch (hit.axis) {
    case "xy":
      return "move";
    case "x":
      return "ew-resize";
    case "y":
      return "ns-resize";
  }
}

export interface TopCursorBadgeInput {
  xPos: number | null;
  width: number;
}

export interface TopCursorBadgeRect {
  x: number;
  width: number;
}

export interface TopCursorBadgesLayout {
  c1: TopCursorBadgeRect | null;
  c2: TopCursorBadgeRect | null;
}

/**
 * Compute horizontal `{ x, width }` positions for the `C1` and `C2` top cursor badges inside
 * `[left, left + plotWidth]`. Each visible badge is centered on its cursor X and clamped to the
 * plot bounds; when both badges are visible and would be closer than `gap`, they are pushed apart
 * symmetrically side by side while remaining inside `[left, left + plotWidth]`.
 */
export function layoutTopCursorBadges(
  c1: TopCursorBadgeInput,
  c2: TopCursorBadgeInput,
  left: number,
  plotWidth: number,
  gap = 2,
): TopCursorBadgesLayout {
  if (!Number.isFinite(left) || !Number.isFinite(plotWidth) || plotWidth < 0) {
    return { c1: null, c2: null };
  }
  const right = left + plotWidth;
  const safeGap = Number.isFinite(gap) ? Math.max(0, gap) : 0;

  const isVisible = (xPos: number | null): xPos is number =>
    xPos !== null && Number.isFinite(xPos) && xPos >= left && xPos <= right;

  const clampX = (x: number, width: number): number =>
    Math.min(Math.max(x, left), Math.max(left, right - width));

  const w1 = Number.isFinite(c1.width) ? Math.max(0, c1.width) : 0;
  const w2 = Number.isFinite(c2.width) ? Math.max(0, c2.width) : 0;
  const x1Pos = isVisible(c1.xPos) ? c1.xPos : null;
  const x2Pos = isVisible(c2.xPos) ? c2.xPos : null;

  if (x1Pos === null && x2Pos === null) return { c1: null, c2: null };
  if (x1Pos !== null && x2Pos === null) {
    return { c1: { x: clampX(x1Pos - w1 / 2, w1), width: w1 }, c2: null };
  }
  if (x1Pos === null && x2Pos !== null) {
    return { c1: null, c2: { x: clampX(x2Pos - w2 / 2, w2), width: w2 } };
  }

  let x1 = clampX(x1Pos! - w1 / 2, w1);
  let x2 = clampX(x2Pos! - w2 / 2, w2);

  const c1OnLeft = x1Pos! <= x2Pos!;
  const leftW = c1OnLeft ? w1 : w2;
  const rightW = c1OnLeft ? w2 : w1;
  let leftX = c1OnLeft ? x1 : x2;
  let rightX = c1OnLeft ? x2 : x1;

  if (leftX + leftW + safeGap > rightX) {
    const totalW = leftW + safeGap + rightW;
    const mid = (x1Pos! + x2Pos!) / 2;
    leftX = Math.min(Math.max(mid - totalW / 2, left), Math.max(left, right - totalW));
    rightX = clampX(leftX + leftW + safeGap, rightW);
  }

  if (c1OnLeft) {
    x1 = leftX;
    x2 = rightX;
  } else {
    x2 = leftX;
    x1 = rightX;
  }

  return {
    c1: { x: x1, width: w1 },
    c2: { x: x2, width: w2 },
  };
}

const WHEEL_ZOOM_BASE = 1.25;
const WHEEL_PIXEL_STEP = 100;
const WHEEL_LINE_TO_PIXEL = 32;
const WHEEL_PAGE_TO_PIXEL = 400;
const PINCH_ZOOM_MULTIPLIER = 3;
const MIN_WHEEL_ZOOM_FACTOR = 0.25;
const MAX_WHEEL_ZOOM_FACTOR = 4;

/**
 * Convert a `WheelEvent` delta into a multiplicative X-span zoom factor (`< 1` zooms in,
 * `> 1` zooms out, `1` is a no-op).
 *
 * Scales smoothly with `deltaY` so both discrete mouse wheels (`±100` px or line mode) and
 * fine-grained trackpad gestures (two-finger scroll and `ctrlKey` pinch-to-zoom) behave
 * proportionally without overshooting or hijacking horizontal-only swipes (`deltaY === 0`).
 */
export function wheelZoomFactor(deltaY: number, deltaMode: number, ctrlKey: boolean): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 1;
  const px =
    deltaMode === 1
      ? deltaY * WHEEL_LINE_TO_PIXEL
      : deltaMode === 2
        ? deltaY * WHEEL_PAGE_TO_PIXEL
        : deltaY;
  const effectivePx = ctrlKey ? px * PINCH_ZOOM_MULTIPLIER : px;
  const raw = WHEEL_ZOOM_BASE ** (effectivePx / WHEEL_PIXEL_STEP);
  if (!Number.isFinite(raw)) {
    return effectivePx < 0 ? MIN_WHEEL_ZOOM_FACTOR : MAX_WHEEL_ZOOM_FACTOR;
  }
  return Math.min(MAX_WHEEL_ZOOM_FACTOR, Math.max(MIN_WHEEL_ZOOM_FACTOR, raw));
}

/**
 * Compute clean `[min, max]` bounds for a base-10 logarithmic X scale without snapping the upper
 * bound up to the next full decade on floating-point overshoot (e.g. `100_000.0000001 Hz` stays at
 * `~100 kHz` instead of expanding to `1 MHz`). Expands a single-point range (`min === max`) by one
 * decade on each side so the scale remains non-degenerate.
 */
export function computeLogXRange(
  min: number | null,
  max: number | null,
): [number | null, number | null] {
  if (min === null || max === null || !Number.isFinite(min) || !Number.isFinite(max)) {
    return [null, null];
  }
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  if (hi <= 0) {
    return [null, null];
  }
  if (lo <= 0) {
    const fallbackLo = hi / 10;
    return fallbackLo > 0 && Number.isFinite(fallbackLo) ? [fallbackLo, hi] : [null, null];
  }
  if (lo === hi) {
    return [lo / 10, hi * 10];
  }
  return [lo, hi];
}

/**
 * Generate base-10 logarithmic axis splits (`m * 10^k` for `m = 1..9`) strictly within
 * `[scaleMin, scaleMax]` (with a tiny floating-point tolerance at the endpoints).
 * Unlike uPlot's built-in `logAxisSplits`, this stays aligned to exact decades even when
 * `scaleMin` is not a clean power-of-10 multiple (e.g. after zooming or non-decade sweeps).
 */
export function computeLogAxisSplits(scaleMin: number, scaleMax: number): number[] {
  if (
    !Number.isFinite(scaleMin) ||
    !Number.isFinite(scaleMax) ||
    scaleMin <= 0 ||
    scaleMax <= scaleMin
  ) {
    return [];
  }
  const minExp = Math.floor(Math.log10(scaleMin));
  const maxExp = Math.ceil(Math.log10(scaleMax));
  const eps = 1e-9;
  const loBound = scaleMin * (1 - eps);
  const hiBound = scaleMax * (1 + eps);
  const splits: number[] = [];

  for (let exp = minExp; exp <= maxExp; exp++) {
    for (let m = 1; m <= 9; m++) {
      const val = Number(`${m}e${exp}`);
      if (val >= loBound && val <= hiBound) {
        splits.push(val);
      }
    }
  }

  return splits.length > 0 ? splits : [scaleMin, scaleMax];
}

/** Most decades a logarithmic Y axis shows below its top decade. */
const MAX_LOG_Y_DECADES = 12;

/**
 * Compute `[min, max]` bounds for a base-10 logarithmic Y scale from the smallest and largest
 * positive values shown. Both bounds snap outward to whole decades so each end carries a labelled
 * tick (`1 nV/√Hz`, `10 nV/√Hz`); a flat trace therefore still spans one decade, and a trace sitting
 * exactly on a decade gets one decade on each side. The bottom stays within `MAX_LOG_Y_DECADES` of
 * the top so one near-zero sample does not squash the rest of the curve. Without any positive
 * value (`null`, `<= 0`, non-finite), falls back to `[1, 10]`.
 */
export function computeLogYRange(min: number | null, max: number | null): [number, number] {
  const positive = [min, max].filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0,
  );
  if (positive.length === 0) return [1, 10];
  const lo = Math.min(...positive);
  const hi = Math.max(...positive);
  // The tolerance keeps `1e-9` (whose log10 may come out as -8.999…) on its own decade.
  const eps = 1e-9;
  let minExp = Math.floor(Math.log10(lo) + eps);
  let maxExp = Math.ceil(Math.log10(hi) - eps);
  if (maxExp <= minExp) {
    minExp -= 1;
    maxExp += 1;
  }
  minExp = Math.max(minExp, maxExp - MAX_LOG_Y_DECADES, -300);
  if (maxExp <= minExp) {
    maxExp = minExp + 1;
  }
  // `Number("1e-9")` is exact, unlike `10 ** -9`, so the bounds match `computeLogAxisSplits`.
  return [Number(`1e${minExp}`), Number(`1e${maxExp}`)];
}

/**
 * Copy of uPlot data for a logarithmic Y axis: Y values that such an axis cannot show (`<= 0`,
 * non-finite) become `null`, so the line breaks there instead of diving off the bottom of the
 * chart. The X column is kept as is.
 */
export function maskNonPositiveY(data: uPlot.AlignedData): uPlot.AlignedData {
  const [xValues, ...yArrays] = data;
  return [
    xValues,
    ...yArrays.map((arr) =>
      Array.from(arr, (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null)),
    ),
  ];
}

/**
 * Compute new `[min, max]` X bounds when zooming by `factor` (< 1 zooms in, > 1 zooms out)
 * around `anchorX`, clamped to `[dataMin, dataMax]`. Works in log10 space when `log` is true.
 */
export function computeZoomBounds(
  currentMin: number,
  currentMax: number,
  dataMin: number,
  dataMax: number,
  anchorX: number,
  factor: number,
  log = false,
): { min: number; max: number } {
  if (log && dataMin > 0 && currentMin > 0 && currentMax > 0 && anchorX > 0) {
    const lDataMin = Math.log10(dataMin);
    const lDataMax = Math.log10(dataMax);
    const lCurMin = Math.log10(currentMin);
    const lCurMax = Math.log10(currentMax);
    const lAnchor = Math.log10(anchorX);
    const res = computeZoomBounds(lCurMin, lCurMax, lDataMin, lDataMax, lAnchor, factor, false);
    return { min: 10 ** res.min, max: 10 ** res.max };
  }

  const fullSpan = dataMax - dataMin;
  if (fullSpan <= 0) return { min: dataMin, max: dataMax };

  const curSpan = currentMax - currentMin;
  if (curSpan <= 0) return { min: dataMin, max: dataMax };

  const minSpan = fullSpan * 1e-6;
  const nextSpan = Math.min(fullSpan, Math.max(minSpan, curSpan * factor));
  const clampedAnchor = Math.min(Math.max(anchorX, currentMin), currentMax);
  const ratio = (clampedAnchor - currentMin) / curSpan;

  let min = clampedAnchor - ratio * nextSpan;
  let max = min + nextSpan;
  if (min < dataMin) {
    min = dataMin;
    max = Math.min(dataMax, min + nextSpan);
  }
  if (max > dataMax) {
    max = dataMax;
    min = Math.max(dataMin, max - nextSpan);
  }
  return { min, max };
}

export const MAX_DEFAULT_TRACES = 3;

const AUTO_NODE_VOLTAGE_RE = /^v\(n\d+\)$/i;

/**
 * Return the series names in `series` corresponding to schematic `probedTraces`
 * (matching across all steps of a `.step` sweep via `s.baseName ?? s.name`).
 */
export function activeProbeNames(
  series: readonly PlotSeriesMeta[],
  probedTraces: readonly string[],
): Set<string> {
  if (probedTraces.length === 0) return new Set();
  const probedSet = new Set(probedTraces);
  return new Set(series.filter((s) => probedSet.has(s.baseName ?? s.name)).map((s) => s.name));
}

/**
 * Select a clean initial subset of traces when no probe is active:
 * hide currents by default across all analyses, and keep user-labeled voltage nodes
 * (or up to `MAX_DEFAULT_TRACES` distinct signal voltages if no node has an explicit label).
 */
export function defaultVisibleTraceNames(
  series: readonly PlotSeriesMeta[],
  labeledTraces?: ReadonlySet<string>,
): Set<string> {
  const voltages = series.filter((s) => s.kind === "voltage");
  if (voltages.length === 0) {
    const pickedBases = new Set<string>();
    for (const s of series) {
      const base = s.baseName ?? s.name;
      if (!pickedBases.has(base)) {
        if (pickedBases.size >= MAX_DEFAULT_TRACES) continue;
        pickedBases.add(base);
      }
    }
    return new Set(series.filter((s) => pickedBases.has(s.baseName ?? s.name)).map((s) => s.name));
  }
  const labeled = voltages.filter((s) => {
    const base = s.baseName ?? s.name;
    return labeledTraces?.has(base) || !AUTO_NODE_VOLTAGE_RE.test(base);
  });
  if (labeled.length > 0) {
    return new Set(labeled.map((s) => s.name));
  }
  const pickedBases = new Set<string>();
  for (const s of voltages) {
    const base = s.baseName ?? s.name;
    if (!pickedBases.has(base)) {
      if (pickedBases.size >= MAX_DEFAULT_TRACES) continue;
      pickedBases.add(base);
    }
  }
  return new Set(voltages.filter((s) => pickedBases.has(s.baseName ?? s.name)).map((s) => s.name));
}

/**
 * Select the trace names to show as checkboxes in the legend bar:
 * - default input/output (or fallback) traces from `defaultNames`,
 * - signals in `probedHistory` (currently or previously probed during the simulation),
 * - user-defined equation traces from `equationNames`.
 * Preserves the ordering of `allTraceNames` and omits names absent from `allTraceNames`.
 */
export function selectLegendTraceNames(
  allTraceNames: readonly string[],
  defaultNames: ReadonlySet<string>,
  probedHistory: ReadonlySet<string>,
  equationNames: ReadonlySet<string> = new Set(),
): string[] {
  return allTraceNames.filter(
    (name) => defaultNames.has(name) || probedHistory.has(name) || equationNames.has(name),
  );
}

/**
 * Keep only manual visibility overrides for traces that still exist in `availableNames`.
 */
export function pruneTraceChoices(
  choices: ReadonlyMap<string, boolean>,
  availableNames: ReadonlySet<string>,
): Map<string, boolean> {
  const next = new Map<string, boolean>();
  for (const [name, visible] of choices) {
    if (availableNames.has(name)) next.set(name, visible);
  }
  return next;
}

/**
 * Compute visible trace names from schematic probes, default filtering, and user legend choices.
 * When at least one active probe exists, only probed traces are visible by default (flippable via
 * `probeToggles`). Otherwise, `defaultVisibleTraceNames` sets the baseline and `userChoices`
 * overrides individual traces while they remain present across re-simulations.
 */
export function computeVisibleTraceNames(
  series: readonly PlotSeriesMeta[],
  activeProbes: ReadonlySet<string>,
  options: {
    labeledTraces?: ReadonlySet<string>;
    userChoices?: ReadonlyMap<string, boolean>;
    probeToggles?: ReadonlySet<string>;
  } = {},
): Set<string> {
  const { labeledTraces, userChoices, probeToggles } = options;
  if (activeProbes.size > 0) {
    const visible = new Set<string>();
    for (const s of series) {
      if (s.isEquation) {
        const manual = userChoices?.get(s.name);
        if (manual !== undefined ? manual : true) {
          visible.add(s.name);
        }
        continue;
      }
      const baseline = activeProbes.has(s.name);
      if (baseline !== Boolean(probeToggles?.has(s.name))) {
        visible.add(s.name);
      }
    }
    return visible;
  }

  const defaults = defaultVisibleTraceNames(series, labeledTraces);
  const visible = new Set<string>();
  for (const s of series) {
    const manual = userChoices?.get(s.name);
    const baseline = s.isEquation ? true : defaults.has(s.name);
    if (manual !== undefined ? manual : baseline) {
      visible.add(s.name);
    }
  }
  return visible;
}

export interface IsolateTraceResult {
  visibleNames: Set<string>;
  previousSnapshot: Set<string> | null;
}

/**
 * Pure state transition for double-clicking a trace in the legend to isolate it or restore the
 * previous visibility selection.
 *
 * - Unknown target: no-op, returning copies of `currentVisible` and `previousSnapshot`.
 * - Single-trace circuit (`allNames.length <= 1`): ensures the sole trace is visible with no
 *   isolation snapshot (`previousSnapshot: null`).
 * - When `targetName` is already the only visible trace: restores `previousSnapshot` filtered to
 *   `allNames`, falling back to all traces if the snapshot is missing, empty, or identical to
 *   `[targetName]`.
 * - Otherwise: isolates `targetName` alone, keeping an existing `previousSnapshot` (when switching
 *   isolation from another trace) or snapshotting `currentVisible`.
 */
export function toggleIsolateTrace(
  currentVisible: ReadonlySet<string>,
  targetName: string,
  allNames: readonly string[],
  previousSnapshot: ReadonlySet<string> | null,
): IsolateTraceResult {
  const available = new Set(allNames);
  if (!available.has(targetName)) {
    return {
      visibleNames: new Set(currentVisible),
      previousSnapshot: previousSnapshot ? new Set(previousSnapshot) : null,
    };
  }
  if (allNames.length <= 1) {
    return {
      visibleNames: new Set([targetName]),
      previousSnapshot: null,
    };
  }

  const isTargetIsolated = currentVisible.size === 1 && currentVisible.has(targetName);
  if (isTargetIsolated) {
    if (previousSnapshot) {
      const restored = new Set<string>();
      for (const name of previousSnapshot) {
        if (available.has(name)) restored.add(name);
      }
      if (restored.size > 0 && !(restored.size === 1 && restored.has(targetName))) {
        return { visibleNames: restored, previousSnapshot: null };
      }
    }
    return { visibleNames: new Set(allNames), previousSnapshot: null };
  }

  return {
    visibleNames: new Set([targetName]),
    previousSnapshot: previousSnapshot ? new Set(previousSnapshot) : new Set(currentVisible),
  };
}

export interface PlotChartGroup {
  id: number;
  traceNames: string[];
}

/**
 * Create the initial single-chart assignment containing all series in order.
 */
export function createInitialChartGroups(series: readonly PlotSeriesMeta[]): PlotChartGroup[] {
  return [{ id: 1, traceNames: series.map((s) => s.name) }];
}

/**
 * Reconcile chart assignments against current simulation `series`:
 * - drops trace names that no longer exist,
 * - ensures each trace is assigned to at most one chart (first wins),
 * - assigns any newly arrived traces to the first chart,
 * - preserves empty secondary charts added by the user.
 */
export function reconcileChartGroups(
  groups: readonly PlotChartGroup[],
  series: readonly PlotSeriesMeta[],
): PlotChartGroup[] {
  if (groups.length === 0) {
    return createInitialChartGroups(series);
  }
  const available = new Set(series.map((s) => s.name));
  const assigned = new Set<string>();

  const next: PlotChartGroup[] = groups.map((g) => {
    const kept: string[] = [];
    for (const name of g.traceNames) {
      if (available.has(name) && !assigned.has(name)) {
        assigned.add(name);
        kept.push(name);
      }
    }
    return { id: g.id, traceNames: kept };
  });

  const missing = series.filter((s) => !assigned.has(s.name)).map((s) => s.name);
  if (missing.length > 0 && next[0]) {
    next[0] = { ...next[0], traceNames: [...next[0].traceNames, ...missing] };
  }
  return next;
}

/**
 * Append a new empty chart group with a unique positive numeric ID.
 */
export function addChartGroup(groups: readonly PlotChartGroup[]): PlotChartGroup[] {
  const nextId = groups.reduce((max, g) => Math.max(max, g.id), 0) + 1;
  return [...groups, { id: nextId, traceNames: [] }];
}

/**
 * Remove a chart group and move any of its traces back to the remaining primary chart.
 * Never removes the last remaining chart.
 */
export function removeChartGroup(
  groups: readonly PlotChartGroup[],
  groupId: number,
): PlotChartGroup[] {
  if (groups.length <= 1) return [...groups];
  const target = groups.find((g) => g.id === groupId);
  if (!target) return [...groups];

  const remaining = groups.filter((g) => g.id !== groupId);
  const primary = remaining[0];
  if (!primary) return [...groups];

  const primarySet = new Set(primary.traceNames);
  const returned = target.traceNames.filter((name) => !primarySet.has(name));
  if (returned.length > 0) {
    remaining[0] = { ...primary, traceNames: [...primary.traceNames, ...returned] };
  }
  return remaining;
}

/**
 * Move `traceName` exclusively into `targetGroupId`.
 */
export function moveTraceToChart(
  groups: readonly PlotChartGroup[],
  traceName: string,
  targetGroupId: number,
): PlotChartGroup[] {
  if (!groups.some((g) => g.id === targetGroupId)) {
    return [...groups];
  }
  return groups.map((g) => {
    if (g.id === targetGroupId) {
      return g.traceNames.includes(traceName)
        ? g
        : { ...g, traceNames: [...g.traceNames, traceName] };
    }
    if (!g.traceNames.includes(traceName)) return g;
    return { ...g, traceNames: g.traceNames.filter((name) => name !== traceName) };
  });
}

/**
 * Split series into separate charts by unit when multiple units exist (`V`, `A`, `W`, `Ω`, …),
 * or one trace per chart when all series share the same unit.
 */
export function splitChartGroups(series: readonly PlotSeriesMeta[]): PlotChartGroup[] {
  if (series.length <= 1) {
    return createInitialChartGroups(series);
  }
  const byUnit = new Map<PlotUnit, string[]>();
  for (const s of series) {
    const list = byUnit.get(s.unit);
    if (list) list.push(s.name);
    else byUnit.set(s.unit, [s.name]);
  }

  if (byUnit.size >= 2) {
    const orderedUnits: PlotUnit[] = [];
    if (byUnit.has("V")) orderedUnits.push("V");
    if (byUnit.has("A")) orderedUnits.push("A");
    for (const unit of byUnit.keys()) {
      if (unit !== "V" && unit !== "A") orderedUnits.push(unit);
    }
    return orderedUnits.map((unit, idx) => ({
      id: idx + 1,
      traceNames: byUnit.get(unit)!,
    }));
  }

  return series.map((s, idx) => ({ id: idx + 1, traceNames: [s.name] }));
}

const NO_AXIS_TOKEN = "\0";
const AXIS_KEY_SEP = "\u0001";

function encodeAxesKey(leftAxis: PlotAxisMeta | null, rightAxis: PlotAxisMeta | null): string {
  return `${leftAxis ? leftAxis.scale : NO_AXIS_TOKEN}${AXIS_KEY_SEP}${rightAxis ? rightAxis.scale : NO_AXIS_TOKEN}`;
}

function decodeAxesKey(axesKey: string): {
  leftAxis: PlotAxisMeta | null;
  rightAxis: PlotAxisMeta | null;
  hasVoltage: boolean;
  hasCurrent: boolean;
} {
  const [leftToken = NO_AXIS_TOKEN, rightToken = NO_AXIS_TOKEN] = axesKey.split(AXIS_KEY_SEP);
  const leftAxis: PlotAxisMeta | null =
    leftToken === NO_AXIS_TOKEN
      ? null
      : { scale: leftToken as PlotUnit, label: axisLabelForUnit(leftToken as PlotUnit) };
  const rightAxis: PlotAxisMeta | null =
    rightToken === NO_AXIS_TOKEN
      ? null
      : { scale: rightToken as PlotUnit, label: axisLabelForUnit(rightToken as PlotUnit) };
  return {
    leftAxis,
    rightAxis,
    hasVoltage: leftAxis?.scale === "V",
    hasCurrent: rightAxis?.scale === "A",
  };
}

/**
 * Compute a stable string key representing the `(leftAxis, rightAxis)` scales that
 * `slicePlotDataForGroup` assigns to `traceNames` for the current `visibleNames`.
 * Memoizing sliced group plots on this key instead of `visibleNames` avoids rebuilding
 * uPlot instances when toggling legend checkboxes leaves the active Y axes unchanged.
 */
export function groupAxesKey(
  plotData: TranPlotData,
  traceNames: readonly string[],
  visibleNames?: ReadonlySet<string>,
): string {
  if (traceNames.length === 0) return "";
  const nameSet = new Set(traceNames);
  const matched = plotData.series.filter((s) => nameSet.has(s.name));
  if (matched.length === 0) return "";

  const visibleMatched = visibleNames ? matched.filter((s) => visibleNames.has(s.name)) : null;
  const axisSource =
    visibleMatched && visibleMatched.some((s) => s.unit !== "V" && s.unit !== "A")
      ? visibleMatched
      : matched;

  const { leftAxis, rightAxis } = buildAxesForSeries(axisSource);
  return encodeAxesKey(leftAxis, rightAxis);
}

/**
 * Slice `plotData` to `traceNames` using a precomputed `axesKey` from `groupAxesKey`.
 */
export function slicePlotDataForGroupAxes(
  plotData: TranPlotData,
  traceNames: readonly string[],
  axesKey?: string,
): TranPlotData | null {
  if (traceNames.length === 0) return null;
  const nameSet = new Set(traceNames);
  const matched = plotData.series.filter((s) => nameSet.has(s.name));
  if (matched.length === 0) return null;

  const { leftAxis, rightAxis, hasVoltage, hasCurrent } = axesKey
    ? decodeAxesKey(axesKey)
    : buildAxesForSeries(matched);

  if (
    matched.length === plotData.series.length &&
    leftAxis?.scale === plotData.leftAxis?.scale &&
    rightAxis?.scale === plotData.rightAxis?.scale
  ) {
    return plotData;
  }

  return {
    ...plotData,
    leftAxis,
    rightAxis,
    series: matched.map((s, idx) => ({ ...s, seriesIndex: idx + 1 })),
    ...(plotData.samples
      ? {
          data: [plotData.xValues] as uPlot.AlignedData,
          samples: matched.map((s) => plotData.samples![s.seriesIndex - 1]!),
        }
      : { data: [plotData.xValues, ...matched.map((s) => plotData.data[s.seriesIndex]!)] }),
    hasVoltage,
    hasCurrent,
  };
}

/**
 * Build a `TranPlotData` subset containing only `traceNames`, preserving colors, X axis,
 * and dynamically deriving up to two Y axes (`leftAxis`, `rightAxis`) for the remaining units.
 * When `visibleNames` is provided and at least one visible trace uses a non-V/A unit (e.g. `W`),
 * axes are derived from the visible traces so that a probed power curve gets a graduated `W` axis
 * whenever `V` or `A` is hidden. Returns `null` when no series in `plotData` match `traceNames`.
 */
export function slicePlotDataForGroup(
  plotData: TranPlotData,
  traceNames: readonly string[],
  visibleNames?: ReadonlySet<string>,
): TranPlotData | null {
  const axesKey = groupAxesKey(plotData, traceNames, visibleNames);
  return axesKey ? slicePlotDataForGroupAxes(plotData, traceNames, axesKey) : null;
}

export type MeasurementRange =
  { startIndex: number; endIndex: number } | { startX: number; endX: number };

export interface TraceMeasurement {
  name: string;
  unit: PlotUnit;
  color: string;
  min: number | null;
  max: number | null;
  /** Maximum magnitude `max(|min|, |max|)`. */
  peak: number | null;
  /** Peak-to-peak excursion `max - min`. */
  peakToPeak: number | null;
  /** Step-weighted trapezoidal mean over the selected X span. */
  mean: number | null;
  /** Step-weighted piecewise-linear root-mean-square (RMS) over the selected X span. */
  rms: number | null;
  /** 10% -> 90% rise time in `xUnit` (defined when `xUnit === "s"`). */
  riseTime: number | null;
}

export interface BodeTraceMeasurement {
  name: string;
  color: string;
  /** Peak gain across the simulated frequency sweep, in dB. */
  maxGainDb: number | null;
  /** Frequencies (Hz) where gain crosses `maxGainDb - 3 dB`, interpolated in `log10(f)`. */
  cutoffFreqsHz: number[];
  /** Bandwidth `f_high - f_low` (Hz) when at least two −3 dB cutoffs exist, otherwise `null`. */
  bandwidthHz: number | null;
}

interface LogCrossing {
  freq: number;
  direction: "rising" | "falling";
  startIdx: number;
  endIdx: number;
}

function isValidLogY(v: number | null | undefined): v is number {
  return typeof v === "number" && (Number.isFinite(v) || v === -Infinity);
}

function findLogCrossings(
  xValues: readonly number[],
  yValues: readonly (number | null)[],
  target: number,
  linearMags?: readonly (number | null)[],
): LogCrossing[] {
  const n = Math.min(xValues.length, yValues.length);
  if (n === 0 || !Number.isFinite(target)) return [];

  const crossings: LogCrossing[] = [];
  const pushCrossing = (
    freq: number,
    direction: "rising" | "falling",
    startIdx: number,
    endIdx: number,
  ) => {
    if (!Number.isFinite(freq) || freq <= 0) return;
    const prev = crossings[crossings.length - 1];
    if (prev !== undefined && Math.abs(freq - prev.freq) <= Math.max(freq, prev.freq) * 1e-9) {
      return;
    }
    crossings.push({ freq, direction, startIdx, endIdx });
  };

  let i = 0;
  while (i < n) {
    const f0 = finiteNumber(xValues[i]);
    const g0 = yValues[i];
    if (f0 === null || f0 <= 0 || !isValidLogY(g0)) {
      i++;
      continue;
    }

    const d0 = g0 - target;
    if (d0 === 0) {
      let j = i;
      while (j + 1 < n) {
        const fNext = finiteNumber(xValues[j + 1]);
        const gNext = yValues[j + 1];
        if (fNext === null || fNext <= 0 || gNext !== target) break;
        j++;
      }

      const prevG = i > 0 ? yValues[i - 1] : null;
      const nextG = j + 1 < n ? yValues[j + 1] : null;
      const prevD = isValidLogY(prevG) ? prevG - target : null;
      const nextD = isValidLogY(nextG) ? nextG - target : null;

      if (prevD !== null && nextD !== null) {
        if (prevD < 0 && nextD > 0) {
          pushCrossing(f0, "rising", i - 1, j + 1);
        } else if (prevD > 0 && nextD < 0) {
          pushCrossing(f0, "falling", i - 1, j + 1);
        }
      } else if (prevD !== null && prevD > 0 && nextD === null) {
        pushCrossing(f0, "falling", i - 1, j);
      } else if (prevD === null && nextD !== null && nextD > 0) {
        pushCrossing(f0, "rising", i, j + 1);
      }

      i = j + 1;
      continue;
    }

    if (i + 1 < n) {
      const f1 = finiteNumber(xValues[i + 1]);
      const g1 = yValues[i + 1];
      if (f1 !== null && f1 > f0 && isValidLogY(g1)) {
        const d1 = g1 - target;
        if ((d0 > 0 && d1 < 0) || (d0 < 0 && d1 > 0)) {
          const direction: "rising" | "falling" = d0 < 0 ? "rising" : "falling";
          let t: number;
          if (Number.isFinite(g0) && Number.isFinite(g1)) {
            t = (target - g0) / (g1 - g0);
          } else {
            // Exact transmission zeros (|H| = 0 -> -Infinity dB) interpolate in linear magnitude.
            const targetMag = dbToLinear(target);
            const m0 =
              (linearMags ? finiteNumber(linearMags[i]) : null) ??
              (g0 === -Infinity ? 0 : dbToLinear(g0));
            const m1 =
              (linearMags ? finiteNumber(linearMags[i + 1]) : null) ??
              (g1 === -Infinity ? 0 : dbToLinear(g1));
            t = m1 !== m0 ? (targetMag - m0) / (m1 - m0) : NaN;
          }
          if (Number.isFinite(t)) {
            const fCross = Math.pow(10, Math.log10(f0) + t * (Math.log10(f1) - Math.log10(f0)));
            pushCrossing(fCross, direction, i, i + 1);
          }
        }
      }
    }

    i++;
  }

  return crossings;
}

function hasNullBetween(arr: readonly (number | null)[], a: number, b: number): boolean {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  for (let i = lo; i <= hi; i++) {
    if (arr[i] === null) return true;
  }
  return false;
}

/**
 * Compute automatic Bode diagram measurements (`maxGainDb`, −3 dB `cutoffFreqsHz`, and
 * `bandwidthHz`) for visible traces (or all traces when `visibleNames` is omitted). Works with
 * both dB and linear (`V/V` or `A`) Bode datasets.
 */
export function computeBodeMeasurements(
  bodeData: BodePlotData,
  visibleNames?: ReadonlySet<string>,
): BodeTraceMeasurement[] {
  const xValues = bodeData.gain.xValues;

  return bodeData.gain.series
    .filter((s) => !visibleNames || visibleNames.has(s.name))
    .map((s) => {
      const rawGain = bodeData.gain.data[s.seriesIndex];
      const rawLinear = bodeData.linearMagnitudes?.[s.seriesIndex - 1];
      if (!rawGain || xValues.length === 0) {
        return {
          name: s.name,
          color: s.color,
          maxGainDb: null,
          cutoffFreqsHz: [],
          bandwidthHz: null,
        };
      }

      const isLinear = s.unit !== "dB";
      const n = Math.min(xValues.length, rawGain.length);
      const gainsDb = new Array<number | null>(n);
      const linearMags = new Array<number | null>(n);
      let maxGainDb = -Infinity;
      let peakIdx = -1;

      for (let i = 0; i < n; i++) {
        const f = finiteNumber(xValues[i]);
        if (f === null || f <= 0) {
          gainsDb[i] = null;
          linearMags[i] = null;
          continue;
        }
        const lin = rawLinear
          ? finiteNumber(rawLinear[i])
          : isLinear
            ? finiteNumber(rawGain[i])
            : null;
        if (lin !== null) {
          linearMags[i] = lin;
          const db = lin === 0 ? -Infinity : linearToDb(lin);
          gainsDb[i] = db;
          if (db !== null && Number.isFinite(db) && db > maxGainDb) {
            maxGainDb = db;
            peakIdx = i;
          }
          continue;
        }
        if (rawLinear || isLinear) {
          gainsDb[i] = null;
          linearMags[i] = null;
          continue;
        }
        const raw = rawGain[i];
        if (raw === -Infinity) {
          gainsDb[i] = -Infinity;
          linearMags[i] = 0;
          continue;
        }
        const v = finiteNumber(raw);
        gainsDb[i] = v;
        linearMags[i] = v !== null ? dbToLinear(v) : null;
        if (v !== null && v > maxGainDb) {
          maxGainDb = v;
          peakIdx = i;
        }
      }

      if (!Number.isFinite(maxGainDb) || peakIdx < 0) {
        return {
          name: s.name,
          color: s.color,
          maxGainDb: null,
          cutoffFreqsHz: [],
          bandwidthHz: null,
        };
      }

      const crossings = findLogCrossings(xValues, gainsDb, maxGainDb - 3, linearMags);
      const cutoffFreqsHz = crossings.map((c) => c.freq);
      let lowerRising: LogCrossing | null = null;
      let upperFalling: LogCrossing | null = null;
      for (const c of crossings) {
        if (c.endIdx <= peakIdx) {
          lowerRising =
            c.direction === "rising" && !hasNullBetween(gainsDb, c.endIdx, peakIdx) ? c : null;
        } else if (c.startIdx >= peakIdx) {
          upperFalling =
            c.direction === "falling" && !hasNullBetween(gainsDb, peakIdx, c.startIdx) ? c : null;
          break;
        }
      }
      const bandwidthHz = lowerRising && upperFalling ? upperFalling.freq - lowerRising.freq : null;

      return {
        name: s.name,
        color: s.color,
        maxGainDb,
        cutoffFreqsHz,
        bandwidthHz,
      };
    });
}

function firstIndexGt(arr: readonly number[], target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((arr[mid] ?? 0) <= target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function lastIndexLt(arr: readonly number[], target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((arr[mid] ?? 0) < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo - 1;
}

/**
 * Compute scalar waveform measurements (`min`, `max`, `peak`, `peakToPeak`, trapezoidal `mean`,
 * piecewise-linear `rms`, and 10% -> 90% `riseTime`) for all currently visible traces over the
 * whole curve or `range`.
 */
export function computeTraceMeasurements(
  plotData: TranPlotData,
  visibleNames: ReadonlySet<string>,
  range?: MeasurementRange,
): TraceMeasurement[] {
  const last = plotData.xValues.length - 1;
  if (last < 0) return [];

  const isXRange = range !== undefined && "startX" in range;
  const loIdx =
    range && !isXRange
      ? Math.min(Math.max(0, Math.min(range.startIndex, range.endIndex)), last)
      : 0;
  const hiIdx =
    range && !isXRange
      ? Math.min(Math.max(0, Math.max(range.startIndex, range.endIndex)), last)
      : last;
  // Sample indexes refer to `plotData.xValues`: series on their own axis need the matching X.
  const useXBounds = isXRange || (range !== undefined && plotData.samples !== undefined);
  const startX = isXRange ? Math.min(range.startX, range.endX) : plotData.xValues[loIdx]!;
  const endX = isXRange ? Math.max(range.startX, range.endX) : plotData.xValues[hiIdx]!;
  const loX = useXBounds ? Math.min(Math.max(plotData.xMin, startX), plotData.xMax) : null;
  const hiX = useXBounds ? Math.min(Math.max(plotData.xMin, endX), plotData.xMax) : null;

  return plotData.series
    .filter((s) => visibleNames.has(s.name))
    .map((s) => {
      const own = seriesSamples(plotData, s.seriesIndex);
      const visitSamples = (visit: (x: number, y: number | null) => boolean | void) => {
        if (!own) return;
        const { xValues, yValues } = own;
        const visitRange = (from: number, to: number): boolean => {
          for (let i = from; i <= to; i++) {
            const x = xValues[i];
            if (typeof x !== "number" || !Number.isFinite(x)) continue;
            if (loX !== null && hiX !== null && (x <= loX || x >= hiX)) continue;
            if (visit(x, finiteNumber(yValues[i])) === false) return false;
          }
          return true;
        };
        if (loX === null || hiX === null) {
          visitRange(loIdx, plotData.samples ? xValues.length - 1 : hiIdx);
          return;
        }
        const valueAt = (x: number) =>
          interpolateAt(xValues, yValues, snapToEnds(xValues, x), plotData.xLog);
        if (visit(loX, valueAt(loX)) === false) return;
        const from = firstIndexGt(xValues, loX);
        const to = Math.min(xValues.length - 1, lastIndexLt(xValues, hiX));
        if (!visitRange(from, to)) return;
        if (hiX > loX) visit(hiX, valueAt(hiX));
      };

      let count = 0;
      let min = Infinity;
      let max = -Infinity;
      let validSpan = 0;
      let hasPrev = false;
      let prevX = 0;
      let prevY = 0;
      let area = 0;
      let areaSq = 0;
      let sumY = 0;
      let sumYSq = 0;

      visitSamples((x, y) => {
        if (y === null) {
          // Do not bridge integration intervals across missing/undefined samples.
          hasPrev = false;
          return;
        }
        const ySq = y * y;
        if (count === 0) {
          min = y;
          max = y;
        } else {
          if (y < min) min = y;
          if (y > max) max = y;
        }
        if (hasPrev) {
          const dx = x - prevX;
          if (dx > 0) {
            validSpan += dx;
            area += ((prevY + y) / 2) * dx;
            // Exact integral of y(t)² over each piecewise-linear segment: (a² + a·b + b²) / 3 · dx.
            areaSq += ((prevY * prevY + prevY * y + ySq) / 3) * dx;
          }
        }
        hasPrev = true;
        prevX = x;
        prevY = y;
        sumY += y;
        sumYSq += ySq;
        count++;
      });

      if (count === 0) {
        return {
          name: s.name,
          unit: s.unit,
          color: s.color,
          min: null,
          max: null,
          peak: null,
          peakToPeak: null,
          mean: null,
          rms: null,
          riseTime: null,
        };
      }

      const mean = validSpan > 0 ? area / validSpan : sumY / count;
      const meanSq = validSpan > 0 ? areaSq / validSpan : sumYSq / count;
      const rms = Math.sqrt(Math.max(0, meanSq));

      let riseTime: number | null = null;
      if (plotData.xUnit === "s" && count >= 2 && max - min > 0) {
        const ySpan = max - min;
        const y10 = min + 0.1 * ySpan;
        const y90 = min + 0.9 * ySpan;
        let hasRisePrev = false;
        let rPrevX = 0;
        let rPrevY = 0;
        let t10: number | null = null;

        visitSamples((x, y) => {
          if (y === null) {
            hasRisePrev = false;
            t10 = null;
            return;
          }
          if (!hasRisePrev) {
            hasRisePrev = true;
            rPrevX = x;
            rPrevY = y;
            return;
          }
          if (rPrevY <= y10 && y > y10) {
            t10 = rPrevY === y ? rPrevX : rPrevX + ((y10 - rPrevY) / (y - rPrevY)) * (x - rPrevX);
          } else if (y < y10) {
            t10 = null;
          }
          if (t10 !== null && rPrevY < y90 && y >= y90) {
            const t90 =
              rPrevY === y ? rPrevX : rPrevX + ((y90 - rPrevY) / (y - rPrevY)) * (x - rPrevX);
            riseTime = t90 >= t10 ? t90 - t10 : null;
            return false;
          }
          rPrevX = x;
          rPrevY = y;
          return undefined;
        });
      }

      return {
        name: s.name,
        unit: s.unit,
        color: s.color,
        min,
        max,
        peak: Math.max(Math.abs(min), Math.abs(max)),
        peakToPeak: max - min,
        mean,
        rms,
        riseTime,
      };
    });
}

function csvCell(value: string): string {
  // Neutralize spreadsheet formula prefixes while keeping numeric formatting untouched.
  const safe = /^[\t\r\n ]*[=+\-@]|^[\t\r\n]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function formatCsvNumber(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}

interface StepCsvBlock {
  /** Label of the step (e.g. `R1 = 1 kΩ`), if any. */
  label: string | undefined;
  xValues: readonly number[];
  columns: { header: string; values: ArrayLike<number | null | undefined> }[];
}

/**
 * CSV of a sweep too large for one merged X column: the steps are side by side, each one with its
 * own X column and exactly its simulated samples. Shorter steps leave empty cells at the end.
 */
function buildPerStepCsv(xLabel: string, blocks: readonly StepCsvBlock[]): string {
  const header = blocks.flatMap((b) => [
    csvCell(b.label ? formatStepSeriesName(xLabel, b.label) : xLabel),
    ...b.columns.map((c) => csvCell(c.header)),
  ]);
  const lines = [header.join(",")];
  const rowCount = blocks.reduce((n, b) => Math.max(n, b.xValues.length), 0);
  for (let i = 0; i < rowCount; i++) {
    lines.push(
      blocks
        .flatMap((b) => [
          formatCsvNumber(b.xValues[i]),
          ...b.columns.map((c) => formatCsvNumber(c.values[i])),
        ])
        .join(","),
    );
  }
  return lines.join("\n");
}

/**
 * Build RFC 4180 CSV content for `.tran` or `.dc` plot data, including only `visibleNames`.
 * Returns `null` when no visible series or sample exists.
 */
export function buildPlotCsv(
  plotData: TranPlotData,
  visibleNames: ReadonlySet<string>,
): string | null {
  const visible = plotData.series.filter((s) => visibleNames.has(s.name));
  if (visible.length === 0 || plotData.xValues.length === 0) return null;

  const columns = visible.map((s) => ({
    header: s.unit ? `${s.name} (${s.unit})` : s.name,
    stepLabel: s.stepLabel,
    samples: seriesSamples(plotData, s.seriesIndex) ?? { xValues: [], yValues: [] },
  }));

  if (plotData.samples && plotData.xValues.length * columns.length > MAX_ALIGNED_VALUES) {
    const blocks: StepCsvBlock[] = [];
    for (const { header, stepLabel, samples } of columns) {
      let block = blocks.find((b) => b.label === stepLabel && b.xValues === samples.xValues);
      if (!block) {
        block = { label: stepLabel, xValues: samples.xValues, columns: [] };
        blocks.push(block);
      }
      block.columns.push({ header, values: samples.yValues });
    }
    return buildPerStepCsv(plotData.xLabel, blocks);
  }

  const header = [csvCell(plotData.xLabel), ...columns.map((c) => csvCell(c.header))].join(",");
  const values = columns.map(({ samples }) =>
    plotData.samples
      ? resampleSeriesToAxis(samples.xValues, samples.yValues, plotData.xValues)
      : samples.yValues,
  );
  const rows = plotData.xValues.map((x, idx) =>
    [formatCsvNumber(x), ...values.map((v) => formatCsvNumber(v[idx]))].join(","),
  );
  return [header, ...rows].join("\n");
}

/**
 * Build RFC 4180 CSV content for `.ac` Bode plots (frequency + Gain and Phase columns per visible
 * trace). Returns `null` when no visible series or frequency sample exists.
 */
export function buildBodeCsv(bode: BodePlotData, visibleNames: ReadonlySet<string>): string | null {
  const phaseByName = new Map(bode.phase.series.map((s) => [s.name, s]));
  const pairs = bode.gain.series
    .filter((g) => visibleNames.has(g.name))
    .map((g) => ({ gain: g, phase: phaseByName.get(g.name) }));
  if (pairs.length === 0 || bode.gain.xValues.length === 0) return null;

  const headerCells = [csvCell(bode.gain.xLabel)];
  for (const { gain, phase } of pairs) {
    headerCells.push(csvCell(`${gain.name} Gain (${gain.unit})`));
    if (phase) headerCells.push(csvCell(`${phase.name} Phase (${phase.unit})`));
  }

  const rows = bode.gain.xValues.map((freq, rowIdx) => {
    const cells = [formatCsvNumber(freq)];
    for (const { gain, phase } of pairs) {
      cells.push(formatCsvNumber(bode.gain.data[gain.seriesIndex]?.[rowIdx]));
      if (phase) cells.push(formatCsvNumber(bode.phase.data[phase.seriesIndex]?.[rowIdx]));
    }
    return cells.join(",");
  });

  return [headerCells.join(","), ...rows].join("\n");
}

/**
 * Build RFC 4180 CSV content for an operating point (`.op`) result table,
 * including a comparison column per step for `.step` sweeps.
 */
export function buildOpCsv(result: SimulationResult): string | null {
  if (isSteppedResult(result)) {
    const sorted = sortSteppedEntries(result.steps!);
    if (sorted.length === 0) return null;
    const baseMeta = collectStepBaseTraces(sorted.map(({ step }) => step as PlotStepResult));
    if (baseMeta.length === 0) return null;
    const stepLabels = buildStepLabels(
      sorted.map(({ step }) => step),
      result.sweep,
    );
    const header = [
      csvCell(t("plot.csv.quantity")),
      csvCell(t("plot.csv.unit")),
      ...stepLabels.map(csvCell),
    ].join(",");
    const rows = baseMeta.map((meta) =>
      [
        csvCell(meta.name),
        csvCell(meta.unit),
        ...sorted.map(({ step }) =>
          formatCsvNumber(step.traces?.find((tr) => tr.name === meta.name)?.values[0]),
        ),
      ].join(","),
    );
    return [header, ...rows].join("\n");
  }

  const traces = result.traces ?? [];
  if (traces.length === 0) return null;
  const header = t("plot.csv.opHeader");
  const rows = traces.map((t) =>
    [csvCell(t.name), formatCsvNumber(t.values[0]), csvCell(t.unit)].join(","),
  );
  return [header, ...rows].join("\n");
}

/**
 * Build RFC 4180 CSV content for a DC transfer function (`.tf`) result table.
 * Returns `null` when the result is not a `.tf` analysis or has no transfer data.
 */
export function buildTfCsv(result: SimulationResult): string | null {
  if (result.analysis !== "tf" || !result.transfer) return null;
  const tf = result.transfer;
  const header = t("plot.csv.opHeader");
  const rows = [
    [
      csvCell(t("plot.tf.gainRow", { output: tf.output, input: tf.input_source })),
      formatCsvNumber(tf.gain),
      csvCell(tf.gain_unit),
    ].join(","),
    [
      csvCell(t("plot.tf.inputResistanceRow", { input: tf.input_source })),
      formatCsvNumber(tf.input_resistance),
      csvCell("Ω"),
    ].join(","),
    [
      csvCell(t("plot.tf.outputResistanceRow", { output: tf.output })),
      formatCsvNumber(tf.output_resistance),
      csvCell("Ω"),
    ].join(","),
  ];
  return [header, ...rows].join("\n");
}

export interface NoisePlotData {
  plot: TranPlotData;
  output: string;
  inputSource: string;
  outputTotal: number | null;
  inputTotal: number | null;
  inputTotalUnit: "V" | "A";
  inputUnit: "V/√Hz" | "A/√Hz";
  fStart: number;
  fStop: number;
}

/**
 * Transform a `.noise` `SimulationResult` into a logarithmic-frequency `NoisePlotData` object
 * containing output (`onoise`) and input-referred (`inoise`) spectral densities plus RMS totals.
 * Returns `null` when missing noise data, frequency axis, or valid positive frequencies.
 */
export function buildNoisePlotData(result: SimulationResult): NoisePlotData | null {
  if (result.analysis !== "noise" || !result.noise || !result.axis) return null;
  const { noise, axis } = result;
  const count = axis.values.length;
  if (count === 0) return null;

  const validIndices: number[] = [];
  for (let i = 0; i < count; i++) {
    const f = axis.values[i];
    if (typeof f === "number" && Number.isFinite(f) && f > 0) {
      validIndices.push(i);
    }
  }
  if (validIndices.length === 0) return null;

  validIndices.sort((a, b) => (axis.values[a] ?? 0) - (axis.values[b] ?? 0));

  const xValues = validIndices.map((i) => axis.values[i]!);
  const outputValues: (number | null)[] = validIndices.map((i) => {
    const v = noise.output_spectrum[i];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  });
  const inputValues: (number | null)[] = validIndices.map((i) => {
    const v = noise.input_spectrum[i];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  });

  // The traces are named like the cursor table, the totals and the raw CSV ("Output noise
  // (v(out))"), rather than ngspice's `onoise` / `inoise`, so the legend, both CSV exports and
  // the image export all show the same name.
  const series: PlotSeriesMeta[] = [
    {
      seriesIndex: 1,
      name: t("plot.noise.outputSeries", { output: noise.output }),
      kind: "computed",
      unit: "V/√Hz",
      color: TRACE_COLORS[0],
    },
    {
      seriesIndex: 2,
      name: t("plot.noise.inputSeries", { input: noise.input_source }),
      kind: "computed",
      unit: noise.input_unit,
      color: TRACE_COLORS[1],
    },
  ];

  const { leftAxis, rightAxis, hasVoltage, hasCurrent } = buildAxesForSeries(series);
  const fStart = xValues[0]!;
  const fStop = xValues[xValues.length - 1]!;

  const plot: TranPlotData = {
    xLabel: t("plot.axis.frequencyHz"),
    xUnit: "Hz",
    xLog: true,
    xValues,
    xMin: fStart,
    xMax: fStop,
    leftAxis,
    rightAxis,
    hasVoltage,
    hasCurrent,
    series,
    data: [xValues, outputValues, inputValues],
  };

  return {
    plot,
    output: noise.output,
    inputSource: noise.input_source,
    outputTotal:
      typeof noise.output_total === "number" && Number.isFinite(noise.output_total)
        ? noise.output_total
        : null,
    inputTotal:
      typeof noise.input_total === "number" && Number.isFinite(noise.input_total)
        ? noise.input_total
        : null,
    inputTotalUnit: noise.input_total_unit,
    inputUnit: noise.input_unit,
    fStart,
    fStop,
  };
}

/**
 * Build RFC 4180 CSV content for a `.noise` analysis result containing raw output and
 * input-referred spectral densities across the simulated frequency band.
 * Returns `null` when missing noise data or frequency samples.
 */
export function buildNoiseCsv(result: SimulationResult): string | null {
  if (result.analysis !== "noise" || !result.noise || !result.axis) return null;
  const { noise, axis } = result;
  const count = axis.values.length;
  if (count === 0) return null;

  const indices = Array.from({ length: count }, (_, i) => i);
  if (count >= 2 && (axis.values[count - 1] ?? 0) < (axis.values[0] ?? 0)) {
    indices.reverse();
  }

  const header = [
    csvCell(t("plot.axis.frequencyHz")),
    csvCell(`${t("plot.noise.outputSeries", { output: noise.output })} (V/√Hz)`),
    csvCell(`${t("plot.noise.inputSeries", { input: noise.input_source })} (${noise.input_unit})`),
  ].join(",");

  const rows = indices.map((i) =>
    [
      formatCsvNumber(axis.values[i]),
      formatCsvNumber(noise.output_spectrum[i]),
      formatCsvNumber(noise.input_spectrum[i]),
    ].join(","),
  );
  return [header, ...rows].join("\n");
}

function buildSteppedRawCsv(result: SimulationResult): string | null {
  interface RawAcNorm {
    step: NonNullable<SimulationResult["steps"]>[number];
    axis: NonNullable<SimulationResult["axis"]>;
    xValues: number[];
    traces: NonNullable<SimulationResult["traces"]>;
    reMap: Map<string, (number | null)[]>;
    imMap: Map<string, (number | null)[]>;
  }

  const prepared: RawAcNorm[] = [];
  const isAc = result.analysis === "ac";

  for (const step of result.steps ?? []) {
    const stepTraces = step.traces ?? [];
    if (!step.axis || step.axis.values.length === 0 || stepTraces.length === 0) continue;

    let pointCount = step.axis.values.length;
    for (const tr of stepTraces) {
      pointCount = Math.min(pointCount, tr.values.length);
    }
    if (pointCount === 0) continue;

    const indices = Array.from({ length: pointCount }, (_, i) => i);
    if (pointCount >= 2 && (step.axis.values[pointCount - 1] ?? 0) < (step.axis.values[0] ?? 0)) {
      indices.reverse();
    }
    const xValues = indices.map((i) => step.axis!.values[i]!);
    const reMap = new Map<string, (number | null)[]>();
    const imMap = new Map<string, (number | null)[]>();
    for (const tr of stepTraces) {
      reMap.set(
        tr.name,
        indices.map((i) => finiteNumber(tr.values[i])),
      );
      if (isAc) {
        imMap.set(
          tr.name,
          indices.map((i) => finiteNumber(tr.imag?.[i])),
        );
      }
    }
    prepared.push({ step, axis: step.axis, xValues, traces: stepTraces, reMap, imMap });
  }
  if (prepared.length === 0) return null;

  const baseTraces = collectStepBaseTraces(prepared as readonly { traces?: PlotTrace[] }[]);
  if (baseTraces.length === 0) return null;

  const stepAxes = prepared.map((p) => p.xValues);
  const xValues = alignStepAxes(stepAxes);
  if (xValues.length === 0) return null;

  const stepLabels = buildStepLabels(
    prepared.map((p) => p.step),
    result.sweep,
  );
  const firstAxis = prepared[0]!.axis;
  const xLabel = axisLabelFor(firstAxis.name, firstAxis.unit);

  const columnCount = baseTraces.length * prepared.length * (isAc ? 2 : 1);
  if (exceedsAlignedBudget(stepAxes, xValues, columnCount)) {
    const blocks = prepared.map((p, k): StepCsvBlock => {
      const label = stepLabels[k]!;
      const columns: StepCsvBlock["columns"] = [];
      for (const { name, unit } of baseTraces) {
        const re = p.reMap.get(name);
        if (!re) continue;
        const colName = formatStepSeriesName(name, label);
        if (isAc) {
          columns.push(
            { header: `${colName} Re (${unit})`, values: re },
            { header: `${colName} Im (${unit})`, values: p.imMap.get(name) ?? [] },
          );
        } else {
          columns.push({ header: unit ? `${colName} (${unit})` : colName, values: re });
        }
      }
      return { label, xValues: p.xValues, columns };
    });
    return buildPerStepCsv(xLabel, blocks);
  }

  const headerCells = [csvCell(xLabel)];
  const columns: (number | null)[][] = [];
  const missingY = () => new Array<number | null>(xValues.length).fill(null);
  const exactGrids = prepared.map((p) => axesEqual(p.xValues, xValues));

  for (const base of baseTraces) {
    for (let k = 0; k < prepared.length; k++) {
      const p = prepared[k]!;
      const colName = formatStepSeriesName(base.name, stepLabels[k]!);
      const exactGrid = exactGrids[k]!;
      const rawRe = p.reMap.get(base.name);
      const resampledRe = rawRe
        ? exactGrid
          ? rawRe
          : resampleSeriesToAxis(p.xValues, rawRe, xValues, isAc)
        : missingY();

      if (isAc) {
        headerCells.push(
          csvCell(`${colName} Re (${base.unit})`),
          csvCell(`${colName} Im (${base.unit})`),
        );
        const rawIm = p.imMap.get(base.name);
        const resampledIm = rawIm
          ? exactGrid
            ? rawIm
            : resampleSeriesToAxis(p.xValues, rawIm, xValues, true)
          : missingY();
        columns.push(resampledRe, resampledIm);
      } else {
        headerCells.push(csvCell(base.unit ? `${colName} (${base.unit})` : colName));
        columns.push(resampledRe);
      }
    }
  }

  const rows = xValues.map((x, rowIdx) =>
    [formatCsvNumber(x), ...columns.map((col) => formatCsvNumber(col[rowIdx]))].join(","),
  );
  return [headerCells.join(","), ...rows].join("\n");
}

/**
 * Build RFC 4180 CSV content containing ALL raw simulation traces (regardless of legend selection).
 * - `.op`: exports all operating-point values (`Grandeur,Valeur,Unité` or per-step columns).
 * - `.tran` / `.dc`: X axis column followed by `<name> (<unit>)` for every trace (and step).
 * - `.ac`: frequency column followed by `<name> Re (<unit>)` and `<name> Im (<unit>)`.
 * Returns `null` when there are no traces or no samples.
 */
export function buildRawCsv(result: SimulationResult): string | null {
  if (result.analysis === "op") {
    return buildOpCsv(result);
  }
  if (result.analysis === "tf") {
    return buildTfCsv(result);
  }
  if (result.analysis === "noise") {
    return buildNoiseCsv(result);
  }
  if (isSteppedResult(result)) {
    const stepped = buildSteppedRawCsv(result);
    if (stepped) return stepped;
  }

  const traces = result.traces ?? [];
  if (!result.axis || result.axis.values.length === 0 || traces.length === 0) {
    return null;
  }

  let pointCount = result.axis.values.length;
  for (const t of traces) {
    pointCount = Math.min(pointCount, t.values.length);
  }
  if (pointCount === 0) return null;

  const indices = Array.from({ length: pointCount }, (_, i) => i);
  if (pointCount >= 2 && (result.axis.values[pointCount - 1] ?? 0) < (result.axis.values[0] ?? 0)) {
    indices.reverse();
  }

  const xHeader = csvCell(axisLabelFor(result.axis.name, result.axis.unit));
  if (result.analysis === "ac") {
    const headerCells = [xHeader];
    for (const t of traces) {
      headerCells.push(csvCell(`${t.name} Re (${t.unit})`), csvCell(`${t.name} Im (${t.unit})`));
    }
    const rows = indices.map((i) => {
      const cells = [formatCsvNumber(result.axis!.values[i])];
      for (const t of traces) {
        cells.push(formatCsvNumber(t.values[i]), formatCsvNumber(t.imag?.[i]));
      }
      return cells.join(",");
    });
    return [headerCells.join(","), ...rows].join("\n");
  }

  const header = [xHeader, ...traces.map((t) => csvCell(`${t.name} (${t.unit})`))].join(",");
  const rows = indices.map((i) =>
    [
      formatCsvNumber(result.axis!.values[i]),
      ...traces.map((t) => formatCsvNumber(t.values[i])),
    ].join(","),
  );
  return [header, ...rows].join("\n");
}

export interface FftTraceOption {
  name: string;
  unit: string;
  axisValues: readonly number[];
  values: readonly number[];
  color: string;
}

/**
 * Build selectable FFT signal options (per step when `.step` is active) using the active locale
 * for step labels and matching the series order and colors used in `buildPlotData`.
 */
export function buildFftTraceOptions(result: SimulationResult): FftTraceOption[] {
  if (isSteppedResult(result)) {
    const validSteps = (result.steps ?? []).filter(
      (s) => s.axis && s.axis.values.length > 0 && (s.traces?.length ?? 0) > 0,
    );
    if (validSteps.length > 0) {
      const baseNames: string[] = [];
      const seen = new Set<string>();
      for (const s of validSteps) {
        for (const tr of s.traces ?? []) {
          if (!seen.has(tr.name)) {
            seen.add(tr.name);
            baseNames.push(tr.name);
          }
        }
      }
      const stepLabels = buildStepLabels(validSteps, result.sweep);
      const opts: FftTraceOption[] = [];
      for (const baseName of baseNames) {
        for (let k = 0; k < validSteps.length; k++) {
          const step = validSteps[k]!;
          const tr = step.traces?.find((t) => t.name === baseName);
          const idx = opts.length;
          opts.push({
            name: formatStepSeriesName(baseName, stepLabels[k]!),
            unit: tr?.unit ?? "",
            axisValues: tr ? (step.axis?.values ?? []) : [],
            values: tr?.values ?? [],
            color: TRACE_COLORS[idx % TRACE_COLORS.length] ?? TRACE_COLORS[0],
          });
        }
      }
      return opts;
    }
  }

  const baseTraces = result.traces ?? [];
  const baseAxis = result.axis?.values ?? [];
  return baseTraces.map((tr, idx) => ({
    name: tr.name,
    unit: tr.unit,
    axisValues: baseAxis,
    values: tr.values,
    color: TRACE_COLORS[idx % TRACE_COLORS.length] ?? TRACE_COLORS[0],
  }));
}
