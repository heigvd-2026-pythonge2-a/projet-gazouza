import { beforeEach, describe, expect, it } from "vitest";

import type { SimulationResult } from "../api/client";
import { emptyDoc, overlappingPairs, pinPosition, wirePath, type GridPoint } from "./document";
import { PASTE_OFFSET, freshSimulation, isUnsaved, useEditorStore } from "./editorStore";
import { fixtureDoc, fixtureResult } from "./testFixtures";

const store = () => useEditorStore.getState();

/** Places a resistor through the palette (drag and drop): it is then the selection. */
const dropResistor = (position: GridPoint) => {
  store().dropComponent("resistor", position);
  return store().doc.components.at(-1)!;
};

beforeEach(() => {
  useEditorStore.setState(useEditorStore.getInitialState(), true);
});

describe("placing components", () => {
  it("shifts a component placed on top of another one until it is free", () => {
    store().startPlacing("resistor");
    for (let i = 0; i < 3; i++) store().placeAt({ x: 0, y: 0 });
    const positions = store().doc.components.map((c) => c.position);
    expect(positions).toEqual([
      { x: 0, y: 0 },
      { x: PASTE_OFFSET.x, y: PASTE_OFFSET.y },
      { x: 2 * PASTE_OFFSET.x, y: 2 * PASTE_OFFSET.y },
    ]);
    // Shifted before being connected to anything: no wire to the one it was placed on.
    expect(store().doc.wires).toEqual([]);
  });

  it("does not move a component onto another one", () => {
    const a = dropResistor({ x: 0, y: 0 });
    const b = dropResistor({ x: 4, y: 0 });
    store().select([b.id]);
    store().moveSelection({ x: -4, y: 0 });
    const moved = store().doc.components.find((c) => c.id === b.id)!;
    expect(moved.position).not.toEqual(a.position);
    expect(overlappingPairs(store().doc, new Set([b.id])).size).toBe(0);
  });

  it("allows two components touching by one pin", () => {
    dropResistor({ x: 0, y: 0 });
    // Pin 2 of the first resistor is at (0,2), pin 1 of this one too.
    const b = dropResistor({ x: 0, y: 4 });
    expect(b.position).toEqual({ x: 0, y: 4 });
  });

  it("keeps placing with the place tool, rotated and mirrored as set", () => {
    store().startPlacing("capacitor");
    store().rotate();
    store().mirror();
    store().placeAt({ x: 0, y: 0 });
    store().placeAt({ x: 4, y: 0 });
    const comps = store().doc.components;
    expect(comps.map((c) => c.name)).toEqual(["C1", "C2"]);
    expect(comps.every((c) => c.rotation === 90 && c.mirror)).toBe(true);
    expect(store().tool.kind).toBe("place");
  });

  it("places a component with the model chosen in the search, other values at default (#655)", () => {
    store().startPlacing("opamp_real", { model: "LT1055" });
    store().rotate();
    store().placeAt({ x: 0, y: 0 });
    store().placeAt({ x: 8, y: 0 });
    const comps = store().doc.components;
    expect(comps.map((c) => c.params.model)).toEqual(["LT1055", "LT1055"]);
  });

  it("keeps the defaults of the parameters the placing does not set", () => {
    store().startPlacing("voltage_source");
    store().placeAt({ x: 0, y: 0 });
    store().startPlacing("voltage_source", { waveform: "sin" });
    store().placeAt({ x: 8, y: 0 });
    const [plain, sine] = store().doc.components;
    expect(sine!.params).toEqual({ ...plain!.params, waveform: "sin" });
  });

  it("places the default model when the chosen one is no longer offered", () => {
    // Its model file was removed or replaced while the place tool kept it.
    store().startPlacing("opamp_real", { model: "GONE123" });
    store().placeAt({ x: 0, y: 0 });
    store().startPlacing("opamp_real");
    store().placeAt({ x: 8, y: 0 });
    const [chosen, plain] = store().doc.components;
    expect(chosen!.params).toEqual(plain!.params);
  });

  it("forgets the chosen model when another tool is picked by its digit key", () => {
    store().startPlacing("opamp_real", { model: "LT1055" });
    store().startPlacing("opamp_real");
    expect(store().tool).toEqual({ kind: "place", type: "opamp_real", rotation: 0, mirror: false });
  });

  it("selects a dropped component and goes back to the select tool", () => {
    store().startWiring();
    const c = dropResistor({ x: 2, y: 2 });
    expect(store().selection).toEqual([c.id]);
    expect(store().tool).toEqual({ kind: "select" });
  });

  it("does nothing on placeAt without the place tool", () => {
    store().placeAt({ x: 0, y: 0 });
    expect(store().doc.components).toEqual([]);
  });
});

describe("undo / redo", () => {
  it("restores the document and drops selected items that no longer exist", () => {
    const c = dropResistor({ x: 0, y: 0 });
    expect(store().selection).toEqual([c.id]);
    store().undo();
    expect(store().doc.components).toEqual([]);
    expect(store().selection).toEqual([]);
    store().redo();
    expect(store().doc.components).toHaveLength(1);
  });

  it("makes typing in one field a single step", () => {
    const c = dropResistor({ x: 0, y: 0 });
    const before = store().doc;
    store().sealHistory();
    for (const v of ["2", "22", "22k"]) store().setParam(c.id, "resistance", v);
    expect(store().doc.components[0]!.params.resistance).toBe("22k");
    store().undo();
    expect(store().doc).toBe(before);
  });

  it("starts a new step once another item is selected", () => {
    const c = dropResistor({ x: 0, y: 0 });
    store().setParam(c.id, "resistance", "1");
    store().select([]);
    store().select([c.id]);
    store().setParam(c.id, "resistance", "2");
    store().undo();
    expect(store().doc.components[0]!.params.resistance).toBe("1");
  });

  it("merges a held arrow key into one step", () => {
    const c = dropResistor({ x: 0, y: 0 });
    store().moveSelection({ x: 1, y: 0 }, { merge: true });
    store().moveSelection({ x: 1, y: 0 }, { merge: true });
    expect(store().doc.components[0]!.position).toEqual({ x: 2, y: 0 });
    store().undo();
    expect(store().doc.components[0]!.position).toEqual(c.position);
  });

  it("records no step for a change that changes nothing", () => {
    const c = dropResistor({ x: 0, y: 0 });
    const steps = store().history.past.length;
    store().moveComponent(c.id, { x: 0, y: 0 });
    store().deleteSelection(); // deletes c: one step
    store().deleteSelection(); // nothing selected any more
    expect(store().history.past.length).toBe(steps + 1);
  });
});

describe("drawing wires", () => {
  it("adds bends on empty points and finishes on a pin", () => {
    const a = dropResistor({ x: 0, y: 0 });
    const b = dropResistor({ x: 6, y: 4 });
    store().startWiring();
    const start = pinPosition(a, "2");
    const end = pinPosition(b, "1");
    store().wireClick(start);
    store().wireClick({ x: 3, y: start.y });
    expect(store().draft?.points).toHaveLength(2);
    store().wireClick(end);

    expect(store().draft).toBeNull();
    const w = store().doc.wires[0]!;
    expect(w.from).toEqual({ comp: a.id, pin: "2" });
    expect(w.to).toEqual({ comp: b.id, pin: "1" });
    expect(store().tool.kind).toBe("wire");
  });

  it("finishes with a free end on a double click", () => {
    store().startWiring();
    store().wireClick({ x: 0, y: 0 });
    store().wireClick({ x: 5, y: 0 });
    store().wireClick({ x: 5, y: 0 });
    expect(wirePath(store().doc, store().doc.wires[0]!)).toEqual([
      { x: 0, y: 0 },
      { x: 5, y: 0 },
    ]);
  });

  it("connects a wire drawn across a pin instead of going around it (#244)", () => {
    const r = dropResistor({ x: 5, y: 2 });
    const pin = pinPosition(r, "1");
    expect(pin).toEqual({ x: 5, y: 0 });
    store().startWiring();
    store().wireClick({ x: 0, y: 0 });
    store().wireClick({ x: 10, y: 0 });
    store().wireClick({ x: 10, y: 0 });

    const wires = store().doc.wires;
    expect(wires).toHaveLength(2);
    for (const w of wires) expect(wirePath(store().doc, w).every((p) => p.y === 0)).toBe(true);
    const onPin = wires.flatMap((w) => [w.from, w.to]).filter((e) => "comp" in e);
    expect(onPin).toEqual([
      { comp: r.id, pin: "1" },
      { comp: r.id, pin: "1" },
    ]);
  });

  it("goes back to the select tool after a wire started from a pin", () => {
    const a = dropResistor({ x: 0, y: 0 });
    store().startWireFrom(pinPosition(a, "1"));
    store().wireClick({ x: 4, y: -2 });
    store().wireClick({ x: 4, y: -2 });
    expect(store().doc.wires).toHaveLength(1);
    expect(store().tool).toEqual({ kind: "select" });
  });

  it("Escape removes the last bend, then the wire, then leaves the tool", () => {
    store().startWiring();
    store().wireClick({ x: 0, y: 0 });
    store().wireClick({ x: 3, y: 0 });
    store().cancel();
    expect(store().draft?.points).toEqual([{ x: 0, y: 0 }]);
    store().cancel();
    expect(store().draft).toBeNull();
    expect(store().tool.kind).toBe("wire");
    store().cancel();
    expect(store().tool.kind).toBe("select");
    expect(store().doc.wires).toEqual([]);
  });
});

describe("selection, clipboard and deletion", () => {
  it("selects everything and toggles items", () => {
    store().openDocument(fixtureDoc("divider_op"));
    store().selectAll();
    const all = store().selection;
    const doc = store().doc;
    expect(all).toHaveLength(
      doc.components.length + doc.wires.length + doc.junctions.length + doc.texts.length,
    );
    expect(doc.texts.length).toBeGreaterThan(0);
    store().toggleSelected(all[0]!);
    expect(store().selection).toHaveLength(all.length - 1);
    store().toggleSelected(all[0]!);
    expect(store().selection).toHaveLength(all.length);
  });

  it("pastes where the user clicks, centred on the pointer, and selects what was pasted", () => {
    const c = dropResistor({ x: 0, y: 0 });
    store().copy();
    store().paste();
    expect(store().tool.kind).toBe("paste");
    // Nothing is added until the click.
    expect(store().doc.components).toHaveLength(1);
    store().pasteAt({ x: 10, y: 0 });
    const comps = store().doc.components;
    expect(comps.map((x) => x.position)).toEqual([c.position, { x: 10, y: 0 }]);
    expect(store().selection).toEqual([comps[1]!.id]);
    expect(comps.map((x) => x.name)).toEqual(["R1", "R2"]);
    expect(store().tool).toEqual({ kind: "select" });
    // The clipboard can be pasted again.
    store().paste();
    store().pasteAt({ x: 20, y: 0 });
    expect(store().doc.components.map((x) => x.name)).toEqual(["R1", "R2", "R3"]);
  });

  it("never pastes on top of a component", () => {
    dropResistor({ x: 0, y: 0 });
    store().duplicate();
    store().pasteAt({ x: 0, y: 0 });
    const [a, b] = store().doc.components;
    expect(b!.position).not.toEqual(a!.position);
    expect(overlappingPairs(store().doc, new Set([b!.id])).size).toBe(0);
    expect(store().doc.wires).toEqual([]);
  });

  it("drops nothing when the paste is cancelled", () => {
    dropResistor({ x: 0, y: 0 });
    store().duplicate();
    store().cancel();
    expect(store().tool).toEqual({ kind: "select" });
    expect(store().doc.components).toHaveLength(1);
    expect(store().history.past).toHaveLength(1);
  });

  it("duplicates without touching the clipboard", () => {
    dropResistor({ x: 0, y: 0 });
    store().duplicate();
    store().pasteAt({ x: 6, y: 6 });
    expect(store().doc.components).toHaveLength(2);
    expect(store().clipboard).toBeNull();
  });

  it("pastes the wires between copied components with them", () => {
    store().openDocument(fixtureDoc("divider_op"));
    store().selectAll();
    const before = store().doc;
    store().duplicate();
    store().pasteAt({ x: 40, y: 40 });
    const after = store().doc;
    expect(after.components).toHaveLength(2 * before.components.length);
    expect(after.wires).toHaveLength(2 * before.wires.length);
  });

  it("turns the copy before it is dropped, its wires attached (#260)", () => {
    const a = dropResistor({ x: 0, y: 0 });
    const b = dropResistor({ x: 4, y: 0 });
    store().startWireFrom(pinPosition(a, "2"));
    store().wireClick(pinPosition(b, "2"));
    store().selectAll();
    store().copy();
    store().paste();
    const steps = store().history.past.length;
    store().rotate();
    store().mirror();
    // Turning the copy changes nothing in the document.
    expect(store().history.past).toHaveLength(steps);
    expect(store().doc.components).toHaveLength(2);
    store().pasteAt({ x: 20, y: 20 });

    const doc = store().doc;
    const pasted = doc.components.slice(2);
    expect(pasted.map((c) => [c.rotation, c.mirror])).toEqual([
      [270, true],
      [270, true],
    ]);
    // The copy stands upright: a quarter turn, then flipped left to right.
    const [pa, pb] = pasted;
    expect(pinPosition(pb!, "2").x).toBe(pinPosition(pa!, "2").x);
    expect(pinPosition(pb!, "2").y).toBe(pinPosition(pa!, "2").y + 4);
    const wire = doc.wires.find((w) => store().selection.includes(w.id))!;
    expect(wire.from).toEqual({ comp: pa!.id, pin: "2" });
    expect(wire.to).toEqual({ comp: pb!.id, pin: "2" });
    const path = wirePath(doc, wire);
    expect(path.every((p, i) => i === 0 || p.x === path[i - 1]!.x || p.y === path[i - 1]!.y)).toBe(
      true,
    );
  });

  it("deletes the whole wire of a bend selected on its own", () => {
    store().startWiring();
    for (const p of [
      { x: 0, y: 0 },
      { x: 5, y: 0 },
      { x: 5, y: 5 },
      { x: 10, y: 5 },
      { x: 10, y: 5 },
    ])
      store().wireClick(p);
    store().setTool({ kind: "select" });
    const wire = store().doc.wires[0]!.id;
    store().selectWirePart({ wire, kind: "bend", index: 1 });
    store().deleteSelection();
    expect(store().wirePart).toBeNull();
    expect(store().doc.wires).toEqual([]);
    store().undo();
    expect(store().doc.wires).toHaveLength(1);
  });
});

describe("files and simulation", () => {
  it("tracks unsaved changes", () => {
    expect(isUnsaved(store())).toBe(false);
    dropResistor({ x: 0, y: 0 });
    expect(isUnsaved(store())).toBe(true);
    store().markSaved(store().doc);
    expect(isUnsaved(store())).toBe(false);
  });

  it("starts the history over on New and Open", () => {
    dropResistor({ x: 0, y: 0 });
    store().newDocument();
    expect(store().doc).toEqual(emptyDoc());
    expect(store().history.past).toEqual([]);
    store().openDocument(fixtureDoc("rc_tran"));
    expect(store().history.past).toEqual([]);
    expect(isUnsaved(store())).toBe(false);
  });

  it("keeps the analysis on New and Open, but not the sources chosen in the old document", () => {
    store().setAnalysis({ kind: "ac", acStop: "1Meg", acSource: "c1", dcSource: "c1" });
    store().openDocument(fixtureDoc("rc_tran"));
    expect(store().analysis).toMatchObject({
      kind: "ac",
      acStop: "1Meg",
      acSource: "",
      dcSource: "",
    });
    store().setAnalysis({ dcSource: "c1" });
    store().newDocument();
    expect(store().analysis.dcSource).toBe("");
  });

  it("turns the parameter sweep off on New and Open: its values fit the old component", () => {
    store().openDocument(fixtureDoc("divider_op"));
    store().setParameterStep({ enabled: true, componentId: "c2", list: "500 1k 2k" });
    // rc_tran has a capacitor: 500 1k 2k would be swept as 500 F to 2 kF.
    store().openDocument(fixtureDoc("rc_tran"));
    expect(store().parameterStep).toMatchObject({ enabled: false, componentId: "" });
    store().setParameterStep({ enabled: true, target: "temperature" });
    store().newDocument();
    expect(store().parameterStep.enabled).toBe(false);
  });

  it("only shows a result while the document it was run on is shown", () => {
    store().openDocument(fixtureDoc("divider_op"));
    const result: SimulationResult = fixtureResult("divider_op");
    store().setAnimation({ on: true });
    store().setSimulation(result);
    expect(freshSimulation(store())).toBe(result);
    expect(store().animation.on).toBe(false);

    store().selectAll();
    store().moveSelection({ x: 1, y: 0 });
    expect(freshSimulation(store())).toBeNull();
    store().undo();
    expect(freshSimulation(store())).toBe(result);
  });

  it("keeps the warning on the points only when the settings do not show it (#461)", () => {
    store().openDocument(fixtureDoc("rc_tran"));
    const many = { code: "SIMULATION_FAILED", message: "Au moins 1 000 000 points" } as const;
    const result: SimulationResult = { ...fixtureResult("rc_tran"), warnings: [many] };
    store().setAnalysis({ kind: "tran", stopTime: "10m", tranPoints: "1000000" });
    store().setSimulation(result);
    expect(store().simulation?.result.warnings).toEqual([]);
    store().setAnalysis({ tranPoints: "1000" });
    store().setSimulation(result);
    expect(store().simulation?.result.warnings).toEqual([many]);
  });

  it("tracks live simulation progress only while simulating and resets it on start/end (#242)", () => {
    expect(store().simulationProgress).toBeNull();

    // Ignored when no simulation is running.
    store().setSimulationProgress({ fraction: 0.5, value: 0.005, target: 0.01, unit: "s" });
    expect(store().simulationProgress).toBeNull();

    store().setSimulating(true);
    const progress = { fraction: 0.42, value: 0.0042, target: 0.01, unit: "s" };
    store().setSimulationProgress(progress);
    expect(store().simulationProgress).toEqual(progress);

    // Starting or ending a simulation clears any previous progress.
    store().setSimulating(true);
    expect(store().simulationProgress).toBeNull();
    store().setSimulationProgress(progress);
    store().setSimulating(false);
    expect(store().simulationProgress).toBeNull();
  });
});

describe("paste rotation and notice clearing", () => {
  it("supports Shift+R (45°) rotation in paste mode and warns when no component turns diagonally", () => {
    dropResistor({ x: 0, y: 0 });
    store().startText();
    store().placeText({ x: 4, y: 0 });
    store().selectAll();
    store().copy();
    store().paste();
    expect(store().tool.kind).toBe("paste");

    store().rotate(45);
    const tool = store().tool;
    const clip = tool.kind === "paste" ? tool.clip : null;
    expect(clip?.components[0]?.rotation).toBe(45);
    expect(clip?.texts[0]?.rotation).toBe(90);
    expect(store().notice).toBeNull();

    // Three-pin component cannot turn by 45°: sets the diagonal notice.
    store().cancel();
    store().newDocument();
    store().dropComponent("opamp", { x: 0, y: 0 });
    store().copy();
    store().paste();
    store().rotate(45);
    expect(store().notice).toMatch(/45°/);
  });

  it("clears notice on startPlacing, startWiring, startText, startProbe, and cancel", () => {
    const triggerNotice = () => {
      store().startPlacing("opamp");
      store().rotate(45);
      expect(store().notice).not.toBeNull();
    };

    triggerNotice();
    store().startPlacing("resistor");
    expect(store().notice).toBeNull();

    triggerNotice();
    store().startWiring();
    expect(store().notice).toBeNull();

    triggerNotice();
    store().startText();
    expect(store().notice).toBeNull();

    triggerNotice();
    store().startProbe();
    expect(store().notice).toBeNull();

    triggerNotice();
    store().cancel();
    expect(store().notice).toBeNull();

    store().dropComponent("opamp", { x: 0, y: 0 });
    store().rotate(45);
    expect(store().notice).not.toBeNull();
    store().cancel();
    expect(store().notice).toBeNull();
  });
});
