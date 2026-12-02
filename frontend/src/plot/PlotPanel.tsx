import { useEffect, useMemo, useRef, useState } from "react";

import type { SimulationResult } from "../api/client";
import { COLORS, UI, useEditorStore } from "../store";
import { BodeChart } from "./BodeChart";
import { TraceEquationBar, type BrokenEquation } from "./TraceEquationBar";
import { TranChart } from "./TranChart";
import { saveCsvFile } from "./csvExport";
import {
  activeProbeNames,
  buildBodePlotData,
  buildOpCsv,
  buildPlotData,
  type BodeGainUnit,
  type ComputedTraceInput,
  computeVisibleTraceNames,
  pruneTraceChoices,
  type BodePlotData,
  type PlotSeriesMeta,
  type TranPlotData,
} from "./plotData";
import { PLOT_BTN } from "./plotStyles";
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
          <strong>Erreur :</strong> {err.message}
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
          <strong>Avertissement :</strong> {warn.message}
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
  const traces = result.traces ?? [];
  if (traces.length === 0) {
    return <p style={{ color: UI.muted }}>Aucun point de fonctionnement calculé.</p>;
  }
  return (
    <table
      aria-label="Point de fonctionnement"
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
            Grandeur
          </th>
          <th
            style={{
              padding: "4px 8px",
              textAlign: "right",
              borderBottom: `1px solid ${UI.border}`,
            }}
          >
            Valeur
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
  const hasTraces = (result.traces ?? []).length > 0;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {hasTraces && (
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            onClick={() => void saveCsvFile(buildOpCsv(result), "psice-op.csv")}
            title="Exporter le point de fonctionnement au format CSV"
            style={PLOT_BTN}
          >
            Exporter CSV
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
  onRemoveEquation,
  onClearProbes,
}: {
  series: readonly PlotSeriesMeta[];
  visibleNames: ReadonlySet<string>;
  probedNames: ReadonlySet<string>;
  onToggle: (name: string) => void;
  onRemoveEquation?: (name: string) => void;
  onClearProbes: () => void;
}) {
  return (
    <div
      role="group"
      aria-label="Traces affichées"
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, fontSize: 12 }}
    >
      {series.map((s) => {
        const checked = visibleNames.has(s.name);
        const probed = probedNames.has(s.name);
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
        if (s.isEquation && onRemoveEquation) {
          return (
            <span key={s.name} style={pillStyle} title="Trace calculée par équation">
              <label
                style={{ display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }}
              >
                {labelContent}
              </label>
              <button
                type="button"
                aria-label={`Supprimer l'équation ${s.name}`}
                title="Supprimer cette équation"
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
        return (
          <label
            key={s.name}
            title={probed ? "Trace sondée sur le schéma" : undefined}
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
          title="Retirer toutes les sondes posées sur le schéma"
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
          Effacer les sondes
        </button>
      )}
    </div>
  );
}

function CurveSection({
  series,
  plotData,
  bodeData,
  exprContext,
  equations,
  brokenEquations,
  onAddEquation,
  onToggleEquation,
  onRemoveEquationById,
  onRemoveEquationByName,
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
  exprContext: ExpressionContext | null;
  equations: readonly TraceEquationEntry[];
  brokenEquations: readonly BrokenEquation[];
  onAddEquation: (expression: string) => string | null;
  onToggleEquation: (name: string) => void;
  onRemoveEquationById: (id: string) => void;
  onRemoveEquationByName: (name: string) => void;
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

  const toggleTrace = (name: string) => {
    if (equationNames.has(name)) {
      onToggleEquation(name);
      return;
    }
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

  return (
    <>
      <TraceLegend
        series={series}
        visibleNames={visibleNames}
        probedNames={probedNames}
        onToggle={toggleTrace}
        onRemoveEquation={equations.length > 0 ? onRemoveEquationByName : undefined}
        onClearProbes={onClearProbes}
      />
      {plotData && exprContext && (
        <TraceEquationBar
          traces={exprContext.traces}
          axisName={exprContext.axisName}
          brokenEquations={brokenEquations}
          onAddEquation={onAddEquation}
          onRemoveEquation={onRemoveEquationById}
        />
      )}
      {bodeData ? (
        <BodeChart
          key={`${bodeData.gain.xValues.length}:${bodeData.gain.xMin}:${bodeData.gain.xMax}`}
          bode={bodeData}
          visibleNames={visibleNames}
          gainUnit={gainUnit}
          onGainUnitChange={onGainUnitChange}
        />
      ) : plotData ? (
        <TranChart
          key={`${plotData.xValues.length}:${plotData.xMin}:${plotData.xMax}`}
          plotData={plotData}
          visibleNames={visibleNames}
        />
      ) : null}
    </>
  );
}

/**
 * Main Results panel content: displays `.tran`, `.ac` (Bode), `.dc` waveforms,
 * `.op` tables, interactive trace legends, custom trace equations, cursors and diagnostics.
 */
export function PlotPanel() {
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
  const [equations, setEquations] = useState<TraceEquationEntry[]>([]);
  const nextEquationIdRef = useRef(1);

  // Preserve manual trace visibility choices across re-simulations while those traces still exist
  // (keeping them across failed simulations with no traces, like `keptProbes`); reset only when
  // clearing/opening a document (`simulation === null`).
  useEffect(
    () =>
      useEditorStore.subscribe((state, prevState) => {
        if (state.simulation === prevState.simulation) return;
        if (state.simulation === null) {
          setUserChoices(new Map());
          setEquations([]);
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

  const probedTraces = useMemo(() => probes.map((p) => p.trace), [probes]);
  const probedSet = useMemo(() => new Set(probedTraces), [probedTraces]);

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

  const { computedTraces, brokenEquations } = useMemo(() => {
    if (!exprContext || equations.length === 0) {
      return {
        computedTraces: [] as ComputedTraceInput[],
        brokenEquations: [] as BrokenEquation[],
      };
    }
    const computed: ComputedTraceInput[] = [];
    const broken: BrokenEquation[] = [];
    for (const eq of equations) {
      const evalRes = evaluateTraceExpression(eq.expression, exprContext);
      if (evalRes.ok) {
        computed.push({
          name: eq.expression,
          unit: evalRes.value.unit,
          values: evalRes.value.values,
        });
      } else {
        broken.push({ id: eq.id, expression: eq.expression, error: evalRes.error });
      }
    }
    return { computedTraces: computed, brokenEquations: broken };
  }, [exprContext, equations]);

  const handleAddEquation = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!trimmed) {
      return "Saisis une équation (ex. v(in) - v(out)).";
    }
    if (!exprContext) {
      return "Aucune simulation compatible pour évaluer cette équation.";
    }
    const existingNames = new Set([
      ...(result?.traces ?? []).map((t) => t.name),
      ...equations.map((eq) => eq.expression),
    ]);
    if (existingNames.has(trimmed)) {
      return `Une trace nommée « ${trimmed} » existe déjà.`;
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

  const handleRemoveEquationById = (id: string) => {
    setEquations((prev) => prev.filter((eq) => eq.id !== id));
  };

  const handleRemoveEquationByName = (name: string) => {
    setEquations((prev) => prev.filter((eq) => eq.expression !== name));
  };

  const bodeData = useMemo(
    () => (result?.analysis === "ac" ? buildBodePlotData(result, bodeGainUnit) : null),
    [result, bodeGainUnit],
  );
  const plotData = useMemo(
    () =>
      result && (result.analysis === "tran" || result.analysis === "dc")
        ? buildPlotData(result, computedTraces)
        : null,
    [result, computedTraces],
  );

  if (!result) {
    return <p style={{ color: UI.muted }}>Les courbes s'afficheront ici après une simulation.</p>;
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
          Le schéma a été modifié depuis cette simulation.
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
          exprContext={exprContext}
          equations={equations}
          brokenEquations={brokenEquations}
          onAddEquation={handleAddEquation}
          onToggleEquation={handleToggleEquation}
          onRemoveEquationById={handleRemoveEquationById}
          onRemoveEquationByName={handleRemoveEquationByName}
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
        <p style={{ color: UI.muted }}>Aucune courbe à afficher.</p>
      )}
    </div>
  );
}
