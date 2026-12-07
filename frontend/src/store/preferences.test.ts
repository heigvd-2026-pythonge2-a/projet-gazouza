import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  COLLAPSED_GROUPS_KEY,
  EXPORT_FORMAT_KEY,
  PLOT_EXPORT_BACKGROUND_KEY,
  PLOT_EXPORT_FORMAT_KEY,
  TRANSPARENT_EXPORT_KEY,
  exportFormat,
  exportTransparent,
  loadCollapsedGroups,
  loadPlotExportBackground,
  loadPlotExportFormat,
  saveCollapsedGroups,
  savePlotExportBackground,
  savePlotExportFormat,
  setExportFormat,
  setExportTransparent,
  usePreferencesStore,
} from "./preferences";

const RECOVERY_KEY = "psice.recovery";

beforeEach(() => {
  window.localStorage.clear();
  usePreferencesStore.getState().reload();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("preferences store", () => {
  it("starts from safe defaults when localStorage is empty", () => {
    expect(exportFormat()).toBe("png");
    expect(exportTransparent()).toBe(false);
    expect(loadPlotExportFormat()).toBe("png");
    expect(loadPlotExportBackground()).toBe("white");
    expect([...loadCollapsedGroups()]).toEqual([]);
    expect(usePreferencesStore.getState()).toMatchObject({
      schematicExportFormat: "png",
      schematicExportTransparent: false,
      plotExportFormat: "png",
      plotExportBackground: "white",
    });
    expect([...usePreferencesStore.getState().collapsedGroups]).toEqual([]);
  });

  it("reads existing localStorage keys without losing user choices", () => {
    window.localStorage.setItem(EXPORT_FORMAT_KEY, "svg");
    window.localStorage.setItem(TRANSPARENT_EXPORT_KEY, "true");
    window.localStorage.setItem(PLOT_EXPORT_FORMAT_KEY, "svg");
    window.localStorage.setItem(PLOT_EXPORT_BACKGROUND_KEY, "transparent");
    window.localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(["Passifs", "Sources"]));

    usePreferencesStore.getState().reload();

    expect(usePreferencesStore.getState()).toMatchObject({
      schematicExportFormat: "svg",
      schematicExportTransparent: true,
      plotExportFormat: "svg",
      plotExportBackground: "transparent",
    });
    expect([...usePreferencesStore.getState().collapsedGroups]).toEqual(["Passifs", "Sources"]);
  });

  it("ignores invalid or corrupted stored values", () => {
    window.localStorage.setItem(EXPORT_FORMAT_KEY, "jpg");
    window.localStorage.setItem(TRANSPARENT_EXPORT_KEY, "oui");
    window.localStorage.setItem(PLOT_EXPORT_FORMAT_KEY, "pdf");
    window.localStorage.setItem(PLOT_EXPORT_BACKGROUND_KEY, "black");
    window.localStorage.setItem(COLLAPSED_GROUPS_KEY, "{not json");

    usePreferencesStore.getState().reload();

    expect(usePreferencesStore.getState()).toMatchObject({
      schematicExportFormat: "png",
      schematicExportTransparent: false,
      plotExportFormat: "png",
      plotExportBackground: "white",
    });
    expect([...usePreferencesStore.getState().collapsedGroups]).toEqual([]);
  });

  it("falls back safely when localStorage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("blocked");
    });

    expect(exportFormat()).toBe("png");
    expect(exportTransparent()).toBe(false);
    expect(loadPlotExportFormat()).toBe("png");
    expect(loadPlotExportBackground()).toBe("white");
    expect([...loadCollapsedGroups()]).toEqual([]);
    expect(() => setExportFormat("svg")).not.toThrow();
    expect(() => setExportTransparent(true)).not.toThrow();
    expect(() => savePlotExportFormat("svg")).not.toThrow();
    expect(() => savePlotExportBackground("transparent")).not.toThrow();
    expect(() => saveCollapsedGroups(new Set(["Passifs"]))).not.toThrow();
    expect(() => usePreferencesStore.getState().resetExport()).not.toThrow();
    expect(() => usePreferencesStore.getState().resetPaletteGroups()).not.toThrow();
  });

  it("keeps helper functions and store actions synchronized", () => {
    setExportFormat("svg");
    setExportTransparent(true);
    savePlotExportFormat("svg");
    savePlotExportBackground("transparent");
    saveCollapsedGroups(new Set(["Passifs"]));

    expect(usePreferencesStore.getState()).toMatchObject({
      schematicExportFormat: "svg",
      schematicExportTransparent: true,
      plotExportFormat: "svg",
      plotExportBackground: "transparent",
    });
    expect([...usePreferencesStore.getState().collapsedGroups]).toEqual(["Passifs"]);

    usePreferencesStore.getState().togglePaletteGroup("Sources");
    expect([...usePreferencesStore.getState().collapsedGroups]).toEqual(["Passifs", "Sources"]);
    usePreferencesStore.getState().togglePaletteGroup("Passifs");
    expect([...usePreferencesStore.getState().collapsedGroups]).toEqual(["Sources"]);
  });

  it("resets export and palette groups without touching psice.recovery", () => {
    window.localStorage.setItem(RECOVERY_KEY, '{"doc":"keep-me"}');
    setExportFormat("svg");
    setExportTransparent(true);
    savePlotExportFormat("svg");
    savePlotExportBackground("transparent");
    saveCollapsedGroups(new Set(["Passifs"]));

    usePreferencesStore.getState().resetExport();
    expect(usePreferencesStore.getState()).toMatchObject({
      schematicExportFormat: "png",
      schematicExportTransparent: false,
      plotExportFormat: "png",
      plotExportBackground: "white",
    });
    expect(window.localStorage.getItem(EXPORT_FORMAT_KEY)).toBeNull();
    expect(window.localStorage.getItem(TRANSPARENT_EXPORT_KEY)).toBeNull();
    expect(window.localStorage.getItem(PLOT_EXPORT_FORMAT_KEY)).toBeNull();
    expect(window.localStorage.getItem(PLOT_EXPORT_BACKGROUND_KEY)).toBeNull();
    expect([...usePreferencesStore.getState().collapsedGroups]).toEqual(["Passifs"]);

    usePreferencesStore.getState().resetPaletteGroups();
    expect([...usePreferencesStore.getState().collapsedGroups]).toEqual([]);
    expect(window.localStorage.getItem(COLLAPSED_GROUPS_KEY)).toBeNull();
    expect(window.localStorage.getItem(RECOVERY_KEY)).toBe('{"doc":"keep-me"}');
  });
});
