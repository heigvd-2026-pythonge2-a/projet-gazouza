import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";

import { useT } from "../i18n";
import { COLORS, UI } from "../store";
import { PLOT_BTN } from "./plotStyles";
import {
  applyTraceCompletion,
  suggestTraceCompletions,
  type TraceCompletionItem,
  type TraceSignal,
} from "./traceExpressions";

export interface BrokenEquation {
  id: string;
  expression: string;
  error: string;
}

export interface EquationWarning {
  id: string;
  expression: string;
  warning: string;
}

interface TraceEquationBarProps {
  traces: readonly Pick<TraceSignal, "name" | "kind" | "unit">[];
  axisName: string;
  axisUnit: string;
  brokenEquations: readonly BrokenEquation[];
  equationWarnings?: readonly EquationWarning[];
  onAddEquation: (expression: string) => string | null;
  onRemoveEquation: (id: string) => void;
}

/**
 * Formula bar for adding custom trace math equations with live signal/function autocomplete
 * (`v(...)`, `i(...)`, axis variable, math functions) and inline French validation errors.
 */
export function TraceEquationBar({
  traces,
  axisName,
  axisUnit,
  brokenEquations,
  equationWarnings = [],
  onAddEquation,
  onRemoveEquation,
}: TraceEquationBarProps) {
  const t = useT();
  const inputId = useId();
  const listboxId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingCursorRef = useRef<number | null>(null);

  const [value, setValue] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const [isFocused, setIsFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (pendingCursorRef.current === null || !inputRef.current) return;
    const pos = pendingCursorRef.current;
    pendingCursorRef.current = null;
    inputRef.current.setSelectionRange(pos, pos);
  });

  const suggestions = useMemo(
    () => suggestTraceCompletions(value, cursorPos, traces, axisName, axisUnit),
    [value, cursorPos, traces, axisName, axisUnit],
  );

  const isOpen = isFocused && !dismissed && suggestions.length > 0;
  const safeActiveIndex =
    suggestions.length > 0 ? Math.min(Math.max(0, activeIndex), suggestions.length - 1) : 0;

  const applySuggestion = (item: TraceCompletionItem) => {
    const next = applyTraceCompletion(value, item);
    pendingCursorRef.current = next.cursorPos;
    setValue(next.text);
    setCursorPos(next.cursorPos);
    setActiveIndex(0);
    setDismissed(false);
    setError(null);
    inputRef.current?.focus();
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const err = onAddEquation(value);
    if (err) {
      setError(err);
      return;
    }
    setValue("");
    setCursorPos(0);
    setError(null);
    setDismissed(true);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % suggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        const picked = suggestions[safeActiveIndex];
        if (picked) {
          e.preventDefault();
          applySuggestion(picked);
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissed(true);
        return;
      }
    } else if (e.key === "ArrowDown" && suggestions.length > 0) {
      e.preventDefault();
      setDismissed(false);
      setActiveIndex(0);
    }
  };

  const syncCursor = () => {
    const pos = inputRef.current?.selectionStart ?? value.length;
    setCursorPos(pos);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <form
        onSubmit={handleSubmit}
        style={{
          position: "relative",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          fontSize: 12,
        }}
      >
        <label htmlFor={inputId} style={{ color: UI.muted, fontWeight: 500 }}>
          {t("plot.equation.label")}
        </label>
        <div style={{ position: "relative", flex: "1 1 220px", minWidth: 160 }}>
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            role="combobox"
            aria-label={t("plot.equation.addAria")}
            aria-expanded={isOpen}
            aria-autocomplete="list"
            aria-controls={isOpen ? listboxId : undefined}
            aria-activedescendant={isOpen ? `${listboxId}-opt-${safeActiveIndex}` : undefined}
            placeholder={t("plot.equation.placeholder")}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setCursorPos(e.target.selectionStart ?? e.target.value.length);
              setActiveIndex(0);
              setDismissed(false);
              setError(null);
            }}
            onFocus={() => {
              setIsFocused(true);
              setDismissed(false);
              syncCursor();
            }}
            onBlur={() => {
              setIsFocused(false);
              setDismissed(true);
            }}
            onClick={syncCursor}
            onKeyUp={(e) => {
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Escape") {
                syncCursor();
              }
            }}
            onKeyDown={handleKeyDown}
            autoComplete="off"
            spellCheck={false}
            style={{
              width: "100%",
              boxSizing: "border-box",
              height: 24,
              padding: "0 8px",
              fontFamily: "inherit",
              fontSize: 12,
              borderWidth: 1,
              borderStyle: "solid",
              borderColor: error ? UI.error : UI.inputBorder,
              borderRadius: 4,
              background: UI.surface,
              color: COLORS.text,
            }}
          />

          {isOpen && (
            <ul
              id={listboxId}
              role="listbox"
              aria-label={t("plot.equation.suggestionsAria")}
              style={{
                position: "absolute",
                top: "calc(100% + 2px)",
                left: 0,
                right: 0,
                zIndex: 20,
                margin: 0,
                padding: 2,
                listStyle: "none",
                maxHeight: 190,
                overflowY: "auto",
                borderWidth: 1,
                borderStyle: "solid",
                borderColor: UI.border,
                borderRadius: 4,
                background: UI.surface,
                boxShadow: `0 4px 12px ${UI.shadow}`,
                fontSize: 12,
              }}
            >
              {suggestions.map((item, idx) => {
                const active = idx === safeActiveIndex;
                return (
                  <li
                    key={`${item.category}:${item.label}`}
                    id={`${listboxId}-opt-${idx}`}
                    role="option"
                    aria-selected={active}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applySuggestion(item);
                    }}
                    onMouseEnter={() => setActiveIndex(idx)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "4px 8px",
                      borderRadius: 3,
                      cursor: "pointer",
                      background: active ? UI.activeBackground : "transparent",
                      color: active ? COLORS.selected : COLORS.text,
                    }}
                  >
                    <span style={{ fontWeight: active ? 600 : 400 }}>{item.label}</span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      {item.description && item.category !== "signal" && (
                        <span style={{ color: UI.muted, fontSize: 11 }}>{t(item.description)}</span>
                      )}
                      {item.badge && (
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 600,
                            padding: "1px 5px",
                            borderRadius: 999,
                            borderWidth: 1,
                            borderStyle: "solid",
                            borderColor: UI.border,
                            background: UI.panel,
                            color: UI.muted,
                          }}
                        >
                          {item.badge}
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <button type="submit" style={PLOT_BTN}>
          {t("plot.equation.addButton")}
        </button>
      </form>

      {error && (
        <div
          role="alert"
          style={{
            padding: "4px 8px",
            borderRadius: 4,
            borderWidth: 1,
            borderStyle: "solid",
            borderColor: UI.error,
            background: UI.errorBackground,
            color: UI.error,
            fontSize: 12,
          }}
        >
          {error}
        </div>
      )}

      {brokenEquations.map((eq) => (
        <div
          key={eq.id}
          role="alert"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "4px 8px",
            borderRadius: 4,
            borderWidth: 1,
            borderStyle: "solid",
            borderColor: UI.warning,
            background: UI.warningBackground,
            color: UI.warning,
            fontSize: 12,
          }}
        >
          <span>
            <strong>{eq.expression}</strong> — {eq.error}
          </span>
          <button
            type="button"
            aria-label={t("plot.equation.removeAria", { name: eq.expression })}
            title={t("plot.equation.removeTitle")}
            onClick={() => onRemoveEquation(eq.id)}
            style={{
              ...PLOT_BTN,
              height: 20,
              padding: "0 6px",
              fontSize: 11,
            }}
          >
            ×
          </button>
        </div>
      ))}

      {equationWarnings.map((item) => (
        <div
          key={`warn-${item.id}`}
          role="status"
          style={{
            padding: "4px 8px",
            borderRadius: 4,
            borderWidth: 1,
            borderStyle: "solid",
            borderColor: UI.warning,
            background: UI.warningBackground,
            color: UI.warning,
            fontSize: 12,
          }}
        >
          <strong>{item.expression}</strong> — {item.warning}
        </div>
      ))}
    </div>
  );
}
