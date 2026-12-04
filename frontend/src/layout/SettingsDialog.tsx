// Application settings dialog (#520): groups existing preferences (theme, layout, image exports)
// in one keyboard-accessible window, with per-section and global reset.
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKey,
} from "react";
import { createPortal } from "react-dom";

import {
  COLORS,
  UI,
  themeMode,
  usePreferencesStore,
  useThemeStore,
  type ExportImageFormat,
  type PlotImageBackground,
  type ThemeMode,
} from "../store";
import { isSettingsShortcut } from "./settingsShortcut";
import type { ResultsPosition } from "./sizes";

export interface SettingsDialogProps {
  resultsPosition: ResultsPosition;
  onResultsPositionChange: (position: ResultsPosition) => void;
  onResetLayout: () => void;
  onClose: () => void;
}

type SectionId = "display" | "layout" | "export";

const SECTIONS: readonly { id: SectionId; label: string }[] = [
  { id: "display", label: "Affichage" },
  { id: "layout", label: "Disposition" },
  { id: "export", label: "Export" },
];

const THEME_MODES: readonly { value: ThemeMode; label: string; help: string }[] = [
  { value: "system", label: "Système", help: "Suit le réglage clair ou sombre du système." },
  { value: "light", label: "Clair", help: "Fond blanc, idéal dans une pièce éclairée." },
  { value: "dark", label: "Bleu nuit", help: "Fond sombre, plus reposant en faible luminosité." },
];

const RESULTS_POSITIONS: readonly { value: ResultsPosition; label: string; help: string }[] = [
  {
    value: "bottom",
    label: "En bas (sous le schéma)",
    help: "Les courbes profitent de toute la largeur (par défaut).",
  },
  {
    value: "right",
    label: "À droite (au-dessus des propriétés)",
    help: "Garde toute la hauteur pour le schéma.",
  },
];

const IMAGE_FORMATS: readonly { value: ExportImageFormat; label: string }[] = [
  { value: "png", label: "PNG" },
  { value: "svg", label: "SVG" },
];

const PLOT_BACKGROUNDS: readonly { value: PlotImageBackground; label: string }[] = [
  { value: "white", label: "Fond blanc" },
  { value: "transparent", label: "Transparent" },
];

const BUTTON: CSSProperties = {
  padding: "5px 12px",
  border: `1px solid ${UI.inputBorder}`,
  borderRadius: 5,
  background: UI.surface,
  color: COLORS.text,
  font: "inherit",
  fontSize: 12,
  cursor: "pointer",
};

const MAIN_BUTTON: CSSProperties = {
  ...BUTTON,
  border: `1px solid ${COLORS.selected}`,
  background: COLORS.selected,
  color: UI.onAccent,
  fontWeight: 600,
};

const FIELDSET: CSSProperties = {
  margin: 0,
  padding: 0,
  border: 0,
};

const LEGEND: CSSProperties = {
  padding: 0,
  marginBottom: 8,
  fontWeight: 600,
  color: COLORS.text,
};

const CHOICE_LABEL: CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  gap: 8,
  cursor: "pointer",
};

const HELP_TEXT: CSSProperties = {
  display: "block",
  fontSize: 12,
  color: UI.muted,
};

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function tabbableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  const seenRadioGroups = new Set<string>();
  return candidates.filter((el) => {
    if (el.tabIndex < 0) return false;
    if (el instanceof HTMLInputElement && el.type === "radio" && el.name) {
      if (el.checked) return true;
      const hasChecked = candidates.some(
        (other) =>
          other instanceof HTMLInputElement &&
          other.type === "radio" &&
          other.name === el.name &&
          other.checked,
      );
      if (hasChecked || seenRadioGroups.has(el.name)) return false;
      seenRadioGroups.add(el.name);
    }
    return true;
  });
}

export function SettingsDialog({
  resultsPosition,
  onResultsPositionChange,
  onResetLayout,
  onClose,
}: SettingsDialogProps) {
  const [section, setSection] = useState<SectionId>("display");
  const dialogRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const theme = useThemeStore((t) => t.theme);
  const chosen = useThemeStore((t) => t.chosen);
  const setThemeMode = useThemeStore((t) => t.setMode);
  const activeThemeMode = themeMode({ theme, chosen });

  const schematicFormat = usePreferencesStore((p) => p.schematicExportFormat);
  const schematicTransparent = usePreferencesStore((p) => p.schematicExportTransparent);
  const plotFormat = usePreferencesStore((p) => p.plotExportFormat);
  const plotBackground = usePreferencesStore((p) => p.plotExportBackground);
  const setSchematicFormat = usePreferencesStore((p) => p.setSchematicExportFormat);
  const setSchematicTransparent = usePreferencesStore((p) => p.setSchematicExportTransparent);
  const setPlotFormat = usePreferencesStore((p) => p.setPlotExportFormat);
  const setPlotBackground = usePreferencesStore((p) => p.setPlotExportBackground);
  const resetExport = usePreferencesStore((p) => p.resetExport);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    tabRefs.current[0]?.focus();
    return () => {
      previouslyFocused?.focus?.();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || isSettingsShortcut(e)) {
        // Keep the editor and full-screen handlers from also acting on Escape / Ctrl+,.
        e.stopPropagation();
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const onTabKeyDown = (e: ReactKey<HTMLButtonElement>, index: number) => {
    let next = -1;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") next = (index + 1) % SECTIONS.length;
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft")
      next = (index - 1 + SECTIONS.length) % SECTIONS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = SECTIONS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const target = SECTIONS[next];
    if (!target) return;
    setSection(target.id);
    tabRefs.current[next]?.focus();
  };

  const onDialogKeyDown = (e: ReactKey<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const items = tabbableElements(dialog);
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement as HTMLElement | null;
    if (e.shiftKey) {
      if (!active || active === first || !dialog.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !dialog.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  };

  const resetAll = () => {
    setThemeMode("system");
    onResetLayout();
    resetExport();
  };

  return createPortal(
    <div
      data-testid="settings-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 50,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(0, 0, 0, 0.3)",
        fontFamily: '"Segoe UI", system-ui, sans-serif',
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="psice-settings-title"
        onKeyDown={onDialogKeyDown}
        style={{
          display: "flex",
          flexDirection: "column",
          width: 560,
          maxWidth: "calc(100vw - 32px)",
          maxHeight: "calc(100vh - 32px)",
          background: UI.surface,
          border: `1px solid ${UI.border}`,
          borderRadius: 8,
          boxShadow: `0 8px 24px ${UI.shadow}`,
          fontSize: 13,
          color: COLORS.text,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "14px 18px",
            borderBottom: `1px solid ${UI.border}`,
          }}
        >
          <h2 id="psice-settings-title" style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
            Paramètres
          </h2>
          <button
            type="button"
            aria-label="Fermer les paramètres"
            title="Fermer (Échap)"
            onClick={onClose}
            style={{
              display: "grid",
              placeItems: "center",
              width: 24,
              height: 24,
              padding: 0,
              border: `1px solid ${UI.border}`,
              borderRadius: 5,
              background: UI.surface,
              color: UI.label,
              cursor: "pointer",
              fontSize: 16,
              lineHeight: 1,
            }}
          >
            ×
          </button>
        </div>

        <div style={{ display: "flex", flex: 1, minHeight: 260, overflow: "hidden" }}>
          <div
            role="tablist"
            aria-orientation="vertical"
            aria-label="Sections des paramètres"
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 4,
              width: 150,
              flex: "none",
              padding: 10,
              background: UI.panel,
              borderRight: `1px solid ${UI.border}`,
            }}
          >
            {SECTIONS.map((item, i) => {
              const selected = section === item.id;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    tabRefs.current[i] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`settings-tab-${item.id}`}
                  aria-selected={selected}
                  aria-controls={`settings-panel-${item.id}`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setSection(item.id)}
                  onKeyDown={(e) => onTabKeyDown(e, i)}
                  style={{
                    padding: "7px 10px",
                    border: `1px solid ${selected ? UI.activeBorder : "transparent"}`,
                    borderRadius: 5,
                    background: selected ? UI.activeBackground : "transparent",
                    color: selected ? COLORS.selected : COLORS.text,
                    font: "inherit",
                    fontWeight: selected ? 600 : 400,
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <div
            role="tabpanel"
            id={`settings-panel-${section}`}
            aria-labelledby={`settings-tab-${section}`}
            style={{
              flex: 1,
              padding: "16px 18px",
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: 16,
            }}
          >
            {section === "display" && (
              <>
                <fieldset style={FIELDSET}>
                  <legend style={LEGEND}>Thème</legend>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {THEME_MODES.map((choice) => (
                      <label key={choice.value} style={CHOICE_LABEL}>
                        <input
                          type="radio"
                          name="settings-theme"
                          value={choice.value}
                          checked={activeThemeMode === choice.value}
                          onChange={() => setThemeMode(choice.value)}
                          style={{ margin: "3px 0 0" }}
                        />
                        <span>
                          {choice.label}
                          <span style={HELP_TEXT}>{choice.help}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div>
                  <button type="button" style={BUTTON} onClick={() => setThemeMode("system")}>
                    Réinitialiser cette section
                  </button>
                </div>
              </>
            )}

            {section === "layout" && (
              <>
                <fieldset style={FIELDSET}>
                  <legend style={LEGEND}>Position du panneau Résultats</legend>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {RESULTS_POSITIONS.map((choice) => (
                      <label key={choice.value} style={CHOICE_LABEL}>
                        <input
                          type="radio"
                          name="settings-results-position"
                          value={choice.value}
                          checked={resultsPosition === choice.value}
                          onChange={() => onResultsPositionChange(choice.value)}
                          style={{ margin: "3px 0 0" }}
                        />
                        <span>
                          {choice.label}
                          <span style={HELP_TEXT}>{choice.help}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "flex-start",
                    gap: 6,
                  }}
                >
                  <button type="button" style={BUTTON} onClick={onResetLayout}>
                    Réinitialiser la disposition
                  </button>
                  <span style={HELP_TEXT}>
                    Rétablit les tailles et positions par défaut et déplie les catégories de la
                    palette.
                  </span>
                </div>
              </>
            )}

            {section === "export" && (
              <>
                <fieldset style={FIELDSET}>
                  <legend style={LEGEND}>Schéma</legend>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", gap: 16 }}>
                      {IMAGE_FORMATS.map((f) => (
                        <label
                          key={f.value}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            cursor: "pointer",
                          }}
                        >
                          <input
                            type="radio"
                            name="settings-schematic-format"
                            value={f.value}
                            checked={schematicFormat === f.value}
                            onChange={() => setSchematicFormat(f.value)}
                          />
                          {f.label}
                        </label>
                      ))}
                    </div>
                    <label style={CHOICE_LABEL}>
                      <input
                        type="checkbox"
                        checked={schematicTransparent}
                        onChange={(e) => setSchematicTransparent(e.target.checked)}
                        style={{ margin: "3px 0 0" }}
                      />
                      <span>
                        Fond transparent
                        <span style={HELP_TEXT}>Sinon, fond blanc.</span>
                      </span>
                    </label>
                  </div>
                </fieldset>

                <fieldset style={FIELDSET}>
                  <legend style={LEGEND}>Courbes</legend>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", gap: 16 }}>
                      {IMAGE_FORMATS.map((f) => (
                        <label
                          key={f.value}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            cursor: "pointer",
                          }}
                        >
                          <input
                            type="radio"
                            name="settings-plot-format"
                            value={f.value}
                            checked={plotFormat === f.value}
                            onChange={() => setPlotFormat(f.value)}
                          />
                          {f.label}
                        </label>
                      ))}
                    </div>
                    <div style={{ display: "flex", gap: 16 }}>
                      {PLOT_BACKGROUNDS.map((bg) => (
                        <label
                          key={bg.value}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            cursor: "pointer",
                          }}
                        >
                          <input
                            type="radio"
                            name="settings-plot-background"
                            value={bg.value}
                            checked={plotBackground === bg.value}
                            onChange={() => setPlotBackground(bg.value)}
                          />
                          {bg.label}
                        </label>
                      ))}
                    </div>
                  </div>
                </fieldset>

                <div>
                  <button type="button" style={BUTTON} onClick={resetExport}>
                    Réinitialiser cette section
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "12px 18px",
            borderTop: `1px solid ${UI.border}`,
            background: UI.panel,
          }}
        >
          <button type="button" style={BUTTON} onClick={resetAll}>
            Tout réinitialiser
          </button>
          <button type="button" style={MAIN_BUTTON} onClick={onClose}>
            Fermer
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
