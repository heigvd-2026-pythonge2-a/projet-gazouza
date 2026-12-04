import { describe, expect, it, vi } from "vitest";

import { measureTextLine } from "./textMeasure";
import { GRID } from "./theme";

// A 2D context that measures 0.5 em a letter in the font it was last given.
const context = {
  font: "",
  measureText: vi.fn((line: string) => {
    const px = Number(/([\d.]+)px/.exec(context.font)?.[1]);
    return { width: line.length * 0.5 * px };
  }),
};
vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
  context as unknown as CanvasRenderingContext2D,
);

describe("measureTextLine (#536)", () => {
  it("measures a line in the font Konva draws it in, in grid units", () => {
    expect(measureTextLine("abcd", 0.7, false, false)).toBeCloseTo(4 * 0.5 * 0.7);
    expect(context.font).toBe(`normal normal ${0.7 * GRID}px Arial`);
    expect(measureTextLine("ab", 1.3, true, true)).toBeCloseTo(2 * 0.5 * 1.3);
    expect(context.font).toBe(`italic bold normal ${1.3 * GRID}px Arial`);
    measureTextLine("ab", 1.3, true, false);
    expect(context.font).toBe(`bold normal ${1.3 * GRID}px Arial`);
    measureTextLine("ab", 1.3, false, true);
    expect(context.font).toBe(`italic normal ${1.3 * GRID}px Arial`);
  });

  it("measures each line once in a given font", () => {
    context.measureText.mockClear();
    measureTextLine("même ligne", 0.95, false, false);
    measureTextLine("même ligne", 0.95, false, false);
    expect(context.measureText).toHaveBeenCalledTimes(1);
  });
});
