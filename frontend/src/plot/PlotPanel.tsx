import { useEffect, useMemo, useState } from "react";

import type { SimulationResult } from "../api/client";
import { translateDiagnostic, useLocale, useT } from "../i18n";
import { COLORS, UI, probeName, useEditorStore } from "../store";
import { BodeChart } from "./BodeChart";
import { MultiTranChart } from "./MultiTranChart";
import { saveCsvFile } from "./csvExport";
import {
  activeProbeNames,
  addChartGroup,
  buildBodePlotData,
  buildOpCsv,
  buildPlotData,
  computeVisibleTraceNames,
  createInitialChartGroups,
  moveTraceToChart,
  pruneTraceChoices,
  reconcileChartGroups,
  removeChartGroup,
  splitChartGroups,
  withDifferentialProbes,
  type BodeGainUnit,
  type BodePlotData,
  type PlotChartGroup,
  type PlotSeriesMeta,
  type TranPlotData,
} from "./plotData";
import { PLOT_BTN } from "./plotStyles";
import { formatSI } from "./siFormat";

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
  onToggle,
  onClearProbes,
}: {
  series: readonly PlotSeriesMeta[];
  visibleNames: ReadonlySet<string>;
  probedNames: ReadonlySet<string>;
  onToggle: (name: string) => void;
  onClearProbes: () => void;
}) {
  const t = useT();
  return (
    <div
      role="group"
      aria-label={t("plot.panel.tracesAria")}
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, fontSize: 12 }}
    >
      {series.map((s) => {
        const checked = visibleNames.has(s.name);
        const probed = probedNames.has(s.name);
        return (
          <label
            key={s.name}
            title={probed ? t("plot.panel.probedTitle") : undefined}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "2px 8px",
              borderRadius: 999,
              border: `1px solid ${checked ? s.color : UI.border}`,
              background: checked ? UI.surface : UI.panel,
              color: checked ? COLORS.text : UI.muted,
              fontWeight: probed ? 600 : undefined,
              cursor: "pointer",
              userSelect: "none",
            }}
          >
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
  series,
  plotData,
  bodeData,
  labeledTraces,
  gainUnit,
  onGainUnitChange,
  probedTraces,
  userChoices,
  onUserChoice,
  onClearProbes,
}: {
  series: readonly PlotSeriesMeta[];
  plotData: TranPlotData | null;
  bodeData: BodePlotData | null;
  labeledTraces: ReadonlySet<string>;
  gainUnit: BodeGainUnit;
  onGainUnitChange: (unit: BodeGainUnit) => void;
  probedTraces: readonly string[];
  userChoices: ReadonlyMap<string, boolean>;
  onUserChoice: (name: string, nextVisible: boolean) => void;
  onClearProbes: () => void;
}) {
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

  const visibleNames = useMemo(
    () =>
      computeVisibleTraceNames(series, probedNames, {
        labeledTraces,
        userChoices,
        probeToggles,
      }),
    [series, probedNames, labeledTraces, userChoices, probeToggles],
  );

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

  const toggleTrace = (name: string) => {
    if (probedNames.size > 0) {
      setToggled((prev) => {
        const next = new Set(prev.forKey === probesKey ? prev.names : []);
        if (next.has(name)) next.delete(name);
        else next.add(name);
        return { forKey: probesKey, names: next };
      });
      return;
    }
    onUserChoice(name, !visibleNames.has(name));
  };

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

  return (
    <>
      <TraceLegend
        series={series}
        visibleNames={visibleNames}
        probedNames={probedNames}
        onToggle={toggleTrace}
        onClearProbes={onClearProbes}
      />
      {bodeData ? (
        <BodeChart
          key={`${bodeData.gain.xValues.length}:${bodeData.gain.xMin}:${bodeData.gain.xMax}`}
          bode={bodeData}
          visibleNames={visibleNames}
          gainUnit={gainUnit}
          onGainUnitChange={onGainUnitChange}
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
        />
      ) : null}
    </>
  );
}

/**
 * Main Results panel content: displays `.tran`, `.ac` (Bode), `.dc` waveforms,
 * `.op` tables, interactive trace legends, cursors and diagnostics.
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

  // Preserve manual trace visibility choices across re-simulations while those traces still exist
  // (keeping them across failed simulations with no traces, like `keptProbes`); reset only when
  // clearing/opening a document (`simulation === null`).
  useEffect(
    () =>
      useEditorStore.subscribe((state, prevState) => {
        if (state.simulation === prevState.simulation) return;
        if (state.simulation === null) {
          setUserChoices(new Map());
          return;
        }
        const nextTraces = state.simulation.result.traces ?? [];
        if (nextTraces.length === 0) return;
        const available = new Set(nextTraces.map((t) => t.name));
        setUserChoices((prev) => pruneTraceChoices(prev, available));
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

  const augmentedResult = useMemo(
    () => (result ? withDifferentialProbes(result, probes) : null),
    [result, probes],
  );

  const bodeData = useMemo(
    () => (locale && result?.analysis === "ac" ? buildBodePlotData(result, bodeGainUnit) : null),
    [result, bodeGainUnit, locale],
  );
  const plotData = useMemo(
    () =>
      locale &&
      augmentedResult &&
      (augmentedResult.analysis === "tran" || augmentedResult.analysis === "dc")
        ? buildPlotData(augmentedResult)
        : null,
    [augmentedResult, locale],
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
          series={series}
          plotData={plotData}
          bodeData={bodeData}
          labeledTraces={labeledTraces}
          gainUnit={bodeGainUnit}
          onGainUnitChange={handleBodeGainUnitChange}
          probedTraces={probedTraces}
          userChoices={userChoices}
          onUserChoice={handleUserChoice}
          onClearProbes={clearProbes}
        />
      )}

      {result.analysis !== "op" && !plotData && !bodeData && (result.errors ?? []).length === 0 && (
        <p style={{ color: UI.muted }}>{t("plot.panel.noCurves")}</p>
      )}
    </div>
  );
}
