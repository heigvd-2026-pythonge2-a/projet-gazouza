// Turning (R) and flipping (M) several items at once (#782): the group turns as one block, so the
// circuit stays the same.
import { beforeEach, describe, expect, it } from "vitest";
import { addComponent, addWire, emptyDoc, turnItems, wirePath, type EditorDoc } from "./document";
import { useEditorStore } from "./editorStore";
import { circuitNodes, joinsNodes } from "./nodes";
import { setLibrary } from "./library";
import { fixtureDoc, fixtureLibrary, fixtureNames } from "./testFixtures";

const store = () => useEditorStore.getState();

/** The nodes of a document, as sorted lists of pins: the same circuit gives the same value. */
const nodesOf = (doc: EditorDoc) =>
  circuitNodes(doc)
    .map((n) => n.pins.map((p) => `${p.comp}.${p.pin}`).sort())
    .filter((pins) => pins.length > 0)
    .sort((a, b) => a.join().localeCompare(b.join()));

const places = (doc: EditorDoc) => ({
  components: doc.components.map((c) => [c.id, c.position, c.rotation, c.mirror]),
  junctions: doc.junctions.map((j) => [j.id, j.position]),
  wires: doc.wires.map((w) => [w.id, wirePath(doc, w)]),
});

const resistor = (doc: EditorDoc, x: number, y: number) =>
  addComponent(doc, { type: "resistor", position: { x, y }, rotation: 0, mirror: false }).doc;

const wire = (doc: EditorDoc, ...path: [number, number][]) =>
  addWire(
    doc,
    path.map(([x, y]) => ({ x, y })),
  )!.doc;

beforeEach(() => {
  setLibrary(fixtureLibrary());
  store().newDocument();
});

describe("turning several items (#782)", () => {
  it.each(fixtureNames())("keeps the nodes of %s when everything is turned or flipped", (name) => {
    for (const turn of ["rotate", "mirror"] as const) {
      store().openDocument(fixtureDoc(name));
      const before = nodesOf(store().doc);
      store().selectAll();
      store()[turn]();
      expect(nodesOf(store().doc)).toEqual(before);
      expect(store().notice).toBeNull();
    }
  });

  it.each(fixtureNames())("brings %s back after four quarter turns or two flips", (name) => {
    store().openDocument(fixtureDoc(name));
    const before = places(store().doc);
    const everything = () => new Set(store().selection);
    store().selectAll();
    for (const [turn, times] of [
      ["rotate", 4],
      ["mirror", 2],
    ] as const) {
      let doc = store().doc;
      for (let i = 0; i < times; i++) doc = turnItems(doc, everything(), turn);
      expect(places(doc)).toEqual(before);
    }
  });

  it("stays on the grid whatever the size of the group", () => {
    for (const [x, y] of [
      [3, 2],
      [2, 3],
      [5, 5],
      [4, 0],
    ] as const) {
      const doc = resistor(resistor(emptyDoc(), 0, 0), x, y);
      const ids = new Set(doc.components.map((c) => c.id));
      let turned = doc;
      for (let i = 0; i < 4; i++) {
        turned = turnItems(turned, ids, "rotate");
        for (const c of turned.components) {
          expect(Number.isInteger(c.position.x) && Number.isInteger(c.position.y)).toBe(true);
        }
      }
      expect(turned.components).toEqual(doc.components);
    }
  });

  it("turns the junction between components picked one by one, without selecting it", () => {
    // Three resistors whose pins 1 (at the top) meet at one junction.
    let doc = resistor(resistor(resistor(emptyDoc(), 0, 0), 6, 0), 12, 0);
    const top = -2;
    doc = wire(doc, [0, top], [0, -5], [12, -5], [12, top]);
    doc = wire(doc, [6, top], [6, -5]);
    store().openDocument(doc);
    expect(store().doc.junctions).toHaveLength(1);
    const before = nodesOf(store().doc);
    store().select(store().doc.components.map((c) => c.id));
    store().rotate();
    expect(nodesOf(store().doc)).toEqual(before);
    // The group is rigid: the junction is as far from the first resistor as before.
    const [c] = store().doc.components;
    const [j] = store().doc.junctions;
    const far = { x: j!.position.x - c!.position.x, y: j!.position.y - c!.position.y };
    expect(far).toEqual({ x: 5, y: 6 });
  });

  it("keeps the wires going out of the group attached", () => {
    let doc = resistor(resistor(resistor(emptyDoc(), 0, 0), 4, 0), 20, 0);
    doc = wire(doc, [0, 2], [4, 2]);
    doc = wire(doc, [4, -2], [20, -2]);
    store().openDocument(doc);
    const before = nodesOf(store().doc);
    const [a, b, out] = store().doc.components;
    store().select([a!.id, b!.id]);
    store().rotate();
    expect(nodesOf(store().doc)).toEqual(before);
    expect(store().doc.components[2]).toEqual(out);
    for (const w of store().doc.wires) {
      wirePath(store().doc, w).forEach((p, i, path) => {
        const next = path[i + 1];
        if (next) expect(p.x === next.x || p.y === next.y).toBe(true);
      });
    }
  });

  it("does nothing when only wires are selected", () => {
    let doc = resistor(resistor(emptyDoc(), 0, 0), 4, 0);
    doc = wire(doc, [0, 2], [4, 2]);
    doc = wire(doc, [0, -2], [4, -2]);
    store().openDocument(doc);
    const before = store().doc;
    store().select(before.wires.map((w) => w.id));
    store().rotate();
    store().mirror();
    expect(store().doc).toBe(before);
  });
});

describe("message when a turn joins two nodes (#782)", () => {
  it("says so, and Ctrl+Z brings the circuit back", () => {
    // R1 lies on its side once turned: its pin 1 lands on the wire's free end of R2.
    let doc = resistor(resistor(emptyDoc(), 0, 0), 8, 0);
    doc = wire(doc, [0, -2], [0, -4]);
    doc = wire(doc, [8, -2], [2, -2], [2, 0]);
    store().openDocument(doc);
    const before = store().doc;
    store().select([before.components[0]!.id]);
    store().rotate();
    expect(joinsNodes(before, store().doc)).toBe(true);
    expect(store().notice).toMatch(/nœuds séparés/);
    store().undo();
    expect(nodesOf(store().doc)).toEqual(nodesOf(before));
  });

  it("says nothing when a turn joins a pin that was connected to nothing", () => {
    let doc = resistor(resistor(emptyDoc(), 0, 0), 8, 0);
    doc = wire(doc, [8, -2], [2, -2], [2, 0]);
    store().openDocument(doc);
    store().select([store().doc.components[0]!.id]);
    store().rotate();
    expect(store().notice).toBeNull();
  });

  it("does not count grounds, or labels of the same name, as separate nodes", () => {
    const ground = (d: EditorDoc, x: number) =>
      addComponent(d, { type: "ground", position: { x, y: 0 }, rotation: 0, mirror: false }).doc;
    const before = ground(ground(emptyDoc(), 0), 4);
    const joined = wire(before, [0, 0], [4, 0]);
    expect(joinsNodes(before, joined)).toBe(false);
  });
});
