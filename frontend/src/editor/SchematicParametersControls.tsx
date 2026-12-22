// Schematic parameters (`.param`, #612): a button in the analysis settings row that opens a
// floating panel to add, edit or remove named values (`Rbase = 1k`) used by `{2*Rbase}` formulas
// in component fields.

import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { useLocale, useT } from "../i18n";
import { MAX_SCHEMATIC_PARAMETERS, parameterProblems, useEditorStore } from "../store";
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

const MARGIN = 8;

function ParametersPanel() {
  const t = useT();
  const locale = useLocale();
  const parameters = useEditorStore((s) => s.doc.parameters);
  const simulating = useEditorStore((s) => s.simulating);
  const addSchematicParameter = useEditorStore((s) => s.addSchematicParameter);
  const updateSchematicParameter = useEditorStore((s) => s.updateSchematicParameter);
  const removeSchematicParameter = useEditorStore((s) => s.removeSchematicParameter);
  const problems = useMemo(
    () => (locale ? parameterProblems(parameters) : []),
    [parameters, locale],
  );
  const full = parameters.length >= MAX_SCHEMATIC_PARAMETERS;
  const rowId = useId();
  const nameInputs = useRef<(HTMLInputElement | null)[]>([]);
  const pendingFocusIndex = useRef<number | null>(null);

  useEffect(() => {
    const idx = pendingFocusIndex.current;
    if (idx === null) return;
    const input = nameInputs.current[idx];
    if (input) {
      input.focus();
      input.select();
      pendingFocusIndex.current = null;
    }
  }, [parameters.length]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 290, maxWidth: 380 }}>
      <p style={{ margin: 0, fontSize: 12, color: UI.muted, lineHeight: 1.4 }}>
        {t("editor.sim.params.hint")}
      </p>
      {parameters.length === 0 ? (
        <p style={{ margin: 0, fontSize: 12, color: UI.muted }}>{t("editor.sim.params.empty")}</p>
      ) : (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 6,
            maxHeight: 260,
            overflowY: "auto",
          }}
        >
          {parameters.map((param, index) => {
            const problem = problems[index] ?? null;
            const problemColor = problem?.level === "warning" ? UI.warning : UI.error;
            const nameProblem = problem?.field === "name";
            const valueProblem = problem?.field === "value";
            const problemId = `${rowId}-problem-${index}`;
            const labelName = param.name.trim() || `#${index + 1}`;
            return (
              <div key={index} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input
                    ref={(el) => {
                      nameInputs.current[index] = el;
                    }}
                    aria-label={t("editor.sim.params.nameLabel", { index: index + 1 })}
                    placeholder="Rbase"
                    value={param.name}
                    disabled={simulating}
                    onFocus={() => useEditorStore.getState().sealHistory()}
                    onChange={(e) => updateSchematicParameter(index, { name: e.target.value })}
                    spellCheck={false}
                    aria-invalid={nameProblem && problem.level === "error" ? true : undefined}
                    aria-describedby={nameProblem ? problemId : undefined}
                    style={{
                      ...CONTROL,
                      width: 92,
                      borderColor: nameProblem ? problemColor : UI.border,
                    }}
                  />
                  <span aria-hidden="true" style={{ fontSize: 12, color: UI.muted }}>
                    =
                  </span>
                  <input
                    aria-label={t("editor.sim.params.valueLabel", { index: index + 1 })}
                    placeholder="1k"
                    value={param.value}
                    disabled={simulating}
                    onFocus={() => useEditorStore.getState().sealHistory()}
                    onChange={(e) => updateSchematicParameter(index, { value: e.target.value })}
                    spellCheck={false}
                    aria-invalid={valueProblem && problem.level === "error" ? true : undefined}
                    aria-describedby={valueProblem ? problemId : undefined}
                    style={{
                      ...CONTROL,
                      flex: 1,
                      minWidth: 110,
                      borderColor: valueProblem ? problemColor : UI.border,
                    }}
                  />
                  <button
                    type="button"
                    aria-label={t("editor.sim.params.removeLabel", { name: labelName })}
                    title={t("editor.sim.params.removeLabel", { name: labelName })}
                    disabled={simulating}
                    onClick={() => removeSchematicParameter(index)}
                    style={{
                      ...CONTROL,
                      padding: "4px 7px",
                      cursor: simulating ? "default" : "pointer",
                      opacity: simulating ? 0.5 : 1,
                    }}
                  >
                    ×
                  </button>
                </div>
                {problem && (
                  <p id={problemId} style={{ margin: 0, fontSize: 12, color: problemColor }}>
                    {problem.message}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
      <button
        type="button"
        disabled={simulating || full}
        onClick={() => {
          pendingFocusIndex.current = parameters.length;
          addSchematicParameter();
        }}
        style={{
          ...CONTROL,
          alignSelf: "flex-start",
          cursor: simulating || full ? "default" : "pointer",
          opacity: simulating || full ? 0.5 : 1,
        }}
      >
        {t("editor.sim.params.add")}
      </button>
      {full && (
        <p style={{ margin: 0, fontSize: 12, color: UI.muted }}>
          {t("editor.sim.params.full", { max: MAX_SCHEMATIC_PARAMETERS })}
        </p>
      )}
    </div>
  );
}

/**
 * The "Parameters" button of the analysis settings (#612): shows how many parameters exist (or
 * whether one has an error or a warning) and opens the floating editor panel.
 */
export function SchematicParametersControls() {
  const t = useT();
  const locale = useLocale();
  const parameters = useEditorStore((s) => s.doc.parameters);
  const problems = useMemo(
    () => (locale ? parameterProblems(parameters) : []),
    [parameters, locale],
  );
  const count = parameters.length;
  // Said on the button too: the panel is usually closed when a file is opened or simulated (#766).
  const firstError = problems.find((p) => p?.level === "error");
  const warning = firstError ? undefined : problems.find((p) => p?.level === "warning");
  const invalid = Boolean(firstError);
  const problemColor = invalid ? UI.error : warning ? UI.warning : undefined;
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

  useLayoutEffect(() => {
    const el = panel.current;
    if (!at || !el) return;
    const rect = el.getBoundingClientRect();
    const maxLeft = Math.max(MARGIN, window.innerWidth - rect.width - MARGIN);
    el.style.left = `${Math.min(Math.max(MARGIN, at.left), maxLeft)}px`;
  }, [at, parameters.length]);

  const caption = invalid
    ? t("editor.sim.params.buttonInvalid")
    : warning
      ? t("editor.sim.params.buttonWarning")
      : count > 0
        ? t("editor.sim.params.buttonCount", { count })
        : t("editor.sim.params.button");

  const onPanelKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Keep editor shortcuts (R, M, W, T, P, Delete…) from firing while typing inside the panel.
    e.stopPropagation();
    if (e.key === "Escape") {
      setAt(null);
      button.current?.focus();
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-expanded={at !== null}
        aria-haspopup="dialog"
        title={(firstError ?? warning)?.message ?? t("editor.sim.params.buttonTitle")}
        onClick={() => {
          if (at) {
            setAt(null);
            return;
          }
          const rect = button.current?.getBoundingClientRect();
          setAt({ left: rect?.left ?? 0, top: (rect?.bottom ?? 0) + 4 });
        }}
        style={{
          ...CONTROL,
          whiteSpace: "nowrap",
          cursor: "pointer",
          borderColor: problemColor ?? (count > 0 ? COLORS.selected : UI.border),
          color: problemColor ?? COLORS.text,
          fontWeight: count > 0 ? 600 : undefined,
        }}
      >
        {caption}
      </button>
      {at && (
        <div
          ref={panel}
          role="dialog"
          aria-label={t("editor.sim.params.panelLabel")}
          onKeyDown={onPanelKeyDown}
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
          <ParametersPanel />
        </div>
      )}
    </>
  );
}
