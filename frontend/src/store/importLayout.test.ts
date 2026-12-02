// Tidying of a schematic imported from LTspice (#470).

import { beforeEach, describe, expect, it } from "vitest";

import { resetEditorStore } from "../test/editorStore";
import {
  normalizeContacts,
  pinPosition,
  simplifyPath,
  wirePath,
  type EditorDoc,
  type GridPoint,
  type PlacedComponent,
} from "./document";
import { useEditorStore } from "./editorStore";
import { readDoc } from "./fileFormat";
import { tidyImportedLayout } from "./importLayout";
// What the backend makes of filtre-bessel-8-inverseurs.asc, the LTspice file of the issue: four
// op-amp stages whose wires cross the capacitors and the op-amps once in Psice.
import bessel from "./importLayout.test.json";
import { getDef } from "./library";
import { pathBlocked } from "./routing";
import { fixtureDoc } from "./testFixtures";
import { endKey, pinKey, wireGroups } from "./wireGroups";

beforeEach(resetEditorStore);

const imported = (): EditorDoc =>
  readDoc({
    components: bessel.components,
    junctions: bessel.junctions,
    texts: [],
    wires: bessel.wires.map((w) => ({ ...w, points: [] })),
  });

/** The document as the editor shows it once opened (see `tidy` in the store). */
function opened(doc: EditorDoc): EditorDoc {
  useEditorStore.getState().openDocument(doc, true);
  return useEditorStore.getState().doc;
}

/** The groups of pins joined by wires, as sorted text. */
function connections(doc: EditorDoc): string {
  const normalized = normalizeContacts(doc);
  const groups = wireGroups(normalized.wires);
  const byRoot = new Map<string, string[]>();
  for (const c of normalized.components)
    for (const pin of getDef(c.type).pins) {
      const k = pinKey(c.id, pin.name);
      byRoot.set(groups.find(k), [...(byRoot.get(groups.find(k)) ?? []), k]);
    }
  return [...byRoot.values()]
    .map((g) => g.sort().join(" "))
    .sort()
    .join("\n");
}

/** Fails if two wires of different nets run over the same length (a unit step of the grid). */
function expectNoSharedWire(doc: EditorDoc) {
  const groups = wireGroups(doc.wires);
  const owner = new Map<string, string>();
  for (const w of doc.wires) {
    const net = groups.find(endKey(w.from, w.id, "from"));
    const path = simplifyPath(wirePath(doc, w));
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i] as GridPoint;
      const b = path[i + 1] as GridPoint;
      const d = { x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) };
      for (let p = a; p.x !== b.x || p.y !== b.y;) {
        const q = { x: p.x + d.x, y: p.y + d.y };
        const step = [`${p.x},${p.y}`, `${q.x},${q.y}`].sort().join(">");
        expect(owner.get(step) ?? net, step).toBe(net);
        owner.set(step, net);
        p = q;
      }
    }
  }
}

const named = (doc: EditorDoc, name: string) =>
  doc.components.find((c) => c.name === name || c.params.net === name) as PlacedComponent;

describe("tidyImportedLayout", () => {
  it("draws again the nets whose wires cross a symbol, keeping what is connected", () => {
    const before = opened(imported());
    expect(before.wires.some((w) => pathBlocked(before, wirePath(before, w)))).toBe(true);

    const tidied = tidyImportedLayout(imported());
    const after = opened(tidied);
    expect(after.wires.filter((w) => pathBlocked(after, wirePath(after, w)))).toEqual([]);
    expect(connections(after)).toBe(connections(imported()));
    // No two nets share a length of wire.
    expectNoSharedWire(after);
    // Nothing is left to tidy.
    expect(tidyImportedLayout(tidied)).toBe(tidied);
  });

  it("lifts the labels sitting in the line of their net onto a short wire", () => {
    const doc = imported();
    const after = tidyImportedLayout(doc);
    for (const net of ["in", "s1", "s2", "s3"]) {
      const was = named(doc, net).position;
      expect(named(after, net).position).toEqual({ x: was.x, y: was.y - 2 });
    }
    // "out" ends its line: it stays.
    expect(named(after, "out").position).toEqual(named(doc, "out").position);
  });

  it("puts the ground of a pin just under the way out of that pin", () => {
    const after = tidyImportedLayout(imported());
    for (const name of ["U1", "U2", "U3", "U4"]) {
      const plus = pinPosition(named(after, name), "+");
      const ground = after.components.find(
        (c) =>
          c.type === "ground" &&
          after.wires.some((w) => [w.from, w.to].some((e) => "comp" in e && e.comp === c.id)) &&
          after.wires.some(
            (w) =>
              [w.from, w.to].some(
                (e) => "comp" in e && e.comp === named(after, name).id && e.pin === "+",
              ) && [w.from, w.to].some((e) => "comp" in e && e.comp === c.id),
          ),
      );
      expect(ground?.position).toEqual({ x: plus.x - 1, y: plus.y + 2 });
    }
  });

  // A loose wire through the point just under the place the ground would take (`under`, where the
  // tip of its triangle is): straight, or diagonal as the wires of an import are.
  it.each([
    [
      "straight",
      (u: GridPoint): [GridPoint, GridPoint] => [
        { x: u.x - 3, y: u.y },
        { x: u.x + 2, y: u.y },
      ],
    ],
    [
      "diagonal",
      (u: GridPoint): [GridPoint, GridPoint] => [
        { x: u.x - 2, y: u.y + 2 },
        { x: u.x + 2, y: u.y - 2 },
      ],
    ],
  ] as const)("does not put a ground where its symbol would cover a %s wire (#488)", (_, ends) => {
    const doc = imported();
    const u1 = named(doc, "U1");
    const plus = pinPosition(u1, "+");
    const groundOf = (d: EditorDoc) =>
      d.components.find(
        (c) =>
          c.type === "ground" &&
          d.wires.some(
            (w) =>
              [w.from, w.to].some((e) => "comp" in e && e.comp === u1.id && e.pin === "+") &&
              [w.from, w.to].some((e) => "comp" in e && e.comp === c.id),
          ),
      ) as PlacedComponent;
    // Without it, the ground goes to `plus.x - 1, plus.y + 2` (see the test above).
    const under = { x: plus.x - 1, y: plus.y + 3 };
    const [from, to] = ends(under);
    const withWire: EditorDoc = {
      ...doc,
      wires: [...doc.wires, { id: "loose", from, to, points: [] }],
    };
    const before = groundOf(withWire);
    const after = tidyImportedLayout(withWire);
    expect(connections(after)).toBe(connections(withWire));
    // Both places under the pin cover the wire: the ground stays where it was.
    const ground = after.components.find((c) => c.id === before.id) as PlacedComponent;
    expect(ground.position).toEqual(before.position);
  });

  it("tidies a big schematic: the filter five times, side by side", () => {
    const copy = (i: number) => {
      const id = (s: string) => `${s}_${i}`;
      const end = (e: { comp?: string; pin?: string; junction?: string }) =>
        e.comp !== undefined
          ? { comp: id(e.comp), pin: e.pin }
          : { junction: id(e.junction ?? "") };
      const shift = (p: GridPoint) => ({ x: p.x + 120 * i, y: p.y });
      return {
        components: bessel.components.map((c) => ({
          ...c,
          id: id(c.id),
          name: c.name ? id(c.name) : c.name,
          position: shift(c.position),
          params: "net" in c.params ? { ...c.params, net: id(c.params.net as string) } : c.params,
        })),
        junctions: bessel.junctions.map((j) => ({ id: id(j.id), position: shift(j.position) })),
        wires: bessel.wires.map((w) => ({ id: id(w.id), from: end(w.from), to: end(w.to) })),
      };
    };
    const parts = [0, 1, 2, 3, 4].map(copy);
    const doc = readDoc({
      components: parts.flatMap((p) => p.components),
      junctions: parts.flatMap((p) => p.junctions),
      wires: parts.flatMap((p) => p.wires.map((w) => ({ ...w, points: [] }))),
      texts: [],
    });
    const after = tidyImportedLayout(doc);
    expect(after.wires.filter((w) => pathBlocked(after, wirePath(after, w)))).toEqual([]);
    expect(connections(after)).toBe(connections(doc));
    expectNoSharedWire(after);
  });

  it("leaves a schematic whose wires are already clear as it is", () => {
    const doc = fixtureDoc("rc_tran");
    expect(tidyImportedLayout(doc)).toBe(doc);
  });
});
