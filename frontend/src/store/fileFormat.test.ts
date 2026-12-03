import { describe, expect, it } from "vitest";

import { addComponent, addWire, emptyDoc, pinPosition } from "./document";
import { FileFormatError, MAX_COORDINATE, parseDoc, serializeDoc } from "./fileFormat";
import { fixtureDoc, fixtureNames } from "./testFixtures";

/** A file content with `doc` replaced by `patch` applied to a valid document. */
const fileWith = (patch: (doc: Record<string, unknown>) => unknown, top = {}) => {
  const doc = JSON.parse(JSON.stringify(fixtureDoc("divider_op"))) as Record<string, unknown>;
  return JSON.stringify({ format: "psice-schematic", version: 1, doc: patch(doc), ...top });
};

const expectInvalid = (text: string, detail: RegExp) => {
  expect(() => parseDoc(text)).toThrow(FileFormatError);
  expect(() => parseDoc(text)).toThrow(detail);
};

describe("serializeDoc / parseDoc", () => {
  it.each(fixtureNames())("round-trips the %s fixture", (name) => {
    const doc = fixtureDoc(name);
    expect(parseDoc(serializeDoc(doc))).toEqual(doc);
  });

  it("round-trips a document built by the editor", () => {
    let doc = emptyDoc();
    const r = addComponent(doc, {
      type: "resistor",
      position: { x: 0, y: 0 },
      rotation: 90,
      mirror: true,
    });
    doc = r.doc;
    const c = doc.components[0]!;
    doc = addWire(doc, [pinPosition(c, "1"), { x: 5, y: 0 }, { x: 5, y: 5 }])!.doc;
    expect(parseDoc(serializeDoc(doc))).toEqual(doc);
  });

  it("moves the delay of a sine saved before #165 to sin_delay", () => {
    const withParams = (params: Record<string, string>) =>
      fileWith((doc) => {
        const components = doc.components as { type: string; params: object }[];
        const source = components.find((c) => c.type === "voltage_source")!;
        source.params = params;
        return doc;
      });
    const sourceOf = (text: string) =>
      parseDoc(text).components.find((c) => c.type === "voltage_source")!.params;
    const sine = { waveform: "sin", offset: "0", amplitude: "1", frequency: "50" };
    expect(sourceOf(withParams({ ...sine, delay: "1m" })).sin_delay).toBe("1m");
    // Saved after #165: `delay` is the pulse's, the sine keeps its own.
    expect(sourceOf(withParams({ ...sine, delay: "1m", sin_delay: "2m" })).sin_delay).toBe("2m");
    // A pulse is left as it is.
    expect(sourceOf(withParams({ waveform: "pulse", delay: "1m" })).sin_delay).toBeUndefined();
  });

  it("writes readable JSON ending with a newline", () => {
    const text = serializeDoc(emptyDoc());
    expect(text.endsWith("\n")).toBe(true);
    expect(text).toContain('\n  "format": "psice-schematic"');
  });
});

describe("parseDoc rejects invalid files", () => {
  it("not JSON", () => expectInvalid("{ oops", /pas du JSON/));

  it("another format or version", () => {
    expectInvalid(
      JSON.stringify({ format: "other", version: 1, doc: emptyDoc() }),
      /format inconnu/,
    );
    expectInvalid(
      fileWith((d) => d, { version: 99 }),
      /version 99/,
    );
  });

  it("missing lists", () => {
    expectInvalid(
      fileWith((d) => ({ ...d, wires: undefined })),
      /incomplet/,
    );
  });

  it("unknown component type", () => {
    expectInvalid(
      fileWith((d) => ({
        ...d,
        components: [...(d.components as object[]), { id: "x", type: "bogus", rotation: 0 }],
      })),
      /inconnu « bogus »/,
    );
  });

  it("invalid rotation or position", () => {
    const patchFirst = (patch: object) =>
      fileWith((d) => {
        const [first, ...rest] = d.components as object[];
        return { ...d, components: [{ ...first, ...patch }, ...rest] };
      });
    expectInvalid(patchFirst({ rotation: 30 }), /rotation invalide/);
    expectInvalid(patchFirst({ position: { x: 0.5, y: 0 } }), /position invalide/);
    expectInvalid(patchFirst({ params: { dc: 10 } }), /paramètre dc invalide/);
  });

  it("wires pointing to nothing", () => {
    const withWireEnd = (from: object) =>
      fileWith((d) => {
        const [first, ...rest] = d.wires as object[];
        return { ...d, wires: [{ ...first, from }, ...rest] };
      });
    expectInvalid(withWireEnd({ comp: "nope", pin: "1" }), /composant absent/);
    expectInvalid(withWireEnd({ comp: "c2", pin: "9" }), /broche inconnue/);
    expectInvalid(withWireEnd({ junction: "nope" }), /jonction absente/);
  });

  it("duplicate ids", () => {
    expectInvalid(
      // A free wire that reuses the id of component c1.
      fileWith((d) => ({
        ...d,
        wires: [
          ...(d.wires as object[]),
          { id: "c1", from: { x: 20, y: 0 }, to: { x: 25, y: 0 }, points: [] },
        ],
      })),
      /identifiant en double : c1/,
    );
  });

  it("two components, junctions, wires or texts with the same id (#502)", () => {
    const twice = (list: "components" | "junctions" | "wires" | "texts", item: object) =>
      fileWith((d) => ({ ...d, [list]: [...((d[list] as object[]) ?? []), item, item] }));
    const doc = fixtureDoc("divider_op");
    expectInvalid(twice("components", doc.components[0]!), /identifiant en double : c1/);
    expectInvalid(twice("junctions", { id: "j9", position: { x: 40, y: 40 } }), /: j9\)/);
    expectInvalid(
      twice("wires", { id: "w9", from: { x: 40, y: 0 }, to: { x: 45, y: 0 }, points: [] }),
      /: w9\)/,
    );
    expectInvalid(twice("texts", { id: "t9", position: { x: 0, y: 40 }, content: "a" }), /: t9\)/);
  });
});

describe("parseDoc rejects coordinates out of range (#497)", () => {
  const withFirst = (patch: object) =>
    fileWith((d) => {
      const [first, ...rest] = d.components as object[];
      return { ...d, components: [{ ...first, ...patch }, ...rest] };
    });

  it("refuses a position beyond MAX_COORDINATE", () => {
    expectInvalid(withFirst({ position: { x: 10_000_000, y: -10_000_000 } }), /position invalide/);
    expectInvalid(withFirst({ position: { x: 0, y: -MAX_COORDINATE - 1 } }), /position invalide/);
    expect(() => parseDoc(withFirst({ position: { x: MAX_COORDINATE, y: 0 } }))).not.toThrow();
  });

  it("refuses a wire point beyond it, and ignores a text offset beyond it", () => {
    const farPoint = fileWith((d) => {
      const [first, ...rest] = d.wires as { points: object[] }[];
      return { ...d, wires: [{ ...first, points: [{ x: 1e8, y: 0 }] }, ...rest] };
    });
    expectInvalid(farPoint, /position invalide/);
    const doc = parseDoc(withFirst({ name_offset: { x: 1e8, y: 0 } }));
    expect(doc.components[0]!.name_offset).toBeUndefined();
  });
});
