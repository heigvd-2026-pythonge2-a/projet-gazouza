import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";

import { useT } from "../i18n";
import { useElementSize } from "../layout";
import { COLORS, PALETTES, UI, useThemeStore } from "../store";
import { saveCsvFile } from "./csvExport";
import {
  buildNyquistCsv,
  computeNyquistBounds,
  wheelZoomFactor,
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
}

const PAD_LEFT = 64;
const PAD_RIGHT = 34;
const PAD_TOP = 16;
const PAD_BOTTOM = 40;
const TICK_COUNT = 5;
const MIN_ZOOM_RATIO = 1e-6;
const MAX_ZOOM_RATIO = 1e4;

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

function isFiniteBounds(b: NyquistBounds): boolean {
  return (
    Number.isFinite(b.reMin) &&
    Number.isFinite(b.reMax) &&
    Number.isFinite(b.imMin) &&
    Number.isFinite(b.imMax) &&
    b.reMax > b.reMin &&
    b.imMax > b.imMin
  );
}

/**
 * Interactive Nyquist diagram (`Im` vs `Re`) for `.ac` frequency sweeps.
 * Renders all visible complex traces, marks the stability critical point `(-1, 0)` when in view,
 * supports passive-safe wheel/button zoom and reset, hover frequency readout, and CSV export.
 */
export function NyquistChart({
  nyquist,
  visibleNames,
  onExportRawCsv,
  rawExportHint,
  height = 300,
}: NyquistChartProps) {
  const t = useT();
  const clipId = useId();
  const theme = useThemeStore((s) => s.theme);
  const palette = PALETTES[theme];
  const [boxRef, boxSize] = useElementSize<HTMLDivElement>();
  const svgRef = useRef<SVGSVGElement | null>(null);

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

  const zoomAround = useCallback(
    (factor: number, centerRe?: number, centerIm?: number) => {
      if (!activeBounds || !defaultBounds || !Number.isFinite(factor) || factor <= 0) return;
      if (factor === 1) return;
      const baseReSpan = defaultBounds.reMax - defaultBounds.reMin;
      const baseImSpan = defaultBounds.imMax - defaultBounds.imMin;
      if (!(baseReSpan > 0) || !(baseImSpan > 0)) return;

      const cRe = centerRe ?? (activeBounds.reMin + activeBounds.reMax) / 2;
      const cIm = centerIm ?? (activeBounds.imMin + activeBounds.imMax) / 2;
      const next: NyquistBounds = {
        reMin: cRe + (activeBounds.reMin - cRe) * factor,
        reMax: cRe + (activeBounds.reMax - cRe) * factor,
        imMin: cIm + (activeBounds.imMin - cIm) * factor,
        imMax: cIm + (activeBounds.imMax - cIm) * factor,
      };
      if (!isFiniteBounds(next)) return;

      const reRatio = (next.reMax - next.reMin) / baseReSpan;
      const imRatio = (next.imMax - next.imMin) / baseImSpan;
      if (
        reRatio < MIN_ZOOM_RATIO ||
        imRatio < MIN_ZOOM_RATIO ||
        reRatio > MAX_ZOOM_RATIO ||
        imRatio > MAX_ZOOM_RATIO
      ) {
        return;
      }
      setZoomState({ forKey: boundsKey, bounds: next });
    },
    [activeBounds, defaultBounds, boundsKey],
  );

  const resetView = useCallback(() => setZoomState(null), []);

  const wheelStateRef = useRef({ activeBounds, plotW, plotH, zoomAround });
  useEffect(() => {
    wheelStateRef.current = { activeBounds, plotW, plotH, zoomAround };
  });

  // Attach a non-passive wheel listener so preventDefault() blocks container scrolling cleanly
  // in Chromium / WebView2 and supports trackpad pinch via wheelZoomFactor.
  const hasPlot = Boolean(activeBounds && visibleSeries.length > 0);
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !hasPlot) return;

    const onWheel = (e: WheelEvent) => {
      const st = wheelStateRef.current;
      if (!st.activeBounds) return;
      const factor = wheelZoomFactor(e.deltaY, e.deltaMode, e.ctrlKey);
      if (factor === 1) return;
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const px = Math.min(Math.max(PAD_LEFT, e.clientX - rect.left), PAD_LEFT + st.plotW);
      const py = Math.min(Math.max(PAD_TOP, e.clientY - rect.top), PAD_TOP + st.plotH);
      const re =
        st.activeBounds.reMin +
        ((px - PAD_LEFT) / st.plotW) * (st.activeBounds.reMax - st.activeBounds.reMin);
      const im =
        st.activeBounds.imMax -
        ((py - PAD_TOP) / st.plotH) * (st.activeBounds.imMax - st.activeBounds.imMin);
      st.zoomAround(factor, re, im);
    };

    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [hasPlot]);

  const handleMouseMove = (e: ReactMouseEvent<SVGSVGElement>) => {
    if (!activeBounds || visibleSeries.length === 0) {
      setHovered(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    if (px < PAD_LEFT || px > PAD_LEFT + plotW || py < PAD_TOP || py > PAD_TOP + plotH) {
      setHovered(null);
      return;
    }

    let best: HoveredNyquistPoint | null = null;
    let bestDistSq = 28 * 28;

    for (const s of visibleSeries) {
      for (const pt of s.points) {
        if (!pt) continue;
        const sx = mapX(pt.re, activeBounds);
        const sy = mapY(pt.im, activeBounds);
        if (sx < PAD_LEFT || sx > PAD_LEFT + plotW || sy < PAD_TOP || sy > PAD_TOP + plotH) {
          continue;
        }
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

  const activeHovered = hovered && visibleNames.has(hovered.seriesName) ? hovered : null;
  const hoveredX = activeHovered ? mapX(activeHovered.point.re, activeBounds) : null;
  const hoveredY = activeHovered ? mapY(activeHovered.point.im, activeBounds) : null;
  const hoveredInPlot =
    hoveredX !== null &&
    hoveredY !== null &&
    hoveredX >= PAD_LEFT &&
    hoveredX <= PAD_LEFT + plotW &&
    hoveredY >= PAD_TOP &&
    hoveredY <= PAD_TOP + plotH;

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
            {`${t("plot.toolbar.exportCsv")} — ${t("plot.csv.raw")}`}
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
          overscrollBehavior: "contain",
        }}
      >
        <svg
          ref={svgRef}
          role="img"
          aria-label={t("plot.nyquist.chartAria")}
          width={svgWidth}
          height={height}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHovered(null)}
          onDoubleClick={resetView}
          style={{ display: "block", cursor: "crosshair" }}
        >
          <defs>
            <clipPath id={clipId}>
              <rect x={PAD_LEFT} y={PAD_TOP} width={plotW} height={plotH} />
            </clipPath>
          </defs>

          {/* Gridlines and tick labels */}
          {xTicks.map((val, idx) => {
            const x = mapX(val, activeBounds);
            const anchor = idx === 0 ? "start" : idx === xTicks.length - 1 ? "end" : "middle";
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
                  textAnchor={anchor}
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
          <g clipPath={`url(#${clipId})`}>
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
                  stroke={palette.error}
                  strokeWidth={1.5}
                />
                <line
                  x1={critX - 5}
                  y1={critY + 5}
                  x2={critX + 5}
                  y2={critY - 5}
                  stroke={palette.error}
                  strokeWidth={1.5}
                />
                <text
                  x={critX + 7}
                  y={critY - 6}
                  fill={palette.error}
                  fontSize={10}
                  fontWeight={600}
                >
                  (−1, 0)
                </text>
              </g>
            )}

            {/* Hovered point highlight recomputed from activeBounds */}
            {activeHovered && hoveredInPlot && (
              <circle
                cx={hoveredX}
                cy={hoveredY}
                r={4.5}
                fill={activeHovered.color}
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
          color: activeHovered ? COLORS.text : UI.muted,
          fontVariantNumeric: "tabular-nums",
          minHeight: 18,
        }}
      >
        {activeHovered ? (
          <span>
            <strong style={{ color: activeHovered.color }}>{activeHovered.seriesName}</strong>
            {" · "}
            {formatSI(activeHovered.point.freq, "Hz")}
            {" · Re = "}
            {formatSI(activeHovered.point.re, activeHovered.unit)}
            {" · Im = "}
            {formatSI(activeHovered.point.im, activeHovered.unit)}
            {" · |H| = "}
            {formatSI(
              Math.hypot(activeHovered.point.re, activeHovered.point.im),
              activeHovered.unit,
            )}
            {" · ∠ = "}
            {formatSI(
              (Math.atan2(activeHovered.point.im, activeHovered.point.re) * 180) / Math.PI,
              "°",
            )}
          </span>
        ) : (
          t("plot.nyquist.hoverHint")
        )}
      </div>
    </div>
  );
}
