// Zero currents next to the controlled voltage sources E and H (#661, #663). Their editor parts
// come with #665: until then, `getDef` is given their pins (those of #663) on the symbol of a
// voltage source.
import { describe, expect, it, vi } from "vitest";

import type { SimulationResult } from "../api/client";
import { addComponent, emptyDoc, type GridPoint, type Rotation } from "./document";
import type * as Library from "./library";
import { currentArrows } from "./operatingPoint";

vi.mock("./library", async (importOriginal) => {
  const actual = await importOriginal<typeof Library>();
  const controlledPins = [
    { name: "+", x: 0, y: -2 },
    { name: "-", x: 0, y: 2 },
    { name: "c+", x: -2, y: -1 },
    { name: "c-", x: -2, y: 1 },
  ];
  return {
    ...actual,
    getDef: (type: string) =>
      type === "vcvs" || type === "ccvs"
        ? { ...actual.getDef("voltage_source"), type, params: [], pins: controlledPins }
        : actual.getDef(type),
  };
});

const p = (x: number, y: number): GridPoint => ({ x, y });
const direction = (a: { from: GridPoint; to: GridPoint }) => ({
  x: Math.sign(a.to.x - a.from.x),
  y: Math.sign(a.to.y - a.from.y),
});

describe("zero currents round a controlled voltage source (#661)", () => {
  it.each(["vcvs", "ccvs"])("start from the + pin of %s, apart from its control", (type) => {
    // V1 drives the control of the source; its output feeds R1 (first pin on the right) and C1
    // in a loop of their own, away from the ground.
    let doc = emptyDoc();
    const place = (t: string, x: number, y: number, rotation: Rotation = 0) => {
      doc = addComponent(doc, { type: t, position: p(x, y), rotation, mirror: false }).doc;
      return doc.components[doc.components.length - 1]!;
    };
    const v = place("voltage_source", -8, 4);
    const e = place(type, 0, 4);
    const r = place("resistor", 4, 0, 90);
    const c = place("capacitor", 8, 4);
    const g1 = place("ground", -8, 8);
    const g2 = place("ground", -4, 8);
    const pin = (comp: { id: string }, name: string) => ({ comp: comp.id, pin: name });
    const links: [ReturnType<typeof pin>, ReturnType<typeof pin>][] = [
      [pin(v, "-"), pin(g1, "1")],
      [pin(v, "+"), pin(e, "c+")],
      [pin(e, "c-"), pin(g2, "1")],
      [pin(e, "+"), pin(r, "2")],
      [pin(r, "1"), pin(c, "1")],
      [pin(c, "2"), pin(e, "-")],
    ];
    doc = { ...doc, wires: links.map(([from, to], i) => ({ id: `w${i}`, from, to, points: [] })) };
    const result: SimulationResult = {
      analysis: "op",
      traces: [r, c].map((comp) => ({
        name: `I(${comp.name})`,
        kind: "current",
        unit: "A",
        component_id: comp.id,
        values: [0],
      })),
    } as SimulationResult;
    const arrowOf = (id: string) => currentArrows(doc, result).find((a) => a.key === `i:${id}`)!;
    expect(direction(arrowOf(r.id))).toEqual({ x: 1, y: 0 }); // right, out of the + pin
    expect(direction(arrowOf(c.id))).toEqual({ x: 0, y: 1 }); // down, back to the - pin
  });
});
