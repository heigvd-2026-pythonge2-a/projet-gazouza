import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { tPlural, useT, type MessageKey } from "../i18n";
import { unconnectedPins, useEditorStore, type Tool } from "../store";
import { shortcutGroups } from "./shortcuts";
import { isTeamShortcut } from "./team";
import { TeamDialog } from "./TeamDialog";
import { COLORS, UI } from "./theme";

/** Main gestures of the active tool; the full list is in the shortcuts panel. */
const HINT_KEYS: Record<Tool["kind"], MessageKey> = {
  select: "editor.status.hint.select",
  place: "editor.status.hint.place",
  wire: "editor.status.hint.wire",
  paste: "editor.status.hint.paste",
  text: "editor.status.hint.text",
  probe: "editor.status.hint.probe",
};

/** Panel listing every shortcut, above the status bar. Escape or a click outside closes it. */
function ShortcutsPanel({ onClose }: { onClose: () => void }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Close the panel only: the editor's Escape would also clear the selection.
      e.stopPropagation();
      onClose();
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (ref.current?.contains(target) || target?.closest("[data-shortcuts-toggle]")) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t("editor.status.shortcutsDialog")}
      style={{
        position: "fixed",
        right: 8,
        bottom: 30,
        zIndex: 20,
        width: 420,
        maxWidth: "calc(100vw - 16px)",
        maxHeight: "70vh",
        overflowY: "auto",
        padding: "10px 14px",
        background: UI.surface,
        border: `1px solid ${UI.border}`,
        borderRadius: 6,
        boxShadow: `0 4px 16px ${UI.shadow}`,
        fontSize: 12,
        color: COLORS.text,
        whiteSpace: "normal",
      }}
    >
      {shortcutGroups().map((group) => (
        <section key={group.title}>
          <h4 style={{ ...UI.heading, margin: "8px 0 4px" }}>{group.title}</h4>
          <dl
            style={{
              display: "grid",
              gridTemplateColumns: "minmax(0, 11em) 1fr",
              gap: "2px 12px",
              margin: 0,
            }}
          >
            {group.items.map((item) => (
              <Fragment key={item.keys}>
                <dt style={{ fontWeight: 600 }}>{item.keys}</dt>
                <dd style={{ margin: 0 }}>{item.action}</dd>
              </Fragment>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

/**
 * Bottom bar: main shortcuts of the active tool, what is selected, a button (or the ? key)
 * that shows every shortcut, and the "À propos" window (Ctrl+Shift+E: the team, animated).
 */
export function StatusBar() {
  const t = useT();
  const [help, setHelp] = useState(false);
  const closeHelp = useCallback(() => setHelp(false), []);
  const [about, setAbout] = useState<"about" | "team" | null>(null);
  const closeAbout = useCallback(() => setAbout(null), []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTeamShortcut(e)) {
        e.preventDefault();
        setHelp(false);
        setAbout("team");
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable]")) return;
      if (e.key !== "?" || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      setHelp((open) => !open);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const tool = useEditorStore((s) => s.tool);
  const doc = useEditorStore((s) => s.doc);
  const selection = useEditorStore((s) => s.selection);
  const wirePart = useEditorStore((s) => s.wirePart);
  const segments = useEditorStore((s) => s.segments.length);
  const notice = useEditorStore((s) => s.notice);

  const unconnected = useMemo(() => unconnectedPins(doc).length, [doc]);

  let selected = "";
  if (wirePart) {
    selected =
      wirePart.kind === "bend"
        ? t("editor.status.selection.bend")
        : t("editor.status.selection.segment");
  } else if (segments > 0) {
    const items = selection.length + segments;
    selected =
      items === 1
        ? t("editor.status.selection.segment")
        : t("editor.status.selection.multiWithSegments", { count: items });
  } else if (selection.length === 1) {
    const c = doc.components.find((x) => x.id === selection[0]);
    const isText = doc.texts.some((item) => item.id === selection[0]);
    selected = c
      ? t("editor.status.selection.item", {
          name: c.name ?? c.params.net ?? t("editor.status.selection.ground"),
        })
      : isText
        ? t("editor.status.selection.text")
        : t("editor.status.selection.wire");
  } else if (selection.length > 1) {
    selected = t("editor.status.selection.multi", { count: selection.length });
  }

  return (
    <footer
      style={{
        display: "flex",
        alignItems: "center",
        gap: 16,
        height: 24,
        flex: "none",
        padding: "0 10px",
        fontSize: 11,
        color: UI.muted,
        background: UI.panel,
        borderTop: `1px solid ${UI.border}`,
        whiteSpace: "nowrap",
        overflow: "hidden",
      }}
    >
      {notice ? (
        <span
          role="status"
          style={{ overflow: "hidden", textOverflow: "ellipsis", color: UI.warning }}
        >
          {notice}
        </span>
      ) : (
        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
          {t(HINT_KEYS[tool.kind])}
        </span>
      )}
      <span style={{ marginLeft: "auto" }}>{selected}</span>
      {unconnected > 0 && (
        <span title={t("editor.status.unconnectedTitle")} style={{ color: UI.error }}>
          {tPlural(unconnected, {
            one: "editor.status.unconnected.one",
            other: "editor.status.unconnected.other",
          })}
        </span>
      )}
      <button
        type="button"
        data-shortcuts-toggle
        aria-expanded={help}
        title={t("editor.status.shortcutsTitle")}
        onClick={() => setHelp((open) => !open)}
        style={{
          font: "inherit",
          flex: "none",
          padding: "0 8px",
          height: 18,
          border: `1px solid ${help ? COLORS.selected : UI.border}`,
          borderRadius: 4,
          background: help ? UI.activeBackground : UI.surface,
          color: help ? COLORS.selected : UI.muted,
          cursor: "pointer",
        }}
      >
        {t("editor.status.shortcutsButton")}
      </button>
      {help && <ShortcutsPanel onClose={closeHelp} />}
      <button
        type="button"
        title={t("editor.status.aboutTitle")}
        onClick={() => setAbout("about")}
        style={{
          font: "inherit",
          flex: "none",
          padding: 0,
          height: 18,
          border: "none",
          background: "none",
          color: UI.muted,
          cursor: "pointer",
        }}
      >
        {t("editor.status.aboutButton")}
      </button>
      {about && <TeamDialog animated={about === "team"} onClose={closeAbout} />}
    </footer>
  );
}
