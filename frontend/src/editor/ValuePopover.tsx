import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent } from "react";

import { useT } from "../i18n";
import { useEscapeToClose } from "../layout";
import {
  componentBox,
  getDef,
  mainParam,
  paramProblem,
  useEditorStore,
  visibleParams,
} from "../store";
import type { Viewport } from "./Grid";
import { focusInspector } from "./inspectorFocus";
import { COLORS, GRID, UI } from "./theme";

/** Space between the symbol and the menu, in grid units. */
const GAP = 0.4;
/** Smallest space kept between the menu and the edges of the canvas, in pixels. */
const MARGIN = 4;
/** Colour of a warning, as in the properties panel. */
const WARNING = UI.warning;

/**
 * Small menu over a component, opened by a double-click (#197), to change its main value without
 * leaving the schematic. Each key typed changes the document, as in the properties panel (which
 * shows the same value); Enter or a click elsewhere keeps it, Escape takes it back. The menu sits
 * above the component, or under it when there is no room above.
 */
export function ValuePopover({
  componentId,
  viewport,
  canvasWidth,
  onClose,
}: {
  componentId: string;
  viewport: Viewport;
  canvasWidth?: number;
  onClose: () => void;
}) {
  const t = useT();
  const component = useEditorStore((s) => s.doc.components.find((c) => c.id === componentId));
  const parameters = useEditorStore((s) => s.doc.parameters);
  const setParam = useEditorStore((s) => s.setParam);
  const ref = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const edited = useRef(false);
  const id = useId();

  const def = component ? getDef(component.type) : null;
  const param = component && def ? mainParam(def, component.params) : null;
  const gone = !component || !param;

  // The component was deleted (or undone away) while the menu was open.
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);

  // A press anywhere else keeps the value and closes the menu.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", onDown, true);
    return () => window.removeEventListener("mousedown", onDown, true);
  }, [onClose]);

  useEffect(() => {
    // The edits typed from now on are one undo step of their own, for Escape.
    useEditorStore.getState().sealHistory();
    input.current?.focus();
    input.current?.select();
  }, []);

  const value = !gone ? (component.params[param.name] ?? "") : "";
  const problem = !gone ? paramProblem(component.type, param, value, parameters) : null;
  const problemColor = problem?.level === "warning" ? WARNING : UI.error;
  const problemMessage = problem?.message ?? null;
  const more = !gone && def !== null && visibleParams(def, component.params).length > 1;
  const box = component ? componentBox(component) : null;
  const minX = box?.min.x;
  const maxX = box?.max.x;
  const minY = box?.min.y;
  const maxY = box?.max.y;

  // When the component box, view, or error text height changes: place above the component, or
  // under it when the top of the canvas is too close; slid sideways to stay inside the canvas.
  useLayoutEffect(() => {
    const el = ref.current;
    const area = el?.parentElement?.getBoundingClientRect();
    if (
      !el ||
      !area ||
      minX === undefined ||
      maxX === undefined ||
      minY === undefined ||
      maxY === undefined ||
      (canvasWidth !== undefined && canvasWidth <= 0)
    ) {
      return;
    }
    void problemMessage;
    void more;
    const scale = GRID * viewport.scale;
    const x = ((minX + maxX) / 2) * scale + viewport.x;
    const above = (minY - GAP) * scale + viewport.y;
    const below = (maxY + GAP) * scale + viewport.y;
    const { width, height } = el.getBoundingClientRect();
    const top = above - height >= MARGIN ? above - height : below;
    const left = Math.max(Math.min(x - width / 2, area.width - MARGIN - width), MARGIN);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [
    minX,
    maxX,
    minY,
    maxY,
    viewport.x,
    viewport.y,
    viewport.scale,
    problemMessage,
    more,
    canvasWidth,
  ]);

  // From the button of the menu too, not only from the field (#766).
  useEscapeToClose(!gone, () => {
    if (edited.current) useEditorStore.getState().undo();
    onClose();
  });

  if (gone) return null;

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t("editor.valuePopover.aria", {
        name: component.name ?? component.params.net ?? "",
      })}
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width: 200,
        padding: 8,
        background: UI.surface,
        border: `1px solid ${UI.border}`,
        borderRadius: 6,
        boxShadow: `0 4px 12px ${UI.shadow}`,
        fontSize: 12,
        zIndex: 10,
      }}
    >
      <label htmlFor={id} style={{ display: "block", color: UI.label, marginBottom: 3 }}>
        {param.label}
        {component.name && ` — ${component.name}`}
      </label>
      <div
        className="psice-field"
        style={{
          display: "flex",
          alignItems: "center",
          border: `1px solid ${problem ? problemColor : UI.inputBorder}`,
          borderRadius: 4,
        }}
      >
        <input
          ref={input}
          id={id}
          value={value}
          onChange={(e) => {
            edited.current = true;
            setParam(component.id, param.name, e.target.value);
          }}
          onKeyDown={onKeyDown}
          spellCheck={false}
          aria-invalid={problem?.level === "error" ? true : undefined}
          aria-describedby={problem ? `${id}-problem` : undefined}
          style={{
            flex: 1,
            minWidth: 0,
            padding: "4px 6px",
            border: 0,
            background: "transparent",
            font: "inherit",
            fontSize: 13,
          }}
        />
        {param.unit && <span style={{ padding: "0 6px", color: UI.faint }}>{param.unit}</span>}
      </div>
      {problem && (
        <p id={`${id}-problem`} style={{ margin: "3px 0 0", color: problemColor }}>
          {problem.message}
        </p>
      )}
      {more && (
        <button
          type="button"
          onClick={() => {
            onClose();
            focusInspector();
          }}
          style={{
            marginTop: 6,
            padding: 0,
            border: 0,
            background: "none",
            color: COLORS.selected,
            font: "inherit",
            cursor: "pointer",
            textDecoration: "underline",
          }}
        >
          {t("editor.valuePopover.moreParams")}
        </button>
      )}
    </div>
  );
}
