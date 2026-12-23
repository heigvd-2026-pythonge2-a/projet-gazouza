import { describe, expect, it } from "vitest";

import {
  dcSweptSource,
  DEFAULT_STEP,
  MAX_STEP_VALUES,
  retarget,
  spiceText,
  stepValueCount,
  steppableComponents,
  stepWarning,
  suggestedValues,
  supportsParameterStep,
  toParameterStep,
  type ParameterStep,
  type StepSettings,
} from "./parameterStep";
import { parseSpiceNumber } from "./parameters";
import { DEFAULT_ANALYSIS, formatSimulationProgress } from "./simulation";
import { fixtureDoc } from "./testFixtures";

// V1 (DC 10 V, c1), R1 (1k, c2), R2 (1k, c3), two grounds and two labels.
const doc = fixtureDoc("divider_op");
const on = (patch: Partial<StepSettings>): StepSettings => ({
  ...DEFAULT_STEP,
  enabled: true,
  ...patch,
});

describe("steppableComponents (#608)", () => {
  it("offers resistors, capacitors, inductors and DC sources, with their unit", () => {
    expect(steppableComponents(doc).map((c) => [c.id, c.name, c.unit, c.value])).toEqual([
      ["c1", "V1", "V", "10"],
      ["c2", "R1", "Ω", "1k"],
      ["c3", "R2", "Ω", "1k"],
    ]);
  });

  it("leaves out a source with a pulse or a sine: it has no single value", () => {
    const pulse = {
      ...doc,
      components: doc.components.map((c) =>
        c.id === "c1" ? { ...c, params: { ...c.params, waveform: "pulse" } } : c,
      ),
    };
    expect(steppableComponents(pulse).map((c) => c.id)).toEqual(["c2", "c3"]);
  });
});

describe("stepValueCount, as backend/app/engines/sweep.py", () => {
  it.each([
    [{ kind: "list", values: [1, 2, 3] }, 3],
    [{ kind: "linear", start: 1000, stop: 5000, step: 1000 }, 5],
    [{ kind: "linear", start: 5000, stop: 1000, step: 1000 }, 5], // going down
    [{ kind: "linear", start: 1000, stop: 4500, step: 1000 }, 4], // stops before 5000
    [{ kind: "linear", start: 2, stop: 2, step: 1 }, 1],
    [{ kind: "linear", start: 0, stop: 1, step: 0.1 }, 11], // 0.1 is not exact in binary
    [{ kind: "decade", start: 10, stop: 1e4, points: 3 }, 10],
    [{ kind: "octave", start: 100, stop: 800, points: 1 }, 4],
    [{ kind: "decade", start: 1e-300, stop: 1e300, points: 3 }, 1801], // stop / start overflows
    [{ kind: "octave", start: 2 ** -1000, stop: 2 ** 1000, points: 1 }, 2001],
  ] as [ParameterStep["values"], number][])("%j gives %i values", (values, count) => {
    expect(stepValueCount(values)).toBe(count);
  });
});

describe("toParameterStep (#608)", () => {
  it("gives no step while the sweep is off", () => {
    expect(toParameterStep(DEFAULT_STEP, doc)).toEqual({ step: null });
  });

  it("sweeps the chosen component, and no other one when it is gone", () => {
    expect(toParameterStep(on({ componentId: "c3", list: "1k 2.2k; 4.7k" }), doc)).toEqual({
      step: {
        target: "component",
        component_id: "c3",
        values: { kind: "list", values: [1000, 2200, 4700] },
      },
    });
    // Deleted: its values (500 1k 2k) would not fit another component, so none is taken.
    expect(toParameterStep(on({ componentId: "c99" }), doc)).toEqual({
      error: expect.stringContaining("n'existe plus"),
    });
    expect(toParameterStep(on({ componentId: "" }), doc)).toEqual({
      error: expect.stringContaining("n'existe plus"),
    });
  });

  it("does not sweep the source of a .dc analysis a second time", () => {
    const dc = { ...DEFAULT_ANALYSIS, kind: "dc" as const, dcSource: "c1" };
    expect(steppableComponents(doc, dcSweptSource(dc, doc)).map((c) => c.id)).toEqual(["c2", "c3"]);
    expect(toParameterStep(on({ componentId: "c1", list: "1 2" }), doc, dc)).toEqual({
      error: expect.stringContaining("balayage DC"),
    });
    // Another analysis: the source can be swept.
    const op = { ...DEFAULT_ANALYSIS, kind: "op" as const };
    expect(dcSweptSource(op, doc)).toBeUndefined();
    expect("step" in toParameterStep(on({ componentId: "c1", list: "1 2" }), doc, op)).toBe(true);
  });

  it("sweeps the temperature without a component, negative values included", () => {
    expect(toParameterStep(on({ target: "temperature", list: "-20 27 85" }), doc)).toEqual({
      step: { target: "temperature", values: { kind: "list", values: [-20, 27, 85] } },
    });
    const decade = toParameterStep(on({ target: "temperature", mode: "decade" }), doc);
    expect(decade).toEqual({ error: expect.stringContaining("température") });
  });

  it("reads linear, decade and octave values", () => {
    const step = (patch: Partial<StepSettings>) => {
      const built = toParameterStep(on({ componentId: "c2", ...patch }), doc);
      return "step" in built ? built.step?.values : built.error;
    };
    expect(step({ mode: "linear", start: "5k", stop: "1k", step: "1k" })).toEqual({
      kind: "linear",
      start: 5000,
      stop: 1000,
      step: 1000,
    });
    expect(step({ mode: "decade", start: "100", stop: "10k", points: "2" })).toEqual({
      kind: "decade",
      start: 100,
      stop: 10000,
      points: 2,
    });
    expect(step({ mode: "octave", start: "1k", stop: "8k", points: "1" })).toEqual({
      kind: "octave",
      start: 1000,
      stop: 8000,
      points: 1,
    });
  });

  it.each([
    [{ list: "" }, "au moins une valeur"],
    [{ list: "1k 2,2k" }, "« 2,2k » : écris les décimales avec un point"],
    [{ list: "1k abc" }, "« abc » n'est pas une valeur valide"],
    [{ list: "1k 0" }, "positives"],
    [{ mode: "linear", start: "x" }, "début"],
    [{ mode: "linear", stop: "x" }, "fin"],
    [{ mode: "linear", step: "0" }, "Pas du balayage"],
    [{ mode: "decade", start: "10k", stop: "1k" }, "plus grande"],
    [{ mode: "octave", points: "1.5" }, "Nombre de points"],
    [{ mode: "linear", start: "1", stop: "1k", step: "1" }, "1000 valeurs : 100 au plus"],
  ] as [Partial<StepSettings>, string][])("refuses %j", (patch, message) => {
    expect(toParameterStep(on({ componentId: "c2", ...patch }), doc)).toEqual({
      error: expect.stringContaining(message),
    });
  });

  it("lets a source go through zero and below", () => {
    const built = toParameterStep(on({ componentId: "c1", list: "-5 0 5" }), doc);
    expect("step" in built && built.step?.values).toEqual({ kind: "list", values: [-5, 0, 5] });
  });

  it("refuses a sweep without anything to sweep", () => {
    const empty = { ...doc, components: doc.components.filter((c) => c.type === "ground") };
    expect(toParameterStep(on({}), empty)).toEqual({
      error: expect.stringContaining("Aucun composant"),
    });
  });

  it("omits the step for .tf and .noise analyses", () => {
    expect(supportsParameterStep("op")).toBe(true);
    expect(supportsParameterStep("tran")).toBe(true);
    expect(supportsParameterStep("ac")).toBe(true);
    expect(supportsParameterStep("dc")).toBe(true);
    expect(supportsParameterStep("tf")).toBe(false);
    expect(supportsParameterStep("noise")).toBe(false);

    const s = on({ componentId: "c3", list: "1k 2k" });
    expect(toParameterStep(s, doc, { ...DEFAULT_ANALYSIS, kind: "tf" })).toEqual({ step: null });
    expect(toParameterStep(s, doc, { ...DEFAULT_ANALYSIS, kind: "noise" })).toEqual({ step: null });
  });

  it(`stops at ${MAX_STEP_VALUES} values, as the engine`, () => {
    const list = Array.from({ length: MAX_STEP_VALUES }, (_, i) => String(i + 1)).join(" ");
    expect("step" in toParameterStep(on({ componentId: "c2", list }), doc)).toBe(true);
    expect("error" in toParameterStep(on({ componentId: "c2", list: `${list} 101` }), doc)).toBe(
      true,
    );
  });
});

describe("stepWarning (#766)", () => {
  it("warns about a value read as milli, in the fields of the chosen mode only", () => {
    expect(stepWarning(on({ list: "1k 2k" }), "Ω")).toBeNull();
    expect(stepWarning(on({ list: "1k 1M 2M" }), "Ω")).toMatch(/milli.*« 1Meg »/);
    const linear = on({ mode: "linear", list: "1M", start: "1k", stop: "3k", step: "1M" });
    expect(stepWarning(linear, "Ω")).toMatch(/milli/);
    expect(stepWarning({ ...linear, mode: "decade" }, "Ω")).toBeNull();
    expect(stepWarning({ ...linear, mode: "decade", stop: "3M" }, "Ω")).toMatch(/« 3Meg »/);
  });

  it("warns about farads read as femto, and leaves errors to toParameterStep", () => {
    expect(stepWarning(on({ list: "1f" }), "F")).toMatch(/femto/);
    expect(stepWarning(on({ list: "abc" }), "Ω")).toBeNull();
  });
});

describe("values offered for a component", () => {
  it("writes a value with a SPICE suffix", () => {
    expect([2200, 5e-7, 1e6, 0.5, -5, 0].map(spiceText)).toEqual([
      "2.2k",
      "500n",
      "1meg",
      "500m",
      "-5",
      "0",
    ]);
  });

  it("offers half, the same and twice the value of the component", () => {
    const [, r1] = steppableComponents(doc);
    expect(r1 && suggestedValues(r1)).toEqual({
      list: "500 1k 2k",
      start: "500",
      stop: "2k",
      step: "500",
    });
  });

  it("reads the unit typed with the value, and never rounds it (#766)", () => {
    const list = (value: string, unit = "Ω") =>
      suggestedValues({ id: "c", name: "X1", unit, value, positive: true }).list;
    expect(list("10kOhm")).toBe("5k 10k 20k");
    expect(list("12.45k")).toBe("6.225k 12.45k 24.9k");
    expect(list("4.7uF", "F")).toBe("2.35u 4.7u 9.4u");
    for (const value of ["12.45k", "10kOhm", "1.2345678Meg", "4.7u", "3.3n", "1e-13"]) {
      expect(parseSpiceNumber(list(value).split(" ")[1] ?? ""), value).toBe(
        parseSpiceNumber(value),
      );
    }
  });

  it("takes the usual value of the unit when the value cannot be read", () => {
    const c = { id: "c", name: "C1", unit: "F", value: "{C}", positive: true };
    expect(suggestedValues(c).list).toBe("500n 1u 2u");
  });

  it("switches to temperature values, without a decade", () => {
    expect(retarget({ ...DEFAULT_STEP, mode: "decade" }, "temperature")).toMatchObject({
      target: "temperature",
      mode: "list",
      list: "-20 27 85",
    });
  });
});

describe("progress of a sweep", () => {
  it("says which value is being simulated", () => {
    expect(formatSimulationProgress({ fraction: 0.5, step: 2, step_count: 5 })?.text).toBe(
      "valeur 2/5 · 50 %",
    );
    expect(formatSimulationProgress({ step: 1, step_count: 3 })?.text).toBe("valeur 1/3");
  });
});
