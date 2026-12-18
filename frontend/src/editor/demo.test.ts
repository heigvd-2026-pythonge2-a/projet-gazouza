import { beforeEach, describe, expect, it } from "vitest";

import { demoAnswer } from "../api/demoBackend";
import {
  analysisNodes,
  analysisSources,
  parseSpiceNumber,
  toAnalysis,
  toSchematic,
  useEditorStore,
} from "../store";
import { resetEditorStore } from "../test/editorStore";
import { loadDemo } from "./demo";
import { analysisSettings, spiceNumber } from "./examples";

beforeEach(resetEditorStore);

describe("spiceNumber", () => {
  it("writes a number as typed in the toolbar, and reads back the same number", () => {
    expect(spiceNumber(0.005)).toBe("5m");
    expect(spiceNumber(1e-5)).toBe("10u");
    expect(spiceNumber(2)).toBe("2");
    expect(spiceNumber(1e5)).toBe("100k");
    expect(spiceNumber(2e6)).toBe("2Meg");
    expect(spiceNumber(0)).toBe("0");
    expect(spiceNumber(-0.5)).toBe("-500m");
    for (const t of [0.005, 1e-5, 2.5e-3, 3e-9, 1e5, 2e6, -0.5, 0]) {
      expect(parseSpiceNumber(spiceNumber(t))).toBe(t);
    }
  });
});

describe("analysisSettings", () => {
  it("gives the toolbar settings of the analyses it offers", () => {
    expect(analysisSettings({ kind: "op" })).toEqual({ kind: "op" });
    expect(analysisSettings({ kind: "tran", stop_time: 0.005 })).toEqual({
      kind: "tran",
      stopTime: "5m",
      startTime: "",
      tranPoints: "",
      maxStep: "",
    });
    expect(
      analysisSettings({
        kind: "tran",
        stop_time: 0.005,
        start_time: 0.004,
        points: 2000,
        max_step: 1e-6,
      }),
    ).toEqual({
      kind: "tran",
      stopTime: "5m",
      startTime: "4m",
      tranPoints: "2000",
      maxStep: "1u",
    });
    expect(
      analysisSettings({
        kind: "ac",
        input_source_id: "c1",
        start_frequency: 10,
        stop_frequency: 1e5,
        points_per_decade: 20,
      }),
    ).toEqual({ kind: "ac", acSource: "c1", acStart: "10", acStop: "100k", acPoints: "20" });
    expect(analysisSettings({ kind: "dc", source_id: "c1", start: 0, stop: 1, step: 0.1 })).toEqual(
      { kind: "dc", dcSource: "c1", dcStart: "0", dcStop: "1", dcStep: "100m" },
    );
    expect(
      analysisSettings({
        kind: "tf",
        input_source_id: "c1",
        output_pin: { comp: "c3", pin: "1" },
      }),
    ).toEqual({
      kind: "tf",
      tfSource: "c1",
      tfOutputKind: "voltage",
      tfOutputPin: { comp: "c3", pin: "1" },
      tfRefPin: null,
      tfOutputSource: "",
    });
    expect(
      analysisSettings({
        kind: "tf",
        input_source_id: "c1",
        output_pin: { comp: "c3", pin: "1" },
        output_ref_pin: { comp: "c2", pin: "1" },
      }),
    ).toEqual({
      kind: "tf",
      tfSource: "c1",
      tfOutputKind: "voltage",
      tfOutputPin: { comp: "c3", pin: "1" },
      tfRefPin: { comp: "c2", pin: "1" },
      tfOutputSource: "",
    });
    expect(
      analysisSettings({
        kind: "tf",
        input_source_id: "c1",
        output_source_id: "c4",
      }),
    ).toEqual({
      kind: "tf",
      tfSource: "c1",
      tfOutputKind: "current",
      tfOutputPin: null,
      tfRefPin: null,
      tfOutputSource: "c4",
    });
    expect(
      analysisSettings({
        kind: "noise",
        input_source_id: "c1",
        output_pin: { comp: "c3", pin: "1" },
        output_ref_pin: { comp: "c2", pin: "1" },
        start_frequency: 10,
        stop_frequency: 1e5,
        points_per_decade: 20,
      }),
    ).toEqual({
      kind: "noise",
      noiseSource: "c1",
      noiseOutputPin: { comp: "c3", pin: "1" },
      noiseRefPin: { comp: "c2", pin: "1" },
      noiseStart: "10",
      noiseStop: "100k",
      noisePoints: "20",
    });
  });
});

describe("loadDemo", () => {
  it.each(["divider_op", "rc_tran", "lowpass_ac", "loaded_divider_dc"])(
    "opens %s so that Simulate gives its result again in the demo",
    (name) => {
      loadDemo(name);
      const s = useEditorStore.getState();
      expect(s.simulation).not.toBeNull();
      const analysis = toAnalysis(s.analysis, analysisSources(s.doc), analysisNodes(s.doc));
      if ("error" in analysis) throw new Error(analysis.error);
      const request = { schematic: toSchematic(s.doc), analysis: analysis.analysis };
      expect(demoAnswer("POST", "/api/simulate", request)).toEqual(s.simulation?.result);
    },
  );
});
