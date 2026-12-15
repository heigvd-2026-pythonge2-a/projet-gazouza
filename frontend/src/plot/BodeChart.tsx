import { useCallback, useMemo, useState } from "react";

import { useT } from "../i18n";
import { UI } from "../store";
import {
  PlotToolbar,
  TranChart,
  type InteractionMode,
  type PlotMarker,
  type XRange,
} from "./TranChart";
import { saveCsvFile } from "./csvExport";
import {
  CURSOR_COLORS,
  buildBodeCsv,
  computeBodeMeasurements,
  computeCursorReadout,
  dbToLinear,
  type BodeGainUnit,
  type BodePlotData,
  type BodeTraceMeasurement,
  type CursorTargetSeries,
  type CursorTraceDelta,
  type PlotUnit,
} from "./plotData";
import { PlotExportButton } from "./PlotExportButton";
import type { ExportChartSpec } from "./imageExport";
import {
  PLOT_ACTIVE_BTN,
  PLOT_BTN,
  PLOT_TABLE,
  PLOT_TABLE_CELL,
  PLOT_TABLE_LABEL_CELL,
} from "./plotStyles";
import { useCursorNavigation } from "./useCursorNavigation";
import { formatSI, formatSignedSI } from "./siFormat";

const BODE_CURSOR_COL_WIDTHS = ["22%", "12%", "22%", "22%", "22%"] as const;
const BODE_MEAS_COL_WIDTHS = ["24%", "22%", "32%", "22%"] as const;

interface BodeChartProps {
  bode: BodePlotData;
  visibleNames: ReadonlySet<string>;
  gainUnit?: BodeGainUnit;
  onGainUnitChange?: (unit: BodeGainUnit) => void;
  onExportRawCsv?: () => void;
  rawExportHint?: string;
}

/**
 * Linked Bode diagram for `.ac` analysis: Gain (`dB` or linear `V/V`) above Phase (°) on a
 * logarithmic frequency axis, sharing zoom and dual cursors across both charts.
 */
export function BodeChart({
  bode,
  visibleNames,
  gainUnit = "db",
  onGainUnitChange,
  onExportRawCsv,
  rawExportHint,
}: BodeChartProps) {
  const t = useT();
  const pointCount = bode.gain.xValues.length;
  const defaultC1Idx = Math.floor(pointCount * 0.2);
  const defaultC2Idx = Math.max(defaultC1Idx, Math.floor(pointCount * 0.75));
  const defaultC1X = bode.gain.xValues[defaultC1Idx] ?? bode.gain.xMin;
  const defaultC2X = bode.gain.xValues[defaultC2Idx] ?? bode.gain.xMax;

  const [showCursors, setShowCursors] = useState(true);
  const [mode, setMode] = useState<InteractionMode>("zoom");
  const boundsKey = `${bode.gain.xUnit}:${bode.gain.xMin}:${bode.gain.xMax}`;
  const [rawC1, setRawC1] = useState<{ x: number; boundsKey: string }>(() => ({
    x: defaultC1X,
    boundsKey,
  }));
  const [rawC2, setRawC2] = useState<{ x: number; boundsKey: string }>(() => ({
    x: defaultC2X,
    boundsKey,
  }));
  const [rawXRange, setRawXRange] = useState<XRange & { boundsKey: string }>(() => ({
    min: bode.gain.xMin,
    max: bode.gain.xMax,
    boundsKey,
  }));
  const xRange = useMemo<XRange>(
    () =>
      rawXRange.boundsKey === boundsKey
        ? { min: rawXRange.min, max: rawXRange.max }
        : { min: bode.gain.xMin, max: bode.gain.xMax },
    [rawXRange, boundsKey, bode.gain.xMin, bode.gain.xMax],
  );
  const handleXRangeChange = useCallback(
    (next: XRange) => {
      setRawXRange({ ...next, boundsKey });
    },
    [boundsKey],
  );

  const c1X =
    rawC1.boundsKey === boundsKey && rawC1.x >= bode.gain.xMin && rawC1.x <= bode.gain.xMax
      ? rawC1.x
      : defaultC1X;
  const c2X =
    rawC2.boundsKey === boundsKey && rawC2.x >= bode.gain.xMin && rawC2.x <= bode.gain.xMax
      ? rawC2.x
      : defaultC2X;

  const targetSeries = useMemo<CursorTargetSeries[]>(() => {
    const list: CursorTargetSeries[] = [];
    for (const pane of [bode.gain, bode.phase]) {
      for (const s of pane.series) {
        if (!visibleNames.has(s.name)) continue;
        const yValues = pane.data[s.seriesIndex];
        if (!yValues) continue;
        list.push({
          name: s.name,
          unit: s.unit,
          xValues: pane.xValues,
          yValues,
          xLog: pane.xLog,
        });
      }
    }
    return list;
  }, [bode, visibleNames]);

  const availableYUnits = useMemo<PlotUnit[]>(() => {
    const units: PlotUnit[] = [];
    if (bode.gain.leftAxis) units.push(bode.gain.leftAxis.scale);
    if (bode.gain.rightAxis && !units.includes(bode.gain.rightAxis.scale)) {
      units.push(bode.gain.rightAxis.scale);
    }
    if (!units.includes("°")) units.push("°");
    return units;
  }, [bode.gain.leftAxis, bode.gain.rightAxis]);

  const handleMoveCursor = useCallback(
    (which: "c1" | "c2", x: number) => {
      if (which === "c1") setRawC1({ x, boundsKey });
      else setRawC2({ x, boundsKey });
    },
    [boundsKey],
  );

  const cursorNav = useCursorNavigation({
    xUnit: bode.gain.xUnit,
    xMin: bode.gain.xMin,
    xMax: bode.gain.xMax,
    c1X,
    c2X,
    onMoveCursor: handleMoveCursor,
    targetSeries,
    availableYUnits,
    placeholder:
      gainUnit === "linear"
        ? t("plot.cursor.placeholder.bodeLinear")
        : t("plot.cursor.placeholder.bodeDb"),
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

  const gainReadout = useMemo(
    () => computeCursorReadout(bode.gain, c1X, c2X, visibleNames),
    [bode.gain, c1X, c2X, visibleNames],
  );
  const phaseReadout = useMemo(
    () => computeCursorReadout(bode.phase, c1X, c2X, visibleNames),
    [bode.phase, c1X, c2X, visibleNames],
  );

  const bodeMeasurements = useMemo(
    () => computeBodeMeasurements(bode, visibleNames),
    [bode, visibleNames],
  );

  const cutoffMarkers = useMemo<PlotMarker[]>(() => {
    const unitByName = new Map(bode.gain.series.map((s) => [s.name, s.unit]));
    const fallbackAxis: PlotUnit = gainUnit === "linear" ? "V/V" : "dB";
    const list: PlotMarker[] = [];
    for (const m of bodeMeasurements) {
      if (m.maxGainDb === null || m.cutoffFreqsHz.length === 0) continue;
      const cutoffDb = m.maxGainDb - 3;
      const yAxis = unitByName.get(m.name) ?? fallbackAxis;
      const y = yAxis === "dB" ? cutoffDb : dbToLinear(cutoffDb);
      for (const freq of m.cutoffFreqsHz) {
        list.push({
          x: freq,
          y,
          yAxis,
          color: m.color,
          label: formatSI(freq, "Hz", 2),
        });
      }
    }
    return list;
  }, [bode.gain.series, bodeMeasurements, gainUnit]);

  const resetZoom = () => {
    handleXRangeChange({ min: bode.gain.xMin, max: bode.gain.xMax });
  };

  const getExportCharts = useCallback(
    (): readonly ExportChartSpec[] => [
      {
        id: "gain",
        title: bode.gain.leftAxis?.label ?? bode.gain.rightAxis?.label ?? t("plot.axis.gainShort"),
        plotData: bode.gain,
        visibleNames,
        xRange,
        showCursors,
        c1X,
        c2X,
      },
      {
        id: "phase",
        title: bode.phase.leftAxis?.label ?? t("plot.axis.phase"),
        plotData: bode.phase,
        visibleNames,
        xRange,
        showCursors,
        c1X,
        c2X,
      },
    ],
    [bode.gain, bode.phase, visibleNames, xRange, showCursors, c1X, c2X, t],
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
        exportCsvDisabled={!bode.gain.series.some((s) => visibleNames.has(s.name))}
        onExportCsv={() => void saveCsvFile(buildBodeCsv(bode, visibleNames), "psice-bode.csv")}
        onExportRawCsv={onExportRawCsv}
        exportRawCsvDisabled={bode.gain.series.length === 0 || bode.gain.xValues.length === 0}
        rawExportHint={rawExportHint}
        resetTitle={t("plot.toolbar.resetZoomFreqTitle")}
        cursorJump={cursorNav.controls}
        extraControls={
          onGainUnitChange ? (
            <div
              role="group"
              aria-label={t("plot.bode.gainUnitAria")}
              style={{ display: "inline-flex", gap: 4 }}
            >
              <button
                type="button"
                style={gainUnit === "db" ? PLOT_ACTIVE_BTN : PLOT_BTN}
                aria-pressed={gainUnit === "db"}
                onClick={() => onGainUnitChange("db")}
                title={t("plot.bode.dbTitle")}
              >
                dB
              </button>
              <button
                type="button"
                style={gainUnit === "linear" ? PLOT_ACTIVE_BTN : PLOT_BTN}
                aria-pressed={gainUnit === "linear"}
                onClick={() => onGainUnitChange("linear")}
                title={t("plot.bode.linearTitle")}
              >
                {t("plot.bode.linear")}
              </button>
            </div>
          ) : undefined
        }
        exportControls={<PlotExportButton getCharts={getExportCharts} filenameBase="bode" />}
      />

      <TranChart
        plotData={bode.gain}
        visibleNames={visibleNames}
        height={175}
        showControls={false}
        showReadout={false}
        xRange={xRange}
        onXRangeChange={handleXRangeChange}
        controlledCursors={controlledCursors}
        markers={cutoffMarkers}
      />

      <TranChart
        plotData={bode.phase}
        visibleNames={visibleNames}
        height={175}
        showControls={false}
        showReadout={false}
        xRange={xRange}
        onXRangeChange={handleXRangeChange}
        controlledCursors={controlledCursors}
      />

      {showCursors && (
        <div style={{ overflowX: "auto" }}>
          <table aria-label={t("plot.table.cursorsAria")} style={{ ...PLOT_TABLE, minWidth: 560 }}>
            <colgroup>
              {BODE_CURSOR_COL_WIDTHS.map((width, idx) => (
                <col key={idx} style={{ width }} />
              ))}
            </colgroup>
            <thead>
              <tr style={{ color: UI.muted }}>
                <th style={PLOT_TABLE_LABEL_CELL}>{t("plot.table.signal")}</th>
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
                <td style={{ ...PLOT_TABLE_LABEL_CELL, fontWeight: 600 }} title={bode.gain.xLabel}>
                  {bode.gain.xLabel}
                </td>
                <td style={PLOT_TABLE_LABEL_CELL} title="f">
                  f
                </td>
                <td style={PLOT_TABLE_CELL}>{formatSI(gainReadout.x1, "Hz")}</td>
                <td style={PLOT_TABLE_CELL}>{formatSI(gainReadout.x2, "Hz")}</td>
                <td style={PLOT_TABLE_CELL}>{formatSignedSI(gainReadout.dx, "Hz")}</td>
              </tr>
              {gainReadout.traces.map((g, idx) => (
                <BodeTraceRows key={g.name} gain={g} phase={phaseReadout.traces[idx]} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <BodeMeasurementsTable measurements={bodeMeasurements} />
    </div>
  );
}

function BodeMeasurementsTable({
  measurements,
}: {
  measurements: readonly BodeTraceMeasurement[];
}) {
  const t = useT();
  if (measurements.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <span style={{ fontWeight: 600, color: UI.muted, fontSize: 12 }}>
        {t("plot.bode.measurements.title")}
      </span>
      <div style={{ overflowX: "auto" }}>
        <table
          aria-label={t("plot.bode.measurements.tableAria")}
          style={{ ...PLOT_TABLE, minWidth: 480 }}
        >
          <colgroup>
            {BODE_MEAS_COL_WIDTHS.map((width, idx) => (
              <col key={idx} style={{ width }} />
            ))}
          </colgroup>
          <thead>
            <tr style={{ color: UI.muted }}>
              <th style={PLOT_TABLE_LABEL_CELL}>{t("plot.table.signal")}</th>
              <th style={PLOT_TABLE_CELL}>{t("plot.bode.measurements.maxGain")}</th>
              <th style={PLOT_TABLE_CELL}>{t("plot.bode.measurements.cutoff")}</th>
              <th style={PLOT_TABLE_CELL}>{t("plot.bode.measurements.bandwidth")}</th>
            </tr>
          </thead>
          <tbody>
            {measurements.map((m) => {
              const cutoffText =
                m.cutoffFreqsHz.length > 0
                  ? m.cutoffFreqsHz.map((f) => formatSI(f, "Hz")).join(" / ")
                  : "—";
              return (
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
                  <td style={PLOT_TABLE_CELL}>
                    {m.maxGainDb !== null ? formatSI(m.maxGainDb, "dB") : "—"}
                  </td>
                  <td style={PLOT_TABLE_CELL} title={cutoffText}>
                    {cutoffText}
                  </td>
                  <td style={PLOT_TABLE_CELL}>
                    {m.bandwidthHz !== null ? formatSI(m.bandwidthHz, "Hz") : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function BodeTraceRows({
  gain,
  phase,
}: {
  gain: CursorTraceDelta;
  phase: CursorTraceDelta | undefined;
}) {
  const t = useT();
  const gainLabel = t("plot.axis.gainShort");
  const phaseLabel = t("plot.axis.phaseShort");
  return (
    <>
      <tr>
        <td style={PLOT_TABLE_LABEL_CELL} title={gain.name}>
          <span
            style={{
              display: "inline-block",
              width: 8,
              height: 8,
              borderRadius: "50%",
              background: gain.color,
              marginRight: 6,
            }}
          />
          {gain.name}
        </td>
        <td style={{ ...PLOT_TABLE_LABEL_CELL, color: UI.muted }} title={gainLabel}>
          {gainLabel}
        </td>
        <td style={PLOT_TABLE_CELL}>{gain.v1 !== null ? formatSI(gain.v1, gain.unit) : "—"}</td>
        <td style={PLOT_TABLE_CELL}>{gain.v2 !== null ? formatSI(gain.v2, gain.unit) : "—"}</td>
        <td style={PLOT_TABLE_CELL}>
          {gain.delta !== null ? formatSignedSI(gain.delta, gain.unit) : "—"}
        </td>
      </tr>
      {phase && (
        <tr>
          <td style={{ ...PLOT_TABLE_LABEL_CELL, color: UI.muted }} />
          <td style={{ ...PLOT_TABLE_LABEL_CELL, color: UI.muted }} title={phaseLabel}>
            {phaseLabel}
          </td>
          <td style={PLOT_TABLE_CELL}>{phase.v1 !== null ? formatSI(phase.v1, "°") : "—"}</td>
          <td style={PLOT_TABLE_CELL}>{phase.v2 !== null ? formatSI(phase.v2, "°") : "—"}</td>
          <td style={PLOT_TABLE_CELL}>
            {phase.delta !== null ? formatSignedSI(phase.delta, "°") : "—"}
          </td>
        </tr>
      )}
    </>
  );
}
