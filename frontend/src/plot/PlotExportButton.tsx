import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { COLORS, UI } from "../store";
import {
  exportPlotImage,
  loadPlotExportBackground,
  loadPlotExportFormat,
  savePlotExportBackground,
  savePlotExportFormat,
  type ExportChartSpec,
  type PlotImageBackground,
  type PlotImageFormat,
} from "./imageExport";
import { PLOT_ACTIVE_BTN, PLOT_BTN } from "./plotStyles";

interface ChartChoice {
  id: string;
  label: string;
}

const IMAGE_FORMATS: { value: PlotImageFormat; label: string; help: string }[] = [
  { value: "png", label: "PNG", help: "Une image à coller partout." },
  {
    value: "svg",
    label: "SVG",
    help: "Reste net à toutes les tailles, se modifie dans Inkscape ou Word.",
  },
];

const BACKGROUND_CHOICES: { value: PlotImageBackground; label: string; help: string }[] = [
  { value: "white", label: "Fond blanc", help: "Lisible sur papier ou diapositive claire." },
  { value: "transparent", label: "Transparent", help: "Pour poser les courbes sur tout fond." },
];

/**
 * Toolbar button + popover for exporting plots as crisp light-theme PNG or SVG images,
 * matching the schematic export panel options and localStorage persistence.
 */
export function PlotExportButton({
  getCharts,
  filenameBase = "courbes",
}: {
  getCharts: () => readonly ExportChartSpec[];
  filenameBase?: string;
}) {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<PlotImageFormat>(loadPlotExportFormat);
  const [background, setBackground] = useState<PlotImageBackground>(loadPlotExportBackground);
  const [chartChoices, setChartChoices] = useState<ChartChoice[]>([]);
  const [deselectedIds, setDeselectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [exportError, setExportError] = useState<string | null>(null);

  const containerRef = useRef<HTMLSpanElement>(null);
  const chosenFormatRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    chosenFormatRef.current?.focus();
    const onOutsidePointerDown = (e: Event) => {
      if (!containerRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onOutsidePointerDown, true);
    return () => window.removeEventListener("pointerdown", onOutsidePointerDown, true);
  }, [open]);

  const toggleOpen = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setExportError(null);
    const specs = getCharts();
    setChartChoices(
      specs.map((c) => ({
        id: c.id,
        label: c.title?.trim() || c.plotData.leftAxis?.label || c.id,
      })),
    );
    setOpen(true);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      setOpen(false);
    }
  };

  const toggleChartChoice = (id: string) => {
    setDeselectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const showChartSelector = chartChoices.length > 1;
  const selectedCount = showChartSelector
    ? chartChoices.filter((c) => !deselectedIds.has(c.id)).length
    : chartChoices.length;
  const canExport = selectedCount > 0;

  const runExport = () => {
    const selected = getCharts().filter((c) => !showChartSelector || !deselectedIds.has(c.id));
    if (selected.length === 0) return;
    setExportError(null);
    setOpen(false);
    void exportPlotImage(selected, { format, background, filenameBase })
      .then((blob) => {
        if (!blob) {
          setExportError("Impossible de créer l'image des courbes.");
        }
      })
      .catch(() => {
        setExportError("Impossible d'enregistrer ce fichier.");
      });
  };

  return (
    <span
      ref={containerRef}
      style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 6 }}
    >
      <button
        type="button"
        style={open ? PLOT_ACTIVE_BTN : PLOT_BTN}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Exporter les courbes en image (PNG ou SVG)…"
        onClick={toggleOpen}
      >
        Exporter image
      </button>
      {exportError && (
        <span
          role="alert"
          style={{
            padding: "2px 6px",
            borderRadius: 4,
            border: `1px solid ${UI.error}`,
            background: UI.errorBackground,
            color: UI.error,
            fontSize: 11,
          }}
        >
          {exportError}
        </span>
      )}
      {open && (
        <div
          role="dialog"
          aria-label="Exporter les courbes en image"
          onKeyDown={onKeyDown}
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            right: 0,
            zIndex: 20,
            display: "flex",
            flexDirection: "column",
            gap: 8,
            width: 245,
            padding: 10,
            background: UI.surface,
            borderWidth: 1,
            borderStyle: "solid",
            borderColor: UI.border,
            borderRadius: 6,
            boxShadow: `0 4px 12px ${UI.shadow}`,
            fontSize: 12,
            color: COLORS.text,
          }}
        >
          <fieldset style={{ margin: 0, padding: 0, border: 0 }}>
            <legend style={{ padding: 0, marginBottom: 4, fontWeight: 600 }}>Format</legend>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {IMAGE_FORMATS.map((f) => (
                <label
                  key={f.value}
                  style={{ display: "flex", alignItems: "flex-start", gap: 6, cursor: "pointer" }}
                >
                  <input
                    ref={format === f.value ? chosenFormatRef : undefined}
                    type="radio"
                    name="plot-export-format"
                    value={f.value}
                    checked={format === f.value}
                    onChange={() => {
                      setFormat(f.value);
                      savePlotExportFormat(f.value);
                    }}
                    style={{ margin: "2px 0 0" }}
                  />
                  <span>
                    {f.label}
                    <span style={{ display: "block", fontSize: 11, color: UI.muted }}>
                      {f.help}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset style={{ margin: 0, padding: 0, border: 0 }}>
            <legend style={{ padding: 0, marginBottom: 4, fontWeight: 600 }}>Arrière-plan</legend>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {BACKGROUND_CHOICES.map((bg) => (
                <label
                  key={bg.value}
                  style={{ display: "flex", alignItems: "flex-start", gap: 6, cursor: "pointer" }}
                >
                  <input
                    type="radio"
                    name="plot-export-background"
                    value={bg.value}
                    checked={background === bg.value}
                    onChange={() => {
                      setBackground(bg.value);
                      savePlotExportBackground(bg.value);
                    }}
                    style={{ margin: "2px 0 0" }}
                  />
                  <span>
                    {bg.label}
                    <span style={{ display: "block", fontSize: 11, color: UI.muted }}>
                      {bg.help}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {showChartSelector && (
            <fieldset style={{ margin: 0, padding: 0, border: 0 }}>
              <legend style={{ padding: 0, marginBottom: 4, fontWeight: 600 }}>
                Graphiques à exporter
              </legend>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {chartChoices.map((choice) => (
                  <label
                    key={choice.id}
                    style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}
                  >
                    <input
                      type="checkbox"
                      checked={!deselectedIds.has(choice.id)}
                      onChange={() => toggleChartChoice(choice.id)}
                      style={{ margin: 0 }}
                    />
                    <span>{choice.label}</span>
                  </label>
                ))}
              </div>
              {!canExport && (
                <p style={{ margin: "4px 0 0", fontSize: 11, color: UI.error }}>
                  Sélectionnez au moins un graphique.
                </p>
              )}
            </fieldset>
          )}

          <button
            type="button"
            disabled={!canExport}
            onClick={runExport}
            style={{
              alignSelf: "flex-end",
              padding: "4px 10px",
              borderWidth: 1,
              borderStyle: "solid",
              borderColor: COLORS.selected,
              borderRadius: 5,
              background: COLORS.selected,
              color: UI.onAccent,
              font: "inherit",
              fontWeight: 600,
              cursor: canExport ? "pointer" : "not-allowed",
              opacity: canExport ? 1 : 0.5,
            }}
          >
            Exporter…
          </button>
        </div>
      )}
    </span>
  );
}
