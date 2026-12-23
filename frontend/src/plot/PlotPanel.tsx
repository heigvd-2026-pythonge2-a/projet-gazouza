import { useEffect, useMemo, useRef, useState } from "react";

import type { SimulationResult } from "../api/client";
import { translateDiagnostic, useLocale, useT, type MessageKey } from "../i18n";
import { COLORS, UI, probeName, useEditorStore } from "../store";
import { BodeChart } from "./BodeChart";
import { FftChart } from "./FftChart";
import { MultiTranChart } from "./MultiTranChart";
import { NoiseChart } from "./NoiseChart";
import { NyquistChart } from "./NyquistChart";
import { TraceEquationBar, type BrokenEquation, type EquationWarning } from "./TraceEquationBar";
import { TranChart } from "./TranChart";
import { saveCsvFile } from "./csvExport";
import { playTranAudio, type TranAudioPlayback } from "./audioSynth";
import {
  activeProbeNames,
  addChartGroup,
  buildBodePlotData,
  buildFftTraceOptions,
  buildGroupDelayPlotData,
  buildNoisePlotData,
  buildNyquistData,
  buildOpCsv,
  buildPlotData,
  buildRawCsv,
  buildStepLabels,
  buildSteppedOpPlotData,
  buildTfCsv,
  computeVisibleTraceNames,
  createInitialChartGroups,
  defaultVisibleTraceNames,
  formatStepSeriesName,
  isSteppedResult,
  moveTraceToChart,
  pruneTraceChoices,
  reconcileChartGroups,
  removeChartGroup,
  selectLegendTraceNames,
  slicePlotDataForGroup,
  sortSteppedEntries,
  splitChartGroups,
  toggleIsolateTrace,
  ungraduatedSeries,
  withDerivedProbes,
  type BodeGainUnit,
  type BodePlotData,
  type ComputedTraceInput,
  type NoisePlotData,
  type PlotChartGroup,
  type PlotSeriesMeta,
  type TranPlotData,
} from "./plotData";
import {
  PLOT_ACTIVE_BTN,
  PLOT_BTN,
  PLOT_INPUT,
  PLOT_TABLE,
  PLOT_TABLE_CELL,
  PLOT_TABLE_LABEL_CELL,
} from "./plotStyles";
import { formatSI } from "./siFormat";
import {
  evaluateTraceExpression,
  type ExpressionContext,
  type TraceSignal,
} from "./traceExpressions";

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
  if (isSteppedResult(result)) {
    const sorted = sortSteppedEntries(result.steps!);
    const tracesMeta: { name: string; unit: string }[] = [];
    const seen = new Set<string>();
    for (const { step } of sorted) {
      for (const tr of step.traces ?? []) {
        if (!seen.has(tr.name)) {
          seen.add(tr.name);
          tracesMeta.push({ name: tr.name, unit: tr.unit });
        }
      }
    }
    if (sorted.length === 0 || tracesMeta.length === 0) {
      return <p style={{ color: UI.muted }}>{t("plot.panel.noOp")}</p>;
    }
    const stepLabels = buildStepLabels(
      sorted.map(({ step }) => step),
      result.sweep,
    );
    return (
      <div style={{ overflowX: "auto" }}>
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
                  textAlign: "left",
                  borderBottom: `1px solid ${UI.border}`,
                }}
              >
                {t("plot.panel.opUnit")}
              </th>
              {stepLabels.map((label) => (
                <th
                  key={label}
                  style={{
                    padding: "4px 8px",
                    textAlign: "right",
                    borderBottom: `1px solid ${UI.border}`,
                    whiteSpace: "nowrap",
                  }}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tracesMeta.map((meta) => {
              const probed = probedNames.has(meta.name);
              return (
                <tr
                  key={meta.name}
                  data-probed={probed ? "true" : undefined}
                  style={
                    probed
                      ? { background: UI.activeBackground, fontWeight: 600, color: COLORS.selected }
                      : undefined
                  }
                >
                  <td style={{ padding: "4px 8px", borderBottom: `1px solid ${UI.border}` }}>
                    {meta.name}
                  </td>
                  <td
                    style={{
                      padding: "4px 8px",
                      borderBottom: `1px solid ${UI.border}`,
                      color: UI.muted,
                    }}
                  >
                    {meta.unit}
                  </td>
                  {sorted.map(({ step }, colIdx) => {
                    const val = step.traces?.find((tr) => tr.name === meta.name)?.values[0];
                    return (
                      <td
                        key={stepLabels[colIdx]}
                        style={{
                          padding: "4px 8px",
                          textAlign: "right",
                          borderBottom: `1px solid ${UI.border}`,
                          fontVariantNumeric: "tabular-nums",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {typeof val === "number" ? formatSI(val, meta.unit) : "—"}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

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
  const hasTraces =
    (result.traces ?? []).length > 0 ||
    (isSteppedResult(result) && result.steps!.some((s) => (s.traces?.length ?? 0) > 0));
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

function TransferFunctionSection({ result }: { result: SimulationResult }) {
  const t = useT();
  const tf = result.transfer;
  if (!tf) {
    return <p style={{ color: UI.muted }}>{t("plot.panel.noTf")}</p>;
  }
  // Each value carries its unit with its SI prefix (`2 kΩ`), as in the `.op` table: a separate
  // unit column would only repeat it. The CSV export keeps raw numbers and a unit column.
  const rows = [
    {
      label: t("plot.tf.gainRow", { output: tf.output, input: tf.input_source }),
      value: formatSI(tf.gain, tf.gain_unit),
    },
    {
      label: t("plot.tf.inputResistanceRow", { input: tf.input_source }),
      value: formatSI(tf.input_resistance, "Ω"),
    },
    {
      label: t("plot.tf.outputResistanceRow", { output: tf.output }),
      value: formatSI(tf.output_resistance, "Ω"),
    },
  ];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button
          type="button"
          onClick={() => void saveCsvFile(buildTfCsv(result), "psice-tf.csv")}
          title={t("plot.panel.exportTfCsvTitle")}
          style={PLOT_BTN}
        >
          {t("plot.toolbar.exportCsv")}
        </button>
      </div>
      <div style={{ overflowX: "auto" }}>
        <table aria-label={t("plot.panel.tfTableAria")} style={{ ...PLOT_TABLE, minWidth: 360 }}>
          <colgroup>
            <col style={{ width: "60%" }} />
            <col style={{ width: "40%" }} />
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
                <td style={PLOT_TABLE_CELL}>{row.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
                onClick={() => onRemoveEquation(s.baseName ?? s.name)}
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

interface SweepStepFilterOption {
  index: number;
  label: string;
  shortLabel: string;
}

function SweepStepFilterBar({
  sweep,
  steps,
  hiddenSteps,
  onToggleStep,
  onShowAll,
}: {
  sweep: SimulationResult["sweep"] | undefined;
  steps: readonly SweepStepFilterOption[];
  hiddenSteps: ReadonlySet<number>;
  onToggleStep: (index: number) => void;
  onShowAll: () => void;
}) {
  const t = useT();
  const caption =
    sweep?.target === "temperature"
      ? t("plot.step.temperatureCaption")
      : sweep?.name
        ? t("plot.step.paramCaption", { name: sweep.name })
        : t("plot.step.caption");
  return (
    <div
      role="group"
      aria-label={t("plot.step.barAria")}
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, fontSize: 12 }}
    >
      <span style={{ color: UI.muted }}>{caption}</span>
      {steps.map((step) => {
        const active = !hiddenSteps.has(step.index);
        return (
          <button
            key={step.label}
            type="button"
            aria-pressed={active}
            onClick={() => onToggleStep(step.index)}
            title={t("plot.step.toggleTitle", { label: step.label })}
            style={{
              fontFamily: "inherit",
              fontSize: 11,
              padding: "2px 8px",
              borderRadius: 999,
              borderWidth: 1,
              borderStyle: "solid",
              borderColor: active ? COLORS.selected : UI.border,
              background: active ? UI.activeBackground : UI.panel,
              color: active ? COLORS.text : UI.muted,
              fontWeight: active ? 600 : undefined,
              cursor: "pointer",
            }}
          >
            {step.shortLabel}
          </button>
        );
      })}
      {hiddenSteps.size > 0 && (
        <button
          type="button"
          onClick={onShowAll}
          title={t("plot.step.showAllTitle")}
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
          {t("plot.step.showAll")}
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
  noiseData,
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
  noiseData: NoisePlotData | null;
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
  const locale = useLocale();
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

  const seriesByName = useMemo(() => new Map(series.map((s) => [s.name, s])), [series]);
  const equationNames = useMemo(() => new Set(equations.map((eq) => eq.expression)), [equations]);
  const expandedEquationNames = useMemo(() => {
    const names = new Set<string>(equationNames);
    for (const s of series) {
      if (s.isEquation && equationNames.has(s.baseName ?? s.name)) {
        names.add(s.name);
      }
    }
    return names;
  }, [series, equationNames]);
  const expandedHistory = useMemo(() => {
    const names = new Set<string>(probedHistory);
    for (const s of series) {
      if (probedHistory.has(s.baseName ?? s.name)) {
        names.add(s.name);
      }
    }
    return names;
  }, [series, probedHistory]);

  const effectiveChoices = useMemo(() => {
    if (equations.length === 0) return userChoices;
    const eqByExpr = new Map(equations.map((eq) => [eq.expression, eq]));
    const next = new Map(userChoices);
    for (const s of series) {
      if (!s.isEquation) continue;
      const eq = eqByExpr.get(s.baseName ?? s.name);
      if (!eq) continue;
      if (s.stepIndex === undefined) {
        next.set(s.name, eq.visible);
      } else if (!next.has(s.name)) {
        next.set(s.name, eq.visible);
      }
    }
    return next;
  }, [userChoices, equations, series]);

  const sweepSteps = useMemo<SweepStepFilterOption[]>(() => {
    if (result.analysis === "op" || !isSteppedResult(result)) return [];
    const byIdx = new Map<number, string>();
    for (const s of series) {
      if (s.stepIndex !== undefined && s.stepLabel && !byIdx.has(s.stepIndex)) {
        byIdx.set(s.stepIndex, s.stepLabel);
      }
    }
    return [...byIdx.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([index, label]) => {
        const eqPos = label.indexOf(" = ");
        return {
          index,
          label,
          shortLabel: eqPos >= 0 ? label.slice(eqPos + 3) : label,
        };
      });
  }, [result, series]);
  const stepsKey = useMemo(() => sweepSteps.map((s) => s.label).join("\0"), [sweepSteps]);
  const [stepFilter, setStepFilter] = useState<{ forKey: string; hidden: ReadonlySet<number> }>({
    forKey: stepsKey,
    hidden: new Set(),
  });
  const hiddenSteps = useMemo(
    () => (stepFilter.forKey === stepsKey ? stepFilter.hidden : new Set<number>()),
    [stepFilter, stepsKey],
  );

  const toggleStep = (stepIndex: number) => {
    setStepFilter((prev) => {
      const next = new Set(prev.forKey === stepsKey ? prev.hidden : []);
      if (next.has(stepIndex)) next.delete(stepIndex);
      else next.add(stepIndex);
      return { forKey: stepsKey, hidden: next };
    });
  };
  const showAllSteps = () => setStepFilter({ forKey: stepsKey, hidden: new Set() });

  const baseVisibleNames = useMemo(
    () =>
      computeVisibleTraceNames(series, probedNames, {
        labeledTraces,
        userChoices: effectiveChoices,
        probeToggles,
      }),
    [series, probedNames, labeledTraces, effectiveChoices, probeToggles],
  );

  const visibleNames = useMemo(() => {
    if (hiddenSteps.size === 0) return baseVisibleNames;
    const filtered = new Set<string>();
    for (const s of series) {
      if (
        baseVisibleNames.has(s.name) &&
        (s.stepIndex === undefined || !hiddenSteps.has(s.stepIndex))
      ) {
        filtered.add(s.name);
      }
    }
    return filtered;
  }, [series, baseVisibleNames, hiddenSteps]);

  const defaultNames = useMemo(
    () => defaultVisibleTraceNames(series, labeledTraces),
    [series, labeledTraces],
  );
  const legendSeries = useMemo(() => {
    const allowed = new Set(
      selectLegendTraceNames(
        series.map((s) => s.name),
        defaultNames,
        expandedHistory,
        expandedEquationNames,
      ),
    );
    return series.filter(
      (s) => allowed.has(s.name) && (s.stepIndex === undefined || !hiddenSteps.has(s.stepIndex)),
    );
  }, [series, defaultNames, expandedHistory, expandedEquationNames, hiddenSteps]);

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

  const hiddenStepsKey = useMemo(
    () => [...hiddenSteps].sort((a, b) => a - b).join(","),
    [hiddenSteps],
  );
  const isolationKey = `${probesKey}\0${hiddenStepsKey}`;

  // Snapshot of visible traces saved before isolating a trace via legend double-click.
  const [isolation, setIsolation] = useState<{
    forKey: string;
    snapshot: ReadonlySet<string> | null;
  }>({ forKey: isolationKey, snapshot: null });
  const isolationSnapshot = isolation.forKey === isolationKey ? isolation.snapshot : null;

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
    setIsolation({ forKey: isolationKey, snapshot: null });

    const meta = seriesByName.get(name);
    if (meta?.isEquation) {
      if (meta.stepIndex === undefined) {
        onToggleEquation(name);
      } else {
        onUserChoice(name, !visibleNames.has(name));
      }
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
    setIsolation({ forKey: isolationKey, snapshot: next.previousSnapshot });

    if (equations.length > 0) {
      const hasSteppedEq = new Set<string>();
      let hasUnsteppedEq = false;
      for (const s of series) {
        if (!s.isEquation) continue;
        if (s.stepIndex === undefined) hasUnsteppedEq = true;
        else hasSteppedEq.add(s.baseName ?? s.name);
      }
      const visibleBaseEqs = new Set<string>();
      for (const eq of equations) {
        if (hasSteppedEq.has(eq.expression) && eq.visible) {
          visibleBaseEqs.add(eq.expression);
        }
      }
      const steppedUpdates = new Map<string, boolean>();
      for (const s of series) {
        if (!s.isEquation) continue;
        const eqExpr = s.baseName ?? s.name;
        if (s.stepIndex === undefined) {
          if (next.visibleNames.has(s.name)) visibleBaseEqs.add(eqExpr);
        } else if (!hiddenSteps.has(s.stepIndex)) {
          steppedUpdates.set(s.name, next.visibleNames.has(s.name));
        }
      }
      if (hasUnsteppedEq) {
        onSetEquationsVisibility(visibleBaseEqs);
      }
      if (steppedUpdates.size > 0) onSetUserChoices(steppedUpdates);
    }
    if (probedNames.size > 0) {
      const nextToggles = new Set<string>(probeToggles);
      for (const s of legendSeries) {
        if (s.isEquation) continue;
        if (probedNames.has(s.name) !== next.visibleNames.has(s.name)) {
          nextToggles.add(s.name);
        } else {
          nextToggles.delete(s.name);
        }
      }
      setToggled({ forKey: probesKey, names: nextToggles });
      return;
    }
    const updates = new Map<string, boolean>();
    for (const s of legendSeries) {
      if (s.isEquation) continue;
      updates.set(s.name, next.visibleNames.has(s.name));
    }
    for (const vName of visibleNames) {
      if (!seriesByName.get(vName)?.isEquation && !next.visibleNames.has(vName)) {
        updates.set(vName, false);
      }
    }
    onSetUserChoices(updates);
  };

  const handleExportRawCsv = () =>
    void saveCsvFile(buildRawCsv(result), t("plot.csv.filenameRaw", { analysis: result.analysis }));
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
  const [audioTraceName, setAudioTraceName] = useState("");
  const [audioState, setAudioState] = useState<{
    forResult: SimulationResult;
    playing: boolean;
    noticeKey: MessageKey | null;
  }>({ forResult: result, playing: false, noticeKey: null });
  const isPlayingAudio = audioState.forResult === result && audioState.playing;
  const audioNoticeKey = audioState.forResult === result ? audioState.noticeKey : null;
  const audioPlaybackRef = useRef<TranAudioPlayback | null>(null);
  const [acView, setAcView] = useState<"bode" | "groupDelay" | "nyquist">("bode");
  const canShowGroupDelay = Boolean(bodeData && bodeData.phase.xValues.length >= 2);
  const effectiveAcView = acView === "groupDelay" && !canShowGroupDelay ? "bode" : acView;
  const groupDelayData = useMemo(
    () =>
      locale && bodeData && effectiveAcView === "groupDelay"
        ? buildGroupDelayPlotData(result)
        : null,
    [locale, bodeData, effectiveAcView, result],
  );
  const nyquistData = useMemo(
    () => (bodeData && effectiveAcView === "nyquist" ? buildNyquistData(result) : null),
    [bodeData, effectiveAcView, result],
  );
  const tranTraceEntries = useMemo(
    () => (locale && result.analysis === "tran" ? buildFftTraceOptions(result) : []),
    [result, locale],
  );
  const rawFftNames = useMemo(() => tranTraceEntries.map((e) => e.name), [tranTraceEntries]);
  const canShowFft = result.analysis === "tran" && rawFftNames.length > 0;
  const defaultFftTraceName = useMemo(() => {
    if (!canShowFft) return "";
    const rawSet = new Set(rawFftNames);
    const firstVisible = series.find((s) => visibleNames.has(s.name) && rawSet.has(s.name));
    return firstVisible?.name ?? rawFftNames[0] ?? "";
  }, [canShowFft, rawFftNames, series, visibleNames]);
  const effectiveFftTraceName =
    fftTraceName && rawFftNames.includes(fftTraceName) ? fftTraceName : defaultFftTraceName;
  const defaultAudioTraceName = useMemo(() => {
    if (!canShowFft) return "";
    const rawSet = new Set(rawFftNames);
    const outVisible = series.find(
      (s) => visibleNames.has(s.name) && rawSet.has(s.name) && (s.baseName ?? s.name) === "v(out)",
    );
    return outVisible?.name ?? defaultFftTraceName;
  }, [canShowFft, rawFftNames, series, visibleNames, defaultFftTraceName]);
  const effectiveAudioTraceName =
    audioTraceName && rawFftNames.includes(audioTraceName) ? audioTraceName : defaultAudioTraceName;

  const stopAudio = () => {
    audioPlaybackRef.current?.stop();
    audioPlaybackRef.current = null;
    setAudioState((prev) => ({
      forResult: result,
      playing: false,
      noticeKey: prev.forResult === result ? prev.noticeKey : null,
    }));
  };

  useEffect(() => {
    return () => {
      audioPlaybackRef.current?.stop();
      audioPlaybackRef.current = null;
    };
  }, [result]);

  const handleToggleAudio = () => {
    if (isPlayingAudio) {
      stopAudio();
      return;
    }
    const entry = tranTraceEntries.find((e) => e.name === effectiveAudioTraceName);
    if (!entry) return;
    const activeResult = result;
    const playback = playTranAudio(entry.axisValues, entry.values, {
      onEnded: () => {
        audioPlaybackRef.current = null;
        setAudioState((prev) =>
          prev.forResult === activeResult ? { ...prev, playing: false } : prev,
        );
      },
      onError: (errKey) => {
        audioPlaybackRef.current = null;
        setAudioState((prev) =>
          prev.forResult === activeResult
            ? { forResult: activeResult, playing: false, noticeKey: errKey }
            : prev,
        );
      },
    });
    if ("error" in playback) {
      setAudioState({ forResult: result, playing: false, noticeKey: playback.error });
      return;
    }
    if (playback.silent) {
      setAudioState({ forResult: result, playing: false, noticeKey: "plot.audio.silentHint" });
      return;
    }
    audioPlaybackRef.current = playback;
    setAudioState({ forResult: result, playing: true, noticeKey: null });
  };

  return (
    <>
      {sweepSteps.length >= 2 && (
        <SweepStepFilterBar
          sweep={result.sweep}
          steps={sweepSteps}
          hiddenSteps={hiddenSteps}
          onToggleStep={toggleStep}
          onShowAll={showAllSteps}
        />
      )}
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
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            style={showFft ? PLOT_ACTIVE_BTN : PLOT_BTN}
            aria-pressed={showFft}
            onClick={() => setShowFft((prev) => !prev)}
            title={t("plot.fft.toggleTitle")}
          >
            FFT
          </button>
          <button
            type="button"
            style={isPlayingAudio ? PLOT_ACTIVE_BTN : PLOT_BTN}
            aria-pressed={isPlayingAudio}
            onClick={handleToggleAudio}
            title={
              isPlayingAudio
                ? t("plot.audio.stopTitle")
                : t("plot.audio.listenTitle", { name: effectiveAudioTraceName })
            }
          >
            {isPlayingAudio ? t("plot.audio.stop") : t("plot.audio.listen")}
          </button>
          {rawFftNames.length > 1 && (
            <select
              aria-label={t("plot.audio.traceAria")}
              value={effectiveAudioTraceName}
              onChange={(e) => {
                if (isPlayingAudio) stopAudio();
                setAudioState({ forResult: result, playing: false, noticeKey: null });
                setAudioTraceName(e.target.value);
              }}
              style={PLOT_INPUT}
            >
              {rawFftNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          )}
          {audioNoticeKey && (
            <span role="status" style={{ fontSize: 11, color: UI.muted }}>
              {t(audioNoticeKey)}
            </span>
          )}
        </div>
      )}
      {bodeData && (
        <div
          role="group"
          aria-label={t("plot.acView.aria")}
          style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}
        >
          <button
            type="button"
            style={effectiveAcView === "bode" ? PLOT_ACTIVE_BTN : PLOT_BTN}
            aria-pressed={effectiveAcView === "bode"}
            onClick={() => setAcView("bode")}
            title={t("plot.acView.bodeTitle")}
          >
            {t("plot.acView.bode")}
          </button>
          <button
            type="button"
            disabled={!canShowGroupDelay}
            style={{
              ...(effectiveAcView === "groupDelay" ? PLOT_ACTIVE_BTN : PLOT_BTN),
              ...(canShowGroupDelay ? {} : { opacity: 0.5, cursor: "not-allowed" }),
            }}
            aria-pressed={effectiveAcView === "groupDelay"}
            onClick={() => setAcView("groupDelay")}
            title={t("plot.acView.groupDelayTitle")}
          >
            {t("plot.acView.groupDelay")}
          </button>
          <button
            type="button"
            style={effectiveAcView === "nyquist" ? PLOT_ACTIVE_BTN : PLOT_BTN}
            aria-pressed={effectiveAcView === "nyquist"}
            onClick={() => setAcView("nyquist")}
            title={t("plot.acView.nyquistTitle")}
          >
            {t("plot.acView.nyquist")}
          </button>
        </div>
      )}
      {bodeData ? (
        effectiveAcView === "groupDelay" && groupDelayData ? (
          <TranChart
            plotData={groupDelayData}
            visibleNames={visibleNames}
            onExportRawCsv={handleExportRawCsv}
            rawExportHint={rawExportHint}
          />
        ) : effectiveAcView === "nyquist" && nyquistData ? (
          <NyquistChart
            nyquist={nyquistData}
            visibleNames={visibleNames}
            onExportRawCsv={handleExportRawCsv}
            rawExportHint={rawExportHint}
          />
        ) : (
          <BodeChart
            bode={bodeData}
            visibleNames={visibleNames}
            gainUnit={gainUnit}
            onGainUnitChange={onGainUnitChange}
            onExportRawCsv={handleExportRawCsv}
            rawExportHint={rawExportHint}
          />
        )
      ) : noiseData ? (
        <NoiseChart
          noise={noiseData}
          visibleNames={visibleNames}
          onExportRawCsv={handleExportRawCsv}
          rawExportHint={rawExportHint}
        />
      ) : plotData ? (
        <MultiTranChart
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
 * Main Results panel content: displays `.tran`, `.ac` (Bode), `.dc` and `.noise` waveforms,
 * `.op` and `.tf` tables, interactive trace legends, custom trace equations, cursors and
 * diagnostics.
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
  const equationsRef = useRef(equations);
  useEffect(() => {
    equationsRef.current = equations;
  }, [equations]);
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
        const nextResult = state.simulation.result;
        const nextAugmented = withDerivedProbes(nextResult, state.probes);
        const nextTraces = nextAugmented.traces ?? [];
        const stepTraces = nextAugmented.steps?.flatMap((s) => s.traces ?? []) ?? [];
        if (nextTraces.length === 0 && stepTraces.length === 0) return;
        const baseAvailable = new Set<string>([
          ...nextTraces.map((t) => t.name),
          ...stepTraces.map((t) => t.name),
        ]);
        const available = new Set<string>(baseAvailable);
        const stepLabels =
          isSteppedResult(nextResult) && nextResult.analysis !== "op"
            ? buildStepLabels(
                (nextResult.steps ?? []).filter((s) => s.axis && s.axis.values.length > 0),
                nextResult.sweep,
              )
            : [];
        for (const stepLabel of stepLabels) {
          for (const baseName of baseAvailable) {
            available.add(formatStepSeriesName(baseName, stepLabel));
          }
        }
        const choiceAvailable = new Set<string>(available);
        for (const eq of equationsRef.current) {
          choiceAvailable.add(eq.expression);
          for (const stepLabel of stepLabels) {
            choiceAvailable.add(formatStepSeriesName(eq.expression, stepLabel));
          }
        }
        setUserChoices((prev) => pruneTraceChoices(prev, choiceAvailable));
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

  const { exprContext, stepExprContexts } = useMemo<{
    exprContext: ExpressionContext | null;
    stepExprContexts: { origIdx: number; ctx: ExpressionContext }[];
  }>(() => {
    if (!result) return { exprContext: null, stepExprContexts: [] };

    if (result.analysis === "op" && isSteppedResult(result)) {
      const sorted = sortSteppedEntries(result.steps!);
      if (sorted.length < 2) return { exprContext: null, stepExprContexts: [] };
      const metaMap = new Map<string, Omit<TraceSignal, "values">>();
      for (const { step } of sorted) {
        for (const tr of step.traces ?? []) {
          if (!metaMap.has(tr.name)) {
            metaMap.set(tr.name, { name: tr.name, kind: tr.kind, unit: tr.unit });
          }
        }
      }
      const traces: TraceSignal[] = [...metaMap.values()].map((meta) => ({
        ...meta,
        values: sorted.map(({ step }) => {
          const val = step.traces?.find((t) => t.name === meta.name)?.values[0];
          return typeof val === "number" && Number.isFinite(val) ? val : Number.NaN;
        }),
      }));
      const axisName =
        result.sweep?.target === "temperature" ? "temp" : result.sweep?.name || "step";
      return {
        exprContext: {
          axisName,
          axisUnit: result.sweep?.unit ?? "",
          axisValues: sorted.map(({ step }) => step.value),
          traces,
        },
        stepExprContexts: [],
      };
    }

    if (result.analysis !== "tran" && result.analysis !== "dc") {
      return { exprContext: null, stepExprContexts: [] };
    }

    if (isSteppedResult(result)) {
      const contexts: { origIdx: number; ctx: ExpressionContext }[] = [];
      (result.steps ?? []).forEach((step, origIdx) => {
        if (!step.axis) return;
        contexts.push({
          origIdx,
          ctx: {
            axisName: step.axis.name,
            axisUnit: step.axis.unit,
            axisValues: step.axis.values,
            traces: step.traces ?? [],
          },
        });
      });
      return {
        exprContext: contexts[0]?.ctx ?? null,
        stepExprContexts: contexts,
      };
    }

    if (!result.axis) {
      return { exprContext: null, stepExprContexts: [] };
    }
    return {
      exprContext: {
        axisName: result.axis.name,
        axisUnit: result.axis.unit,
        axisValues: result.axis.values,
        traces: result.traces ?? [],
      },
      stepExprContexts: [],
    };
  }, [result]);

  const augmentedTraceNames = useMemo(() => {
    const names = new Set((augmentedResult?.traces ?? []).map((t) => t.name));
    for (const step of augmentedResult?.steps ?? []) {
      for (const tr of step.traces ?? []) names.add(tr.name);
    }
    return names;
  }, [augmentedResult]);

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
      if (stepExprContexts.length > 0 && result?.steps) {
        const stepValues: (readonly (number | null)[])[] = result.steps.map(() => []);
        let firstUnit: ComputedTraceInput["unit"] | null = null;
        let firstError: string | null = null;
        const warnSet = new Set<string>();
        let sampleFirst: readonly (number | null)[] = [];

        for (const { origIdx, ctx } of stepExprContexts) {
          const evalRes = evaluateTraceExpression(eq.expression, ctx);
          if (!evalRes.ok) {
            firstError = evalRes.error;
            break;
          }
          if (firstUnit === null) {
            firstUnit = evalRes.value.unit;
            sampleFirst = evalRes.value.values;
          }
          stepValues[origIdx] = evalRes.value.values;
          for (const w of evalRes.value.warnings ?? []) warnSet.add(w);
        }

        if (firstError !== null || firstUnit === null) {
          broken.push({
            id: eq.id,
            expression: eq.expression,
            error: firstError ?? t("plot.equation.evalError"),
          });
          continue;
        }
        computed.push({
          name: eq.expression,
          unit: firstUnit,
          values: sampleFirst,
          stepValues,
        });
        if (warnSet.size > 0) {
          warnings.push({
            id: eq.id,
            expression: eq.expression,
            warning: [...warnSet].join(" "),
          });
        }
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
  }, [exprContext, stepExprContexts, result, equations, augmentedTraceNames, t]);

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
    if (stepExprContexts.length > 0) {
      for (const { ctx } of stepExprContexts) {
        const evalRes = evaluateTraceExpression(trimmed, ctx);
        if (!evalRes.ok) return evalRes.error;
      }
    } else {
      const evalRes = evaluateTraceExpression(trimmed, exprContext);
      if (!evalRes.ok) {
        return evalRes.error;
      }
    }
    const id = `eq-${nextEquationIdRef.current++}`;
    setEquations((prev) => [...prev, { id, expression: trimmed, visible: true }]);
    return null;
  };

  const clearSteppedEquationChoices = (expr: string) => {
    const prefix = `${expr} (`;
    setUserChoices((prev) => {
      let changed = false;
      const next = new Map<string, boolean>();
      for (const [k, v] of prev) {
        if (k === expr || k.startsWith(prefix)) {
          changed = true;
          continue;
        }
        next.set(k, v);
      }
      return changed ? next : prev;
    });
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
    const target = equations.find((eq) => eq.id === id);
    if (target) clearSteppedEquationChoices(target.expression);
    setEquations((prev) => prev.filter((eq) => eq.id !== id));
  };

  const handleRemoveEquationByName = (name: string) => {
    clearSteppedEquationChoices(name);
    setEquations((prev) => prev.filter((eq) => eq.expression !== name));
  };

  const bodeData = useMemo(
    () => (locale && result?.analysis === "ac" ? buildBodePlotData(result, bodeGainUnit) : null),
    [result, bodeGainUnit, locale],
  );
  const noiseData = useMemo(
    () => (locale && result?.analysis === "noise" ? buildNoisePlotData(result) : null),
    [result, locale],
  );
  const plotData = useMemo(() => {
    if (!locale || !augmentedResult) return null;
    if (augmentedResult.analysis === "op") {
      return isSteppedResult(augmentedResult)
        ? buildSteppedOpPlotData(augmentedResult, computedTraces)
        : null;
    }
    if (augmentedResult.analysis === "tran" || augmentedResult.analysis === "dc") {
      return buildPlotData(augmentedResult, computedTraces);
    }
    return null;
  }, [augmentedResult, computedTraces, locale]);

  if (!result) {
    return <p style={{ color: UI.muted }}>{t("plot.panel.empty")}</p>;
  }

  const series = bodeData
    ? bodeData.gain.series
    : noiseData
      ? noiseData.plot.series
      : (plotData?.series ?? []);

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

      {(plotData || bodeData || noiseData) && (
        <CurveSection
          result={result}
          series={series}
          plotData={plotData}
          bodeData={bodeData}
          noiseData={noiseData}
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

      {result.analysis === "op" && (
        <OperatingPointSection result={result} probedNames={probedSet} />
      )}

      {result.analysis === "tf" && <TransferFunctionSection result={result} />}

      {result.analysis !== "op" &&
        result.analysis !== "tf" &&
        !plotData &&
        !bodeData &&
        !noiseData &&
        (result.errors ?? []).length === 0 && (
          <p style={{ color: UI.muted }}>{t("plot.panel.noCurves")}</p>
        )}
    </div>
  );
}
