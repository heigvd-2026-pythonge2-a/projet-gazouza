import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { useT } from "../i18n";
import { useEscapeToClose } from "../layout";
import { isUnsaved, useEditorStore, usePreferencesStore } from "../store";
import {
  addModelFile,
  exportImage,
  newFile,
  openExample,
  openFile,
  saveFile,
  saveFileAs,
} from "./fileActions";
import { isComponentSearchShortcut } from "./componentHits";
import { ComponentSearchPanel } from "./ComponentSearch";
import { examples, type Example } from "./examples";
import { exportNetlist } from "./simulationActions";
import { COLORS, UI } from "./theme";
import { fitView, zoomIn, zoomOut, type ImageFormat } from "./viewCommands";

/** Outline icons drawn on a 16×16 grid, in the button's text colour. */
const ICONS = {
  new: "M4 1.5h5.5l3 3v10H4z M9.5 1.5v3h3",
  open: "M1.5 3.5h4.5l1.5 1.5h7v8.5h-13z",
  examples:
    "M8 3.5c-1.5-1-3.5-1.5-6-1.5v10.5c2.5 0 4.5.5 6 1.5c1.5-1 3.5-1.5 6-1.5V2c-2.5 0-4.5.5-6 1.5z M8 3.5V14",
  save: "M2.5 2.5h9l2 2v9h-11z M5 2.5v3.5h5V2.5 M5 13.5v-4h6v4",
  saveAs: "M2.5 2.5h9l2 2v3 M2.5 2.5v11h5 M5 2.5v3.5h5V2.5 M9.5 13.5l4-4 1 1-4 4h-1z",
  export: "M8 9.5v-8 M5 4.5l3-3 3 3 M2.5 10.5v3h11v-3",
  netlist: "M3.5 1.5h6l3 3v10h-9z M5.5 7.5h5 M5.5 9.5h5 M5.5 11.5h3",
  model:
    "M4.5 3.5h7v9h-7z M2 5.5h2.5 M2 8h2.5 M2 10.5h2.5 M11.5 5.5H14 M11.5 8H14 M11.5 10.5H14 M8 6v4 M6 8h4",
  undo: "M5.5 3.5l-3 3 3 3 M2.5 6.5H10a3.5 3.5 0 0 1 0 7H7",
  redo: "M10.5 3.5l3 3-3 3 M13.5 6.5H6a3.5 3.5 0 0 0 0 7h3",
  delete: "M2.5 4h11 M6 4V2.5h4V4 M4 4l.8 9.5h6.4L12 4 M6.8 6.5V11 M9.2 6.5V11",
  rotate: "M13 8a5 5 0 1 1-1.5-3.5 M13 2v3h-3",
  mirror: "M8 1.5v13 M6 4.5l-4 7.5h4z M10 4.5l4 7.5h-4z",
  copy: "M5.5 5.5h8v8h-8z M10.5 5.5v-3h-8v8h3",
  paste: "M5 2.5H2.5v12h11v-12H11 M5.5 1.5h5v2.5h-5z",
  duplicate: "M2.5 2.5h8v8h-8z M13.5 5.5v8h-8 M6.5 4.5v4 M4.5 6.5h4",
  search: "M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9z M10.2 10.2l3.8 3.8",
  text: "M3 4.5V2.5h10v2 M8 2.5v11 M6 13.5h4",
  probe: "M9.5 2l4.5 4.5-5 5-4.5-4.5z M7 9l-5.5 5.5 M11 3.5l1.5 1.5",
  zoomIn: "M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9z M10.2 10.2l3.8 3.8 M5 7h4 M7 5v4",
  zoomOut: "M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9z M10.2 10.2l3.8 3.8 M5 7h4",
  fit: "M2 5.5V2h3.5 M10.5 2H14v3.5 M14 10.5V14h-3.5 M5.5 14H2v-3.5",
  settings:
    "M8 5.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5z M6.7 1.8l-.4 1.5a4.8 4.8 0 0 0-1.3.7L3.5 3.4L2.2 4.7l.6 1.5a4.8 4.8 0 0 0-.7 1.3L.6 7.9v1.8l1.5.4c.1.5.3.9.6 1.3l-.6 1.5l1.3 1.3l1.5-.6c.4.3.8.5 1.3.6l.4 1.5h1.8l.4-1.5c.5-.1.9-.3 1.3-.6l1.5.6l1.3-1.3l-.6-1.5c.3-.4.5-.8.6-1.3l1.5-.4V7.9l-1.5-.4a4.8 4.8 0 0 0-.6-1.3l.6-1.5L12.5 3.4L11 4a4.8 4.8 0 0 0-1.3-.7L9.3 1.8z",
} as const;

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden="true" style={{ display: "block" }}>
      <path
        d={ICONS[name]}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Icon button. `label` is its tooltip and accessible name, and says the keyboard shortcut; a
 * disabled button keeps its tooltip so the user learns why (or that it is coming).
 */
function ToolButton(props: {
  label: string;
  icon: keyof typeof ICONS;
  disabled?: boolean;
  /** Small dot on the button, e.g. unsaved changes on "Enregistrer". */
  badge?: boolean;
  /** A tool button that is the active tool (shown pressed). */
  pressed?: boolean;
  /** Set for a button that opens a panel: whether it is open. */
  expanded?: boolean;
  /** What that panel is: a dialog (default) or a menu. */
  popup?: "dialog" | "menu";
  onClick?: () => void;
}) {
  const { label, icon, disabled = false, badge = false, pressed, expanded } = props;
  const { popup = "dialog", onClick } = props;
  return (
    // The wrapper shows the tooltip even when the button is disabled (no mouse events then).
    <span title={label} style={{ display: "inline-flex", position: "relative" }}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        disabled={disabled}
        aria-haspopup={expanded === undefined ? undefined : popup}
        aria-expanded={expanded}
        onClick={onClick}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 28,
          height: 26,
          padding: 0,
          border: `1px solid ${UI.border}`,
          borderRadius: 5,
          background: pressed || expanded ? UI.activeBackground : UI.surface,
          color: COLORS.text,
          opacity: disabled ? 0.4 : 1,
          cursor: disabled ? "default" : "pointer",
        }}
      >
        <Icon name={icon} />
      </button>
      {badge && (
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            top: 3,
            right: 3,
            width: 6,
            height: 6,
            borderRadius: 3,
            background: COLORS.highlight,
            pointerEvents: "none",
          }}
        />
      )}
    </span>
  );
}

/** The image formats offered by the export panel, with their explanation. */
const IMAGE_FORMATS: {
  value: ImageFormat;
  labelKey: "editor.toolbar.exportImage.png.label" | "editor.toolbar.exportImage.svg.label";
  helpKey: "editor.toolbar.exportImage.png.help" | "editor.toolbar.exportImage.svg.help";
}[] = [
  {
    value: "png",
    labelKey: "editor.toolbar.exportImage.png.label",
    helpKey: "editor.toolbar.exportImage.png.help",
  },
  {
    value: "svg",
    labelKey: "editor.toolbar.exportImage.svg.label",
    helpKey: "editor.toolbar.exportImage.svg.help",
  },
];

/**
 * "Exporter" button: opens a small panel with the export options (PNG or SVG, #279; transparent
 * background, #195) and the button that asks where to save the image. Closes on Escape or a press
 * outside it. Both choices are kept for the next time.
 */
function ExportButton() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const transparent = usePreferencesStore((p) => p.schematicExportTransparent);
  const format = usePreferencesStore((p) => p.schematicExportFormat);
  const setTransparent = usePreferencesStore((p) => p.setSchematicExportTransparent);
  const setFormat = usePreferencesStore((p) => p.setSchematicExportFormat);
  const ref = useRef<HTMLSpanElement>(null);
  const chosenFormat = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    chosenFormat.current?.focus();
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [open]);

  const close = () => {
    setOpen(false);
    // Back to the button that opened the panel, not to the page.
    ref.current?.querySelector<HTMLButtonElement>("button[aria-haspopup]")?.focus();
  };
  useEscapeToClose(open, close);

  const run = () => {
    close();
    void exportImage({ transparent, format });
  };

  return (
    <span ref={ref} style={{ position: "relative", display: "inline-flex" }}>
      <ToolButton
        label={t("editor.toolbar.exportImage")}
        icon="export"
        expanded={open}
        onClick={() => setOpen((o) => !o)}
      />
      {open && (
        <div
          role="dialog"
          aria-label={t("editor.toolbar.exportImage.aria")}
          // The editor's shortcuts must not also see the keys typed in the panel.
          onKeyDown={(e) => e.stopPropagation()}
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: 0,
            zIndex: 20,
            display: "flex",
            flexDirection: "column",
            gap: 8,
            width: 230,
            padding: 10,
            background: UI.surface,
            border: `1px solid ${UI.border}`,
            borderRadius: 6,
            boxShadow: `0 4px 12px ${UI.shadow}`,
            fontSize: 13,
            color: COLORS.symbol,
          }}
        >
          <fieldset style={{ margin: 0, padding: 0, border: 0 }}>
            <legend style={{ padding: 0, marginBottom: 4, fontWeight: 600 }}>
              {t("editor.toolbar.exportImage.format")}
            </legend>
            {IMAGE_FORMATS.map((f) => (
              <label
                key={f.value}
                style={{ display: "flex", alignItems: "flex-start", gap: 6, cursor: "pointer" }}
              >
                <input
                  // The focus goes to the format chosen, as arrows then move between formats.
                  ref={format === f.value ? chosenFormat : undefined}
                  type="radio"
                  name="export-format"
                  value={f.value}
                  checked={format === f.value}
                  onChange={() => setFormat(f.value)}
                  style={{ margin: "2px 0 0" }}
                />
                <span>
                  {t(f.labelKey)}
                  <span style={{ display: "block", fontSize: 12, color: UI.muted }}>
                    {t(f.helpKey)}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          <label style={{ display: "flex", alignItems: "flex-start", gap: 6, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={transparent}
              onChange={(e) => setTransparent(e.target.checked)}
              style={{ margin: "2px 0 0" }}
            />
            <span>
              {t("editor.toolbar.exportImage.transparent")}
              <span style={{ display: "block", fontSize: 12, color: UI.muted }}>
                {t("editor.toolbar.exportImage.transparentHelp")}
              </span>
            </span>
          </label>
          <button
            type="button"
            onClick={run}
            style={{
              alignSelf: "flex-end",
              padding: "4px 10px",
              border: `1px solid ${COLORS.selected}`,
              borderRadius: 5,
              background: COLORS.selected,
              color: UI.onAccent,
              font: "inherit",
              cursor: "pointer",
            }}
          >
            {t("editor.toolbar.exportImage.submit")}
          </button>
        </div>
      )}
    </span>
  );
}

/** One circuit of the Examples menu: its title, and what it shows below. */
function ExampleItem(props: {
  example: Example;
  buttonRef: (el: HTMLButtonElement | null) => void;
  onChoose: () => void;
}) {
  const { example, buttonRef, onChoose } = props;
  const [active, setActive] = useState(false);
  return (
    <button
      ref={buttonRef}
      type="button"
      role="menuitem"
      // The arrows move between the items; Tab leaves the menu.
      tabIndex={-1}
      onClick={onChoose}
      // The focus follows the mouse, so the highlighted item is always the one Enter opens.
      onMouseEnter={(e) => e.currentTarget.focus()}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
      style={{
        padding: "6px 8px",
        border: 0,
        borderRadius: 4,
        background: active ? UI.activeBackground : "transparent",
        color: COLORS.symbol,
        font: "inherit",
        textAlign: "left",
        cursor: "pointer",
        outline: "none",
      }}
    >
      {example.title}
      <span style={{ display: "block", fontSize: 12, color: UI.muted }}>{example.description}</span>
    </button>
  );
}

/**
 * "Exemples" button (#226): a menu of reference circuits ready to simulate. Arrows move between
 * them, Enter or a click opens one, Escape or a press outside closes the menu.
 */
function ExamplesButton() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!open) return;
    items.current[0]?.focus();
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [open]);

  const exampleList = examples();

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The editor's shortcuts must not also see the keys pressed in the menu.
    e.stopPropagation();
    if (e.key === "Escape") {
      setOpen(false);
      // Back to the button that opened the menu, not to the page.
      ref.current?.querySelector<HTMLButtonElement>("button[aria-haspopup]")?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const at = items.current.findIndex((b) => b === document.activeElement);
    const next = (at + (e.key === "ArrowDown" ? 1 : -1) + exampleList.length) % exampleList.length;
    items.current[next]?.focus();
  };

  const choose = (name: string) => {
    setOpen(false);
    void openExample(name);
  };

  return (
    <span ref={ref} style={{ position: "relative", display: "inline-flex" }}>
      <ToolButton
        label={t("editor.toolbar.examples.label")}
        icon="examples"
        expanded={open}
        popup="menu"
        onClick={() => setOpen((o) => !o)}
      />
      {open && (
        <div
          role="menu"
          aria-label={t("editor.toolbar.examples.aria")}
          onKeyDown={onKeyDown}
          // Tab out of the menu closes it, like a press outside.
          onBlur={(e) => {
            if (!ref.current?.contains(e.relatedTarget)) setOpen(false);
          }}
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: 0,
            zIndex: 20,
            display: "flex",
            flexDirection: "column",
            width: 290,
            padding: 4,
            background: UI.surface,
            border: `1px solid ${UI.border}`,
            borderRadius: 6,
            boxShadow: `0 4px 12px ${UI.shadow}`,
            fontSize: 13,
            color: COLORS.symbol,
          }}
        >
          {exampleList.map((example, i) => (
            <ExampleItem
              key={example.name}
              example={example}
              buttonRef={(b) => {
                items.current[i] = b;
              }}
              onChoose={() => choose(example.name)}
            />
          ))}
        </div>
      )}
    </span>
  );
}

/**
 * "Rechercher un composant" button and Ctrl+K (#655): a panel to find any component, ideal type
 * or real model (LT1055…), and place it with that model. Closes on Escape, on a choice, or on a
 * press outside.
 */
function ComponentSearchButton() {
  const t = useT();
  const [open, setOpen] = useState(false);
  // Changes on each Ctrl+K, so that pressing it again with the panel open starts a new search.
  const [session, setSession] = useState(0);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (!isComponentSearchShortcut(e)) return;
      e.preventDefault();
      setOpen(true);
      setSession((n) => n + 1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [open]);

  const close = (chosen: boolean) => {
    setOpen(false);
    const button = ref.current?.querySelector<HTMLButtonElement>("button[aria-haspopup]");
    // After a choice, the keys (R, M, Escape) go to the schematic again; else back to the button.
    if (chosen) button?.blur();
    else button?.focus();
  };

  return (
    <span
      ref={ref}
      style={{ position: "relative", display: "inline-flex" }}
      // Tab out of the panel closes it, like a press outside.
      onBlur={(e) => {
        if (open && !ref.current?.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <ToolButton
        label={t("editor.toolbar.componentSearch")}
        icon="search"
        expanded={open}
        onClick={() => {
          setOpen((o) => !o);
          setSession((n) => n + 1);
        }}
      />
      {open && <ComponentSearchPanel key={session} onClose={close} />}
    </span>
  );
}

/** Buttons of one kind of action, separated from the next group by a thin line. */
function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label={label}
      style={{
        display: "flex",
        gap: 3,
        paddingRight: 8,
        marginRight: 2,
        borderRight: `1px solid ${UI.border}`,
      }}
    >
      {children}
    </div>
  );
}

/**
 * Editor buttons of the app toolbar: file, edit and view actions. Each one does the same as its
 * keyboard shortcut and is greyed out when it cannot apply (nothing selected, nothing to undo…).
 */
export function EditorToolbar({
  settingsOpen = false,
  onOpenSettings,
}: {
  settingsOpen?: boolean;
  onOpenSettings?: () => void;
} = {}) {
  const t = useT();
  const unsaved = useEditorStore(isUnsaved);
  const canUndo = useEditorStore((s) => s.history.past.length > 0);
  const canRedo = useEditorStore((s) => s.history.future.length > 0);
  const hasSelection = useEditorStore((s) => s.selection.length > 0);
  const canDelete = useEditorStore(
    (s) => s.selection.length > 0 || s.wirePart !== null || s.segments.length > 0,
  );
  // Turning applies to the selected components and free texts (#517), or to what is about to
  // be placed or pasted.
  const canTurn = useEditorStore(
    (s) =>
      s.tool.kind === "place" ||
      s.tool.kind === "paste" ||
      s.selection.some(
        (id) => s.doc.components.some((c) => c.id === id) || s.doc.texts.some((t) => t.id === id),
      ),
  );
  const canPaste = useEditorStore((s) => s.clipboard !== null);
  const writingText = useEditorStore((s) => s.tool.kind === "text");
  const probing = useEditorStore((s) => s.tool.kind === "probe");
  const s = useEditorStore.getState;

  return (
    <>
      <Group label={t("editor.toolbar.group.file")}>
        <ToolButton label={t("editor.toolbar.new")} icon="new" onClick={() => void newFile()} />
        <ToolButton label={t("editor.toolbar.open")} icon="open" onClick={openFile} />
        <ExamplesButton />
        <ToolButton
          label={unsaved ? t("editor.toolbar.saveUnsaved") : t("editor.toolbar.save")}
          icon="save"
          badge={unsaved}
          onClick={() => saveFile()}
        />
        <ToolButton label={t("editor.toolbar.saveAs")} icon="saveAs" onClick={saveFileAs} />
        <ToolButton label={t("editor.toolbar.addModel")} icon="model" onClick={addModelFile} />
        <ExportButton />
        <ToolButton
          label={t("editor.toolbar.exportNetlist")}
          icon="netlist"
          onClick={() => void exportNetlist()}
        />
      </Group>
      <Group label={t("editor.toolbar.group.edit")}>
        <ComponentSearchButton />
        <ToolButton
          label={t("editor.toolbar.text")}
          icon="text"
          pressed={writingText}
          onClick={() => (writingText ? s().cancel() : s().startText())}
        />
        <ToolButton
          label={t("editor.toolbar.probe")}
          icon="probe"
          pressed={probing}
          onClick={() => (probing ? s().cancel() : s().startProbe())}
        />
        <ToolButton
          label={t("editor.toolbar.undo")}
          icon="undo"
          disabled={!canUndo}
          onClick={() => s().undo()}
        />
        <ToolButton
          label={t("editor.toolbar.redo")}
          icon="redo"
          disabled={!canRedo}
          onClick={() => s().redo()}
        />
        <ToolButton
          label={t("editor.toolbar.delete")}
          icon="delete"
          disabled={!canDelete}
          onClick={() => s().deleteSelection()}
        />
        <ToolButton
          label={t("editor.toolbar.rotate")}
          icon="rotate"
          disabled={!canTurn}
          onClick={() => s().rotate()}
        />
        <ToolButton
          label={t("editor.toolbar.mirror")}
          icon="mirror"
          disabled={!canTurn}
          onClick={() => s().mirror()}
        />
        <ToolButton
          label={t("editor.toolbar.copy")}
          icon="copy"
          disabled={!hasSelection}
          onClick={() => s().copy()}
        />
        <ToolButton
          label={t("editor.toolbar.paste")}
          icon="paste"
          disabled={!canPaste}
          onClick={() => s().paste()}
        />
        <ToolButton
          label={t("editor.toolbar.duplicate")}
          icon="duplicate"
          disabled={!hasSelection}
          onClick={() => s().duplicate()}
        />
      </Group>
      <Group label={t("editor.toolbar.group.view")}>
        <ToolButton label={t("editor.toolbar.zoomIn")} icon="zoomIn" onClick={zoomIn} />
        <ToolButton label={t("editor.toolbar.zoomOut")} icon="zoomOut" onClick={zoomOut} />
        <ToolButton label={t("editor.toolbar.fitView")} icon="fit" onClick={fitView} />
        <ToolButton
          label={t("editor.toolbar.settings")}
          icon="settings"
          expanded={settingsOpen}
          onClick={onOpenSettings}
        />
      </Group>
    </>
  );
}
