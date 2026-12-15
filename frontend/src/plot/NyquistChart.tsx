import {
  useMemo,
  useState,
  type MouseEvent as ReactMouseEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";

import { useT } from "../i18n";
import { useElementSize } from "../layout";
import { COLORS, PALETTES, UI, useThemeStore } from "../store";
import { saveCsvFile } from "./csvExport";
import {
  buildNyquistCsv,
  computeNyquistBounds,
  type NyquistBounds,
  type NyquistPlotData,
  type NyquistPoint,
  type NyquistSeriesData,
} from "./plotData";
import { PLOT_BTN } from "./plotStyles";
import { formatAxisTick, formatSI } from "./siFormat";

export interface NyquistChartProps {
  nyquist: NyquistPlotData;
  visibleNames: ReadonlySet<string>;
  onExportRawCsv?: () => void;
  rawExportHint?: string;
  height?: number;
}

interface HoveredNyquistPoint {
  seriesName: string;
  color: string;
  unit: string;
  point: NyquistPoint;
  sx: number;
  sy: number;
}

const PAD_LEFT = 64;
const PAD_RIGHT = 18;
const PAD_TOP = 16;
const PAD_BOTTOM = 40;
const TICK_COUNT = 5;

function makeLinearTicks(min: number, max: number, count = TICK_COUNT): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min || count < 2) {
    return Number.isFinite(min) ? [min] : [];
  }
  const ticks: number[] = [];
  for (let i = 0; i < count; i++) {
    ticks.push(min + ((max - min) * i) / (count - 1));
  }
  return ticks;
}

function splitSegments(points: readonly (NyquistPoint | null)[]): NyquistPoint[][] {
  const segs: NyquistPoint[][] = [];
  let cur: NyquistPoint[] = [];
  for (const pt of points) {
    if (!pt) {
      if (cur.length > 0) {
        segs.push(cur);
        cur = [];
      }
      continue;
    }
    cur.push(pt);
  }
  if (cur.length > 0) segs.push(cur);
  return segs;
}

/**
 * Interactive Nyquist diagram (`Im` vs `Re`) for `.ac` frequency sweeps.
 * Renders all visible complex traces, marks the stability critical point `(-1, 0)` when in view,
 * supports zoom/reset, hover frequency readout, and CSV export.
 */
export function NyquistChart({
  nyquist,
  visibleNames,
  onExportRawCsv,
  rawExportHint,
  height = 300,
}: NyquistChartProps) {
  const t = useT();
  const theme = useThemeStore((s) => s.theme);
  const palette = PALETTES[theme];
  const [boxRef, boxSize] = useElementSize<HTMLDivElement>();

  const visibleSeries = useMemo<NyquistSeriesData[]>(
    () => nyquist.series.filter((s) => visibleNames.has(s.name)),
    [nyquist.series, visibleNames],
  );

  const defaultBounds = useMemo(
    () => computeNyquistBounds(nyquist, visibleNames),
    [nyquist, visibleNames],
  );
  const boundsKey = defaultBounds
    ? `${defaultBounds.reMin}:${defaultBounds.reMax}:${defaultBounds.imMin}:${defaultBounds.imMax}`
    : "";

  const [zoomState, setZoomState] = useState<{ forKey: string; bounds: NyquistBounds } | null>(
    null,
  );
  const activeBounds =
    zoomState && zoomState.forKey === boundsKey ? zoomState.bounds : defaultBounds;

  const [hovered, setHovered] = useState<HoveredNyquistPoint | null>(null);

  const commonUnit = useMemo(() => {
    const units = new Set(visibleSeries.map((s) => s.unit).filter(Boolean));
    return units.size === 1 ? [...units][0]! : "";
  }, [visibleSeries]);

  const svgWidth = Math.max(300, Math.floor(boxSize.width || 520));
  const plotW = Math.max(80, svgWidth - PAD_LEFT - PAD_RIGHT);
  const plotH = Math.max(80, height - PAD_TOP - PAD_BOTTOM);

  const mapX = (re: number, b: NyquistBounds) =>
    PAD_LEFT + ((re - b.reMin) / (b.reMax - b.reMin)) * plotW;
  const mapY = (im: number, b: NyquistBounds) =>
    PAD_TOP + (1 - (im - b.imMin) / (b.imMax - b.imMin)) * plotH;

  const zoomAround = (factor: number, centerRe?: number, centerIm?: number) => {
    if (!activeBounds) return;
    const cRe = centerRe ?? (activeBounds.reMin + activeBounds.reMax) / 2;
    const cIm = centerIm ?? (activeBounds.imMin + activeBounds.imMax) / 2;
    const next: NyquistBounds = {
      reMin: cRe + (activeBounds.reMin - cRe) * factor,
      reMax: cRe + (activeBounds.reMax - cRe) * factor,
      imMin: cIm + (activeBounds.imMin - cIm) * factor,
      imMax: cIm + (activeBounds.imMax - cIm) * factor,
    };
    if (next.reMax <= next.reMin || next.imMax <= next.imMin) return;
    setZoomState({ forKey: boundsKey, bounds: next });
  };

  const resetView = () => setZoomState(null);

  const handleWheel = (e: ReactWheelEvent<SVGSVGElement>) => {
    if (!activeBounds) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const px = Math.min(Math.max(PAD_LEFT, e.clientX - rect.left), PAD_LEFT + plotW);
    const py = Math.min(Math.max(PAD_TOP, e.clientY - rect.top), PAD_TOP + plotH);
    const re =
      activeBounds.reMin + ((px - PAD_LEFT) / plotW) * (activeBounds.reMax - activeBounds.reMin);
    const im =
      activeBounds.imMax - ((py - PAD_TOP) / plotH) * (activeBounds.imMax - activeBounds.imMin);
    zoomAround(e.deltaY > 0 ? 1.2 : 0.8, re, im);
  };

  const handleMouseMove = (e: ReactMouseEvent<SVGSVGElement>) => {
    if (!activeBounds || visibleSeries.length === 0) {
      setHovered(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    let best: HoveredNyquistPoint | null = null;
    let bestDistSq = 28 * 28;

    for (const s of visibleSeries) {
      for (const pt of s.points) {
        if (!pt) continue;
        const sx = mapX(pt.re, activeBounds);
        const sy = mapY(pt.im, activeBounds);
        const dx = sx - px;
        const dy = sy - py;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          best = {
            seriesName: s.name,
            color: s.color,
            unit: s.unit,
            point: pt,
            sx,
            sy,
          };
        }
      }
    }
    setHovered(best);
  };

  const handleExportCsv = () => {
    const csv = buildNyquistCsv(nyquist, visibleNames);
    if (csv) {
      void saveCsvFile(csv, t("plot.nyquist.filenameCsv"));
    }
  };

  const xAxisLabel = commonUnit
    ? t("plot.nyquist.realAxis", { unit: commonUnit })
    : t("plot.nyquist.realAxisShort");
  const yAxisLabel = commonUnit
    ? t("plot.nyquist.imagAxis", { unit: commonUnit })
    : t("plot.nyquist.imagAxisShort");

  if (!activeBounds || visibleSeries.length === 0) {
    return (
      <div
        style={{
          padding: 12,
          borderRadius: 6,
          border: `1px solid ${UI.border}`,
          background: UI.panel,
          color: UI.muted,
          fontSize: 12,
        }}
      >
        {t("plot.nyquist.noVisible")}
      </div>
    );
  }

  const xTicks = makeLinearTicks(activeBounds.reMin, activeBounds.reMax);
  const yTicks = makeLinearTicks(activeBounds.imMin, activeBounds.imMax);
  const zeroX = activeBounds.reMin <= 0 && activeBounds.reMax >= 0 ? mapX(0, activeBounds) : null;
  const zeroY = activeBounds.imMin <= 0 && activeBounds.imMax >= 0 ? mapY(0, activeBounds) : null;
  const critInView =
    activeBounds.reMin <= -1 &&
    activeBounds.reMax >= -1 &&
    activeBounds.imMin <= 0 &&
    activeBounds.imMax >= 0;
  const critX = critInView ? mapX(-1, activeBounds) : null;
  const critY = critInView ? mapY(0, activeBounds) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <button
          type="button"
          style={PLOT_BTN}
          onClick={() => zoomAround(0.75)}
          title={t("plot.nyquist.zoomIn")}
        >
          {t("plot.nyquist.zoomIn")}
        </button>
        <button
          type="button"
          style={PLOT_BTN}
          onClick={() => zoomAround(1.33)}
          title={t("plot.nyquist.zoomOut")}
        >
          {t("plot.nyquist.zoomOut")}
        </button>
        <button
          type="button"
          style={PLOT_BTN}
          onClick={resetView}
          title={t("plot.nyquist.resetZoom")}
        >
          {t("plot.nyquist.resetZoom")}
        </button>
        <button
          type="button"
          style={PLOT_BTN}
          onClick={handleExportCsv}
          title={t("plot.toolbar.exportCsvTitle")}
        >
          {t("plot.toolbar.exportCsv")}
        </button>
        {onExportRawCsv && (
          <button
            type="button"
            style={PLOT_BTN}
            onClick={onExportRawCsv}
            title={rawExportHint ?? t("plot.csv.rawHintAc")}
          >
            {t("plot.csv.raw")}
          </button>
        )}
      </div>

      <div
        ref={boxRef}
        style={{
          width: "100%",
          borderRadius: 6,
          border: `1px solid ${UI.border}`,
          background: UI.surface,
          overflow: "hidden",
        }}
      >
        <svg
          role="img"
          aria-label={t("plot.nyquist.chartAria")}
          width={svgWidth}
          height={height}
          onWheel={handleWheel}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHovered(null)}
          onDoubleClick={resetView}
          style={{ display: "block", cursor: "crosshair" }}
        >
          <defs>
            <clipPath id="psice-nyquist-clip">
              <rect x={PAD_LEFT} y={PAD_TOP} width={plotW} height={plotH} />
            </clipPath>
          </defs>

          {/* Gridlines and tick labels */}
          {xTicks.map((val, idx) => {
            const x = mapX(val, activeBounds);
            return (
              <g key={`xt-${idx}`}>
                <line
                  x1={x}
                  y1={PAD_TOP}
                  x2={x}
                  y2={PAD_TOP + plotH}
                  stroke={palette.border}
                  strokeWidth={1}
                />
                <text
                  x={x}
                  y={PAD_TOP + plotH + 14}
                  textAnchor="middle"
                  fill={palette.text}
                  fontSize={10}
                >
                  {formatAxisTick(val, commonUnit)}
                </text>
              </g>
            );
          })}
          {yTicks.map((val, idx) => {
            const y = mapY(val, activeBounds);
            return (
              <g key={`yt-${idx}`}>
                <line
                  x1={PAD_LEFT}
                  y1={y}
                  x2={PAD_LEFT + plotW}
                  y2={y}
                  stroke={palette.border}
                  strokeWidth={1}
                />
                <text x={PAD_LEFT - 6} y={y + 3} textAnchor="end" fill={palette.text} fontSize={10}>
                  {formatAxisTick(val, commonUnit)}
                </text>
              </g>
            );
          })}

          {/* Origin axes Re = 0 and Im = 0 */}
          {zeroX !== null && (
            <line
              x1={zeroX}
              y1={PAD_TOP}
              x2={zeroX}
              y2={PAD_TOP + plotH}
              stroke={palette.inputBorder}
              strokeWidth={1.25}
              strokeDasharray="4 3"
            />
          )}
          {zeroY !== null && (
            <line
              x1={PAD_LEFT}
              y1={zeroY}
              x2={PAD_LEFT + plotW}
              y2={zeroY}
              stroke={palette.inputBorder}
              strokeWidth={1.25}
              strokeDasharray="4 3"
            />
          )}

          {/* Plot frame */}
          <rect
            x={PAD_LEFT}
            y={PAD_TOP}
            width={plotW}
            height={plotH}
            fill="none"
            stroke={palette.inputBorder}
            strokeWidth={1}
          />

          {/* Nyquist curves */}
          <g clipPath="url(#psice-nyquist-clip)">
            {visibleSeries.map((s) => {
              const segs = splitSegments(s.points);
              return (
                <g key={s.name}>
                  {segs.map((seg, segIdx) => {
                    const coords = seg
                      .map(
                        (pt) =>
                          `${mapX(pt.re, activeBounds).toFixed(2)},${mapY(pt.im, activeBounds).toFixed(2)}`,
                      )
                      .join(" ");
                    const startPt = seg[0]!;
                    return (
                      <g key={`${s.name}-${segIdx}`}>
                        <polyline fill="none" stroke={s.color} strokeWidth={2} points={coords} />
                        <circle
                          cx={mapX(startPt.re, activeBounds)}
                          cy={mapY(startPt.im, activeBounds)}
                          r={3}
                          fill={s.color}
                        />
                      </g>
                    );
                  })}
                </g>
              );
            })}

            {/* Stability critical point (-1, 0) */}
            {critX !== null && critY !== null && (
              <g aria-label={t("plot.nyquist.criticalPoint")}>
                <line
                  x1={critX - 5}
                  y1={critY - 5}
                  x2={critX + 5}
                  y2={critY + 5}
                  stroke="#dc2626"
                  strokeWidth={1.5}
                />
                <line
                  x1={critX - 5}
                  y1={critY + 5}
                  x2={critX + 5}
                  y2={critY - 5}
                  stroke="#dc2626"
                  strokeWidth={1.5}
                />
                <text x={critX + 7} y={critY - 6} fill="#dc2626" fontSize={10} fontWeight={600}>
                  (−1, 0)
                </text>
              </g>
            )}

            {/* Hovered point highlight */}
            {hovered && (
              <circle
                cx={hovered.sx}
                cy={hovered.sy}
                r={4.5}
                fill={hovered.color}
                stroke={palette.surface}
                strokeWidth={1.5}
              />
            )}
          </g>

          {/* Axis labels */}
          <text
            x={PAD_LEFT + plotW / 2}
            y={height - 6}
            textAnchor="middle"
            fill={palette.text}
            fontSize={11}
            fontWeight={600}
          >
            {xAxisLabel}
          </text>
          <text
            x={14}
            y={PAD_TOP + plotH / 2}
            textAnchor="middle"
            fill={palette.text}
            fontSize={11}
            fontWeight={600}
            transform={`rotate(-90 14 ${PAD_TOP + plotH / 2})`}
          >
            {yAxisLabel}
          </text>
        </svg>
      </div>

      {/* Hover readout */}
      <div
        style={{
          fontSize: 12,
          color: hovered ? COLORS.text : UI.muted,
          fontVariantNumeric: "tabular-nums",
          minHeight: 18,
        }}
      >
        {hovered ? (
          <span>
            <strong style={{ color: hovered.color }}>{hovered.seriesName}</strong>
            {" · "}
            {formatSI(hovered.point.freq, "Hz")}
            {" · Re = "}
            {formatSI(hovered.point.re, hovered.unit)}
            {" · Im = "}
            {formatSI(hovered.point.im, hovered.unit)}
            {" · |H| = "}
            {formatSI(Math.hypot(hovered.point.re, hovered.point.im), hovered.unit)}
            {" · ∠ = "}
            {formatSI((Math.atan2(hovered.point.im, hovered.point.re) * 180) / Math.PI, "°")}
          </span>
        ) : (
          t("plot.nyquist.hoverHint")
        )}
      </div>
    </div>
  );
}
