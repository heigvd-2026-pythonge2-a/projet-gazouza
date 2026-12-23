// Simulation group of the toolbar (#100): the analysis, the Simulate button and, on a line below,
// the settings of the analysis (#339); and
// the report of the last simulation shown in the results panel (errors, values).

import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type MouseEvent,
} from "react";

import type { SimulationResult } from "../api/client";
import { tPlural, translateDiagnostic, useLocale, useT } from "../i18n";
import {
  analysisNodes,
  analysisSources,
  chosenOutputNode,
  chosenRefNode,
  chosenSource,
  chosenTfOutput,
  dcRangeFor,
  DEFAULT_TRAN_POINTS,
  diagnosticMarks,
  findNodeForPin,
  formatSI,
  formatSimulationProgress,
  freshSimulation,
  operatingPointTable,
  settingProblems,
  slowSimulationWarning,
  supportsParameterStep,
  terminalVoltageRows,
  tranStep,
  useEditorStore,
  type AnalysisKind,
  type AnalysisNode,
  type AnalysisSettings,
  type AnalysisSource,
  type DiagnosticMark,
  type OperatingPointGroup,
} from "../store";
import { ParameterStepControls } from "./ParameterStepControls";
import { SchematicParametersControls } from "./SchematicParametersControls";
import { runSimulation } from "./simulationActions";
import { COLORS, UI } from "./theme";
import { showArea } from "./viewCommands";

const CONTROL: CSSProperties = {
  padding: "4px 8px",
  border: `1px solid ${UI.border}`,
  borderRadius: 5,
  background: UI.surface,
  color: COLORS.text,
  font: "inherit",
  fontSize: 12,
};

const ANALYSES: { kind: AnalysisKind; labelKey: `editor.sim.analysis.${AnalysisKind}` }[] = [
  { kind: "op", labelKey: "editor.sim.analysis.op" },
  { kind: "tran", labelKey: "editor.sim.analysis.tran" },
  { kind: "ac", labelKey: "editor.sim.analysis.ac" },
  { kind: "dc", labelKey: "editor.sim.analysis.dc" },
  { kind: "tf", labelKey: "editor.sim.analysis.tf" },
  { kind: "noise", labelKey: "editor.sim.analysis.noise" },
];

const LABEL: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 };

/** Height of the line of the analysis settings, whatever the analysis (#339). */
export const SETTINGS_ROW_HEIGHT = 30;

/**
 * Line of the analysis settings (#339): the whole width of the toolbar, always the last line
 * (`order`), always as high, so that choosing another analysis only changes what is in it and
 * moves no button of the toolbar.
 */
const SETTINGS_ROW: CSSProperties = {
  order: 1,
  flexBasis: "100%",
  minWidth: 0,
  display: "flex",
  alignItems: "center",
  gap: 10,
  height: SETTINGS_ROW_HEIGHT,
};

/** The settings in that line: they scroll in a narrow window, the message after them does not. */
const SETTINGS_FIELDS: CSSProperties = {
  flex: "0 1 auto",
  minWidth: 0,
  height: "100%",
  display: "flex",
  alignItems: "center",
  gap: 10,
  overflowX: "auto",
  overflowY: "hidden",
  // Room for the focus ring of the first and last fields, that the scrolling area would cut.
  padding: "0 3px",
  margin: "0 -3px",
};

type TextSetting = {
  [K in keyof AnalysisSettings]: AnalysisSettings[K] extends string ? K : never;
}[keyof AnalysisSettings];

/**
 * A setting of the analysis typed as text, with its caption and unit. A value that cannot be read,
 * or is probably not what was meant, marks the field while it is typed (#766).
 */
function Field(props: {
  caption: string;
  label: string;
  title: string;
  unit?: string;
  setting: Exclude<TextSetting, "kind" | "tfOutputKind">;
  placeholder?: string;
  width?: number;
}) {
  const analysis = useEditorStore((s) => s.analysis);
  const simulating = useEditorStore((s) => s.simulating);
  const setAnalysis = useEditorStore((s) => s.setAnalysis);
  const problem = settingProblems(analysis)[props.setting];
  return (
    <label style={LABEL}>
      {props.caption}
      <input
        aria-label={props.label}
        aria-invalid={problem?.level === "error" ? true : undefined}
        title={problem?.message ?? props.title}
        placeholder={props.placeholder}
        value={analysis[props.setting]}
        disabled={simulating}
        onChange={(e) => setAnalysis({ [props.setting]: e.target.value })}
        spellCheck={false}
        style={{
          ...CONTROL,
          width: props.width ?? 56,
          // Always set: removing it would also take the colour of `border` away.
          borderColor: !problem ? UI.border : problem.level === "error" ? UI.error : UI.warning,
        }}
      />
      {props.unit}
    </label>
  );
}

/** The time step that the transient settings give (#334), or nothing while one is invalid. */
function TranStepHint() {
  const t = useT();
  const step = useEditorStore((s) => tranStep(s.analysis));
  if (step === null) return null;
  return (
    <span
      style={{ fontSize: 12, color: UI.muted, whiteSpace: "nowrap" }}
      title={t("editor.sim.tran.stepHintTitle")}
    >
      {t("editor.sim.tran.stepHint", { step: formatSI(step, "s") })}
    </span>
  );
}

/** Room always kept for the message: its « ⚠… », to hover for the whole text. */
const MESSAGE_MIN_WIDTH = 24;

/**
 * The message at the end of the line of the settings, read there while a tooltip would not be seen:
 * why a value cannot be read, else what is suspect in it (« 10M » is 10 milli, #766), and that many
 * points may take a while (#409). It takes the room left by the settings, and is cut rather than
 * making the line scroll: the scroll bar would hide the frame of the fields.
 */
function SettingsMessage() {
  const t = useT();
  const analysis = useEditorStore((s) => s.analysis);
  const slow = useEditorStore((s) =>
    slowSimulationWarning(s.analysis, analysisSources(s.doc), analysisNodes(s.doc)),
  );
  const problems = Object.values(settingProblems(analysis));
  const problem = problems.find((p) => p.level === "error") ?? problems[0];
  const messages = [problem?.message, slow].filter((message) => message != null);
  if (messages.length === 0) return null;
  return (
    <span
      role="status"
      title={[...messages, ...(slow === null ? [] : [t("editor.sim.slowWarningTitle")])].join("\n")}
      style={{
        flex: "1 1 0",
        minWidth: MESSAGE_MIN_WIDTH,
        overflow: "hidden",
        textOverflow: "ellipsis",
        fontSize: 12,
        color: problem?.level === "error" ? UI.error : UI.warning,
        whiteSpace: "nowrap",
      }}
    >
      {messages.map((message) => `⚠ ${message}`).join(" ")}
    </span>
  );
}

/** Choice of the source that `.ac` excites, `.dc` sweeps, or `.tf`/`.noise` uses as input. */
function SourceSelect(props: {
  caption: string;
  label: string;
  title: string;
  sources: AnalysisSource[];
  setting: "acSource" | "dcSource" | "tfSource" | "noiseSource";
}) {
  const t = useT();
  const value = useEditorStore((s) => s.analysis[props.setting]);
  const simulating = useEditorStore((s) => s.simulating);
  const setAnalysis = useEditorStore((s) => s.setAnalysis);
  const chosen = chosenSource(props.sources, value);
  return (
    <label style={LABEL}>
      {props.caption}
      <select
        aria-label={props.label}
        title={props.sources.length > 0 ? props.title : t("editor.sim.source.noSourcesTitle")}
        value={chosen?.id ?? ""}
        disabled={simulating || props.sources.length === 0}
        onChange={(e) => {
          const id = e.target.value;
          const unit = props.sources.find((s) => s.id === id)?.unit;
          // A swept source of another unit takes the default range of its unit.
          const range =
            props.setting === "dcSource" && unit
              ? dcRangeFor(useEditorStore.getState().analysis, unit)
              : {};
          setAnalysis({ [props.setting]: id, ...range });
        }}
        style={CONTROL}
      >
        {props.sources.length === 0 && <option value="">{t("editor.sim.source.none")}</option>}
        {props.sources.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Option shown while the reference node set must be chosen again (never a node key `comp:pin`). */
const STALE_REF = "stale";

/** Optional reference node for differential output in `.tf` and `.noise` (ground by default). */
function RefNodeSelect(props: {
  nodes: AnalysisNode[];
  outputNode: AnalysisNode | undefined;
  setting: "tfRefPin" | "noiseRefPin";
}) {
  const t = useT();
  const value = useEditorStore((s) => s.analysis[props.setting]);
  const simulating = useEditorStore((s) => s.simulating);
  const setAnalysis = useEditorStore((s) => s.setAnalysis);
  const chosen = chosenRefNode(props.nodes, value);
  // A reference that is gone, or now on the output node, is shown as such rather than as the
  // ground: the simulation refuses it until another one (or the ground) is chosen.
  let selected = "";
  let problem: string | null = null;
  if (chosen === "gone") problem = t("store.sim.refNodeGone");
  else if (chosen && chosen === props.outputNode) problem = t("store.sim.outputRefSame");
  else if (chosen) selected = chosen.key;
  return (
    <label style={LABEL}>
      {t("editor.sim.node.refCaption")}
      <select
        aria-label={t("editor.sim.node.refLabel")}
        title={problem ?? t("editor.sim.node.refTitle")}
        aria-invalid={problem ? true : undefined}
        value={problem ? STALE_REF : selected}
        disabled={simulating || !props.outputNode}
        onChange={(e) => {
          const key = e.target.value;
          if (key === STALE_REF) return;
          const node = key ? props.nodes.find((n) => n.key === key) : undefined;
          setAnalysis({ [props.setting]: node ? node.pin : null });
        }}
        style={problem ? { ...CONTROL, borderColor: UI.error } : CONTROL}
      >
        {problem && (
          <option value={STALE_REF} disabled>
            {t("editor.sim.node.refAgain")}
          </option>
        )}
        <option value="">{t("editor.sim.node.ground")}</option>
        {props.nodes
          .filter((n) => n !== props.outputNode)
          .map((n) => (
            <option key={n.key} value={n.key}>
              {n.name}
            </option>
          ))}
      </select>
    </label>
  );
}

/** Output quantity of a `.tf` analysis: node voltage `v(node)` or voltage source current `i(V)`. */
function TfOutputSelect(props: {
  nodes: AnalysisNode[];
  sources: AnalysisSource[];
  inputSourceId: string | undefined;
}) {
  const t = useT();
  const analysis = useEditorStore((s) => s.analysis);
  const simulating = useEditorStore((s) => s.simulating);
  const setAnalysis = useEditorStore((s) => s.setAnalysis);
  const voltageSources = props.sources.filter((s) => s.unit === "V");
  const chosen = chosenTfOutput(analysis, props.sources, props.nodes, props.inputSourceId);
  const selectValue =
    chosen?.kind === "current"
      ? `src:${chosen.source.id}`
      : chosen
        ? `node:${chosen.node.key}`
        : "";
  return (
    <label style={LABEL}>
      {t("editor.sim.tf.outputCaption")}
      <select
        aria-label={t("editor.sim.tf.outputLabel")}
        title={chosen ? t("editor.sim.tf.outputTitle") : t("editor.sim.node.noNodesTitle")}
        value={selectValue}
        disabled={simulating || !chosen}
        onChange={(e) => {
          const v = e.target.value;
          if (v.startsWith("src:")) {
            setAnalysis({
              tfOutputKind: "current",
              tfOutputSource: v.slice(4),
              tfRefPin: null,
            });
            return;
          }
          if (v.startsWith("node:")) {
            const key = v.slice(5);
            const node = props.nodes.find((n) => n.key === key);
            if (!node) return;
            const sameRef = findNodeForPin(props.nodes, analysis.tfRefPin) === node;
            setAnalysis({
              tfOutputKind: "voltage",
              tfOutputPin: node.pin,
              ...(sameRef ? { tfRefPin: null } : {}),
            });
          }
        }}
        style={CONTROL}
      >
        {!chosen && <option value="">{t("editor.sim.node.none")}</option>}
        {props.nodes.length > 0 && (
          <optgroup label={t("editor.sim.tf.outputVoltageGroup")}>
            {props.nodes.map((n) => (
              <option key={n.key} value={`node:${n.key}`}>
                {`v(${n.name})`}
              </option>
            ))}
          </optgroup>
        )}
        {voltageSources.length > 0 && (
          <optgroup label={t("editor.sim.tf.outputCurrentGroup")}>
            {voltageSources.map((s) => (
              <option key={s.id} value={`src:${s.id}`}>
                {`i(${s.name})`}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </label>
  );
}

/** Output node of a `.noise` analysis. */
function NoiseOutputSelect(props: { nodes: AnalysisNode[]; inputSourceId: string | undefined }) {
  const t = useT();
  const analysis = useEditorStore((s) => s.analysis);
  const simulating = useEditorStore((s) => s.simulating);
  const setAnalysis = useEditorStore((s) => s.setAnalysis);
  const chosen = chosenOutputNode(props.nodes, analysis.noiseOutputPin, props.inputSourceId);
  return (
    <label style={LABEL}>
      {t("editor.sim.noise.outputCaption")}
      <select
        aria-label={t("editor.sim.noise.outputLabel")}
        title={
          props.nodes.length > 0
            ? t("editor.sim.noise.outputTitle")
            : t("editor.sim.node.noNodesTitle")
        }
        value={chosen?.key ?? ""}
        disabled={simulating || props.nodes.length === 0}
        onChange={(e) => {
          const node = props.nodes.find((n) => n.key === e.target.value);
          if (!node) return;
          const sameRef = findNodeForPin(props.nodes, analysis.noiseRefPin) === node;
          setAnalysis({
            noiseOutputPin: node.pin,
            ...(sameRef ? { noiseRefPin: null } : {}),
          });
        }}
        style={CONTROL}
      >
        {props.nodes.length === 0 && <option value="">{t("editor.sim.node.none")}</option>}
        {props.nodes.map((n) => (
          <option key={n.key} value={n.key}>
            {n.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Compact live progress indicator shown next to the Stop button (#242). */
function SimulationProgressBadge() {
  const t = useT();
  // `formatSimulationProgress` reads the active locale (decimal separator, "%"): subscribing to
  // it renders the badge again when the language changes.
  useLocale();
  const simulating = useEditorStore((s) => s.simulating);
  const progress = useEditorStore((s) => s.simulationProgress);
  const formatted = simulating ? formatSimulationProgress(progress) : null;
  if (!formatted) return null;
  return (
    <div
      role="progressbar"
      aria-label={t("editor.sim.progress.aria")}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={formatted.percent ?? undefined}
      aria-valuetext={formatted.text}
      title={t("editor.sim.progress.title", { progress: formatted.text })}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        fontSize: 12,
        color: COLORS.text,
        whiteSpace: "nowrap",
      }}
    >
      {formatted.percent !== null && (
        <span
          aria-hidden="true"
          style={{
            width: 64,
            height: 6,
            borderRadius: 3,
            background: UI.border,
            overflow: "hidden",
            flexShrink: 0,
          }}
        >
          <span
            style={{
              display: "block",
              width: `${formatted.percent}%`,
              height: "100%",
              background: COLORS.selected,
              transition: "width 120ms linear",
            }}
          />
        </span>
      )}
      <span
        style={{
          fontVariantNumeric: "tabular-nums",
          minWidth: formatted.detail ? "21ch" : "4ch",
        }}
      >
        {formatted.text}
      </span>
    </div>
  );
}

/**
 * Longest wait for the frame that shows « Simulate » after a simulation, in ms (#667). Well over
 * the time the curves may still take to be drawn after the button.
 */
const FRAME_FALLBACK_MS = 2000;

/**
 * Tells whether a click on the Simulate / Stop button was made while it still showed « Stop »
 * (#667). At the end of a big simulation the page does not answer for about a second (reading the
 * result, then drawing it): a click on « Stop » made then is handled late, once the simulation is
 * over and the button says « Simulate », and would run a new one.
 *
 * When a simulation ends, the button is taken as still showing « Stop » until the next frame is
 * drawn (`requestAnimationFrame`): a click waiting behind the long tasks is handled before it.
 * After that, a click whose `timeStamp` is older than that frame was made before « Simulate » was
 * on screen (`event.timeStamp` and `performance.now()` count from the same origin).
 */
function useLateStopClick(simulating: boolean): (event: MouseEvent) => boolean {
  /** When « Simulate » was on screen again; null until then, -Infinity before any simulation. */
  const shownAt = useRef<number | null>(Number.NEGATIVE_INFINITY);
  const wasSimulating = useRef(simulating);
  // A layout effect: set in the same task as the render, before a click waiting behind it.
  useLayoutEffect(() => {
    const ended = wasSimulating.current && !simulating;
    wasSimulating.current = simulating;
    if (!ended) return;
    shownAt.current = null;
    const cancel = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
    const shown = () => {
      cancel();
      shownAt.current ??= performance.now();
    };
    const frame = requestAnimationFrame(shown);
    // No frame may be drawn while the window is hidden: the button must not stay deaf until then.
    const timer = setTimeout(shown, FRAME_FALLBACK_MS);
    return cancel;
  }, [simulating]);
  return (event) => !simulating && (shownAt.current === null || event.timeStamp < shownAt.current);
}

/**
 * Analysis and the Simulate / Stop button, side by side in the toolbar; the settings of the
 * analysis on a line of their own below (#339).
 */
export function SimulationControls() {
  const t = useT();
  const locale = useLocale();
  const analysis = useEditorStore((s) => s.analysis);
  const simulating = useEditorStore((s) => s.simulating);
  const lateStopClick = useLateStopClick(simulating);
  const setAnalysis = useEditorStore((s) => s.setAnalysis);
  const doc = useEditorStore((s) => s.doc);
  const sources = useMemo(() => analysisSources(doc), [doc]);
  const nodes = useMemo(() => (locale ? analysisNodes(doc) : []), [doc, locale]);
  const dcUnit = chosenSource(sources, analysis.dcSource)?.unit ?? "V";
  const tfInput = chosenSource(sources, analysis.tfSource)?.id;
  const tfOutput = chosenTfOutput(analysis, sources, nodes, tfInput);
  const noiseInput = chosenSource(sources, analysis.noiseSource)?.id;
  const noiseOutput = chosenOutputNode(nodes, analysis.noiseOutputPin, noiseInput);

  return (
    <>
      <select
        aria-label={t("editor.sim.analysis.aria")}
        title={t("editor.sim.analysis.title")}
        value={analysis.kind}
        disabled={simulating}
        onChange={(e) => {
          const kind = e.target.value as AnalysisKind;
          const unit = chosenSource(sources, analysis.dcSource)?.unit;
          // Sweeping a current source: start from milliamperes, not from volts as amperes.
          setAnalysis({ kind, ...(kind === "dc" && unit ? dcRangeFor(analysis, unit) : {}) });
        }}
        style={CONTROL}
      >
        {ANALYSES.map((a) => (
          <option key={a.kind} value={a.kind}>
            {t("editor.sim.analysis.option", { label: t(a.labelKey) })}
          </option>
        ))}
      </select>
      <button
        type="button"
        title={simulating ? t("editor.sim.stopTitle") : t("editor.sim.runTitle")}
        onClick={(e) => {
          // A late click on « Stop »: the simulation it meant to stop is over, its result stays.
          if (lateStopClick(e)) return;
          void runSimulation();
        }}
        style={{
          padding: "5px 12px",
          border: `1px solid ${simulating ? UI.danger : UI.success}`,
          borderRadius: 5,
          background: simulating ? UI.danger : UI.success,
          color: UI.onAccent,
          fontWeight: 600,
          font: "inherit",
          cursor: "pointer",
        }}
      >
        {simulating ? t("editor.sim.stop") : t("editor.sim.run")}
      </button>
      <SimulationProgressBadge />
      <div role="group" aria-label={t("editor.sim.settings.aria")} style={SETTINGS_ROW}>
        <div style={SETTINGS_FIELDS}>
          {analysis.kind === "op" && (
            <span style={{ fontSize: 12, color: UI.muted }}>{t("editor.sim.op.hint")}</span>
          )}
          {analysis.kind === "tran" && (
            <>
              <Field
                caption={t("editor.sim.tran.stopCaption")}
                label={t("editor.sim.tran.stopLabel")}
                title={t("editor.sim.tran.stopTitle")}
                unit="s"
                setting="stopTime"
              />
              <Field
                caption={t("editor.sim.tran.pointsCaption")}
                label={t("editor.sim.tran.pointsLabel")}
                title={t("editor.sim.tran.pointsTitle")}
                setting="tranPoints"
                placeholder={String(DEFAULT_TRAN_POINTS)}
                width={56}
              />
              <TranStepHint />
              <Field
                caption={t("editor.sim.tran.startCaption")}
                label={t("editor.sim.tran.startLabel")}
                title={t("editor.sim.tran.startTitle")}
                unit="s"
                setting="startTime"
                placeholder="0"
              />
              <Field
                caption={t("editor.sim.tran.maxStepCaption")}
                label={t("editor.sim.tran.maxStepLabel")}
                title={t("editor.sim.tran.maxStepTitle")}
                unit="s"
                setting="maxStep"
                placeholder={t("editor.sim.tran.maxStepAuto")}
              />
            </>
          )}
          {analysis.kind === "ac" && (
            <>
              <SourceSelect
                caption={t("editor.sim.ac.sourceCaption")}
                label={t("editor.sim.ac.sourceLabel")}
                title={t("editor.sim.ac.sourceTitle")}
                sources={sources}
                setting="acSource"
              />
              <Field
                caption={t("editor.sim.ac.startCaption")}
                label={t("editor.sim.ac.startLabel")}
                title={t("editor.sim.ac.startTitle")}
                unit="Hz"
                setting="acStart"
              />
              <Field
                caption={t("editor.sim.ac.stopCaption")}
                label={t("editor.sim.ac.stopLabel")}
                title={t("editor.sim.ac.stopTitle")}
                unit="Hz"
                setting="acStop"
              />
              <Field
                caption={t("editor.sim.ac.pointsCaption")}
                label={t("editor.sim.ac.pointsLabel")}
                title={t("editor.sim.ac.pointsTitle")}
                unit={t("editor.sim.ac.pointsUnit")}
                setting="acPoints"
                width={36}
              />
            </>
          )}
          {analysis.kind === "dc" && (
            <>
              <SourceSelect
                caption={t("editor.sim.dc.sourceCaption")}
                label={t("editor.sim.dc.sourceLabel")}
                title={t("editor.sim.dc.sourceTitle")}
                sources={sources}
                setting="dcSource"
              />
              <Field
                caption={t("editor.sim.dc.startCaption")}
                label={t("editor.sim.dc.startLabel", { unit: dcUnit })}
                title={t("editor.sim.dc.startTitle")}
                unit={dcUnit}
                setting="dcStart"
                width={44}
              />
              <Field
                caption={t("editor.sim.dc.stopCaption")}
                label={t("editor.sim.dc.stopLabel", { unit: dcUnit })}
                title={t("editor.sim.dc.stopTitle")}
                unit={dcUnit}
                setting="dcStop"
                width={44}
              />
              <Field
                caption={t("editor.sim.dc.stepCaption")}
                label={t("editor.sim.dc.stepLabel", { unit: dcUnit })}
                title={t("editor.sim.dc.stepTitle")}
                unit={dcUnit}
                setting="dcStep"
                width={44}
              />
            </>
          )}
          {analysis.kind === "tf" && (
            <>
              <SourceSelect
                caption={t("editor.sim.tf.sourceCaption")}
                label={t("editor.sim.tf.sourceLabel")}
                title={t("editor.sim.tf.sourceTitle")}
                sources={sources}
                setting="tfSource"
              />
              <TfOutputSelect nodes={nodes} sources={sources} inputSourceId={tfInput} />
              {tfOutput?.kind === "voltage" && (
                <RefNodeSelect nodes={nodes} outputNode={tfOutput.node} setting="tfRefPin" />
              )}
            </>
          )}
          {analysis.kind === "noise" && (
            <>
              <SourceSelect
                caption={t("editor.sim.noise.sourceCaption")}
                label={t("editor.sim.noise.sourceLabel")}
                title={t("editor.sim.noise.sourceTitle")}
                sources={sources}
                setting="noiseSource"
              />
              <NoiseOutputSelect nodes={nodes} inputSourceId={noiseInput} />
              <RefNodeSelect nodes={nodes} outputNode={noiseOutput} setting="noiseRefPin" />
              <Field
                caption={t("editor.sim.ac.startCaption")}
                label={t("editor.sim.ac.startLabel")}
                title={t("editor.sim.ac.startTitle")}
                unit="Hz"
                setting="noiseStart"
              />
              <Field
                caption={t("editor.sim.ac.stopCaption")}
                label={t("editor.sim.ac.stopLabel")}
                title={t("editor.sim.ac.stopTitle")}
                unit="Hz"
                setting="noiseStop"
              />
              <Field
                caption={t("editor.sim.ac.pointsCaption")}
                label={t("editor.sim.ac.pointsLabel")}
                title={t("editor.sim.ac.pointsTitle")}
                unit={t("editor.sim.ac.pointsUnit")}
                setting="noisePoints"
                width={36}
              />
            </>
          )}
          {supportsParameterStep(analysis.kind) && <ParameterStepControls />}
          <SchematicParametersControls />
        </div>
        <SettingsMessage />
      </div>
    </>
  );
}

/**
 * One error or warning of the report. If it points at elements of the schematic (`mark`, #253),
 * it is a link: clicking it shows them on the canvas and selects them.
 */
function DiagnosticItem({ message, mark }: { message: string; mark: DiagnosticMark | undefined }) {
  const t = useT();
  const select = useEditorStore((s) => s.select);
  if (!mark) return <li>{message}</li>;
  return (
    <li>
      <button
        type="button"
        title={t("editor.sim.diagnostic.showOnSchematic")}
        onClick={() => {
          showArea(mark.bounds);
          select([...mark.components, ...mark.wires, ...mark.junctions]);
        }}
        style={{
          padding: 0,
          border: "none",
          background: "none",
          color: "inherit",
          font: "inherit",
          textAlign: "left",
          textDecoration: "underline dotted",
          textUnderlineOffset: 2,
          cursor: "pointer",
        }}
      >
        {message}
      </button>
    </li>
  );
}

/** Narrowest column of values of an operating point: label and value side by side (#586). */
const OP_COLUMN_MIN_WIDTH = 200;
/** Widest column of an operating point, so that a value never ends up far from its label. */
const OP_COLUMN_MAX_WIDTH = 280;
/**
 * Columns of a group: as many as fit, each 200 to 280 px wide, so that the gap between two
 * columns stays the same. Below 200 px the single column takes the panel width (no overflow).
 */
const OP_GRID_COLUMNS = `repeat(auto-fill, minmax(min(${OP_COLUMN_MIN_WIDTH}px, 100%), ${OP_COLUMN_MAX_WIDTH}px))`;

/**
 * Values of an operating point, by group (#292). Hovering a line, or focusing it with the
 * keyboard, highlights its node or component on the schematic.
 *
 * The groups sit side by side and wrap to the next line when the panel is narrow (#586). Each
 * group grows in proportion to its number of lines, and its lines fill as many columns as its
 * width allows: a long group spreads over the width of the panel instead of one long column.
 */
function OperatingPointGroups({ groups }: { groups: OperatingPointGroup[] }) {
  const t = useT();
  const setReportHighlight = useEditorStore((s) => s.setReportHighlight);
  const id = useId();
  return (
    <div style={{ display: "flex", flexWrap: "wrap", columnGap: 24, rowGap: 4 }}>
      {groups.map((g, i) => (
        <section
          key={g.title}
          aria-labelledby={`${id}-${i}`}
          style={{ flex: `${g.rows.length} 1 ${OP_COLUMN_MIN_WIDTH}px`, minWidth: 0 }}
        >
          <h3
            id={`${id}-${i}`}
            style={{ margin: "6px 0 2px", fontSize: "inherit", fontWeight: 600 }}
          >
            {g.title}
          </h3>
          <ul
            style={{
              display: "grid",
              gridTemplateColumns: OP_GRID_COLUMNS,
              columnGap: 24,
              margin: 0,
              padding: 0,
              listStyle: "none",
            }}
          >
            {g.rows.map((r) => (
              <li
                key={r.key}
                tabIndex={r.highlight ? 0 : undefined}
                title={r.highlight ? t("editor.sim.op.hoverHint") : undefined}
                onMouseEnter={() => setReportHighlight(r.highlight)}
                onMouseLeave={() => setReportHighlight(null)}
                onFocus={() => setReportHighlight(r.highlight)}
                onBlur={() => setReportHighlight(null)}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 12,
                  padding: "1px 0",
                  cursor: r.highlight ? "default" : undefined,
                }}
              >
                <span>{r.label}</span>
                <span style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
                  {r.value}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/**
 * What a parameter sweep ran (#608): the swept name and its values. The values of an operating
 * point shown below are those of the first value.
 */
function SweepSummary({ result }: { result: SimulationResult }) {
  const t = useT();
  const sweep = result.sweep;
  const steps = result.steps ?? [];
  const first = steps[0];
  if (!sweep || !first) return null;
  const values = steps.map((s) => formatSI(s.value, sweep.unit)).join(", ");
  const name = sweep.target === "temperature" ? t("editor.sim.step.temperatureShort") : sweep.name;
  return (
    <p>
      {tPlural(
        steps.length,
        { one: "editor.sim.report.sweep.one", other: "editor.sim.report.sweep.other" },
        { name, count: steps.length, values },
      )}
      {result.analysis === "op" &&
        ` ${t("editor.sim.report.sweepFirst", { name, value: formatSI(first.value, sweep.unit) })}`}
    </p>
  );
}

/** Errors and warnings of the last simulation, and the values of an operating point. */
export function SimulationReport() {
  const t = useT();
  // The memos below build translated texts (labels, SI values) from the store: `locale` is in
  // their conditions (always true) so that they are computed again when the language changes.
  const locale = useLocale();
  const simulating = useEditorStore((s) => s.simulating);
  const error = useEditorStore((s) => s.simulationError);
  const result = useEditorStore(freshSimulation);
  const stale = useEditorStore((s) => s.simulation !== null && freshSimulation(s) === null);
  const doc = useEditorStore((s) => s.doc);
  const showValues = useEditorStore((s) => s.showValues);
  const setShowValues = useEditorStore((s) => s.setShowValues);
  const nets = useEditorStore((s) => s.simulation?.nets);
  const marks = useMemo(
    () =>
      new Map(
        (locale && result ? diagnosticMarks(doc, result, nets ?? {}) : []).map((m) => [m.key, m]),
      ),
    [doc, result, nets, locale],
  );
  const table = useMemo(
    () =>
      locale && result
        ? operatingPointTable(doc, result, nets ?? {}, terminalVoltageRows(doc, result, nets ?? {}))
        : [],
    [doc, result, nets, locale],
  );
  const setReportHighlight = useEditorStore((s) => s.setReportHighlight);
  // A line hovered when the table goes away (new simulation, edit) must not stay highlighted.
  useEffect(() => () => setReportHighlight(null), [table, setReportHighlight]);

  if (simulating) return <p style={{ color: UI.muted }}>{t("editor.sim.report.running")}</p>;
  if (error) return <p style={{ color: UI.error }}>{error}</p>;
  if (stale) {
    return <p style={{ color: UI.muted }}>{t("editor.sim.report.stale")}</p>;
  }
  if (!result) {
    return <p style={{ color: UI.muted }}>{t("editor.sim.report.empty")}</p>;
  }
  const errors = result.errors ?? [];
  const warnings = result.warnings ?? [];
  return (
    <div style={{ fontSize: 12 }}>
      {errors.length > 0 && (
        <>
          <p style={{ color: UI.error, fontWeight: 600 }}>{t("editor.sim.report.failed")}</p>
          <ul style={{ color: UI.error, paddingLeft: 18 }}>
            {errors.map((d, i) => (
              <DiagnosticItem
                key={i}
                message={translateDiagnostic(d, locale)}
                mark={marks.get(`error:${i}`)}
              />
            ))}
          </ul>
        </>
      )}
      {warnings.length > 0 && (
        <ul style={{ color: UI.warning, paddingLeft: 18 }}>
          {warnings.map((d, i) => (
            <DiagnosticItem
              key={i}
              message={translateDiagnostic(d, locale)}
              mark={marks.get(`warning:${i}`)}
            />
          ))}
        </ul>
      )}
      {errors.length === 0 && <SweepSummary result={result} />}
      {errors.length === 0 && result.analysis === "op" && (
        <>
          <label style={{ display: "flex", alignItems: "center", gap: 6, margin: "6px 0" }}>
            <input
              type="checkbox"
              checked={showValues}
              onChange={(e) => setShowValues(e.target.checked)}
            />
            {t("editor.sim.report.showValues")}
          </label>
          <OperatingPointGroups groups={table} />
        </>
      )}
      {errors.length === 0 && result.analysis !== "op" && (
        <p>
          {t("editor.sim.report.done", {
            points: result.axis?.values.length ?? 0,
            traces: (result.traces ?? []).length,
            names: (result.traces ?? []).map((trace) => trace.name).join(", "),
          })}
        </p>
      )}
    </div>
  );
}
