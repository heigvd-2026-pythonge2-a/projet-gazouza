import { beforeEach, describe, expect, it } from "vitest";

import { t } from "../i18n";
import { editorState, resetEditorStore } from "../test/editorStore";
import { partPath, pinPosition } from "./document";
import { useEditorStore } from "./editorStore";
import { getDef } from "./library";
import {
  keptProbes,
  pairProbe,
  type Probe,
  type PowerProbe,
  powerExpression,
  powerProbeFor,
  probeFor,
  probeMarks,
  probeName,
  probePreview,
  probeTraces,
  togglePowerProbe,
  toggleProbe,
} from "./probes";
import { fixtureDoc, fixtureResult } from "./testFixtures";

// rc_tran: V1 (c1) -> R1 (c2) -> C1 (c3); node "in" = w1, w5; "out" = w2, w6; ground = w3, w4.
const NETS = { in: ["w1", "w5"], out: ["w2", "w6"], "0": ["w3", "w4"] };
const simulation = () => ({
  result: fixtureResult("rc_tran"),
  doc: fixtureDoc("rc_tran"),
  nets: NETS,
});

describe("probeFor (#105)", () => {
  it("gives the voltage of the node of a wire, the current of a component", () => {
    expect(probeFor(simulation(), { wire: "w6" })).toEqual({
      probe: { trace: "v(out)", kind: "voltage", at: { wire: "w6" } },
    });
    expect(probeFor(simulation(), { component: "c2" })).toEqual({
      probe: { trace: "i(R1)", kind: "current", at: { component: "c2" } },
    });
  });

  it("gives the voltage of the node of a junction dot, through a wire that ends on it (#523)", () => {
    // Node "out" drawn through a junction: w2 (R1 -> j1) and w6 (j1 -> label).
    const doc = fixtureDoc("rc_tran");
    doc.junctions = [{ id: "j1", position: { x: 0, y: 0 } }];
    doc.wires = doc.wires.map((w) =>
      w.id === "w2"
        ? { ...w, to: { junction: "j1" } }
        : w.id === "w6"
          ? { ...w, from: { junction: "j1" } }
          : w,
    );
    const sim = { ...simulation(), doc };
    expect(probeFor(sim, { wire: "j1" })).toEqual({
      probe: { trace: "v(out)", kind: "voltage", at: { wire: "w2" } },
    });
    // A second click on the junction removes the probe, like a click on another wire of "out".
    const first = toggleProbe([], sim, { wire: "j1" });
    if (!("probes" in first)) throw new Error(first.error);
    expect(toggleProbe(first.probes, sim, { wire: "j1" })).toEqual({ probes: [] });
    // A junction placed after the simulation is not in its document.
    expect(probeFor(simulation(), { wire: "j1" })).toEqual({ error: t("store.probe.newItem") });
  });

  it("says why there is nothing to probe", () => {
    expect(probeFor(null, { wire: "w1" })).toEqual({ error: t("store.probe.noSimulation") });
    expect(probeFor(simulation(), { wire: "w3" })).toEqual({ error: t("store.probe.ground") });
    // Drawn after the simulation: not in its nodes, not in its document.
    expect(probeFor(simulation(), { wire: "w99" })).toEqual({ error: t("store.probe.newItem") });
    expect(probeFor(simulation(), { component: "c99" })).toEqual({
      error: t("store.probe.newItem"),
    });
    const noTraces = { ...simulation(), result: { ...fixtureResult("rc_tran"), traces: [] } };
    expect(probeFor(noTraces, { wire: "w1" })).toEqual({ error: t("store.probe.noTrace") });
    expect(probeFor(noTraces, { component: "c1" })).toEqual({ error: t("store.probe.noTrace") });
  });
});

describe("toggleProbe (#105)", () => {
  it("adds a probe, and removes it with a click on any wire of the same node", () => {
    const first = toggleProbe([], simulation(), { wire: "w2" });
    if (!("probes" in first)) throw new Error(first.error);
    expect(first.probes.map((p) => p.trace)).toEqual(["v(out)"]);
    const second = toggleProbe(first.probes, simulation(), { component: "c1" });
    if (!("probes" in second)) throw new Error(second.error);
    expect(second.probes.map((p) => p.trace)).toEqual(["v(out)", "i(V1)"]);
    expect(toggleProbe(second.probes, simulation(), { wire: "w6" })).toEqual({
      probes: [second.probes[1]],
    });
  });
});

// v(in) - v(out): the voltage across R1, clicked on w1 then w2.
const DIFF: Probe = {
  trace: "v(in)",
  kind: "voltage",
  at: { wire: "w1" },
  minus: { trace: "v(out)", at: { wire: "w2" } },
};

describe("probeName and probeTraces (#167)", () => {
  it("names a differential probe after its two traces", () => {
    expect(probeName({ trace: "v(out)", kind: "voltage", at: { wire: "w2" } })).toBe("v(out)");
    expect(probeName(DIFF)).toBe("v(in) - v(out)");
    expect(probeTraces(DIFF)).toEqual(["v(in)", "v(out)"]);
  });
});

describe("pairProbe (#167)", () => {
  it("keeps the first point, then adds the difference with the second", () => {
    const first = pairProbe([], simulation(), { wire: "w1" }, null);
    if ("error" in first) throw new Error(first.error);
    expect(first).toEqual({
      probes: [],
      plus: { trace: "v(in)", kind: "voltage", at: { wire: "w1" } },
    });
    expect(pairProbe([], simulation(), { wire: "w2" }, first.plus)).toEqual({
      probes: [DIFF],
      plus: null,
    });
  });

  it("removes a difference already there, forgets the first point when clicked again", () => {
    const plus = { trace: "v(in)", kind: "voltage", at: { wire: "w5" } } as const;
    expect(pairProbe([DIFF], simulation(), { wire: "w6" }, plus)).toEqual({
      probes: [],
      plus: null,
    });
    expect(pairProbe([DIFF], simulation(), { wire: "w1" }, plus)).toEqual({
      probes: [DIFF],
      plus: null,
    });
  });

  it("subtracts only two probes of the same kind, in transient or DC sweep", () => {
    const plus = { trace: "v(in)", kind: "voltage", at: { wire: "w1" } } as const;
    expect(pairProbe([], simulation(), { component: "c2" }, plus)).toEqual({
      error: t("store.probe.diffKind"),
    });
    const ac = {
      ...simulation(),
      result: { ...fixtureResult("rc_tran"), analysis: "ac" } as const,
    };
    expect(pairProbe([], ac, { wire: "w1" }, null)).toEqual({
      error: t("store.probe.diffAnalysis"),
    });
    const dc = {
      ...simulation(),
      result: { ...fixtureResult("rc_tran"), analysis: "dc" } as const,
    };
    expect(pairProbe([], dc, { wire: "w1" }, null)).not.toHaveProperty("error");
    expect(pairProbe([], simulation(), { wire: "w3" }, plus)).toEqual({
      error: t("store.probe.ground"),
    });
  });
});

describe("toggleProbe on a differential probe (#167)", () => {
  it("removes it with a click on either of its points", () => {
    expect(toggleProbe([DIFF], simulation(), { wire: "w6" })).toEqual({ probes: [] });
    expect(toggleProbe([DIFF], simulation(), { wire: "w5" })).toEqual({ probes: [] });
  });
});

describe("probing a label (#524)", () => {
  // c6 is the label "in", c7 the label "out"; c4 and c5 are grounds.
  it("gives the voltage of its node, not a current", () => {
    expect(probeFor(simulation(), { component: "c7" })).toEqual({
      probe: { trace: "v(out)", kind: "voltage", at: { component: "c7" } },
    });
    expect(probeFor(simulation(), { component: "c4" })).toEqual({ error: t("store.probe.ground") });
  });

  it("finds the node by the name of a label with no wire", () => {
    const doc = fixtureDoc("rc_tran");
    doc.wires = doc.wires.filter((w) => w.id !== "w6");
    expect(probeFor({ ...simulation(), doc }, { component: "c7" })).toEqual({
      probe: { trace: "v(out)", kind: "voltage", at: { component: "c7" } },
    });
    doc.components = doc.components.map((c) =>
      c.id === "c7" ? { ...c, params: { net: "nowhere" } } : c,
    );
    expect(probeFor({ ...simulation(), doc }, { component: "c7" })).toEqual({
      error: t("store.probe.noTrace"),
    });
  });

  it("is the same probe as a click on a wire of its node, and pairs with Ctrl", () => {
    const first = toggleProbe([], simulation(), { component: "c7" });
    if (!("probes" in first)) throw new Error(first.error);
    expect(first.probes.map(probeName)).toEqual(["v(out)"]);
    expect(toggleProbe(first.probes, simulation(), { wire: "w2" })).toEqual({ probes: [] });

    const plus = pairProbe([], simulation(), { component: "c6" }, null);
    if (!("plus" in plus)) throw new Error(plus.error);
    const pair = pairProbe([], simulation(), { wire: "w2" }, plus.plus);
    if (!("probes" in pair)) throw new Error(pair.error);
    expect(pair.probes.map(probeName)).toEqual(["v(in) - v(out)"]);
  });

  it("is marked on the pin of the label", () => {
    const doc = fixtureDoc("rc_tran");
    const label = doc.components.find((c) => c.id === "c7")!;
    const probe = { trace: "v(out)", kind: "voltage", at: { component: "c7" } } as const;
    expect(probeMarks(doc, [probe]).map((m) => m.at)).toEqual([
      pinPosition(label, getDef(label.type).pins[0]!.name),
    ]);
  });
});

describe("probePreview (#522)", () => {
  const vOut: Probe = { trace: "v(out)", kind: "voltage", at: { wire: "w2" } };
  const vIn: Probe = { trace: "v(in)", kind: "voltage", at: { wire: "w1" } };

  it("says what a click would measure: the voltage of a node, the current in a component", () => {
    expect(probePreview([], simulation(), { wire: "w6" })).toEqual({
      text: "Tension du nœud out — v(out)",
      kind: "add",
    });
    expect(probePreview([], simulation(), { component: "c7" })).toEqual({
      text: "Tension du nœud out — v(out)",
      kind: "add",
    });
    expect(probePreview([], simulation(), { component: "c2" })).toEqual({
      text: "Courant dans R1 — i(R1)",
      kind: "add",
    });
  });

  it("says when a click would remove a probe, or probe nothing", () => {
    expect(probePreview([vOut], simulation(), { wire: "w6" })).toEqual({
      text: "Retirer v(out)",
      kind: "remove",
    });
    expect(probePreview([], simulation(), { wire: "w3" })).toEqual({
      text: t("store.probe.ground"),
      kind: "error",
    });
    expect(probePreview([], null, { wire: "w1" })).toEqual({
      text: t("store.probe.noSimulation"),
      kind: "error",
    });
    expect(probePreview([], simulation(), { wire: "w99" })).toEqual({
      text: t("store.probe.newItem"),
      kind: "error",
    });
  });

  it("shows the whole difference once the + point is placed", () => {
    expect(probePreview([], simulation(), { wire: "w2" }, vIn)).toEqual({
      text: "Ctrl + clic : v(in) - v(out)",
      kind: "add",
    });
    expect(probePreview([DIFF], simulation(), { wire: "w6" }, vIn)).toEqual({
      text: "Ctrl + clic : retirer v(in) - v(out)",
      kind: "remove",
    });
    expect(probePreview([], simulation(), { wire: "w5" }, vIn)).toEqual({
      text: "Ctrl + clic : oublier le point + v(in)",
      kind: "remove",
    });
    expect(probePreview([], simulation(), { component: "c2" }, vIn)).toEqual({
      text: t("store.probe.diffKind"),
      kind: "error",
    });
  });

  it("does not change the probes", () => {
    const probes = [vOut];
    probePreview(probes, simulation(), { wire: "w6" });
    probePreview(probes, simulation(), { wire: "w1" }, vIn);
    expect(probes).toEqual([vOut]);
  });
});

describe("probeMarks (#167)", () => {
  const doc = fixtureDoc("rc_tran");
  const current = { trace: "i(R1)", kind: "current", at: { component: "c2" } } as const;

  it("marks a wire in the middle of its longest segment, a current on the first pin", () => {
    const [w1] = doc.wires.filter((w) => w.id === "w1");
    const path = partPath(doc, w1!);
    const marks = probeMarks(doc, [DIFF, current]);
    expect(marks.map((m) => [m.name, m.kind, m.sign])).toEqual([
      ["v(in) - v(out)", "voltage", "+"],
      ["v(in) - v(out)", "voltage", "-"],
      ["i(R1)", "current", null],
    ]);
    // On the wire: between its two ends, on one of its segments.
    const { x, y } = marks[0]!.at;
    expect(path.some((p, i) => i > 0 && (p.x === x || p.y === y))).toBe(true);
    const r1 = doc.components.find((c) => c.id === "c2")!;
    expect(marks[2]!.at).toEqual(pinPosition(r1, getDef(r1.type).pins[0]!.name));
  });

  it("marks the + point waiting for its pair, not a probe on an item deleted since", () => {
    const plus = { trace: "v(in)", kind: "voltage", at: { wire: "w1" } } as const;
    const gone = { trace: "v(x)", kind: "voltage", at: { wire: "w99" } } as const;
    const lost = { trace: "i(X)", kind: "current", at: { component: "c99" } } as const;
    expect(probeMarks(doc, [gone, lost], plus).map((m) => [m.name, m.sign])).toEqual([
      ["v(in)", "+"],
    ]);
  });
});

describe("keptProbes (#105)", () => {
  const probes = [
    { trace: "v(out)", kind: "voltage", at: { wire: "w2" } },
    { trace: "v(gone)", kind: "voltage", at: { wire: "w7" } },
  ] as const;

  it("keeps the probes whose trace is still in the new result", () => {
    expect(keptProbes(probes, fixtureResult("rc_tran"))).toEqual([probes[0]]);
  });

  it("keeps a differential probe while both its traces are there, out of AC (#167)", () => {
    const result = fixtureResult("rc_tran");
    expect(keptProbes([DIFF], result)).toEqual([DIFF]);
    expect(keptProbes([DIFF], { ...result, analysis: "ac" })).toEqual([]);
    const withoutOut = {
      ...result,
      traces: (result.traces ?? []).filter((t) => t.name !== "v(out)"),
    };
    expect(keptProbes([DIFF], withoutOut)).toEqual([]);
  });

  it("keeps them all after a simulation that gave no trace", () => {
    expect(keptProbes(probes, { ...fixtureResult("rc_tran"), traces: [] })).toEqual(probes);
    expect(keptProbes(probes, null)).toEqual(probes);
  });
});

describe("the probe tool in the store (#105)", () => {
  beforeEach(resetEditorStore);

  const simulate = () => {
    const doc = fixtureDoc("rc_tran");
    useEditorStore.setState({ doc });
    editorState().setSimulation(fixtureResult("rc_tran"), NETS);
  };

  it("probes only with the probe tool", () => {
    simulate();
    editorState().probeAt({ wire: "w1" });
    expect(editorState().probes).toEqual([]);
    editorState().startProbe();
    expect(editorState().tool).toEqual({ kind: "probe" });
    editorState().probeAt({ wire: "w1" });
    expect(editorState().probes.map((p) => p.trace)).toEqual(["v(in)"]);
    editorState().cancel();
    expect(editorState().tool).toEqual({ kind: "select" });
    expect(editorState().probes.map((p) => p.trace)).toEqual(["v(in)"]);
  });

  it("says in the status bar why a click probes nothing", () => {
    editorState().startProbe();
    editorState().probeAt({ wire: "w1" });
    expect(editorState().notice).toBe(t("store.probe.noSimulation"));
    simulate();
    editorState().probeAt({ wire: "w1" });
    expect(editorState().notice).toBeNull();
  });

  it("keeps the probes through a new simulation, forgets them with another document", () => {
    simulate();
    editorState().startProbe();
    editorState().probeAt({ component: "c3" });
    simulate();
    expect(editorState().probes.map((p) => p.trace)).toEqual(["i(C1)"]);
    editorState().clearProbes();
    expect(editorState().probes).toEqual([]);
    editorState().probeAt({ component: "c3" });
    expect(editorState().probes).toHaveLength(1);
    editorState().newDocument();
    expect(editorState().probes).toEqual([]);
  });
});

describe("differential probes in the store (#167)", () => {
  beforeEach(resetEditorStore);

  it("pairs two Ctrl + clicks, and a plain click forgets the first point", () => {
    useEditorStore.setState({ doc: fixtureDoc("rc_tran") });
    editorState().setSimulation(fixtureResult("rc_tran"), NETS);
    editorState().startProbe();
    editorState().probeAt({ wire: "w1" }, true);
    expect(editorState().tool).toEqual({
      kind: "probe",
      plus: { trace: "v(in)", kind: "voltage", at: { wire: "w1" } },
    });
    expect(editorState().notice).toBe(t("store.probe.diffPlus"));
    expect(editorState().probes).toEqual([]);
    editorState().probeAt({ wire: "w2" }, true);
    expect(editorState().probes).toEqual([DIFF]);
    expect(editorState().tool).toEqual({ kind: "probe" });
    expect(editorState().notice).toBeNull();

    editorState().probeAt({ component: "c2" }, true);
    editorState().probeAt({ wire: "w1" }, true);
    expect(editorState().notice).toBe(t("store.probe.diffKind"));
    editorState().probeAt({ component: "c3" });
    expect(editorState().tool).toEqual({ kind: "probe" });
    expect(editorState().probes.map(probeName)).toEqual(["v(in) - v(out)", "i(C1)"]);
  });
});

describe("powerProbeFor and powerExpression (#535)", () => {
  it("computes power terms and expressions for 2-pin components (two nodes, ground pin 2, ground pin 1)", () => {
    const r1 = powerProbeFor(simulation(), { component: "c2" });
    if ("error" in r1) throw new Error(r1.error);
    expect(r1.probe).toEqual({
      trace: "p(R1)",
      kind: "power",
      at: { component: "c2" },
      componentName: "R1",
      terms: [
        { voltage: "v(in)", current: "i(R1)", sign: 1 },
        { voltage: "v(out)", current: "i(R1)", sign: -1 },
      ],
    });
    expect(powerExpression(r1.probe)).toBe("(v(in) - v(out)) * i(R1)");

    const c1 = powerProbeFor(simulation(), { component: "c3" });
    if ("error" in c1) throw new Error(c1.error);
    expect(c1.probe.terms).toEqual([{ voltage: "v(out)", current: "i(C1)", sign: 1 }]);
    expect(powerExpression(c1.probe)).toBe("v(out) * i(C1)");

    // Flip C1's connections so pin 1 is on ground and pin 2 is on out: absorbed power is -v(out) * i(C1).
    const base = simulation();
    const flippedDoc = {
      ...base.doc,
      wires: base.doc.wires.map((w) =>
        w.id === "w2"
          ? { ...w, to: { comp: "c3", pin: "2" } }
          : w.id === "w4"
            ? { ...w, from: { comp: "c3", pin: "1" } }
            : w,
      ),
    };
    const flipped = powerProbeFor({ ...base, doc: flippedDoc }, { component: "c3" });
    if ("error" in flipped) throw new Error(flipped.error);
    expect(flipped.probe.terms).toEqual([{ voltage: "v(out)", current: "i(C1)", sign: -1 }]);
    expect(powerExpression(flipped.probe)).toBe("-v(out) * i(C1)");
  });

  it("sums pin voltage * pin current for multi-pin transistors and drops ground pins", () => {
    const doc = {
      version: 2 as const,
      components: [
        {
          id: "q1",
          type: "npn",
          name: "Q1",
          position: { x: 4, y: 0 },
          rotation: 0 as const,
          mirror: false,
          params: {},
        },
        {
          id: "g1",
          type: "ground",
          position: { x: 4, y: 4 },
          rotation: 0 as const,
          mirror: false,
          params: {},
        },
      ],
      junctions: [],
      texts: [],
      parameters: [],
      wires: [
        { id: "wc", from: { comp: "q1", pin: "C" }, to: { x: 4, y: -4 }, points: [] },
        { id: "wb", from: { comp: "q1", pin: "B" }, to: { x: 0, y: 0 }, points: [] },
        { id: "we", from: { comp: "q1", pin: "E" }, to: { comp: "g1", pin: "1" }, points: [] },
      ],
    };
    const sim = {
      doc,
      nets: { vc: ["wc"], vb: ["wb"], "0": ["we"] },
      result: {
        analysis: "tran" as const,
        axis: { name: "time", unit: "s", values: [0, 1e-3] },
        traces: [
          {
            name: "v(vc)",
            kind: "voltage" as const,
            unit: "V" as const,
            net: "vc",
            component_id: null,
            pin: null,
            values: [5, 5],
            imag: null,
          },
          {
            name: "v(vb)",
            kind: "voltage" as const,
            unit: "V" as const,
            net: "vb",
            component_id: null,
            pin: null,
            values: [0.7, 0.7],
            imag: null,
          },
          {
            name: "i(Q1:C)",
            kind: "current" as const,
            unit: "A" as const,
            net: null,
            component_id: "q1",
            pin: "C",
            values: [1e-2, 1e-2],
            imag: null,
          },
          {
            name: "i(Q1:B)",
            kind: "current" as const,
            unit: "A" as const,
            net: null,
            component_id: "q1",
            pin: "B",
            values: [1e-4, 1e-4],
            imag: null,
          },
          {
            name: "i(Q1:E)",
            kind: "current" as const,
            unit: "A" as const,
            net: null,
            component_id: "q1",
            pin: "E",
            values: [-1.01e-2, -1.01e-2],
            imag: null,
          },
        ],
        errors: [],
        warnings: [],
      },
    };
    const found = powerProbeFor(sim, { component: "q1" });
    if ("error" in found) throw new Error(found.error);
    expect(found.probe.terms).toEqual([
      { voltage: "v(vc)", current: "i(Q1:C)", sign: 1 },
      { voltage: "v(vb)", current: "i(Q1:B)", sign: 1 },
    ]);
    expect(powerExpression(found.probe)).toBe("v(vc) * i(Q1:C) + v(vb) * i(Q1:B)");
  });

  it("allows .dc and rejects .ac, .op, wires, labels, grounds, missing traces, and all-ground parts", () => {
    const base = simulation();
    expect(powerProbeFor(null, { component: "c2" })).toEqual({
      error: t("store.probe.noSimulation"),
    });
    expect(powerProbeFor(base, { wire: "w1" })).toEqual({ error: t("store.probe.powerComponent") });
    expect(powerProbeFor(base, { component: "c4" })).toEqual({
      error: t("store.probe.powerComponent"),
    });
    expect(powerProbeFor(base, { component: "c7" })).toEqual({
      error: t("store.probe.powerComponent"),
    });
    expect(powerProbeFor(base, { component: "c99" })).toEqual({ error: t("store.probe.newItem") });

    const dc = { ...base, result: { ...base.result, analysis: "dc" as const } };
    expect(powerProbeFor(dc, { component: "c2" })).not.toHaveProperty("error");

    const ac = { ...base, result: { ...base.result, analysis: "ac" as const } };
    expect(powerProbeFor(ac, { component: "c2" })).toEqual({
      error: t("store.probe.powerAnalysis"),
    });

    const op = { ...base, result: { ...base.result, analysis: "op" as const } };
    expect(powerProbeFor(op, { component: "c2" })).toEqual({
      error: t("store.probe.powerAnalysis"),
    });

    // Op-amp or component without current trace: t("store.probe.noTrace").
    const noCurrent = {
      ...base,
      result: {
        ...base.result,
        traces: (base.result.traces ?? []).filter((t) => t.name !== "i(R1)"),
      },
    };
    expect(powerProbeFor(noCurrent, { component: "c2" })).toEqual({
      error: t("store.probe.noTrace"),
    });

    // Component with both pins on ground: 0 W.
    const shortedDoc = {
      ...base.doc,
      wires: base.doc.wires.map((w) =>
        w.id === "w1"
          ? { ...w, from: { comp: "c4", pin: "1" } }
          : w.id === "w2"
            ? { ...w, to: { comp: "c5", pin: "1" } }
            : w,
      ),
    };
    expect(powerProbeFor({ ...base, doc: shortedDoc }, { component: "c2" })).toEqual({
      error: t("store.probe.powerGround"),
    });
  });
});

describe("togglePowerProbe, probePreview, probeMarks, and keptProbes for power (#535)", () => {
  beforeEach(resetEditorStore);

  it("toggles p(R1) independently from v(in) and i(R1)", () => {
    const sim = simulation();
    const withV = toggleProbe([], sim, { wire: "w1" });
    if ("error" in withV) throw new Error(withV.error);
    const withI = toggleProbe(withV.probes, sim, { component: "c2" });
    if ("error" in withI) throw new Error(withI.error);
    const withP = togglePowerProbe(withI.probes, sim, { component: "c2" });
    if ("error" in withP) throw new Error(withP.error);
    expect(withP.probes.map(probeName)).toEqual(["v(in)", "i(R1)", "p(R1)"]);

    // Plain click on R1 removes i(R1) without touching p(R1); plain click on w1 removes v(in).
    const withoutI = toggleProbe(withP.probes, sim, { component: "c2" });
    if ("error" in withoutI) throw new Error(withoutI.error);
    expect(withoutI.probes.map(probeName)).toEqual(["v(in)", "p(R1)"]);

    // Alt + click on R1 removes p(R1).
    const withoutP = togglePowerProbe(withoutI.probes, sim, { component: "c2" });
    if ("error" in withoutP) throw new Error(withoutP.error);
    expect(withoutP.probes.map(probeName)).toEqual(["v(in)"]);
  });

  it("computes probeTraces, probePreview, probeMarks, and keptProbes for a power probe", () => {
    const sim = simulation();
    const found = powerProbeFor(sim, { component: "c2" });
    if ("error" in found) throw new Error(found.error);
    const power: PowerProbe = found.probe;

    expect(probeTraces(power)).toEqual(["v(in)", "i(R1)", "v(out)"]);
    expect(probePreview([], sim, { component: "c2" }, null, true)).toEqual({
      text: "Alt + clic : puissance dans R1 — p(R1)",
      kind: "add",
    });
    expect(probePreview([power], sim, { component: "c2" }, null, true)).toEqual({
      text: "Alt + clic : retirer p(R1)",
      kind: "remove",
    });
    expect(probePreview([], sim, { wire: "w1" }, null, true)).toEqual({
      text: t("store.probe.powerComponent"),
      kind: "error",
    });

    const r1 = sim.doc.components.find((c) => c.id === "c2")!;
    const current: Probe = { trace: "i(R1)", kind: "current", at: { component: "c2" } };
    const gonePower: PowerProbe = { ...power, at: { component: "c99" } };
    expect(probeMarks(sim.doc, [current, power, gonePower])).toEqual([
      {
        name: "i(R1)",
        kind: "current",
        sign: null,
        at: pinPosition(r1, getDef(r1.type).pins[0]!.name),
      },
      {
        name: "p(R1)",
        kind: "power",
        sign: null,
        at: r1.position,
      },
    ]);

    expect(keptProbes([power], sim.result)).toEqual([power]);
    expect(keptProbes([power], { ...sim.result, analysis: "ac" })).toEqual([]);
    const missingVOut = {
      ...sim.result,
      traces: (sim.result.traces ?? []).filter((t) => t.name !== "v(out)"),
    };
    expect(keptProbes([power], missingVOut)).toEqual([]);
  });

  it("toggles power probes in the store, clears pending +, and reports errors in notice", () => {
    useEditorStore.setState({ doc: fixtureDoc("rc_tran") });
    editorState().setSimulation(fixtureResult("rc_tran"), NETS);
    editorState().startProbe();

    // Place a pending '+' differential point, then Alt+click R1: clears '+' and adds p(R1).
    editorState().probeAt({ wire: "w1" }, true);
    expect(editorState().tool).toMatchObject({ kind: "probe", plus: { trace: "v(in)" } });
    editorState().probeAt({ component: "c2" }, "power");
    expect(editorState().tool).toEqual({ kind: "probe" });
    expect(editorState().notice).toBeNull();
    expect(editorState().probes.map(probeName)).toEqual(["p(R1)"]);

    // Alt+click a wire reports t("store.probe.powerComponent") in notice.
    editorState().probeAt({ wire: "w1" }, "power");
    expect(editorState().notice).toBe(t("store.probe.powerComponent"));
    expect(editorState().probes.map(probeName)).toEqual(["p(R1)"]);

    // Alt+click R1 again removes p(R1).
    editorState().probeAt({ component: "c2" }, "power");
    expect(editorState().notice).toBeNull();
    expect(editorState().probes).toEqual([]);
  });
});
