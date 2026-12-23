import { describe, expect, it } from "vitest";

import schematic from "../../../shared/fixtures/divider_op/schematic.json";
import netlist from "../../../shared/fixtures/divider_op/netlist.json";
import { useLocaleStore } from "../i18n";
import {
  analysisNodes,
  analysisSources,
  chosenOutputNode,
  chosenRefNode,
  DC_DEFAULTS,
  dcRangeFor,
  formatSI,
  formatSimulationProgress,
  operatingPointLabels,
  operatingPointTable,
  estimatedPoints,
  settingProblems,
  slowSimulationWarning,
  toAnalysis,
  tranStep,
  toSchematic,
  withoutShownPointsWarning,
  DEFAULT_ANALYSIS,
} from "./simulation";
import { parseSpiceNumber } from "./parameters";
import { fixtureDoc, fixtureNames, fixtureResult } from "./testFixtures";

describe("toSchematic", () => {
  it("gives back the contract schematic of every fixture", () => {
    for (const name of fixtureNames()) {
      const s = toSchematic(fixtureDoc(name));
      expect(s.version).toBe(2);
      expect(s.components?.length, name).toBeGreaterThan(0);
    }
    const s = toSchematic(fixtureDoc("divider_op"));
    expect(s.components).toEqual(schematic.components);
    expect(s.junctions).toEqual(schematic.junctions);
    expect(s.wires?.map((w) => [w.id, w.from, w.to])).toEqual(
      schematic.wires.map((w) => [w.id, w.from, w.to]),
    );
    expect(s.parameters).toBeUndefined();
  });

  it("includes schematic parameters when defined (#612)", () => {
    const doc = {
      ...fixtureDoc("divider_op"),
      parameters: [{ name: "Rbase", value: "1k" }],
    };
    expect(toSchematic(doc).parameters).toEqual([{ name: "Rbase", value: "1k" }]);
  });
});

describe("analysis settings", () => {
  it("reads SPICE numbers, a time possibly ending with s", () => {
    expect(parseSpiceNumber("10m")).toBeCloseTo(0.01);
    expect(parseSpiceNumber("2ms")).toBeCloseTo(0.002);
    expect(parseSpiceNumber("1.5u")).toBeCloseTo(1.5e-6);
    expect(parseSpiceNumber("1Meg")).toBe(1e6);
    expect(parseSpiceNumber("abc")).toBeNull();
    expect(parseSpiceNumber("")).toBeNull();
  });

  it("reads a value as the components do, unit included (#766)", () => {
    const read = (texts: string[]) => texts.map(parseSpiceNumber);
    expect(read(["100kHz", "10kOhm", "4.7kΩ", "5V", "10mA", "10mH", "10uF"])).toEqual([
      1e5, 1e4, 4700, 5, 0.01, 0.01, 1e-5,
    ]);
    // "a" is the ampere and never atto; "f" alone stays femto; "M" is milli.
    expect(read(["5A", "10f", "10M"])).toEqual([5, 1e-14, 0.01]);
    expect(read(["1kk", "1 k", "4,7k", "10kX", "k"])).toEqual([null, null, null, null, null]);
  });

  it("reads very small and very large numbers, with or without an exponent (#766)", () => {
    const read = (texts: string[]) => texts.map(parseSpiceNumber);
    expect(read(["1e-7", "0.0000001", "2E-9", "-1e-7", "1e21"])).toEqual([
      1e-7, 1e-7, 2e-9, -1e-7, 1e21,
    ]);
    expect(read(["1e-3k", "1e3m", "5.", ".5u"])).toEqual([1, 1, 5, 5e-7]);
    expect(read(["1e999", "1e300T"])).toEqual([null, null]);
  });

  it("says which typed values are wrong or suspect, for the chosen analysis only (#766)", () => {
    const ac = { ...DEFAULT_ANALYSIS, kind: "ac", acStart: "10", acStop: "100kHz" } as const;
    expect(settingProblems(ac)).toEqual({});
    expect(settingProblems({ ...ac, acStop: "10M" })).toEqual({
      acStop: { level: "warning", message: expect.stringMatching(/milli.*10Meg/) },
    });
    expect(settingProblems({ ...ac, acStart: "", acStop: "10kk" })).toEqual({
      acStart: { level: "error", message: expect.stringMatching(/obligatoire/) },
      acStop: { level: "error", message: expect.stringMatching(/non reconnue/) },
    });
    expect(settingProblems({ ...ac, kind: "op", acStop: "x" })).toEqual({});
    // The start and the maximum step of a .tran may be empty, its duration may not.
    const tran = { ...DEFAULT_ANALYSIS, kind: "tran", startTime: "", maxStep: "" } as const;
    expect(settingProblems({ ...tran, stopTime: "10ms" })).toEqual({});
    expect(Object.keys(settingProblems({ ...tran, stopTime: " " }))).toEqual(["stopTime"]);
  });

  it("says that a number of points is wrong, as the simulation would refuse it", () => {
    const points = (patch: Partial<typeof DEFAULT_ANALYSIS>) =>
      settingProblems({ ...DEFAULT_ANALYSIS, ...patch });
    const invalid = { level: "error", message: expect.stringMatching(/Points|points/) };
    for (const text of ["abc", "1.5", "1k", "0"]) {
      expect(points({ kind: "tran", tranPoints: text }), text).toEqual({ tranPoints: invalid });
      expect(points({ kind: "ac", acPoints: text }), text).toEqual({ acPoints: invalid });
      expect(points({ kind: "noise", noisePoints: text }), text).toEqual({ noisePoints: invalid });
    }
    // Empty: the default of a .tran, but nothing for the points per decade.
    expect(points({ kind: "tran", tranPoints: " " })).toEqual({});
    expect(points({ kind: "tran", tranPoints: "20 000" })).toEqual({});
    expect(points({ kind: "ac", acPoints: "" })).toEqual({ acPoints: invalid });
    // The field of another analysis is not shown.
    expect(points({ kind: "dc", tranPoints: "abc", acPoints: "abc" })).toEqual({});
  });

  it("builds the analysis of the request, or says what is wrong", () => {
    expect(toAnalysis(DEFAULT_ANALYSIS)).toEqual({ analysis: { kind: "op" } });
    const tran = { ...DEFAULT_ANALYSIS, kind: "tran", stopTime: "10m", maxStep: "" } as const;
    expect(toAnalysis(tran)).toEqual({ analysis: { kind: "tran", stop_time: 0.01 } });
    expect(toAnalysis({ ...tran, maxStep: "10u" })).toEqual({
      analysis: { kind: "tran", stop_time: 0.01, max_step: 1e-5 },
    });
    expect(toAnalysis({ ...tran, stopTime: "0" })).toEqual({
      error: expect.stringMatching(/Durée/),
    });
    expect(toAnalysis({ ...tran, maxStep: "x" })).toEqual({ error: expect.stringMatching(/Pas/) });
    expect(toAnalysis({ ...tran, maxStep: "1" })).toEqual({
      error: expect.stringMatching(/plus petit/),
    });
  });
});

describe("number of points of a transient analysis (#334)", () => {
  const tran = { ...DEFAULT_ANALYSIS, kind: "tran", stopTime: "10m" } as const;

  it("sends the points typed, nothing when empty (the backend takes 1000)", () => {
    expect(toAnalysis({ ...tran, tranPoints: "20000" })).toEqual({
      analysis: { kind: "tran", stop_time: 0.01, points: 20000 },
    });
    expect(toAnalysis({ ...tran, tranPoints: "20 000" })).toEqual({
      analysis: { kind: "tran", stop_time: 0.01, points: 20000 },
    });
    expect(toAnalysis({ ...tran, tranPoints: " " })).toEqual({
      analysis: { kind: "tran", stop_time: 0.01 },
    });
    expect(toAnalysis({ ...tran, tranPoints: "50", maxStep: "1u" })).toEqual({
      analysis: { kind: "tran", stop_time: 0.01, points: 50, max_step: 1e-6 },
    });
  });

  it("refuses a number that is not a whole number, but not a large one (#409)", () => {
    for (const text of ["abc", "1.5", "0", "1", "-10", "1k"]) {
      expect(toAnalysis({ ...tran, tranPoints: text })).toEqual({
        error: expect.stringMatching(/Nombre de points invalide/),
      });
    }
    // The backend warns when there are many points, it does not refuse.
    expect(toAnalysis({ ...tran, tranPoints: "1000000" })).toHaveProperty("analysis");
  });

  it("gives the step as the backend computes it", () => {
    expect(tranStep(tran)).toBeCloseTo(1e-5);
    expect(tranStep({ ...tran, tranPoints: "100" })).toBeCloseTo(1e-4);
    expect(tranStep({ ...tran, tranPoints: "100", maxStep: "1u" })).toBeCloseTo(1e-6);
    expect(tranStep({ ...tran, tranPoints: "100", maxStep: "1m" })).toBeCloseTo(1e-4);
    // A maximum step alone is the step, even above duration / 1000.
    expect(tranStep({ ...tran, maxStep: "1m" })).toBeCloseTo(1e-3);
    expect(tranStep({ ...tran, tranPoints: "x" })).toBeNull();
    expect(tranStep({ ...tran, stopTime: "" })).toBeNull();
  });
});

describe("start of the recording of a transient analysis (#654)", () => {
  const tran = { ...DEFAULT_ANALYSIS, kind: "tran", stopTime: "50.5m" } as const;

  it("sends the start typed, nothing when empty or 0", () => {
    expect(toAnalysis({ ...tran, startTime: "50m" })).toEqual({
      analysis: { kind: "tran", stop_time: 0.0505, start_time: 0.05 },
    });
    expect(toAnalysis({ ...tran, startTime: " " })).toEqual({
      analysis: { kind: "tran", stop_time: 0.0505 },
    });
    expect(toAnalysis({ ...tran, startTime: "0" })).toEqual({
      analysis: { kind: "tran", stop_time: 0.0505 },
    });
  });

  it("refuses a start that is not a time before the end", () => {
    expect(toAnalysis({ ...tran, startTime: "x" })).toEqual({
      error: expect.stringMatching(/Début de l'enregistrement invalide/),
    });
    expect(toAnalysis({ ...tran, startTime: "-1m" })).toHaveProperty("error");
    expect(toAnalysis({ ...tran, startTime: "50.5m" })).toEqual({
      error: expect.stringMatching(/avant la fin/),
    });
  });

  it("counts the points and the step in the recorded part only", () => {
    const end = { ...tran, startTime: "50m" };
    expect(tranStep(end)).toBeCloseTo(5e-7);
    expect(tranStep({ ...end, tranPoints: "100" })).toBeCloseTo(5e-6);
    expect(estimatedPoints({ ...end, maxStep: "100n" })).toBeCloseTo(5000);
  });
});

describe("AC and DC analyses (#222)", () => {
  const sources = analysisSources(fixtureDoc("lowpass_ac"));
  const ac = { ...DEFAULT_ANALYSIS, kind: "ac" } as const;
  const dc = { ...DEFAULT_ANALYSIS, kind: "dc" } as const;

  it("lists the sources of the schematic", () => {
    expect(sources).toEqual([{ id: "c1", name: "V1", unit: "V" }]);
    expect(analysisSources(fixtureDoc("divider_op")).every((s) => s.unit === "V")).toBe(true);
  });

  it("builds an .ac analysis on the chosen source, or the first one", () => {
    const expected = {
      kind: "ac",
      input_source_id: "c1",
      start_frequency: 10,
      stop_frequency: 1e5,
      points_per_decade: 20,
    };
    expect(toAnalysis(ac, sources)).toEqual({ analysis: expected });
    // A source that was deleted since: the first one of the schematic.
    expect(toAnalysis({ ...ac, acSource: "gone" }, sources)).toEqual({ analysis: expected });
    expect(toAnalysis(ac, [])).toEqual({ error: expect.stringMatching(/source/) });
  });

  it("says what is wrong in the .ac settings", () => {
    const error = (patch: object) => toAnalysis({ ...ac, ...patch }, sources);
    expect(error({ acStart: "0" })).toEqual({ error: expect.stringMatching(/début/) });
    expect(error({ acStop: "x" })).toEqual({ error: expect.stringMatching(/fin/) });
    expect(error({ acStart: "1k", acStop: "100" })).toEqual({
      error: expect.stringMatching(/plus grande/),
    });
    expect(error({ acPoints: "2.5" })).toEqual({ error: expect.stringMatching(/Points/) });
    expect(error({ acPoints: "0" })).toEqual({ error: expect.stringMatching(/Points/) });
    expect(toAnalysis({ ...ac, acPoints: "5000" }, sources)).toHaveProperty("analysis");
  });

  it("gives a current source a range in milliamperes, but keeps a range typed by the user", () => {
    expect(dcRangeFor(DC_DEFAULTS.V, "A")).toEqual(DC_DEFAULTS.A);
    expect(dcRangeFor(DC_DEFAULTS.A, "V")).toEqual(DC_DEFAULTS.V);
    expect(dcRangeFor(DC_DEFAULTS.V, "V")).toEqual({});
    expect(dcRangeFor({ ...DC_DEFAULTS.V, dcStop: "10" }, "A")).toEqual({});
  });

  it("builds a .dc sweep, or says what is wrong", () => {
    expect(toAnalysis(dc, sources)).toEqual({
      analysis: { kind: "dc", source_id: "c1", start: 0, stop: 5, step: 0.1 },
    });
    expect(toAnalysis({ ...dc, dcStart: "-5" }, sources)).toEqual({
      analysis: { kind: "dc", source_id: "c1", start: -5, stop: 5, step: 0.1 },
    });
    const error = (patch: object) => toAnalysis({ ...dc, ...patch }, sources);
    expect(toAnalysis(dc, [])).toEqual({ error: expect.stringMatching(/source/) });
    expect(error({ dcStart: "a" })).toEqual({ error: expect.stringMatching(/début/) });
    expect(error({ dcStop: "-1" })).toEqual({ error: expect.stringMatching(/plus grande/) });
    expect(error({ dcStep: "0" })).toEqual({ error: expect.stringMatching(/Pas/) });
    expect(error({ dcStep: "10" })).toEqual({ error: expect.stringMatching(/plus petit/) });
    // A very fine sweep is not refused: the backend warns, and Stop ends it (#409).
    expect(error({ dcStep: "1u" })).toHaveProperty("analysis");
  });

  it("lists non-ground nodes for .tf and .noise, labelled first and disambiguated", () => {
    const nodes = analysisNodes(fixtureDoc("divider_op"));
    expect(nodes.map((n) => [n.name, n.labelled, n.outputHint])).toEqual([
      ["in", true, false],
      ["out", true, true],
    ]);

    const doc = fixtureDoc("divider_op");
    const noLabels = {
      ...doc,
      components: doc.components.filter((c) => c.type !== "label"),
      wires: doc.wires.filter((w) => w.id !== "w5" && w.id !== "w6"),
    };
    const unnamed = analysisNodes(noLabels);
    expect(unnamed.every((n) => !n.labelled)).toBe(true);
    expect(unnamed.length).toBe(2);

    // Two unlabelled nodes between R1 and R2 both get "Entre R1 et R2" and are disambiguated.
    const dupDoc = {
      components: [
        {
          id: "r1",
          type: "resistor",
          name: "R1",
          position: { x: 0, y: 0 },
          rotation: 0 as const,
          mirror: false,
          params: { resistance: "1k" },
        },
        {
          id: "r2",
          type: "resistor",
          name: "R2",
          position: { x: 4, y: 0 },
          rotation: 0 as const,
          mirror: false,
          params: { resistance: "1k" },
        },
      ],
      junctions: [],
      wires: [
        { id: "w1", from: { comp: "r1", pin: "1" }, to: { comp: "r2", pin: "1" }, points: [] },
        { id: "w2", from: { comp: "r1", pin: "2" }, to: { comp: "r2", pin: "2" }, points: [] },
      ],
      texts: [],
      parameters: [],
    };
    const dupNodes = analysisNodes(dupDoc);
    expect(dupNodes.map((n) => n.name)).toEqual(["Entre R1 et R2 (R1.1)", "Entre R1 et R2 (R1.2)"]);
  });

  it("hints at an output by the label's name, not by any name starting with out", () => {
    const doc = fixtureDoc("divider_op");
    const hint = (net: string) => {
      // The "out" label of divider_op, renamed and without its "output" direction.
      const renamed = {
        ...doc,
        components: doc.components.map((c) =>
          c.id === "c7" ? { ...c, params: { net, direction: "none" } } : c,
        ),
      };
      return analysisNodes(renamed).find((n) => n.name === net)?.outputHint;
    };
    for (const net of ["out", "OUT", "Vout", "v_out", "out_1", "vout2", "out-a", "output"]) {
      expect(hint(net), net).toBe(true);
    }
    for (const net of ["sortie", "Sortie2"]) expect(hint(net), net).toBe(true);
    for (const net of ["outil", "outer", "outé", "sorties", "in_out", "a"]) {
      expect(hint(net), net).toBe(false);
    }
  });

  it("finds the reference node, the ground, or a reference that is gone", () => {
    const nodes = analysisNodes(fixtureDoc("divider_op"));
    expect(chosenRefNode(nodes, null)).toBeNull();
    expect(chosenRefNode(nodes, { comp: "c7", pin: "1" })).toMatchObject({ name: "out" });
    expect(chosenRefNode(nodes, { comp: "gone", pin: "1" })).toBe("gone");
    // A pin on the ground is on none of the nodes offered: the reference chosen is gone too.
    expect(chosenRefNode(nodes, { comp: "c4", pin: "1" })).toBe("gone");
  });

  it("picks the output node by pin, output hint, non-source node, or first node", () => {
    const doc = fixtureDoc("divider_op");
    const nodes = analysisNodes(doc);
    expect(chosenOutputNode(nodes, null, "c1")?.name).toBe("out");
    expect(chosenOutputNode(nodes, { comp: "c6", pin: "1" }, "c1")?.name).toBe("in");
    expect(chosenOutputNode(nodes, { comp: "gone", pin: "1" }, "c1")?.name).toBe("out");
    const noHint = nodes.map((n) => ({ ...n, outputHint: false }));
    expect(chosenOutputNode(noHint, null, "c1")?.name).toBe("out");
    expect(chosenOutputNode([], null, "c1")).toBeUndefined();
  });

  it("builds a .tf analysis (voltage, differential, current) or says what is wrong", () => {
    const doc = fixtureDoc("divider_op");
    const divSources = analysisSources(doc);
    const divNodes = analysisNodes(doc);
    const tf = { ...DEFAULT_ANALYSIS, kind: "tf" } as const;

    expect(toAnalysis(tf, divSources, divNodes)).toEqual({
      analysis: {
        kind: "tf",
        input_source_id: "c1",
        output_pin: { comp: "c2", pin: "2" },
      },
    });
    expect(
      toAnalysis({ ...tf, tfOutputPin: { comp: "c3", pin: "1" } }, divSources, divNodes),
    ).toEqual({
      analysis: {
        kind: "tf",
        input_source_id: "c1",
        output_pin: { comp: "c3", pin: "1" },
      },
    });
    expect(
      toAnalysis(
        { ...tf, tfOutputPin: { comp: "c3", pin: "1" }, tfRefPin: { comp: "c2", pin: "1" } },
        divSources,
        divNodes,
      ),
    ).toEqual({
      analysis: {
        kind: "tf",
        input_source_id: "c1",
        output_pin: { comp: "c3", pin: "1" },
        output_ref_pin: { comp: "c2", pin: "1" },
      },
    });
    expect(
      toAnalysis({ ...tf, tfOutputKind: "current", tfOutputSource: "c1" }, divSources, divNodes),
    ).toEqual({
      analysis: {
        kind: "tf",
        input_source_id: "c1",
        output_source_id: "c1",
      },
    });
    const iSources = [{ id: "i1", name: "I1", unit: "A" as const }];
    expect(
      toAnalysis({ ...tf, tfOutputKind: "current", tfOutputSource: "c1" }, iSources, divNodes),
    ).toEqual({
      analysis: {
        kind: "tf",
        input_source_id: "i1",
        output_pin: { comp: "c2", pin: "2" },
      },
    });
    expect(toAnalysis(tf, [], divNodes)).toEqual({ error: expect.stringMatching(/source/) });
    expect(toAnalysis(tf, divSources, [])).toEqual({
      error: expect.stringMatching(/nœud de sortie/),
    });
    expect(
      toAnalysis(
        { ...tf, tfOutputPin: { comp: "c3", pin: "1" }, tfRefPin: { comp: "c7", pin: "1" } },
        divSources,
        divNodes,
      ),
    ).toEqual({ error: expect.stringMatching(/différent du nœud de sortie/) });
    // A reference whose component was deleted is refused, not replaced by the ground.
    expect(
      toAnalysis({ ...tf, tfRefPin: { comp: "gone", pin: "1" } }, divSources, divNodes),
    ).toEqual({ error: expect.stringMatching(/référence choisi n'existe plus/) });
    // It does not matter for a current output, which has no reference.
    expect(
      toAnalysis(
        {
          ...tf,
          tfOutputKind: "current",
          tfOutputSource: "c1",
          tfRefPin: { comp: "gone", pin: "1" },
        },
        divSources,
        divNodes,
      ),
    ).toHaveProperty("analysis");
  });

  it("builds a .noise analysis or says what is wrong", () => {
    const doc = fixtureDoc("divider_op");
    const divSources = analysisSources(doc);
    const divNodes = analysisNodes(doc);
    const noise = { ...DEFAULT_ANALYSIS, kind: "noise" } as const;

    expect(toAnalysis(noise, divSources, divNodes)).toEqual({
      analysis: {
        kind: "noise",
        input_source_id: "c1",
        output_pin: { comp: "c2", pin: "2" },
        start_frequency: 10,
        stop_frequency: 1e5,
        points_per_decade: 20,
      },
    });
    expect(
      toAnalysis(
        {
          ...noise,
          noiseOutputPin: { comp: "c3", pin: "1" },
          noiseRefPin: { comp: "c2", pin: "1" },
          noiseStart: "100",
          noiseStop: "1Meg",
          noisePoints: "50",
        },
        divSources,
        divNodes,
      ),
    ).toEqual({
      analysis: {
        kind: "noise",
        input_source_id: "c1",
        output_pin: { comp: "c3", pin: "1" },
        output_ref_pin: { comp: "c2", pin: "1" },
        start_frequency: 100,
        stop_frequency: 1e6,
        points_per_decade: 50,
      },
    });

    const error = (patch: object) => toAnalysis({ ...noise, ...patch }, divSources, divNodes);
    expect(toAnalysis(noise, [], divNodes)).toEqual({ error: expect.stringMatching(/source/) });
    expect(toAnalysis(noise, divSources, [])).toEqual({
      error: expect.stringMatching(/nœud de sortie/),
    });
    expect(
      error({ noiseOutputPin: { comp: "c3", pin: "1" }, noiseRefPin: { comp: "c7", pin: "1" } }),
    ).toEqual({ error: expect.stringMatching(/différent du nœud de sortie/) });
    expect(error({ noiseRefPin: { comp: "gone", pin: "1" } })).toEqual({
      error: expect.stringMatching(/référence choisi n'existe plus/),
    });
    expect(error({ noiseStart: "0" })).toEqual({ error: expect.stringMatching(/début/) });
    expect(error({ noiseStop: "x" })).toEqual({ error: expect.stringMatching(/fin/) });
    expect(error({ noiseStart: "1k", noiseStop: "100" })).toEqual({
      error: expect.stringMatching(/plus grande/),
    });
    expect(error({ noisePoints: "0" })).toEqual({ error: expect.stringMatching(/Points/) });
  });
});

describe("operating point on the schematic (#102)", () => {
  it("formats values with SI prefixes", () => {
    expect(formatSI(0.005, "A")).toBe("5 mA");
    expect(formatSI(10, "V")).toBe("10 V");
    expect(formatSI(-1.23456e-6, "A")).toBe("-1,23 µA");
    expect(formatSI(4700, "V")).toBe("4,7 kV");
    expect(formatSI(0, "V")).toBe("0 V");
    expect(formatSI(Number.NaN, "V")).toBe("—");
    expect(formatSI(Number.POSITIVE_INFINITY, "A")).toBe("—");
    expect(formatSI(Number.NEGATIVE_INFINITY, "V")).toBe("—");
  });

  it("labels the voltage divider of the fixtures with the right values", () => {
    const doc = fixtureDoc("divider_op");
    const labels = operatingPointLabels(doc, fixtureResult("divider_op"), netlist.nets);
    const byKey = Object.fromEntries(labels.map((l) => [l.key, l.text]));
    expect(byKey).toEqual({
      "v:in": "10 V",
      "v:out": "5 V",
    });
    // A voltage is placed on one of the node's wires.
    const vin = labels.find((l) => l.key === "v:in")!;
    expect(vin.side).toMatch(/above|right/);
  });

  it("labels nothing for another analysis", () => {
    const doc = fixtureDoc("rc_tran");
    expect(operatingPointLabels(doc, fixtureResult("rc_tran"), {})).toEqual([]);
  });
});

describe("operating point table (#292)", () => {
  it("names the nodes after the schematic and gives the supplied current", () => {
    const doc = fixtureDoc("divider_op");
    const groups = operatingPointTable(doc, fixtureResult("divider_op"), netlist.nets);
    expect(groups.map((g) => [g.title, g.rows.map((r) => `${r.label} : ${r.value}`)])).toEqual([
      ["Potentiels des nœuds (par rapport à la masse)", ["in : 10 V", "out : 5 V"]],
      ["Courants", ["V1 fournit : 5 mA", "Courant dans R1 : 5 mA", "Courant dans R2 : 5 mA"]],
    ]);
    const rows = groups.flatMap((g) => g.rows);
    expect(rows.find((r) => r.label === "in")?.highlight).toEqual({ wire: "w1" });
    expect(rows.find((r) => r.label === "V1 fournit")?.highlight).toEqual({ component: "c1" });
  });

  it("shows nothing for another analysis", () => {
    expect(operatingPointTable(fixtureDoc("rc_tran"), fixtureResult("rc_tran"), {})).toEqual([]);
  });
});

describe("warning about many points while typing (#409)", () => {
  const sources = analysisSources(fixtureDoc("lowpass_ac"));
  const nodes = analysisNodes(fixtureDoc("lowpass_ac"));
  const tran = { ...DEFAULT_ANALYSIS, kind: "tran", stopTime: "10m" } as const;
  const ac = { ...DEFAULT_ANALYSIS, kind: "ac" } as const;
  const dc = { ...DEFAULT_ANALYSIS, kind: "dc" } as const;
  const tf = { ...DEFAULT_ANALYSIS, kind: "tf" } as const;
  const noise = { ...DEFAULT_ANALYSIS, kind: "noise" } as const;

  it("counts the fewest points, as the backend does", () => {
    expect(estimatedPoints(tran)).toBeCloseTo(1000);
    expect(estimatedPoints({ ...tran, tranPoints: "300000" })).toBeCloseTo(300_000);
    expect(estimatedPoints({ ...tran, tranPoints: "10", maxStep: "1u" })).toBeCloseTo(10_000);
    expect(estimatedPoints(ac, sources)).toBeCloseTo(81); // 4 decades x 20 + 1
    expect(estimatedPoints(noise, sources, nodes)).toBeCloseTo(81);
    // The ratio of the two frequencies overflows, not the number of points (#766).
    const wide = { ...ac, acStart: "1e-300", acStop: "1e300" };
    expect(estimatedPoints(wide, sources)).toBeCloseTo(600 * 20 + 1);
    expect(estimatedPoints(tf, sources, nodes)).toBe(1);
    expect(estimatedPoints({ ...dc, dcStop: "5", dcStep: "1" }, sources)).toBe(6);
    expect(estimatedPoints({ ...DEFAULT_ANALYSIS, kind: "op" })).toBe(1);
    expect(estimatedPoints({ ...tran, stopTime: "x" })).toBeNull();
  });

  it("warns above 200 000 points only, and says what to change", () => {
    expect(slowSimulationWarning({ ...tran, tranPoints: "200000" })).toBeNull();
    expect(slowSimulationWarning({ ...tran, tranPoints: "1000000" })).toMatch(
      /Au moins 1.000.000 points.*peut être longue.*réduis le nombre de points ou la durée/,
    );
    expect(slowSimulationWarning({ ...ac, acPoints: "100000" }, sources)).toMatch(
      /réduis les points par décade/,
    );
    expect(slowSimulationWarning({ ...noise, noisePoints: "100000" }, sources, nodes)).toMatch(
      /réduis les points par décade/,
    );
    expect(slowSimulationWarning(tf, sources, nodes)).toBeNull();
    expect(slowSimulationWarning({ ...dc, dcStep: "1u" }, sources)).toMatch(/augmente le pas/);
    expect(slowSimulationWarning({ ...tran, tranPoints: "x" })).toBeNull(); // invalid: no warning
  });

  it("drops the backend's warning on the points when the settings already show it (#461)", () => {
    const many = {
      code: "SIMULATION_FAILED",
      message: "La simulation produira au moins…",
    } as const;
    const led = { code: "LED_OVERCURRENT", message: "Trop de courant dans D1." } as const;
    const result = { ...fixtureResult("rc_tran"), warnings: [many, led] };
    const slow = { ...tran, tranPoints: "1000000" };
    expect(withoutShownPointsWarning(result, slow).warnings).toEqual([led]);
    const slowNoise = { ...noise, noisePoints: "100000" };
    expect(withoutShownPointsWarning(result, slowNoise, sources, nodes).warnings).toEqual([led]);
    // The editor shows nothing: the backend's warning is the only one, it stays.
    expect(withoutShownPointsWarning(result, tran)).toBe(result);
    const noPoints = { ...result, warnings: [led] };
    expect(withoutShownPointsWarning(noPoints, slow)).toBe(noPoints);
    const none = { ...result, warnings: undefined };
    expect(withoutShownPointsWarning(none, slow)).toBe(none);
  });
});

describe("formatSimulationProgress (#242)", () => {
  it("formats percentage and SI value/target for a transient simulation", () => {
    expect(
      formatSimulationProgress({ fraction: 0.42, value: 0.0042, target: 0.01, unit: "s" }),
    ).toEqual({
      percent: 42,
      detail: "4,2 ms / 10 ms",
      text: "42 % · 4,2 ms / 10 ms",
    });
  });

  it("floors fraction instead of rounding so 99.6 % does not show 100 % before completion", () => {
    expect(formatSimulationProgress({ fraction: 0.996 })).toEqual({
      percent: 99,
      detail: null,
      text: "99 %",
    });
    expect(formatSimulationProgress({ fraction: 1 })).toEqual({
      percent: 100,
      detail: null,
      text: "100 %",
    });
  });

  it("clamps fraction between 0 and 1", () => {
    expect(formatSimulationProgress({ fraction: -0.2 })).toEqual({
      percent: 0,
      detail: null,
      text: "0 %",
    });
    expect(formatSimulationProgress({ fraction: 1.3 })).toEqual({
      percent: 100,
      detail: null,
      text: "100 %",
    });
  });

  it("formats fraction alone, value without target, and value without unit", () => {
    expect(formatSimulationProgress({ fraction: 0.5 })).toEqual({
      percent: 50,
      detail: null,
      text: "50 %",
    });
    expect(formatSimulationProgress({ value: 0.0025, unit: "s" })).toEqual({
      percent: null,
      detail: "2,5 ms",
      text: "2,5 ms",
    });
    expect(formatSimulationProgress({ value: 0.5, target: 2 })).toEqual({
      percent: null,
      detail: "0,5 / 2",
      text: "0,5 / 2",
    });
  });

  it("follows the active locale for the percent sign and the decimal separator", () => {
    useLocaleStore.setState({ locale: "en" });
    expect(
      formatSimulationProgress({ fraction: 0.42, value: 0.0042, target: 0.01, unit: "s" }),
    ).toEqual({ percent: 42, detail: "4.2 ms / 10 ms", text: "42% · 4.2 ms / 10 ms" });
    expect(formatSimulationProgress({ value: 0.5, target: 2 })?.text).toBe("0.5 / 2");
  });

  it("returns null when nothing is known or numbers are non-finite", () => {
    expect(formatSimulationProgress(null)).toBeNull();
    expect(formatSimulationProgress({})).toBeNull();
    expect(
      formatSimulationProgress({ fraction: Number.NaN, value: Number.POSITIVE_INFINITY }),
    ).toBeNull();
  });
});
