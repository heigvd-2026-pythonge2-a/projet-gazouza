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

import { type FileAssociationStatus } from "../editor/unsavedGuard";
import { LOCALES, useLocaleStore, useT, type MessageKey } from "../i18n";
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

type SectionId = "display" | "layout" | "export" | "language" | "files";

const BASE_SECTIONS: readonly { id: SectionId; labelKey: MessageKey }[] = [
  { id: "display", labelKey: "settings.tab.display" },
  { id: "layout", labelKey: "settings.tab.layout" },
  { id: "export", labelKey: "settings.tab.export" },
  { id: "language", labelKey: "settings.tab.language" },
];

const THEME_MODES: readonly { value: ThemeMode; labelKey: MessageKey; helpKey: MessageKey }[] = [
  { value: "system", labelKey: "settings.theme.system", helpKey: "settings.theme.systemHelp" },
  { value: "light", labelKey: "settings.theme.light", helpKey: "settings.theme.lightHelp" },
  { value: "dark", labelKey: "settings.theme.dark", helpKey: "settings.theme.darkHelp" },
];

const RESULTS_POSITIONS: readonly {
  value: ResultsPosition;
  labelKey: MessageKey;
  helpKey: MessageKey;
}[] = [
  {
    value: "bottom",
    labelKey: "settings.layout.bottom",
    helpKey: "settings.layout.bottomHelp",
  },
  {
    value: "right",
    labelKey: "settings.layout.right",
    helpKey: "settings.layout.rightHelp",
  },
];

const IMAGE_FORMATS: readonly { value: ExportImageFormat; label: string }[] = [
  { value: "png", label: "PNG" },
  { value: "svg", label: "SVG" },
];

const PLOT_BACKGROUNDS: readonly { value: PlotImageBackground; labelKey: MessageKey }[] = [
  { value: "white", labelKey: "settings.export.whiteBackground" },
  { value: "transparent", labelKey: "settings.export.transparentBackground" },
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

  const locale = useLocaleStore((s) => s.locale);
  const setLocale = useLocaleStore((s) => s.setLocale);
  const resetLocale = useLocaleStore((s) => s.resetLocale);
  const t = useT();

  const [assocStatus, setAssocStatus] = useState<FileAssociationStatus | null>(null);
  const [assocBusy, setAssocBusy] = useState(false);
  const [assocError, setAssocError] = useState(false);

  const sections =
    assocStatus?.supported === true
      ? [...BASE_SECTIONS, { id: "files" as const, labelKey: "settings.tab.files" as const }]
      : BASE_SECTIONS;

  useEffect(() => {
    const getStatus = window.pywebview?.api?.get_file_association_status;
    if (typeof getStatus !== "function") return;
    let cancelled = false;
    void getStatus()
      .then((status) => {
        if (!cancelled) setAssocStatus(status);
      })
      .catch(() => {
        // Bridge unavailable or failed: keep the Files tab hidden.
      });
    return () => {
      cancelled = true;
    };
  }, []);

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
    if (e.key === "ArrowDown" || e.key === "ArrowRight") next = (index + 1) % sections.length;
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft")
      next = (index - 1 + sections.length) % sections.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = sections.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const target = sections[next];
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
    resetLocale();
  };

  const runAssocAction = async (
    call: (() => Promise<FileAssociationStatus & { ok?: boolean }>) | undefined,
  ) => {
    if (typeof call !== "function") return;
    setAssocError(false);
    setAssocBusy(true);
    try {
      const res = await call();
      if (res && typeof res.supported === "boolean") setAssocStatus(res);
      if (res?.ok === false) setAssocError(true);
    } catch {
      setAssocError(true);
    } finally {
      setAssocBusy(false);
    }
  };

  const handleAutoRegisterChange = async (enabled: boolean) => {
    const setAuto = window.pywebview?.api?.set_auto_associate_psice;
    if (typeof setAuto !== "function") return;
    setAssocError(false);
    setAssocBusy(true);
    try {
      const res = await setAuto(enabled);
      if (res && typeof res.supported === "boolean") setAssocStatus(res);
    } catch {
      setAssocError(true);
    } finally {
      setAssocBusy(false);
    }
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
            {t("settings.title")}
          </h2>
          <button
            type="button"
            aria-label={t("settings.closeAria")}
            title={t("settings.closeTitle")}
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
            aria-label={t("settings.sectionsAria")}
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
            {sections.map((item, i) => {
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
                  {t(item.labelKey)}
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
                  <legend style={LEGEND}>{t("settings.theme.legend")}</legend>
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
                          {t(choice.labelKey)}
                          <span style={HELP_TEXT}>{t(choice.helpKey)}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div>
                  <button type="button" style={BUTTON} onClick={() => setThemeMode("system")}>
                    {t("settings.resetSection")}
                  </button>
                </div>
              </>
            )}

            {section === "layout" && (
              <>
                <fieldset style={FIELDSET}>
                  <legend style={LEGEND}>{t("settings.layout.resultsPosition")}</legend>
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
                          {t(choice.labelKey)}
                          <span style={HELP_TEXT}>{t(choice.helpKey)}</span>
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
                    {t("settings.layout.reset")}
                  </button>
                  <span style={HELP_TEXT}>{t("settings.layout.resetHelp")}</span>
                </div>
              </>
            )}

            {section === "export" && (
              <>
                <fieldset style={FIELDSET}>
                  <legend style={LEGEND}>{t("settings.export.schematic")}</legend>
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
                        {t("settings.export.transparent")}
                        <span style={HELP_TEXT}>{t("settings.export.transparentHelp")}</span>
                      </span>
                    </label>
                  </div>
                </fieldset>

                <fieldset style={FIELDSET}>
                  <legend style={LEGEND}>{t("settings.export.plot")}</legend>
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
                          {t(bg.labelKey)}
                        </label>
                      ))}
                    </div>
                  </div>
                </fieldset>

                <div>
                  <button type="button" style={BUTTON} onClick={resetExport}>
                    {t("settings.resetSection")}
                  </button>
                </div>
              </>
            )}

            {section === "language" && (
              <>
                <fieldset style={FIELDSET}>
                  <legend style={LEGEND}>{t("settings.language.legend")}</legend>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {LOCALES.map((item) => (
                      <label key={item.id} style={CHOICE_LABEL}>
                        <input
                          type="radio"
                          name="settings-language"
                          value={item.id}
                          checked={locale === item.id}
                          onChange={() => setLocale(item.id)}
                          style={{ margin: "3px 0 0" }}
                        />
                        <span>{item.nativeLabel}</span>
                      </label>
                    ))}
                  </div>
                  <span style={{ ...HELP_TEXT, marginTop: 8 }}>{t("settings.language.help")}</span>
                </fieldset>
                <div>
                  <button type="button" style={BUTTON} onClick={resetLocale}>
                    {t("settings.resetSection")}
                  </button>
                </div>
              </>
            )}

            {section === "files" && assocStatus && (
              <>
                <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600, color: COLORS.text }}>
                  {t("settings.files.title")}
                </h3>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span style={{ fontWeight: 500, color: UI.label }}>
                    {t("settings.files.statusLabel")}
                  </span>
                  <span>
                    {assocStatus.status === "this_copy"
                      ? t("settings.files.statusThisCopy")
                      : assocStatus.status === "other_copy"
                        ? t("settings.files.statusOtherCopy", {
                            path: assocStatus.registered_path ?? "",
                          })
                        : t("settings.files.statusNone")}
                  </span>
                </div>
                <label style={CHOICE_LABEL}>
                  <input
                    type="checkbox"
                    checked={assocStatus.auto_register}
                    disabled={assocBusy}
                    onChange={(e) => void handleAutoRegisterChange(e.target.checked)}
                    style={{ margin: "3px 0 0" }}
                  />
                  <span>{t("settings.files.autoRegister")}</span>
                </label>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {assocStatus.status !== "this_copy" && (
                    <button
                      type="button"
                      style={MAIN_BUTTON}
                      disabled={assocBusy}
                      onClick={() =>
                        void runAssocAction(window.pywebview?.api?.register_file_association)
                      }
                    >
                      {t("settings.files.associate")}
                    </button>
                  )}
                  {assocStatus.status !== "none" && (
                    <button
                      type="button"
                      style={BUTTON}
                      disabled={assocBusy}
                      onClick={() =>
                        void runAssocAction(window.pywebview?.api?.unregister_file_association)
                      }
                    >
                      {t("settings.files.unregister")}
                    </button>
                  )}
                </div>
                {assocError && (
                  <p
                    role="alert"
                    style={{
                      margin: 0,
                      padding: "8px 10px",
                      borderRadius: 5,
                      background: UI.errorBackground,
                      color: UI.error,
                      fontSize: 12,
                    }}
                  >
                    {t("settings.files.error")}
                  </p>
                )}
                <p style={{ ...HELP_TEXT, margin: 0 }}>{t("settings.files.userChoiceNote")}</p>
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
            {t("settings.resetAll")}
          </button>
          <button type="button" style={MAIN_BUTTON} onClick={onClose}>
            {t("settings.close")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
