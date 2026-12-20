// Pure SVG and PNG image export for simulation plots (.tran, .ac Bode, .dc, multi-chart).
// Always renders with the light palette so exported images remain readable when printed or placed
// in reports, regardless of the active application theme.

import { t } from "../i18n";
import { PALETTES, type ExportImageFormat, type PlotImageBackground } from "../store";
import { savePlotBlob, type PlotPickerType } from "./csvExport";
import {
  CURSOR_COLORS,
  computeCursorReadout,
  computeLogXRange,
  computeLogYRange,
  interpolateAt,
  interpolateDrawnAt,
  isNoiseDensityUnit,
  type PlotUnit,
  type TranPlotData,
} from "./plotData";
import { formatAxisTick, formatSI, formatSignedSI } from "./siFormat";
import type { XRange } from "./TranChart";

export type { PlotImageBackground };
export type PlotImageFormat = ExportImageFormat;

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
/** Margin of a noise density axis, whose tick labels (`2,88 nV/√Hz`) are much longer. */
const WIDE_AXIS_MARGIN = 112;
const CHART_GAP = 24;
const HEADER_TITLE_HEIGHT = 20;
const LEGEND_ROW_HEIGHT = 20;
const CURSOR_TAG_HEIGHT = 16;
const CURSOR_TAG_GAP = 4;
const CURSOR_HEADER_HEIGHT = CURSOR_TAG_HEIGHT + CURSOR_TAG_GAP;
const X_AXIS_HEIGHT = 44;
const READOUT_LINE_HEIGHT = 16;

const imageTypes = (format: PlotImageFormat): PlotPickerType[] =>
  format === "png"
    ? [{ description: t("plot.export.picker.png"), accept: { "image/png": [".png"] } }]
    : [{ description: t("plot.export.picker.svg"), accept: { "image/svg+xml": [".svg"] } }];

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
  /** Unlabelled grid lines of a logarithmic left axis (2…9 × 10^k between the decades). */
  minorYPositions: number[];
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

/** Lower clamp for logarithmic tick generation (supports femto/atto noise densities). */
const MIN_LOG_TICK_BOUND = 1e-300;

function computeLogTicks(xMin: number, xMax: number): { major: number[]; minor: number[] } {
  const safeMin = Number.isFinite(xMin) && xMin > 0 ? Math.max(xMin, MIN_LOG_TICK_BOUND) : 1;
  const safeMax = Number.isFinite(xMax) && xMax > safeMin ? xMax : safeMin * 1.01;
  const eps = 1e-9;
  const minExp = Math.floor(Math.log10(safeMin) + eps);
  const maxExp = Math.ceil(Math.log10(safeMax) - eps);
  const loBound = safeMin * (1 - eps);
  const hiBound = safeMax * (1 + eps);
  const major: number[] = [];
  const minor: number[] = [];

  for (let exp = minExp; exp <= maxExp; exp++) {
    const base = Number(`1e${exp}`);
    if (base >= loBound && base <= hiBound) {
      major.push(base);
    }
    for (let m = 2; m <= 9; m++) {
      const val = Number(`${m}e${exp}`);
      if (val >= loBound && val <= hiBound) {
        minor.push(val);
      }
    }
  }

  // When zoomed inside less than one decade, promote 2× and 5× sub-ticks to labeled major ticks.
  if (major.length < 2) {
    const promoted = new Set(major);
    const remainingMinor: number[] = [];
    for (const val of minor) {
      const digit = Math.round(val / Number(`1e${Math.floor(Math.log10(val))}`));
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
    if (max < min) max = Math.max(plotData.xMax, min);
    const [lo, hi] = computeLogXRange(min, max);
    if (lo !== null && hi !== null) {
      return { min: lo, max: hi };
    }
  } else if (max === min) {
    const pad = min === 0 ? 1 : Math.abs(min) * 0.1;
    min -= pad;
    max += pad;
  }
  return { min, max };
}

interface AxisBounds {
  min: number;
  max: number;
  ticks: number[];
  /** Set on a logarithmic axis: positions are mapped in `log10`, `minorTicks` are unlabelled. */
  log?: boolean;
  minorTicks?: number[];
}

/**
 * Logarithmic Y bounds from the positive values of `unit` (those in `[xMin, xMax]` first, as on
 * the live chart), with the same whole-decade range as `TranChart`.
 */
function computeLogAxisBounds(
  plotData: TranPlotData,
  visibleNames: ReadonlySet<string>,
  unit: PlotUnit,
  xMin: number,
  xMax: number,
): AxisBounds {
  let inRangeMin: number | null = null;
  let inRangeMax: number | null = null;
  let allMin: number | null = null;
  let allMax: number | null = null;

  for (const s of plotData.series) {
    if (s.unit !== unit || !visibleNames.has(s.name)) continue;
    const yArr = plotData.data[s.seriesIndex];
    if (!yArr) continue;
    const len = Math.min(plotData.xValues.length, yArr.length);
    for (let i = 0; i < len; i++) {
      const x = plotData.xValues[i];
      const y = yArr[i];
      if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(y) || y <= 0) {
        continue;
      }
      allMin = allMin === null ? y : Math.min(allMin, y);
      allMax = allMax === null ? y : Math.max(allMax, y);
      if (x >= xMin && x <= xMax) {
        inRangeMin = inRangeMin === null ? y : Math.min(inRangeMin, y);
        inRangeMax = inRangeMax === null ? y : Math.max(inRangeMax, y);
      }
    }
  }

  const [min, max] =
    inRangeMin !== null
      ? computeLogYRange(inRangeMin, inRangeMax)
      : computeLogYRange(allMin, allMax);
  const { major, minor } = computeLogTicks(min, max);
  // Over one or two decades, also label 2× and 5× (as the live chart does when there is room),
  // so the reader is not left with labels on the frame edges only.
  if (major.length <= 3) {
    const promoted = minor.filter((v) => {
      const digit = Math.round(v / Number(`1e${Math.floor(Math.log10(v))}`));
      return digit === 2 || digit === 5;
    });
    return {
      min,
      max,
      ticks: [...major, ...promoted].sort((a, b) => a - b),
      log: true,
      minorTicks: minor.filter((v) => !promoted.includes(v)),
    };
  }
  return { min, max, ticks: major, log: true, minorTicks: minor };
}

function computeAxisBounds(
  plotData: TranPlotData,
  visibleNames: ReadonlySet<string>,
  unit: PlotUnit,
  xMin: number,
  xMax: number,
): AxisBounds {
  if (plotData.yLog) {
    return computeLogAxisBounds(plotData, visibleNames, unit, xMin, xMax);
  }
  let hasInRange = false;
  let inRangeMin = Infinity;
  let inRangeMax = -Infinity;
  let hasAll = false;
  let allMin = Infinity;
  let allMax = -Infinity;

  for (const s of plotData.series) {
    if (s.unit !== unit || !visibleNames.has(s.name)) continue;
    const yArr = plotData.data[s.seriesIndex];
    if (!yArr) continue;
    const len = Math.min(plotData.xValues.length, yArr.length);
    for (let i = 0; i < len; i++) {
      const x = plotData.xValues[i];
      const y = yArr[i];
      if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(y)) continue;
      hasAll = true;
      if (y < allMin) allMin = y;
      if (y > allMax) allMax = y;
      if (x >= xMin && x <= xMax) {
        hasInRange = true;
        if (y < inRangeMin) inRangeMin = y;
        if (y > inRangeMax) inRangeMax = y;
      }
    }
  }

  if (!hasAll) {
    return { min: -1, max: 1, ticks: [-1, -0.5, 0, 0.5, 1] };
  }

  let rawMin = hasInRange ? inRangeMin : allMin;
  let rawMax = hasInRange ? inRangeMax : allMax;

  if (rawMin === rawMax) {
    // Relative padding only: a fixed floor (0.5) would flatten a constant nV/√Hz or µA trace.
    const pad = rawMin === 0 ? 1 : Math.abs(rawMin) * 0.1;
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

/**
 * Resolve a cursor's X position: the continuous `xProp` when given (cursors placed between
 * samples, #243), otherwise the X value of sample `indexProp`.
 */
function resolveCursorX(
  plotData: TranPlotData,
  indexProp: number | undefined,
  xProp: number | undefined,
): number | null {
  const n = plotData.xValues.length;
  if (n === 0) return null;
  if (typeof xProp === "number" && Number.isFinite(xProp)) {
    return Math.min(Math.max(xProp, plotData.xMin), plotData.xMax);
  }
  if (typeof indexProp === "number" && Number.isFinite(indexProp)) {
    return plotData.xValues[Math.min(Math.max(0, Math.round(indexProp)), n - 1)] ?? null;
  }
  return null;
}

/** Value of `series` at `x`, interpolated between samples. */
function seriesValueAt(plotData: TranPlotData, seriesIndex: number, x: number): number | null {
  const yArr = plotData.data[seriesIndex];
  if (!yArr) return null;
  const yVal = interpolateAt(plotData.xValues, yArr, x, plotData.xLog, plotData.yLog);
  return yVal !== null && Number.isFinite(yVal) ? yVal : null;
}

function formatSingleCursorLine(
  label: string,
  plotData: TranPlotData,
  xVal: number,
  visibleNames: ReadonlySet<string>,
): string {
  const xText = formatSI(xVal, plotData.xUnit);
  const parts: string[] = [];
  for (const s of plotData.series) {
    if (!visibleNames.has(s.name)) continue;
    const yVal = seriesValueAt(plotData, s.seriesIndex, xVal);
    const yText = yVal !== null ? formatSI(yVal, s.unit) : "—";
    parts.push(`${s.name}: ${yText}`);
  }
  return parts.length > 0
    ? t("plot.export.cursorReadout", { label, x: xText, values: parts.join(", ") })
    : t("plot.export.cursorOnly", { label, x: xText });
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
  const wideLeft = prepared.some(
    (p) => p.hasVisibleLeft && isNoiseDensityUnit(p.spec.plotData.leftAxis!.scale),
  );
  const wideRight = prepared.some(
    (p) => p.hasVisibleRight && isNoiseDensityUnit(p.spec.plotData.rightAxis!.scale),
  );
  const plotLeft = wideLeft ? WIDE_AXIS_MARGIN : LEFT_AXIS_MARGIN;
  const plotRightMargin = anyRightAxis
    ? wideRight
      ? WIDE_AXIS_MARGIN
      : RIGHT_AXIS_MARGIN
    : RIGHT_NO_AXIS_MARGIN;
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

    if (spec.showCursors && plotData.xValues.length > 0) {
      cursorY += CURSOR_HEADER_HEIGHT;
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
      if (bounds.log) {
        if (val <= 0) return null;
        const lMin = Math.log10(bounds.min);
        const lSpan = Math.log10(bounds.max) - lMin;
        if (lSpan <= 0) return plotTop + chartHeight / 2;
        return plotBottom - ((Math.log10(val) - lMin) / lSpan) * chartHeight;
      }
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

    // Grid lines follow the left axis only, as for the labelled ticks.
    const minorYPositions: number[] =
      leftBounds?.minorTicks?.map((v) => mapYForUnit(v, leftMeta!.scale) ?? plotBottom) ?? [];

    const nPts = plotData.xValues.length;
    let firstIdx = 0;
    let lastIdx = nPts - 1;
    if (nPts > 0) {
      while (firstIdx < nPts && (plotData.xValues[firstIdx] ?? 0) < xBounds.min) firstIdx++;
      while (lastIdx >= 0 && (plotData.xValues[lastIdx] ?? 0) > xBounds.max) lastIdx--;
      firstIdx = Math.max(0, firstIdx - 1);
      lastIdx = Math.min(nPts - 1, lastIdx + 1);
    }

    const shouldDecimate = plotWidth > 0 && lastIdx - firstIdx + 1 > 2500;
    const round2 = (v: number) => Number(v.toFixed(2));

    const traces: TracePath[] = visibleSeries.map((s) => {
      const yArr = plotData.data[s.seriesIndex];
      const segments: Point2D[][] = [];
      let current: Point2D[] = [];
      let curKey: number | null = null;
      let countInBucket = 0;
      let minX = 0;
      let minY = Infinity;
      let minOrder = -1;
      let maxX = 0;
      let maxY = -Infinity;
      let maxOrder = -1;
      let order = 0;

      const flushBucket = () => {
        if (countInBucket === 0) return;
        const pMin: Point2D = { x: round2(minX), y: round2(minY) };
        if (minOrder === maxOrder || (pMin.x === round2(maxX) && pMin.y === round2(maxY))) {
          current.push(pMin);
        } else {
          const pMax: Point2D = { x: round2(maxX), y: round2(maxY) };
          if (minOrder < maxOrder) {
            current.push(pMin, pMax);
          } else {
            current.push(pMax, pMin);
          }
        }
        curKey = null;
        countInBucket = 0;
      };

      const closeSegment = () => {
        flushBucket();
        if (current.length > 0) {
          segments.push(current);
          current = [];
        }
      };

      if (yArr && nPts > 0) {
        for (let i = firstIdx; i <= lastIdx; i++) {
          const xVal = plotData.xValues[i];
          const yVal = yArr[i];
          if (
            typeof xVal !== "number" ||
            !Number.isFinite(xVal) ||
            (plotData.xLog && xVal <= 0) ||
            typeof yVal !== "number" ||
            !Number.isFinite(yVal) ||
            (plotData.yLog && yVal <= 0)
          ) {
            closeSegment();
            continue;
          }
          const px = mapX(xVal);
          const py = mapYForUnit(yVal, s.unit);
          if (py === null || !Number.isFinite(px) || !Number.isFinite(py)) continue;

          if (!shouldDecimate) {
            current.push({ x: round2(px), y: round2(py) });
            continue;
          }

          const key = Math.floor(px / 0.5);
          if (curKey !== key) {
            flushBucket();
            curKey = key;
            minX = px;
            minY = py;
            minOrder = order;
            maxX = px;
            maxY = py;
            maxOrder = order;
            countInBucket = 1;
          } else {
            if (py < minY) {
              minY = py;
              minX = px;
              minOrder = order;
            }
            if (py > maxY) {
              maxY = py;
              maxX = px;
              maxOrder = order;
            }
            countInBucket++;
          }
          order++;
        }
        closeSegment();
      }
      return { name: s.name, color: s.color, segments };
    });

    const cursors: CursorVisual[] = [];
    const readoutLines: { text: string; color: string; y: number }[] = [];
    if (spec.showCursors && nPts > 0) {
      const c1X = resolveCursorX(plotData, spec.c1Index, spec.c1X);
      const c2X = resolveCursorX(plotData, spec.c2Index, spec.c2X);

      const addCursor = (xVal: number | null, label: string, color: string) => {
        if (xVal === null) return;
        if (
          !Number.isFinite(xVal) ||
          xVal < xBounds.min ||
          xVal > xBounds.max ||
          (plotData.xLog && xVal <= 0)
        ) {
          return;
        }
        const xPos = mapX(xVal);
        const tagWidth = 24;
        const tagHeight = CURSOR_TAG_HEIGHT;
        const tagX = Math.min(
          Math.max(xPos - tagWidth / 2, plotLeft),
          plotLeft + plotWidth - tagWidth,
        );
        const dots: CursorDot[] = [];
        for (const s of visibleSeries) {
          const yArr = plotData.data[s.seriesIndex];
          const yVal = yArr
            ? interpolateDrawnAt(plotData.xValues, yArr, xVal, plotData.xLog, plotData.yLog)
            : null;
          if (yVal === null) continue;
          const yPos = mapYForUnit(yVal, s.unit);
          if (yPos === null || yPos < plotTop || yPos > plotBottom) continue;
          dots.push({ x: xPos, y: yPos, color: s.color });
        }
        cursors.push({
          label,
          color,
          xPos,
          tagX,
          tagY: plotTop - tagHeight - CURSOR_TAG_GAP,
          tagWidth,
          tagHeight,
          dots,
        });
      };

      addCursor(c1X, "C1", CURSOR_COLORS.c1);
      addCursor(c2X, "C2", CURSOR_COLORS.c2);

      // When C1 and C2 badges overlap horizontally in the top strip, separate them side by side
      // inside [plotLeft, plotLeft + plotWidth - tagWidth] so neither badge enters the plot area.
      if (cursors.length === 2) {
        const [first, second] = cursors as [CursorVisual, CursorVisual];
        const minSpacing = first.tagWidth + 2;
        if (Math.abs(second.tagX - first.tagX) < minSpacing) {
          const maxTagX = plotLeft + plotWidth - second.tagWidth;
          if (second.xPos >= first.xPos) {
            second.tagX = Math.min(maxTagX, first.tagX + minSpacing);
            first.tagX = Math.max(plotLeft, second.tagX - minSpacing);
          } else {
            second.tagX = Math.max(plotLeft, first.tagX - minSpacing);
            first.tagX = Math.min(maxTagX, second.tagX + minSpacing);
          }
        }
      }

      const readoutStartY = plotBottom + X_AXIS_HEIGHT + 12;
      if (c1X !== null) {
        readoutLines.push({
          text: formatSingleCursorLine("C1", plotData, c1X, visibleNames),
          color: CURSOR_COLORS.c1,
          y: readoutStartY + readoutLines.length * READOUT_LINE_HEIGHT,
        });
      }
      if (c2X !== null) {
        readoutLines.push({
          text: formatSingleCursorLine("C2", plotData, c2X, visibleNames),
          color: CURSOR_COLORS.c2,
          y: readoutStartY + readoutLines.length * READOUT_LINE_HEIGHT,
        });
      }
      if (c1X !== null && c2X !== null && c1X !== c2X) {
        const readout = computeCursorReadout(plotData, c1X, c2X, visibleNames);
        const dxText = formatSignedSI(readout.dx, plotData.xUnit);
        const freqPart =
          readout.freqHz !== null ? `  (1/|Δt| = ${formatSI(readout.freqHz, "Hz")})` : "";
        const deltaParts = readout.traces
          .filter((t) => t.delta !== null)
          .map((t) => `${t.name}: ${formatSignedSI(t.delta!, t.unit)}`);
        const deltaSummary =
          deltaParts.length > 0
            ? t("plot.export.deltaReadout", {
                dx: dxText,
                freq: freqPart,
                values: deltaParts.join(", "),
              })
            : t("plot.export.deltaOnly", { dx: dxText, freq: freqPart });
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
      minorYPositions,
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
      for (const my of c.minorYPositions) {
        lines.push(
          `<line x1="${fmt(c.plotLeft)}" y1="${fmt(my)}" x2="${fmt(plotRight)}" y2="${fmt(my)}" stroke="${LIGHT.handle}" stroke-width="1"/>`,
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

      lines.push(`<g clip-path="url(#plot-clip-${idx})">${clipped.join("")}</g>`);

      lines.push(
        `<rect data-role="plot-frame" x="${fmt(c.plotLeft)}" y="${fmt(c.plotTop)}" width="${fmt(c.plotWidth)}" height="${fmt(c.plotHeight)}" fill="none" stroke="${LIGHT.inputBorder}" stroke-width="1"/>`,
      );

      for (const cur of c.cursors) {
        lines.push(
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
    for (const my of c.minorYPositions) {
      ctx.beginPath();
      ctx.moveTo(c.plotLeft, my);
      ctx.lineTo(plotRight, my);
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

    ctx.restore();

    ctx.strokeStyle = LIGHT.inputBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(c.plotLeft, c.plotTop, c.plotWidth, c.plotHeight);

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

export { savePlotBlob, type PlotPickerType };

/**
 * Render `charts` as PNG or SVG and trigger the save dialog / file download.
 */
export async function exportPlotImage(
  charts: readonly ExportChartSpec[],
  options: PlotExportOptions & { filenameBase?: string } = {},
): Promise<Blob | null> {
  if (charts.length === 0) return null;
  const format: PlotImageFormat = options.format ?? "png";
  const filename = `${options.filenameBase ?? t("plot.export.filenameCurves")}.${format}`;
  const blob =
    format === "svg"
      ? new Blob([buildPlotSvg(charts, options)], { type: "image/svg+xml" })
      : await renderPlotPng(charts, options);
  if (!blob) {
    return null;
  }
  await savePlotBlob(filename, blob, imageTypes(format));
  return blob;
}
