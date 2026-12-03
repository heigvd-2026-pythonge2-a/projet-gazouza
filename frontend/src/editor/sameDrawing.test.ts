import { describe, expect, it } from "vitest";

import type { Caption } from "../store";
import { sameCaptions, samePins } from "./sameDrawing";

const caption = (over: Partial<Caption> = {}): Caption => ({
  kind: "name",
  text: "R1",
  centre: { x: 1, y: 2 },
  manual: false,
  overlapping: false,
  ...over,
});

describe("samePins", () => {
  it("compares the pin names, not the sets", () => {
    expect(samePins(new Set(["1", "2"]), new Set(["2", "1"]))).toBe(true);
    expect(samePins(new Set(["1"]), new Set(["2"]))).toBe(false);
    expect(samePins(new Set(["1"]), new Set(["1", "2"]))).toBe(false);
  });
});

describe("sameCaptions", () => {
  it("compares the texts by value", () => {
    expect(sameCaptions([caption()], [caption()])).toBe(true);
    expect(sameCaptions(undefined, undefined)).toBe(true);
    expect(sameCaptions([caption()], undefined)).toBe(false);
    expect(sameCaptions([caption()], [caption(), caption({ kind: "value" })])).toBe(false);
  });

  it.each<Partial<Caption>>([
    { kind: "value" },
    { text: "R2" },
    { centre: { x: 1.5, y: 2 } },
    { centre: { x: 1, y: 2.5 } },
    { manual: true },
    { overlapping: true },
  ])("sees a change of %o", (change) => {
    expect(sameCaptions([caption()], [caption(change)])).toBe(false);
  });
});
