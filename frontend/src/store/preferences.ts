// Single source of truth for UI preferences persisted in localStorage (other than theme and layout).
import { create } from "zustand";

export type ExportImageFormat = "png" | "svg";
export type PlotImageBackground = "white" | "transparent";

/** localStorage key of the last format chosen for the schematic image export. */
export const EXPORT_FORMAT_KEY = "psice.export.format";
/** localStorage key of the last "transparent background" choice of the schematic image export. */
export const TRANSPARENT_EXPORT_KEY = "psice.export.transparent";
/** localStorage key of the last image format chosen for plot export. */
export const PLOT_EXPORT_FORMAT_KEY = "psice.plot.export.format";
/** localStorage key of the last background choice for plot export. */
export const PLOT_EXPORT_BACKGROUND_KEY = "psice.plot.export.background";
/** localStorage key where the folded groups of the palette are kept between launches (#331). */
export const COLLAPSED_GROUPS_KEY = "psice.palette.collapsed";

function readKey(key: string): string | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeKey(key: string, value: string): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(key, value);
  } catch {
    // Storage unavailable: keep choice in memory only.
  }
}

function removeKey(key: string): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.removeItem(key);
  } catch {
    // Storage unavailable: keep choice in memory only.
  }
}

/** Last format chosen for the schematic image export (PNG by default). */
export function exportFormat(): ExportImageFormat {
  return readKey(EXPORT_FORMAT_KEY) === "svg" ? "svg" : "png";
}

/** Last "transparent background" choice of the schematic image export (white by default). */
export function exportTransparent(): boolean {
  return readKey(TRANSPARENT_EXPORT_KEY) === "true";
}

/** Last image format chosen for plot export (`png` by default). */
export function loadPlotExportFormat(): ExportImageFormat {
  return readKey(PLOT_EXPORT_FORMAT_KEY) === "svg" ? "svg" : "png";
}

/** Last background chosen for plot export (`white` by default). */
export function loadPlotExportBackground(): PlotImageBackground {
  return readKey(PLOT_EXPORT_BACKGROUND_KEY) === "transparent" ? "transparent" : "white";
}

/** Folded palette category titles kept from the previous session (unreadable: none). */
export function loadCollapsedGroups(): ReadonlySet<string> {
  const raw = readKey(COLLAPSED_GROUPS_KEY);
  if (raw === null) return new Set();
  try {
    const saved: unknown = JSON.parse(raw);
    return new Set(Array.isArray(saved) ? saved.filter((g) => typeof g === "string") : []);
  } catch {
    return new Set();
  }
}

interface PreferencesState {
  schematicExportFormat: ExportImageFormat;
  schematicExportTransparent: boolean;
  plotExportFormat: ExportImageFormat;
  plotExportBackground: PlotImageBackground;
  collapsedGroups: ReadonlySet<string>;
  setSchematicExportFormat: (format: ExportImageFormat) => void;
  setSchematicExportTransparent: (transparent: boolean) => void;
  setPlotExportFormat: (format: ExportImageFormat) => void;
  setPlotExportBackground: (background: PlotImageBackground) => void;
  setCollapsedGroups: (groups: ReadonlySet<string>) => void;
  togglePaletteGroup: (id: string) => void;
  resetPaletteGroups: () => void;
  resetExport: () => void;
  reload: () => void;
}

function readAllPreferences() {
  return {
    schematicExportFormat: exportFormat(),
    schematicExportTransparent: exportTransparent(),
    plotExportFormat: loadPlotExportFormat(),
    plotExportBackground: loadPlotExportBackground(),
    collapsedGroups: loadCollapsedGroups(),
  };
}

export const usePreferencesStore = create<PreferencesState>((set, get) => ({
  ...readAllPreferences(),
  setSchematicExportFormat: (format) => {
    writeKey(EXPORT_FORMAT_KEY, format);
    set({ schematicExportFormat: format });
  },
  setSchematicExportTransparent: (transparent) => {
    writeKey(TRANSPARENT_EXPORT_KEY, String(transparent));
    set({ schematicExportTransparent: transparent });
  },
  setPlotExportFormat: (format) => {
    writeKey(PLOT_EXPORT_FORMAT_KEY, format);
    set({ plotExportFormat: format });
  },
  setPlotExportBackground: (background) => {
    writeKey(PLOT_EXPORT_BACKGROUND_KEY, background);
    set({ plotExportBackground: background });
  },
  setCollapsedGroups: (groups) => {
    const copy = new Set(groups);
    writeKey(COLLAPSED_GROUPS_KEY, JSON.stringify([...copy]));
    set({ collapsedGroups: copy });
  },
  togglePaletteGroup: (id) => {
    const next = new Set(get().collapsedGroups);
    if (!next.delete(id)) next.add(id);
    writeKey(COLLAPSED_GROUPS_KEY, JSON.stringify([...next]));
    set({ collapsedGroups: next });
  },
  resetPaletteGroups: () => {
    removeKey(COLLAPSED_GROUPS_KEY);
    set({ collapsedGroups: new Set() });
  },
  resetExport: () => {
    removeKey(EXPORT_FORMAT_KEY);
    removeKey(TRANSPARENT_EXPORT_KEY);
    removeKey(PLOT_EXPORT_FORMAT_KEY);
    removeKey(PLOT_EXPORT_BACKGROUND_KEY);
    set({
      schematicExportFormat: "png",
      schematicExportTransparent: false,
      plotExportFormat: "png",
      plotExportBackground: "white",
    });
  },
  reload: () => set(readAllPreferences()),
}));

/** Remembers the schematic image format for the next exports. */
export function setExportFormat(format: ExportImageFormat): void {
  usePreferencesStore.getState().setSchematicExportFormat(format);
}

/** Remembers the schematic "transparent background" choice for the next exports. */
export function setExportTransparent(transparent: boolean): void {
  usePreferencesStore.getState().setSchematicExportTransparent(transparent);
}

/** Remember the plot export image format in `localStorage`. */
export function savePlotExportFormat(format: ExportImageFormat): void {
  usePreferencesStore.getState().setPlotExportFormat(format);
}

/** Remember the plot export background choice in `localStorage`. */
export function savePlotExportBackground(background: PlotImageBackground): void {
  usePreferencesStore.getState().setPlotExportBackground(background);
}

/** Remember the folded palette groups in `localStorage`. */
export function saveCollapsedGroups(groups: ReadonlySet<string>): void {
  usePreferencesStore.getState().setCollapsedGroups(groups);
}
