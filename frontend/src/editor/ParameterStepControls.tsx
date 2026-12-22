// Parameter sweep (`.step`, #608, #611): a button at the end of the line of the analysis settings,
// that opens a small panel to choose what to sweep (a component or the temperature) and its values.
// The panel floats over the canvas, so the line of the settings keeps its height (#339).

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { tPlural, useT } from "../i18n";
import {
  chosenStepComponent,
  dcSweptSource,
  retarget,
  stepValueCount,
  steppableComponents,
  stepWarning,
  TEMPERATURE_MODES,
  toParameterStep,
  useEditorStore,
  type StepMode,
  type StepSettings,
} from "../store";
import { COLORS, UI } from "./theme";

const CONTROL: CSSProperties = {
  padding: "4px 8px",
  border: `1px solid ${UI.border}`,
  borderRadius: 5,
  background: UI.surface,
  color: COLORS.text,
  font: "inherit",
  fontSize: 12,
};

const LABEL: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 };

/** Value of the "Sweep" menu for the temperature (component ids never start with "@"). */
const TEMPERATURE = "@temperature";
/** Value of the "Sweep" menu while the swept component is gone: something is to be chosen. */
const MISSING = "@missing";

const MODES: { mode: StepMode; labelKey: `editor.sim.step.mode.${StepMode}` }[] = [
  { mode: "list", labelKey: "editor.sim.step.mode.list" },
  { mode: "linear", labelKey: "editor.sim.step.mode.linear" },
  { mode: "decade", labelKey: "editor.sim.step.mode.decade" },
  { mode: "octave", labelKey: "editor.sim.step.mode.octave" },
];

/** "3 valeurs", "1 valeur". */
const valueCount = (count: number) =>
  tPlural(
    count,
    { one: "editor.sim.step.count.one", other: "editor.sim.step.count.other" },
    { count },
  );

/** A value of the sweep typed as text, with its caption and unit. */
function StepField(props: {
  caption?: string;
  label: string;
  unit?: string;
  setting: keyof Pick<StepSettings, "list" | "start" | "stop" | "step" | "points">;
  width?: number;
  placeholder?: string;
}) {
  const value = useEditorStore((s) => s.parameterStep[props.setting]);
  const simulating = useEditorStore((s) => s.simulating);
  const setParameterStep = useEditorStore((s) => s.setParameterStep);
  return (
    <label style={LABEL}>
      {props.caption}
      <input
        aria-label={props.label}
        value={value}
        placeholder={props.placeholder}
        disabled={simulating}
        onChange={(e) => setParameterStep({ [props.setting]: e.target.value })}
        spellCheck={false}
        style={{ ...CONTROL, width: props.width ?? 56 }}
      />
      {props.unit}
    </label>
  );
}

/** The panel of the sweep: what is swept, how the values are given, and the values. */
function StepPanel({ unit }: { unit: string }) {
  const t = useT();
  const settings = useEditorStore((s) => s.parameterStep);
  const simulating = useEditorStore((s) => s.simulating);
  const setParameterStep = useEditorStore((s) => s.setParameterStep);
  const doc = useEditorStore((s) => s.doc);
  const analysis = useEditorStore((s) => s.analysis);
  const components = useMemo(
    () => steppableComponents(doc, dcSweptSource(analysis, doc)),
    [doc, analysis],
  );
  const chosen = chosenStepComponent(components, settings.componentId);
  const built = useMemo(() => toParameterStep(settings, doc, analysis), [settings, doc, analysis]);

  const target = !settings.enabled
    ? ""
    : settings.target === "temperature"
      ? TEMPERATURE
      : (chosen?.id ?? MISSING);
  // Not while the swept component is to be chosen again: its values are those of the former one.
  // Kept next to an error on the values, that "M" often explains: "1k" to "1M" goes down.
  const warning = settings.enabled && target !== MISSING ? stepWarning(settings, unit) : null;
  const modes = settings.target === "temperature" ? TEMPERATURE_MODES : MODES.map((m) => m.mode);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <label style={LABEL}>
        {t("editor.sim.step.targetCaption")}
        <select
          aria-label={t("editor.sim.step.targetLabel")}
          value={target}
          disabled={simulating}
          onChange={(e) => {
            const value = e.target.value;
            if (value === "") {
              setParameterStep({ enabled: false });
              return;
            }
            const component = components.find((c) => c.id === value);
            setParameterStep({
              enabled: true,
              ...retarget(settings, value === TEMPERATURE ? "temperature" : "component", component),
            });
          }}
          style={CONTROL}
        >
          <option value="">{t("editor.sim.step.none")}</option>
          {target === MISSING && (
            <option value={MISSING} disabled>
              {t("editor.sim.step.choose")}
            </option>
          )}
          {components.map((c) => (
            <option key={c.id} value={c.id}>
              {t("editor.sim.step.componentOption", { name: c.name, unit: c.unit })}
            </option>
          ))}
          <option value={TEMPERATURE}>{t("editor.sim.step.temperature")}</option>
        </select>
      </label>
      {components.length === 0 && (
        <span style={{ fontSize: 12, color: UI.muted }}>{t("editor.sim.step.noComponents")}</span>
      )}
      {settings.enabled && (
        <>
          <label style={LABEL}>
            {t("editor.sim.step.modeCaption")}
            <select
              aria-label={t("editor.sim.step.modeLabel")}
              value={settings.mode}
              disabled={simulating}
              onChange={(e) => setParameterStep({ mode: e.target.value as StepMode })}
              style={CONTROL}
            >
              {MODES.filter((m) => modes.includes(m.mode)).map((m) => (
                <option key={m.mode} value={m.mode}>
                  {t(m.labelKey)}
                </option>
              ))}
            </select>
          </label>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            {settings.mode === "list" ? (
              <StepField
                caption={t("editor.sim.step.listCaption")}
                label={t("editor.sim.step.listLabel")}
                unit={unit}
                setting="list"
                width={160}
              />
            ) : (
              <>
                <StepField
                  caption={t("editor.sim.step.startCaption")}
                  label={t("editor.sim.step.startLabel")}
                  unit={unit}
                  setting="start"
                />
                <StepField
                  caption={t("editor.sim.step.stopCaption")}
                  label={t("editor.sim.step.stopLabel")}
                  unit={unit}
                  setting="stop"
                />
                {settings.mode === "linear" ? (
                  <StepField
                    caption={t("editor.sim.step.stepCaption")}
                    label={t("editor.sim.step.stepLabel")}
                    unit={unit}
                    setting="step"
                  />
                ) : (
                  <StepField
                    label={t("editor.sim.step.pointsLabel")}
                    unit={t(
                      settings.mode === "decade"
                        ? "editor.sim.step.perDecade"
                        : "editor.sim.step.perOctave",
                    )}
                    setting="points"
                    width={36}
                  />
                )}
              </>
            )}
          </div>
          <span
            role="status"
            style={{ fontSize: 12, color: "error" in built ? UI.error : UI.muted, maxWidth: 360 }}
          >
            {"error" in built
              ? built.error
              : built.step && valueCount(stepValueCount(built.step.values))}
            {warning && (
              <span style={{ display: "block", color: UI.warning }}>
                {"⚠ "}
                {warning}
              </span>
            )}
          </span>
        </>
      )}
    </div>
  );
}

/**
 * The "Sweep" button of the analysis settings (#608): it says what is swept, and opens the panel
 * of the sweep. A press outside the panel, or Escape, closes it.
 */
export function ParameterStepControls() {
  const t = useT();
  const settings = useEditorStore((s) => s.parameterStep);
  const doc = useEditorStore((s) => s.doc);
  const analysis = useEditorStore((s) => s.analysis);
  const built = useMemo(() => toParameterStep(settings, doc, analysis), [settings, doc, analysis]);
  const chosen = chosenStepComponent(steppableComponents(doc), settings.componentId);
  const unit = settings.target === "temperature" ? "°C" : (chosen?.unit ?? "");
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!at) return;
    const onDown = (e: MouseEvent) => {
      const inside = (el: HTMLElement | null) => el?.contains(e.target as Node) ?? false;
      if (!inside(panel.current) && !inside(button.current)) setAt(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAt(null);
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [at]);

  let caption = t("editor.sim.step.button");
  if (settings.enabled) {
    const what =
      settings.target === "temperature" ? t("editor.sim.step.temperatureShort") : chosen?.name;
    caption =
      "error" in built || !built.step || !what
        ? t("editor.sim.step.buttonInvalid")
        : t("editor.sim.step.buttonOn", {
            what,
            values: valueCount(stepValueCount(built.step.values)),
          });
  }
  const invalid = settings.enabled && "error" in built;

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-expanded={at !== null}
        aria-haspopup="dialog"
        title={t("editor.sim.step.buttonTitle")}
        onClick={() => {
          if (at) {
            setAt(null);
            return;
          }
          // Fixed under the button: the line of the settings would clip a panel inside it.
          const rect = button.current?.getBoundingClientRect();
          setAt({ left: rect?.left ?? 0, top: (rect?.bottom ?? 0) + 4 });
        }}
        style={{
          ...CONTROL,
          whiteSpace: "nowrap",
          cursor: "pointer",
          borderColor: invalid ? UI.error : settings.enabled ? COLORS.selected : UI.border,
          color: invalid ? UI.error : COLORS.text,
          fontWeight: settings.enabled ? 600 : undefined,
        }}
      >
        {caption}
      </button>
      {at && (
        <div
          ref={panel}
          role="dialog"
          aria-label={t("editor.sim.step.panelLabel")}
          style={{
            position: "fixed",
            left: at.left,
            top: at.top,
            zIndex: 20,
            padding: 10,
            border: `1px solid ${UI.border}`,
            borderRadius: 6,
            background: UI.surface,
            boxShadow: `0 4px 12px ${UI.shadow}`,
            color: COLORS.text,
          }}
        >
          <StepPanel unit={unit} />
        </div>
      )}
    </>
  );
}
