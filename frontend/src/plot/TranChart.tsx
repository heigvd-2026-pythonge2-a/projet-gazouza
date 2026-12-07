import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import "./plot.css";

import { useElementSize } from "../layout";
import { COLORS, PALETTES, UI, useThemeStore } from "../store";
import { saveCsvFile } from "./csvExport";
import {
  CURSOR_COLORS,
  buildPlotCsv,
  computeCursorReadout,
  computeTraceMeasurements,
  computeZoomBounds,
  decimatePlotDataForView,
  interpolateAt,
  nearestIndex,
  type CrossingDirection,
  type CrossingEdge,
  type CursorReadout,
  type CursorTargetSeries,
  type DecimatedPlotView,
  type MeasurementRange,
  type PlotUnit,
  type TraceMeasurement,
  type TranPlotData,
  ungraduatedSeries,
} from "./plotData";
import { PlotExportButton } from "./PlotExportButton";
import type { ExportChartSpec } from "./imageExport";
import { PLOT_ACTIVE_BTN, PLOT_BTN, PLOT_INPUT, PLOT_TABLE_CELL } from "./plotStyles";
import { useCursorNavigation, type CursorJumpControls } from "./useCursorNavigation";
import { formatAxisTick, formatSI, formatSignedSI } from "./siFormat";

export type InteractionMode = "zoom" | "c1" | "c2";

export interface XRange {
  min: number;
  max: number;
}

function CsvExportMenuItem({
  buttonRef,
  label,
  description,
  disabled = false,
  onClick,
}: {
  buttonRef: (el: HTMLButtonElement | null) => void;
  label: string;
  description: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  const [active, setActive] = useState(false);
  return (
    <button
      ref={buttonRef}
      type="button"
      role="menuitem"
      tabIndex={-1}
      disabled={disabled}
      onClick={onClick}
      onMouseEnter={(e) => {
        if (!disabled) e.currentTarget.focus();
      }}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
      style={{
        padding: "6px 8px",
        border: 0,
        borderRadius: 4,
        background: active && !disabled ? UI.activeBackground : "transparent",
        color: disabled ? UI.muted : COLORS.text,
        font: "inherit",
        textAlign: "left",
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.6 : 1,
        outline: "none",
      }}
    >
      <span style={{ display: "block", fontWeight: 500 }}>{label}</span>
      <span style={{ display: "block", fontSize: 11, color: UI.muted }}>{description}</span>
    </button>
  );
}

function CursorInputBox({
  which,
  color,
  value,
  placeholder,
  onChange,
  onSubmit,
}: {
  which: "c1" | "c2";
  color: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  onSubmit: (direction: CrossingDirection) => void;
}) {
  const label = which === "c1" ? "C1" : "C2";
  return (
    <input
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onSubmit(e.shiftKey ? "prev" : "next");
        }
      }}
      placeholder={placeholder}
      aria-label={`Position ou valeur pour ${label}`}
      title={`Placer ${label} à une position ou un niveau (Entrée : suivant, Maj+Entrée : précédent)`}
      style={{
        ...PLOT_INPUT,
        width: 92,
        borderColor: color,
      }}
    />
  );
}

export const MIN_CHART_HEIGHT = 140;
export const MAX_CHART_HEIGHT = 800;
const KEY_HEIGHT_STEP = 16;

function clampChartHeight(height: number): number {
  if (!Number.isFinite(height)) return MIN_CHART_HEIGHT;
  return Math.min(MAX_CHART_HEIGHT, Math.max(MIN_CHART_HEIGHT, Math.round(height)));
}
/** Shared zoom / cursor toolbar used above single and Bode charts. */
export function PlotToolbar({
  mode,
  showCursors,
  onModeChange,
  onResetZoom,
  onToggleCursors,
  onExportCsv,
  exportCsvDisabled = false,
  onExportRawCsv,
  exportRawCsvDisabled = false,
  rawExportHint = "Toutes les traces de la simulation",
  resetTitle = "Revenir à la vue complète",
  extraControls,
  cursorJump,
  exportControls,
}: {
  mode: InteractionMode;
  showCursors: boolean;
  onModeChange: (mode: InteractionMode) => void;
  onResetZoom: () => void;
  onToggleCursors: () => void;
  onExportCsv?: () => void;
  exportCsvDisabled?: boolean;
  onExportRawCsv?: () => void;
  exportRawCsvDisabled?: boolean;
  rawExportHint?: string;
  resetTitle?: string;
  extraControls?: ReactNode;
  cursorJump?: CursorJumpControls;
  exportControls?: ReactNode;
}) {
  const [csvMenuOpen, setCsvMenuOpen] = useState(false);
  const csvMenuRef = useRef<HTMLSpanElement>(null);
  const csvMenuItemsRef = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!csvMenuOpen) return;
    csvMenuItemsRef.current.find((item) => item && !item.disabled)?.focus();
    const onPointerDown = (e: Event) => {
      if (!csvMenuRef.current?.contains(e.target as Node)) {
        setCsvMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [csvMenuOpen]);

  const onCsvMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      setCsvMenuOpen(false);
      csvMenuRef.current?.querySelector<HTMLButtonElement>("button[aria-haspopup]")?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const enabled = csvMenuItemsRef.current.filter(
      (item): item is HTMLButtonElement => item !== null && !item.disabled,
    );
    if (enabled.length === 0) return;
    e.preventDefault();
    const idx = enabled.findIndex((item) => item === document.activeElement);
    const next = (idx + (e.key === "ArrowDown" ? 1 : -1) + enabled.length) % enabled.length;
    enabled[next]?.focus();
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          fontSize: 12,
        }}
      >
        <button
          type="button"
          style={mode === "zoom" ? PLOT_ACTIVE_BTN : PLOT_BTN}
          onClick={() => onModeChange("zoom")}
          title="Glisser sur le graphe pour zoomer (ou glisser directement une ligne de curseur)"
        >
          Zoom (glisser)
        </button>
        {showCursors && (
          <>
            <button
              type="button"
              style={
                mode === "c1"
                  ? { ...PLOT_ACTIVE_BTN, borderColor: CURSOR_COLORS.c1, color: CURSOR_COLORS.c1 }
                  : PLOT_BTN
              }
              onClick={() => onModeChange(mode === "c1" ? "zoom" : "c1")}
              title="Cliquer sur le graphe pour placer le curseur 1"
            >
              Placer C1
            </button>
            {cursorJump && (
              <CursorInputBox
                which="c1"
                color={CURSOR_COLORS.c1}
                value={cursorJump.c1Input}
                placeholder={cursorJump.placeholder}
                onChange={(v) => cursorJump.onInputChange("c1", v)}
                onSubmit={(dir) => cursorJump.onSubmit("c1", dir)}
              />
            )}
            <button
              type="button"
              style={
                mode === "c2"
                  ? { ...PLOT_ACTIVE_BTN, borderColor: CURSOR_COLORS.c2, color: CURSOR_COLORS.c2 }
                  : PLOT_BTN
              }
              onClick={() => onModeChange(mode === "c2" ? "zoom" : "c2")}
              title="Cliquer sur le graphe pour placer le curseur 2"
            >
              Placer C2
            </button>
            {cursorJump && (
              <CursorInputBox
                which="c2"
                color={CURSOR_COLORS.c2}
                value={cursorJump.c2Input}
                placeholder={cursorJump.placeholder}
                onChange={(v) => cursorJump.onInputChange("c2", v)}
                onSubmit={(dir) => cursorJump.onSubmit("c2", dir)}
              />
            )}
            {cursorJump && cursorJump.traceOptions.length > 1 && (
              <label
                style={{ display: "inline-flex", alignItems: "center", gap: 4, color: UI.muted }}
              >
                <span>sur :</span>
                <select
                  aria-label="Trace de recherche"
                  value={cursorJump.selectedTrace}
                  onChange={(e) => cursorJump.onSelectTrace(e.target.value)}
                  style={PLOT_INPUT}
                >
                  {cursorJump.traceOptions.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {cursorJump && (
              <select
                aria-label="Sens du passage"
                value={cursorJump.edge}
                onChange={(e) => cursorJump.onEdgeChange(e.target.value as CrossingEdge)}
                title="Sens de franchissement du niveau cherché"
                style={PLOT_INPUT}
              >
                <option value="both">Tout</option>
                <option value="rising">Montant</option>
                <option value="falling">Descendant</option>
              </select>
            )}
          </>
        )}
        <button type="button" style={PLOT_BTN} onClick={onResetZoom} title={resetTitle}>
          Réinitialiser le zoom
        </button>
        {onExportCsv &&
          (onExportRawCsv ? (
            <span ref={csvMenuRef} style={{ position: "relative", display: "inline-flex" }}>
              <button
                type="button"
                style={{
                  ...PLOT_BTN,
                  borderTopRightRadius: 0,
                  borderBottomRightRadius: 0,
                  opacity: exportCsvDisabled ? 0.5 : 1,
                  cursor: exportCsvDisabled ? "not-allowed" : "pointer",
                }}
                disabled={exportCsvDisabled}
                onClick={() => {
                  setCsvMenuOpen(false);
                  onExportCsv();
                }}
                title={
                  exportCsvDisabled
                    ? "Affiche au moins une courbe pour exporter en CSV"
                    : "Exporter les courbes affichées au format CSV"
                }
              >
                Exporter CSV
              </button>
              <button
                type="button"
                aria-label="Options d'export CSV"
                aria-haspopup="menu"
                aria-expanded={csvMenuOpen}
                style={{
                  ...PLOT_BTN,
                  borderLeft: 0,
                  borderTopLeftRadius: 0,
                  borderBottomLeftRadius: 0,
                  padding: "0 6px",
                }}
                onClick={() => setCsvMenuOpen((o) => !o)}
                onKeyDown={(e) => {
                  if (csvMenuOpen && e.key === "Escape") {
                    e.stopPropagation();
                    setCsvMenuOpen(false);
                  }
                }}
                title="Choisir entre courbes affichées et toutes les valeurs brutes"
              >
                ▾
              </button>
              {csvMenuOpen && (
                <div
                  role="menu"
                  aria-label="Options d'export CSV"
                  onKeyDown={onCsvMenuKeyDown}
                  onBlur={(e) => {
                    if (!csvMenuRef.current?.contains(e.relatedTarget)) {
                      setCsvMenuOpen(false);
                    }
                  }}
                  style={{
                    position: "absolute",
                    top: "calc(100% + 4px)",
                    left: 0,
                    zIndex: 20,
                    display: "flex",
                    flexDirection: "column",
                    width: 240,
                    padding: 4,
                    background: UI.surface,
                    border: `1px solid ${UI.border}`,
                    borderRadius: 6,
                    boxShadow: `0 4px 12px ${UI.shadow}`,
                  }}
                >
                  <CsvExportMenuItem
                    buttonRef={(el) => {
                      csvMenuItemsRef.current[0] = el;
                    }}
                    label="Courbes affichées"
                    description="Traces cochées dans la légende"
                    disabled={exportCsvDisabled}
                    onClick={() => {
                      setCsvMenuOpen(false);
                      onExportCsv();
                    }}
                  />
                  <CsvExportMenuItem
                    buttonRef={(el) => {
                      csvMenuItemsRef.current[1] = el;
                    }}
                    label="Toutes les valeurs brutes"
                    description={rawExportHint}
                    disabled={exportRawCsvDisabled}
                    onClick={() => {
                      setCsvMenuOpen(false);
                      onExportRawCsv();
                    }}
                  />
                </div>
              )}
            </span>
          ) : (
            <button
              type="button"
              style={{
                ...PLOT_BTN,
                opacity: exportCsvDisabled ? 0.5 : 1,
                cursor: exportCsvDisabled ? "not-allowed" : "pointer",
              }}
              disabled={exportCsvDisabled}
              onClick={onExportCsv}
              title={
                exportCsvDisabled
                  ? "Affiche au moins une courbe pour exporter en CSV"
                  : "Exporter les courbes affichées au format CSV"
              }
            >
              Exporter CSV
            </button>
          ))}
        {extraControls}
        <button
          type="button"
          style={{ ...PLOT_BTN, marginLeft: "auto" }}
          aria-pressed={showCursors}
          onClick={onToggleCursors}
        >
          {showCursors ? "Masquer les curseurs" : "Afficher les curseurs"}
        </button>
        {exportControls}
      </div>
      {showCursors && cursorJump?.error && (
        <div
          role="alert"
          style={{
            padding: "4px 8px",
            borderRadius: 4,
            border: `1px solid ${UI.error}`,
            background: UI.errorBackground,
            color: UI.error,
            fontSize: 12,
          }}
        >
          {cursorJump.error}
        </div>
      )}
    </div>
  );
}

/** Cursor readout table for single-plot analyses (`.tran`, `.dc`). */
export function CursorReadoutTable({
  xLabel,
  xUnit,
  readout,
}: {
  xLabel: string;
  xUnit: string;
  readout: CursorReadout;
}) {
  return (
    <div style={{ overflowX: "auto" }}>
      <table
        aria-label="Mesures des curseurs"
        style={{
          width: "100%",
          borderCollapse: "collapse",
          fontSize: 12,
          background: UI.panel,
          border: `1px solid ${UI.border}`,
          borderRadius: 6,
        }}
      >
        <thead>
          <tr style={{ color: UI.muted }}>
            <th style={{ ...PLOT_TABLE_CELL, textAlign: "left" }}>Signal</th>
            <th style={{ ...PLOT_TABLE_CELL, color: CURSOR_COLORS.c1 }}>Curseur 1</th>
            <th style={{ ...PLOT_TABLE_CELL, color: CURSOR_COLORS.c2 }}>Curseur 2</th>
            <th style={PLOT_TABLE_CELL}>Écart (Δ)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style={{ ...PLOT_TABLE_CELL, textAlign: "left", fontWeight: 600 }}>{xLabel}</td>
            <td style={PLOT_TABLE_CELL}>{formatSI(readout.x1, xUnit)}</td>
            <td style={PLOT_TABLE_CELL}>{formatSI(readout.x2, xUnit)}</td>
            <td style={PLOT_TABLE_CELL}>
              {formatSignedSI(readout.dx, xUnit)}
              {readout.freqHz !== null ? ` (${formatSI(readout.freqHz, "Hz")})` : ""}
            </td>
          </tr>
          {readout.traces.map((t) => (
            <tr key={t.name}>
              <td style={{ ...PLOT_TABLE_CELL, textAlign: "left" }}>
                <span
                  style={{
                    display: "inline-block",
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    background: t.color,
                    marginRight: 6,
                  }}
                />
                {t.name}
              </td>
              <td style={PLOT_TABLE_CELL}>{t.v1 !== null ? formatSI(t.v1, t.unit) : "—"}</td>
              <td style={PLOT_TABLE_CELL}>{t.v2 !== null ? formatSI(t.v2, t.unit) : "—"}</td>
              <td style={PLOT_TABLE_CELL}>
                {t.delta !== null ? formatSignedSI(t.delta, t.unit) : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function MeasurementsTable({
  measurements,
  showRiseTime,
  scope,
  canUseCursors,
  onScopeChange,
}: {
  measurements: readonly TraceMeasurement[];
  showRiseTime: boolean;
  scope: "all" | "cursors";
  canUseCursors: boolean;
  onScopeChange: (scope: "all" | "cursors") => void;
}) {
  if (measurements.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          fontSize: 12,
        }}
      >
        <span style={{ fontWeight: 600, color: UI.muted }}>Mesures</span>
        <div role="group" aria-label="Plage de mesure" style={{ display: "inline-flex", gap: 4 }}>
          <button
            type="button"
            style={scope === "all" ? PLOT_ACTIVE_BTN : PLOT_BTN}
            aria-pressed={scope === "all"}
            onClick={() => onScopeChange("all")}
          >
            Toute la courbe
          </button>
          <button
            type="button"
            style={{
              ...(scope === "cursors" ? PLOT_ACTIVE_BTN : PLOT_BTN),
              opacity: canUseCursors ? 1 : 0.5,
              cursor: canUseCursors ? "pointer" : "not-allowed",
            }}
            aria-pressed={scope === "cursors"}
            disabled={!canUseCursors}
            onClick={() => onScopeChange("cursors")}
            title={
              canUseCursors
                ? "Calculer les mesures entre les curseurs C1 et C2"
                : "Affiche et sépare C1 et C2 pour mesurer entre les curseurs"
            }
          >
            Entre C1 et C2
          </button>
        </div>
      </div>
      <div style={{ overflowX: "auto" }}>
        <table
          aria-label="Mesures sur les courbes"
          style={{
            width: "100%",
            borderCollapse: "collapse",
            fontSize: 12,
            background: UI.panel,
            border: `1px solid ${UI.border}`,
            borderRadius: 6,
          }}
        >
          <thead>
            <tr style={{ color: UI.muted }}>
              <th style={{ ...PLOT_TABLE_CELL, textAlign: "left" }}>Signal</th>
              <th style={PLOT_TABLE_CELL}>Crête</th>
              <th style={PLOT_TABLE_CELL}>Crête-à-crête</th>
              <th style={PLOT_TABLE_CELL}>Moyenne</th>
              {showRiseTime && <th style={PLOT_TABLE_CELL}>Montée (10–90 %)</th>}
            </tr>
          </thead>
          <tbody>
            {measurements.map((m) => (
              <tr key={m.name}>
                <td style={{ ...PLOT_TABLE_CELL, textAlign: "left" }}>
                  <span
                    style={{
                      display: "inline-block",
                      width: 8,
                      height: 8,
                      borderRadius: "50%",
                      background: m.color,
                      marginRight: 6,
                    }}
                  />
                  {m.name}
                </td>
                <td
                  style={PLOT_TABLE_CELL}
                  title={
                    m.min !== null && m.max !== null
                      ? `Min : ${formatSI(m.min, m.unit)} — Max : ${formatSI(m.max, m.unit)}`
                      : undefined
                  }
                >
                  {m.peak !== null ? formatSI(m.peak, m.unit) : "—"}
                </td>
                <td style={PLOT_TABLE_CELL}>
                  {m.peakToPeak !== null ? formatSI(m.peakToPeak, m.unit) : "—"}
                </td>
                <td style={PLOT_TABLE_CELL}>{m.mean !== null ? formatSI(m.mean, m.unit) : "—"}</td>
                {showRiseTime && (
                  <td style={PLOT_TABLE_CELL}>
                    {m.riseTime !== null ? formatSI(m.riseTime, "s") : "—"}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Draw both vertical cursor lines (`C1`, `C2`), sample dots, and badge labels onto uPlot's canvas.
 */
function drawCursors(
  u: uPlot,
  pxRatio: number,
  plotData: TranPlotData,
  c1X: number,
  c2X: number,
  visibleNames: ReadonlySet<string>,
) {
  const { ctx, bbox } = u;

  const drawOne = (xVal: number, color: string, label: string) => {
    if (!Number.isFinite(xVal)) return;
    const xPos = u.valToPos(xVal, "x", true);
    if (xPos < bbox.left || xPos > bbox.left + bbox.width) return;

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, Math.round(1.5 * pxRatio));
    ctx.setLineDash([4 * pxRatio, 3 * pxRatio]);
    ctx.beginPath();
    ctx.moveTo(xPos, bbox.top);
    ctx.lineTo(xPos, bbox.top + bbox.height);
    ctx.stroke();
    ctx.setLineDash([]);

    const fontSize = Math.round(11 * pxRatio);
    ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
    const padX = 4 * pxRatio;
    const tagW = ctx.measureText(label).width + padX * 2;
    const tagH = Math.round(16 * pxRatio);
    const tagX = Math.min(Math.max(xPos - tagW / 2, bbox.left), bbox.left + bbox.width - tagW);
    const tagY = bbox.top + 2 * pxRatio;
    ctx.fillStyle = color;
    ctx.fillRect(tagX, tagY, tagW, tagH);
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label, tagX + padX, tagY + tagH / 2);

    for (const s of plotData.series) {
      if (!visibleNames.has(s.name)) continue;
      const yArr = plotData.data[s.seriesIndex];
      const yVal = yArr ? interpolateAt(plotData.xValues, yArr, xVal, plotData.xLog) : null;
      if (yVal === null || !Number.isFinite(yVal)) continue;
      const yPos = u.valToPos(yVal, s.unit, true);
      if (yPos < bbox.top || yPos > bbox.top + bbox.height) continue;
      ctx.beginPath();
      ctx.arc(xPos, yPos, 3.5 * pxRatio, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.lineWidth = 2 * pxRatio;
      ctx.strokeStyle = s.color;
      ctx.stroke();
    }
    ctx.restore();
  };

  drawOne(c1X, CURSOR_COLORS.c1, "C1");
  drawOne(c2X, CURSOR_COLORS.c2, "C2");
}

interface ChartViewState {
  min: number;
  max: number;
  width: number;
  isDecimated: boolean;
  startIdx: number;
  endIdx: number;
  totalPoints: number;
}

const RESIZE_DECIMATE_THRESHOLD_PX = 32;

function decimateForChart(
  pd: TranPlotData,
  min: number,
  max: number,
  widthPx: number,
): DecimatedPlotView {
  const yArrays: ArrayLike<number | null | undefined>[] = [];
  for (let i = 1; i < pd.data.length; i++) {
    yArrays.push(pd.data[i]!);
  }
  return decimatePlotDataForView({
    xValues: pd.xValues,
    yArrays,
    xMin: min,
    xMax: max,
    widthPx,
    xLog: pd.xLog,
  });
}

function viewCoversRange(
  prev: ChartViewState | null,
  pd: TranPlotData,
  min: number,
  max: number,
  width: number,
): boolean {
  const n = pd.xValues.length;
  if (!prev || prev.totalPoints !== n) return false;
  if (!prev.isDecimated) {
    if (prev.startIdx === 0 && prev.endIdx === n - 1) return true;
    const loCovered = prev.startIdx === 0 || (pd.xValues[prev.startIdx] ?? -Infinity) <= min;
    const hiCovered = prev.endIdx === n - 1 || (pd.xValues[prev.endIdx] ?? Infinity) >= max;
    return loCovered && hiCovered;
  }
  return (
    prev.min === min &&
    prev.max === max &&
    Math.abs(prev.width - width) < RESIZE_DECIMATE_THRESHOLD_PX
  );
}

interface TranChartProps {
  plotData: TranPlotData;
  visibleNames: ReadonlySet<string>;
  height?: number;
  showControls?: boolean;
  showReadout?: boolean;
  xRange?: XRange | null;
  onXRangeChange?: (range: XRange) => void;
  onExportRawCsv?: () => void;
  rawExportHint?: string;
  controlledCursors?: {
    showCursors: boolean;
    mode: InteractionMode;
    c1X: number;
    c2X: number;
    onCursorChange: (which: "c1" | "c2", x: number) => void;
  };
}

/**
 * Interactive waveform viewer powered by uPlot with mouse zoom and dual cursors.
 * Supports `.tran`, `.dc`, and single Bode panes (with optional linked zoom and cursors).
 */
export function TranChart({
  plotData,
  visibleNames,
  height = 240,
  showControls = true,
  showReadout = true,
  xRange = null,
  onXRangeChange,
  onExportRawCsv,
  rawExportHint,
  controlledCursors,
}: TranChartProps) {
  const defaultHeight = clampChartHeight(height);
  // `height` is read as the initial height on mount only; prop updates are not
  // mirrored into state so a user-dragged height is preserved across re-renders.
  const [chartHeight, setChartHeight] = useState<number>(defaultHeight);
  const chartHeightRef = useRef(chartHeight);
  useEffect(() => {
    chartHeightRef.current = chartHeight;
  }, [chartHeight]);

  const [boxRef, boxSize] = useElementSize<HTMLDivElement>();
  const chartHostRef = useRef<HTMLDivElement>(null);
  const uplotRef = useRef<uPlot | null>(null);
  const lastSizeRef = useRef<{ width: number; height: number } | null>(null);
  const lastViewRef = useRef<ChartViewState | null>(null);
  const syncingScaleRef = useRef(false);
  const theme = useThemeStore((s) => s.theme);

  const [hoveredHandle, setHoveredHandle] = useState(false);
  const [draggingHandle, setDraggingHandle] = useState(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanupRef.current?.(), []);

  const pointCount = plotData.xValues.length;
  const defaultC1Idx = Math.floor(pointCount * 0.2);
  const defaultC2Idx = Math.max(defaultC1Idx, Math.floor(pointCount * 0.75));
  const defaultC1X = plotData.xValues[defaultC1Idx] ?? plotData.xMin;
  const defaultC2X = plotData.xValues[defaultC2Idx] ?? plotData.xMax;

  const [localShowCursors, setLocalShowCursors] = useState(true);
  const [localMode, setLocalMode] = useState<InteractionMode>("zoom");
  const [localC1X, setLocalC1X] = useState(defaultC1X);
  const [localC2X, setLocalC2X] = useState(defaultC2X);
  const [measureScope, setMeasureScope] = useState<"all" | "cursors">("all");

  const showCursors = controlledCursors ? controlledCursors.showCursors : localShowCursors;
  const mode = controlledCursors ? controlledCursors.mode : localMode;
  const rawC1X = controlledCursors ? controlledCursors.c1X : localC1X;
  const rawC2X = controlledCursors ? controlledCursors.c2X : localC2X;
  const c1X = rawC1X >= plotData.xMin && rawC1X <= plotData.xMax ? rawC1X : defaultC1X;
  const c2X = rawC2X >= plotData.xMin && rawC2X <= plotData.xMax ? rawC2X : defaultC2X;

  const handleLocalCursorMove = useCallback((which: "c1" | "c2", x: number) => {
    if (which === "c1") setLocalC1X(x);
    else setLocalC2X(x);
  }, []);

  const targetSeries = useMemo<CursorTargetSeries[]>(
    () =>
      plotData.series
        .filter((s) => visibleNames.has(s.name))
        .flatMap((s) => {
          const yValues = plotData.data[s.seriesIndex];
          return yValues
            ? [
                {
                  name: s.name,
                  unit: s.unit,
                  xValues: plotData.xValues,
                  yValues,
                  xLog: plotData.xLog,
                },
              ]
            : [];
        }),
    [plotData, visibleNames],
  );
  const availableYUnits = useMemo<PlotUnit[]>(() => {
    const units: PlotUnit[] = [];
    if (plotData.leftAxis) units.push(plotData.leftAxis.scale);
    if (plotData.rightAxis) units.push(plotData.rightAxis.scale);
    return units;
  }, [plotData.leftAxis, plotData.rightAxis]);
  const placeholder =
    plotData.xUnit === "s" ? "5ms ou 5V" : plotData.xUnit === "A" ? "5mA ou 2,5V" : "2,5V ou 5mA";
  const cursorNav = useCursorNavigation({
    xUnit: plotData.xUnit,
    xMin: plotData.xMin,
    xMax: plotData.xMax,
    c1X,
    c2X,
    onMoveCursor: controlledCursors?.onCursorChange ?? handleLocalCursorMove,
    targetSeries,
    availableYUnits,
    placeholder,
  });

  const leftScale = plotData.leftAxis?.scale;
  const rightScale = plotData.rightAxis?.scale;

  const hasVisibleLeft = useMemo(
    () =>
      leftScale !== undefined &&
      plotData.series.some((s) => s.unit === leftScale && visibleNames.has(s.name)),
    [plotData.series, visibleNames, leftScale],
  );
  const hasVisibleRight = useMemo(
    () =>
      rightScale !== undefined &&
      plotData.series.some((s) => s.unit === rightScale && visibleNames.has(s.name)),
    [plotData.series, visibleNames, rightScale],
  );
  const ungraduated = useMemo(
    () => ungraduatedSeries(plotData, visibleNames),
    [plotData, visibleNames],
  );

  // Keep latest interaction state in refs so uPlot hooks/listeners never go stale.
  const stateRef = useRef({
    plotData,
    visibleNames,
    showCursors,
    mode,
    c1X,
    c2X,
  });
  const callbacksRef = useRef({
    onXRangeChange,
    onCursorChange: controlledCursors?.onCursorChange,
    clearError: cursorNav.clearError,
  });
  const xRangeRef = useRef(xRange);
  useEffect(() => {
    stateRef.current = { plotData, visibleNames, showCursors, mode, c1X, c2X };
    callbacksRef.current = {
      onXRangeChange,
      onCursorChange: controlledCursors?.onCursorChange,
      clearError: cursorNav.clearError,
    };
    xRangeRef.current = xRange;
  });

  const applyViewToInstance = useCallback(
    (
      instance: uPlot,
      pd: TranPlotData,
      min: number,
      max: number,
      width: number,
      options: { updateScale: boolean; notifyParent: boolean },
    ) => {
      if (!viewCoversRange(lastViewRef.current, pd, min, max, width)) {
        const view = decimateForChart(pd, min, max, width);
        lastViewRef.current = {
          min,
          max,
          width,
          isDecimated: view.isDecimated,
          startIdx: view.startIdx,
          endIdx: view.endIdx,
          totalPoints: pd.xValues.length,
        };
        if (typeof instance.setData === "function") {
          if (typeof instance.batch === "function") {
            const prevSync = syncingScaleRef.current;
            syncingScaleRef.current = !options.notifyParent;
            try {
              instance.batch(() => {
                instance.setData(view.data, false);
                instance.setScale("x", { min, max });
              });
            } finally {
              syncingScaleRef.current = prevSync;
            }
            return;
          }
          instance.setData(view.data, false);
        }
      }
      if (options.updateScale) {
        const prevSync = syncingScaleRef.current;
        syncingScaleRef.current = !options.notifyParent;
        try {
          instance.setScale("x", { min, max });
        } finally {
          syncingScaleRef.current = prevSync;
        }
      }
    },
    [],
  );

  useEffect(() => {
    const host = chartHostRef.current;
    if (!host) return;

    let cancelled = false;
    let pendingDecimate = false;
    let teardown: (() => void) | undefined;

    import("uplot").then(({ default: UPlot }) => {
      if (cancelled) return;

      const palette = PALETTES[theme];
      const width = Math.max(260, Math.floor(boxSize.width || host.clientWidth || 480));
      const initialHeight = chartHeightRef.current;

      const scales: Record<string, uPlot.Scale> = {
        x: plotData.xLog ? { time: false, distr: 3, log: 10 } : { time: false },
      };
      if (plotData.leftAxis) scales[plotData.leftAxis.scale] = { auto: true };
      if (plotData.rightAxis) scales[plotData.rightAxis.scale] = { auto: true };
      for (const s of plotData.series) {
        if (!scales[s.unit]) scales[s.unit] = { auto: true };
      }

      const makeYAxis = (
        meta: NonNullable<TranPlotData["leftAxis"]>,
        side: number,
        show: boolean,
        showGrid: boolean,
      ): uPlot.Axis => ({
        scale: meta.scale,
        side,
        show,
        label: meta.label,
        labelSize: 18,
        size: 62,
        font: "11px system-ui, sans-serif",
        labelFont: "600 11px system-ui, sans-serif",
        stroke: palette.text,
        grid: { show: showGrid, stroke: palette.border, width: 1 },
        ticks: { stroke: palette.inputBorder, width: 1 },
        values: (_u, splits) => splits.map((v) => formatAxisTick(v, meta.scale)),
      });

      // uPlot Axis.Side values (avoid ambient const enum under verbatimModuleSyntax): 1=Right, 2=Bottom, 3=Left.
      const axes: uPlot.Axis[] = [
        {
          scale: "x",
          side: 2,
          label: plotData.xLabel,
          labelSize: 18,
          size: 28,
          font: "11px system-ui, sans-serif",
          labelFont: "600 11px system-ui, sans-serif",
          stroke: palette.text,
          grid: { stroke: palette.border, width: 1 },
          ticks: { stroke: palette.inputBorder, width: 1 },
          values: (_u, splits) => splits.map((v) => formatAxisTick(v, plotData.xUnit)),
        },
      ];
      if (plotData.leftAxis) {
        axes.push(makeYAxis(plotData.leftAxis, 3, hasVisibleLeft, true));
      }
      if (plotData.rightAxis) {
        axes.push(
          makeYAxis(
            plotData.rightAxis,
            plotData.leftAxis ? 1 : 3,
            hasVisibleRight,
            !plotData.leftAxis,
          ),
        );
      }

      const opts: uPlot.Options = {
        width,
        height: initialHeight,
        legend: { show: false },
        padding: [10, 12, 0, 4],
        cursor: {
          x: true,
          y: false,
          drag: { setScale: true, x: true, y: false, dist: 6 },
        },
        scales,
        axes,
        series: [
          {},
          ...plotData.series.map((s) => ({
            label: s.name,
            scale: s.unit,
            stroke: s.color,
            width: 2,
            show: stateRef.current.visibleNames.has(s.name),
            points: { show: false },
          })),
        ],
        hooks: {
          setScale: [
            (u, scaleKey) => {
              if (scaleKey !== "x" || syncingScaleRef.current) return;
              const min = u.scales.x?.min;
              const max = u.scales.x?.max;
              if (min === undefined || max === undefined) return;
              callbacksRef.current.onXRangeChange?.({ min, max });
              const st = stateRef.current;
              const curWidth = lastSizeRef.current?.width ?? width;
              if (
                !pendingDecimate &&
                !viewCoversRange(lastViewRef.current, st.plotData, min, max, curWidth)
              ) {
                pendingDecimate = true;
                queueMicrotask(() => {
                  pendingDecimate = false;
                  if (cancelled || uplotRef.current !== u) return;
                  const sMin = u.scales.x?.min;
                  const sMax = u.scales.x?.max;
                  if (sMin === undefined || sMax === undefined) return;
                  const w = lastSizeRef.current?.width ?? curWidth;
                  applyViewToInstance(u, stateRef.current.plotData, sMin, sMax, w, {
                    updateScale: true,
                    notifyParent: false,
                  });
                });
              }
            },
          ],
          draw: [
            (u) => {
              const st = stateRef.current;
              if (!st.showCursors) return;
              drawCursors(u, UPlot.pxRatio, st.plotData, st.c1X, st.c2X, st.visibleNames);
            },
          ],
        },
      };

      const initialRange = xRangeRef.current;
      const initMin = initialRange?.min ?? plotData.xMin;
      const initMax = initialRange?.max ?? plotData.xMax;
      const initialView = decimateForChart(plotData, initMin, initMax, width);
      lastViewRef.current = {
        min: initMin,
        max: initMax,
        width,
        isDecimated: initialView.isDecimated,
        startIdx: initialView.startIdx,
        endIdx: initialView.endIdx,
        totalPoints: plotData.xValues.length,
      };

      const instance = new UPlot(opts, initialView.data, host);
      uplotRef.current = instance;
      lastSizeRef.current = { width, height: initialHeight };

      if (initialRange) {
        syncingScaleRef.current = true;
        try {
          instance.setScale("x", initialRange);
        } finally {
          syncingScaleRef.current = false;
        }
      }

      const over = instance.over;
      let draggingCursor: "c1" | "c2" | null = null;

      const snappedXFromClientX = (clientX: number): number => {
        const rect = over.getBoundingClientRect();
        const left = Math.min(Math.max(0, clientX - rect.left), rect.width);
        const xVal = instance.posToVal(left, "x");
        const st = stateRef.current;
        const idx = nearestIndex(st.plotData.xValues, xVal, st.plotData.xLog);
        return (
          st.plotData.xValues[idx] ?? Math.min(Math.max(xVal, st.plotData.xMin), st.plotData.xMax)
        );
      };

      const setCursorX = (which: "c1" | "c2", x: number) => {
        callbacksRef.current.clearError();
        if (callbacksRef.current.onCursorChange) {
          callbacksRef.current.onCursorChange(which, x);
        } else if (which === "c1") {
          setLocalC1X(x);
        } else {
          setLocalC2X(x);
        }
      };

      const onMouseDown = (e: MouseEvent) => {
        if (e.button !== 0) return;
        const st = stateRef.current;
        const rect = over.getBoundingClientRect();
        const leftCss = e.clientX - rect.left;

        if (st.showCursors && (st.mode === "c1" || st.mode === "c2")) {
          draggingCursor = st.mode;
          setCursorX(st.mode, snappedXFromClientX(e.clientX));
          // Stop immediate propagation so uPlot's own mousedown listener on `over` does not start a drag-zoom.
          e.stopImmediatePropagation();
          e.preventDefault();
          return;
        }

        if (st.showCursors) {
          const x1 = st.c1X;
          const x2 = st.c2X;
          const d1 = Number.isFinite(x1)
            ? Math.abs(leftCss - instance.valToPos(x1, "x"))
            : Infinity;
          const d2 = Number.isFinite(x2)
            ? Math.abs(leftCss - instance.valToPos(x2, "x"))
            : Infinity;
          const hitThresholdPx = 8;
          if (Math.min(d1, d2) <= hitThresholdPx) {
            draggingCursor = d1 <= d2 ? "c1" : "c2";
            e.stopImmediatePropagation();
            e.preventDefault();
          }
        }
      };

      const onMouseMove = (e: MouseEvent) => {
        if (!draggingCursor) return;
        setCursorX(draggingCursor, snappedXFromClientX(e.clientX));
      };

      const onMouseUp = () => {
        draggingCursor = null;
      };

      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const curMin = instance.scales.x?.min;
        const curMax = instance.scales.x?.max;
        if (curMin === undefined || curMax === undefined) return;
        const rect = over.getBoundingClientRect();
        const leftCss = Math.min(Math.max(0, e.clientX - rect.left), rect.width);
        const anchorX = instance.posToVal(leftCss, "x");
        const factor = e.deltaY < 0 ? 0.8 : 1.25;
        const st = stateRef.current;
        const next = computeZoomBounds(
          curMin,
          curMax,
          st.plotData.xMin,
          st.plotData.xMax,
          anchorX,
          factor,
          st.plotData.xLog,
        );
        if (next.min === curMin && next.max === curMax) return;
        const curWidth = lastSizeRef.current?.width ?? width;
        applyViewToInstance(instance, st.plotData, next.min, next.max, curWidth, {
          updateScale: true,
          notifyParent: true,
        });
      };

      const onDblClick = () => {
        const st = stateRef.current;
        const curWidth = lastSizeRef.current?.width ?? width;
        applyViewToInstance(instance, st.plotData, st.plotData.xMin, st.plotData.xMax, curWidth, {
          updateScale: true,
          notifyParent: true,
        });
      };

      over.addEventListener("mousedown", onMouseDown, true);
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
      over.addEventListener("wheel", onWheel, { passive: false });
      over.addEventListener("dblclick", onDblClick);

      teardown = () => {
        over.removeEventListener("mousedown", onMouseDown, true);
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
        over.removeEventListener("wheel", onWheel);
        over.removeEventListener("dblclick", onDblClick);
        instance.destroy();
        uplotRef.current = null;
        lastSizeRef.current = null;
        lastViewRef.current = null;
      };
    });

    return () => {
      cancelled = true;
      teardown?.();
    };
    // Rebuild uPlot only when dataset or theme changes so resizing and toggling traces preserve zoom.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plotData, theme]);

  // Synchronize external X zoom (used to link Bode Gain and Phase charts).
  useEffect(() => {
    const instance = uplotRef.current;
    if (!instance || !xRange) return;
    const curMin = instance.scales.x?.min;
    const curMax = instance.scales.x?.max;
    if (curMin === xRange.min && curMax === xRange.max) return;
    const width =
      lastSizeRef.current?.width ??
      Math.max(260, Math.floor(chartHostRef.current?.clientWidth || 480));
    applyViewToInstance(instance, stateRef.current.plotData, xRange.min, xRange.max, width, {
      updateScale: true,
      notifyParent: false,
    });
  }, [xRange, applyViewToInstance]);

  // Resize existing uPlot instance smoothly without losing zoom state or cursors.
  useEffect(() => {
    const instance = uplotRef.current;
    if (!instance) return;
    const width = Math.max(
      260,
      Math.floor(boxSize.width || chartHostRef.current?.clientWidth || 480),
    );
    if (
      lastSizeRef.current &&
      lastSizeRef.current.width === width &&
      lastSizeRef.current.height === chartHeight
    ) {
      return;
    }
    lastSizeRef.current = { width, height: chartHeight };
    instance.setSize({ width, height: chartHeight });
    const pd = stateRef.current.plotData;
    const curMin = instance.scales.x?.min ?? pd.xMin;
    const curMax = instance.scales.x?.max ?? pd.xMax;
    if (!viewCoversRange(lastViewRef.current, pd, curMin, curMax, width)) {
      applyViewToInstance(instance, pd, curMin, curMax, width, {
        updateScale: true,
        notifyParent: false,
      });
    }
  }, [boxSize.width, chartHeight, applyViewToInstance]);

  // Toggle individual series and Y-axis visibility, and redraw cursors without losing zoom.
  useEffect(() => {
    const instance = uplotRef.current;
    if (!instance) return;
    if (plotData.leftAxis && instance.axes[1]) {
      instance.axes[1].show = hasVisibleLeft;
    }
    if (plotData.rightAxis) {
      const rightAxisIdx = plotData.leftAxis ? 2 : 1;
      if (instance.axes[rightAxisIdx]) {
        instance.axes[rightAxisIdx].show = hasVisibleRight;
      }
    }
    for (const s of plotData.series) {
      instance.setSeries(s.seriesIndex, { show: visibleNames.has(s.name) }, false);
    }
    instance.redraw(false, true);
  }, [plotData, visibleNames, hasVisibleLeft, hasVisibleRight, showCursors, c1X, c2X]);

  const readout = useMemo(
    () => computeCursorReadout(plotData, c1X, c2X, visibleNames),
    [plotData, c1X, c2X, visibleNames],
  );
  const canUseCursors = showCursors && c1X !== c2X;
  const effectiveMeasureScope = canUseCursors ? measureScope : "all";
  const measureRange = useMemo<MeasurementRange | undefined>(
    () => (effectiveMeasureScope === "cursors" ? { startX: c1X, endX: c2X } : undefined),
    [effectiveMeasureScope, c1X, c2X],
  );
  const measurements = useMemo(
    () => computeTraceMeasurements(plotData, visibleNames, measureRange),
    [plotData, visibleNames, measureRange],
  );

  const resetZoom = () => {
    const instance = uplotRef.current;
    if (!instance) return;
    const curWidth =
      lastSizeRef.current?.width ??
      Math.max(260, Math.floor(chartHostRef.current?.clientWidth || 480));
    applyViewToInstance(instance, plotData, plotData.xMin, plotData.xMax, curWidth, {
      updateScale: true,
      notifyParent: true,
    });
  };

  const getExportCharts = (): readonly ExportChartSpec[] => {
    const st = stateRef.current;
    const scaleX = uplotRef.current?.scales.x;
    const currentRange =
      scaleX &&
      typeof scaleX.min === "number" &&
      typeof scaleX.max === "number" &&
      scaleX.max > scaleX.min
        ? { min: scaleX.min, max: scaleX.max }
        : { min: st.plotData.xMin, max: st.plotData.xMax };
    return [
      {
        id: "main",
        plotData: st.plotData,
        visibleNames: st.visibleNames,
        xRange: currentRange,
        showCursors: st.showCursors,
        c1X: st.c1X,
        c2X: st.c2X,
      },
    ];
  };

  const startResizeDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Synthetic pointer events in tests may not map to an active pointer id.
    }
    const startY = e.clientY;
    const startHeight = chartHeight;
    setDraggingHandle(true);

    const onMove = (moveEvent: PointerEvent) => {
      setChartHeight(clampChartHeight(startHeight + (moveEvent.clientY - startY)));
    };
    const endDrag = () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      setDraggingHandle(false);
    };

    dragCleanupRef.current?.();
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    dragCleanupRef.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
    };
  };

  const onHandleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const delta = e.key === "ArrowDown" ? KEY_HEIGHT_STEP : -KEY_HEIGHT_STEP;
    setChartHeight((prev) => clampChartHeight(prev + delta));
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {showControls && (
        <PlotToolbar
          mode={mode}
          showCursors={showCursors}
          onModeChange={setLocalMode}
          onResetZoom={resetZoom}
          exportCsvDisabled={!plotData.series.some((s) => visibleNames.has(s.name))}
          onExportCsv={() =>
            void saveCsvFile(buildPlotCsv(plotData, visibleNames), "psice-courbes.csv")
          }
          onExportRawCsv={onExportRawCsv}
          exportRawCsvDisabled={plotData.series.length === 0 || plotData.xValues.length === 0}
          rawExportHint={rawExportHint}
          onToggleCursors={() =>
            setLocalShowCursors((prev) => {
              if (prev) {
                setLocalMode("zoom");
                cursorNav.clearError();
              }
              return !prev;
            })
          }
          cursorJump={cursorNav.controls}
          exportControls={<PlotExportButton getCharts={getExportCharts} filenameBase="courbes" />}
        />
      )}

      <div>
        <div
          ref={boxRef}
          style={{
            width: "100%",
            minHeight: chartHeight,
            borderWidth: "1px 1px 0 1px",
            borderStyle: "solid",
            borderColor: UI.border,
            borderRadius: "6px 6px 0 0",
            background: UI.surface,
            overflow: "hidden",
          }}
        >
          <div ref={chartHostRef} />
        </div>
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Redimensionner la hauteur du graphique"
          aria-valuemin={MIN_CHART_HEIGHT}
          aria-valuemax={MAX_CHART_HEIGHT}
          aria-valuenow={chartHeight}
          tabIndex={0}
          title="Glisser pour ajuster la hauteur · Double-clic : hauteur par défaut"
          onPointerDown={startResizeDrag}
          onDoubleClick={() => setChartHeight(defaultHeight)}
          onKeyDown={onHandleKeyDown}
          onPointerEnter={() => setHoveredHandle(true)}
          onPointerLeave={() => setHoveredHandle(false)}
          style={{
            height: 12,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "ns-resize",
            touchAction: "none",
            userSelect: "none",
            borderWidth: 1,
            borderStyle: "solid",
            borderColor: draggingHandle
              ? UI.splitterHover
              : hoveredHandle
                ? UI.activeBorder
                : UI.border,
            borderRadius: "0 0 6px 6px",
            background: draggingHandle ? UI.activeBackground : hoveredHandle ? UI.handle : UI.panel,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 36,
              height: 3,
              borderRadius: 999,
              background: draggingHandle || hoveredHandle ? UI.splitterHover : UI.faint,
            }}
          />
        </div>
      </div>

      {ungraduated.length > 0 && (
        <div
          role="status"
          style={{
            padding: "4px 8px",
            borderRadius: 4,
            borderWidth: 1,
            borderStyle: "solid",
            borderColor: UI.warning,
            background: UI.warningBackground,
            color: UI.warning,
            fontSize: 12,
          }}
        >
          <strong>Sans axe gradué :</strong>{" "}
          {ungraduated.map((s) => (s.unit ? `${s.name} (${s.unit})` : s.name)).join(", ")} —
          déplacez sur un autre graphique pour afficher son axe vertical.
        </div>
      )}

      {showReadout && showCursors && (
        <CursorReadoutTable xLabel={plotData.xLabel} xUnit={plotData.xUnit} readout={readout} />
      )}

      {showReadout && (
        <MeasurementsTable
          measurements={measurements}
          showRiseTime={plotData.xUnit === "s"}
          scope={effectiveMeasureScope}
          canUseCursors={canUseCursors}
          onScopeChange={setMeasureScope}
        />
      )}
    </div>
  );
}
