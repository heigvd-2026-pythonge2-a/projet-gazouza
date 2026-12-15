import { useCallback, useMemo, useState } from "react";

import { useT } from "../i18n";
import { COLORS, UI } from "../store";
import {
  CrossCursorReadoutTable,
  CursorReadoutTable,
  HorizontalCursorReadoutTable,
  MeasurementsTable,
  PlotToolbar,
  TranChart,
  type XRange,
} from "./TranChart";
import { PlotExportButton } from "./PlotExportButton";
import { saveCsvFile } from "./csvExport";
import type { ExportChartSpec } from "./imageExport";
import {
  buildPlotCsv,
  computeTraceMeasurements,
  groupAxesKey,
  slicePlotDataForGroupAxes,
  type MeasurementRange,
  type PlotChartGroup,
  type PlotSeriesMeta,
  type TranPlotData,
} from "./plotData";
import { PLOT_BTN } from "./plotStyles";
import { usePlotCursors } from "./usePlotCursors";

interface MultiTranChartProps {
  plotData: TranPlotData;
  visibleNames: ReadonlySet<string>;
  groups: readonly PlotChartGroup[];
  onAddChart: () => void;
  onRemoveChart: (groupId: number) => void;
  onMoveTrace: (traceName: string, targetGroupId: number) => void;
  onSplitCharts: () => void;
  onExportRawCsv?: () => void;
  rawExportHint?: string;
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
  onExportRawCsv,
  rawExportHint,
}: MultiTranChartProps) {
  const t = useT();
  const groupAxesSignature = groups
    .map((g) => groupAxesKey(plotData, g.traceNames, visibleNames))
    .join("\u0002");
  const groupPlots = useMemo(() => {
    const keys = groupAxesSignature.split("\u0002");
    return groups.map((g, idx) => slicePlotDataForGroupAxes(plotData, g.traceNames, keys[idx]));
  }, [plotData, groups, groupAxesSignature]);

  const allSeriesNames = useMemo(() => plotData.series.map((s) => s.name), [plotData.series]);
  const cursorAxesKey = groupAxesKey(plotData, allSeriesNames, visibleNames);
  const cursorPlotData = useMemo(
    () => slicePlotDataForGroupAxes(plotData, allSeriesNames, cursorAxesKey) ?? plotData,
    [plotData, allSeriesNames, cursorAxesKey],
  );
  const cursors = usePlotCursors({ plotData: cursorPlotData, visibleNames });
  const boundsKey = `${plotData.xUnit}:${plotData.xMin}:${plotData.xMax}`;
  const [rawXRange, setRawXRange] = useState<XRange & { boundsKey: string }>(() => ({
    min: plotData.xMin,
    max: plotData.xMax,
    boundsKey,
  }));
  const xRange = useMemo<XRange>(
    () =>
      rawXRange.boundsKey === boundsKey
        ? { min: rawXRange.min, max: rawXRange.max }
        : { min: plotData.xMin, max: plotData.xMax },
    [rawXRange, boundsKey, plotData.xMin, plotData.xMax],
  );
  const handleXRangeChange = useCallback(
    (next: XRange) => {
      setRawXRange({ ...next, boundsKey });
    },
    [boundsKey],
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
          showCursors: cursors.showCursors && cursors.cursorMode !== "horizontal",
          c1X: cursors.c1X,
          c2X: cursors.c2X,
        },
      ];
    });
  }, [
    t,
    groups,
    groupPlots,
    visibleNames,
    xRange,
    cursors.showCursors,
    cursors.cursorMode,
    cursors.c1X,
    cursors.c2X,
  ]);

  const [measureScope, setMeasureScope] = useState<"all" | "cursors">("all");
  const canUseCursors =
    cursors.showCursors && cursors.cursorMode !== "horizontal" && cursors.c1X !== cursors.c2X;
  const effectiveMeasureScope = canUseCursors ? measureScope : "all";
  const measureRange = useMemo<MeasurementRange | undefined>(
    () =>
      effectiveMeasureScope === "cursors" ? { startX: cursors.c1X, endX: cursors.c2X } : undefined,
    [effectiveMeasureScope, cursors.c1X, cursors.c2X],
  );
  const measurements = useMemo(
    () => computeTraceMeasurements(plotData, visibleNames, measureRange),
    [plotData, visibleNames, measureRange],
  );

  const resetZoom = () => {
    handleXRangeChange({ min: plotData.xMin, max: plotData.xMax });
  };

  const distinctUnitCount = useMemo(
    () => new Set(plotData.series.map((s) => s.unit)).size,
    [plotData.series],
  );
  const canSplit = plotData.series.length >= 2;
  const splitTitle =
    distinctUnitCount === 2 && plotData.hasVoltage && plotData.hasCurrent
      ? t("plot.chart.splitByUnitTitle")
      : distinctUnitCount >= 2
        ? t("plot.chart.splitEachUnitTitle")
        : t("plot.chart.splitEachTitle");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <PlotToolbar
        mode={cursors.mode}
        showCursors={cursors.showCursors}
        cursorMode={cursors.cursorMode}
        onCursorModeChange={cursors.onCursorModeChange}
        onModeChange={cursors.setMode}
        onResetZoom={resetZoom}
        exportCsvDisabled={!plotData.series.some((s) => visibleNames.has(s.name))}
        onExportCsv={() =>
          void saveCsvFile(buildPlotCsv(plotData, visibleNames), t("plot.csv.filenameCurves"))
        }
        onExportRawCsv={onExportRawCsv}
        exportRawCsvDisabled={plotData.series.length === 0 || plotData.xValues.length === 0}
        rawExportHint={rawExportHint}
        onToggleCursors={cursors.onToggleCursors}
        cursorJump={cursors.cursorJump}
        yAxisControls={cursors.yAxisControls}
        exportControls={<PlotExportButton getCharts={getExportCharts} />}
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
            onXRangeChange={handleXRangeChange}
            controlledCursors={cursors.controlledCursors}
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

      {cursors.showCursors && cursors.cursorMode === "vertical" && (
        <CursorReadoutTable
          xLabel={plotData.xLabel}
          xUnit={plotData.xUnit}
          readout={cursors.verticalReadout}
        />
      )}
      {cursors.showCursors && cursors.cursorMode === "horizontal" && (
        <HorizontalCursorReadoutTable readout={cursors.horizontalReadout} />
      )}
      {cursors.showCursors && cursors.cursorMode === "cross" && (
        <CrossCursorReadoutTable
          xLabel={plotData.xLabel}
          xUnit={plotData.xUnit}
          readout={cursors.crossReadout}
        />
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
