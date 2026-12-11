import { useEffect, useMemo, useRef, useState } from "react";

import type { SimulationResult } from "../api/client";
import { translateDiagnostic, useLocale, useT } from "../i18n";
import { COLORS, UI, probeName, useEditorStore } from "../store";
import { BodeChart } from "./BodeChart";
import { FftChart } from "./FftChart";
import { MultiTranChart } from "./MultiTranChart";
import { TraceEquationBar, type BrokenEquation, type EquationWarning } from "./TraceEquationBar";
import { saveCsvFile } from "./csvExport";
import {
  activeProbeNames,
  addChartGroup,
  buildBodePlotData,
  buildOpCsv,
  buildPlotData,
  buildRawCsv,
  computeVisibleTraceNames,
  createInitialChartGroups,
  defaultVisibleTraceNames,
  moveTraceToChart,
  pruneTraceChoices,
  reconcileChartGroups,
  removeChartGroup,
  selectLegendTraceNames,
  slicePlotDataForGroup,
  splitChartGroups,
  toggleIsolateTrace,
  ungraduatedSeries,
  withDerivedProbes,
  type BodeGainUnit,
  type BodePlotData,
  type ComputedTraceInput,
  type PlotChartGroup,
  type PlotSeriesMeta,
  type TranPlotData,
} from "./plotData";
import { PLOT_ACTIVE_BTN, PLOT_BTN } from "./plotStyles";
import { formatSI } from "./siFormat";
import { evaluateTraceExpression, type ExpressionContext } from "./traceExpressions";

interface TraceEquationEntry {
  id: string;
  expression: string;
  visible: boolean;
}

const BODE_GAIN_UNIT_KEY = "psice.bodeGainUnit.v1";

function loadBodeGainUnit(): BodeGainUnit {
  try {
    return window.sessionStorage.getItem(BODE_GAIN_UNIT_KEY) === "linear" ? "linear" : "db";
  } catch {
    return "db";
  }
}

function saveBodeGainUnit(unit: BodeGainUnit): void {
  try {
    window.sessionStorage.setItem(BODE_GAIN_UNIT_KEY, unit);
  } catch {
    // Session storage unavailable: keep the choice in React state only.
  }
}

function DiagnosticsList({ result }: { result: SimulationResult }) {
  const t = useT();
  const locale = useLocale();
  const errors = result.errors ?? [];
  const warnings = result.warnings ?? [];
  if (errors.length === 0 && warnings.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
      {errors.map((err, idx) => (
        <div
          key={`err-${idx}`}
          role="alert"
          style={{
            padding: "6px 8px",
            borderRadius: 4,
            border: `1px solid ${UI.error}`,
            background: UI.errorBackground,
            color: UI.error,
          }}
        >
          <strong>{t("plot.panel.errorPrefix")}</strong> {translateDiagnostic(err, locale)}
        </div>
      ))}
      {warnings.map((warn, idx) => (
        <div
          key={`warn-${idx}`}
          style={{
            padding: "6px 8px",
            borderRadius: 4,
            border: `1px solid ${UI.warning}`,
            background: UI.warningBackground,
            color: UI.warning,
          }}
        >
          <strong>{t("plot.panel.warningPrefix")}</strong> {translateDiagnostic(warn, locale)}
        </div>
      ))}
    </div>
  );
}

function OperatingPointTable({
  result,
  probedNames,
}: {
  result: SimulationResult;
  probedNames: ReadonlySet<string>;
}) {
  const t = useT();
  const traces = result.traces ?? [];
  if (traces.length === 0) {
    return <p style={{ color: UI.muted }}>{t("plot.panel.noOp")}</p>;
  }
  return (
    <table
      aria-label={t("plot.panel.opTableAria")}
      style={{
        width: "100%",
        borderCollapse: "collapse",
        fontSize: 12,
        background: UI.panel,
        border: `1px solid ${UI.border}`,
      }}
    >
      <thead>
        <tr style={{ color: UI.muted }}>
          <th
            style={{
              padding: "4px 8px",
              textAlign: "left",
              borderBottom: `1px solid ${UI.border}`,
            }}
          >
            {t("plot.table.quantity")}
          </th>
          <th
            style={{
              padding: "4px 8px",
              textAlign: "right",
              borderBottom: `1px solid ${UI.border}`,
            }}
          >
            {t("plot.panel.opValue")}
          </th>
        </tr>
      </thead>
      <tbody>
        {traces.map((trace) => {
          const val = trace.values[0];
          const probed = probedNames.has(trace.name);
          return (
            <tr
              key={trace.name}
              data-probed={probed ? "true" : undefined}
              style={
                probed
                  ? { background: UI.activeBackground, fontWeight: 600, color: COLORS.selected }
                  : undefined
              }
            >
              <td style={{ padding: "4px 8px", borderBottom: `1px solid ${UI.border}` }}>
                {trace.name}
              </td>
              <td
                style={{
                  padding: "4px 8px",
                  textAlign: "right",
                  borderBottom: `1px solid ${UI.border}`,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {typeof val === "number" ? formatSI(val, trace.unit) : "—"}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function OperatingPointSection({
  result,
  probedNames,
}: {
  result: SimulationResult;
  probedNames: ReadonlySet<string>;
}) {
  const t = useT();
  const hasTraces = (result.traces ?? []).length > 0;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {hasTraces && (
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            onClick={() => void saveCsvFile(buildOpCsv(result), "psice-op.csv")}
            title={t("plot.panel.exportOpCsvTitle")}
            style={PLOT_BTN}
          >
            {t("plot.toolbar.exportCsv")}
          </button>
        </div>
      )}
      <OperatingPointTable result={result} probedNames={probedNames} />
    </div>
  );
}

function TraceLegend({
  series,
  visibleNames,
  probedNames,
  ungraduatedNames,
  onToggle,
  onIsolate,
  onRemoveEquation,
  onClearProbes,
}: {
  series: readonly PlotSeriesMeta[];
  visibleNames: ReadonlySet<string>;
  probedNames: ReadonlySet<string>;
  ungraduatedNames: ReadonlySet<string>;
  onToggle: (name: string) => void;
  onIsolate: (name: string) => void;
  onRemoveEquation?: (name: string) => void;
  onClearProbes: () => void;
}) {
  const t = useT();
  const isolateHint = t("plot.panel.isolateTraceTitle");
  return (
    <div
      role="group"
      aria-label={t("plot.panel.tracesAria")}
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, fontSize: 12 }}
    >
      {series.map((s) => {
        const checked = visibleNames.has(s.name);
        const probed = probedNames.has(s.name);
        const ungraduated = ungraduatedNames.has(s.name);
        const pillStyle = {
          display: "inline-flex",
          alignItems: "center",
          gap: 5,
          padding: s.isEquation ? "2px 6px 2px 8px" : "2px 8px",
          borderRadius: 999,
          borderWidth: 1,
          borderStyle: "solid",
          borderColor: checked ? s.color : UI.border,
          background: checked ? UI.surface : UI.panel,
          color: checked ? COLORS.text : UI.muted,
          fontWeight: probed ? 600 : undefined,
          userSelect: "none" as const,
        };
        const labelContent = (
          <>
            <input
              type="checkbox"
              checked={checked}
              onChange={() => onToggle(s.name)}
              style={{ margin: 0, accentColor: s.color }}
            />
            <span
              style={{
                width: 10,
                height: 3,
                borderRadius: 2,
                background: s.color,
                opacity: checked ? 1 : 0.35,
              }}
            />
            <span>{s.name}</span>
          </>
        );
        const ungraduatedBadge = ungraduated ? (
          <span
            style={{
              fontSize: 10,
              padding: "0 4px",
              borderRadius: 999,
              border: `1px solid ${UI.warning}`,
              background: UI.warningBackground,
              color: UI.warning,
            }}
          >
            {t("plot.chart.ungraduatedBadge")}
          </span>
        ) : null;
        if (s.isEquation && onRemoveEquation) {
          return (
            <span
              key={s.name}
              style={pillStyle}
              title={ungraduated ? t("plot.equation.titleUngraduated") : t("plot.equation.title")}
            >
              <label
                title={`${ungraduated ? t("plot.equation.titleUngraduated") : t("plot.equation.title")} · ${isolateHint}`}
                onDoubleClick={() => onIsolate(s.name)}
                style={{ display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }}
              >
                {labelContent}
              </label>
              {ungraduatedBadge}
              <button
                type="button"
                aria-label={t("plot.equation.removeAria", { name: s.name })}
                title={t("plot.equation.removeTitle")}
                onClick={() => onRemoveEquation(s.name)}
                style={{
                  border: "none",
                  background: "transparent",
                  color: UI.muted,
                  cursor: "pointer",
                  padding: "0 2px",
                  lineHeight: 1,
                  fontSize: 13,
                }}
              >
                ×
              </button>
            </span>
          );
        }
        if (ungraduatedBadge) {
          return (
            <span key={s.name} title={t("plot.chart.ungraduatedTitle")} style={pillStyle}>
              <label
                title={`${t("plot.chart.ungraduatedTitle")} · ${isolateHint}`}
                onDoubleClick={() => onIsolate(s.name)}
                style={{ display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }}
              >
                {labelContent}
              </label>
              {ungraduatedBadge}
            </span>
          );
        }
        return (
          <label
            key={s.name}
            title={probed ? `${t("plot.panel.probedTitle")} · ${isolateHint}` : isolateHint}
            onDoubleClick={() => onIsolate(s.name)}
            style={{ ...pillStyle, cursor: "pointer" }}
          >
            {labelContent}
          </label>
        );
      })}
      {probedNames.size > 0 && (
        <button
          type="button"
          onClick={onClearProbes}
          title={t("plot.panel.clearProbesTitle")}
          style={{
            fontFamily: "inherit",
            fontSize: 11,
            padding: "2px 8px",
            borderRadius: 999,
            border: `1px solid ${UI.border}`,
            background: UI.panel,
            color: UI.muted,
            cursor: "pointer",
          }}
        >
          {t("plot.panel.clearProbes")}
        </button>
      )}
    </div>
  );
}

function CurveSection({
  result,
  series,
  plotData,
  bodeData,
  exprContext,
  equations,
  brokenEquations,
  equationWarnings,
  onAddEquation,
  onToggleEquation,
  onSetEquationsVisibility,
  onRemoveEquationById,
  onRemoveEquationByName,
  labeledTraces,
  gainUnit,
  onGainUnitChange,
  probedTraces,
  probedHistory,
  userChoices,
  onUserChoice,
  onSetUserChoices,
  onClearProbes,
}: {
  result: SimulationResult;
  series: readonly PlotSeriesMeta[];
  plotData: TranPlotData | null;
  bodeData: BodePlotData | null;
  exprContext: ExpressionContext | null;
  equations: readonly TraceEquationEntry[];
  brokenEquations: readonly BrokenEquation[];
  equationWarnings: readonly EquationWarning[];
  onAddEquation: (expression: string) => string | null;
  onToggleEquation: (name: string) => void;
  onSetEquationsVisibility: (visibleNames: ReadonlySet<string>) => void;
  onRemoveEquationById: (id: string) => void;
  onRemoveEquationByName: (name: string) => void;
  labeledTraces: ReadonlySet<string>;
  gainUnit: BodeGainUnit;
  onGainUnitChange: (unit: BodeGainUnit) => void;
  probedTraces: readonly string[];
  probedHistory: ReadonlySet<string>;
  userChoices: ReadonlyMap<string, boolean>;
  onUserChoice: (name: string, nextVisible: boolean) => void;
  onSetUserChoices: (updates: ReadonlyMap<string, boolean>) => void;
  onClearProbes: () => void;
}) {
  const t = useT();
  const probedNames = useMemo(() => activeProbeNames(series, probedTraces), [series, probedTraces]);
  const probesKey = useMemo(() => [...probedNames].sort().join("\0"), [probedNames]);

  // Manual toggles over schematic probes reset whenever the active probes set changes.
  const [toggled, setToggled] = useState<{ forKey: string; names: ReadonlySet<string> }>({
    forKey: probesKey,
    names: new Set(),
  });
  const probeToggles = useMemo(
    () => (toggled.forKey === probesKey ? toggled.names : new Set<string>()),
    [toggled, probesKey],
  );

  const equationNames = useMemo(() => new Set(equations.map((eq) => eq.expression)), [equations]);
  const effectiveChoices = useMemo(() => {
    if (equations.length === 0) return userChoices;
    const next = new Map(userChoices);
    for (const eq of equations) {
      next.set(eq.expression, eq.visible);
    }
    return next;
  }, [userChoices, equations]);

  const visibleNames = useMemo(
    () =>
      computeVisibleTraceNames(series, probedNames, {
        labeledTraces,
        userChoices: effectiveChoices,
        probeToggles,
      }),
    [series, probedNames, labeledTraces, effectiveChoices, probeToggles],
  );

  const defaultNames = useMemo(
    () => defaultVisibleTraceNames(series, labeledTraces),
    [series, labeledTraces],
  );
  const legendSeries = useMemo(() => {
    const allowed = new Set(
      selectLegendTraceNames(
        series.map((s) => s.name),
        defaultNames,
        probedHistory,
        equationNames,
      ),
    );
    return series.filter((s) => allowed.has(s.name));
  }, [series, defaultNames, probedHistory, equationNames]);

  // The chart layout survives re-simulations of the same analysis (traces are reconciled by
  // name) and language changes, restarting only when the X axis changes (e.g. .tran -> .dc).
  const layoutKey = plotData ? `${plotData.xUnit}:${plotData.xLog ? "log" : "lin"}` : "";
  const [chartLayout, setChartLayout] = useState<{ forKey: string; groups: PlotChartGroup[] }>(
    () => ({ forKey: layoutKey, groups: createInitialChartGroups(series) }),
  );
  const setRawChartGroups = (
    update: PlotChartGroup[] | ((prev: PlotChartGroup[]) => PlotChartGroup[]),
  ) =>
    setChartLayout((prev) => {
      const current = prev.forKey === layoutKey ? prev.groups : [];
      return { forKey: layoutKey, groups: typeof update === "function" ? update(current) : update };
    });
  const chartGroups = useMemo(
    () => reconcileChartGroups(chartLayout.forKey === layoutKey ? chartLayout.groups : [], series),
    [chartLayout, layoutKey, series],
  );

  // Snapshot of visible traces saved before isolating a trace via legend double-click.
  const [isolation, setIsolation] = useState<{
    forKey: string;
    snapshot: ReadonlySet<string> | null;
  }>({ forKey: probesKey, snapshot: null });
  const isolationSnapshot = isolation.forKey === probesKey ? isolation.snapshot : null;

  // Double-clicking a <label> fires two checkbox change events before dblclick; keep the
  // pre-toggle visibility and snapshot so dblclick operates on the state from before click 1.
  const preDblClickRef = useRef<{
    traceName: string;
    toggleCount: number;
    timestamp: number;
    visibleBefore: ReadonlySet<string>;
    snapshotBefore: ReadonlySet<string> | null;
  } | null>(null);

  const toggleTrace = (name: string) => {
    const now = Date.now();
    const prev = preDblClickRef.current;
    if (prev && prev.traceName === name && prev.toggleCount === 1 && now - prev.timestamp < 600) {
      preDblClickRef.current = { ...prev, toggleCount: 2, timestamp: now };
    } else {
      preDblClickRef.current = {
        traceName: name,
        toggleCount: 1,
        timestamp: now,
        visibleBefore: new Set(visibleNames),
        snapshotBefore: isolationSnapshot,
      };
    }
    setIsolation({ forKey: probesKey, snapshot: null });

    if (equationNames.has(name)) {
      onToggleEquation(name);
      return;
    }
    if (probedNames.size > 0) {
      setToggled((prevToggled) => {
        const next = new Set(prevToggled.forKey === probesKey ? prevToggled.names : []);
        if (next.has(name)) next.delete(name);
        else next.add(name);
        return { forKey: probesKey, names: next };
      });
      return;
    }
    onUserChoice(name, !visibleNames.has(name));
  };

  const isolateTrace = (name: string) => {
    const pending = preDblClickRef.current;
    const usePreClick =
      pending !== null &&
      pending.traceName === name &&
      pending.toggleCount === 2 &&
      Date.now() - pending.timestamp < 600;
    const baseVisible = usePreClick ? pending.visibleBefore : visibleNames;
    const baseSnapshot = usePreClick ? pending.snapshotBefore : isolationSnapshot;
    preDblClickRef.current = null;

    const allNames = legendSeries.map((s) => s.name);
    const next = toggleIsolateTrace(baseVisible, name, allNames, baseSnapshot);
    setIsolation({ forKey: probesKey, snapshot: next.previousSnapshot });

    if (equations.length > 0) {
      onSetEquationsVisibility(next.visibleNames);
    }
    if (probedNames.size > 0) {
      const nextToggles = new Set<string>();
      for (const s of legendSeries) {
        if (equationNames.has(s.name)) continue;
        if (probedNames.has(s.name) !== next.visibleNames.has(s.name)) {
          nextToggles.add(s.name);
        }
      }
      setToggled({ forKey: probesKey, names: nextToggles });
      return;
    }
    const updates = new Map<string, boolean>();
    for (const s of legendSeries) {
      if (equationNames.has(s.name)) continue;
      updates.set(s.name, next.visibleNames.has(s.name));
    }
    for (const vName of visibleNames) {
      if (!equationNames.has(vName) && !next.visibleNames.has(vName)) {
        updates.set(vName, false);
      }
    }
    onSetUserChoices(updates);
  };

  const handleExportRawCsv = () =>
    void saveCsvFile(buildRawCsv(result), `psice-${result.analysis}-brut.csv`);
  const rawExportHint =
    result.analysis === "ac" ? t("plot.csv.rawHintAc") : t("plot.csv.rawHintAll");

  const handleAddChart = () => {
    setRawChartGroups((prev) => addChartGroup(reconcileChartGroups(prev, series)));
  };

  const handleRemoveChart = (groupId: number) => {
    setRawChartGroups((prev) => removeChartGroup(reconcileChartGroups(prev, series), groupId));
  };

  const handleMoveTrace = (traceName: string, targetGroupId: number) => {
    setRawChartGroups((prev) =>
      moveTraceToChart(reconcileChartGroups(prev, series), traceName, targetGroupId),
    );
  };

  const handleSplitCharts = () => {
    setRawChartGroups(splitChartGroups(series));
  };

  const ungraduatedNames = useMemo(() => {
    if (!plotData) return new Set<string>();
    const names = new Set<string>();
    for (const group of chartGroups) {
      const groupPlot = slicePlotDataForGroup(plotData, group.traceNames, visibleNames);
      if (!groupPlot) continue;
      for (const s of ungraduatedSeries(groupPlot, visibleNames)) {
        names.add(s.name);
      }
    }
    return names;
  }, [plotData, chartGroups, visibleNames]);

  const [showFft, setShowFft] = useState(false);
  const [fftTraceName, setFftTraceName] = useState("");
  const rawTraces = useMemo(() => result.traces ?? [], [result.traces]);
  const canShowFft = result.analysis === "tran" && rawTraces.length > 0;
  const defaultFftTraceName = useMemo(() => {
    if (!canShowFft) return "";
    const rawNames = new Set(rawTraces.map((t) => t.name));
    const firstVisible = series.find((s) => visibleNames.has(s.name) && rawNames.has(s.name));
    return firstVisible?.name ?? rawTraces[0]?.name ?? "";
  }, [canShowFft, rawTraces, series, visibleNames]);
  const effectiveFftTraceName =
    fftTraceName && rawTraces.some((t) => t.name === fftTraceName)
      ? fftTraceName
      : defaultFftTraceName;

  return (
    <>
      <TraceLegend
        series={legendSeries}
        visibleNames={visibleNames}
        probedNames={probedNames}
        ungraduatedNames={ungraduatedNames}
        onToggle={toggleTrace}
        onIsolate={isolateTrace}
        onRemoveEquation={equations.length > 0 ? onRemoveEquationByName : undefined}
        onClearProbes={onClearProbes}
      />
      {plotData && exprContext && (
        <TraceEquationBar
          traces={exprContext.traces}
          axisName={exprContext.axisName}
          axisUnit={exprContext.axisUnit}
          brokenEquations={brokenEquations}
          equationWarnings={equationWarnings}
          onAddEquation={onAddEquation}
          onRemoveEquation={onRemoveEquationById}
        />
      )}
      {canShowFft && (
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            style={showFft ? PLOT_ACTIVE_BTN : PLOT_BTN}
            aria-pressed={showFft}
            onClick={() => setShowFft((prev) => !prev)}
            title={t("plot.fft.toggleTitle")}
          >
            FFT
          </button>
        </div>
      )}
      {bodeData ? (
        <BodeChart
          key={`${bodeData.gain.xValues.length}:${bodeData.gain.xMin}:${bodeData.gain.xMax}`}
          bode={bodeData}
          visibleNames={visibleNames}
          gainUnit={gainUnit}
          onGainUnitChange={onGainUnitChange}
          onExportRawCsv={handleExportRawCsv}
          rawExportHint={rawExportHint}
        />
      ) : plotData ? (
        <MultiTranChart
          key={`${plotData.xValues.length}:${plotData.xMin}:${plotData.xMax}`}
          plotData={plotData}
          visibleNames={visibleNames}
          groups={chartGroups}
          onAddChart={handleAddChart}
          onRemoveChart={handleRemoveChart}
          onMoveTrace={handleMoveTrace}
          onSplitCharts={handleSplitCharts}
          onExportRawCsv={handleExportRawCsv}
          rawExportHint={rawExportHint}
        />
      ) : null}
      {canShowFft && showFft && (
        <FftChart
          result={result}
          selectedTraceName={effectiveFftTraceName}
          onSelectTrace={setFftTraceName}
          onClose={() => setShowFft(false)}
        />
      )}
    </>
  );
}

/**
 * Main Results panel content: displays `.tran`, `.ac` (Bode), `.dc` waveforms,
 * `.op` tables, interactive trace legends, custom trace equations, cursors and diagnostics.
 */
export function PlotPanel() {
  const t = useT();
  const locale = useLocale();
  const simulation = useEditorStore((s) => s.simulation);
  const doc = useEditorStore((s) => s.doc);
  const [bodeGainUnit, setBodeGainUnit] = useState<BodeGainUnit>(loadBodeGainUnit);

  const handleBodeGainUnitChange = (unit: BodeGainUnit) => {
    setBodeGainUnit(unit);
    saveBodeGainUnit(unit);
  };

  const probes = useEditorStore((s) => s.probes);
  const clearProbes = useEditorStore((s) => s.clearProbes);
  const [userChoices, setUserChoices] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [probedHistory, setProbedHistory] = useState<ReadonlySet<string>>(
    () => new Set(useEditorStore.getState().probes.map(probeName)),
  );
  const [equations, setEquations] = useState<TraceEquationEntry[]>([]);
  const nextEquationIdRef = useRef(1);

  // Preserve manual trace visibility choices and probed-signal legend history across re-simulations
  // while those traces still exist (keeping them across failed simulations with no traces, like
  // `keptProbes`); reset only when clearing/opening a document (`simulation === null`).
  useEffect(
    () =>
      useEditorStore.subscribe((state, prevState) => {
        if (state.probes !== prevState.probes && state.probes.length > 0) {
          setProbedHistory((prev) => {
            let changed = false;
            const next = new Set(prev);
            for (const probe of state.probes) {
              const name = probeName(probe);
              if (!next.has(name)) {
                next.add(name);
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        }
        if (state.simulation === prevState.simulation) return;
        if (state.simulation === null) {
          setUserChoices(new Map());
          setEquations([]);
          setProbedHistory(new Set());
          return;
        }
        const nextTraces = state.simulation.result.traces ?? [];
        if (nextTraces.length === 0) return;
        const available = new Set(nextTraces.map((t) => t.name));
        setUserChoices((prev) => pruneTraceChoices(prev, available));
        setProbedHistory((prev) => {
          const next = new Set<string>();
          for (const name of prev) {
            if (available.has(name)) next.add(name);
          }
          for (const probe of state.probes) {
            const name = probeName(probe);
            if (available.has(name)) next.add(name);
          }
          return next.size === prev.size && [...next].every((name) => prev.has(name)) ? prev : next;
        });
      }),
    [],
  );

  const handleUserChoice = (name: string, nextVisible: boolean) => {
    setUserChoices((prev) => {
      const next = new Map(prev);
      next.set(name, nextVisible);
      return next;
    });
  };

  const handleSetUserChoices = (updates: ReadonlyMap<string, boolean>) => {
    setUserChoices((prev) => {
      const next = new Map(prev);
      for (const [name, visible] of updates) {
        next.set(name, visible);
      }
      return next;
    });
  };

  const result = simulation?.result ?? null;
  const isStale = simulation !== null && simulation.doc !== doc;

  const labeledTraces = useMemo(() => {
    const names = new Set<string>();
    for (const comp of simulation?.doc.components ?? []) {
      if (comp.type === "label") {
        const net = (comp.params.net ?? "").trim();
        if (net) names.add(`v(${net})`);
      }
    }
    return names;
  }, [simulation]);

  const probedTraces = useMemo(() => probes.map(probeName), [probes]);
  const probedSet = useMemo(() => new Set(probedTraces), [probedTraces]);
  const effectiveProbedHistory = useMemo(() => {
    if (probedTraces.length === 0) return probedHistory;
    const next = new Set(probedHistory);
    for (const name of probedTraces) next.add(name);
    return next;
  }, [probedHistory, probedTraces]);

  const augmentedResult = useMemo(
    () => (result ? withDerivedProbes(result, probes) : null),
    [result, probes],
  );

  const exprContext = useMemo<ExpressionContext | null>(() => {
    if (!result || (result.analysis !== "tran" && result.analysis !== "dc") || !result.axis) {
      return null;
    }
    return {
      axisName: result.axis.name,
      axisUnit: result.axis.unit,
      axisValues: result.axis.values,
      traces: result.traces ?? [],
    };
  }, [result]);

  const augmentedTraceNames = useMemo(
    () => new Set((augmentedResult?.traces ?? []).map((t) => t.name)),
    [augmentedResult],
  );

  const { computedTraces, brokenEquations, equationWarnings } = useMemo(() => {
    if (!exprContext || equations.length === 0) {
      return {
        computedTraces: [] as ComputedTraceInput[],
        brokenEquations: [] as BrokenEquation[],
        equationWarnings: [] as EquationWarning[],
      };
    }
    const computed: ComputedTraceInput[] = [];
    const broken: BrokenEquation[] = [];
    const warnings: EquationWarning[] = [];
    for (const eq of equations) {
      if (augmentedTraceNames.has(eq.expression)) {
        broken.push({
          id: eq.id,
          expression: eq.expression,
          error: t("plot.equation.duplicate", { name: eq.expression }),
        });
        continue;
      }
      const evalRes = evaluateTraceExpression(eq.expression, exprContext);
      if (evalRes.ok) {
        computed.push({
          name: eq.expression,
          unit: evalRes.value.unit,
          values: evalRes.value.values,
        });
        if (evalRes.value.warnings && evalRes.value.warnings.length > 0) {
          warnings.push({
            id: eq.id,
            expression: eq.expression,
            warning: evalRes.value.warnings.join(" "),
          });
        }
      } else {
        broken.push({ id: eq.id, expression: eq.expression, error: evalRes.error });
      }
    }
    return { computedTraces: computed, brokenEquations: broken, equationWarnings: warnings };
  }, [exprContext, equations, augmentedTraceNames, t]);

  const handleAddEquation = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!trimmed) {
      return t("plot.equation.empty");
    }
    if (!exprContext) {
      return t("plot.equation.noSimulation");
    }
    const existingNames = new Set([
      ...augmentedTraceNames,
      ...equations.map((eq) => eq.expression),
    ]);
    if (existingNames.has(trimmed)) {
      return t("plot.equation.duplicate", { name: trimmed });
    }
    const evalRes = evaluateTraceExpression(trimmed, exprContext);
    if (!evalRes.ok) {
      return evalRes.error;
    }
    const id = `eq-${nextEquationIdRef.current++}`;
    setEquations((prev) => [...prev, { id, expression: trimmed, visible: true }]);
    return null;
  };

  const handleToggleEquation = (name: string) => {
    setEquations((prev) =>
      prev.map((eq) => (eq.expression === name ? { ...eq, visible: !eq.visible } : eq)),
    );
  };

  const handleSetEquationsVisibility = (visible: ReadonlySet<string>) => {
    setEquations((prev) => prev.map((eq) => ({ ...eq, visible: visible.has(eq.expression) })));
  };

  const handleRemoveEquationById = (id: string) => {
    setEquations((prev) => prev.filter((eq) => eq.id !== id));
  };

  const handleRemoveEquationByName = (name: string) => {
    setEquations((prev) => prev.filter((eq) => eq.expression !== name));
  };

  const bodeData = useMemo(
    () => (locale && result?.analysis === "ac" ? buildBodePlotData(result, bodeGainUnit) : null),
    [result, bodeGainUnit, locale],
  );
  const plotData = useMemo(
    () =>
      locale &&
      augmentedResult &&
      (augmentedResult.analysis === "tran" || augmentedResult.analysis === "dc")
        ? buildPlotData(augmentedResult, computedTraces)
        : null,
    [augmentedResult, computedTraces, locale],
  );

  if (!result) {
    return <p style={{ color: UI.muted }}>{t("plot.panel.empty")}</p>;
  }

  const series = bodeData ? bodeData.gain.series : (plotData?.series ?? []);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
      {isStale && (
        <div
          style={{
            padding: "4px 8px",
            borderRadius: 4,
            border: `1px solid ${UI.border}`,
            background: UI.panel,
            color: UI.muted,
            fontSize: 12,
          }}
        >
          {t("plot.panel.stale")}
        </div>
      )}

      <DiagnosticsList result={result} />

      {result.analysis === "op" && (
        <OperatingPointSection result={result} probedNames={probedSet} />
      )}

      {result.analysis !== "op" && (plotData || bodeData) && (
        <CurveSection
          result={result}
          series={series}
          plotData={plotData}
          bodeData={bodeData}
          exprContext={exprContext}
          equations={equations}
          brokenEquations={brokenEquations}
          equationWarnings={equationWarnings}
          onAddEquation={handleAddEquation}
          onToggleEquation={handleToggleEquation}
          onSetEquationsVisibility={handleSetEquationsVisibility}
          onRemoveEquationById={handleRemoveEquationById}
          onRemoveEquationByName={handleRemoveEquationByName}
          labeledTraces={labeledTraces}
          gainUnit={bodeGainUnit}
          onGainUnitChange={handleBodeGainUnitChange}
          probedTraces={probedTraces}
          probedHistory={effectiveProbedHistory}
          userChoices={userChoices}
          onUserChoice={handleUserChoice}
          onSetUserChoices={handleSetUserChoices}
          onClearProbes={clearProbes}
        />
      )}

      {result.analysis !== "op" && !plotData && !bodeData && (result.errors ?? []).length === 0 && (
        <p style={{ color: UI.muted }}>{t("plot.panel.noCurves")}</p>
      )}
    </div>
  );
}
