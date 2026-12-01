// Pure SVG and PNG image export for simulation plots (.tran, .ac Bode, .dc, multi-chart).
// Always renders with the light palette so exported images remain readable when printed or placed
// in reports, regardless of the active application theme.

import { PALETTES } from "../store";
import {
  CURSOR_COLORS,
  computeCursorReadout,
  nearestIndex,
  type PlotUnit,
  type TranPlotData,
} from "./plotData";
import { formatAxisTick, formatSI, formatSignedSI } from "./siFormat";
import type { XRange } from "./TranChart";

export type PlotImageFormat = "png" | "svg";
export type PlotImageBackground = "white" | "transparent";

export interface ExportChartSpec {
  id: string;
  title?: string;
  plotData: TranPlotData;
  visibleNames?: ReadonlySet<string>;
  xRange?: XRange | null;
  showCursors?: boolean;
  c1X?: number;
  c2X?: number;
  c1Index?: number;
  c2Index?: number;
}

export interface PlotExportOptions {
  format?: PlotImageFormat;
  background?: PlotImageBackground;
  width?: number;
  chartHeight?: number;
}

export interface PlotPickerType {
  description: string;
  accept: Record<string, string[]>;
}

const LIGHT = PALETTES.light;
const EXPORT_FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif";
const EXPORT_PIXEL_RATIO = 2;
const DEFAULT_WIDTH = 800;
const SINGLE_CHART_HEIGHT = 280;
const MULTI_CHART_HEIGHT = 200;
const OUTER_PAD_TOP = 16;
const OUTER_PAD_BOTTOM = 16;
const LEFT_AXIS_MARGIN = 84;
const RIGHT_NO_AXIS_MARGIN = 24;
const RIGHT_AXIS_MARGIN = 84;
const CHART_GAP = 24;
const HEADER_TITLE_HEIGHT = 20;
const LEGEND_ROW_HEIGHT = 20;
const X_AXIS_HEIGHT = 44;
const READOUT_LINE_HEIGHT = 16;

export const PLOT_EXPORT_FORMAT_KEY = "psice.plot.export.format";
export const PLOT_EXPORT_BACKGROUND_KEY = "psice.plot.export.background";

const IMAGE_TYPES: Record<PlotImageFormat, PlotPickerType[]> = {
  png: [{ description: "Image PNG", accept: { "image/png": [".png"] } }],
  svg: [{ description: "Image SVG", accept: { "image/svg+xml": [".svg"] } }],
};

/** Last image format chosen for plot export (`png` by default). */
export function loadPlotExportFormat(): PlotImageFormat {
  try {
    if (typeof window === "undefined") return "png";
    return window.localStorage.getItem(PLOT_EXPORT_FORMAT_KEY) === "svg" ? "svg" : "png";
  } catch {
    return "png";
  }
}

/** Remember the plot export image format in `localStorage`. */
export function savePlotExportFormat(format: PlotImageFormat): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(PLOT_EXPORT_FORMAT_KEY, format);
  } catch {
    // Storage unavailable: keep choice in memory only.
  }
}

/** Last background chosen for plot export (`white` by default). */
export function loadPlotExportBackground(): PlotImageBackground {
  try {
    if (typeof window === "undefined") return "white";
    return window.localStorage.getItem(PLOT_EXPORT_BACKGROUND_KEY) === "transparent"
      ? "transparent"
      : "white";
  } catch {
    return "white";
  }
}

/** Remember the plot export background choice in `localStorage`. */
export function savePlotExportBackground(background: PlotImageBackground): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(PLOT_EXPORT_BACKGROUND_KEY, background);
  } catch {
    // Storage unavailable: keep choice in memory only.
  }
}

interface Point2D {
  x: number;
  y: number;
}

interface AxisTick {
  pos: number;
  label: string;
}

interface LegendItem {
  name: string;
  color: string;
  x: number;
  y: number;
}

interface LegendBlock {
  items: LegendItem[];
  height: number;
}

interface CursorDot {
  x: number;
  y: number;
  color: string;
}

interface CursorVisual {
  label: string;
  color: string;
  xPos: number;
  tagX: number;
  tagY: number;
  tagWidth: number;
  tagHeight: number;
  dots: CursorDot[];
}

interface TracePath {
  name: string;
  color: string;
  segments: Point2D[][];
}

interface ChartLayout {
  id: string;
  title: string | null;
  titleY: number;
  legend: LegendBlock | null;
  plotLeft: number;
  plotTop: number;
  plotWidth: number;
  plotHeight: number;
  xLabel: string;
  leftAxisLabel: string | null;
  rightAxisLabel: string | null;
  xTicks: AxisTick[];
  minorXPositions: number[];
  leftTicks: AxisTick[];
  rightTicks: AxisTick[];
  traces: TracePath[];
  cursors: CursorVisual[];
  readoutLines: { text: string; color: string; y: number }[];
}

export interface PlotExportLayout {
  width: number;
  height: number;
  background: PlotImageBackground;
  sharedLegend: LegendBlock | null;
  charts: ChartLayout[];
}

function niceStep(span: number, targetCount: number): number {
  if (!Number.isFinite(span) || span <= 0) return 1;
  const raw = span / Math.max(1, targetCount - 1);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const frac = raw / pow;
  const mult = frac <= 1.2 ? 1 : frac <= 2.2 ? 2 : frac <= 3.5 ? 2.5 : frac <= 6 ? 5 : 10;
  return mult * pow;
}

function cleanTickValue(val: number, step: number): number {
  if (Math.abs(val) < step * 1e-9 || Object.is(val, -0)) return 0;
  return Number(val.toPrecision(12));
}

function computeLinearTickValues(min: number, max: number, targetCount: number): number[] {
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return [min];
  const step = niceStep(span, targetCount);
  const eps = step * 1e-9;
  const start = Math.ceil((min - eps) / step) * step;
  const values: number[] = [];
  for (let k = 0; k < 32; k++) {
    const val = start + k * step;
    if (val > max + eps) break;
    values.push(cleanTickValue(val, step));
  }
  if (values.length === 0) {
    values.push(cleanTickValue(min, span), cleanTickValue(max, span));
  }
  return values;
}

function computeLogTicks(xMin: number, xMax: number): { major: number[]; minor: number[] } {
  const safeMin = Math.max(xMin, 1e-15);
  const safeMax = Math.max(xMax, safeMin * 1.01);
  const minExp = Math.floor(Math.log10(safeMin));
  const maxExp = Math.ceil(Math.log10(safeMax));
  const eps = 1e-9;
  const major: number[] = [];
  const minor: number[] = [];

  for (let exp = minExp; exp <= maxExp; exp++) {
    const base = 10 ** exp;
    if (base >= safeMin * (1 - eps) && base <= safeMax * (1 + eps)) {
      major.push(base);
    }
    for (let m = 2; m <= 9; m++) {
      const val = m * base;
      if (val >= safeMin * (1 - eps) && val <= safeMax * (1 + eps)) {
        minor.push(val);
      }
    }
  }

  // When zoomed inside less than one decade, promote 2× and 5× sub-ticks to labeled major ticks.
  if (major.length < 2) {
    const promoted = new Set(major);
    const remainingMinor: number[] = [];
    for (const val of minor) {
      const exp = Math.floor(Math.log10(val));
      const digit = Math.round(val / 10 ** exp);
      if (digit === 2 || digit === 5) {
        promoted.add(val);
      } else {
        remainingMinor.push(val);
      }
    }
    const sorted = [...promoted].sort((a, b) => a - b);
    if (sorted.length >= 2) {
      return { major: sorted, minor: remainingMinor };
    }
    return { major: [safeMin, safeMax], minor: remainingMinor };
  }

  return { major, minor };
}

function resolveXRange(
  plotData: TranPlotData,
  xRange?: XRange | null,
): { min: number; max: number } {
  let min = xRange && Number.isFinite(xRange.min) ? xRange.min : plotData.xMin;
  let max = xRange && Number.isFinite(xRange.max) ? xRange.max : plotData.xMax;
  if (max <= min) {
    min = plotData.xMin;
    max = plotData.xMax;
  }
  if (plotData.xLog) {
    if (min <= 0) min = Math.max(plotData.xMin, 1e-12);
    if (max <= min) max = Math.max(plotData.xMax, min * 10);
  } else if (max === min) {
    const pad = min === 0 ? 1 : Math.abs(min) * 0.1;
    min -= pad;
    max += pad;
  }
  return { min, max };
}

function computeAxisBounds(
  plotData: TranPlotData,
  visibleNames: ReadonlySet<string>,
  unit: PlotUnit,
  xMin: number,
  xMax: number,
): { min: number; max: number; ticks: number[] } {
  const matchingSeries = plotData.series.filter((s) => s.unit === unit && visibleNames.has(s.name));
  const ysInRange: number[] = [];
  const ysAll: number[] = [];

  for (const s of matchingSeries) {
    const yArr = plotData.data[s.seriesIndex];
    if (!yArr) continue;
    for (let i = 0; i < plotData.xValues.length; i++) {
      const x = plotData.xValues[i];
      const y = yArr[i];
      if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(y)) continue;
      ysAll.push(y);
      if (x >= xMin && x <= xMax) {
        ysInRange.push(y);
      }
    }
  }

  const samples = ysInRange.length > 0 ? ysInRange : ysAll;
  if (samples.length === 0) {
    return { min: -1, max: 1, ticks: [-1, -0.5, 0, 0.5, 1] };
  }

  let rawMin = samples[0]!;
  let rawMax = samples[0]!;
  for (const y of samples) {
    if (y < rawMin) rawMin = y;
    if (y > rawMax) rawMax = y;
  }

  if (rawMin === rawMax) {
    const pad = rawMin === 0 ? 1 : Math.max(0.5, Math.abs(rawMin) * 0.1);
    rawMin -= pad;
    rawMax += pad;
  }

  const step = niceStep(rawMax - rawMin, 5);
  const eps = step * 1e-6;
  const niceMin = cleanTickValue(Math.floor((rawMin + eps) / step) * step, step);
  const niceMax = cleanTickValue(Math.ceil((rawMax - eps) / step) * step, step);
  const finalMax = niceMax > niceMin ? niceMax : niceMin + step;
  return {
    min: niceMin,
    max: finalMax,
    ticks: computeLinearTickValues(niceMin, finalMax, 5),
  };
}

function layoutLegendItems(
  series: readonly { name: string; color: string }[],
  startX: number,
  startY: number,
  maxWidth: number,
): LegendBlock {
  if (series.length === 0) return { items: [], height: 0 };
  const items: LegendItem[] = [];
  let cursorX = startX;
  let row = 0;

  for (const s of series) {
    const itemWidth = 22 + Math.max(24, s.name.length * 7) + 14;
    if (cursorX > startX && cursorX + itemWidth > startX + maxWidth) {
      row += 1;
      cursorX = startX;
    }
    items.push({
      name: s.name,
      color: s.color,
      x: cursorX,
      y: startY + row * LEGEND_ROW_HEIGHT,
    });
    cursorX += itemWidth;
  }

  return {
    items,
    height: (row + 1) * LEGEND_ROW_HEIGHT + 4,
  };
}

function sameVisibleLegend(
  charts: readonly { visibleSeries: readonly { name: string; color: string }[] }[],
): boolean {
  if (charts.length <= 1) return true;
  const ref = charts[0]!.visibleSeries;
  return charts.every(
    (c) =>
      c.visibleSeries.length === ref.length &&
      c.visibleSeries.every((s, idx) => s.name === ref[idx]!.name && s.color === ref[idx]!.color),
  );
}

function decimateSegment(points: readonly Point2D[], plotWidth: number): Point2D[] {
  if (points.length <= 2500 || plotWidth <= 0) return [...points];
  const bucketSize = 0.5;
  const buckets = new Map<number, Point2D[]>();
  for (const p of points) {
    const key = Math.floor(p.x / bucketSize);
    const list = buckets.get(key);
    if (list) list.push(p);
    else buckets.set(key, [p]);
  }
  const result: Point2D[] = [];
  for (const list of buckets.values()) {
    if (list.length <= 2) {
      result.push(...list);
      continue;
    }
    let minPt = list[0]!;
    let maxPt = list[0]!;
    for (const pt of list) {
      if (pt.y < minPt.y) minPt = pt;
      if (pt.y > maxPt.y) maxPt = pt;
    }
    if (minPt === maxPt) {
      result.push(minPt);
    } else if (minPt.x <= maxPt.x) {
      result.push(minPt, maxPt);
    } else {
      result.push(maxPt, minPt);
    }
  }
  return result;
}

function resolveCursorIndex(
  plotData: TranPlotData,
  indexProp: number | undefined,
  xProp: number | undefined,
): number | null {
  const n = plotData.xValues.length;
  if (n === 0) return null;
  if (typeof indexProp === "number" && Number.isFinite(indexProp)) {
    return Math.min(Math.max(0, Math.round(indexProp)), n - 1);
  }
  if (typeof xProp === "number" && Number.isFinite(xProp)) {
    return nearestIndex(plotData.xValues, xProp, plotData.xLog);
  }
  return null;
}

function formatSingleCursorLine(
  label: string,
  plotData: TranPlotData,
  idx: number,
  visibleNames: ReadonlySet<string>,
): string {
  const xVal = plotData.xValues[idx];
  const xText = typeof xVal === "number" ? formatSI(xVal, plotData.xUnit) : "—";
  const parts: string[] = [];
  for (const s of plotData.series) {
    if (!visibleNames.has(s.name)) continue;
    const yVal = plotData.data[s.seriesIndex]?.[idx];
    const yText = typeof yVal === "number" && Number.isFinite(yVal) ? formatSI(yVal, s.unit) : "—";
    parts.push(`${s.name}: ${yText}`);
  }
  return parts.length > 0 ? `${label} (${xText}) : ${parts.join(", ")}` : `${label} : ${xText}`;
}

/**
 * Compute pure deterministic geometry for one or more stacked charts in light theme.
 * All charts share the exact same `plotLeft` and `plotWidth` so their X axes align vertically.
 */
export function buildPlotExportLayout(
  specs: readonly ExportChartSpec[],
  options: PlotExportOptions = {},
): PlotExportLayout {
  const width = Math.max(400, Math.round(options.width ?? DEFAULT_WIDTH));
  const background: PlotImageBackground =
    options.background === "transparent" ? "transparent" : "white";
  const chartHeight = Math.max(
    120,
    Math.round(
      options.chartHeight ?? (specs.length > 1 ? MULTI_CHART_HEIGHT : SINGLE_CHART_HEIGHT),
    ),
  );

  if (specs.length === 0) {
    return {
      width,
      height: OUTER_PAD_TOP + OUTER_PAD_BOTTOM,
      background,
      sharedLegend: null,
      charts: [],
    };
  }

  const prepared = specs.map((spec) => {
    const visibleNames = spec.visibleNames ?? new Set(spec.plotData.series.map((s) => s.name));
    const visibleSeries = spec.plotData.series.filter((s) => visibleNames.has(s.name));
    const hasVisibleLeft =
      spec.plotData.leftAxis !== null &&
      visibleSeries.some((s) => s.unit === spec.plotData.leftAxis!.scale);
    const hasVisibleRight =
      spec.plotData.rightAxis !== null &&
      visibleSeries.some((s) => s.unit === spec.plotData.rightAxis!.scale);
    return { spec, visibleNames, visibleSeries, hasVisibleLeft, hasVisibleRight };
  });

  const anyRightAxis = prepared.some((p) => p.hasVisibleRight);
  const plotLeft = LEFT_AXIS_MARGIN;
  const plotRightMargin = anyRightAxis ? RIGHT_AXIS_MARGIN : RIGHT_NO_AXIS_MARGIN;
  const plotWidth = Math.max(200, width - plotLeft - plotRightMargin);

  const shareLegend = sameVisibleLegend(prepared);
  let cursorY = OUTER_PAD_TOP;
  let sharedLegend: LegendBlock | null = null;
  if (shareLegend) {
    sharedLegend = layoutLegendItems(prepared[0]!.visibleSeries, plotLeft, cursorY, plotWidth);
    if (sharedLegend.height > 0) {
      cursorY += sharedLegend.height + 6;
    }
  }

  const charts: ChartLayout[] = [];

  for (let chartIdx = 0; chartIdx < prepared.length; chartIdx++) {
    if (chartIdx > 0) cursorY += CHART_GAP;

    const { spec, visibleNames, visibleSeries, hasVisibleLeft, hasVisibleRight } =
      prepared[chartIdx]!;
    const { plotData } = spec;

    const title = spec.title?.trim() ? spec.title.trim() : null;
    const titleY = cursorY + 12;
    if (title) {
      cursorY += HEADER_TITLE_HEIGHT;
    }

    let perChartLegend: LegendBlock | null = null;
    if (!shareLegend) {
      perChartLegend = layoutLegendItems(visibleSeries, plotLeft, cursorY, plotWidth);
      if (perChartLegend.height > 0) {
        cursorY += perChartLegend.height + 4;
      }
    }

    const plotTop = cursorY;
    const plotBottom = plotTop + chartHeight;
    const xBounds = resolveXRange(plotData, spec.xRange);

    const mapX = (x: number): number => {
      if (plotData.xLog) {
        const lMin = Math.log10(xBounds.min);
        const lMax = Math.log10(xBounds.max);
        if (lMax <= lMin) return plotLeft;
        return plotLeft + ((Math.log10(x) - lMin) / (lMax - lMin)) * plotWidth;
      }
      const span = xBounds.max - xBounds.min;
      if (span <= 0) return plotLeft;
      return plotLeft + ((x - xBounds.min) / span) * plotWidth;
    };

    const leftMeta = hasVisibleLeft
      ? plotData.leftAxis
      : !hasVisibleLeft && hasVisibleRight
        ? null
        : plotData.leftAxis;
    const rightMeta = hasVisibleRight ? plotData.rightAxis : null;

    const leftBounds = leftMeta
      ? computeAxisBounds(plotData, visibleNames, leftMeta.scale, xBounds.min, xBounds.max)
      : null;
    const rightBounds = rightMeta
      ? computeAxisBounds(plotData, visibleNames, rightMeta.scale, xBounds.min, xBounds.max)
      : null;

    const mapYForUnit = (val: number, unit: PlotUnit): number | null => {
      const bounds =
        leftMeta && leftMeta.scale === unit
          ? leftBounds
          : rightMeta && rightMeta.scale === unit
            ? rightBounds
            : null;
      if (!bounds) return null;
      const span = bounds.max - bounds.min;
      if (span <= 0) return plotTop + chartHeight / 2;
      return plotBottom - ((val - bounds.min) / span) * chartHeight;
    };

    const xTicks: AxisTick[] = [];
    const minorXPositions: number[] = [];
    if (plotData.xLog) {
      const { major, minor } = computeLogTicks(xBounds.min, xBounds.max);
      for (const val of major) {
        xTicks.push({ pos: mapX(val), label: formatAxisTick(val, plotData.xUnit) });
      }
      for (const val of minor) {
        minorXPositions.push(mapX(val));
      }
    } else {
      for (const val of computeLinearTickValues(xBounds.min, xBounds.max, 6)) {
        xTicks.push({ pos: mapX(val), label: formatAxisTick(val, plotData.xUnit) });
      }
    }

    const leftTicks: AxisTick[] = leftBounds
      ? leftBounds.ticks.map((v) => ({
          pos: mapYForUnit(v, leftMeta!.scale) ?? plotBottom,
          label: formatAxisTick(v, leftMeta!.scale),
        }))
      : [];

    const rightTicks: AxisTick[] = rightBounds
      ? rightBounds.ticks.map((v) => ({
          pos: mapYForUnit(v, rightMeta!.scale) ?? plotBottom,
          label: formatAxisTick(v, rightMeta!.scale),
        }))
      : [];

    const nPts = plotData.xValues.length;
    let firstIdx = 0;
    let lastIdx = nPts - 1;
    if (nPts > 0) {
      while (firstIdx < nPts && (plotData.xValues[firstIdx] ?? 0) < xBounds.min) firstIdx++;
      while (lastIdx >= 0 && (plotData.xValues[lastIdx] ?? 0) > xBounds.max) lastIdx--;
      firstIdx = Math.max(0, firstIdx - 1);
      lastIdx = Math.min(nPts - 1, lastIdx + 1);
    }

    const traces: TracePath[] = visibleSeries.map((s) => {
      const yArr = plotData.data[s.seriesIndex];
      const segments: Point2D[][] = [];
      let current: Point2D[] = [];
      if (yArr && nPts > 0) {
        for (let i = firstIdx; i <= lastIdx; i++) {
          const xVal = plotData.xValues[i];
          const yVal = yArr[i];
          if (
            typeof xVal !== "number" ||
            !Number.isFinite(xVal) ||
            (plotData.xLog && xVal <= 0) ||
            typeof yVal !== "number" ||
            !Number.isFinite(yVal)
          ) {
            if (current.length > 0) {
              segments.push(decimateSegment(current, plotWidth));
              current = [];
            }
            continue;
          }
          const px = mapX(xVal);
          const py = mapYForUnit(yVal, s.unit);
          if (py === null || !Number.isFinite(px) || !Number.isFinite(py)) continue;
          current.push({ x: Number(px.toFixed(2)), y: Number(py.toFixed(2)) });
        }
        if (current.length > 0) {
          segments.push(decimateSegment(current, plotWidth));
        }
      }
      return { name: s.name, color: s.color, segments };
    });

    const cursors: CursorVisual[] = [];
    const readoutLines: { text: string; color: string; y: number }[] = [];
    if (spec.showCursors && nPts > 0) {
      const c1Idx = resolveCursorIndex(plotData, spec.c1Index, spec.c1X);
      const c2Idx = resolveCursorIndex(plotData, spec.c2Index, spec.c2X);

      const addCursor = (idx: number | null, label: string, color: string, offsetY: number) => {
        if (idx === null) return;
        const xVal = plotData.xValues[idx];
        if (
          typeof xVal !== "number" ||
          !Number.isFinite(xVal) ||
          xVal < xBounds.min ||
          xVal > xBounds.max ||
          (plotData.xLog && xVal <= 0)
        ) {
          return;
        }
        const xPos = mapX(xVal);
        const tagWidth = 24;
        const tagHeight = 16;
        const tagX = Math.min(
          Math.max(xPos - tagWidth / 2, plotLeft),
          plotLeft + plotWidth - tagWidth,
        );
        const dots: CursorDot[] = [];
        for (const s of visibleSeries) {
          const yVal = plotData.data[s.seriesIndex]?.[idx];
          if (typeof yVal !== "number" || !Number.isFinite(yVal)) continue;
          const yPos = mapYForUnit(yVal, s.unit);
          if (yPos === null || yPos < plotTop || yPos > plotBottom) continue;
          dots.push({ x: xPos, y: yPos, color: s.color });
        }
        cursors.push({
          label,
          color,
          xPos,
          tagX,
          tagY: plotTop + offsetY,
          tagWidth,
          tagHeight,
          dots,
        });
      };

      addCursor(c1Idx, "C1", CURSOR_COLORS.c1, 4);
      const c1TagX = cursors[0]?.tagX;
      let c2OffsetY = 4;
      if (c2Idx !== null && c1TagX !== undefined) {
        const x2Val = plotData.xValues[c2Idx];
        if (typeof x2Val === "number" && x2Val >= xBounds.min && x2Val <= xBounds.max) {
          const x2Pos = mapX(x2Val);
          const tentativeTagX = Math.min(Math.max(x2Pos - 12, plotLeft), plotLeft + plotWidth - 24);
          if (Math.abs(tentativeTagX - c1TagX) < 26) {
            c2OffsetY = 23;
          }
        }
      }
      addCursor(c2Idx, "C2", CURSOR_COLORS.c2, c2OffsetY);

      const readoutStartY = plotBottom + X_AXIS_HEIGHT + 12;
      if (c1Idx !== null) {
        readoutLines.push({
          text: formatSingleCursorLine("C1", plotData, c1Idx, visibleNames),
          color: CURSOR_COLORS.c1,
          y: readoutStartY + readoutLines.length * READOUT_LINE_HEIGHT,
        });
      }
      if (c2Idx !== null) {
        readoutLines.push({
          text: formatSingleCursorLine("C2", plotData, c2Idx, visibleNames),
          color: CURSOR_COLORS.c2,
          y: readoutStartY + readoutLines.length * READOUT_LINE_HEIGHT,
        });
      }
      if (c1Idx !== null && c2Idx !== null && c1Idx !== c2Idx) {
        const readout = computeCursorReadout(plotData, c1Idx, c2Idx, visibleNames);
        const dxText = formatSignedSI(readout.dx, plotData.xUnit);
        const freqPart =
          readout.freqHz !== null ? `  (1/|Δt| = ${formatSI(readout.freqHz, "Hz")})` : "";
        const deltaParts = readout.traces
          .filter((t) => t.delta !== null)
          .map((t) => `${t.name}: ${formatSignedSI(t.delta!, t.unit)}`);
        const deltaSummary =
          deltaParts.length > 0
            ? `Δ : ${dxText}${freqPart} — ${deltaParts.join(", ")}`
            : `Δ : ${dxText}${freqPart}`;
        readoutLines.push({
          text: deltaSummary,
          color: LIGHT.text,
          y: readoutStartY + readoutLines.length * READOUT_LINE_HEIGHT,
        });
      }
    }

    cursorY = plotBottom + X_AXIS_HEIGHT;
    if (readoutLines.length > 0) {
      cursorY += readoutLines.length * READOUT_LINE_HEIGHT + 4;
    }

    charts.push({
      id: spec.id,
      title,
      titleY,
      legend: perChartLegend,
      plotLeft,
      plotTop,
      plotWidth,
      plotHeight: chartHeight,
      xLabel: plotData.xLabel,
      leftAxisLabel: leftMeta?.label ?? null,
      rightAxisLabel: rightMeta?.label ?? null,
      xTicks,
      minorXPositions,
      leftTicks,
      rightTicks,
      traces,
      cursors,
      readoutLines,
    });
  }

  return {
    width,
    height: cursorY + OUTER_PAD_BOTTOM,
    background,
    sharedLegend,
    charts,
  };
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)));
}

function legendToSvg(legend: LegendBlock | null): string {
  if (!legend || legend.items.length === 0) return "";
  const parts = legend.items.map(
    (item) =>
      `<g>` +
      `<line x1="${fmt(item.x)}" y1="${fmt(item.y + 7)}" x2="${fmt(item.x + 16)}" y2="${fmt(item.y + 7)}" stroke="${escapeXml(item.color)}" stroke-width="2.5" stroke-linecap="round"/>` +
      `<text x="${fmt(item.x + 21)}" y="${fmt(item.y + 11)}" font-size="12" font-weight="500" fill="${LIGHT.text}">${escapeXml(item.name)}</text>` +
      `</g>`,
  );
  return `<g class="plot-legend">${parts.join("")}</g>\n`;
}

/**
 * Build a standalone, crisp light-theme SVG document for one or more plots.
 */
export function buildPlotSvg(
  charts: readonly ExportChartSpec[],
  options: PlotExportOptions = {},
): string {
  const layout = buildPlotExportLayout(charts, options);
  const bgRect =
    layout.background === "transparent"
      ? ""
      : `<rect data-role="background" x="0" y="0" width="${fmt(layout.width)}" height="${fmt(layout.height)}" fill="${LIGHT.background}"/>\n`;

  const clipDefs = layout.charts
    .map(
      (c, i) =>
        `<clipPath id="plot-clip-${i}"><rect x="${fmt(c.plotLeft)}" y="${fmt(c.plotTop)}" width="${fmt(c.plotWidth)}" height="${fmt(c.plotHeight)}"/></clipPath>`,
    )
    .join("");

  const chartBodies = layout.charts
    .map((c, idx) => {
      const plotRight = c.plotLeft + c.plotWidth;
      const plotBottom = c.plotTop + c.plotHeight;
      const lines: string[] = [];

      if (c.title) {
        lines.push(
          `<text x="${fmt(c.plotLeft)}" y="${fmt(c.titleY)}" font-size="13" font-weight="600" fill="${LIGHT.text}">${escapeXml(c.title)}</text>`,
        );
      }
      if (c.legend) {
        lines.push(legendToSvg(c.legend));
      }

      for (const mx of c.minorXPositions) {
        lines.push(
          `<line x1="${fmt(mx)}" y1="${fmt(c.plotTop)}" x2="${fmt(mx)}" y2="${fmt(plotBottom)}" stroke="${LIGHT.handle}" stroke-width="1"/>`,
        );
      }
      for (const xt of c.xTicks) {
        lines.push(
          `<line x1="${fmt(xt.pos)}" y1="${fmt(c.plotTop)}" x2="${fmt(xt.pos)}" y2="${fmt(plotBottom)}" stroke="${LIGHT.border}" stroke-width="1"/>`,
        );
      }
      for (const yt of c.leftTicks) {
        lines.push(
          `<line x1="${fmt(c.plotLeft)}" y1="${fmt(yt.pos)}" x2="${fmt(plotRight)}" y2="${fmt(yt.pos)}" stroke="${LIGHT.border}" stroke-width="1"/>`,
        );
      }

      const clipped: string[] = [];
      for (const trace of c.traces) {
        for (const seg of trace.segments) {
          if (seg.length === 1) {
            const pt = seg[0]!;
            clipped.push(
              `<circle cx="${fmt(pt.x)}" cy="${fmt(pt.y)}" r="2" fill="${escapeXml(trace.color)}"/>`,
            );
            continue;
          }
          const ptsAttr = seg.map((p) => `${fmt(p.x)},${fmt(p.y)}`).join(" ");
          clipped.push(
            `<polyline data-trace="${escapeXml(trace.name)}" fill="none" stroke="${escapeXml(trace.color)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${ptsAttr}"/>`,
          );
        }
      }

      for (const cur of c.cursors) {
        clipped.push(
          `<g data-cursor="${escapeXml(cur.label)}">` +
            `<line x1="${fmt(cur.xPos)}" y1="${fmt(c.plotTop)}" x2="${fmt(cur.xPos)}" y2="${fmt(plotBottom)}" stroke="${cur.color}" stroke-width="1.5" stroke-dasharray="4 3"/>` +
            `<rect x="${fmt(cur.tagX)}" y="${fmt(cur.tagY)}" width="${fmt(cur.tagWidth)}" height="${fmt(cur.tagHeight)}" rx="3" fill="${cur.color}"/>` +
            `<text x="${fmt(cur.tagX + cur.tagWidth / 2)}" y="${fmt(cur.tagY + 11.5)}" font-size="11" font-weight="600" text-anchor="middle" fill="#ffffff">${escapeXml(cur.label)}</text>` +
            cur.dots
              .map(
                (d) =>
                  `<circle cx="${fmt(d.x)}" cy="${fmt(d.y)}" r="3.5" fill="#ffffff" stroke="${escapeXml(d.color)}" stroke-width="2"/>`,
              )
              .join("") +
            `</g>`,
        );
      }

      lines.push(`<g clip-path="url(#plot-clip-${idx})">${clipped.join("")}</g>`);

      lines.push(
        `<rect data-role="plot-frame" x="${fmt(c.plotLeft)}" y="${fmt(c.plotTop)}" width="${fmt(c.plotWidth)}" height="${fmt(c.plotHeight)}" fill="none" stroke="${LIGHT.inputBorder}" stroke-width="1"/>`,
      );

      for (const xt of c.xTicks) {
        lines.push(
          `<line x1="${fmt(xt.pos)}" y1="${fmt(plotBottom)}" x2="${fmt(xt.pos)}" y2="${fmt(plotBottom + 4)}" stroke="${LIGHT.inputBorder}" stroke-width="1"/>`,
          `<text x="${fmt(xt.pos)}" y="${fmt(plotBottom + 16)}" font-size="11" text-anchor="middle" fill="${LIGHT.text}">${escapeXml(xt.label)}</text>`,
        );
      }
      lines.push(
        `<text x="${fmt(c.plotLeft + c.plotWidth / 2)}" y="${fmt(plotBottom + 34)}" font-size="11" font-weight="600" text-anchor="middle" fill="${LIGHT.text}">${escapeXml(c.xLabel)}</text>`,
      );

      for (const yt of c.leftTicks) {
        lines.push(
          `<line x1="${fmt(c.plotLeft - 4)}" y1="${fmt(yt.pos)}" x2="${fmt(c.plotLeft)}" y2="${fmt(yt.pos)}" stroke="${LIGHT.inputBorder}" stroke-width="1"/>`,
          `<text x="${fmt(c.plotLeft - 8)}" y="${fmt(yt.pos + 3.5)}" font-size="11" text-anchor="end" fill="${LIGHT.text}">${escapeXml(yt.label)}</text>`,
        );
      }
      if (c.leftAxisLabel) {
        const lx = 18;
        const ly = c.plotTop + c.plotHeight / 2;
        lines.push(
          `<text x="${fmt(lx)}" y="${fmt(ly)}" font-size="11" font-weight="600" text-anchor="middle" fill="${LIGHT.text}" transform="rotate(-90 ${fmt(lx)} ${fmt(ly)})">${escapeXml(c.leftAxisLabel)}</text>`,
        );
      }

      for (const yt of c.rightTicks) {
        lines.push(
          `<line x1="${fmt(plotRight)}" y1="${fmt(yt.pos)}" x2="${fmt(plotRight + 4)}" y2="${fmt(yt.pos)}" stroke="${LIGHT.inputBorder}" stroke-width="1"/>`,
          `<text x="${fmt(plotRight + 8)}" y="${fmt(yt.pos + 3.5)}" font-size="11" text-anchor="start" fill="${LIGHT.text}">${escapeXml(yt.label)}</text>`,
        );
      }
      if (c.rightAxisLabel) {
        const rx = layout.width - 16;
        const ry = c.plotTop + c.plotHeight / 2;
        lines.push(
          `<text x="${fmt(rx)}" y="${fmt(ry)}" font-size="11" font-weight="600" text-anchor="middle" fill="${LIGHT.text}" transform="rotate(90 ${fmt(rx)} ${fmt(ry)})">${escapeXml(c.rightAxisLabel)}</text>`,
        );
      }

      for (const rl of c.readoutLines) {
        lines.push(
          `<text x="${fmt(c.plotLeft)}" y="${fmt(rl.y)}" font-size="11" fill="${rl.color}">${escapeXml(rl.text)}</text>`,
        );
      }

      return `<g data-chart-id="${escapeXml(c.id)}">\n${lines.join("\n")}\n</g>`;
    })
    .join("\n");

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="${fmt(layout.width)}" height="${fmt(layout.height)}" viewBox="0 0 ${fmt(layout.width)} ${fmt(layout.height)}">\n` +
    (clipDefs ? `<defs>${clipDefs}</defs>\n` : "") +
    bgRect +
    `<g font-family="${EXPORT_FONT}">\n` +
    legendToSvg(layout.sharedLegend) +
    chartBodies +
    "\n</g>\n</svg>\n"
  );
}

function drawLegendCanvas(ctx: CanvasRenderingContext2D, legend: LegendBlock | null): void {
  if (!legend || legend.items.length === 0) return;
  ctx.save();
  ctx.font = `500 12px ${EXPORT_FONT}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  for (const item of legend.items) {
    ctx.strokeStyle = item.color;
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(item.x, item.y + 7);
    ctx.lineTo(item.x + 16, item.y + 7);
    ctx.stroke();

    ctx.fillStyle = LIGHT.text;
    ctx.fillText(item.name, item.x + 21, item.y + 11);
  }
  ctx.restore();
}

/**
 * Draw the light-theme plot layout onto an offscreen 2D `<canvas>` (at 2x scale) and export as
 * a `PNG` `Blob`. Drawing directly onto 2D canvas avoids SVG `Image` tainting issues in WebView2
 * and works reliably regardless of the app's active dark/light theme.
 */
export function renderPlotPng(
  charts: readonly ExportChartSpec[],
  options: PlotExportOptions = {},
): Promise<Blob | null> {
  const layout = buildPlotExportLayout(charts, options);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(layout.width * EXPORT_PIXEL_RATIO);
  canvas.height = Math.round(layout.height * EXPORT_PIXEL_RATIO);
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve(null);

  ctx.save();
  ctx.scale(EXPORT_PIXEL_RATIO, EXPORT_PIXEL_RATIO);

  if (layout.background !== "transparent") {
    ctx.fillStyle = LIGHT.background;
    ctx.fillRect(0, 0, layout.width, layout.height);
  }

  drawLegendCanvas(ctx, layout.sharedLegend);

  for (const c of layout.charts) {
    const plotRight = c.plotLeft + c.plotWidth;
    const plotBottom = c.plotTop + c.plotHeight;

    if (c.title) {
      ctx.font = `600 13px ${EXPORT_FONT}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = LIGHT.text;
      ctx.fillText(c.title, c.plotLeft, c.titleY);
    }
    drawLegendCanvas(ctx, c.legend);

    ctx.lineWidth = 1;
    ctx.strokeStyle = LIGHT.handle;
    for (const mx of c.minorXPositions) {
      ctx.beginPath();
      ctx.moveTo(mx, c.plotTop);
      ctx.lineTo(mx, plotBottom);
      ctx.stroke();
    }
    ctx.strokeStyle = LIGHT.border;
    for (const xt of c.xTicks) {
      ctx.beginPath();
      ctx.moveTo(xt.pos, c.plotTop);
      ctx.lineTo(xt.pos, plotBottom);
      ctx.stroke();
    }
    for (const yt of c.leftTicks) {
      ctx.beginPath();
      ctx.moveTo(c.plotLeft, yt.pos);
      ctx.lineTo(plotRight, yt.pos);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(c.plotLeft, c.plotTop, c.plotWidth, c.plotHeight);
    ctx.clip();

    for (const trace of c.traces) {
      ctx.strokeStyle = trace.color;
      ctx.fillStyle = trace.color;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      for (const seg of trace.segments) {
        if (seg.length === 1) {
          ctx.beginPath();
          ctx.arc(seg[0]!.x, seg[0]!.y, 2, 0, Math.PI * 2);
          ctx.fill();
          continue;
        }
        ctx.beginPath();
        ctx.moveTo(seg[0]!.x, seg[0]!.y);
        for (let i = 1; i < seg.length; i++) {
          ctx.lineTo(seg[i]!.x, seg[i]!.y);
        }
        ctx.stroke();
      }
    }

    for (const cur of c.cursors) {
      ctx.save();
      ctx.strokeStyle = cur.color;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(cur.xPos, c.plotTop);
      ctx.lineTo(cur.xPos, plotBottom);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = cur.color;
      ctx.fillRect(cur.tagX, cur.tagY, cur.tagWidth, cur.tagHeight);
      ctx.fillStyle = "#ffffff";
      ctx.font = `600 11px ${EXPORT_FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(cur.label, cur.tagX + cur.tagWidth / 2, cur.tagY + 11.5);

      for (const d of cur.dots) {
        ctx.beginPath();
        ctx.arc(d.x, d.y, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = d.color;
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();

    ctx.strokeStyle = LIGHT.inputBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(c.plotLeft, c.plotTop, c.plotWidth, c.plotHeight);

    ctx.font = `400 11px ${EXPORT_FONT}`;
    ctx.fillStyle = LIGHT.text;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    for (const xt of c.xTicks) {
      ctx.beginPath();
      ctx.moveTo(xt.pos, plotBottom);
      ctx.lineTo(xt.pos, plotBottom + 4);
      ctx.stroke();
      ctx.fillText(xt.label, xt.pos, plotBottom + 16);
    }
    ctx.font = `600 11px ${EXPORT_FONT}`;
    ctx.fillText(c.xLabel, c.plotLeft + c.plotWidth / 2, plotBottom + 34);

    ctx.font = `400 11px ${EXPORT_FONT}`;
    ctx.textAlign = "right";
    for (const yt of c.leftTicks) {
      ctx.beginPath();
      ctx.moveTo(c.plotLeft - 4, yt.pos);
      ctx.lineTo(c.plotLeft, yt.pos);
      ctx.stroke();
      ctx.fillText(yt.label, c.plotLeft - 8, yt.pos + 3.5);
    }
    if (c.leftAxisLabel) {
      ctx.save();
      ctx.translate(18, c.plotTop + c.plotHeight / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.font = `600 11px ${EXPORT_FONT}`;
      ctx.textAlign = "center";
      ctx.fillText(c.leftAxisLabel, 0, 0);
      ctx.restore();
    }

    ctx.font = `400 11px ${EXPORT_FONT}`;
    ctx.textAlign = "left";
    for (const yt of c.rightTicks) {
      ctx.beginPath();
      ctx.moveTo(plotRight, yt.pos);
      ctx.lineTo(plotRight + 4, yt.pos);
      ctx.stroke();
      ctx.fillText(yt.label, plotRight + 8, yt.pos + 3.5);
    }
    if (c.rightAxisLabel) {
      ctx.save();
      ctx.translate(layout.width - 16, c.plotTop + c.plotHeight / 2);
      ctx.rotate(Math.PI / 2);
      ctx.font = `600 11px ${EXPORT_FONT}`;
      ctx.textAlign = "center";
      ctx.fillText(c.rightAxisLabel, 0, 0);
      ctx.restore();
    }

    ctx.font = `400 11px ${EXPORT_FONT}`;
    ctx.textAlign = "left";
    for (const rl of c.readoutLines) {
      ctx.fillStyle = rl.color;
      ctx.fillText(rl.text, c.plotLeft, rl.y);
    }
  }

  ctx.restore();

  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

interface SavePickerWindow {
  showSaveFilePicker(options: {
    types: PlotPickerType[];
    suggestedName?: string;
  }): Promise<FileSystemFileHandle>;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (typeof error === "object" &&
      error !== null &&
      "name" in error &&
      (error as { name?: unknown }).name === "AbortError")
  );
}

/** Save a generated `Blob` via the File System Access API when available, or browser download. */
export async function savePlotBlob(
  filename: string,
  content: Blob,
  types: PlotPickerType[],
): Promise<void> {
  if (typeof window !== "undefined" && "showSaveFilePicker" in window) {
    try {
      const api = window as unknown as SavePickerWindow;
      const handle = await api.showSaveFilePicker({ types, suggestedName: filename });
      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
      return;
    } catch (error: unknown) {
      if (!isAbortError(error) && typeof window.alert === "function") {
        window.alert("Impossible d'enregistrer ce fichier.");
      }
      return;
    }
  }

  const url = URL.createObjectURL(content);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Render `charts` as PNG or SVG and trigger the save dialog / file download.
 */
export async function exportPlotImage(
  charts: readonly ExportChartSpec[],
  options: PlotExportOptions & { filenameBase?: string } = {},
): Promise<Blob | null> {
  if (charts.length === 0) return null;
  const format: PlotImageFormat = options.format ?? "png";
  const filename = `${options.filenameBase ?? "courbes"}.${format}`;
  const blob =
    format === "svg"
      ? new Blob([buildPlotSvg(charts, options)], { type: "image/svg+xml" })
      : await renderPlotPng(charts, options);
  if (!blob) {
    if (typeof window !== "undefined" && typeof window.alert === "function") {
      window.alert("Impossible de créer l'image des courbes.");
    }
    return null;
  }
  await savePlotBlob(filename, blob, IMAGE_TYPES[format]);
  return blob;
}
