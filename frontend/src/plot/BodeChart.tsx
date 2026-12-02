import { useCallback, useMemo, useState } from "react";

import { UI } from "../store";
import { PlotToolbar, TranChart, type InteractionMode, type XRange } from "./TranChart";
import { saveCsvFile } from "./csvExport";
import {
  CURSOR_COLORS,
  buildBodeCsv,
  computeCursorReadout,
  type BodeGainUnit,
  type BodePlotData,
  type CursorTraceDelta,
} from "./plotData";
import { PlotExportButton } from "./PlotExportButton";
import type { ExportChartSpec } from "./imageExport";
import { PLOT_ACTIVE_BTN, PLOT_BTN, PLOT_TABLE_CELL } from "./plotStyles";
import { formatSI, formatSignedSI } from "./siFormat";

interface BodeChartProps {
  bode: BodePlotData;
  visibleNames: ReadonlySet<string>;
  gainUnit?: BodeGainUnit;
  onGainUnitChange?: (unit: BodeGainUnit) => void;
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
}: BodeChartProps) {
  const pointCount = bode.gain.xValues.length;
  const defaultC1 = Math.floor(pointCount * 0.2);
  const defaultC2 = Math.max(defaultC1, Math.floor(pointCount * 0.75));

  const [showCursors, setShowCursors] = useState(true);
  const [mode, setMode] = useState<InteractionMode>("zoom");
  const [c1Index, setC1Index] = useState(defaultC1);
  const [c2Index, setC2Index] = useState(defaultC2);
  const [xRange, setXRange] = useState<XRange>({
    min: bode.gain.xMin,
    max: bode.gain.xMax,
  });

  const handleCursorChange = useCallback((which: "c1" | "c2", idx: number) => {
    if (which === "c1") setC1Index(idx);
    else setC2Index(idx);
  }, []);

  const controlledCursors = useMemo(
    () => ({
      showCursors,
      mode,
      c1Index,
      c2Index,
      onCursorChange: handleCursorChange,
    }),
    [showCursors, mode, c1Index, c2Index, handleCursorChange],
  );

  const gainReadout = useMemo(
    () => computeCursorReadout(bode.gain, c1Index, c2Index, visibleNames),
    [bode.gain, c1Index, c2Index, visibleNames],
  );
  const phaseReadout = useMemo(
    () => computeCursorReadout(bode.phase, c1Index, c2Index, visibleNames),
    [bode.phase, c1Index, c2Index, visibleNames],
  );

  const resetZoom = () => {
    setXRange({ min: bode.gain.xMin, max: bode.gain.xMax });
  };

  const getExportCharts = useCallback(
    (): readonly ExportChartSpec[] => [
      {
        id: "gain",
        title: bode.gain.leftAxis?.label ?? "Gain",
        plotData: bode.gain,
        visibleNames,
        xRange,
        showCursors,
        c1Index,
        c2Index,
      },
      {
        id: "phase",
        title: bode.phase.leftAxis?.label ?? "Phase (°)",
        plotData: bode.phase,
        visibleNames,
        xRange,
        showCursors,
        c1Index,
        c2Index,
      },
    ],
    [bode.gain, bode.phase, visibleNames, xRange, showCursors, c1Index, c2Index],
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
            if (prev) setMode("zoom");
            return !prev;
          })
        }
        exportCsvDisabled={!bode.gain.series.some((s) => visibleNames.has(s.name))}
        onExportCsv={() => void saveCsvFile(buildBodeCsv(bode, visibleNames), "psice-bode.csv")}
        resetTitle="Revenir à toute la plage de fréquences"
        extraControls={
          onGainUnitChange ? (
            <div role="group" aria-label="Unité du gain" style={{ display: "inline-flex", gap: 4 }}>
              <button
                type="button"
                style={gainUnit === "db" ? PLOT_ACTIVE_BTN : PLOT_BTN}
                aria-pressed={gainUnit === "db"}
                onClick={() => onGainUnitChange("db")}
                title="Afficher le gain en décibels (20·log10(|H|))"
              >
                dB
              </button>
              <button
                type="button"
                style={gainUnit === "linear" ? PLOT_ACTIVE_BTN : PLOT_BTN}
                aria-pressed={gainUnit === "linear"}
                onClick={() => onGainUnitChange("linear")}
                title="Afficher le gain linéaire (|H| en V/V)"
              >
                Linéaire (V/V)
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
        onXRangeChange={setXRange}
        controlledCursors={controlledCursors}
      />

      <TranChart
        plotData={bode.phase}
        visibleNames={visibleNames}
        height={175}
        showControls={false}
        showReadout={false}
        xRange={xRange}
        onXRangeChange={setXRange}
        controlledCursors={controlledCursors}
      />

      {showCursors && (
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
                <th style={{ ...PLOT_TABLE_CELL, textAlign: "left" }}>Grandeur</th>
                <th style={{ ...PLOT_TABLE_CELL, color: CURSOR_COLORS.c1 }}>Curseur 1</th>
                <th style={{ ...PLOT_TABLE_CELL, color: CURSOR_COLORS.c2 }}>Curseur 2</th>
                <th style={PLOT_TABLE_CELL}>Écart (Δ)</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td style={{ ...PLOT_TABLE_CELL, textAlign: "left", fontWeight: 600 }}>
                  {bode.gain.xLabel}
                </td>
                <td style={{ ...PLOT_TABLE_CELL, textAlign: "left" }}>f</td>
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
  return (
    <>
      <tr>
        <td style={{ ...PLOT_TABLE_CELL, textAlign: "left" }}>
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
        <td style={{ ...PLOT_TABLE_CELL, textAlign: "left", color: UI.muted }}>Gain</td>
        <td style={PLOT_TABLE_CELL}>{gain.v1 !== null ? formatSI(gain.v1, gain.unit) : "—"}</td>
        <td style={PLOT_TABLE_CELL}>{gain.v2 !== null ? formatSI(gain.v2, gain.unit) : "—"}</td>
        <td style={PLOT_TABLE_CELL}>
          {gain.delta !== null ? formatSignedSI(gain.delta, gain.unit) : "—"}
        </td>
      </tr>
      {phase && (
        <tr>
          <td style={{ ...PLOT_TABLE_CELL, textAlign: "left", color: UI.muted }} />
          <td style={{ ...PLOT_TABLE_CELL, textAlign: "left", color: UI.muted }}>Phase</td>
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
