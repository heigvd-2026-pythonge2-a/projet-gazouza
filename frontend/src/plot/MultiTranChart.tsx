import { useCallback, useMemo, useState } from "react";

import { useT } from "../i18n";
import { COLORS, UI } from "../store";
import {
  CursorReadoutTable,
  MeasurementsTable,
  PlotToolbar,
  TranChart,
  type InteractionMode,
  type XRange,
} from "./TranChart";
import { PlotExportButton } from "./PlotExportButton";
import { saveCsvFile } from "./csvExport";
import type { ExportChartSpec } from "./imageExport";
import {
  buildPlotCsv,
  computeCursorReadout,
  computeTraceMeasurements,
  slicePlotDataForGroup,
  type CursorTargetSeries,
  type MeasurementRange,
  type PlotChartGroup,
  type PlotSeriesMeta,
  type PlotUnit,
  type TranPlotData,
} from "./plotData";
import { PLOT_BTN } from "./plotStyles";
import { useCursorNavigation } from "./useCursorNavigation";

interface MultiTranChartProps {
  plotData: TranPlotData;
  visibleNames: ReadonlySet<string>;
  groups: readonly PlotChartGroup[];
  onAddChart: () => void;
  onRemoveChart: (groupId: number) => void;
  onMoveTrace: (traceName: string, targetGroupId: number) => void;
  onSplitCharts: () => void;
}

function ChartPaneHeader({
  chartIndex,
  group,
  series,
  visibleNames,
  canClose,
  onMoveTrace,
  onRemoveChart,
}: {
  chartIndex: number;
  group: PlotChartGroup;
  series: readonly PlotSeriesMeta[];
  visibleNames: ReadonlySet<string>;
  canClose: boolean;
  onMoveTrace: (traceName: string, targetGroupId: number) => void;
  onRemoveChart: (groupId: number) => void;
}) {
  const t = useT();
  const assignedSet = useMemo(() => new Set(group.traceNames), [group.traceNames]);

  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 6,
        padding: "4px 8px",
        borderRadius: 6,
        border: `1px solid ${UI.border}`,
        background: UI.panel,
        fontSize: 12,
      }}
    >
      <span style={{ fontWeight: 600, color: COLORS.text }}>
        {t("plot.chart.title", { index: chartIndex + 1 })}
      </span>
      <div
        role="group"
        aria-label={t("plot.chart.tracesAria", { index: chartIndex + 1 })}
        style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}
      >
        {series.map((s) => {
          const assigned = assignedSet.has(s.name);
          const isVisible = visibleNames.has(s.name);
          return (
            <button
              key={s.name}
              type="button"
              disabled={assigned}
              aria-pressed={assigned}
              onClick={() => onMoveTrace(s.name, group.id)}
              title={
                assigned
                  ? t("plot.chart.alreadyOnChart", { name: s.name })
                  : t("plot.chart.moveToChart", { name: s.name, index: chartIndex + 1 })
              }
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontFamily: "inherit",
                fontSize: 11,
                height: 22,
                padding: "0 7px",
                borderRadius: 999,
                borderWidth: 1,
                borderStyle: "solid",
                borderColor: assigned ? s.color : UI.border,
                background: assigned ? UI.surface : UI.panel,
                color: assigned ? COLORS.text : UI.muted,
                fontWeight: assigned ? 600 : 400,
                opacity: isVisible ? 1 : 0.55,
                cursor: assigned ? "default" : "pointer",
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 3,
                  borderRadius: 2,
                  background: s.color,
                  opacity: assigned ? 1 : 0.45,
                }}
              />
              <span>{s.name}</span>
            </button>
          );
        })}
      </div>
      {canClose && (
        <button
          type="button"
          style={{ ...PLOT_BTN, height: 22, fontSize: 11, marginLeft: "auto" }}
          onClick={() => onRemoveChart(group.id)}
          title={t("plot.chart.closeTitle")}
        >
          {t("plot.chart.close")}
        </button>
      )}
    </div>
  );
}

/**
 * One or more stacked `.tran` / `.dc` charts sharing a single toolbar, synchronized X zoom,
 * synchronized dual cursors, and unified cursor readout table.
 */
export function MultiTranChart({
  plotData,
  visibleNames,
  groups,
  onAddChart,
  onRemoveChart,
  onMoveTrace,
  onSplitCharts,
}: MultiTranChartProps) {
  const t = useT();
  const pointCount = plotData.xValues.length;
  const defaultC1Idx = Math.floor(pointCount * 0.2);
  const defaultC2Idx = Math.max(defaultC1Idx, Math.floor(pointCount * 0.75));
  const defaultC1X = plotData.xValues[defaultC1Idx] ?? plotData.xMin;
  const defaultC2X = plotData.xValues[defaultC2Idx] ?? plotData.xMax;

  const [showCursors, setShowCursors] = useState(true);
  const [mode, setMode] = useState<InteractionMode>("zoom");
  const [rawC1X, setRawC1X] = useState(defaultC1X);
  const [rawC2X, setRawC2X] = useState(defaultC2X);
  const [xRange, setXRange] = useState<XRange>({
    min: plotData.xMin,
    max: plotData.xMax,
  });

  // Cursors are continuous X positions (#243), shared by every chart.
  const c1X = rawC1X >= plotData.xMin && rawC1X <= plotData.xMax ? rawC1X : defaultC1X;
  const c2X = rawC2X >= plotData.xMin && rawC2X <= plotData.xMax ? rawC2X : defaultC2X;

  const handleMoveCursor = useCallback((which: "c1" | "c2", x: number) => {
    if (which === "c1") setRawC1X(x);
    else setRawC2X(x);
  }, []);

  // Typed positions or levels search every visible trace, whichever chart shows it.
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
  const cursorNav = useCursorNavigation({
    xUnit: plotData.xUnit,
    xMin: plotData.xMin,
    xMax: plotData.xMax,
    c1X,
    c2X,
    onMoveCursor: handleMoveCursor,
    targetSeries,
    availableYUnits,
    placeholder:
      plotData.xUnit === "s"
        ? t("plot.cursor.placeholder.time")
        : plotData.xUnit === "A"
          ? t("plot.cursor.placeholder.current")
          : t("plot.cursor.placeholder.voltage"),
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

  const groupPlots = useMemo(
    () => groups.map((g) => slicePlotDataForGroup(plotData, g.traceNames)),
    [plotData, groups],
  );

  // One image panel per non-empty chart, with the shared X range and cursors.
  const getExportCharts = useCallback((): readonly ExportChartSpec[] => {
    const multiple = groups.length > 1;
    return groups.flatMap((group, idx) => {
      const groupPlot = groupPlots[idx];
      if (!groupPlot) return [];
      return [
        {
          id: multiple ? `chart-${group.id}` : "main",
          title: multiple ? t("plot.chart.title", { index: idx + 1 }) : undefined,
          plotData: groupPlot,
          visibleNames,
          xRange,
          showCursors,
          c1X,
          c2X,
        },
      ];
    });
  }, [groups, groupPlots, visibleNames, xRange, showCursors, c1X, c2X, t]);

  const readout = useMemo(
    () => computeCursorReadout(plotData, c1X, c2X, visibleNames),
    [plotData, c1X, c2X, visibleNames],
  );

  const [measureScope, setMeasureScope] = useState<"all" | "cursors">("all");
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
    setXRange({ min: plotData.xMin, max: plotData.xMax });
  };

  const canSplit = plotData.series.length >= 2;
  const splitTitle =
    plotData.hasVoltage && plotData.hasCurrent
      ? t("plot.chart.splitByUnitTitle")
      : t("plot.chart.splitEachTitle");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <PlotToolbar
        mode={mode}
        showCursors={showCursors}
        onModeChange={setMode}
        onResetZoom={resetZoom}
        exportCsvDisabled={!plotData.series.some((s) => visibleNames.has(s.name))}
        onExportCsv={() =>
          void saveCsvFile(buildPlotCsv(plotData, visibleNames), "psice-courbes.csv")
        }
        onToggleCursors={() =>
          setShowCursors((prev) => {
            if (prev) {
              setMode("zoom");
              cursorNav.clearError();
            }
            return !prev;
          })
        }
        cursorJump={cursorNav.controls}
        exportControls={<PlotExportButton getCharts={getExportCharts} filenameBase="courbes" />}
        extraControls={
          <div style={{ display: "inline-flex", flexWrap: "wrap", gap: 6 }}>
            <button
              type="button"
              style={PLOT_BTN}
              onClick={onAddChart}
              title={t("plot.chart.addTitle")}
            >
              {t("plot.chart.add")}
            </button>
            {canSplit && (
              <button type="button" style={PLOT_BTN} onClick={onSplitCharts} title={splitTitle}>
                {t("plot.chart.split")}
              </button>
            )}
          </div>
        }
      />

      {groups.map((group, idx) => {
        const groupPlot = groupPlots[idx] ?? null;
        const chartBody = groupPlot ? (
          <TranChart
            plotData={groupPlot}
            visibleNames={visibleNames}
            showControls={false}
            showReadout={false}
            xRange={xRange}
            onXRangeChange={setXRange}
            controlledCursors={controlledCursors}
          />
        ) : (
          <div
            style={{
              minHeight: 88,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "12px 16px",
              borderRadius: 6,
              border: `1px dashed ${UI.border}`,
              background: UI.surface,
              color: UI.muted,
              fontSize: 12,
              textAlign: "center",
            }}
          >
            {t("plot.chart.empty")}
          </div>
        );

        const showHeader = groups.length > 1;
        return (
          <div
            key={group.id}
            role={showHeader ? "region" : undefined}
            aria-label={showHeader ? t("plot.chart.title", { index: idx + 1 }) : undefined}
            style={showHeader ? { display: "flex", flexDirection: "column", gap: 4 } : undefined}
          >
            {showHeader && (
              <ChartPaneHeader
                chartIndex={idx}
                group={group}
                series={plotData.series}
                visibleNames={visibleNames}
                canClose={idx > 0}
                onMoveTrace={onMoveTrace}
                onRemoveChart={onRemoveChart}
              />
            )}
            {chartBody}
          </div>
        );
      })}

      {showCursors && (
        <CursorReadoutTable xLabel={plotData.xLabel} xUnit={plotData.xUnit} readout={readout} />
      )}

      <MeasurementsTable
        measurements={measurements}
        showRiseTime={plotData.xUnit === "s"}
        scope={effectiveMeasureScope}
        canUseCursors={canUseCursors}
        onScopeChange={setMeasureScope}
      />
    </div>
  );
}
