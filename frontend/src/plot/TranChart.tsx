import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import "./plot.css";

import { useLocale, useT, type MessageKey } from "../i18n";
import { useElementSize } from "../layout";
import { COLORS, PALETTES, UI, useThemeStore } from "../store";
import { saveCsvFile } from "./csvExport";
import {
  CURSOR_COLORS,
  axisLabelForUnit,
  buildPlotCsv,
  computeAxisDataBounds,
  computeLogAxisSplits,
  computeLogXRange,
  computeLogYRange,
  computeTraceMeasurements,
  computeZoomBounds,
  decimatePlotDataForView,
  decimateSampledSeriesForView,
  formatSlope,
  hitTestCursors,
  hoverCursorForHit,
  isNoiseDensityUnit,
  layoutTopCursorBadges,
  maskNonPositiveY,
  nearestIndex,
  pixelToValue,
  seriesValueAt,
  valueToPixel,
  type CrossingDirection,
  type CrossingEdge,
  type CrossCursorReadout,
  type CursorDragAxis,
  type CursorHit,
  type CursorMode,
  type CursorReadout,
  type CursorScreenPosition,
  type DecimatedPlotView,
  type HorizontalCursorReadout,
  type MeasurementRange,
  type PlotUnit,
  type TraceMeasurement,
  type TranPlotData,
  ungraduatedSeries,
  wheelZoomFactor,
} from "./plotData";
import { PlotExportButton } from "./PlotExportButton";
import type { ExportChartSpec } from "./imageExport";
import {
  PLOT_ACTIVE_BTN,
  PLOT_BTN,
  PLOT_INPUT,
  PLOT_TABLE,
  PLOT_TABLE_CELL,
  PLOT_TABLE_LABEL_CELL,
} from "./plotStyles";
import { type CursorJumpControls } from "./useCursorNavigation";
import {
  usePlotCursors,
  type ControlledCursors,
  type InteractionMode,
  type YAxisCursorControls,
} from "./usePlotCursors";
import { formatAxisTick, formatSI, formatSignedSI } from "./siFormat";

export type { ControlledCursors, InteractionMode, YAxisCursorControls };

export interface XRange {
  min: number;
  max: number;
}

export interface PlotMarker {
  x: number;
  y: number;
  yAxis: PlotUnit;
  color: string;
  label?: string;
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
        // Windows high contrast replaces the background colour but draws this outline: only the
        // focused entry may have it, or the whole menu would be framed.
        outline: active ? "2px solid transparent" : "none",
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
  const t = useT();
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
      aria-label={t("plot.cursor.inputAria", { cursor: label })}
      title={t("plot.cursor.inputTitle", { cursor: label })}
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
/** Top padding (CSS px) reserving a header strip above `u.bbox.top` for cursor badges. */
export const CHART_TOP_PADDING = 24;
const KEY_HEIGHT_STEP = 16;

function clampChartHeight(height: number): number {
  if (!Number.isFinite(height)) return MIN_CHART_HEIGHT;
  return Math.min(MAX_CHART_HEIGHT, Math.max(MIN_CHART_HEIGHT, Math.round(height)));
}
const CURSOR_TABLE_STYLE: CSSProperties = { ...PLOT_TABLE, minWidth: 540 };
const CURSOR_COL_WIDTHS = ["22%", "26%", "26%", "26%"] as const;

function CursorTableCols() {
  return (
    <colgroup>
      {CURSOR_COL_WIDTHS.map((width, idx) => (
        <col key={idx} style={{ width }} />
      ))}
    </colgroup>
  );
}

const CURSOR_MODE_OPTIONS: ReadonlyArray<{
  id: CursorMode;
  label: MessageKey;
  title: MessageKey;
}> = [
  { id: "vertical", label: "plot.cursorMode.vertical", title: "plot.cursorMode.verticalTitle" },
  {
    id: "horizontal",
    label: "plot.cursorMode.horizontal",
    title: "plot.cursorMode.horizontalTitle",
  },
  { id: "cross", label: "plot.cursorMode.cross", title: "plot.cursorMode.crossTitle" },
];

function AxisSelector({
  cursorLabel,
  color,
  axis,
  options,
  onChange,
}: {
  cursorLabel: string;
  color: string;
  axis: PlotUnit;
  options: readonly PlotUnit[];
  onChange: (axis: PlotUnit) => void;
}) {
  const t = useT();
  return (
    <label style={{ display: "inline-flex", alignItems: "center", gap: 4, color: UI.muted }}>
      <span>{t("plot.cursor.axisCaption", { cursor: cursorLabel })}</span>
      <select
        aria-label={t("plot.cursor.axisAria", { cursor: cursorLabel })}
        value={axis}
        onChange={(e) => onChange(e.target.value as PlotUnit)}
        style={{ ...PLOT_INPUT, borderColor: color }}
      >
        {options.map((unit) => (
          <option key={unit} value={unit}>
            {unit || t("plot.axis.none")}
          </option>
        ))}
      </select>
    </label>
  );
}
/** Shared zoom / cursor toolbar used above single and Bode charts. */
export function PlotToolbar({
  mode,
  showCursors,
  cursorMode,
  onCursorModeChange,
  onModeChange,
  onResetZoom,
  onToggleCursors,
  onExportCsv,
  exportCsvDisabled = false,
  onExportRawCsv,
  exportRawCsvDisabled = false,
  rawExportHint,
  resetTitle,
  extraControls,
  cursorJump,
  yAxisControls,
  exportControls,
}: {
  mode: InteractionMode;
  showCursors: boolean;
  cursorMode?: CursorMode;
  onCursorModeChange?: (mode: CursorMode) => void;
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
  yAxisControls?: YAxisCursorControls;
  exportControls?: ReactNode;
}) {
  const t = useT();
  const effectiveCursorMode: CursorMode = cursorMode ?? "vertical";
  const c1Prefix = effectiveCursorMode === "horizontal" ? "H1" : "C1";
  const c2Prefix = effectiveCursorMode === "horizontal" ? "H2" : "C2";
  const showDualYSelectors =
    effectiveCursorMode !== "vertical" &&
    yAxisControls !== undefined &&
    yAxisControls.options.length > 1;

  const toggleButton = (
    <button type="button" style={PLOT_BTN} aria-pressed={showCursors} onClick={onToggleCursors}>
      {showCursors ? t("plot.toolbar.hideCursors") : t("plot.toolbar.showCursors")}
    </button>
  );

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
          title={t("plot.toolbar.zoomTitle")}
        >
          {t("plot.toolbar.zoom")}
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
              title={t("plot.toolbar.placeCursorTitle", { cursor: c1Prefix })}
            >
              {t("plot.toolbar.placeCursor", { cursor: c1Prefix })}
            </button>
            {effectiveCursorMode === "vertical" && cursorJump && (
              <CursorInputBox
                which="c1"
                color={CURSOR_COLORS.c1}
                value={cursorJump.c1Input}
                placeholder={cursorJump.placeholder}
                onChange={(v) => cursorJump.onInputChange("c1", v)}
                onSubmit={(dir) => cursorJump.onSubmit("c1", dir)}
              />
            )}
            {showDualYSelectors && (
              <AxisSelector
                cursorLabel={c1Prefix}
                color={CURSOR_COLORS.c1}
                axis={yAxisControls.c1Axis}
                options={yAxisControls.options}
                onChange={(axis) => yAxisControls.onAxisChange("c1", axis)}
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
              title={t("plot.toolbar.placeCursorTitle", { cursor: c2Prefix })}
            >
              {t("plot.toolbar.placeCursor", { cursor: c2Prefix })}
            </button>
            {effectiveCursorMode === "vertical" && cursorJump && (
              <CursorInputBox
                which="c2"
                color={CURSOR_COLORS.c2}
                value={cursorJump.c2Input}
                placeholder={cursorJump.placeholder}
                onChange={(v) => cursorJump.onInputChange("c2", v)}
                onSubmit={(dir) => cursorJump.onSubmit("c2", dir)}
              />
            )}
            {showDualYSelectors && (
              <AxisSelector
                cursorLabel={c2Prefix}
                color={CURSOR_COLORS.c2}
                axis={yAxisControls.c2Axis}
                options={yAxisControls.options}
                onChange={(axis) => yAxisControls.onAxisChange("c2", axis)}
              />
            )}
            {effectiveCursorMode === "vertical" &&
              cursorJump &&
              cursorJump.traceOptions.length > 1 && (
                <label
                  style={{ display: "inline-flex", alignItems: "center", gap: 4, color: UI.muted }}
                >
                  <span>{t("plot.toolbar.onTrace")}</span>
                  <select
                    aria-label={t("plot.toolbar.searchTraceAria")}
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
            {effectiveCursorMode === "vertical" && cursorJump && (
              <select
                aria-label={t("plot.toolbar.edgeAria")}
                value={cursorJump.edge}
                onChange={(e) => cursorJump.onEdgeChange(e.target.value as CrossingEdge)}
                title={t("plot.toolbar.edgeTitle")}
                style={PLOT_INPUT}
              >
                <option value="both">{t("plot.toolbar.edge.both")}</option>
                <option value="rising">{t("plot.toolbar.edge.rising")}</option>
                <option value="falling">{t("plot.toolbar.edge.falling")}</option>
              </select>
            )}
          </>
        )}
        <button
          type="button"
          style={PLOT_BTN}
          onClick={onResetZoom}
          title={resetTitle ?? t("plot.toolbar.resetZoomTitle")}
        >
          {t("plot.toolbar.resetZoom")}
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
                    ? t("plot.toolbar.exportCsvDisabledTitle")
                    : t("plot.toolbar.exportCsvTitle")
                }
              >
                {t("plot.toolbar.exportCsv")}
              </button>
              <button
                type="button"
                aria-label={t("plot.csv.menuAria")}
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
                title={t("plot.csv.menuTitle")}
              >
                ▾
              </button>
              {csvMenuOpen && (
                <div
                  role="menu"
                  aria-label={t("plot.csv.menuAria")}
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
                    label={t("plot.csv.shown")}
                    description={t("plot.csv.shownHelp")}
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
                    label={t("plot.csv.raw")}
                    description={rawExportHint ?? t("plot.csv.rawHint")}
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
                  ? t("plot.toolbar.exportCsvDisabledTitle")
                  : t("plot.toolbar.exportCsvTitle")
              }
            >
              {t("plot.toolbar.exportCsv")}
            </button>
          ))}
        {extraControls}
        <div
          style={{
            display: "inline-flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 6,
            marginLeft: "auto",
          }}
        >
          {cursorMode && onCursorModeChange && (
            <div
              role="group"
              aria-label={t("plot.cursorMode.aria")}
              style={{ display: "inline-flex", gap: 4 }}
            >
              {CURSOR_MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  style={cursorMode === opt.id ? PLOT_ACTIVE_BTN : PLOT_BTN}
                  aria-pressed={cursorMode === opt.id}
                  onClick={() => onCursorModeChange(opt.id)}
                  title={t(opt.title)}
                >
                  {t(opt.label)}
                </button>
              ))}
            </div>
          )}
          {toggleButton}
        </div>
        {exportControls}
      </div>
      {showCursors && effectiveCursorMode === "vertical" && cursorJump?.error && (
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

/** Cursor readout table for vertical cursors on single-plot analyses (`.tran`, `.dc`). */
export function CursorReadoutTable({
  xLabel,
  xUnit,
  readout,
}: {
  xLabel: string;
  xUnit: string;
  readout: CursorReadout;
}) {
  const t = useT();
  return (
    <div style={{ overflowX: "auto" }}>
      <table aria-label={t("plot.table.cursorsAria")} style={CURSOR_TABLE_STYLE}>
        <CursorTableCols />
        <thead>
          <tr style={{ color: UI.muted }}>
            <th style={PLOT_TABLE_LABEL_CELL}>{t("plot.table.signal")}</th>
            <th style={{ ...PLOT_TABLE_CELL, color: CURSOR_COLORS.c1 }}>
              {t("plot.table.cursor1")}
            </th>
            <th style={{ ...PLOT_TABLE_CELL, color: CURSOR_COLORS.c2 }}>
              {t("plot.table.cursor2")}
            </th>
            <th style={PLOT_TABLE_CELL}>{t("plot.table.delta")}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style={{ ...PLOT_TABLE_LABEL_CELL, fontWeight: 600 }} title={xLabel}>
              {xLabel}
            </td>
            <td style={PLOT_TABLE_CELL}>{formatSI(readout.x1, xUnit)}</td>
            <td style={PLOT_TABLE_CELL}>{formatSI(readout.x2, xUnit)}</td>
            <td style={PLOT_TABLE_CELL}>
              {formatSignedSI(readout.dx, xUnit)}
              {readout.freqHz !== null ? ` (${formatSI(readout.freqHz, "Hz")})` : ""}
            </td>
          </tr>
          {readout.traces.map((t) => (
            <tr key={t.name}>
              <td style={PLOT_TABLE_LABEL_CELL} title={t.name}>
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

/** Cursor readout table for horizontal cursors (`H1`, `H2`, and `ΔY`). */
export function HorizontalCursorReadoutTable({ readout }: { readout: HorizontalCursorReadout }) {
  const t = useT();
  const levelLabel = readout.deltaUnit
    ? axisLabelForUnit(readout.deltaUnit)
    : t("plot.table.level", { y1: readout.y1Unit, y2: readout.y2Unit });
  return (
    <div style={{ overflowX: "auto" }}>
      <table aria-label={t("plot.table.cursorsAria")} style={CURSOR_TABLE_STYLE}>
        <CursorTableCols />
        <thead>
          <tr style={{ color: UI.muted }}>
            <th style={PLOT_TABLE_LABEL_CELL}>{t("plot.table.quantity")}</th>
            <th style={{ ...PLOT_TABLE_CELL, color: CURSOR_COLORS.c1 }}>
              {`H1 (${readout.y1Unit})`}
            </th>
            <th style={{ ...PLOT_TABLE_CELL, color: CURSOR_COLORS.c2 }}>
              {`H2 (${readout.y2Unit})`}
            </th>
            <th style={PLOT_TABLE_CELL}>{t("plot.table.deltaY")}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style={{ ...PLOT_TABLE_LABEL_CELL, fontWeight: 600 }} title={levelLabel}>
              {levelLabel}
            </td>
            <td style={PLOT_TABLE_CELL}>{formatSI(readout.y1, readout.y1Unit)}</td>
            <td style={PLOT_TABLE_CELL}>{formatSI(readout.y2, readout.y2Unit)}</td>
            <td style={PLOT_TABLE_CELL}>
              {readout.dy !== null && readout.deltaUnit
                ? formatSignedSI(readout.dy, readout.deltaUnit)
                : "—"}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** Cursor readout table for crosshair cursors (`X`, `Y`, `ΔX`, `1/ΔX`, `ΔY`, and `ΔY/ΔX`). */
export function CrossCursorReadoutTable({
  xLabel,
  xUnit,
  readout,
}: {
  xLabel: string;
  xUnit: string;
  readout: CrossCursorReadout;
}) {
  const t = useT();
  const levelLabel = readout.deltaYUnit
    ? axisLabelForUnit(readout.deltaYUnit)
    : t("plot.table.level", { y1: readout.y1Unit, y2: readout.y2Unit });
  const slopeLabel = t("plot.table.slope");
  return (
    <div style={{ overflowX: "auto" }}>
      <table aria-label={t("plot.table.cursorsAria")} style={CURSOR_TABLE_STYLE}>
        <CursorTableCols />
        <thead>
          <tr style={{ color: UI.muted }}>
            <th style={PLOT_TABLE_LABEL_CELL}>{t("plot.table.quantity")}</th>
            <th style={{ ...PLOT_TABLE_CELL, color: CURSOR_COLORS.c1 }}>
              {t("plot.table.cursor1")}
            </th>
            <th style={{ ...PLOT_TABLE_CELL, color: CURSOR_COLORS.c2 }}>
              {t("plot.table.cursor2")}
            </th>
            <th style={PLOT_TABLE_CELL}>{t("plot.table.delta")}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style={{ ...PLOT_TABLE_LABEL_CELL, fontWeight: 600 }} title={xLabel}>
              {xLabel}
            </td>
            <td style={PLOT_TABLE_CELL}>{formatSI(readout.x1, xUnit)}</td>
            <td style={PLOT_TABLE_CELL}>{formatSI(readout.x2, xUnit)}</td>
            <td style={PLOT_TABLE_CELL}>
              {formatSignedSI(readout.dx, xUnit)}
              {readout.freqHz !== null ? ` (${formatSI(readout.freqHz, "Hz")})` : ""}
            </td>
          </tr>
          <tr>
            <td style={{ ...PLOT_TABLE_LABEL_CELL, fontWeight: 600 }} title={levelLabel}>
              {levelLabel}
            </td>
            <td style={PLOT_TABLE_CELL}>{formatSI(readout.y1, readout.y1Unit)}</td>
            <td style={PLOT_TABLE_CELL}>{formatSI(readout.y2, readout.y2Unit)}</td>
            <td style={PLOT_TABLE_CELL}>
              {readout.dy !== null && readout.deltaYUnit
                ? formatSignedSI(readout.dy, readout.deltaYUnit)
                : "—"}
            </td>
          </tr>
          <tr>
            <td style={{ ...PLOT_TABLE_LABEL_CELL, fontWeight: 600 }} title={slopeLabel}>
              {slopeLabel}
            </td>
            <td style={PLOT_TABLE_CELL}>—</td>
            <td style={PLOT_TABLE_CELL}>—</td>
            <td style={PLOT_TABLE_CELL}>{formatSlope(readout.slope, readout.deltaYUnit, xUnit)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

const MEAS_COLS_WITH_RISE = ["20%", "16%", "16%", "16%", "16%", "16%"] as const;
const MEAS_COLS_NO_RISE = ["24%", "19%", "19%", "19%", "19%"] as const;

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
  const t = useT();
  if (measurements.length === 0) return null;
  const colWidths = showRiseTime ? MEAS_COLS_WITH_RISE : MEAS_COLS_NO_RISE;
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
        <span style={{ fontWeight: 600, color: UI.muted }}>{t("plot.measurements.title")}</span>
        <div
          role="group"
          aria-label={t("plot.measurements.scopeAria")}
          style={{ display: "inline-flex", gap: 4 }}
        >
          <button
            type="button"
            style={scope === "all" ? PLOT_ACTIVE_BTN : PLOT_BTN}
            aria-pressed={scope === "all"}
            onClick={() => onScopeChange("all")}
          >
            {t("plot.measurements.all")}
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
                ? t("plot.measurements.betweenCursorsTitle")
                : t("plot.measurements.betweenCursorsDisabledTitle")
            }
          >
            {t("plot.measurements.betweenCursors")}
          </button>
        </div>
      </div>
      <div style={{ overflowX: "auto" }}>
        <table
          aria-label={t("plot.measurements.tableAria")}
          style={{ ...PLOT_TABLE, minWidth: showRiseTime ? 620 : 520 }}
        >
          <colgroup>
            {colWidths.map((width, idx) => (
              <col key={idx} style={{ width }} />
            ))}
          </colgroup>
          <thead>
            <tr style={{ color: UI.muted }}>
              <th style={PLOT_TABLE_LABEL_CELL}>{t("plot.table.signal")}</th>
              <th style={PLOT_TABLE_CELL}>{t("plot.measurements.peak")}</th>
              <th style={PLOT_TABLE_CELL}>{t("plot.measurements.peakToPeak")}</th>
              <th style={PLOT_TABLE_CELL}>{t("plot.measurements.mean")}</th>
              <th style={PLOT_TABLE_CELL}>{t("plot.measurements.rms")}</th>
              {showRiseTime && <th style={PLOT_TABLE_CELL}>{t("plot.measurements.riseTime")}</th>}
            </tr>
          </thead>
          <tbody>
            {measurements.map((m) => (
              <tr key={m.name}>
                <td style={PLOT_TABLE_LABEL_CELL} title={m.name}>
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
                      ? t("plot.measurements.minMaxTitle", {
                          min: formatSI(m.min, m.unit),
                          max: formatSI(m.max, m.unit),
                        })
                      : undefined
                  }
                >
                  {m.peak !== null ? formatSI(m.peak, m.unit) : "—"}
                </td>
                <td style={PLOT_TABLE_CELL}>
                  {m.peakToPeak !== null ? formatSI(m.peakToPeak, m.unit) : "—"}
                </td>
                <td style={PLOT_TABLE_CELL}>{m.mean !== null ? formatSI(m.mean, m.unit) : "—"}</td>
                <td style={PLOT_TABLE_CELL}>{m.rms !== null ? formatSI(m.rms, m.unit) : "—"}</td>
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

function chartAxisPlacement(
  plotData: TranPlotData,
  axis: PlotUnit,
  hasVisibleLeft: boolean,
  hasVisibleRight: boolean,
): { visible: boolean; isRightSide: boolean } {
  if (plotData.leftAxis?.scale === axis && hasVisibleLeft) {
    return { visible: true, isRightSide: false };
  }
  if (plotData.rightAxis?.scale === axis && hasVisibleRight) {
    return { visible: true, isRightSide: Boolean(plotData.leftAxis) };
  }
  return { visible: false, isRightSide: false };
}

function chartDefaultYAxis(
  plotData: TranPlotData,
  hasVisibleLeft: boolean,
  hasVisibleRight: boolean,
): PlotUnit | null {
  if (hasVisibleLeft && plotData.leftAxis) return plotData.leftAxis.scale;
  if (hasVisibleRight && plotData.rightAxis) return plotData.rightAxis.scale;
  return plotData.leftAxis?.scale ?? plotData.rightAxis?.scale ?? null;
}

function resolveYScaleRange(
  u: uPlot,
  plotData: TranPlotData,
  visibleNames: ReadonlySet<string>,
  axis: PlotUnit,
): { min: number; max: number; fromUplot: boolean } | null {
  const sc = u.scales[axis];
  if (
    sc &&
    typeof sc.min === "number" &&
    typeof sc.max === "number" &&
    Number.isFinite(sc.min) &&
    Number.isFinite(sc.max) &&
    sc.max > sc.min
  ) {
    return { min: sc.min, max: sc.max, fromUplot: true };
  }
  const fallback = computeAxisDataBounds(plotData, axis, visibleNames);
  return fallback ? { ...fallback, fromUplot: false } : null;
}

function yValToCanvasPos(
  u: uPlot,
  plotData: TranPlotData,
  visibleNames: ReadonlySet<string>,
  yVal: number,
  axis: PlotUnit,
): number | null {
  if (!Number.isFinite(yVal)) return null;
  const range = resolveYScaleRange(u, plotData, visibleNames, axis);
  if (!range) return null;
  if (range.fromUplot) return u.valToPos(yVal, axis, true);
  return valueToPixel(yVal, range.min, range.max, u.bbox.top, u.bbox.height, {
    invert: true,
    log: plotData.yLog,
  });
}

function yValToCssPos(
  u: uPlot,
  plotData: TranPlotData,
  visibleNames: ReadonlySet<string>,
  yVal: number,
  axis: PlotUnit,
  heightCss: number,
): number | null {
  if (!Number.isFinite(yVal)) return null;
  const range = resolveYScaleRange(u, plotData, visibleNames, axis);
  if (!range) return null;
  if (range.fromUplot) return u.valToPos(yVal, axis);
  return valueToPixel(yVal, range.min, range.max, 0, heightCss, {
    invert: true,
    log: plotData.yLog,
  });
}

const TOP_BADGE_FONT_SIZE = 11;
const TOP_BADGE_PAD_X = 4;
const TOP_BADGE_HEIGHT = 16;
const TOP_BADGE_GAP = 2;
const TOP_BADGE_FALLBACK_WIDTH = 24;

function measureTopBadgeWidthPx(
  ctx: CanvasRenderingContext2D | null | undefined,
  label: string,
  pxRatio: number,
): number {
  if (ctx && typeof ctx.measureText === "function") {
    const canSave = typeof ctx.save === "function" && typeof ctx.restore === "function";
    if (canSave) ctx.save();
    const fontSize = Math.round(TOP_BADGE_FONT_SIZE * pxRatio);
    ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
    const width = ctx.measureText(label).width + TOP_BADGE_PAD_X * 2 * pxRatio;
    if (canSave) ctx.restore();
    return width;
  }
  return TOP_BADGE_FALLBACK_WIDTH * pxRatio;
}

function drawBadge(
  ctx: CanvasRenderingContext2D,
  pxRatio: number,
  text: string,
  tagX: number,
  tagY: number,
  color: string,
  outlineColor?: string,
) {
  const fontSize = Math.round(TOP_BADGE_FONT_SIZE * pxRatio);
  ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
  const padX = TOP_BADGE_PAD_X * pxRatio;
  const tagW = ctx.measureText(text).width + padX * 2;
  const tagH = Math.round(TOP_BADGE_HEIGHT * pxRatio);
  ctx.fillStyle = color;
  ctx.fillRect(tagX, tagY, tagW, tagH);
  if (outlineColor) {
    ctx.strokeStyle = outlineColor;
    ctx.lineWidth = Math.max(1, pxRatio);
    ctx.strokeRect(tagX, tagY, tagW, tagH);
  }
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, tagX + padX, tagY + tagH / 2);
}

interface DrawCursorsOptions {
  u: uPlot;
  pxRatio: number;
  surfaceColor: string;
  plotData: TranPlotData;
  visibleNames: ReadonlySet<string>;
  hasVisibleLeft: boolean;
  hasVisibleRight: boolean;
  cursorMode: CursorMode;
  c1X: number;
  c2X: number;
  c1Y: number;
  c2Y: number;
  c1YAxis: PlotUnit;
  c2YAxis: PlotUnit;
}

/**
 * Draw active cursor lines (`vertical`, `horizontal`, or `cross`), intersection markers,
 * sample dots (in `vertical` mode), and readable badges onto uPlot's canvas.
 */
function drawCursors({
  u,
  pxRatio,
  surfaceColor,
  plotData,
  visibleNames,
  hasVisibleLeft,
  hasVisibleRight,
  cursorMode,
  c1X,
  c2X,
  c1Y,
  c2Y,
  c1YAxis,
  c2YAxis,
}: DrawCursorsOptions) {
  const { ctx, bbox } = u;
  const lineWidth = Math.max(1, Math.round(1.5 * pxRatio));
  const dashPattern = [4 * pxRatio, 3 * pxRatio];
  const fontSize = Math.round(TOP_BADGE_FONT_SIZE * pxRatio);
  const padX = TOP_BADGE_PAD_X * pxRatio;
  const tagH = Math.round(TOP_BADGE_HEIGHT * pxRatio);

  const visibleCanvasX = (xVal: number): number | null => {
    if (!Number.isFinite(xVal)) return null;
    const xPos = u.valToPos(xVal, "x", true);
    return Number.isFinite(xPos) && xPos >= bbox.left && xPos <= bbox.left + bbox.width
      ? xPos
      : null;
  };

  const c1XPos = cursorMode === "horizontal" ? null : visibleCanvasX(c1X);
  const c2XPos = cursorMode === "horizontal" ? null : visibleCanvasX(c2X);
  const topBadges =
    cursorMode === "horizontal"
      ? { c1: null, c2: null }
      : layoutTopCursorBadges(
          { xPos: c1XPos, width: measureTopBadgeWidthPx(ctx, "C1", pxRatio) },
          { xPos: c2XPos, width: measureTopBadgeWidthPx(ctx, "C2", pxRatio) },
          bbox.left,
          bbox.width,
          TOP_BADGE_GAP * pxRatio,
        );

  const drawVerticalLine = (xPos: number, color: string, label: string, badgeX: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(dashPattern);
    ctx.beginPath();
    ctx.moveTo(xPos, bbox.top);
    ctx.lineTo(xPos, bbox.top + bbox.height);
    ctx.stroke();
    ctx.setLineDash([]);

    const tagY = Math.max(0, bbox.top - tagH - 2 * pxRatio);
    drawBadge(ctx, pxRatio, label, badgeX, tagY, color);
  };

  const drawHorizontalLine = (
    yPos: number,
    yVal: number,
    yAxis: PlotUnit,
    isRightSide: boolean,
    color: string,
    prefix: string,
  ) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(dashPattern);
    ctx.beginPath();
    ctx.moveTo(bbox.left, yPos);
    ctx.lineTo(bbox.left + bbox.width, yPos);
    ctx.stroke();
    ctx.setLineDash([]);

    const text = `${prefix}: ${formatSI(yVal, yAxis)}`;
    ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
    const tagW = ctx.measureText(text).width + padX * 2;
    const tagX = isRightSide
      ? Math.max(bbox.left, bbox.left + bbox.width - tagW - 2 * pxRatio)
      : bbox.left + 2 * pxRatio;
    const tagY = Math.min(Math.max(yPos - tagH / 2, bbox.top), bbox.top + bbox.height - tagH);
    drawBadge(ctx, pxRatio, text, tagX, tagY, color, surfaceColor);
  };

  const drawOneVertical = (
    xVal: number,
    xPos: number | null,
    badgeX: number | undefined,
    color: string,
    label: string,
  ) => {
    if (xPos === null || badgeX === undefined) return;

    ctx.save();
    drawVerticalLine(xPos, color, label, badgeX);
    for (const s of plotData.series) {
      if (!visibleNames.has(s.name)) continue;
      const yVal = seriesValueAt(plotData, s.seriesIndex, xVal, true);
      if (yVal === null || !Number.isFinite(yVal)) continue;
      const yPos = u.valToPos(yVal, s.unit, true);
      if (!Number.isFinite(yPos) || yPos < bbox.top || yPos > bbox.top + bbox.height) continue;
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

  const drawOneHorizontal = (yVal: number, yAxis: PlotUnit, color: string, label: string) => {
    const placement = chartAxisPlacement(plotData, yAxis, hasVisibleLeft, hasVisibleRight);
    if (!placement.visible) return;
    const yPos = yValToCanvasPos(u, plotData, visibleNames, yVal, yAxis);
    if (yPos === null || yPos < bbox.top || yPos > bbox.top + bbox.height) return;

    ctx.save();
    drawHorizontalLine(yPos, yVal, yAxis, placement.isRightSide, color, label);
    ctx.restore();
  };

  const drawOneCross = (
    xPos: number | null,
    badgeX: number | undefined,
    yVal: number,
    yAxis: PlotUnit,
    color: string,
    label: string,
  ) => {
    const hasX = xPos !== null && badgeX !== undefined;

    const placement = chartAxisPlacement(plotData, yAxis, hasVisibleLeft, hasVisibleRight);
    const yPos = placement.visible ? yValToCanvasPos(u, plotData, visibleNames, yVal, yAxis) : null;
    const hasY = yPos !== null && yPos >= bbox.top && yPos <= bbox.top + bbox.height;

    if (!hasX && !hasY) return;
    ctx.save();
    if (hasX && xPos !== null && badgeX !== undefined) {
      drawVerticalLine(xPos, color, label, badgeX);
    }
    if (hasY && yPos !== null) {
      drawHorizontalLine(yPos, yVal, yAxis, placement.isRightSide, color, label);
    }
    if (hasX && hasY && xPos !== null && yPos !== null) {
      ctx.beginPath();
      ctx.arc(xPos, yPos, 4.5 * pxRatio, 0, Math.PI * 2);
      ctx.fillStyle = surfaceColor;
      ctx.fill();
      ctx.lineWidth = 2 * pxRatio;
      ctx.strokeStyle = color;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(xPos, yPos, 1.5 * pxRatio, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
    ctx.restore();
  };

  if (cursorMode === "vertical") {
    drawOneVertical(c1X, c1XPos, topBadges.c1?.x, CURSOR_COLORS.c1, "C1");
    drawOneVertical(c2X, c2XPos, topBadges.c2?.x, CURSOR_COLORS.c2, "C2");
  } else if (cursorMode === "horizontal") {
    drawOneHorizontal(c1Y, c1YAxis, CURSOR_COLORS.c1, "H1");
    drawOneHorizontal(c2Y, c2YAxis, CURSOR_COLORS.c2, "H2");
  } else {
    drawOneCross(c1XPos, topBadges.c1?.x, c1Y, c1YAxis, CURSOR_COLORS.c1, "C1");
    drawOneCross(c2XPos, topBadges.c2?.x, c2Y, c2YAxis, CURSOR_COLORS.c2, "C2");
  }
}

interface DrawMarkersOptions {
  u: uPlot;
  pxRatio: number;
  surfaceColor: string;
  plotData: TranPlotData;
  visibleNames: ReadonlySet<string>;
  markers: readonly PlotMarker[];
}

/**
 * Draw point markers (e.g. Bode −3 dB cutoff dots and compact frequency labels) onto uPlot's canvas.
 */
function drawMarkers({
  u,
  pxRatio,
  surfaceColor,
  plotData,
  visibleNames,
  markers,
}: DrawMarkersOptions) {
  const { ctx, bbox } = u;
  const fontSize = Math.round(11 * pxRatio);
  const padX = 4 * pxRatio;
  const tagH = Math.round(16 * pxRatio);
  const crossArm = 7 * pxRatio;

  for (const marker of markers) {
    if (!Number.isFinite(marker.x) || !Number.isFinite(marker.y)) continue;
    const xPos = u.valToPos(marker.x, "x", true);
    if (!Number.isFinite(xPos) || xPos < bbox.left || xPos > bbox.left + bbox.width) continue;
    const yPos = yValToCanvasPos(u, plotData, visibleNames, marker.y, marker.yAxis);
    if (yPos === null || yPos < bbox.top || yPos > bbox.top + bbox.height) continue;

    ctx.save();
    ctx.strokeStyle = marker.color;
    ctx.lineWidth = Math.max(1, Math.round(1.25 * pxRatio));
    ctx.beginPath();
    ctx.moveTo(xPos - crossArm, yPos);
    ctx.lineTo(xPos + crossArm, yPos);
    ctx.moveTo(xPos, yPos - crossArm);
    ctx.lineTo(xPos, yPos + crossArm);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(xPos, yPos, 4 * pxRatio, 0, Math.PI * 2);
    ctx.fillStyle = surfaceColor;
    ctx.fill();
    ctx.lineWidth = 2 * pxRatio;
    ctx.strokeStyle = marker.color;
    ctx.stroke();

    if (marker.label) {
      ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
      const tagW = ctx.measureText(marker.label).width + padX * 2;
      const offset = 6 * pxRatio;
      let tagX = xPos + offset;
      if (tagX + tagW > bbox.left + bbox.width) {
        tagX = xPos - offset - tagW;
      }
      tagX = Math.min(Math.max(tagX, bbox.left), bbox.left + bbox.width - tagW);
      let tagY = yPos - tagH - 4 * pxRatio;
      if (tagY < bbox.top) {
        tagY = yPos + 4 * pxRatio;
      }
      tagY = Math.min(Math.max(tagY, bbox.top), bbox.top + bbox.height - tagH);
      drawBadge(ctx, pxRatio, marker.label, tagX, tagY, marker.color, surfaceColor);
    }
    ctx.restore();
  }
}

interface ChartViewState {
  min: number;
  max: number;
  width: number;
  isDecimated: boolean;
  startIdx: number;
  endIdx: number;
  totalPoints: number;
  decimatedMask: boolean[] | null;
}

const RESIZE_DECIMATE_THRESHOLD_PX = 32;
/** Width of a Y axis (ticks and their labels, without the axis title), in CSS pixels. */
const Y_AXIS_SIZE = 62;
const WIDE_Y_AXIS_SIZE = 90;

function decimateForChart(
  pd: TranPlotData,
  min: number,
  max: number,
  widthPx: number,
  visibleNames: ReadonlySet<string>,
): DecimatedPlotView {
  if (pd.samples) {
    return decimateSampledSeriesForView({
      series: pd.samples,
      xMin: min,
      xMax: max,
      widthPx,
      visibleMask: pd.series.map((s) => visibleNames.has(s.name)),
    });
  }
  const yArrays: ArrayLike<number | null | undefined>[] = [];
  const visibleMask: boolean[] = [];
  for (let i = 1; i < pd.data.length; i++) {
    yArrays.push(pd.data[i]!);
    const series = pd.series[i - 1];
    visibleMask.push(series ? visibleNames.has(series.name) : true);
  }
  const view = decimatePlotDataForView({
    xValues: pd.xValues,
    yArrays,
    xMin: min,
    xMax: max,
    widthPx,
    xLog: pd.xLog,
    yLog: pd.yLog,
    visibleMask,
  });
  // Masked after decimation, on the few points sent to uPlot: `pd.data` keeps the real values
  // for the cursor readouts.
  return pd.yLog ? { ...view, data: maskNonPositiveY(view.data) } : view;
}

function viewCoversRange(
  prev: ChartViewState | null,
  pd: TranPlotData,
  min: number,
  max: number,
  width: number,
  visibleNames: ReadonlySet<string>,
): boolean {
  const n = pd.xValues.length;
  if (!prev || prev.totalPoints !== n) return false;
  if (prev.decimatedMask) {
    if (prev.decimatedMask.length !== pd.series.length) return false;
    for (let i = 0; i < pd.series.length; i++) {
      if (visibleNames.has(pd.series[i]!.name) && !prev.decimatedMask[i]) {
        return false;
      }
    }
  }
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
  controlledCursors?: ControlledCursors;
  markers?: readonly PlotMarker[];
}

/**
 * Interactive waveform viewer powered by uPlot with mouse zoom and dual cursors
 * (`vertical`, `horizontal`, or `cross`).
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
  markers,
}: TranChartProps) {
  const t = useT();
  const locale = useLocale();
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
  const syncedSeriesRef = useRef<TranPlotData["series"]>([]);
  const syncedBoundsRef = useRef<{ xMin: number; xMax: number } | null>(null);
  const createdPlotDataRef = useRef<TranPlotData | null>(null);
  const syncingScaleRef = useRef(false);
  const theme = useThemeStore((s) => s.theme);

  const [hoveredHandle, setHoveredHandle] = useState(false);
  const [draggingHandle, setDraggingHandle] = useState(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanupRef.current?.(), []);

  const localCursors = usePlotCursors({
    plotData,
    visibleNames,
    enabled: !controlledCursors,
  });
  const activeCursors = controlledCursors ?? localCursors.controlledCursors;
  const showCursors = activeCursors.showCursors;
  const cursorMode: CursorMode = activeCursors.cursorMode ?? "vertical";
  const mode = activeCursors.mode;
  const c1X = activeCursors.c1X;
  const c2X = activeCursors.c2X;
  const c1YAxis = activeCursors.c1YAxis ?? localCursors.c1YAxis;
  const c2YAxis = activeCursors.c2YAxis ?? localCursors.c2YAxis;
  const c1Y = activeCursors.c1Y ?? localCursors.c1Y;
  const c2Y = activeCursors.c2Y ?? localCursors.c2Y;

  const [measureScope, setMeasureScope] = useState<"all" | "cursors">("all");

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
    hasVisibleLeft,
    hasVisibleRight,
    showCursors,
    cursorMode,
    mode,
    c1X,
    c2X,
    c1Y,
    c2Y,
    c1YAxis,
    c2YAxis,
    markers,
  });
  const callbacksRef = useRef({
    onXRangeChange,
    onCursorChange: activeCursors.onCursorChange,
    onCursorYChange: activeCursors.onCursorYChange,
    onCursorXYChange: activeCursors.onCursorXYChange,
    clearError: localCursors.clearError,
  });
  const xRangeRef = useRef(xRange);
  useEffect(() => {
    stateRef.current = {
      plotData,
      visibleNames,
      hasVisibleLeft,
      hasVisibleRight,
      showCursors,
      cursorMode,
      mode,
      c1X,
      c2X,
      c1Y,
      c2Y,
      c1YAxis,
      c2YAxis,
      markers,
    };
    callbacksRef.current = {
      onXRangeChange,
      onCursorChange: activeCursors.onCursorChange,
      onCursorYChange: activeCursors.onCursorYChange,
      onCursorXYChange: activeCursors.onCursorXYChange,
      clearError: localCursors.clearError,
    };
    xRangeRef.current = xRange;
  });

  const scaleKeys = Array.from(
    new Set([
      plotData.leftAxis?.scale ?? "",
      plotData.rightAxis?.scale ?? "",
      ...plotData.series.map((s) => s.unit),
    ]),
  )
    .sort()
    .join(",");
  const structureKey = `${plotData.xLog ? 1 : 0}|${plotData.yLog ? 1 : 0}|${plotData.xUnit}|${plotData.xLabel}|${plotData.leftAxis?.scale ?? ""}:${plotData.leftAxis?.label ?? ""}|${plotData.rightAxis?.scale ?? ""}:${plotData.rightAxis?.label ?? ""}|${scaleKeys}`;

  const applyViewToInstance = useCallback(
    (
      instance: uPlot,
      pd: TranPlotData,
      min: number,
      max: number,
      width: number,
      options: {
        updateScale: boolean;
        notifyParent: boolean;
        resetScales?: boolean;
        forceSetData?: boolean;
      },
      visible: ReadonlySet<string> = stateRef.current.visibleNames,
    ) => {
      if (
        options.forceSetData ||
        !viewCoversRange(lastViewRef.current, pd, min, max, width, visible)
      ) {
        const view = decimateForChart(pd, min, max, width, visible);
        const coversFull =
          !view.isDecimated && view.startIdx === 0 && view.endIdx === pd.xValues.length - 1;
        lastViewRef.current = {
          min,
          max,
          width,
          isDecimated: view.isDecimated,
          startIdx: view.startIdx,
          endIdx: view.endIdx,
          totalPoints: pd.xValues.length,
          decimatedMask: coversFull ? null : pd.series.map((s) => visible.has(s.name)),
        };
        if (typeof instance.setData === "function") {
          const resetScales = options.resetScales ?? false;
          if (typeof instance.batch === "function") {
            const prevSync = syncingScaleRef.current;
            syncingScaleRef.current = !options.notifyParent;
            try {
              instance.batch(() => {
                instance.setData(view.data, resetScales);
                instance.setScale("x", { min, max });
              });
            } finally {
              syncingScaleRef.current = prevSync;
            }
            return;
          }
          instance.setData(view.data, resetScales);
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

      const stInit = stateRef.current;
      const pd = stInit.plotData;
      const palette = PALETTES[theme];
      const width = Math.max(260, Math.floor(boxSize.width || host.clientWidth || 480));
      const initialHeight = chartHeightRef.current;

      const scales: Record<string, uPlot.Scale> = {
        x: pd.xLog
          ? {
              time: false,
              distr: 3,
              log: 10,
              range: (_u, min, max) => computeLogXRange(min, max),
            }
          : { time: false },
      };
      // Every Y scale is logarithmic when `yLog` is set (`.noise` densities), with whole-decade
      // bounds taken from the positive values in view.
      const makeYScale = (): uPlot.Scale =>
        pd.yLog
          ? {
              auto: true,
              distr: 3,
              log: 10,
              range: (_u, min, max) => computeLogYRange(min, max),
            }
          : { auto: true };
      if (pd.leftAxis) scales[pd.leftAxis.scale] = makeYScale();
      if (pd.rightAxis) scales[pd.rightAxis.scale] = makeYScale();
      for (const s of pd.series) {
        if (!scales[s.unit]) scales[s.unit] = makeYScale();
      }

      const makeYAxis = (
        meta: NonNullable<TranPlotData["leftAxis"]>,
        side: number,
        showGrid: boolean,
      ): uPlot.Axis => ({
        scale: meta.scale,
        side,
        show: true,
        label: meta.label,
        labelSize: 18,
        // Wider for noise densities, whose ticks (`2,88 nV/√Hz`) would overlap the axis title.
        size: isNoiseDensityUnit(meta.scale) ? WIDE_Y_AXIS_SIZE : Y_AXIS_SIZE,
        font: "11px system-ui, sans-serif",
        labelFont: "600 11px system-ui, sans-serif",
        stroke: palette.text,
        grid: { show: showGrid, stroke: palette.border, width: 1 },
        ticks: { stroke: palette.inputBorder, width: 1 },
        // Same decade-aligned splits as the logarithmic frequency axis; uPlot's log filter then
        // keeps only the labels (1, 2, 5…) that fit the chart height.
        ...(pd.yLog
          ? {
              splits: (_u: uPlot, _axisIdx: number, scaleMin: number, scaleMax: number) =>
                computeLogAxisSplits(scaleMin, scaleMax),
            }
          : {}),
        values: (_u, splits) => splits.map((v) => formatAxisTick(v, meta.scale)),
      });

      // uPlot Axis.Side values (avoid ambient const enum under verbatimModuleSyntax): 1=Right, 2=Bottom, 3=Left.
      const axes: uPlot.Axis[] = [
        {
          scale: "x",
          side: 2,
          label: pd.xLabel,
          labelSize: 18,
          size: 28,
          font: "11px system-ui, sans-serif",
          labelFont: "600 11px system-ui, sans-serif",
          stroke: palette.text,
          grid: { stroke: palette.border, width: 1 },
          ticks: { stroke: palette.inputBorder, width: 1 },
          ...(pd.xLog
            ? {
                splits: (_u, _axisIdx, scaleMin, scaleMax) =>
                  computeLogAxisSplits(scaleMin, scaleMax),
              }
            : {}),
          values: (_u, splits) => splits.map((v) => formatAxisTick(v, pd.xUnit)),
        },
      ];
      if (pd.leftAxis) {
        axes.push(makeYAxis(pd.leftAxis, 3, true));
      }
      if (pd.rightAxis) {
        axes.push(makeYAxis(pd.rightAxis, pd.leftAxis ? 1 : 3, !pd.leftAxis));
      }

      const opts: uPlot.Options = {
        width,
        height: initialHeight,
        legend: { show: false },
        padding: [CHART_TOP_PADDING, 12, 0, 4],
        cursor: {
          x: true,
          y: false,
          drag: { setScale: true, x: true, y: false, dist: 6 },
        },
        scales,
        axes,
        series: [
          {},
          ...pd.series.map((s) => ({
            label: s.name,
            scale: s.unit,
            stroke: s.color,
            width: 2,
            show: stInit.visibleNames.has(s.name),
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
                !viewCoversRange(
                  lastViewRef.current,
                  st.plotData,
                  min,
                  max,
                  curWidth,
                  st.visibleNames,
                )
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
              if (st.markers && st.markers.length > 0) {
                drawMarkers({
                  u,
                  pxRatio: UPlot.pxRatio,
                  surfaceColor: palette.surface,
                  plotData: st.plotData,
                  visibleNames: st.visibleNames,
                  markers: st.markers,
                });
              }
              if (!st.showCursors) return;
              drawCursors({
                u,
                pxRatio: UPlot.pxRatio,
                surfaceColor: palette.surface,
                plotData: st.plotData,
                visibleNames: st.visibleNames,
                hasVisibleLeft: st.hasVisibleLeft,
                hasVisibleRight: st.hasVisibleRight,
                cursorMode: st.cursorMode,
                c1X: st.c1X,
                c2X: st.c2X,
                c1Y: st.c1Y,
                c2Y: st.c2Y,
                c1YAxis: st.c1YAxis,
                c2YAxis: st.c2YAxis,
              });
            },
          ],
        },
      };

      const initialRange = xRangeRef.current;
      const initMin = initialRange?.min ?? pd.xMin;
      const initMax = initialRange?.max ?? pd.xMax;
      const initialView = decimateForChart(pd, initMin, initMax, width, stInit.visibleNames);
      const initCoversFull =
        !initialView.isDecimated &&
        initialView.startIdx === 0 &&
        initialView.endIdx === pd.xValues.length - 1;
      lastViewRef.current = {
        min: initMin,
        max: initMax,
        width,
        isDecimated: initialView.isDecimated,
        startIdx: initialView.startIdx,
        endIdx: initialView.endIdx,
        totalPoints: pd.xValues.length,
        decimatedMask: initCoversFull
          ? null
          : pd.series.map((s) => stInit.visibleNames.has(s.name)),
      };

      const instance = new UPlot(opts, initialView.data, host);
      // uPlot only prepares axes shown at creation: an axis created hidden crashes the chart
      // when a probe shows it later (`axis.space is not a function`). Create them all, then
      // hide unused ones before the first draw.
      if (pd.leftAxis && instance.axes[1]) instance.axes[1].show = stInit.hasVisibleLeft;
      const rightAxis = pd.rightAxis ? instance.axes[pd.leftAxis ? 2 : 1] : undefined;
      if (rightAxis) rightAxis.show = stInit.hasVisibleRight;
      uplotRef.current = instance;
      lastSizeRef.current = { width, height: initialHeight };
      syncedSeriesRef.current = pd.series;
      syncedBoundsRef.current = { xMin: pd.xMin, xMax: pd.xMax };
      createdPlotDataRef.current = pd;

      if (initialRange) {
        syncingScaleRef.current = true;
        try {
          instance.setScale("x", initialRange);
        } finally {
          syncingScaleRef.current = false;
        }
      }

      const over = instance.over;
      let dragging: { which: "c1" | "c2"; axis: CursorDragAxis; yAxis: PlotUnit } | null = null;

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

      const freeXFromClientX = (clientX: number): number => {
        const rect = over.getBoundingClientRect();
        const left = Math.min(Math.max(0, clientX - rect.left), rect.width);
        const xVal = instance.posToVal(left, "x");
        const st = stateRef.current;
        return Number.isFinite(xVal)
          ? Math.min(Math.max(xVal, st.plotData.xMin), st.plotData.xMax)
          : st.plotData.xMin;
      };

      const yValFromClientY = (clientY: number, yAxis: PlotUnit): number => {
        const rect = over.getBoundingClientRect();
        const top = Math.min(Math.max(0, clientY - rect.top), rect.height);
        const st = stateRef.current;
        const range = resolveYScaleRange(instance, st.plotData, st.visibleNames, yAxis);
        if (range?.fromUplot) {
          const val = instance.posToVal(top, yAxis);
          if (Number.isFinite(val)) return val;
        }
        if (range) {
          return (
            pixelToValue(top, range.min, range.max, 0, rect.height, {
              invert: true,
              log: st.plotData.yLog,
            }) ?? range.min
          );
        }
        return 0;
      };

      const getScreenPositions = (
        rect: DOMRect,
      ): { c1: CursorScreenPosition; c2: CursorScreenPosition } => {
        const st = stateRef.current;
        const resolveScreen = (
          xVal: number,
          yVal: number,
          yAxis: PlotUnit,
        ): CursorScreenPosition => {
          let xPos: number | null = null;
          if (st.cursorMode !== "horizontal" && Number.isFinite(xVal)) {
            const p = instance.valToPos(xVal, "x");
            if (Number.isFinite(p) && p >= 0 && p <= rect.width) xPos = p;
          }
          let yPos: number | null = null;
          if (
            st.cursorMode !== "vertical" &&
            chartAxisPlacement(st.plotData, yAxis, st.hasVisibleLeft, st.hasVisibleRight).visible
          ) {
            const p = yValToCssPos(
              instance,
              st.plotData,
              st.visibleNames,
              yVal,
              yAxis,
              rect.height,
            );
            if (p !== null && p >= 0 && p <= rect.height) yPos = p;
          }
          return { xPos, yPos };
        };
        return {
          c1: resolveScreen(st.c1X, st.c1Y, st.c1YAxis),
          c2: resolveScreen(st.c2X, st.c2Y, st.c2YAxis),
        };
      };

      const setCursorX = (which: "c1" | "c2", x: number) => {
        callbacksRef.current.clearError();
        callbacksRef.current.onCursorChange(which, x);
      };

      const setCursorY = (which: "c1" | "c2", y: number, yAxis: PlotUnit) => {
        callbacksRef.current.clearError();
        callbacksRef.current.onCursorYChange?.(which, y, yAxis);
      };

      const setCursorXY = (which: "c1" | "c2", x: number, y: number, yAxis: PlotUnit) => {
        callbacksRef.current.clearError();
        if (callbacksRef.current.onCursorXYChange) {
          callbacksRef.current.onCursorXYChange(which, x, y, yAxis);
        } else {
          callbacksRef.current.onCursorChange(which, x);
          callbacksRef.current.onCursorYChange?.(which, y, yAxis);
        }
      };

      const onMouseDown = (e: MouseEvent) => {
        if (e.button !== 0) return;
        const st = stateRef.current;
        if (!st.showCursors) return;
        const rect = over.getBoundingClientRect();

        if (st.mode === "c1" || st.mode === "c2") {
          const which = st.mode;
          const boundAxis = which === "c1" ? st.c1YAxis : st.c2YAxis;
          const axisVisible = chartAxisPlacement(
            st.plotData,
            boundAxis,
            st.hasVisibleLeft,
            st.hasVisibleRight,
          ).visible;
          const fallbackAxis = chartDefaultYAxis(
            st.plotData,
            st.hasVisibleLeft,
            st.hasVisibleRight,
          );
          const targetAxis = axisVisible ? boundAxis : fallbackAxis;

          if (st.cursorMode === "vertical") {
            dragging = { which, axis: "x", yAxis: boundAxis };
            setCursorX(which, snappedXFromClientX(e.clientX));
          } else if (st.cursorMode === "horizontal") {
            if (!targetAxis) return;
            dragging = { which, axis: "y", yAxis: targetAxis };
            setCursorY(which, yValFromClientY(e.clientY, targetAxis), targetAxis);
          } else if (targetAxis) {
            dragging = { which, axis: "xy", yAxis: targetAxis };
            setCursorXY(
              which,
              freeXFromClientX(e.clientX),
              yValFromClientY(e.clientY, targetAxis),
              targetAxis,
            );
          } else {
            dragging = { which, axis: "x", yAxis: boundAxis };
            setCursorX(which, freeXFromClientX(e.clientX));
          }
          over.style.cursor = hoverCursorForHit({ which, axis: dragging.axis });
          // Stop immediate propagation so uPlot's own mousedown listener on `over` does not start a drag-zoom.
          e.stopImmediatePropagation();
          e.preventDefault();
          return;
        }

        const leftCss = e.clientX - rect.left;
        const topCss = e.clientY - rect.top;
        const { c1, c2 } = getScreenPositions(rect);
        const hit = hitTestCursors(leftCss, topCss, st.cursorMode, c1, c2, 8);
        if (hit) {
          const yAxis = hit.which === "c1" ? st.c1YAxis : st.c2YAxis;
          dragging = { which: hit.which, axis: hit.axis, yAxis };
          over.style.cursor = hoverCursorForHit(hit);
          e.stopImmediatePropagation();
          e.preventDefault();
        }
      };

      const onOverMouseMove = (e: MouseEvent) => {
        if (dragging) return;
        const st = stateRef.current;
        if (!st.showCursors) {
          over.style.cursor = "";
          return;
        }
        if (st.mode === "c1" || st.mode === "c2") {
          over.style.cursor = "crosshair";
          return;
        }
        const rect = over.getBoundingClientRect();
        const { c1, c2 } = getScreenPositions(rect);
        const hit = hitTestCursors(
          e.clientX - rect.left,
          e.clientY - rect.top,
          st.cursorMode,
          c1,
          c2,
          8,
        );
        over.style.cursor = hoverCursorForHit(hit);
      };

      const onOverMouseLeave = () => {
        if (!dragging) over.style.cursor = "";
      };

      const hitTopBadge = (e: MouseEvent): CursorHit | null => {
        const st = stateRef.current;
        if (!st.showCursors || st.cursorMode === "horizontal") return null;
        if (e.target === over || over.contains(e.target as Node)) return null;
        const rect = over.getBoundingClientRect();
        const leftCss = e.clientX - rect.left;
        const topCss = e.clientY - rect.top;
        if (topCss < -CHART_TOP_PADDING || topCss >= 0 || leftCss < 0 || leftCss > rect.width) {
          return null;
        }
        const { c1, c2 } = getScreenPositions(rect);
        const pxRatio = UPlot.pxRatio || 1;
        const badges = layoutTopCursorBadges(
          { xPos: c1.xPos, width: measureTopBadgeWidthPx(instance.ctx, "C1", pxRatio) / pxRatio },
          { xPos: c2.xPos, width: measureTopBadgeWidthPx(instance.ctx, "C2", pxRatio) / pxRatio },
          0,
          rect.width,
          TOP_BADGE_GAP,
        );
        if (badges.c2 && leftCss >= badges.c2.x && leftCss <= badges.c2.x + badges.c2.width) {
          return { which: "c2", axis: "x" };
        }
        if (badges.c1 && leftCss >= badges.c1.x && leftCss <= badges.c1.x + badges.c1.width) {
          return { which: "c1", axis: "x" };
        }
        return null;
      };

      const onHostMouseDown = (e: MouseEvent) => {
        if (e.button !== 0) return;
        const hit = hitTopBadge(e);
        if (!hit) return;
        const st = stateRef.current;
        const yAxis = hit.which === "c1" ? st.c1YAxis : st.c2YAxis;
        dragging = { which: hit.which, axis: "x", yAxis };
        host.style.cursor = hoverCursorForHit(hit);
        e.preventDefault();
      };

      const onHostMouseMove = (e: MouseEvent) => {
        if (dragging) return;
        const hit = hitTopBadge(e);
        host.style.cursor = hit ? hoverCursorForHit(hit) : "";
      };

      const onHostMouseLeave = () => {
        if (!dragging) host.style.cursor = "";
      };

      const onMouseMove = (e: MouseEvent) => {
        if (!dragging) return;
        const st = stateRef.current;
        if (dragging.axis === "x") {
          const nextX =
            st.cursorMode === "cross"
              ? freeXFromClientX(e.clientX)
              : snappedXFromClientX(e.clientX);
          setCursorX(dragging.which, nextX);
        } else if (dragging.axis === "y") {
          setCursorY(dragging.which, yValFromClientY(e.clientY, dragging.yAxis), dragging.yAxis);
        } else {
          setCursorXY(
            dragging.which,
            freeXFromClientX(e.clientX),
            yValFromClientY(e.clientY, dragging.yAxis),
            dragging.yAxis,
          );
        }
      };

      const onMouseUp = () => {
        if (!dragging) return;
        dragging = null;
        over.style.cursor = "";
        host.style.cursor = "";
      };

      const onWheel = (e: WheelEvent) => {
        const factor = wheelZoomFactor(e.deltaY, e.deltaMode, e.ctrlKey);
        if (factor === 1) {
          if (e.ctrlKey) e.preventDefault();
          return;
        }
        e.preventDefault();
        const curMin = instance.scales.x?.min;
        const curMax = instance.scales.x?.max;
        if (curMin === undefined || curMax === undefined) return;
        const rect = over.getBoundingClientRect();
        const leftCss = Math.min(Math.max(0, e.clientX - rect.left), rect.width);
        const anchorX = instance.posToVal(leftCss, "x");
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
      over.addEventListener("mousemove", onOverMouseMove);
      over.addEventListener("mouseleave", onOverMouseLeave);
      host.addEventListener("mousedown", onHostMouseDown);
      host.addEventListener("mousemove", onHostMouseMove);
      host.addEventListener("mouseleave", onHostMouseLeave);
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
      host.addEventListener("wheel", onWheel, { passive: false });
      over.addEventListener("dblclick", onDblClick);

      teardown = () => {
        over.removeEventListener("mousedown", onMouseDown, true);
        over.removeEventListener("mousemove", onOverMouseMove);
        over.removeEventListener("mouseleave", onOverMouseLeave);
        host.removeEventListener("mousedown", onHostMouseDown);
        host.removeEventListener("mousemove", onHostMouseMove);
        host.removeEventListener("mouseleave", onHostMouseLeave);
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
        host.removeEventListener("wheel", onWheel);
        over.removeEventListener("dblclick", onDblClick);
        instance.destroy();
        uplotRef.current = null;
        lastSizeRef.current = null;
        lastViewRef.current = null;
        syncedSeriesRef.current = [];
        syncedBoundsRef.current = null;
        createdPlotDataRef.current = null;
      };
    });

    return () => {
      cancelled = true;
      teardown?.();
    };
    // Rebuild uPlot only when structural axes, scales, log mode, theme, or locale change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [structureKey, theme, locale]);

  // Update series metadata and aligned waveform data in-place when structure stays compatible.
  useEffect(() => {
    const instance = uplotRef.current;
    if (!instance || createdPlotDataRef.current === plotData) return;

    const prevSeries = syncedSeriesRef.current;
    const nextSeries = plotData.series;
    let firstDiff = 0;
    const sharedLen = Math.min(prevSeries.length, nextSeries.length);
    while (
      firstDiff < sharedLen &&
      prevSeries[firstDiff]!.name === nextSeries[firstDiff]!.name &&
      prevSeries[firstDiff]!.unit === nextSeries[firstDiff]!.unit &&
      prevSeries[firstDiff]!.color === nextSeries[firstDiff]!.color
    ) {
      firstDiff++;
    }

    if (firstDiff < prevSeries.length || nextSeries.length !== prevSeries.length) {
      if (typeof instance.delSeries === "function") {
        for (let idx = prevSeries.length; idx > firstDiff; idx--) {
          instance.delSeries(idx);
        }
      }
      if (typeof instance.addSeries === "function") {
        for (let idx = firstDiff; idx < nextSeries.length; idx++) {
          const s = nextSeries[idx]!;
          instance.addSeries({
            label: s.name,
            scale: s.unit,
            stroke: s.color,
            width: 2,
            show: stateRef.current.visibleNames.has(s.name),
            points: { show: false },
          });
        }
      }
    }
    syncedSeriesRef.current = nextSeries;
    createdPlotDataRef.current = plotData;

    const prevBounds = syncedBoundsRef.current;
    const sameBounds =
      prevBounds !== null && prevBounds.xMin === plotData.xMin && prevBounds.xMax === plotData.xMax;
    syncedBoundsRef.current = { xMin: plotData.xMin, xMax: plotData.xMax };

    let targetMin = plotData.xMin;
    let targetMax = plotData.xMax;
    if (xRangeRef.current) {
      targetMin = xRangeRef.current.min;
      targetMax = xRangeRef.current.max;
    } else if (sameBounds) {
      const curMin = instance.scales.x?.min;
      const curMax = instance.scales.x?.max;
      if (
        typeof curMin === "number" &&
        typeof curMax === "number" &&
        Number.isFinite(curMin) &&
        Number.isFinite(curMax) &&
        curMax > curMin
      ) {
        targetMin = Math.max(plotData.xMin, curMin);
        targetMax = Math.min(plotData.xMax, curMax);
        if (targetMax <= targetMin) {
          targetMin = plotData.xMin;
          targetMax = plotData.xMax;
        }
      }
    }

    const curWidth =
      lastSizeRef.current?.width ??
      Math.max(260, Math.floor(chartHostRef.current?.clientWidth || 480));
    applyViewToInstance(instance, plotData, targetMin, targetMax, curWidth, {
      updateScale: true,
      notifyParent: false,
      resetScales: true,
      forceSetData: true,
    });
  }, [plotData, applyViewToInstance]);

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
    if (
      !viewCoversRange(
        lastViewRef.current,
        pd,
        curMin,
        curMax,
        width,
        stateRef.current.visibleNames,
      )
    ) {
      applyViewToInstance(instance, pd, curMin, curMax, width, {
        updateScale: true,
        notifyParent: false,
      });
    }
  }, [boxSize.width, chartHeight, applyViewToInstance]);

  // Toggle individual series and Y-axis visibility, decimate newly shown series if needed, and redraw cursors.
  useEffect(() => {
    const instance = uplotRef.current;
    if (!instance) return;
    const curWidth =
      lastSizeRef.current?.width ??
      Math.max(260, Math.floor(chartHostRef.current?.clientWidth || 480));
    const curMin = instance.scales.x?.min ?? plotData.xMin;
    const curMax = instance.scales.x?.max ?? plotData.xMax;
    if (
      lastViewRef.current &&
      !viewCoversRange(lastViewRef.current, plotData, curMin, curMax, curWidth, visibleNames)
    ) {
      applyViewToInstance(
        instance,
        plotData,
        curMin,
        curMax,
        curWidth,
        { updateScale: false, notifyParent: false },
        visibleNames,
      );
    }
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
  }, [
    plotData,
    visibleNames,
    hasVisibleLeft,
    hasVisibleRight,
    showCursors,
    cursorMode,
    c1X,
    c2X,
    c1Y,
    c2Y,
    c1YAxis,
    c2YAxis,
    markers,
    applyViewToInstance,
  ]);

  const canUseCursors = showCursors && cursorMode !== "horizontal" && c1X !== c2X;
  const effectiveMeasureScope = canUseCursors ? measureScope : "all";
  const measureRange = useMemo<MeasurementRange | undefined>(
    () => (effectiveMeasureScope === "cursors" ? { startX: c1X, endX: c2X } : undefined),
    [effectiveMeasureScope, c1X, c2X],
  );
  const measurements = useMemo(
    () => (showReadout ? computeTraceMeasurements(plotData, visibleNames, measureRange) : []),
    [showReadout, plotData, visibleNames, measureRange],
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
        showCursors: st.showCursors && st.cursorMode !== "horizontal",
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
          mode={localCursors.mode}
          showCursors={localCursors.showCursors}
          cursorMode={localCursors.cursorMode}
          onCursorModeChange={localCursors.onCursorModeChange}
          onModeChange={localCursors.setMode}
          onResetZoom={resetZoom}
          exportCsvDisabled={!plotData.series.some((s) => visibleNames.has(s.name))}
          onExportCsv={() =>
            void saveCsvFile(buildPlotCsv(plotData, visibleNames), t("plot.csv.filenameCurves"))
          }
          onExportRawCsv={onExportRawCsv}
          exportRawCsvDisabled={plotData.series.length === 0 || plotData.xValues.length === 0}
          rawExportHint={rawExportHint}
          onToggleCursors={localCursors.onToggleCursors}
          cursorJump={localCursors.cursorJump}
          yAxisControls={localCursors.yAxisControls}
          exportControls={<PlotExportButton getCharts={getExportCharts} />}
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
          aria-label={t("plot.chart.resizeAria")}
          aria-valuemin={MIN_CHART_HEIGHT}
          aria-valuemax={MAX_CHART_HEIGHT}
          aria-valuenow={chartHeight}
          tabIndex={0}
          title={t("plot.chart.resizeTitle")}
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
          <strong>{t("plot.chart.ungraduatedCaption")}</strong>{" "}
          {ungraduated.map((s) => (s.unit ? `${s.name} (${s.unit})` : s.name)).join(", ")} —{" "}
          {t("plot.chart.ungraduatedHint")}
        </div>
      )}

      {showReadout && showCursors && cursorMode === "vertical" && (
        <CursorReadoutTable
          xLabel={plotData.xLabel}
          xUnit={plotData.xUnit}
          readout={localCursors.verticalReadout}
        />
      )}
      {showReadout && showCursors && cursorMode === "horizontal" && (
        <HorizontalCursorReadoutTable readout={localCursors.horizontalReadout} />
      )}
      {showReadout && showCursors && cursorMode === "cross" && (
        <CrossCursorReadoutTable
          xLabel={plotData.xLabel}
          xUnit={plotData.xUnit}
          readout={localCursors.crossReadout}
        />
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
