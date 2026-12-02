// Wires that run over each other on a length, as LTspice files draw them, become one drawing
// of the shared stretch (#418).

import { describe, expect, it } from "vitest";

import {
  addComponent,
  emptyDoc,
  mergeOverlappingWires,
  pinPosition,
  wirePath,
  type EditorDoc,
  type EditorWire,
  type GridPoint,
  type PlacedComponent,
} from "./document";
import { useEditorStore } from "./editorStore";
import { pinKey, wireGroups } from "./wireGroups";

const p = (x: number, y: number): GridPoint => ({ x, y });

/** A document of wires with free ends, each through the given points. */
function wiresDoc(...paths: [number, number][][]): EditorDoc {
  const wires: EditorWire[] = paths.map((points, i) => {
    const first = points[0] as [number, number];
    const last = points[points.length - 1] as [number, number];
    return {
      id: `w${i + 1}`,
      from: p(...first),
      to: p(...last),
      points: points.slice(1, -1).map(([x, y]) => p(x, y)),
    };
  });
  return { ...emptyDoc(), wires };
}

/** The unit steps drawn by the wires, each with the number of wires that draw it. */
function steps(doc: EditorDoc): Map<string, number> {
  const out = new Map<string, number>();
  for (const w of doc.wires) {
    const path = wirePath(doc, w);
    const mine = new Set<string>();
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i] as GridPoint;
      const b = path[i + 1] as GridPoint;
      const n = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      for (let k = 0; k < n; k++) {
        const x0 = a.x + Math.sign(b.x - a.x) * k;
        const y0 = a.y + Math.sign(b.y - a.y) * k;
        const x1 = x0 + Math.sign(b.x - a.x);
        const y1 = y0 + Math.sign(b.y - a.y);
        mine.add(x0 + y0 <= x1 + y1 ? `${x0},${y0}-${x1},${y1}` : `${x1},${y1}-${x0},${y0}`);
      }
    }
    for (const step of mine) out.set(step, (out.get(step) ?? 0) + 1);
  }
  return out;
}

/** Number of groups of wires that touch, by their end points and junctions. */
function components(doc: EditorDoc): number {
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    const q = parent.get(k) ?? k;
    if (q === k) return k;
    const r = find(q);
    parent.set(k, r);
    return r;
  };
  const key = (q: GridPoint) => `${q.x},${q.y}`;
  for (const w of doc.wires) {
    const path = wirePath(doc, w);
    for (let i = 0; i + 1 < path.length; i++) {
      parent.set(find(key(path[i] as GridPoint)), find(key(path[i + 1] as GridPoint)));
    }
  }
  return new Set([...parent.keys()].map(find)).size;
}

describe("mergeOverlappingWires (#418)", () => {
  it("keeps a stretch shared by two wires once", () => {
    const doc = wiresDoc(
      [
        [0, 0],
        [10, 0],
      ],
      [
        [4, 0],
        [14, 0],
      ],
    );
    const merged = mergeOverlappingWires(doc);
    expect([...steps(merged).values()].every((n) => n === 1)).toBe(true);
    // The same line is still drawn, from 0 to 14, as one wire since nothing branches.
    expect(new Set(steps(merged).keys())).toEqual(new Set(steps(doc).keys()));
    expect(merged.wires).toHaveLength(1);
    expect(components(merged)).toBe(1);
  });

  it("puts a junction where the wires part", () => {
    // Three wires on the vertical x = 0 from y = 0 to 4, then each goes its own way.
    const doc = wiresDoc(
      [
        [-4, 0],
        [0, 0],
        [0, 4],
      ],
      [
        [0, 0],
        [0, 4],
        [4, 4],
      ],
      [
        [0, 0],
        [0, 4],
        [0, 8],
      ],
    );
    const merged = mergeOverlappingWires(doc);
    expect([...steps(merged).values()].every((n) => n === 1)).toBe(true);
    expect(new Set(steps(merged).keys())).toEqual(new Set(steps(doc).keys()));
    expect(components(merged)).toBe(1);
    // The two branches at (0, 4) and the one from the bend at (0, 0) are joined by junctions.
    expect(merged.junctions.map((j) => `${j.position.x},${j.position.y}`).sort()).toEqual(["0,4"]);
  });

  it("leaves wires that only cross or touch at a point alone", () => {
    const crossing = wiresDoc(
      [
        [0, 0],
        [10, 0],
      ],
      [
        [5, -5],
        [5, 5],
      ],
    );
    expect(mergeOverlappingWires(crossing)).toBe(crossing);
    const touching = wiresDoc(
      [
        [0, 0],
        [4, 0],
      ],
      [
        [4, 0],
        [8, 0],
      ],
    );
    expect(mergeOverlappingWires(touching)).toBe(touching);
  });

  it("joins wires that lie over each other, as LTspice does, and pins stay on their node", () => {
    let doc = emptyDoc();
    doc = addComponent(doc, {
      type: "resistor",
      position: p(0, 0),
      rotation: 0,
      mirror: false,
    }).doc;
    doc = addComponent(doc, {
      type: "resistor",
      position: p(20, 0),
      rotation: 0,
      mirror: false,
    }).doc;
    const [r1, r2] = doc.components as [PlacedComponent, PlacedComponent];
    const a = pinPosition(r1, "2");
    const b = pinPosition(r2, "2");
    // R1's pin 2 goes right along y, R2's pin 2 comes left along the same line: they overlap.
    const mid = a.x + 6;
    const wires: EditorWire[] = [
      { id: "wa", from: { comp: r1.id, pin: "2" }, to: p(mid + 4, a.y), points: [] },
      { id: "wb", from: { comp: r2.id, pin: "2" }, to: p(mid, b.y), points: [] },
    ];
    const joined = (d: EditorDoc) => {
      const groups = wireGroups(d.wires);
      return groups.find(pinKey(r1.id, "2")) === groups.find(pinKey(r2.id, "2"));
    };
    const before: EditorDoc = { ...doc, wires };
    // The document only knows attached ends: wires lying over each other are not joined yet.
    expect(joined(before)).toBe(false);
    const merged = mergeOverlappingWires(before);
    expect([...steps(merged).values()].every((n) => n === 1)).toBe(true);
    expect(joined(merged)).toBe(true);
  });

  it("is idempotent, and is applied when a document is opened", () => {
    const doc = wiresDoc(
      [
        [0, 0],
        [10, 0],
        [10, 6],
      ],
      [
        [4, 0],
        [14, 0],
      ],
      [
        [6, 0],
        [12, 0],
      ],
    );
    const merged = mergeOverlappingWires(doc);
    expect(mergeOverlappingWires(merged)).toBe(merged);
    // Opening such a document tidies it the same way.
    useEditorStore.getState().openDocument(doc);
    expect(steps(useEditorStore.getState().doc)).toEqual(steps(merged));
  });
});
