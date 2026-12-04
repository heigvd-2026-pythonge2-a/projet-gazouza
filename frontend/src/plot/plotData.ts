// Pure data transformation, cursor math, and zoom helpers for simulation plots (.tran, .ac, .dc).

import type uPlot from "uplot";

import type { SimulationResult } from "../api/client";
import { parseSpiceNumber, probeName, type Probe } from "../store";
import { formatSI, formatSignedSI } from "./siFormat";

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

export type PlotUnit = "V" | "A" | "dB" | "V/V" | "°";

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
  kind: "voltage" | "current";
  unit: PlotUnit;
  color: string;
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
}

export interface BodePlotData {
  gain: TranPlotData;
  phase: TranPlotData;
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

/**
 * Append synthetic traces (`values(plus) - values(minus)`) for active differential probes in
 * `.tran` and `.dc` analyses. Returns `result` untouched for other analyses or when no valid
 * differential probe applies.
 */
export function withDifferentialProbes(
  result: SimulationResult,
  probes: readonly Probe[],
): SimulationResult {
  const baseTraces = result.traces ?? [];
  if (
    (result.analysis !== "tran" && result.analysis !== "dc") ||
    baseTraces.length === 0 ||
    probes.length === 0
  ) {
    return result;
  }

  const extra: NonNullable<SimulationResult["traces"]> = [];
  const seen = new Set(baseTraces.map((t) => t.name));

  for (const probe of probes) {
    if (!probe.minus) continue;
    const name = probeName(probe);
    if (seen.has(name)) continue;

    const plus = baseTraces.find((t) => t.name === probe.trace && t.kind === probe.kind);
    const minus = baseTraces.find((t) => t.name === probe.minus!.trace && t.kind === probe.kind);
    if (!plus || !minus) continue;

    const len = Math.min(plus.values.length, minus.values.length);
    const values = new Array<number>(len);
    for (let i = 0; i < len; i++) {
      const a = plus.values[i]!;
      const b = minus.values[i]!;
      values[i] = Number.isFinite(a) && Number.isFinite(b) ? a - b : Number.NaN;
    }

    seen.add(name);
    extra.push({
      name,
      kind: probe.kind,
      unit: plus.unit,
      net: null,
      component_id: null,
      pin: null,
      values,
      imag: null,
    });
  }

  return extra.length > 0 ? { ...result, traces: [...baseTraces, ...extra] } : result;
}

/**
 * Return the deterministic `TRACE_COLORS` color assigned to `name` in plots and legends,
 * matching both raw traces and synthetic differential probes for `result` and `probes`.
 */
export function colorForTrace(
  result: SimulationResult | null,
  probes: readonly Probe[],
  name: string,
): string {
  if (!result) return TRACE_COLORS[0];
  const traces = withDifferentialProbes(result, probes).traces ?? [];
  const idx = traces.findIndex((t) => t.name === name);
  return idx >= 0 ? (TRACE_COLORS[idx % TRACE_COLORS.length] ?? TRACE_COLORS[0]) : TRACE_COLORS[0];
}

function axisLabelFor(name: string, unit: string): string {
  const label = name === "time" ? "Temps" : name === "frequency" ? "Fréquence" : name;
  return unit ? `${label} (${unit})` : label;
}

/**
 * Align `(x, yArrays)` to a common length and reverse all arrays if `x` is descending
 * (e.g. a decreasing `.dc` sweep), since uPlot and binary search require ascending X.
 */
function normalizeOrderedArrays<T>(
  axisValues: readonly number[],
  yArrays: readonly (readonly T[])[],
): { xValues: number[]; yArrays: T[][] } | null {
  let pointCount = axisValues.length;
  for (const arr of yArrays) {
    pointCount = Math.min(pointCount, arr.length);
  }
  if (pointCount === 0) return null;

  const xValues = axisValues.slice(0, pointCount);
  const alignedY = yArrays.map((arr) => arr.slice(0, pointCount));

  if (pointCount >= 2 && (xValues[pointCount - 1] ?? 0) < (xValues[0] ?? 0)) {
    xValues.reverse();
    for (const arr of alignedY) arr.reverse();
  }
  return { xValues, yArrays: alignedY };
}

/**
 * Convert a `.tran` or `.dc` `SimulationResult` into aligned arrays and series metadata for uPlot.
 * Returns `null` when there is no axis or no plottable points.
 */
export function buildPlotData(result: SimulationResult): TranPlotData | null {
  const traces = result.traces ?? [];
  if (!result.axis || result.axis.values.length === 0 || traces.length === 0) {
    return null;
  }

  const normalized = normalizeOrderedArrays(
    result.axis.values,
    traces.map((t) => t.values),
  );
  if (!normalized) return null;

  const { xValues, yArrays } = normalized;
  const xMin = xValues[0] ?? 0;
  const xMax = xValues[xValues.length - 1] ?? xMin;

  const series: PlotSeriesMeta[] = [];
  let hasVoltage = false;
  let hasCurrent = false;

  traces.forEach((trace, idx) => {
    const unit = trace.unit;
    if (unit === "V") hasVoltage = true;
    if (unit === "A") hasCurrent = true;
    series.push({
      seriesIndex: idx + 1,
      name: trace.name,
      kind: trace.kind,
      unit,
      color: TRACE_COLORS[idx % TRACE_COLORS.length] ?? "#2563eb",
    });
  });

  return {
    xLabel: axisLabelFor(result.axis.name, result.axis.unit),
    xUnit: result.axis.unit,
    xLog: false,
    xValues,
    leftAxis: hasVoltage ? { scale: "V", label: "Tension (V)" } : null,
    rightAxis: hasCurrent ? { scale: "A", label: "Courant (A)" } : null,
    series,
    data: [xValues, ...yArrays],
    xMin,
    xMax,
    hasVoltage,
    hasCurrent,
  };
}

/**
 * Convert an `.ac` `SimulationResult` into linked Gain (`dB` or linear `V/V`) and Phase (`°`)
 * datasets on a logarithmic frequency axis. Phase is unwrapped across adjacent frequencies.
 */
export function buildBodePlotData(
  result: SimulationResult,
  gainUnit: BodeGainUnit = "db",
): BodePlotData | null {
  const traces = result.traces ?? [];
  if (!result.axis || result.axis.values.length === 0 || traces.length === 0) {
    return null;
  }

  let pointCount = result.axis.values.length;
  for (const trace of traces) {
    pointCount = Math.min(pointCount, trace.values.length);
  }
  if (pointCount === 0) return null;

  // Keep only strictly positive frequencies because log10(f) requires f > 0.
  const rawX = result.axis.values.slice(0, pointCount);
  const indices: number[] = [];
  for (let i = 0; i < pointCount; i++) {
    const f = rawX[i];
    if (typeof f === "number" && Number.isFinite(f) && f > 0) indices.push(i);
  }
  if (indices.length === 0) return null;

  if (indices.length >= 2 && (rawX[indices[indices.length - 1]!] ?? 0) < (rawX[indices[0]!] ?? 0)) {
    indices.reverse();
  }

  const xValues = indices.map((i) => rawX[i]!);
  const xMin = xValues[0] ?? 1;
  const xMax = xValues[xValues.length - 1] ?? xMin;
  const xLabel = axisLabelFor(result.axis.name, result.axis.unit);

  const yUnit: PlotUnit = gainUnit === "linear" ? "V/V" : "dB";
  const yAxisLabel = gainUnit === "linear" ? "Gain (V/V)" : "Gain (dB)";

  const gainArrays: (number | null)[][] = [];
  const phaseArrays: (number | null)[][] = [];
  const gainSeries: PlotSeriesMeta[] = [];
  const phaseSeries: PlotSeriesMeta[] = [];

  traces.forEach((trace, idx) => {
    const color = TRACE_COLORS[idx % TRACE_COLORS.length] ?? "#2563eb";
    const imag = trace.imag ?? [];
    const gains: (number | null)[] = [];
    const phases: (number | null)[] = [];
    let prevPhase: number | null = null;

    for (const i of indices) {
      const re = trace.values[i] ?? 0;
      const im = imag[i] ?? 0;
      const mag = Math.hypot(re, im);
      if (!Number.isFinite(mag)) {
        gains.push(null);
        phases.push(null);
        continue;
      }
      if (gainUnit === "linear") {
        gains.push(mag);
      } else {
        gains.push(linearToDb(mag));
      }
      if (mag <= 0) {
        phases.push(null);
        continue;
      }
      let deg = (Math.atan2(im, re) * 180) / Math.PI;
      if (prevPhase !== null) {
        while (deg - prevPhase > 180) deg -= 360;
        while (deg - prevPhase < -180) deg += 360;
      }
      prevPhase = deg;
      phases.push(deg);
    }

    gainArrays.push(gains);
    phaseArrays.push(phases);
    gainSeries.push({
      seriesIndex: idx + 1,
      name: trace.name,
      kind: trace.kind,
      unit: yUnit,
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

  return {
    gain: {
      xLabel,
      xUnit: result.axis.unit,
      xLog: true,
      xValues,
      leftAxis: { scale: yUnit, label: yAxisLabel },
      rightAxis: null,
      series: gainSeries,
      data: [xValues, ...gainArrays],
      xMin,
      xMax,
      hasVoltage: true,
      hasCurrent: false,
    },
    phase: {
      xLabel,
      xUnit: result.axis.unit,
      xLog: true,
      xValues,
      leftAxis: { scale: "°", label: "Phase (°)" },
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

/**
 * Linearly interpolate `yValues` at continuous `x` over sorted ascending `xValues`.
 * When `log` is true and endpoints are strictly positive, interpolates linearly in `log10(x)`.
 * Returns `null` when `x` is out of bounds or enclosing samples are missing/non-finite.
 */
export function interpolateAt(
  xValues: readonly number[],
  yValues: ArrayLike<number | null | undefined>,
  x: number,
  log = false,
): number | null {
  if (!Number.isFinite(x)) return null;
  const n = Math.min(xValues.length, yValues.length);
  if (n === 0) return null;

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
  if (n === 1) return x === firstX ? finiteNumber(yValues[0]) : null;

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
  if (x === x0) return finiteNumber(yValues[lo]);
  if (x === x1) return finiteNumber(yValues[hi]);

  const y0 = finiteNumber(yValues[lo]);
  const y1 = finiteNumber(yValues[hi]);
  if (y0 === null || y1 === null) return null;
  if (x1 === x0) return y0;

  const t =
    log && x > 0 && x0 > 0 && x1 > 0
      ? (Math.log10(x) - Math.log10(x0)) / (Math.log10(x1) - Math.log10(x0))
      : (x - x0) / (x1 - x0);
  return y0 + t * (y1 - y0);
}

export type CursorInputResult =
  { kind: "x"; value: number } | { kind: "y"; value: number; unit: PlotUnit } | { error: string };

export interface CursorInputContext {
  xUnit: string;
  yUnits?: readonly PlotUnit[];
}

const NO_SI_PREFIX_UNITS = new Set(["dB", "°", "V/V"]);
const UNIT_INPUT_RE =
  /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(?:\s*(meg|[fpnumkgt])(v\/v|hz|db|°|v|a|s)|\s*(v\/v|hz|db|°|v|a|s))$/i;

function canonicalUnit(rawUnit: string): PlotUnit | "s" | "Hz" | null {
  switch (rawUnit.toLowerCase()) {
    case "v/v":
      return "V/V";
    case "hz":
      return "Hz";
    case "db":
      return "dB";
    case "°":
      return "°";
    case "v":
      return "V";
    case "a":
      return "A";
    case "s":
      return "s";
    default:
      return null;
  }
}

/**
 * Parse a numeric cursor input with optional SI suffix and unit (e.g. `5ms`, `4,5ms`, `5V`,
 * `10mA`, `1kHz`, `-3dB`, `0,707 V/V`, `-45°`). Bare numbers or numbers matching `xUnit` target an
 * X position; values ending with a trace unit target a Y level crossing.
 */
export function parseCursorInput(
  raw: string,
  expected: string | CursorInputContext,
): CursorInputResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { error: "Saisis une position ou une valeur (ex. 5ms ou 5V)." };
  }

  const xUnit = typeof expected === "string" ? expected : expected.xUnit;
  const defaultYUnits: readonly PlotUnit[] =
    xUnit.toLowerCase() === "hz" ? ["dB", "V/V", "°"] : ["V", "A"];
  const yUnits = typeof expected === "string" ? defaultYUnits : (expected.yUnits ?? defaultYUnits);

  const normalized = trimmed.replace(/,/g, ".").replace(/[µμ]/g, "u");
  const match = UNIT_INPUT_RE.exec(normalized);

  if (match) {
    const num = match[1]!;
    const prefix = match[2] ?? "";
    const unitRaw = (match[3] ?? match[4])!;
    const unit = canonicalUnit(unitRaw);
    if (!unit) {
      return { error: `Valeur invalide : « ${trimmed} ».` };
    }
    if (prefix && NO_SI_PREFIX_UNITS.has(unit)) {
      return { error: `Valeur invalide : « ${trimmed} » (pas de préfixe devant ${unit}).` };
    }
    // Before an explicit unit (e.g. "5MHz", "2MV"), uppercase "M" means mega (1e6), while "m" stays milli (1e-3).
    const spicePrefix = prefix === "M" ? "meg" : prefix;
    const value = parseSpiceNumber(`${num}${spicePrefix}`);
    if (value === null) {
      return { error: `Valeur invalide : « ${trimmed} ».` };
    }

    if (unit.toLowerCase() === xUnit.toLowerCase()) {
      return { kind: "x", value };
    }
    if (yUnits.includes(unit as PlotUnit)) {
      return { kind: "y", value, unit: unit as PlotUnit };
    }
    return { error: `L'unité « ${unit} » ne correspond pas à ce graphique.` };
  }

  const value = parseSpiceNumber(normalized);
  if (value === null) {
    return { error: `Valeur invalide : « ${trimmed} ».` };
  }
  return { kind: "x", value };
}

export type CrossingDirection = "next" | "prev";
export type CrossingEdge = "both" | "rising" | "falling";

export type CrossingResult = { status: "found"; x: number; wrapped?: true } | { status: "never" };

/**
 * Find the next or previous exact X crossing where `yValues` crosses `targetY` relative to `fromX`,
 * using linear interpolation between enclosing samples (or log10 interpolation when `log` is true).
 */
export function findCrossing(
  xValues: readonly number[],
  yValues: ArrayLike<number | null | undefined>,
  targetY: number,
  fromX: number,
  direction: CrossingDirection = "next",
  edge: CrossingEdge = "both",
  log = false,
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
            const t = (targetY - y0) / (y1 - y0);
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
        error: `${formatSI(parsed.value, xUnit)} est avant le début de la simulation (${formatSI(xMin, xUnit)})`,
      };
    }
    if (parsed.value > xMax) {
      return {
        error: `${formatSI(parsed.value, xUnit)} est après la fin de la simulation (${formatSI(xMax, xUnit)})`,
      };
    }
    return { x: parsed.value };
  }

  const chosen =
    targetSeries.find((s) => s.name === preferredTraceName && s.unit === parsed.unit) ??
    targetSeries.find((s) => s.unit === parsed.unit);
  if (!chosen) {
    return { error: `Aucune trace visible en ${parsed.unit}.` };
  }

  const crossing = findCrossing(
    chosen.xValues,
    chosen.yValues,
    parsed.value,
    fromX,
    direction,
    edge,
    chosen.xLog,
  );
  if (crossing.status === "found") {
    return { x: crossing.x, matchedTraceName: chosen.name };
  }
  const edgeNote =
    edge === "rising" ? " (front montant)" : edge === "falling" ? " (front descendant)" : "";
  return {
    error: `${formatSI(parsed.value, parsed.unit)} n'est jamais atteint sur ${chosen.name}${edgeNote}`,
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
      const yArr = plotData.data[s.seriesIndex];
      const v1 = yArr ? interpolateAt(plotData.xValues, yArr, x1, plotData.xLog) : null;
      const v2 = yArr ? interpolateAt(plotData.xValues, yArr, x2, plotData.xLog) : null;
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
    const yArr = plotData.data[s.seriesIndex];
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
 * Return the subset of `probedTraces` present in `series`.
 */
export function activeProbeNames(
  series: readonly PlotSeriesMeta[],
  probedTraces: readonly string[],
): Set<string> {
  if (probedTraces.length === 0) return new Set();
  const available = new Set(series.map((s) => s.name));
  return new Set(probedTraces.filter((name) => available.has(name)));
}

/**
 * Select a clean initial subset of traces when no probe is active:
 * hide currents by default across all analyses, and keep user-labeled voltage nodes
 * (or up to `MAX_DEFAULT_TRACES` voltages if no node has an explicit label).
 */
export function defaultVisibleTraceNames(
  series: readonly PlotSeriesMeta[],
  labeledTraces?: ReadonlySet<string>,
): Set<string> {
  const voltages = series.filter((s) => s.kind === "voltage");
  if (voltages.length === 0) {
    return new Set(series.slice(0, MAX_DEFAULT_TRACES).map((s) => s.name));
  }
  const labeled = voltages.filter(
    (s) => labeledTraces?.has(s.name) || !AUTO_NODE_VOLTAGE_RE.test(s.name),
  );
  const picked = labeled.length > 0 ? labeled : voltages.slice(0, MAX_DEFAULT_TRACES);
  return new Set(picked.map((s) => s.name));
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
    if (manual !== undefined ? manual : defaults.has(s.name)) {
      visible.add(s.name);
    }
  }
  return visible;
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
 * Split series into separate charts: voltages (V) vs currents (A) when both exist,
 * or one trace per chart when all series share the same unit.
 */
export function splitChartGroups(series: readonly PlotSeriesMeta[]): PlotChartGroup[] {
  if (series.length <= 1) {
    return createInitialChartGroups(series);
  }
  const voltages = series.filter((s) => s.unit === "V").map((s) => s.name);
  const currents = series.filter((s) => s.unit === "A").map((s) => s.name);
  const others = series.filter((s) => s.unit !== "V" && s.unit !== "A").map((s) => s.name);

  if (voltages.length > 0 && currents.length > 0) {
    const groups: PlotChartGroup[] = [
      { id: 1, traceNames: voltages },
      { id: 2, traceNames: currents },
    ];
    if (others.length > 0) {
      groups.push({ id: 3, traceNames: others });
    }
    return groups;
  }

  return series.map((s, idx) => ({ id: idx + 1, traceNames: [s.name] }));
}

/**
 * Build a `TranPlotData` subset containing only `traceNames`, preserving colors, X axis,
 * and deriving left (V) / right (A) axis metadata for the remaining series.
 * Returns `null` when no series in `plotData` match `traceNames`.
 */
export function slicePlotDataForGroup(
  plotData: TranPlotData,
  traceNames: readonly string[],
): TranPlotData | null {
  if (traceNames.length === 0) return null;
  const nameSet = new Set(traceNames);
  const matched = plotData.series.filter((s) => nameSet.has(s.name));
  if (matched.length === 0) return null;
  if (matched.length === plotData.series.length) return plotData;

  const hasVoltage = matched.some((s) => s.unit === "V");
  const hasCurrent = matched.some((s) => s.unit === "A");

  return {
    ...plotData,
    leftAxis: hasVoltage ? (plotData.leftAxis ?? { scale: "V", label: "Tension (V)" }) : null,
    rightAxis: hasCurrent ? (plotData.rightAxis ?? { scale: "A", label: "Courant (A)" }) : null,
    series: matched.map((s, idx) => ({ ...s, seriesIndex: idx + 1 })),
    data: [plotData.xValues, ...matched.map((s) => plotData.data[s.seriesIndex]!)],
    hasVoltage,
    hasCurrent,
  };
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
  /** 10% -> 90% rise time in `xUnit` (defined when `xUnit === "s"`). */
  riseTime: number | null;
}

function computeRiseTime(
  pts: readonly { x: number; y: number }[],
  min: number,
  max: number,
): number | null {
  const span = max - min;
  if (span <= 0 || pts.length < 2) return null;
  const y10 = min + 0.1 * span;
  const y90 = min + 0.9 * span;

  const lerpX = (a: { x: number; y: number }, b: { x: number; y: number }, targetY: number) =>
    a.y === b.y ? a.x : a.x + ((targetY - a.y) / (b.y - a.y)) * (b.x - a.x);

  let t10: number | null = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    if (a.y <= y10 && b.y > y10) {
      t10 = lerpX(a, b, y10);
    } else if (b.y < y10) {
      t10 = null;
    }
    if (t10 !== null && a.y < y90 && b.y >= y90) {
      const t90 = lerpX(a, b, y90);
      return t90 >= t10 ? t90 - t10 : null;
    }
  }
  return null;
}

/**
 * Compute scalar waveform measurements (`min`, `max`, `peak`, `peakToPeak`, trapezoidal `mean`,
 * and 10% -> 90% `riseTime`) for all currently visible traces over the whole curve or `range`.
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
  const loX = isXRange
    ? Math.min(Math.max(plotData.xMin, Math.min(range.startX, range.endX)), plotData.xMax)
    : null;
  const hiX = isXRange
    ? Math.min(Math.max(plotData.xMin, Math.max(range.startX, range.endX)), plotData.xMax)
    : null;

  return plotData.series
    .filter((s) => visibleNames.has(s.name))
    .map((s) => {
      const yArr = plotData.data[s.seriesIndex];
      const pts: Array<{ x: number; y: number }> = [];
      if (loX !== null && hiX !== null && yArr) {
        const startY = interpolateAt(plotData.xValues, yArr, loX, plotData.xLog);
        if (startY !== null) pts.push({ x: loX, y: startY });
        for (let i = 0; i <= last; i++) {
          const x = plotData.xValues[i];
          const y = yArr[i];
          if (
            typeof x === "number" &&
            Number.isFinite(x) &&
            x > loX &&
            x < hiX &&
            typeof y === "number" &&
            Number.isFinite(y)
          ) {
            pts.push({ x, y });
          }
        }
        if (hiX > loX) {
          const endY = interpolateAt(plotData.xValues, yArr, hiX, plotData.xLog);
          if (endY !== null) pts.push({ x: hiX, y: endY });
        }
      } else {
        for (let i = loIdx; i <= hiIdx; i++) {
          const x = plotData.xValues[i];
          const y = yArr?.[i];
          if (
            typeof x === "number" &&
            Number.isFinite(x) &&
            typeof y === "number" &&
            Number.isFinite(y)
          ) {
            pts.push({ x, y });
          }
        }
      }
      if (pts.length === 0) {
        return {
          name: s.name,
          unit: s.unit,
          color: s.color,
          min: null,
          max: null,
          peak: null,
          peakToPeak: null,
          mean: null,
          riseTime: null,
        };
      }

      let min = pts[0]!.y;
      let max = pts[0]!.y;
      for (const p of pts) {
        if (p.y < min) min = p.y;
        if (p.y > max) max = p.y;
      }

      const span = pts[pts.length - 1]!.x - pts[0]!.x;
      let mean: number;
      if (span > 0) {
        let area = 0;
        for (let i = 0; i < pts.length - 1; i++) {
          const dx = pts[i + 1]!.x - pts[i]!.x;
          area += ((pts[i]!.y + pts[i + 1]!.y) / 2) * dx;
        }
        mean = area / span;
      } else {
        mean = pts.reduce((sum, p) => sum + p.y, 0) / pts.length;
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
        riseTime: plotData.xUnit === "s" ? computeRiseTime(pts, min, max) : null,
      };
    });
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function formatCsvNumber(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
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

  const header = [
    csvCell(plotData.xLabel),
    ...visible.map((s) => csvCell(`${s.name} (${s.unit})`)),
  ].join(",");

  const rows = plotData.xValues.map((x, idx) =>
    [
      formatCsvNumber(x),
      ...visible.map((s) => formatCsvNumber(plotData.data[s.seriesIndex]?.[idx])),
    ].join(","),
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
 * Build RFC 4180 CSV content for an operating point (`.op`) result table.
 */
export function buildOpCsv(result: SimulationResult): string | null {
  const traces = result.traces ?? [];
  if (traces.length === 0) return null;
  const header = "Grandeur,Valeur,Unité";
  const rows = traces.map((t) =>
    [csvCell(t.name), formatCsvNumber(t.values[0]), csvCell(t.unit)].join(","),
  );
  return [header, ...rows].join("\n");
}
