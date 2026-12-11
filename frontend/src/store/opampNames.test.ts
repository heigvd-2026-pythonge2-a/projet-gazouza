// Free names for subcircuits: an op-amp is called U1 as in LTspice, the netlist writes XU1 (#417).

import { describe, expect, it } from "vitest";

import {
  addComponent,
  copyItems,
  emptyDoc,
  nameProblem,
  pasteClip,
  renameComponent,
  spiceName,
  type EditorDoc,
} from "./document";

const place = (doc: EditorDoc, type: string, x: number): EditorDoc =>
  addComponent(doc, { type, position: { x, y: 0 }, rotation: 0, mirror: false }).doc;

const names = (doc: EditorDoc): (string | undefined)[] => doc.components.map((c) => c.name);

describe("spiceName", () => {
  it("adds the X of the subcircuits, like the backend", () => {
    expect(spiceName("U1", "X")).toBe("XU1");
    expect(spiceName("Uampli", "X")).toBe("XUampli");
    expect(spiceName("X1", "X")).toBe("X1");
    expect(spiceName("XU1", "X")).toBe("XU1");
    expect(spiceName("x2", "X")).toBe("x2");
  });

  it("leaves the other names alone", () => {
    expect(spiceName("U1", "R")).toBe("U1");
    expect(spiceName("R1", "R")).toBe("R1");
    expect(spiceName("A", null)).toBe("A");
  });
});

describe("default names", () => {
  it("proposes U1, U2 for op-amps and keeps R1, R2 for resistors", () => {
    let doc = place(emptyDoc(), "opamp", 0);
    doc = place(doc, "opamp_real", 10);
    doc = place(doc, "resistor", 20);
    doc = place(doc, "resistor", 24);
    expect(names(doc)).toEqual(["U1", "U2", "R1", "R2"]);
  });

  it("skips a name that would be the netlist name of an existing op-amp", () => {
    let doc = place(emptyDoc(), "opamp", 0);
    doc = renameComponent(doc, doc.components[0]!.id, "XU1");
    doc = place(doc, "opamp", 10); // U1 would be XU1 in the netlist
    expect(names(doc)).toEqual(["XU1", "U2"]);
  });

  it("proposes T1, T2 for transformers, apart from the op-amps (#613)", () => {
    let doc = place(emptyDoc(), "transformer", 0);
    doc = place(doc, "opamp", 10);
    doc = place(doc, "transformer", 20);
    expect(names(doc)).toEqual(["T1", "U1", "T2"]);
    expect(spiceName("T1", "X")).toBe("XT1");
  });

  it("gives pasted transformers new free names", () => {
    const doc = place(emptyDoc(), "transformer", 0);
    const clip = copyItems(doc, new Set(doc.components.map((c) => c.id)));
    expect(names(pasteClip(doc, clip, { x: 0, y: 6 }).doc)).toEqual(["T1", "T2"]);
  });

  it("gives pasted op-amps new free names", () => {
    let doc = place(emptyDoc(), "opamp", 0);
    doc = place(doc, "resistor", 10);
    const clip = copyItems(doc, new Set(doc.components.map((c) => c.id)));
    const pasted = pasteClip(doc, clip, { x: 0, y: 6 }).doc;
    expect(names(pasted)).toEqual(["U1", "R1", "U2", "R2"]);
  });
});

describe("nameProblem for an op-amp", () => {
  const twoOpamps = (): EditorDoc => place(place(emptyDoc(), "opamp", 0), "opamp", 10);
  const [first, second] = [0, 1];

  it("accepts a free name, with or without the X", () => {
    const doc = twoOpamps();
    const c = doc.components[first]!;
    for (const name of ["U1", "Uampli", "X1", "XU9", "A"]) {
      expect(nameProblem(doc, { ...c, name }, "X")).toBeNull();
    }
  });

  it("still needs a name made of a letter, then letters, digits or _", () => {
    const doc = twoOpamps();
    const c = doc.components[first]!;
    expect(nameProblem(doc, { ...c, name: "" }, "X")).toMatch(/obligatoire/);
    for (const name of ["1U", "U-1", "U 1", "_U1"]) {
      expect(nameProblem(doc, { ...c, name }, "X")).toMatch(/par ex\. U1/);
    }
  });

  it("refuses a name that is already used, whatever the case", () => {
    const doc = twoOpamps();
    const c = doc.components[second]!;
    expect(nameProblem(doc, { ...c, name: "u1" }, "X")).toMatch(/déjà u1/i);
  });

  it("refuses U1 next to XU1: same element in the netlist", () => {
    let doc = twoOpamps();
    doc = renameComponent(doc, doc.components[first]!.id, "XU1");
    const c = doc.components[second]!;
    expect(nameProblem(doc, { ...c, name: "U1" }, "X")).toBe(
      "U1 et XU1 donnent le même nom XU1 dans la netlist : renomme l'un des deux.",
    );
    expect(nameProblem(doc, { ...c, name: "U2" }, "X")).toBeNull();
  });

  it("does not ask the other types to drop their prefix", () => {
    const doc = place(place(emptyDoc(), "opamp", 0), "resistor", 10);
    const resistor = doc.components[1]!;
    expect(nameProblem(doc, { ...resistor, name: "U9" }, "R")).toMatch(/commencer par « R »/);
  });
});
