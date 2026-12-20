import { useCallback, useMemo, useState } from "react";

import { useT } from "../i18n";
import { UI } from "../store";
import { PlotExportButton } from "./PlotExportButton";
import { PlotToolbar, TranChart, type InteractionMode, type XRange } from "./TranChart";
import { saveCsvFile } from "./csvExport";
import type { ExportChartSpec } from "./imageExport";
import {
  CURSOR_COLORS,
  buildPlotCsv,
  computeCursorReadout,
  type CursorTargetSeries,
  type NoisePlotData,
  type PlotUnit,
  type TranPlotData,
} from "./plotData";
import {
  PLOT_ACTIVE_BTN,
  PLOT_BTN,
  PLOT_TABLE,
  PLOT_TABLE_CELL,
  PLOT_TABLE_LABEL_CELL,
} from "./plotStyles";
import { formatSI, formatSignedSI } from "./siFormat";
import { useCursorNavigation } from "./useCursorNavigation";

const NOISE_CURSOR_COL_WIDTHS = ["34%", "22%", "22%", "22%"] as const;
const NOISE_TOTAL_COL_WIDTHS = ["60%", "40%"] as const;

export interface NoiseChartProps {
  noise: NoisePlotData;
  visibleNames: ReadonlySet<string>;
  onExportRawCsv?: () => void;
  rawExportHint?: string;
}

/**
 * Spectral density chart for `.noise` analysis on a logarithmic frequency axis,
 * paired with dual vertical cursors and an integrated total RMS noise summary table.
 * The densities start on a logarithmic Y axis, so 1/f noise and the white-noise floor are both
 * readable; a toolbar toggle switches to a linear axis.
 */
export function NoiseChart({
  noise,
  visibleNames,
  onExportRawCsv,
  rawExportHint,
}: NoiseChartProps) {
  const t = useT();
  const [yLog, setYLog] = useState(true);
  // Memoized: a new object on every render would re-sync the uPlot data each time.
  const plot = useMemo<TranPlotData>(() => ({ ...noise.plot, yLog }), [noise.plot, yLog]);
  const pointCount = plot.xValues.length;
  const defaultC1Idx = Math.floor(pointCount * 0.2);
  const defaultC2Idx = Math.max(defaultC1Idx, Math.floor(pointCount * 0.75));
  const defaultC1X = plot.xValues[defaultC1Idx] ?? plot.xMin;
  const defaultC2X = plot.xValues[defaultC2Idx] ?? plot.xMax;

  const [showCursors, setShowCursors] = useState(true);
  const [mode, setMode] = useState<InteractionMode>("zoom");
  const boundsKey = `${plot.xUnit}:${plot.xMin}:${plot.xMax}`;
  const [rawC1, setRawC1] = useState<{ x: number; boundsKey: string }>(() => ({
    x: defaultC1X,
    boundsKey,
  }));
  const [rawC2, setRawC2] = useState<{ x: number; boundsKey: string }>(() => ({
    x: defaultC2X,
    boundsKey,
  }));
  const [rawXRange, setRawXRange] = useState<XRange & { boundsKey: string }>(() => ({
    min: plot.xMin,
    max: plot.xMax,
    boundsKey,
  }));

  const xRange = useMemo<XRange>(
    () =>
      rawXRange.boundsKey === boundsKey
        ? { min: rawXRange.min, max: rawXRange.max }
        : { min: plot.xMin, max: plot.xMax },
    [rawXRange, boundsKey, plot.xMin, plot.xMax],
  );
  const handleXRangeChange = useCallback(
    (next: XRange) => {
      setRawXRange({ ...next, boundsKey });
    },
    [boundsKey],
  );

  const c1X =
    rawC1.boundsKey === boundsKey && rawC1.x >= plot.xMin && rawC1.x <= plot.xMax
      ? rawC1.x
      : defaultC1X;
  const c2X =
    rawC2.boundsKey === boundsKey && rawC2.x >= plot.xMin && rawC2.x <= plot.xMax
      ? rawC2.x
      : defaultC2X;

  const targetSeries = useMemo<CursorTargetSeries[]>(() => {
    const list: CursorTargetSeries[] = [];
    for (const s of plot.series) {
      if (!visibleNames.has(s.name)) continue;
      const yValues = plot.data[s.seriesIndex];
      if (!yValues) continue;
      list.push({
        name: s.name,
        unit: s.unit,
        xValues: plot.xValues,
        yValues,
        xLog: plot.xLog,
        yLog: plot.yLog,
      });
    }
    return list;
  }, [plot, visibleNames]);

  const availableYUnits = useMemo<PlotUnit[]>(() => {
    const units: PlotUnit[] = [];
    if (plot.leftAxis) units.push(plot.leftAxis.scale);
    if (plot.rightAxis && !units.includes(plot.rightAxis.scale)) {
      units.push(plot.rightAxis.scale);
    }
    return units;
  }, [plot.leftAxis, plot.rightAxis]);

  const handleMoveCursor = useCallback(
    (which: "c1" | "c2", x: number) => {
      if (which === "c1") setRawC1({ x, boundsKey });
      else setRawC2({ x, boundsKey });
    },
    [boundsKey],
  );

  const cursorNav = useCursorNavigation({
    xUnit: plot.xUnit,
    xMin: plot.xMin,
    xMax: plot.xMax,
    c1X,
    c2X,
    onMoveCursor: handleMoveCursor,
    targetSeries,
    availableYUnits,
    placeholder: t("plot.cursor.placeholder.noise"),
  });

  const handleCursorDrag = useCallback(
    (which: "c1" | "c2", x: number) => {
      cursorNav.clearError();
      handleMoveCursor(which, x);
    },
    [cursorNav, handleMoveCursor],
  );

  const controlledCursors = useMemo(
    () => ({
      showCursors,
      mode,
      c1X,
      c2X,
      onCursorChange: handleCursorDrag,
    }),
    [showCursors, mode, c1X, c2X, handleCursorDrag],
  );

  const readout = useMemo(
    () => computeCursorReadout(plot, c1X, c2X, visibleNames),
    [plot, c1X, c2X, visibleNames],
  );

  const resetZoom = () => {
    handleXRangeChange({ min: plot.xMin, max: plot.xMax });
  };

  // No title, as for a single `.tran` chart: each Y axis already carries its own label and
  // unit, which stays right whichever densities (V/√Hz, A/√Hz) are visible.
  const getExportCharts = useCallback(
    (): readonly ExportChartSpec[] => [
      {
        id: "noise",
        plotData: plot,
        visibleNames,
        xRange,
        showCursors,
        c1X,
        c2X,
      },
    ],
    [plot, visibleNames, xRange, showCursors, c1X, c2X],
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <PlotToolbar
        mode={mode}
        showCursors={showCursors}
        onModeChange={setMode}
        onResetZoom={resetZoom}
        onToggleCursors={() =>
          setShowCursors((prev) => {
            if (prev) {
              setMode("zoom");
              cursorNav.clearError();
            }
            return !prev;
          })
        }
        exportCsvDisabled={!plot.series.some((s) => visibleNames.has(s.name))}
        onExportCsv={() => void saveCsvFile(buildPlotCsv(plot, visibleNames), "psice-noise.csv")}
        onExportRawCsv={onExportRawCsv}
        exportRawCsvDisabled={plot.series.length === 0 || plot.xValues.length === 0}
        rawExportHint={rawExportHint}
        resetTitle={t("plot.toolbar.resetZoomFreqTitle")}
        cursorJump={cursorNav.controls}
        extraControls={
          <div
            role="group"
            aria-label={t("plot.noise.yScaleAria")}
            style={{ display: "inline-flex", gap: 4 }}
          >
            <button
              type="button"
              style={yLog ? PLOT_ACTIVE_BTN : PLOT_BTN}
              aria-pressed={yLog}
              onClick={() => setYLog(true)}
              title={t("plot.noise.yLogTitle")}
            >
              {t("plot.noise.yLog")}
            </button>
            <button
              type="button"
              style={yLog ? PLOT_BTN : PLOT_ACTIVE_BTN}
              aria-pressed={!yLog}
              onClick={() => setYLog(false)}
              title={t("plot.noise.yLinearTitle")}
            >
              {t("plot.noise.yLinear")}
            </button>
          </div>
        }
        exportControls={<PlotExportButton getCharts={getExportCharts} filenameBase="noise" />}
      />

      <TranChart
        plotData={plot}
        visibleNames={visibleNames}
        height={240}
        showControls={false}
        showReadout={false}
        xRange={xRange}
        onXRangeChange={handleXRangeChange}
        controlledCursors={controlledCursors}
      />

      {showCursors && (
        <div style={{ overflowX: "auto" }}>
          <table aria-label={t("plot.table.cursorsAria")} style={{ ...PLOT_TABLE, minWidth: 480 }}>
            <colgroup>
              {NOISE_CURSOR_COL_WIDTHS.map((width, idx) => (
                <col key={idx} style={{ width }} />
              ))}
            </colgroup>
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
                <td style={{ ...PLOT_TABLE_LABEL_CELL, fontWeight: 600 }} title={plot.xLabel}>
                  {plot.xLabel}
                </td>
                <td style={PLOT_TABLE_CELL}>{formatSI(readout.x1, "Hz")}</td>
                <td style={PLOT_TABLE_CELL}>{formatSI(readout.x2, "Hz")}</td>
                <td style={PLOT_TABLE_CELL}>{formatSignedSI(readout.dx, "Hz")}</td>
              </tr>
              {readout.traces.map((tr) => (
                <tr key={tr.name}>
                  <td style={PLOT_TABLE_LABEL_CELL} title={tr.name}>
                    <span
                      style={{
                        display: "inline-block",
                        width: 8,
                        height: 8,
                        borderRadius: 2,
                        background: tr.color,
                        marginRight: 6,
                        verticalAlign: "middle",
                      }}
                    />
                    {tr.name}
                  </td>
                  <td style={PLOT_TABLE_CELL}>{tr.v1 !== null ? formatSI(tr.v1, tr.unit) : "—"}</td>
                  <td style={PLOT_TABLE_CELL}>{tr.v2 !== null ? formatSI(tr.v2, tr.unit) : "—"}</td>
                  <td style={PLOT_TABLE_CELL}>
                    {tr.delta !== null ? formatSignedSI(tr.delta, tr.unit) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <NoiseTotalTable noise={noise} />
    </div>
  );
}

function NoiseTotalTable({ noise }: { noise: NoisePlotData }) {
  const t = useT();
  const heading = t("plot.noise.totalHeading", {
    start: formatSI(noise.fStart, "Hz", 2),
    stop: formatSI(noise.fStop, "Hz", 2),
  });
  // Value and unit share one cell (`910,341 nV eff.`), as in the `.op` table: a separate unit
  // column would repeat the unit without the SI prefix of the value.
  const rows = [
    {
      label: t("plot.noise.outputTotalRow", { output: noise.output }),
      value: noise.outputTotal,
      unit: "V",
    },
    {
      label: t("plot.noise.inputTotalRow", { input: noise.inputSource }),
      value: noise.inputTotal,
      unit: noise.inputTotalUnit,
    },
  ];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <div style={{ fontSize: 12, color: UI.muted }}>{heading}</div>
      <div style={{ overflowX: "auto" }}>
        <table aria-label={t("plot.noise.totalTableAria")} style={{ ...PLOT_TABLE, minWidth: 360 }}>
          <colgroup>
            {NOISE_TOTAL_COL_WIDTHS.map((width, idx) => (
              <col key={idx} style={{ width }} />
            ))}
          </colgroup>
          <thead>
            <tr style={{ color: UI.muted }}>
              <th style={PLOT_TABLE_LABEL_CELL}>{t("plot.table.quantity")}</th>
              <th style={PLOT_TABLE_CELL}>{t("plot.panel.opValue")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label}>
                <td style={PLOT_TABLE_LABEL_CELL} title={row.label}>
                  {row.label}
                </td>
                <td style={PLOT_TABLE_CELL}>
                  {row.value !== null
                    ? t("plot.noise.rmsValue", { value: formatSI(row.value, row.unit) })
                    : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
