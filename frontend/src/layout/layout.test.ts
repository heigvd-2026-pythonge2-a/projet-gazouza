import { describe, expect, it } from "vitest";

import {
  DEFAULT_LAYOUT,
  MIN_INSPECTOR_HEIGHT,
  MIN_RESULTS_HEIGHT,
  MIN_SCHEMATIC_HEIGHT,
  PALETTE_WIDTH,
  SPLITTER_SIZE,
  SIDE_WIDTH,
  clampPaletteWidth,
  clampSideWidth,
  FOLD_DISTANCE,
  fitInspectorFraction,
  fitResultsFraction,
  foldOnRelease,
  inspectorHeight,
  resultsHeight,
} from "./sizes";
import { parseLayout } from "./storage";

describe("parseLayout", () => {
  it("keeps a valid stored layout", () => {
    const stored = {
      resultsPosition: "bottom",
      paletteWidth: 200,
      sideWidth: 500,
      inspectorFraction: 0.3,
      resultsFraction: 0.6,
      resultsVisible: true,
      inspectorVisible: false,
    };
    expect(parseLayout(stored)).toEqual(stored);
  });

  it.each([null, undefined, 42, "text", []])("falls back to the defaults for %j", (raw) => {
    expect(parseLayout(raw)).toEqual(DEFAULT_LAYOUT);
  });

  it("replaces each invalid field by its default", () => {
    const layout = parseLayout({
      resultsPosition: "left",
      paletteWidth: Number.NaN,
      sideWidth: "500",
      inspectorFraction: 1.5,
      resultsFraction: 0,
      resultsVisible: "yes",
      inspectorVisible: 1,
    });
    expect(layout).toEqual(DEFAULT_LAYOUT);
  });
});

describe("sizes", () => {
  it("clamps the palette width", () => {
    expect(clampPaletteWidth(0)).toBe(PALETTE_WIDTH.min);
    expect(clampPaletteWidth(10_000)).toBe(PALETTE_WIDTH.max);
  });

  it("never makes the side column narrower than its minimum", () => {
    expect(clampSideWidth(10, 2000, PALETTE_WIDTH.default)).toBe(SIDE_WIDTH.min);
  });

  it("keeps the inspector at least its minimum height", () => {
    expect(inspectorHeight(0.01, 800)).toBe(MIN_INSPECTOR_HEIGHT);
  });
});

describe("fitting the results to their content (#587)", () => {
  const column = 1000;

  it("gives the results exactly the height their content needs", () => {
    const fraction = fitResultsFraction(430, column)!;
    expect(resultsHeight(fraction, column)).toBe(430);
  });

  it("shrinks for a short result, down to the smallest results height", () => {
    expect(resultsHeight(fitResultsFraction(60, column)!, column)).toBe(MIN_RESULTS_HEIGHT);
  });

  it("always leaves the schematic its smallest height", () => {
    const fraction = fitResultsFraction(5000, column)!;
    expect(resultsHeight(fraction, column)).toBe(column - MIN_SCHEMATIC_HEIGHT - SPLITTER_SIZE);
  });

  it("gives the inspector what the results above it do not need", () => {
    const fraction = fitInspectorFraction(430, column)!;
    expect(inspectorHeight(fraction, column)).toBe(column - 430 - SPLITTER_SIZE);
  });

  it("keeps the inspector at least its smallest height", () => {
    expect(inspectorHeight(fitInspectorFraction(5000, column)!, column)).toBe(MIN_INSPECTOR_HEIGHT);
  });

  it.each([
    [0, column],
    [430, 0],
  ])("does nothing while the content (%d) or the column (%d) is not measured", (c, h) => {
    expect(fitResultsFraction(c, h)).toBeNull();
    expect(fitInspectorFraction(c, h)).toBeNull();
  });
});

describe("foldOnRelease", () => {
  it("folds the panel dragged well under its smallest size", () => {
    expect(foldOnRelease(120, 120)).toBeNull();
    expect(foldOnRelease(120 - FOLD_DISTANCE + 1, 120)).toBeNull();
    expect(foldOnRelease(120 - FOLD_DISTANCE, 120)).toBe("panel");
    expect(foldOnRelease(-50, 120)).toBe("panel");
  });

  it("folds the other panel when this one is dragged well past its largest size", () => {
    expect(foldOnRelease(400, 120, 400)).toBeNull();
    expect(foldOnRelease(400 + FOLD_DISTANCE, 120, 400)).toBe("other");
    // Without a largest size, the other side never folds (the schematic).
    expect(foldOnRelease(10_000, 120)).toBeNull();
  });
});
