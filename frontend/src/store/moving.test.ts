// Moving components: wires that follow (or not), direct pin-to-pin connections, pins landing on
// wires, and wires re-routed around the components (#88, #89, #91, #124, #125).

import { beforeEach, describe, expect, it } from "vitest";

import {
  addComponent,
  addWire,
  connectPinsOnWires,
  emptyDoc,
  moveItems,
  pinPosition,
  unconnectedPins,
  wirePath,
  type EditorDoc,
  type GridPoint,
  type WireEnd,
} from "./document";
import { useEditorStore } from "./editorStore";
import { pathBlocked, routeAround } from "./routing";

const p = (x: number, y: number): GridPoint => ({ x, y });
const store = () => useEditorStore.getState();

beforeEach(() => {
  useEditorStore.setState(useEditorStore.getInitialState(), true);
});

/** Adds a component, returns the doc and its id. */
function put(doc: EditorDoc, type: string, position: GridPoint, rotation: 0 | 90 = 0) {
  return addComponent(doc, { type, position, rotation, mirror: false });
}

/** True if every segment of the path is horizontal or vertical. */
const orthogonal = (path: readonly GridPoint[]) =>
  path.every((q, i) => i === 0 || q.x === path[i - 1]!.x || q.y === path[i - 1]!.y);

describe("leaving a pin (#88)", () => {
  it("starts horizontally from the pin of a vertical source, as from a resistor", () => {
    for (const type of ["voltage_source", "current_source", "resistor"]) {
      const doc = put(emptyDoc(), type, p(0, 0)).doc;
      expect(routeAround(doc, p(0, 2), p(5, 2)), type).toEqual([p(5, 2)]);
      expect(routeAround(doc, p(0, -2), p(-5, -2)), type).toEqual([p(-5, -2)]);
    }
  });
});

describe("direct pin-to-pin connections (#124)", () => {
  /** Two vertical resistors, the second one's pin 1 on the first one's pin 2 at (0,2). */
  function stacked() {
    const a = put(emptyDoc(), "resistor", p(0, 0));
    const b = put(a.doc, "resistor", p(0, 4));
    return { doc: b.doc, a: a.id, b: b.id };
  }

  it("adds a wire that follows the moved component", () => {
    const { doc, a, b } = stacked();
    const moved = moveItems(doc, new Set([b]), p(3, 1));
    expect(moved.wires).toHaveLength(1);
    const w = moved.wires[0]!;
    expect(w.from).toEqual({ comp: b, pin: "1" });
    expect(w.to).toEqual({ comp: a, pin: "2" });
    expect(orthogonal(wirePath(moved, w))).toBe(true);
    expect(unconnectedPins(moved).filter((u) => u.position.y === 2)).toEqual([]);
  });

  it("adds nothing when both components move together, or with Ctrl", () => {
    const { doc, a, b } = stacked();
    expect(moveItems(doc, new Set([a, b]), p(3, 0)).wires).toEqual([]);
    expect(moveItems(doc, new Set([b]), p(3, 0), { detach: true }).wires).toEqual([]);
  });

  it("keeps a wire of zero length when the pins touch again, and undoes in one step", () => {
    const { doc, a, b } = stacked();
    store().openDocument(doc);
    // The touching pins are joined by a wire of zero length: the backend only follows wires (#256).
    const opened = store().doc;
    expect(opened.wires).toEqual([
      { id: "w1", from: { comp: a, pin: "2" }, to: { comp: b, pin: "1" }, points: [] },
    ]);
    store().select([b]);
    store().moveSelection(p(3, 0));
    expect(store().doc.wires).toHaveLength(1);
    store().moveSelection(p(-3, 0));
    const [w] = store().doc.wires;
    expect(store().doc.wires).toHaveLength(1);
    expect(wirePath(store().doc, w!)).toEqual([p(0, 2), p(0, 2)]);
    store().undo();
    store().undo();
    expect(store().doc).toBe(opened);
  });
});

describe("pins passed over with the arrow keys (#462)", () => {
  /** Two vertical resistors, apart: the second one's pin 1 at (3,2), the first one's pin 2 at (0,2). */
  function apart() {
    const a = put(emptyDoc(), "resistor", p(0, 0));
    const b = put(a.doc, "resistor", p(3, 4));
    store().openDocument(b.doc);
    store().select([b.id]);
    return { a: a.id, b: b.id };
  }
  const step = (delta: GridPoint, times: number) => {
    for (let i = 0; i < times; i++) store().moveSelection(delta, { merge: true });
  };

  it("does not pull a long wire to a pin only passed over", () => {
    apart();
    step(p(-1, 0), 3); // pin 1 of the second resistor on pin 2 of the first one
    expect(store().doc.wires).toHaveLength(1);
    step(p(0, 1), 2);
    expect(store().doc.wires).toEqual([]);
    step(p(-1, 0), 1);
    expect(store().doc.wires).toEqual([]);
  });

  it("connects the pins where the keys leave them, and keeps a contact made before (#124)", () => {
    const { a, b } = apart();
    step(p(-1, 0), 3);
    expect(store().doc.wires).toEqual([
      { id: "w1", from: { comp: a, pin: "2" }, to: { comp: b, pin: "1" }, points: [] },
    ]);
    // A new sequence of arrow keys: the contact was there when it started, it is kept.
    store().select([a]);
    store().select([b]);
    step(p(0, 1), 2);
    expect(store().doc.wires).toHaveLength(1);
    expect(unconnectedPins(store().doc).filter((u) => u.position.y === 2)).toEqual([]);
  });

  it("still pulls a wire with the mouse from a contact left by the keys", () => {
    apart();
    step(p(-1, 0), 3);
    store().moveSelection(p(0, 2));
    expect(store().doc.wires).toHaveLength(1);
  });
});

describe("moving without the wires (#91)", () => {
  it("leaves the wires in place, with free ends where the pins were", () => {
    let doc = put(emptyDoc(), "resistor", p(0, 0)).doc;
    const c = doc.components[0]!;
    doc = addWire(doc, [pinPosition(c, "2"), p(0, 6)])!.doc;
    const before = wirePath(doc, doc.wires[0]!);
    const moved = moveItems(doc, new Set([c.id]), p(5, 0), { detach: true });
    expect(moved.wires[0]!.from).toEqual(p(0, 2));
    expect(wirePath(moved, moved.wires[0]!)).toEqual(before);
  });

  it("is one undo step from the store", () => {
    let doc = put(emptyDoc(), "resistor", p(0, 0)).doc;
    const c = doc.components[0]!;
    doc = addWire(doc, [pinPosition(c, "2"), p(0, 6)])!.doc;
    store().openDocument(doc);
    store().select([c.id]);
    store().moveSelection(p(5, 0), { detach: true });
    expect(store().doc.wires[0]!.from).toEqual(p(0, 2));
    store().undo();
    expect(store().doc).toBe(doc);
  });
});

describe("pins on wires (#89)", () => {
  it("connects a wire laid over a pin", () => {
    // While drawing, the route goes around the pins: this happens when it falls back on an L,
    // or when a wire segment is dragged onto a pin.
    const doc = put(emptyDoc(), "resistor", p(0, 0)).doc;
    const c = doc.components[0]!;
    const added = addWire(doc, [p(-3, 2), p(3, 2)])!;
    const after = connectPinsOnWires(added.doc, { wires: new Set([added.id]) });
    const ends = after.wires.flatMap((w) => [w.from, w.to]);
    expect(after.wires).toHaveLength(2);
    expect(ends.filter((e) => "comp" in e && e.comp === c.id && e.pin === "2")).toHaveLength(2);
    expect(unconnectedPins(after).map((u) => u.pin)).toEqual(["1"]);
  });

  it("connects a wire segment dragged onto a pin", () => {
    let doc = put(emptyDoc(), "resistor", p(0, 0)).doc;
    doc = addWire(doc, [p(-3, 5), p(3, 5)])!.doc;
    store().openDocument(doc);
    const wire = store().doc.wires[0]!.id;
    store().selectWirePart({ wire, kind: "segment", index: 0 });
    store().moveWirePart(p(0, 2), null);
    expect(store().doc.wires).toHaveLength(2);
    expect(unconnectedPins(store().doc).map((u) => u.pin)).toEqual(["1"]);
  });

  it("connects a pin moved onto a wire", () => {
    let doc = addWire(emptyDoc(), [p(-5, 0), p(5, 0)])!.doc;
    doc = put(doc, "resistor", p(0, 5)).doc;
    const c = doc.components[0]!;
    store().openDocument(doc);
    store().select([c.id]);
    // Pin 1 of the resistor goes from (0,3) to (0,0), on the wire.
    store().moveSelection(p(0, -3));
    expect(store().doc.wires).toHaveLength(2);
    expect(unconnectedPins(store().doc).map((u) => u.pin)).toEqual(["2"]);
  });

  it("attaches a free wire end lying on a pin", () => {
    let doc = put(emptyDoc(), "resistor", p(0, 0)).doc;
    doc = addWire(doc, [p(5, 2), p(1, 2)])!.doc;
    doc = { ...doc, wires: doc.wires.map((w) => ({ ...w, to: p(0, 2) })) };
    const c = doc.components[0]!;
    const after = connectPinsOnWires(doc);
    expect(after.wires[0]!.to).toEqual({ comp: c.id, pin: "2" });
  });

  describe("a component laid on a wire over both pins is inserted in it", () => {
    /** The wire's two pieces each end on a pin, and no wire joins the two pins. */
    function expectInSeries(doc: EditorDoc) {
      const c = doc.components[0]!;
      const onC = (e: WireEnd) => "comp" in e && e.comp === c.id;
      expect(doc.wires).toHaveLength(2);
      expect(doc.wires.filter((w) => onC(w.from) && onC(w.to))).toEqual([]);
      const pins = doc.wires.flatMap((w) => [w.from, w.to]).filter(onC);
      expect(pins.map((e) => ("pin" in e ? e.pin : "")).sort()).toEqual(["1", "2"]);
      expect(unconnectedPins(doc)).toEqual([]);
    }

    it("when placed on it", () => {
      store().openDocument(addWire(emptyDoc(), [p(0, -6), p(0, 6)])!.doc);
      store().startPlacing("resistor");
      store().placeAt(p(0, 0));
      expectInSeries(store().doc);
    });

    it("when moved onto it", () => {
      let doc = addWire(emptyDoc(), [p(0, -6), p(0, 6)])!.doc;
      doc = put(doc, "resistor", p(5, 0)).doc;
      store().openDocument(doc);
      store().select([store().doc.components[0]!.id]);
      store().moveSelection(p(-5, 0));
      expectInSeries(store().doc);
    });

    it("when the wire is dragged onto it", () => {
      let doc = put(emptyDoc(), "resistor", p(0, 0)).doc;
      doc = addWire(doc, [p(5, -6), p(5, 6)])!.doc;
      store().openDocument(doc);
      store().selectWirePart({ wire: store().doc.wires[0]!.id, kind: "segment", index: 0 });
      store().moveWirePart(p(0, 0), null);
      expectInSeries(store().doc);
    });
  });

  it("never shorts a component a wire is attached to", () => {
    let doc = put(emptyDoc(), "resistor", p(0, 0), 90).doc;
    const c = doc.components[0]!;
    // From pin 1 at (2,0), back across the resistor and its pin 2 at (-2,0).
    doc = addWire(doc, [pinPosition(c, "1"), p(-5, 0)])!.doc;
    expect(connectPinsOnWires(doc)).toBe(doc);
  });

  it("stays fast with many pins and wires (#499)", () => {
    // 400 resistors in a chain, as after dropping a large selection: pin 2 of each wired to pin 1
    // of the next, and one free wire laid over pin 1 of the first.
    const n = 400;
    const doc: EditorDoc = { ...emptyDoc(), wires: [] };
    for (let i = 0; i < n; i++) {
      const x = i * 10;
      doc.components.push({
        id: `r${i}`,
        type: "resistor",
        position: p(x, 0),
        rotation: 0,
        mirror: false,
        params: {},
      });
      if (i + 1 < n) {
        doc.wires.push({
          id: `w${i}`,
          from: { comp: `r${i}`, pin: "2" },
          to: { comp: `r${i + 1}`, pin: "1" },
          points: [p(x + 5, 2), p(x + 5, -2)],
        });
      }
    }
    doc.wires.push({ id: "free", from: p(0, -6), to: p(0, -1), points: [] });
    const start = performance.now();
    const after = connectPinsOnWires(doc, { comps: new Set(doc.components.map((c) => c.id)) });
    // About 35 ms here, against some 400 ms before #499; the CI runner with coverage is several
    // times slower, so the bound leaves room for it while still catching the old cost there.
    expect(performance.now() - start).toBeLessThan(1000);
    // Only the end of the chain is left; the free wire was attached to pin 1 of the first.
    expect(unconnectedPins(after).map((u) => `${u.comp}.${u.pin}`)).toEqual(["r399.2"]);
  });
});

describe("re-routing around components (#125)", () => {
  /** V1 and R2 side by side, joined top to top and bottom to bottom by horizontal wires. */
  function sideBySide() {
    const v = put(emptyDoc(), "voltage_source", p(0, 0));
    const r = put(v.doc, "resistor", p(6, 0));
    let doc = addWire(r.doc, [p(0, -2), p(6, -2)])!.doc;
    doc = addWire(doc, [p(0, 2), p(6, 2)])!.doc;
    return { doc, v: v.id, r: r.id };
  }

  it("keeps the wires out of the components when one moves", () => {
    const { doc, v, r } = sideBySide();
    for (const [id, delta] of [
      [r, p(0, -3)],
      [v, p(0, 3)],
    ] as const) {
      const moved = moveItems(doc, new Set([id]), delta);
      for (const w of moved.wires) {
        const path = wirePath(moved, w);
        expect(orthogonal(path), `${id} ${w.id}`).toBe(true);
        expect(pathBlocked(moved, path), `${id} ${w.id}`).toBe(false);
      }
    }
  });

  it("keeps the wires untouched when they stay clear", () => {
    const { doc, r } = sideBySide();
    const moved = moveItems(doc, new Set([r]), p(2, 0));
    expect(moved.wires.map((w) => w.points)).toEqual([[], []]);
  });
});
