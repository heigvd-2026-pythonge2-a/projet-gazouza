import { act, createEvent, fireEvent, render, screen } from "@testing-library/react";
import Konva from "konva";
import type { Node as KonvaNode } from "konva/lib/Node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SimulationResult } from "../api/client";
import netlist from "../../../shared/fixtures/divider_op/netlist.json";
import rcNetlist from "../../../shared/fixtures/rc_tran/netlist.json";
import { t, useLocaleStore } from "../i18n";
import { colorForTrace } from "../plot";
import { diagnosticMarks, ledColor, probeName, useEditorStore } from "../store";
import { fixtureDoc, fixtureResult } from "../store/testFixtures";
import { installFakeCanvas } from "../test/canvas";
import { dropComponent, editorState, resetEditorStore } from "../test/editorStore";
import { SchematicCanvas } from "./Editor";
import { DRAG_TYPE } from "./Palette";
import { HIT_PAUSE_MS } from "./hitPause";
import { GRID } from "./theme";
import { exportImage, fitView, zoomIn, zoomOut } from "./viewCommands";

installFakeCanvas();

beforeEach(() => {
  localStorage.clear();
  resetEditorStore();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Renders the canvas and returns its Konva stage. */
function renderCanvas() {
  const view = render(<SchematicCanvas />);
  const stage = Konva.stages.at(-1)!;
  return { ...view, stage };
}

/** Layer of the schematic itself (named `content`, separate from grid and led-glow). */
const content = (stage: Konva.Stage) => stage.findOne<Konva.Layer>(".content")!;

/** Screen point (the stage is not moved nor zoomed at first) of a grid point. */
const at = (x: number, y: number) => ({ clientX: x * GRID, clientY: y * GRID });

/** A mouse event of the left button (or `button`) at a grid point. */
const mouse = (type: string, x: number, y: number, init: MouseEventInit = {}) =>
  new MouseEvent(type, { bubbles: true, cancelable: true, ...at(x, y), ...init });

/** Fires a Konva event on `node` as if the pointer were at a grid point: it bubbles to the stage. */
function fire(node: KonvaNode, type: string, x = 0, y = 0, init: MouseEventInit = {}) {
  const evt = mouse(type, x, y, init);
  node.getStage()!.setPointersPositions(evt);
  act(() => {
    node.fire(type, { evt }, true);
  });
}

/** Mouse events on the window (the drags follow the mouse there). */
const windowMouse = (type: string, x: number, y: number, init: MouseEventInit = {}) =>
  act(() => {
    window.dispatchEvent(mouse(type, x, y, init));
  });

/** The drawn group of the component at this grid position. */
function componentNode(stage: Konva.Stage, position: { x: number; y: number }) {
  const node = content(stage)
    .find("Group")
    .find(
      (g) =>
        g.getParent() === content(stage) &&
        g.x() === position.x * GRID &&
        g.y() === position.y * GRID &&
        g.listening() &&
        // Its symbol is drawn in a group (turned and mirrored); the wires are lines.
        (g as Konva.Group).getChildren()[0]?.getClassName() === "Group",
    );
  if (!node) throw new Error(`no component at ${position.x},${position.y}`);
  return node as Konva.Group;
}

/** The clickable lines of the wires, in the order of the document. */
const wireLines = (stage: Konva.Stage) =>
  content(stage)
    .find("Line")
    .filter((l) => typeof l.getAttr("hitStrokeWidth") === "number");

const texts = (stage: Konva.Stage) => stage.find("Text").map((t) => (t as Konva.Text).text());

describe("SchematicCanvas drawing", () => {
  it("draws the components with their names and values", () => {
    editorState().openDocument(fixtureDoc("rc_tran"));
    const { stage } = renderCanvas();
    expect(texts(stage)).toEqual(expect.arrayContaining(["V1", "R1", "1kΩ", "C1", "1uF"]));
    expect(wireLines(stage)).toHaveLength(editorState().doc.wires.length);
  });

  it("writes the values of an operating point, and hides them on demand", () => {
    editorState().openDocument(fixtureDoc("divider_op"));
    act(() => editorState().setSimulation(fixtureResult("divider_op"), netlist.nets));
    const { stage } = renderCanvas();
    const shown = texts(stage);
    expect(shown.some((t) => /\d\s?V$/.test(t))).toBe(true);
    expect(shown.some((t) => /A$/.test(t))).toBe(true);
    expect(stage.find("Arrow").length).toBeGreaterThan(0);
    act(() => editorState().setShowValues(false));
    expect(stage.find("Arrow")).toHaveLength(0);
  });

  it("shows the voltage across a hovered component", () => {
    editorState().openDocument(fixtureDoc("divider_op"));
    act(() => editorState().setSimulation(fixtureResult("divider_op"), netlist.nets));
    const { stage } = renderCanvas();
    const before = stage.find("Arrow").length;
    fire(componentNode(stage, { x: 4, y: -2 }), "mouseenter");
    expect(stage.find("Arrow").length).toBeGreaterThan(before);
    fire(componentNode(stage, { x: 4, y: -2 }), "mouseleave");
    expect(stage.find("Arrow")).toHaveLength(before);
  });

  it("marks what the errors of a simulation point at", () => {
    editorState().openDocument(fixtureDoc("shorted_resistor_op"));
    act(() => editorState().setSimulation(fixtureResult("shorted_resistor_op")));
    const { stage } = renderCanvas();
    const marks = diagnosticMarks(editorState().doc, fixtureResult("shorted_resistor_op"), {});
    const marked = marks.flatMap((m) => m.components);
    expect(marked.length).toBeGreaterThan(0);
    // A rounded frame of the colour of the error under each component pointed at.
    const halos = content(stage)
      .find("Rect")
      .filter((r) => (r as Konva.Rect).cornerRadius() === 4);
    expect(halos).toHaveLength(marked.length);
  });

  it("highlights the node of a hovered wire and the component of a hovered result", () => {
    editorState().openDocument(fixtureDoc("divider_op"));
    const { stage } = renderCanvas();
    const lines = () => content(stage).find("Line").length;
    const before = lines();
    fire(wireLines(stage)[0]!, "mouseenter");
    expect(lines()).toBeGreaterThan(before);
    fire(wireLines(stage)[0]!, "mouseleave");
    expect(lines()).toBe(before);
    act(() => editorState().setReportHighlight({ component: "c2" }));
    expect(content(stage).find("Rect").length).toBeGreaterThan(0);
  });

  it("animates the current of a transient analysis", () => {
    editorState().openDocument(fixtureDoc("rc_tran"));
    act(() => editorState().setSimulation(fixtureResult("rc_tran")));
    const { stage } = renderCanvas();
    const layers = stage.getLayers().length;
    act(() => editorState().setAnimation({ on: true }));
    expect(stage.getLayers().length).toBe(layers + 1);
  });

  it("lights an LED as bright as its current on its own layer", () => {
    const led = dropComponent("led", { x: 2, y: 2 });
    const result = {
      analysis: "op",
      traces: [
        { name: "i(D1)", kind: "current", unit: "A", component_id: led.id, values: [20e-3] },
      ],
    } as SimulationResult;
    act(() => editorState().setSimulation(result));
    const { stage } = renderCanvas();
    const glowLayer = stage.findOne<Konva.Layer>(".led-glow")!;
    expect(glowLayer).toBeDefined();
    expect(glowLayer).not.toBe(content(stage));
    const glow = glowLayer
      .find("Group")
      .filter((g) => !g.listening() && g.x() === 2 * GRID && g.y() === 2 * GRID);
    expect(glow.map((g) => g.opacity())).toContain(1);
    expect(
      content(stage)
        .find("Group")
        .filter((g) => !g.listening() && g.x() === 2 * GRID && g.y() === 2 * GRID),
    ).toHaveLength(0);
  });
});

describe("SchematicCanvas tools", () => {
  it("places a component with the place tool, and shows it under the pointer first", () => {
    const { stage } = renderCanvas();
    act(() => editorState().startPlacing("resistor"));
    fire(stage, "mousemove", 3, 4);
    expect(
      content(stage)
        .find("Group")
        .some((g) => g.opacity() === 0.5),
    ).toBe(true);
    fire(stage, "mousedown", 3, 4);
    expect(editorState().doc.components).toEqual([
      expect.objectContaining({ type: "resistor", position: { x: 3, y: 4 } }),
    ]);
    fire(stage, "mouseleave");
  });

  it("draws a wire with the wire tool", () => {
    const { stage } = renderCanvas();
    act(() => editorState().startWiring());
    fire(stage, "mousedown", 0, 0);
    fire(stage, "mousemove", 4, 0);
    expect(editorState().draft).not.toBeNull();
  });

  it("writes a text with the text tool", () => {
    const { stage } = renderCanvas();
    act(() => editorState().startText());
    fire(stage, "mousemove", 2, 2);
    expect(texts(stage)).toContain("Texte");
    fire(stage, "mousedown", 2, 2);
    expect(editorState().doc.texts).toEqual([
      expect.objectContaining({ position: { x: 2, y: 2 } }),
    ]);
  });

  it("pastes a copy where the pointer is", () => {
    dropComponent("resistor", { x: 0, y: 0 });
    const { stage } = renderCanvas();
    act(() => {
      editorState().copy();
      editorState().paste();
    });
    fire(stage, "mousemove", 10, 10);
    fire(stage, "mousedown", 10, 10);
    expect(editorState().doc.components).toHaveLength(2);
    expect(editorState().tool.kind).toBe("select");
  });

  it("starts a wire from a pin", () => {
    dropComponent("resistor", { x: 0, y: 0 });
    act(() => editorState().select([]));
    const { stage } = renderCanvas();
    // The clickable squares of the pins, after the hit area of the whole symbol.
    const pin = () =>
      componentNode(stage, { x: 0, y: 0 })
        .find("Rect")
        .filter((r) => r.getAttr("fill") === "rgba(0,0,0,0)")
        .at(-1)!;
    fire(pin(), "mouseenter");
    fire(pin(), "mouseleave");
    fire(pin(), "mousedown", 0, 2);
    expect(editorState().tool.kind).toBe("wire");
    expect(editorState().draft).not.toBeNull();
  });

  it("probes a wire and a component with the probe tool", () => {
    editorState().openDocument(fixtureDoc("divider_op"));
    act(() => {
      editorState().setSimulation(fixtureResult("divider_op"), netlist.nets);
      editorState().startProbe();
    });
    const { stage, container } = renderCanvas();
    expect((container.firstElementChild as HTMLElement).style.cursor).toMatch(/url/);
    fire(stage, "mousedown", 20, 20);
    expect(editorState().probes).toEqual([]);
    fire(componentNode(stage, { x: 4, y: -2 }), "mousedown", 4, -2);
    expect(editorState().probes.map((p) => p.trace)).toEqual(["i(R1)"]);
    fire(wireLines(stage)[0]!, "mousedown");
    expect(editorState().probes).toHaveLength(2);
    expect(editorState().probes[1]!.trace).toMatch(/^v\(/);
  });

  it("says near the pointer what the probe would measure, before the click (#522)", () => {
    editorState().openDocument(fixtureDoc("rc_tran"));
    act(() => editorState().setSimulation(fixtureResult("rc_tran"), rcNetlist.nets));
    const { stage } = renderCanvas();
    const wire = (id: string) =>
      wireLines(stage)[editorState().doc.wires.findIndex((w) => w.id === id)]!;
    // Nothing with the select tool.
    fire(stage, "mousemove", 8, -2);
    fire(wire("w6"), "mouseenter");
    expect(texts(stage)).not.toContain("Tension du nœud out — v(out)");
    fire(wire("w6"), "mouseleave");

    act(() => editorState().startProbe());
    fire(stage, "mousemove", 8, -2);
    const lines = () => content(stage).find("Line").length;
    const before = lines();
    fire(wire("w6"), "mouseenter");
    expect(texts(stage)).toContain("Tension du nœud out — v(out)");
    expect(lines()).toBeGreaterThan(before); // its node is highlighted
    // The click does what the bubble said; the bubble now offers to remove it.
    fire(wire("w6"), "mousedown");
    expect(editorState().probes.map(probeName)).toEqual(["v(out)"]);
    expect(texts(stage)).toContain("Retirer v(out)");
    fire(wire("w6"), "mouseleave");
    expect(texts(stage).some((t) => t.startsWith("Retirer"))).toBe(false);

    fire(componentNode(stage, { x: 4, y: -2 }), "mouseenter");
    expect(texts(stage)).toContain("Courant dans R1 — i(R1)");
    fire(componentNode(stage, { x: 4, y: -2 }), "mouseleave");
    expect(texts(stage).some((t) => t.startsWith("Courant"))).toBe(false);
  });

  it("probes the node of a junction dot (#523)", () => {
    // Node "out" drawn through a junction j1, with a third wire so that its dot is drawn.
    const doc = fixtureDoc("rc_tran");
    doc.junctions = [{ id: "j1", position: { x: 12, y: -8 } }];
    doc.wires = [
      ...doc.wires.map((w) =>
        w.id === "w2"
          ? { ...w, to: { junction: "j1" } }
          : w.id === "w6"
            ? { ...w, from: { junction: "j1" } }
            : w,
      ),
      { id: "w7", from: { junction: "j1" }, to: { comp: "c3", pin: "1" }, points: [] },
    ];
    // Set as is: opening it would tidy this made-up layout and drop the junction.
    useEditorStore.setState({ doc });
    act(() => {
      editorState().setSimulation(fixtureResult("rc_tran"), rcNetlist.nets);
      editorState().startProbe();
    });
    const { stage } = renderCanvas();
    const dot = stage.find("Circle").find((c) => c.isListening())!;
    fire(dot, "mousedown");
    expect(editorState().probes.map(probeName)).toEqual(["v(out)"]);
  });

  it("previews a junction dot as it is clicked, by the junction (#522)", () => {
    // Simulated without the junction, then w2 cut at j1 (it keeps its id) by a new wire w7.
    editorState().openDocument(fixtureDoc("rc_tran"));
    act(() => editorState().setSimulation(fixtureResult("rc_tran"), rcNetlist.nets));
    const doc = structuredClone(editorState().doc);
    doc.junctions = [{ id: "j1", position: { x: 12, y: -8 } }];
    doc.wires = [
      ...doc.wires.map((w) =>
        w.id === "w2"
          ? { ...w, to: { junction: "j1" } }
          : w.id === "w6"
            ? { ...w, from: { junction: "j1" } }
            : w,
      ),
      { id: "w7", from: { junction: "j1" }, to: { comp: "c3", pin: "1" }, points: [] },
    ];
    act(() => {
      useEditorStore.setState({ doc });
      editorState().startProbe();
    });
    const { stage } = renderCanvas();
    fire(stage, "mousemove", 12, -8);
    const dot = stage.find("Circle").find((c) => c.isListening())!;
    fire(dot, "mouseenter");
    // Not "Tension du nœud out" through w2: the junction is not in the simulated document.
    expect(texts(stage)).toContain(t("store.probe.newItem"));
    fire(dot, "mousedown");
    expect(editorState().probes).toEqual([]);
    expect(editorState().notice).toBe(t("store.probe.newItem"));
  });

  it("highlights nothing where the probe would measure nothing (#522)", () => {
    editorState().openDocument(fixtureDoc("rc_tran"));
    act(() => editorState().startProbe());
    const { stage } = renderCanvas();
    const shapes = () => content(stage).find("Line").length + content(stage).find("Rect").length;
    fire(stage, "mousemove", 4, -2);
    const before = shapes();
    // No simulation yet: the bubble says so, R1 is not highlighted.
    fire(componentNode(stage, { x: 4, y: -2 }), "mouseenter");
    expect(texts(stage)).toContain(t("store.probe.noSimulation"));
    expect(shapes()).toBe(before);
    fire(componentNode(stage, { x: 4, y: -2 }), "mouseleave");

    // A wire of the ground: nothing to measure, its node is not highlighted.
    act(() => editorState().setSimulation(fixtureResult("rc_tran"), rcNetlist.nets));
    const wire = wireLines(stage)[editorState().doc.wires.findIndex((w) => w.id === "w3")]!;
    const lines = content(stage).find("Line").length;
    fire(wire, "mouseenter");
    expect(texts(stage)).toContain(t("store.probe.ground"));
    expect(content(stage).find("Line")).toHaveLength(lines);
  });

  it("probes the voltage of the node of a label (#524)", () => {
    editorState().openDocument(fixtureDoc("rc_tran"));
    act(() => {
      editorState().setSimulation(fixtureResult("rc_tran"), rcNetlist.nets);
      editorState().startProbe();
    });
    const { stage } = renderCanvas();
    // c7, the label "out".
    fire(componentNode(stage, { x: 9, y: -2 }), "mousedown", 9, -2);
    expect(editorState().probes.map(probeName)).toEqual(["v(out)"]);
    expect(texts(stage)).toContain("v(out)");
  });

  it("probes a difference with Ctrl + two clicks, and marks it on the schematic (#167)", () => {
    editorState().openDocument(fixtureDoc("rc_tran"));
    act(() => {
      editorState().setSimulation(fixtureResult("rc_tran"), rcNetlist.nets);
      editorState().startProbe();
    });
    const { stage } = renderCanvas();
    const wire = (id: string) =>
      wireLines(stage)[editorState().doc.wires.findIndex((w) => w.id === id)]!;
    fire(wire("w1"), "mousedown", 0, 0, { ctrlKey: true });
    expect(editorState().probes).toEqual([]);
    expect(texts(stage)).toContain("+ v(in)");
    fire(wire("w2"), "mousedown", 0, 0, { ctrlKey: true });
    expect(editorState().probes.map(probeName)).toEqual(["v(in) - v(out)"]);
    expect(texts(stage)).toEqual(expect.arrayContaining(["+ v(in) - v(out)", "− v(in) - v(out)"]));
    // The marks take the colour of the difference curve in the results panel.
    const curveColor = colorForTrace(
      fixtureResult("rc_tran"),
      editorState().probes,
      "v(in) - v(out)",
    );
    const markFills = stage
      .find("Text")
      .filter((t) => (t as Konva.Text).text().endsWith("v(in) - v(out)"))
      .map((t) => (t as Konva.Text).fill());
    expect(markFills).toEqual([curveColor, curveColor]);
    // A plain click on either point removes the difference, and its marks.
    fire(wire("w6"), "mousedown");
    expect(editorState().probes).toEqual([]);
    expect(texts(stage).some((t) => t.includes("v(out)"))).toBe(false);
  });

  it("probes component power with Alt + click, previews it, and switches cursor (#535)", () => {
    editorState().openDocument(fixtureDoc("rc_tran"));
    act(() => {
      editorState().setSimulation(fixtureResult("rc_tran"), rcNetlist.nets);
      editorState().startProbe();
    });
    const { stage, container } = renderCanvas();
    const area = container.firstElementChild as HTMLElement;
    const defaultCursor = area.style.cursor;
    const r1 = componentNode(stage, { x: 4, y: -2 });
    const wire = (id: string) =>
      wireLines(stage)[editorState().doc.wires.findIndex((w) => w.id === id)]!;

    // Holding Alt switches to the thermometer cursor and previews power on a component.
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Alt", altKey: true, bubbles: true }),
      );
    });
    expect(area.style.cursor).not.toBe(defaultCursor);
    fire(stage, "mousemove", 4, -2);
    fire(r1, "mouseenter");
    expect(texts(stage)).toContain("Alt + clic : puissance dans R1 — p(R1)");

    // Alt + click adds p(R1) and draws its diamond mark; preview now offers to remove it.
    fire(r1, "mousedown", 4, -2, { altKey: true });
    expect(editorState().probes.map(probeName)).toEqual(["p(R1)"]);
    expect(texts(stage)).toContain("p(R1)");
    expect(texts(stage)).toContain("Alt + clic : retirer p(R1)");

    // Alt + click on a wire sets the status-bar notice.
    fire(wire("w1"), "mousedown", 0, 0, { altKey: true });
    expect(editorState().notice).toBe(t("store.probe.powerComponent"));

    // Alt + click on R1 again removes p(R1); releasing Alt restores the probe cursor.
    fire(r1, "mousedown", 4, -2, { altKey: true });
    expect(editorState().probes).toEqual([]);
    expect(editorState().notice).toBeNull();
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keyup", { key: "Alt", altKey: false, bubbles: true }),
      );
    });
    expect(area.style.cursor).toBe(defaultCursor);
  });

  it("drops a component dragged from the palette", () => {
    const { container } = renderCanvas();
    const area = container.firstElementChild as HTMLElement;
    const dataTransfer = {
      types: [DRAG_TYPE],
      getData: (type: string) => (type === DRAG_TYPE ? "capacitor" : ""),
      dropEffect: "none",
    };
    fireEvent.dragOver(area, { dataTransfer });
    expect(dataTransfer.dropEffect).toBe("copy");
    // jsdom gives no position to a drag event: set it by hand.
    const drop = createEvent.drop(area, { dataTransfer });
    Object.defineProperties(drop, { clientX: { value: 5 * GRID }, clientY: { value: GRID } });
    fireEvent(area, drop);
    expect(editorState().doc.components).toEqual([
      expect.objectContaining({ type: "capacitor", position: { x: 5, y: 1 } }),
    ]);
    // Another drag (a file, a text) is not a component.
    fireEvent.drop(area, { dataTransfer: { types: [], getData: () => "" } });
    expect(editorState().doc.components).toHaveLength(1);
  });
});

describe("SchematicCanvas selection", () => {
  it("selects a component on press, and Shift toggles it", () => {
    const a = dropComponent("resistor", { x: 0, y: 0 });
    const b = dropComponent("resistor", { x: 6, y: 0 });
    const { stage } = renderCanvas();
    fire(componentNode(stage, a.position), "mousedown");
    expect(editorState().selection).toEqual([a.id]);
    fire(componentNode(stage, b.position), "mousedown", 0, 0, { shiftKey: true });
    expect(editorState().selection).toEqual([a.id, b.id]);
    fire(componentNode(stage, b.position), "mousedown", 0, 0, { shiftKey: true });
    expect(editorState().selection).toEqual([a.id]);
  });

  it("clears the selection on a click in the void", () => {
    dropComponent("resistor", { x: 0, y: 0 });
    const { stage } = renderCanvas();
    fire(stage, "mousedown", 20, 20);
    windowMouse("mouseup", 20, 20);
    expect(editorState().selection).toEqual([]);
  });

  it("selects what a rectangle drawn in the void holds", () => {
    const a = dropComponent("resistor", { x: 0, y: 0 });
    dropComponent("resistor", { x: 20, y: 0 });
    act(() => editorState().select([]));
    const { stage } = renderCanvas();
    fire(stage, "mousedown", -3, -4);
    windowMouse("mousemove", 3, 4);
    expect(
      content(stage)
        .find("Rect")
        .some((r) => r.width() === 6 * GRID),
    ).toBe(true);
    windowMouse("mouseup", 3, 4);
    expect(editorState().selection).toEqual([a.id]);
  });

  describe("direction of the selection rectangle (#446)", () => {
    /** A resistor at the origin, a rectangle that only cuts through it. */
    function drag(from: [number, number], to: [number, number], init?: MouseEventInit) {
      const a = dropComponent("resistor", { x: 0, y: 0 });
      act(() => editorState().select([]));
      const { stage } = renderCanvas();
      fire(stage, "mousedown", from[0], from[1], init);
      windowMouse("mousemove", to[0], to[1]);
      const rects = content(stage).find<Konva.Rect>("Rect");
      windowMouse("mouseup", to[0], to[1]);
      return { a, rects };
    }

    it("downwards takes only what is entirely inside, without Shift", () => {
      const { a } = drag([-3, -1], [3, 1]);
      expect(editorState().selection).not.toContain(a.id);
      const { a: b } = drag([-3, -4], [3, 4]);
      expect(editorState().selection).toContain(b.id);
    });

    it("upwards takes everything that touches it, and is drawn dashed in another colour", () => {
      const { a, rects } = drag([-3, 1], [3, -1]);
      expect(editorState().selection).toEqual([a.id]);
      expect(rects.some((r) => (r.dash() ?? []).length > 0)).toBe(true);
    });

    it("is drawn solid when going down", () => {
      const { rects } = drag([-3, -1], [3, 1]);
      expect(rects.some((r) => r.width() === 6 * GRID && (r.dash() ?? []).length === 0)).toBe(true);
    });

    it("with Shift adds what it picks, or removes it if it was selected", () => {
      const a = dropComponent("resistor", { x: 0, y: 0 });
      const b = dropComponent("resistor", { x: 20, y: 0 });
      act(() => editorState().select([b.id]));
      const { stage } = renderCanvas();
      fire(stage, "mousedown", -3, 1, { shiftKey: true });
      windowMouse("mousemove", 3, -1);
      windowMouse("mouseup", 3, -1);
      expect(editorState().selection).toEqual([b.id, a.id]);
      fire(stage, "mousedown", -3, 1, { shiftKey: true });
      windowMouse("mousemove", 3, -1);
      windowMouse("mouseup", 3, -1);
      expect(editorState().selection).toEqual([b.id]);
    });
  });

  it("drops the rectangle on Escape", () => {
    const a = dropComponent("resistor", { x: 0, y: 0 });
    const { stage } = renderCanvas();
    fire(stage, "mousedown", -3, -4, { shiftKey: true });
    windowMouse("mousemove", 3, 4);
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    windowMouse("mouseup", 3, 4);
    expect(editorState().selection).toEqual([a.id]);
  });

  it("selects a part of a wire on press, the whole wire on double-click", () => {
    editorState().openDocument(fixtureDoc("divider_op"));
    const { stage } = renderCanvas();
    const wire = editorState().doc.wires[2]!;
    const line = wireLines(stage)[2]!;
    // Wire w3 goes from V1 (pin -) down to the ground below.
    fire(line, "mousedown", 0, 5);
    windowMouse("mouseup", 0, 5);
    expect(editorState().wirePart?.wire).toBe(wire.id);
    fire(line, "dblclick", 0, 5);
    expect(editorState().selection).toEqual([wire.id]);
    fire(line, "mousedown", 0, 5, { shiftKey: true });
    expect(editorState().selection).toEqual([]);
  });

  it("moves a dragged component with the selection", () => {
    const a = dropComponent("resistor", { x: 0, y: 0 });
    const { stage } = renderCanvas();
    const node = componentNode(stage, a.position);
    node.position({ x: 2 * GRID + 3, y: 4 * GRID });
    fire(node, "dragmove");
    expect(node.x()).toBe(2 * GRID);
    node.position({ x: 2 * GRID, y: 4 * GRID });
    fire(node, "dragend");
    expect(editorState().doc.components[0]!.position).toEqual({ x: 2, y: 4 });
  });

  it("toggles a switch on click, and not after a drag", () => {
    const sw = dropComponent("switch", { x: 0, y: 0 });
    act(() => editorState().select([]));
    const state = () => editorState().doc.components[0]!.params.state;
    const before = state();
    const { stage } = renderCanvas();
    fire(componentNode(stage, sw.position), "mousedown");
    windowMouse("mouseup", 0, 0);
    expect(state()).not.toBe(before);
    expect(editorState().selection).toEqual([]);
    // Dragged: it is moved, not worked.
    const node = componentNode(stage, sw.position);
    fire(node, "mousedown");
    node.position({ x: 4 * GRID, y: 0 });
    fire(node, "dragmove");
    windowMouse("mouseup", 4, 0);
    expect(state()).not.toBe(before);
  });

  it("closes a push button while it is held, ignores non-left mouseup, and cleans up on unmount", () => {
    const button = dropComponent("push_button", { x: 0, y: 0 });
    const { stage, unmount } = renderCanvas();
    fire(componentNode(stage, button.position), "mousedown");
    expect(editorState().pressedButton).toBe(button.id);
    // Right-button release must not release the left-held push button.
    windowMouse("mouseup", 0, 0, { button: 2 });
    expect(editorState().pressedButton).toBe(button.id);
    windowMouse("mouseup", 0, 0);
    expect(editorState().pressedButton).toBeNull();

    // Unmounting while held resets pressedButton and removes the window listener.
    fire(componentNode(stage, button.position), "mousedown");
    expect(editorState().pressedButton).toBe(button.id);
    unmount();
    expect(editorState().pressedButton).toBeNull();
  });

  it("shows free texts in pasteGhost moving with the pointer", () => {
    editorState().startText();
    editorState().placeText({ x: 0, y: 0 });
    editorState().setTextContent(editorState().doc.texts[0]!.id, "Mon texte");
    editorState().selectAll();
    editorState().copy();
    editorState().paste();

    const { stage } = renderCanvas();
    fire(stage, "mousemove", 12, 8);
    const ghostTexts = content(stage)
      .find<Konva.Text>("Text")
      .filter((node) => node.text() === "Mon texte");
    expect(ghostTexts.length).toBeGreaterThanOrEqual(2);
    // One is the original at (0, 0), the ghost moved to near (12, 8).
    const xs = ghostTexts.map((node) => node.getParent()!.getParent()!.x());
    expect(xs.some((x) => x > 0)).toBe(true);
  });

  it("updates non-DC source captions when the interface language changes", () => {
    const v = dropComponent("voltage_source", { x: 0, y: 0 });
    act(() => editorState().setParam(v.id, "waveform", "pulse"));
    const { stage } = renderCanvas();
    expect(texts(stage)).toContain("Impulsion");

    act(() => useLocaleStore.getState().setLocale("en"));
    expect(texts(stage)).toContain("Pulse");
    act(() => useLocaleStore.getState().setLocale("fr"));
  });

  it("exposes an accessible region role and label on the Konva container", () => {
    renderCanvas();
    expect(screen.getByRole("region", { name: "Éditeur de schéma" })).toBeInTheDocument();
    expect(screen.getByText("100 %")).toBeInTheDocument();
  });
});

describe("SchematicCanvas menus and dialogs", () => {
  it("opens the menu of a component on a right click", () => {
    const a = dropComponent("resistor", { x: 0, y: 0 });
    act(() => editorState().select([]));
    const { stage } = renderCanvas();
    fire(componentNode(stage, a.position), "mousedown", 0, 0, { button: 2 });
    windowMouse("mouseup", 0, 0, { button: 2 });
    expect(editorState().selection).toEqual([a.id]);
    expect(screen.getByRole("menuitem", { name: /^Tourner R$/ })).toBeInTheDocument();
  });

  it("leaves the current tool on a right click", () => {
    const { stage } = renderCanvas();
    act(() => editorState().startPlacing("resistor"));
    fire(stage, "mousedown", 0, 0, { button: 2 });
    windowMouse("mouseup", 0, 0, { button: 2 });
    expect(editorState().tool.kind).toBe("select");
  });

  it("moves the view while the right or middle button is held", () => {
    const { stage } = renderCanvas();
    fire(stage, "mousedown", 0, 0, { button: 2 });
    windowMouse("mousemove", 3, 2, { button: 2 });
    expect(stage.x()).toBe(3 * GRID);
    expect(stage.y()).toBe(2 * GRID);
    windowMouse("mouseup", 3, 2, { button: 2 });
    fire(stage, "mousedown", 0, 0, { button: 1 });
    windowMouse("mousemove", -1, 0, { button: 1 });
    windowMouse("mouseup", -1, 0, { button: 1 });
    expect(stage.x()).toBe(2 * GRID);
  });

  it("edits the value of a component on double-click", () => {
    const a = dropComponent("resistor", { x: 0, y: 0 });
    const { stage } = renderCanvas();
    fire(componentNode(stage, a.position), "dblclick");
    expect(screen.getByRole("dialog", { name: "Valeur de R1" })).toBeInTheDocument();
  });
});

describe("SchematicCanvas view", () => {
  it("zooms with the wheel around the pointer", () => {
    const { stage } = renderCanvas();
    const evt = new WheelEvent("wheel", { deltaY: -100, cancelable: true, ...at(2, 2) });
    stage.setPointersPositions(evt);
    act(() => {
      stage.fire("wheel", { evt }, true);
    });
    expect(stage.scaleX()).toBeGreaterThan(1);
    expect(evt.defaultPrevented).toBe(true);
  });

  describe("hit canvas while the view moves (#500)", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    /** Renders the canvas, lets its first view settle, then zooms once with the wheel. */
    function zoomedCanvas() {
      const view = renderCanvas();
      act(() => vi.advanceTimersByTime(HIT_PAUSE_MS));
      expect(content(view.stage).listening()).toBe(true);
      const evt = new WheelEvent("wheel", { deltaY: -100, cancelable: true, ...at(2, 2) });
      view.stage.setPointersPositions(evt);
      act(() => {
        view.stage.fire("wheel", { evt }, true);
      });
      return view;
    }

    it("stops drawing it while zooming, and draws it again once the view rests", () => {
      const { stage } = zoomedCanvas();
      expect(content(stage).listening()).toBe(false);
      act(() => vi.advanceTimersByTime(HIT_PAUSE_MS - 1));
      expect(content(stage).listening()).toBe(false);
      // The next redraw of the layer draws the hit canvas again.
      const batchDraw = vi.spyOn(content(stage), "batchDraw");
      act(() => vi.advanceTimersByTime(1));
      expect(content(stage).listening()).toBe(true);
      expect(batchDraw).toHaveBeenCalled();
    });

    it("draws it again at once when a button is pressed", () => {
      const { stage, container } = zoomedCanvas();
      const drawHit = vi.spyOn(content(stage), "drawHit");
      fireEvent.mouseDown(container.querySelector("canvas")!, at(2, 2));
      expect(content(stage).listening()).toBe(true);
      expect(drawHit).toHaveBeenCalled();
      // The timer has nothing left to do.
      act(() => vi.advanceTimersByTime(HIT_PAUSE_MS));
      expect(content(stage).listening()).toBe(true);
    });

    it("stops drawing it while the view is moved with the middle button", () => {
      const { stage } = renderCanvas();
      act(() => vi.advanceTimersByTime(HIT_PAUSE_MS));
      fire(stage, "mousedown", 2, 2, { button: 1 });
      windowMouse("mousemove", 4, 3, { button: 1 });
      expect(content(stage).listening()).toBe(false);
      windowMouse("mouseup", 4, 3, { button: 1 });
      act(() => vi.advanceTimersByTime(HIT_PAUSE_MS));
      expect(content(stage).listening()).toBe(true);
    });
  });

  it("zooms and fits with the view commands and the F key", () => {
    dropComponent("resistor", { x: 0, y: 0 });
    const { stage } = renderCanvas();
    act(() => zoomIn());
    expect(stage.scaleX()).toBeGreaterThan(1);
    act(() => zoomOut());
    expect(stage.scaleX()).toBeCloseTo(1);
    act(() => fitView());
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "f", bubbles: true }));
    });
    expect(Number.isFinite(stage.scaleX())).toBe(true);
  });

  /** Runs the image export, the next frame being drawn at once. */
  async function exported(options: Parameters<typeof exportImage>[0]) {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
    let image: Blob | null | undefined;
    act(() => {
      void exportImage(options).then((b) => (image = b));
    });
    await vi.waitFor(() => expect(image).not.toBeUndefined());
    return image;
  }

  it("exports the circuit as an SVG or a PNG image", async () => {
    dropComponent("resistor", { x: 0, y: 0 });
    renderCanvas();
    const svg = await exported({ transparent: false, format: "svg" });
    expect(svg?.type).toBe("image/svg+xml");
    expect(await svg?.text()).toMatch(/<svg[^>]*>.*R1/s);
    const png = await exported({ transparent: true, format: "png" });
    expect(png?.type).toBe("image/png");
  });

  it("exports nothing for an empty schematic", async () => {
    renderCanvas();
    expect(await exported({ transparent: false })).toBeNull();
  });

  it("resolves a superseded concurrent exportImage promise with null", async () => {
    dropComponent("resistor", { x: 0, y: 0 });
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    renderCanvas();
    let first!: Promise<Blob | null>;
    let second!: Promise<Blob | null>;
    act(() => {
      first = exportImage({ transparent: false, format: "svg" });
    });
    act(() => {
      second = exportImage({ transparent: true, format: "svg" });
    });

    await expect(first).resolves.toBeNull();
    act(() => {
      frames.at(-1)?.(0);
    });
    const secondBlob = await second;
    expect(secondBlob?.type).toBe("image/svg+xml");
  });

  it("includes lit LED glow in both SVG and PNG exports", async () => {
    const led = dropComponent("led", { x: 2, y: 2 });
    const result = {
      analysis: "op",
      traces: [
        { name: "i(D1)", kind: "current", unit: "A", component_id: led.id, values: [20e-3] },
      ],
      errors: [],
    } as SimulationResult;
    act(() => editorState().setSimulation(result));
    const { stage } = renderCanvas();

    const svg = await exported({ transparent: false, format: "svg" });
    const svgText = await svg?.text();
    expect(svgText).toContain(ledColor(led.params));
    expect(svgText).toContain("<circle");
    expect(svgText).toContain("<polygon");

    const glowLayer = stage.findOne<Konva.Layer>(".led-glow")!;
    const glowToCanvas = vi.spyOn(glowLayer, "toCanvas");
    const png = await exported({ transparent: true, format: "png" });
    expect(png?.type).toBe("image/png");
    expect(glowToCanvas).toHaveBeenCalledTimes(1);
  });
});
