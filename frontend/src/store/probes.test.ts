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
  probeFor,
  probeMarks,
  probeName,
  probePreview,
  probeTraces,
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
