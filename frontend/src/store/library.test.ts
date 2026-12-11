import { afterEach, describe, expect, it, vi } from "vitest";

import type { LibraryComponent } from "../api/client";
import {
  LABEL_FLAGS,
  choiceValue,
  getDef,
  isLibraryLoaded,
  loadLibrary,
  mainParam,
  paletteGroups,
  reloadLibrary,
  setLibrary,
  symbolBounds,
  symbolOf,
  useLibraryRevision,
} from "./library";
import { fixtureLibrary } from "./testFixtures";

// The setup file loads the fixture library before each test file: put it back after each test.
afterEach(() => {
  setLibrary(fixtureLibrary());
  vi.restoreAllMocks();
});

describe("setLibrary", () => {
  it("merges the API answer with the editor's symbols and palette groups", () => {
    const resistor = getDef("resistor");
    expect(resistor.label).toBe("Résistance");
    expect(resistor.prefix).toBe("R");
    expect(resistor.pins.map((p) => p.name)).toEqual(["1", "2"]);
    expect(resistor.params[0]?.default).toBe("1k");
    expect(resistor.category).toBe("passive");
    expect(resistor.symbol.length).toBeGreaterThan(0);
  });

  it("keeps the palette order of the editor, not the alphabetical order of the API", () => {
    const groups = paletteGroups().map((g) => [g.id, g.defs.map((d) => d.type)]);
    expect(groups).toEqual([
      ["passive", ["resistor", "capacitor", "inductor"]],
      ["source", ["voltage_source", "current_source"]],
      ["connection", ["ground", "label", "switch", "push_button"]],
      ["semiconductor", ["diode", "zener", "zener_ideal", "led", "npn", "pnp", "nmos", "pmos"]],
      ["amplifier", ["opamp", "opamp_real"]],
      ["controlled", ["vcvs", "vccs", "cccs", "ccvs", "behavioral_voltage", "behavioral_current"]],
      ["transformer", ["transformer"]],
    ]);
  });

  it("fills in the lists the API may leave out", () => {
    setLibrary([
      {
        type: "resistor",
        label: "Résistance",
        prefix: "R",
        pins: [{ name: "1", x: 0, y: -2 }],
        params: [
          {
            name: "resistance",
            label: "Résistance",
            unit: "Ω",
            default: "1k",
            kind: "value",
            optional: false,
          },
        ],
      },
      { type: "ground", label: "Masse", prefix: null, pins: [{ name: "1", x: 0, y: 0 }] },
    ]);
    expect(getDef("resistor").params[0]).toMatchObject({ options: [], waveforms: [] });
    expect(getDef("ground").params).toEqual([]);
  });

  it("leaves out a type the editor cannot draw yet, and says so", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const thyristor: LibraryComponent = {
      type: "thyristor",
      label: "Thyristor",
      prefix: "X",
      pins: [{ name: "A", x: 0, y: -2 }],
    };
    setLibrary([...fixtureLibrary(), thyristor]);
    expect(() => getDef("thyristor")).toThrow("Unknown component type: thyristor");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("thyristor"));
  });

  it("leaves out a symbol the backend does not serve", () => {
    setLibrary(fixtureLibrary().filter((c) => c.type !== "inductor"));
    expect(() => getDef("inductor")).toThrow();
    expect(paletteGroups()[0]?.defs.map((d) => d.type)).toEqual(["resistor", "capacitor"]);
  });
});

// Pins of the semiconductors and op-amps, as the backend library defines them
// (backend/app/netlist/library/*.json). The editor draws the symbols, the backend owns the pins:
// each pin must sit at the end of a lead of the symbol.
const SEMICONDUCTORS: LibraryComponent[] = [
  ...(["diode", "zener", "zener_ideal", "led"] as const).map((type): LibraryComponent => ({
    type,
    label: type,
    prefix: "D",
    pins: [
      { name: "A", x: 0, y: -2 },
      { name: "K", x: 0, y: 2 },
    ],
  })),
  {
    type: "npn",
    label: "NPN",
    prefix: "Q",
    pins: [
      { name: "C", x: 1, y: -2 },
      { name: "B", x: -2, y: 0 },
      { name: "E", x: 1, y: 2 },
    ],
  },
  {
    type: "pnp",
    label: "PNP",
    prefix: "Q",
    pins: [
      { name: "C", x: 1, y: 2 },
      { name: "B", x: -2, y: 0 },
      { name: "E", x: 1, y: -2 },
    ],
  },
  {
    type: "nmos",
    label: "NMOS",
    prefix: "M",
    pins: [
      { name: "D", x: 1, y: -2 },
      { name: "G", x: -2, y: 0 },
      { name: "S", x: 1, y: 2 },
    ],
  },
  {
    type: "pmos",
    label: "PMOS",
    prefix: "M",
    pins: [
      { name: "D", x: 1, y: 2 },
      { name: "G", x: -2, y: 0 },
      { name: "S", x: 1, y: -2 },
    ],
  },
  {
    type: "opamp",
    label: "Ampli-op",
    prefix: "X",
    pins: [
      { name: "+", x: -2, y: 1 },
      { name: "-", x: -2, y: -1 },
      { name: "out", x: 2, y: 0 },
    ],
  },
  {
    type: "opamp_real",
    label: "Ampli-op réel",
    prefix: "X",
    pins: [
      { name: "+", x: -2, y: 1 },
      { name: "-", x: -2, y: -1 },
      { name: "out", x: 2, y: 0 },
      { name: "V+", x: 0, y: -2 },
      { name: "V-", x: 0, y: 2 },
    ],
  },
];

describe("semiconductor and op-amp symbols", () => {
  it("are grouped after the basic tools, which keep their digit keys", () => {
    setLibrary([...fixtureLibrary(), ...SEMICONDUCTORS]);
    const groups = paletteGroups().map((g) => [g.id, g.defs.map((d) => d.type)]);
    expect(groups).toEqual([
      ["passive", ["resistor", "capacitor", "inductor"]],
      ["source", ["voltage_source", "current_source"]],
      ["connection", ["ground", "label", "switch", "push_button"]],
      ["semiconductor", ["diode", "zener", "zener_ideal", "led", "npn", "pnp", "nmos", "pmos"]],
      ["amplifier", ["opamp", "opamp_real"]],
      ["controlled", ["vcvs", "vccs", "cccs", "ccvs", "behavioral_voltage", "behavioral_current"]],
      ["transformer", ["transformer"]],
    ]);
  });

  it.each([...fixtureLibrary(), ...SEMICONDUCTORS].map((c) => [c.type]))(
    "%s: every pin is the end of a line of the symbol",
    (type) => {
      setLibrary([...fixtureLibrary(), ...SEMICONDUCTORS]);
      const def = getDef(type);
      const ends = def.symbol.flatMap((s) =>
        s.kind === "line"
          ? [
              [s.points[0], s.points[1]],
              [s.points.at(-2), s.points.at(-1)],
            ]
          : [],
      );
      for (const pin of def.pins) {
        expect(ends, `${type}, pin ${pin.name}`).toContainEqual([pin.x, pin.y]);
      }
    },
  );

  it("joins the control pins of F and H by a wire, not those of E and G (#615)", () => {
    setLibrary(fixtureLibrary());
    // A line that starts on c+ (-2, -1) and ends on c- (-2, 1): the 0 V sense source.
    const joined = (type: string) =>
      getDef(type).symbol.some(
        (s) =>
          s.kind === "line" &&
          s.points[0] === -2 &&
          s.points[1] === -1 &&
          s.points.at(-2) === -2 &&
          s.points.at(-1) === 1,
      );
    expect(["vcvs", "vccs", "cccs", "ccvs"].map(joined)).toEqual([false, false, true, true]);
  });

  it("marks the supply pins of a real op-amp with + and - (#637)", () => {
    setLibrary([...fixtureLibrary(), ...SEMICONDUCTORS]);
    const def = getDef("opamp_real");
    // Lines that lie inside a box, by orientation.
    const inside = (box: { min: { x: number; y: number }; max: { x: number; y: number } }) =>
      def.symbol.filter((s): s is Extract<typeof s, { kind: "line" }> => {
        if (s.kind !== "line" || s.points.length !== 4) return false;
        const [x1, y1, x2, y2] = s.points as [number, number, number, number];
        return (
          [x1, x2].every((x) => x >= box.min.x && x <= box.max.x) &&
          [y1, y2].every((y) => y >= box.min.y && y <= box.max.y)
        );
      });
    const strokes = (box: Parameters<typeof inside>[0]) =>
      inside(box)
        .map((s) => (s.points[1] === s.points[3] ? "-" : "|"))
        .sort();
    const [plus, minus] = def.keepClear ?? [];
    // Each mark sits on its pin's side: V+ at the top, V- at the bottom.
    const vPlus = def.pins.find((p) => p.name === "V+")!;
    const vMinus = def.pins.find((p) => p.name === "V-")!;
    expect(plus!.max.y).toBeLessThan(0);
    expect(Math.sign(vPlus.y)).toBe(-1);
    expect(minus!.min.y).toBeGreaterThan(0);
    expect(Math.sign(vMinus.y)).toBe(1);
    expect(strokes(plus!)).toEqual(["-", "|"]);
    expect(strokes(minus!)).toEqual(["-"]);
    // The ideal op-amp has no supply pins, and no marks.
    expect(getDef("opamp").keepClear).toBeUndefined();
  });
});

describe("label direction", () => {
  it("draws the flag of the label's direction, with no direction when absent or unknown", () => {
    setLibrary(fixtureLibrary());
    const label = getDef("label");
    expect(label.params.find((p) => p.name === "direction")?.default).toBe("auto");
    expect(symbolOf(label, { net: "out" })).toBe(LABEL_FLAGS.none);
    // Automatic is drawn without a direction until the editor works it out (#295).
    expect(symbolOf(label, { net: "out", direction: "auto" })).toBe(LABEL_FLAGS.none);
    expect(symbolOf(label, { net: "out", direction: "output" })).toBe(LABEL_FLAGS.output);
    expect(symbolOf(label, { net: "out", direction: "up" })).toBe(label.symbol);
    expect(symbolOf(getDef("resistor"), { direction: "output" })).toBe(getDef("resistor").symbol);
  });

  it("has a flag for every option, starting at the pin and in the same box", () => {
    setLibrary(fixtureLibrary());
    const label = getDef("label");
    const options = label.params.find((p) => p.name === "direction")?.options ?? [];
    expect(options.map((o) => o.value).sort()).toEqual(
      ["auto", ...Object.keys(LABEL_FLAGS)].sort(),
    );
    for (const { value } of options) {
      const symbol = symbolOf(label, { direction: value });
      expect(symbolBounds({ ...label, symbol }), value).toEqual(symbolBounds(label));
      const [first] = symbol;
      expect(first?.kind === "line" && first.points.slice(0, 2), value).toEqual([0, 0]);
    }
  });

  it("fills every flag, a closed outline, and no other symbol (#324)", () => {
    setLibrary(fixtureLibrary());
    for (const [direction, flag] of Object.entries(LABEL_FLAGS)) {
      for (const shape of flag) {
        expect(shape.kind === "line" && shape.filled, direction).toBe(true);
        const { points } = shape;
        expect(points.slice(-2), direction).toEqual(points.slice(0, 2));
      }
    }
    const others = paletteGroups()
      .flatMap((g) => g.defs)
      .filter((d) => d.type !== "label");
    expect(others.length).toBeGreaterThan(0);
    for (const def of others) {
      expect(
        def.symbol.some((s) => s.kind === "line" && s.filled),
        def.type,
      ).toBe(false);
    }
  });
});

describe("choiceValue", () => {
  it("is the value set, else none for an old label, else the default", () => {
    setLibrary(fixtureLibrary());
    const label = getDef("label");
    const direction = label.params.find((p) => p.name === "direction")!;
    expect(choiceValue(label, { direction: "output" }, direction)).toBe("output");
    expect(choiceValue(label, { net: "out" }, direction)).toBe("none");
    const diode = getDef("diode");
    const model = diode.params.find((p) => p.kind === "choice")!;
    expect(choiceValue(diode, {}, model)).toBe(model.default);
  });
});

describe("loadLibrary", () => {
  it("does not ask the backend again once the library is loaded", async () => {
    const fetchLibrary = vi.fn(async () => fixtureLibrary());
    await loadLibrary(fetchLibrary);
    expect(fetchLibrary).not.toHaveBeenCalled();
  });

  it("fetches the library once, and can be retried after a failure", async () => {
    setLibrary([]);
    expect(isLibraryLoaded()).toBe(false);

    const failing = vi.fn(async (): Promise<LibraryComponent[]> => {
      throw new Error("backend down");
    });
    await expect(loadLibrary(failing)).rejects.toThrow("backend down");
    expect(isLibraryLoaded()).toBe(false);

    const working = vi.fn(async () => fixtureLibrary());
    // Two callers at once (React StrictMode, demo) share one request.
    await Promise.all([loadLibrary(working), loadLibrary(working)]);
    expect(working).toHaveBeenCalledTimes(1);
    expect(isLibraryLoaded()).toBe(true);
    expect(getDef("capacitor").label).toBe("Condensateur");
  });
});

describe("reloadLibrary (#416)", () => {
  it("fetches the library again, even once loaded, and tells the views", async () => {
    const library = fixtureLibrary();
    const model = library.find((c) => c.type === "npn")?.params?.find((p) => p.name === "model");
    model?.options?.push({ value: "BC547B", label: "BC547B" });
    const fetchLibrary = vi.fn(async () => library);
    const revision = useLibraryRevision.getState().revision;

    await reloadLibrary(fetchLibrary);
    expect(fetchLibrary).toHaveBeenCalledOnce();
    const options = getDef("npn").params.find((p) => p.name === "model")?.options;
    expect(options?.map((o) => o.value)).toContain("BC547B");
    expect(useLibraryRevision.getState().revision).toBe(revision + 1);
  });

  it("keeps the library when the backend fails", async () => {
    const failing = vi.fn(async (): Promise<LibraryComponent[]> => {
      throw new Error("backend down");
    });
    await expect(reloadLibrary(failing)).rejects.toThrow("backend down");
    expect(getDef("capacitor").label).toBe("Condensateur");
  });
});

describe("mainParam", () => {
  it("is the main value, the node name of a label, or nothing", () => {
    expect(mainParam(getDef("resistor"), {})?.name).toBe("resistance");
    expect(mainParam(getDef("label"), { net: "out" })?.name).toBe("net");
    expect(mainParam(getDef("ground"), {})).toBeNull();
  });

  it("is the formula of a B source (#614)", () => {
    expect(mainParam(getDef("behavioral_voltage"), {})?.name).toBe("expression");
    expect(mainParam(getDef("behavioral_current"), {})?.name).toBe("expression");
  });

  it("follows the waveform of a source", () => {
    const source = getDef("voltage_source");
    expect(mainParam(source, { waveform: "dc" })?.name).toBe("dc");
    expect(mainParam(source, { waveform: "pulse" })?.name).toBe("v1");
    // The first value of the sine (#165 gave it its own delay, after the frequency).
    expect(mainParam(source, { waveform: "sin" })?.name).toBe("offset");
  });
});

describe("emitter arrows of the bipolar transistors (#337)", () => {
  /** Tip of the arrow, and the middle of its head (between the tip and its back). */
  function arrowOf(type: "npn" | "pnp") {
    const shapes = getDef(type).symbol;
    const arrow = shapes[shapes.length - 1]!;
    if (arrow.kind !== "line") throw new Error("not a line");
    const [x1, y1, tx, ty, x2, y2] = arrow.points as number[];
    const back = { x: (x1! + x2!) / 2, y: (y1! + y2!) / 2 };
    return { tip: { x: tx!, y: ty! }, middle: { x: (tx! + back.x) / 2, y: (ty! + back.y) / 2 } };
  }

  it("sits in the middle of the emitter line on both, mirrored", () => {
    const npn = arrowOf("npn");
    const pnp = arrowOf("pnp");
    // The emitter goes from (-0.5, ±0.4) to (1, ±1.2): its middle is (0.25, ±0.8).
    expect(npn.middle.x).toBeCloseTo(0.25, 2);
    expect(npn.middle.y).toBeCloseTo(0.8, 2);
    expect(pnp.middle.x).toBeCloseTo(0.25, 2);
    expect(pnp.middle.y).toBeCloseTo(-0.8, 2);
  });

  it("points out of the NPN and into the PNP", () => {
    // NPN: the tip is past the middle, towards the emitter pin; PNP: before it, towards the base.
    expect(arrowOf("npn").tip.x).toBeGreaterThan(0.25);
    expect(arrowOf("pnp").tip.x).toBeLessThan(0.25);
  });
});

describe("the MOSFET symbol (#338, #577)", () => {
  it.each(["nmos", "pmos"] as const)(
    "%s keeps its gate and its channel inside the envelope",
    (type) => {
      const shapes = getDef(type).symbol;
      const envelope = shapes.find((s) => s.kind === "circle")!;
      if (envelope.kind !== "circle") throw new Error("no envelope");
      // The vertical lines inside the circle: the gate (x = -0.7) and the channel (x = -0.4).
      const vertical = shapes.filter(
        (s) => s.kind === "line" && s.points.length === 4 && s.points[0] === s.points[2],
      );
      expect(vertical.length).toBeGreaterThanOrEqual(4);
      for (const line of vertical) {
        if (line.kind !== "line") continue;
        const [x1, y1, x2, y2] = line.points as number[];
        for (const [x, y] of [
          [x1!, y1!],
          [x2!, y2!],
        ]) {
          expect(Math.hypot(x! - envelope.x, y! - envelope.y)).toBeLessThan(envelope.radius);
        }
      }
    },
  );

  it("ties bulk to source and points into NMOS and out of PMOS", () => {
    const bulkAndArrow = (type: "nmos" | "pmos") => {
      const shapes = getDef(type).symbol;
      const bulk = shapes[shapes.length - 2]!;
      const arrow = shapes[shapes.length - 1]!;
      if (bulk.kind !== "line" || arrow.kind !== "line") throw new Error("expected lines");
      const [wx1, , tx, , wx2] = arrow.points as number[];
      return { bulkEndY: bulk.points.at(-1)!, tipX: tx!, wingX: (wx1! + wx2!) / 2 };
    };
    const nmos = bulkAndArrow("nmos");
    const pmos = bulkAndArrow("pmos");
    expect(nmos.bulkEndY).toBeGreaterThan(0);
    expect(nmos.tipX).toBeLessThan(nmos.wingX);
    expect(pmos.bulkEndY).toBeLessThan(0);
    expect(pmos.tipX).toBeGreaterThan(pmos.wingX);
  });
});
