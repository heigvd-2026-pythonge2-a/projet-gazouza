import { describe, expect, it } from "vitest";

import {
  analysisNodes,
  analysisSources,
  DEFAULT_ANALYSIS,
  setLibrary,
  toAnalysis,
  toSchematic,
} from "../store";
import { fixtureDoc, fixtureLibrary, fixtureNames } from "../store/testFixtures";
import type { SimulationRequest } from "./client";
import { demoAnswer } from "./demoBackend";

const files = import.meta.glob<unknown>(
  "../../../shared/fixtures/*/{schematic,analysis*,step*,result*,netlist*}.json",
  { eager: true, import: "default" },
);
const file = (name: string, kind: string) =>
  structuredClone(files[`../../../shared/fixtures/${name}/${kind}.json`]);

/** A request whose schematic has all its fields (the fixtures do). */
type FullRequest = SimulationRequest & { schematic: Required<SimulationRequest["schematic"]> };

/** What the editor sends to simulate fixture `name` as it is. */
const requestOf = (name: string): FullRequest => ({
  schematic: file(name, "schematic") as FullRequest["schematic"],
  analysis: file(name, "analysis") as SimulationRequest["analysis"],
});

const simulate = (body: unknown) => demoAnswer("POST", "/api/simulate", body);

describe("demo backend", () => {
  it("answers health and the library", () => {
    expect(demoAnswer("GET", "/api/health")).toEqual({ status: "demo" });
    expect(demoAnswer("GET", "/api/library")).toEqual(fixtureLibrary());
  });

  it.each(fixtureNames())("gives back the result and the netlist of %s", (name) => {
    expect(simulate(requestOf(name))).toEqual(file(name, "result"));
    expect(demoAnswer("POST", "/api/simulate/stream", requestOf(name))).toEqual(
      file(name, "result"),
    );
    expect(demoAnswer("POST", "/api/netlist", requestOf(name))).toEqual(file(name, "netlist"));
  });

  it("still recognises an example that was only moved or redrawn", () => {
    const request = requestOf("rc_tran");
    for (const c of request.schematic.components) {
      c.position = { x: c.position.x + 3, y: c.position.y - 1 };
      c.rotation = 180;
    }
    request.schematic.wires = request.schematic.wires
      .map((w, i) => ({ ...w, id: `x${i}`, from: w.to, to: w.from, points: [] }))
      .reverse();
    expect(simulate(request)).toEqual(file("rc_tran", "result"));
  });

  it("does not answer for a changed value, analysis or wiring", () => {
    const value = requestOf("divider_op");
    const r1 = value.schematic.components.find((c) => c.name === "R1");
    r1!.params = { ...r1!.params, resistance: "2k" };
    expect(simulate(value)).toBeUndefined();

    const analysis = requestOf("rc_tran");
    analysis.analysis = { kind: "tran", stop_time: 0.006, max_step: 1e-5 };
    expect(simulate(analysis)).toBeUndefined();

    const wiring = requestOf("divider_op");
    wiring.schematic.wires.pop();
    expect(simulate(wiring)).toBeUndefined();
  });

  it("gives back the sweep of lowpass_ac, and nothing for another sweep (#701)", () => {
    const step = file("lowpass_ac", "step") as NonNullable<SimulationRequest["step"]>;
    const sweep = { ...requestOf("lowpass_ac"), step };
    expect(simulate(sweep)).toEqual(file("lowpass_ac", "result_step"));
    expect(demoAnswer("POST", "/api/simulate/stream", sweep)).toEqual(
      file("lowpass_ac", "result_step"),
    );

    const other = structuredClone(sweep);
    if (other.step.target === "component" && other.step.values.kind === "list") {
      other.step.values.values = [1e-7, 2e-7];
    }
    expect(simulate(other)).toBeUndefined();
    // A circuit without a sweep in its fixture: no result that would ignore the sweep.
    expect(simulate({ ...requestOf("rc_tran"), step })).toBeUndefined();
  });

  it("does not answer for an added or changed parameter (#766)", () => {
    const added = requestOf("divider_op");
    added.schematic.parameters = [{ name: "RL", value: "2k" }];
    expect(simulate(added)).toBeUndefined();
    expect(demoAnswer("POST", "/api/netlist", added)).toBeUndefined();
  });

  it.each([
    ["divider_op", "tf"],
    ["divider_op", "noise"],
    ["half_wave_rectifier", "temperature"],
  ])("gives back the other analysis of %s: %s (#766)", (name, kind) => {
    const step = file(name, `step_${kind}`) as SimulationRequest["step"];
    const request = {
      schematic: file(name, "schematic"),
      analysis: file(name, `analysis_${kind}`),
      ...(step ? { step } : {}),
    };
    expect(simulate(request)).toEqual(file(name, `result_${kind}`));
    expect(demoAnswer("POST", "/api/netlist", request)).toEqual(file(name, `netlist_${kind}`));
  });

  it("finds the output of .tf and .noise by its node, whatever the pin (#766)", () => {
    // R1 pin 2 and R2 pin 1 are both on "out": the editor sends the first, the fixture the other.
    const pin = (comp: string, pin: string) => ({
      schematic: file("divider_op", "schematic"),
      analysis: { ...(file("divider_op", "analysis_tf") as object), output_pin: { comp, pin } },
    });
    expect(simulate(pin("c2", "2"))).toEqual(file("divider_op", "result_tf"));
    expect(simulate(pin("c2", "1"))).toBeUndefined();
  });

  it("answers .tf as the toolbar asks for it on the divider example (#766)", () => {
    setLibrary(fixtureLibrary());
    const doc = fixtureDoc("divider_op");
    const nodes = analysisNodes(doc);
    const built = toAnalysis({ ...DEFAULT_ANALYSIS, kind: "tf" }, analysisSources(doc), nodes);
    if ("error" in built) throw new Error(built.error);
    const request = { schematic: toSchematic(doc), analysis: built.analysis };
    expect(simulate(request)).toEqual(file("divider_op", "result_tf"));
  });

  it("gives the netlist without the sweep, like the real backend, but no result", () => {
    const step = file("lowpass_ac", "step") as SimulationRequest["step"];
    const request = { ...requestOf("rc_tran"), step };
    expect(simulate(request)).toBeUndefined();
    expect(demoAnswer("POST", "/api/netlist", request)).toEqual(file("rc_tran", "netlist"));
    // The .dc of the temperature sweep has no result of its own.
    const dc = {
      schematic: file("half_wave_rectifier", "schematic"),
      analysis: file("half_wave_rectifier", "analysis_temperature"),
    };
    expect(simulate(dc)).toBeUndefined();
  });

  it("holds the netlists of the other analyses, equal to the main one but for the analysis", () => {
    const lines = (name: string, kind: string) => {
      const { netlist, ...rest } = file(name, kind) as { netlist: string };
      return { rest, lines: netlist.split("\n") };
    };
    for (const [name, kind, analysis] of [
      ["divider_op", "netlist_tf", ".tf v(out) V1"],
      ["divider_op", "netlist_noise", ".noise v(out) V1 dec 2 10 100k"],
      ["half_wave_rectifier", "netlist_temperature", ".dc V1 0 5 500m"],
    ] as const) {
      const main = lines(name, "netlist");
      const other = lines(name, kind);
      expect(other.rest).toEqual(main.rest);
      const circuit = (all: string[]) =>
        all
          .filter((l) => !/^\.(op|tran|tf|noise|dc)\b/.test(l))
          .map((l) => l.replace(/ AC 1$/, ""));
      expect(circuit(other.lines)).toEqual(circuit(main.lines));
      expect(other.lines).toContain(analysis);
    }
  });

  it("does not answer other requests", () => {
    expect(simulate(undefined)).toBeUndefined();
    expect(demoAnswer("GET", "/api/other")).toBeUndefined();
  });
});
