import { describe, expect, it } from "vitest";

import { pwlDoc, pwlPoints } from "../test/longPwl";
import {
  addComponent,
  addWire,
  emptyDoc,
  NAME_MAX_LENGTH,
  pinPosition,
  renameComponent,
} from "./document";
import {
  FileFormatError,
  MAX_COMPONENTS,
  MAX_COORDINATE,
  MAX_JUNCTIONS,
  MAX_PARAMS,
  MAX_PARAM_LENGTH,
  MAX_SCHEMATIC_PARAMETERS,
  MAX_TEXTS,
  MAX_WIRES,
  MAX_WIRE_POINTS,
  parseDoc,
  reopenProblem,
  serializeDoc,
} from "./fileFormat";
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
    doc = addWire(r.doc, [pinPosition(c, "1"), { x: 5, y: 0 }, { x: 5, y: 5 }])!.doc;
    const withParams = { ...doc, parameters: [{ name: "Rbase", value: "1k" }] };
    expect(parseDoc(serializeDoc(withParams))).toEqual(withParams);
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

describe("parseDoc bounds and prototype safety", () => {
  it("ignores __proto__, constructor, and prototype keys in params without polluting Object.prototype", () => {
    const raw = JSON.stringify({
      format: "psice-schematic",
      version: 1,
      doc: {
        components: [
          {
            id: "c1",
            type: "resistor",
            position: { x: 0, y: 0 },
            rotation: 0,
            params: {
              resistance: "1k",
              ["__proto__"]: { polluted: true },
              constructor: "bad",
              prototype: "bad",
            },
          },
        ],
        wires: [],
        junctions: [],
      },
    });
    // Build raw JSON with a real "__proto__" key (JSON.stringify ignores non-own __proto__).
    const withProto = raw.replace(
      '"resistance":"1k"',
      '"resistance":"1k","__proto__":{"polluted":true}',
    );
    const parsed = parseDoc(withProto);
    expect(parsed.components[0]!.params).toEqual({ resistance: "1k" });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(parsed.components[0]!.params, "constructor")).toBe(
      false,
    );
    expect(Object.prototype.hasOwnProperty.call(parsed.components[0]!.params, "prototype")).toBe(
      false,
    );
  });

  it("rejects documents exceeding array or parameter limits", () => {
    const tooManyComps = fileWith((d) => ({
      ...d,
      components: Array.from({ length: MAX_COMPONENTS + 1 }, (_, i) => ({
        id: `c${i}`,
        type: "resistor",
        position: { x: 0, y: 0 },
        rotation: 0,
      })),
    }));
    expectInvalid(tooManyComps, /trop de composants/);

    const tooManyWires = fileWith((d) => ({
      ...d,
      wires: Array.from({ length: MAX_WIRES + 1 }, (_, i) => ({
        id: `w${i}`,
        from: { x: 0, y: 0 },
        to: { x: 1, y: 0 },
        points: [],
      })),
    }));
    expectInvalid(tooManyWires, /trop de fils/);

    const tooManyJunctions = fileWith((d) => ({
      ...d,
      junctions: Array.from({ length: MAX_JUNCTIONS + 1 }, (_, i) => ({
        id: `j${i}`,
        position: { x: 0, y: 0 },
      })),
    }));
    expectInvalid(tooManyJunctions, /trop de jonctions/);

    const tooManyTexts = fileWith((d) => ({
      ...d,
      texts: Array.from({ length: MAX_TEXTS + 1 }, (_, i) => ({
        id: `t${i}`,
        position: { x: 0, y: 0 },
        content: "a",
      })),
    }));
    expectInvalid(tooManyTexts, /trop de textes/);

    const tooManyPoints = fileWith((d) => ({
      ...d,
      wires: [
        {
          id: "w1",
          from: { x: 0, y: 0 },
          to: { x: 1, y: 0 },
          points: Array.from({ length: MAX_WIRE_POINTS + 1 }, () => ({ x: 0, y: 0 })),
        },
      ],
    }));
    expectInvalid(tooManyPoints, /trop de points/);

    const manyParams: Record<string, string> = {};
    for (let i = 0; i <= MAX_PARAMS; i++) manyParams[`p${i}`] = "1";
    const tooManyParams = fileWith((d) => ({
      ...d,
      components: [
        { id: "c1", type: "resistor", position: { x: 0, y: 0 }, rotation: 0, params: manyParams },
      ],
    }));
    expectInvalid(tooManyParams, /trop de paramètres/);

    const paramTooLong = fileWith((d) => ({
      ...d,
      components: [
        {
          id: "c1",
          type: "resistor",
          position: { x: 0, y: 0 },
          rotation: 0,
          params: { resistance: "1".repeat(MAX_PARAM_LENGTH + 1) },
        },
      ],
    }));
    expectInvalid(paramTooLong, /trop long/);

    expectInvalid(
      fileWith((d) => ({ ...d, parameters: "not-an-array" })),
      /paramètres du schéma invalides/,
    );
    expectInvalid(
      fileWith((d) => ({ ...d, parameters: [{ name: "Rbase", value: 1000 }] })),
      /paramètre du schéma invalide/,
    );
    expectInvalid(
      fileWith((d) => ({
        ...d,
        parameters: Array.from({ length: MAX_SCHEMATIC_PARAMETERS + 1 }, (_, i) => ({
          name: `P${i}`,
          value: "1",
        })),
      })),
      /trop de paramètres du schéma/,
    );
    expectInvalid(
      fileWith((d) => ({
        ...d,
        parameters: [{ name: "P1", value: "1".repeat(MAX_PARAM_LENGTH + 1) }],
      })),
      /paramètre du schéma trop long/,
    );
  });
});

describe("a schematic that is saved can be opened again (#766)", () => {
  it("opens a PWL source of 900 and of 1000 points, with all their digits", () => {
    for (const count of [900, 1000]) {
      const doc = pwlDoc(pwlPoints(count));
      // The old limit: 10 000 characters.
      expect(doc.components[0]!.params.points!.length).toBeGreaterThan(10_000);
      const content = serializeDoc(doc);
      expect(reopenProblem(content)).toBeNull();
      expect(parseDoc(content)).toEqual(doc);
    }
  });

  it("holds 1000 points written with the longest numbers", () => {
    const longest = Array.from({ length: 2000 }, () => "-1.2345678901234567e-001").join(" ");
    expect(longest.length).toBeLessThan(MAX_PARAM_LENGTH);
  });

  it("tells why a schematic could not be opened again, with the name of the component", () => {
    expect(reopenProblem(serializeDoc(pwlDoc("1".repeat(MAX_PARAM_LENGTH))))).toBeNull();
    expect(reopenProblem(serializeDoc(pwlDoc("1".repeat(MAX_PARAM_LENGTH + 1))))).toBe(
      "V1 : paramètre points trop long",
    );
    const far = pwlDoc("0 0 1m 5");
    far.components[0]!.position = { x: MAX_COORDINATE + 1, y: 0 };
    expect(reopenProblem(serializeDoc(far))).toBe("V1 : position invalide");
  });
});

describe("ids and names of a file (#766)", () => {
  const r = (over: object) => ({
    id: "c1",
    type: "resistor",
    position: { x: 0, y: 0 },
    rotation: 0,
    params: {},
    ...over,
  });
  const free = (over: object) => ({
    id: "w1",
    from: { x: 0, y: 0 },
    to: { x: 1, y: 0 },
    points: [],
    ...over,
  });

  it("refuses an empty id", () => {
    expectInvalid(
      fileWith((d) => ({ ...d, components: [r({ id: "" })] })),
      /sans identifiant/,
    );
    expectInvalid(
      fileWith((d) => ({ ...d, junctions: [{ id: "", position: { x: 0, y: 0 } }] })),
      /jonction sans identifiant/,
    );
    expectInvalid(
      fileWith((d) => ({ ...d, wires: [free({ id: "" })] })),
      /fil invalide/,
    );
    expectInvalid(
      fileWith((d) => ({ ...d, texts: [{ id: "", position: { x: 0, y: 0 }, content: "a" }] })),
      /texte/,
    );
  });

  it("refuses an id or a name that is too long", () => {
    const long = "R".repeat(NAME_MAX_LENGTH + 1);
    expectInvalid(
      fileWith((d) => ({ ...d, components: [r({ id: long })] })),
      /identifiant trop long/,
    );
    expectInvalid(
      fileWith((d) => ({ ...d, wires: [free({ id: long })] })),
      /identifiant trop long/,
    );
    expectInvalid(
      fileWith((d) => ({ ...d, components: [r({ name: long })] })),
      /c1 : nom trop long/,
    );
  });

  it("opens again the longest name the editor lets one type", () => {
    const { doc, id } = addComponent(emptyDoc(), {
      type: "resistor",
      position: { x: 0, y: 0 },
      rotation: 0,
      mirror: false,
    });
    const renamed = renameComponent(doc, id, "R".repeat(NAME_MAX_LENGTH + 50));
    expect(renamed.components[0]!.name).toHaveLength(NAME_MAX_LENGTH);
    expect(parseDoc(serializeDoc(renamed))).toEqual(renamed);
  });
});
