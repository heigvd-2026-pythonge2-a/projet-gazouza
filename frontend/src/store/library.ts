// Component library. The backend serves the pins and parameters (`GET /api/library`, contract
// `LibraryComponent`); the editor adds what only it needs: the palette group and the symbol
// drawing. `loadLibrary()` merges both once at startup; until then `getDef` knows no type.

import { create } from "zustand";

import { getLibrary, type LibraryComponent } from "../api/client";
import {
  translateCategory,
  translateComponentLabel,
  translateTileLabel,
  translateOptionLabel,
  translateParamLabel,
  useLocaleStore,
  type Locale,
} from "../i18n";
import type { GridPoint } from "./document";

// Contract types, completed: the API may leave out empty lists, the editor always has them.
type ApiParamDef = NonNullable<LibraryComponent["params"]>[number];
export type PinDef = LibraryComponent["pins"][number];
export type ParamOption = NonNullable<ApiParamDef["options"]>[number];
export type ParamDef = Required<ApiParamDef>;

export type SymbolShape =
  /**
   * `tone: "light"`: drawn in the component's own light colour (the arrows of an LED, #294).
   * `filled`: a closed outline, filled (the flag of a label, #324).
   */
  | { kind: "line"; points: number[]; tone?: "light"; filled?: true }
  | { kind: "rect"; x: number; y: number; width: number; height: number }
  | { kind: "circle"; x: number; y: number; radius: number }
  /** Arc from `start` to `start + sweep` degrees, clockwise (y axis points down). */
  | { kind: "arc"; x: number; y: number; radius: number; start: number; sweep: number };

/** Group of the palette a component is shown in. Frontend only: not part of the API contract. */
export type Category =
  | "passive"
  | "source"
  | "connection"
  | "semiconductor"
  | "amplifier"
  | "controlled"
  | "transformer";

/**
 * Palette groups, in display order, with their French titles. The semiconductors, amplifiers,
 * controlled sources and transformers come last so the basic tools keep their digit keys (1 to 9).
 */
export const CATEGORIES: readonly { id: Category; label: string }[] = [
  { id: "passive", label: "Passifs" },
  { id: "source", label: "Sources" },
  { id: "connection", label: "Connexions" },
  { id: "semiconductor", label: "Semi-conducteurs" },
  { id: "amplifier", label: "Amplificateurs" },
  { id: "controlled", label: "Sources commandées" },
  { id: "transformer", label: "Transformateurs" },
];

/** What the editor adds to a library component: where it goes in the palette, how it looks. */
interface EditorPart {
  category: Category;
  /** Drawing in grid units, at rotation 0. */
  symbol: SymbolShape[];
  /**
   * Pins that produce a signal (the terminals of a source, the output of an op-amp): a node
   * label on their node points out of it when the direction is automatic (#295).
   */
  drivers?: readonly string[];
  /**
   * Parts of the drawing beside the body (a polarity mark next to a lead) that the component's
   * own values must not cover, although they may touch the rest of its symbol (#631).
   */
  keepClear?: readonly Bounds[];
  /**
   * First letter of the default name (T1, T2…) of a subcircuit, whose SPICE prefix `X` would not
   * say what it is; `U` (as for an op-amp) when not set. The netlist name keeps the `X` (XT1).
   */
  nameLetter?: string;
}

export interface ComponentDef extends EditorPart {
  type: string;
  label: string;
  /** Shorter name for its palette tile, when `label` would be cut there (#665). */
  shortLabel?: string;
  /** SPICE prefix. `null` for ground and label, which have no SPICE line and no `name`. */
  prefix: string | null;
  pins: PinDef[];
  params: ParamDef[];
}

const leads = (gap: number): SymbolShape[] => [
  { kind: "line", points: [0, -2, 0, -gap] },
  { kind: "line", points: [0, gap, 0, 2] },
];

// Diode, anode (A) at the top and cathode (K) at the bottom: the triangle points to the cathode.
const DIODE_BODY: SymbolShape[] = [
  ...leads(0.6),
  { kind: "line", points: [-0.7, -0.6, 0.7, -0.6, 0, 0.6, -0.7, -0.6] },
];
const DIODE_BAR: SymbolShape = { kind: "line", points: [-0.7, 0.6, 0.7, 0.6] };
// The cathode bar has bent ends (IEC 60617 Zener / avalanche diode).
const ZENER_SYMBOL: SymbolShape[] = [
  ...DIODE_BODY,
  { kind: "line", points: [-0.9, 0.8, -0.7, 0.6, 0.7, 0.6, 0.9, 0.4] },
];

/** Arrow pointing away from the diode, for the light of an LED; (x, y) is its tail. */
const lightArrow = (x: number, y: number): SymbolShape[] => [
  { kind: "line", points: [x, y, x + 0.6, y - 0.6], tone: "light" },
  { kind: "line", points: [x + 0.3, y - 0.6, x + 0.6, y - 0.6, x + 0.6, y - 0.3], tone: "light" },
];

// Op-amp: inverting input (-) at the top left, non-inverting (+) at the bottom left, output on
// the right. The triangle's top edge crosses x = 0 at y = -0.86, the bottom edge at y = 0.86.
const OPAMP_BODY: SymbolShape[] = [
  { kind: "line", points: [-1.2, -1.6, 1.4, 0, -1.2, 1.6, -1.2, -1.6] },
  { kind: "line", points: [-2, -1, -1.2, -1] },
  { kind: "line", points: [-2, 1, -1.2, 1] },
  { kind: "line", points: [1.4, 0, 2, 0] },
  // "-" and "+" marks inside the triangle, next to their inputs.
  { kind: "line", points: [-0.95, -1, -0.55, -1] },
  { kind: "line", points: [-0.95, 1, -0.55, 1] },
  { kind: "line", points: [-0.75, 0.8, -0.75, 1.2] },
];

/**
 * Controlled sources (E, G, F, H, #615): a diamond (IEC 60617 dependent source), output pins
 * + (0, -2) and - (0, 2), control pins c+ (-2, -1) and c- (-2, 1). Inside, the same line as the
 * independent source of the same kind: along the leads for a voltage output (E, H), across them
 * for a current output (G, F).
 */
const CONTROLLED_BODY: SymbolShape[] = [
  ...leads(1),
  { kind: "line", points: [0, -1, 1, 0, 0, 1, -1, 0, 0, -1] },
];
const VOLTAGE_OUTPUT: SymbolShape[] = [
  { kind: "line", points: [0, -1, 0, 1] },
  // "+" mark next to the + pin, as on the voltage source.
  { kind: "line", points: [0.5, -1.5, 0.9, -1.5] },
  { kind: "line", points: [0.7, -1.7, 0.7, -1.3] },
];
const VOLTAGE_OUTPUT_CLEAR: Bounds = { min: { x: 0.45, y: -1.75 }, max: { x: 0.95, y: -1.25 } };
const CURRENT_OUTPUT: SymbolShape[] = [
  { kind: "line", points: [-1, 0, 1, 0] },
  // Arrow as on the current source: the current flows through the source from + to -.
  { kind: "line", points: [1.4, -0.6, 1.4, 0.6] },
  { kind: "line", points: [1.2, 0.3, 1.4, 0.6, 1.6, 0.3] },
];
/**
 * Voltage control (E, G): two open leads, marked + and -, like the probes of a voltmeter; they
 * take no current.
 */
const VOLTAGE_CONTROL: SymbolShape[] = [
  { kind: "line", points: [-2, -1, -1.4, -1] },
  { kind: "line", points: [-2, 1, -1.4, 1] },
  { kind: "line", points: [-1.9, -1.45, -1.5, -1.45] },
  { kind: "line", points: [-1.7, -1.65, -1.7, -1.25] },
  { kind: "line", points: [-1.9, 1.45, -1.5, 1.45] },
];
const VOLTAGE_CONTROL_CLEAR: Bounds[] = [
  { min: { x: -1.95, y: -1.7 }, max: { x: -1.45, y: -1.2 } },
  { min: { x: -1.95, y: 1.2 }, max: { x: -1.45, y: 1.7 } },
];
/**
 * Current control (F, H): a wire from c+ to c-, like an ammeter in series, with an arrow for the
 * controlling current, which comes in by c+ and goes out by c-.
 */
const CURRENT_CONTROL: SymbolShape[] = [
  { kind: "line", points: [-2, -1, -1.5, -1, -1.5, 1, -2, 1] },
  { kind: "line", points: [-1.7, -0.15, -1.5, 0.15, -1.3, -0.15] },
];

/**
 * Flag of a node label, by direction (its `direction` parameter), pin at (0, 0). All of them fill
 * the same box (x from 0 to 2, y from -0.5 to 0.5), so the caption and the bounds do not move when
 * the direction changes. An input points to its pin (the signal comes in), an output away from it.
 * They are filled (in the label colours of the theme), so the plain one is not taken for the
 * outline of a resistor (#324).
 */
export const LABEL_FLAGS = {
  none: [{ kind: "line", filled: true, points: [0, 0, 0, -0.5, 2, -0.5, 2, 0.5, 0, 0.5, 0, 0] }],
  input: [
    { kind: "line", filled: true, points: [0, 0, 0.5, -0.5, 2, -0.5, 2, 0.5, 0.5, 0.5, 0, 0] },
  ],
  output: [
    {
      kind: "line",
      filled: true,
      points: [0, 0, 0, -0.5, 1.5, -0.5, 2, 0, 1.5, 0.5, 0, 0.5, 0, 0],
    },
  ],
  bidir: [
    {
      kind: "line",
      filled: true,
      points: [0, 0, 0.5, -0.5, 1.5, -0.5, 2, 0, 1.5, 0.5, 0.5, 0.5, 0, 0],
    },
  ],
} as const satisfies Record<string, SymbolShape[]>;

/** Envelope of the transistors (IEC 60617 draws it, and beginners know it from textbooks). */
const TRANSISTOR_ENVELOPE: SymbolShape = { kind: "circle", x: 0.25, y: 0, radius: 1.2 };

// Bipolar transistor: base (B) on the left, the two other pins at (1, -2) and (1, 2).
const BIPOLAR_BODY: SymbolShape[] = [
  TRANSISTOR_ENVELOPE,
  { kind: "line", points: [-2, 0, -0.5, 0] },
  { kind: "line", points: [-0.5, -0.8, -0.5, 0.8] },
  { kind: "line", points: [-0.5, -0.4, 1, -1.2, 1, -2] },
  { kind: "line", points: [-0.5, 0.4, 1, 1.2, 1, 2] },
];

// Enhancement MOSFET: gate (G) on the left, the two other pins at (1, -2) and (1, 2).
// Gate kept inside the envelope (ends at 1.18 from its centre, radius 1.2, #338).
const MOSFET_BODY: SymbolShape[] = [
  TRANSISTOR_ENVELOPE,
  { kind: "line", points: [-2, 0, -0.7, 0] },
  { kind: "line", points: [-0.7, -0.7, -0.7, 0.7] },
  { kind: "line", points: [-0.4, -0.95, -0.4, -0.45] },
  { kind: "line", points: [-0.4, -0.25, -0.4, 0.25] },
  { kind: "line", points: [-0.4, 0.45, -0.4, 0.95] },
  { kind: "line", points: [-0.4, -0.7, 1, -0.7, 1, -2] },
  { kind: "line", points: [-0.4, 0.7, 1, 0.7, 1, 2] },
];

/** Length of the head of an emitter arrow, along the emitter, and its half-width. */
const ARROW_LENGTH = 0.4;
const ARROW_HALF_WIDTH = 0.2;

/**
 * Head of the arrow on the emitter of a bipolar transistor, centred on the middle of the emitter
 * line from the base bar (`bar`) to the bend (`bend`), as IEC 60617 draws it (#337). Only its
 * direction differs between the two transistors: `out` (NPN) points towards the bend, else (PNP)
 * towards the base. The wings come first and last, the tip in the middle.
 */
export function emitterArrow(
  bar: readonly [number, number],
  bend: readonly [number, number],
  out: boolean,
): SymbolShape {
  const [bx, by] = bar;
  const [ex, ey] = bend;
  const length = Math.hypot(ex - bx, ey - by);
  const sign = out ? 1 : -1;
  const ux = (sign * (ex - bx)) / length;
  const uy = (sign * (ey - by)) / length;
  const cx = (bx + ex) / 2;
  const cy = (by + ey) / 2;
  const tip = [cx + (ux * ARROW_LENGTH) / 2, cy + (uy * ARROW_LENGTH) / 2];
  const back = [cx - (ux * ARROW_LENGTH) / 2, cy - (uy * ARROW_LENGTH) / 2] as const;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return {
    kind: "line",
    points: [
      back[0] - uy * ARROW_HALF_WIDTH,
      back[1] + ux * ARROW_HALF_WIDTH,
      tip[0] as number,
      tip[1] as number,
      back[0] + uy * ARROW_HALF_WIDTH,
      back[1] - ux * ARROW_HALF_WIDTH,
    ].map(round),
  };
}

/**
 * Make contact (IEC 60617), pins at (0, -2) and (0, 2): the blade turns on the bottom contact.
 * Open, it is lifted away from the top contact; closed, it rests on it. Both states stay in the
 * box of the open one, so the bounds and the routing do not change with the state (#43).
 */
const SWITCH_LEADS: SymbolShape[] = [
  { kind: "line", points: [0, -2, 0, -0.8, -0.4, -0.8] },
  { kind: "line", points: [0, 0.8, 0, 2] },
];
const SWITCH_OPEN: SymbolShape = { kind: "line", points: [0, 0.8, -0.9, -0.9] };
const SWITCH_CLOSED: SymbolShape = { kind: "line", points: [0, 0.8, -0.3, -0.8] };
/** Push stem of a push button, from the middle of the blade to its T-shaped head. */
const pushStem = (fromX: number): SymbolShape[] => [
  { kind: "line", points: [fromX, -0.05, -1.3, -0.05] },
  { kind: "line", points: [-1.3, -0.45, -1.3, 0.35] },
];

/** Drawing of a switch and a push button by state (their `state` parameter, a model name). */
export const SWITCH_SYMBOLS = {
  switch: {
    SW_OPEN: [...SWITCH_LEADS, SWITCH_OPEN],
    SW_CLOSED: [...SWITCH_LEADS, SWITCH_CLOSED],
  },
  push_button: {
    SW_OPEN: [...SWITCH_LEADS, SWITCH_OPEN, ...pushStem(-0.45)],
    SW_CLOSED: [...SWITCH_LEADS, SWITCH_CLOSED, ...pushStem(-0.15)],
  },
} as const satisfies Record<string, Record<string, SymbolShape[]>>;

/** Centres of the four turns of a winding (inductor, transformer), from top to bottom. */
const WINDING = [-0.9, -0.3, 0.3, 0.9];

/** One turn of a winding at (x, y): a half circle, bulging right (start -90) or left (90). */
const windingArc = (x: number, y: number, start: -90 | 90): SymbolShape => ({
  kind: "arc",
  x,
  y,
  radius: 0.3,
  start,
  sweep: 180,
});

/**
 * The polarity dot of a transformer: a circle so small that its stroke fills it (`filled` is kept
 * for the flag of a label, drawn in the label's colours).
 */
const dot = (x: number, y: number): SymbolShape => ({ kind: "circle", x, y, radius: 0.07 });

// Symbols follow IEC 60617 (rectangle resistor, humped inductor, circle sources). The order of
// this table is the order of the palette (and of its digit shortcuts), whatever the API order.
const EDITOR_PARTS: readonly (EditorPart & { type: string })[] = [
  {
    type: "resistor",
    category: "passive",
    symbol: [...leads(1), { kind: "rect", x: -0.4, y: -1, width: 0.8, height: 2 }],
  },
  {
    type: "capacitor",
    category: "passive",
    symbol: [
      ...leads(0.25),
      { kind: "line", points: [-0.8, -0.25, 0.8, -0.25] },
      { kind: "line", points: [-0.8, 0.25, 0.8, 0.25] },
    ],
  },
  {
    type: "inductor",
    category: "passive",
    symbol: [
      ...leads(1.2),
      ...[-0.9, -0.3, 0.3, 0.9].map((y): SymbolShape => ({
        kind: "arc",
        x: 0,
        y,
        radius: 0.3,
        start: -90,
        sweep: 180,
      })),
    ],
  },
  {
    type: "voltage_source",
    category: "source",
    drivers: ["+", "-"],
    symbol: [
      ...leads(1),
      { kind: "circle", x: 0, y: 0, radius: 1 },
      { kind: "line", points: [0, -1, 0, 1] },
      // "+" mark next to the + pin.
      { kind: "line", points: [0.5, -1.5, 0.9, -1.5] },
      { kind: "line", points: [0.7, -1.7, 0.7, -1.3] },
    ],
    keepClear: [{ min: { x: 0.45, y: -1.75 }, max: { x: 0.95, y: -1.25 } }],
  },
  {
    type: "current_source",
    category: "source",
    drivers: ["+", "-"],
    symbol: [
      ...leads(1),
      { kind: "circle", x: 0, y: 0, radius: 1 },
      { kind: "line", points: [-1, 0, 1, 0] },
      // SPICE convention: current flows through the source from + to -.
      { kind: "line", points: [1.4, -0.6, 1.4, 0.6] },
      { kind: "line", points: [1.2, 0.3, 1.4, 0.6, 1.6, 0.3] },
    ],
  },
  {
    type: "ground",
    category: "connection",
    // Signal ground (masse): a triangle pointing down, not the three bars of the earth (terre).
    symbol: [
      { kind: "line", points: [0, 0, 0, 0.5] },
      { kind: "line", points: [-0.8, 0.5, 0.8, 0.5, 0, 1.3, -0.8, 0.5] },
    ],
  },
  { type: "label", category: "connection", symbol: LABEL_FLAGS.none },
  { type: "switch", category: "connection", symbol: SWITCH_SYMBOLS.switch.SW_OPEN },
  { type: "push_button", category: "connection", symbol: SWITCH_SYMBOLS.push_button.SW_OPEN },
  { type: "diode", category: "semiconductor", symbol: [...DIODE_BODY, DIODE_BAR] },
  { type: "zener", category: "semiconductor", symbol: ZENER_SYMBOL },
  // Same drawing: only its model differs (a Zener voltage typed in, not a part chosen).
  { type: "zener_ideal", category: "semiconductor", symbol: ZENER_SYMBOL },
  {
    type: "led",
    category: "semiconductor",
    symbol: [...DIODE_BODY, DIODE_BAR, ...lightArrow(0.7, -0.1), ...lightArrow(0.7, 0.4)],
  },
  {
    type: "npn",
    category: "semiconductor",
    // Emitter at the bottom; its arrow points out of the transistor.
    symbol: [...BIPOLAR_BODY, emitterArrow([-0.5, 0.4], [1, 1.2], true)],
  },
  {
    type: "pnp",
    category: "semiconductor",
    // Emitter at the top; its arrow points into the transistor, towards the base.
    symbol: [...BIPOLAR_BODY, emitterArrow([-0.5, -0.4], [1, -1.2], false)],
  },
  {
    type: "nmos",
    category: "semiconductor",
    // Enhancement MOSFET, N channel: drain (D) at the top, source (S) at the bottom, gate (G) on
    // the left. Broken channel line, bulk tied to the source, arrow pointing into the channel.
    symbol: [
      ...MOSFET_BODY,
      { kind: "line", points: [-0.4, 0, 1, 0, 1, 0.7] },
      { kind: "line", points: [0, -0.2, -0.35, 0, 0, 0.2] },
    ],
  },
  {
    type: "pmos",
    category: "semiconductor",
    // Enhancement MOSFET, P channel: source (S) at the top, drain (D) at the bottom, gate (G) on
    // the left. Broken channel line, bulk tied to the source, arrow pointing out of the channel.
    symbol: [
      ...MOSFET_BODY,
      { kind: "line", points: [-0.4, 0, 1, 0, 1, -0.7] },
      { kind: "line", points: [0.1, -0.2, 0.45, 0, 0.1, 0.2] },
    ],
  },
  { type: "opamp", category: "amplifier", drivers: ["out"], symbol: OPAMP_BODY },
  {
    type: "opamp_real",
    category: "amplifier",
    drivers: ["out"],
    // Supply pins V+ (top) and V- (bottom), drawn to the triangle's edges, with a "+" and a "-"
    // mark outside the triangle, next to each lead (#637).
    symbol: [
      ...OPAMP_BODY,
      { kind: "line", points: [0, -2, 0, -0.86] },
      { kind: "line", points: [0, 0.86, 0, 2] },
      { kind: "line", points: [0.5, -1.5, 0.9, -1.5] },
      { kind: "line", points: [0.7, -1.7, 0.7, -1.3] },
      { kind: "line", points: [0.5, 1.5, 0.9, 1.5] },
    ],
    keepClear: [
      { min: { x: 0.45, y: -1.75 }, max: { x: 0.95, y: -1.25 } },
      { min: { x: 0.45, y: 1.25 }, max: { x: 0.95, y: 1.75 } },
    ],
  },
  {
    type: "vcvs",
    category: "controlled",
    drivers: ["+", "-"],
    symbol: [...CONTROLLED_BODY, ...VOLTAGE_OUTPUT, ...VOLTAGE_CONTROL],
    keepClear: [VOLTAGE_OUTPUT_CLEAR, ...VOLTAGE_CONTROL_CLEAR],
  },
  {
    type: "vccs",
    category: "controlled",
    drivers: ["+", "-"],
    symbol: [...CONTROLLED_BODY, ...CURRENT_OUTPUT, ...VOLTAGE_CONTROL],
    keepClear: VOLTAGE_CONTROL_CLEAR,
  },
  {
    type: "cccs",
    category: "controlled",
    drivers: ["+", "-"],
    symbol: [...CONTROLLED_BODY, ...CURRENT_OUTPUT, ...CURRENT_CONTROL],
  },
  {
    type: "ccvs",
    category: "controlled",
    drivers: ["+", "-"],
    symbol: [...CONTROLLED_BODY, ...VOLTAGE_OUTPUT, ...CURRENT_CONTROL],
    keepClear: [VOLTAGE_OUTPUT_CLEAR],
  },
  // Sources given by a formula (B, #614): the diamond and output of E and G, with no control
  // pins, since the formula reads the circuit by node and source names.
  {
    type: "behavioral_voltage",
    category: "controlled",
    drivers: ["+", "-"],
    symbol: [...CONTROLLED_BODY, ...VOLTAGE_OUTPUT],
    keepClear: [VOLTAGE_OUTPUT_CLEAR],
  },
  {
    type: "behavioral_current",
    category: "controlled",
    drivers: ["+", "-"],
    symbol: [...CONTROLLED_BODY, ...CURRENT_OUTPUT],
  },
  {
    type: "transformer",
    category: "transformer",
    nameLetter: "T",
    // Two windings facing an iron core (two bars), primary P1-P2 on the left, secondary S1-S2 on
    // the right. The dots mark P1 and S1, whose voltages are in phase (#613).
    symbol: [
      { kind: "line", points: [-2, -2, -0.8, -2, -0.8, -1.2] },
      { kind: "line", points: [-0.8, 1.2, -0.8, 2, -2, 2] },
      { kind: "line", points: [2, -2, 0.8, -2, 0.8, -1.2] },
      { kind: "line", points: [0.8, 1.2, 0.8, 2, 2, 2] },
      ...WINDING.map((y) => windingArc(-0.8, y, -90)),
      ...WINDING.map((y) => windingArc(0.8, y, 90)),
      { kind: "line", points: [-0.15, -1.3, -0.15, 1.3] },
      { kind: "line", points: [0.15, -1.3, 0.15, 1.3] },
      dot(-1.3, -1.2),
      dot(1.3, -1.2),
    ],
    keepClear: [
      { min: { x: -1.5, y: -1.4 }, max: { x: -1.1, y: -1 } },
      { min: { x: 1.1, y: -1.4 }, max: { x: 1.5, y: -1 } },
    ],
  },
];

let rawComponents: readonly LibraryComponent[] = [];
let cachedLocale: Locale | null = null;
let library: ReadonlyMap<string, ComponentDef> = new Map();

const withShortLabel = (shortLabel: string | undefined) => (shortLabel ? { shortLabel } : {});

function rebuildLibrary(locale: Locale): void {
  const byType = new Map(rawComponents.map((c) => [c.type, c]));
  const defs = new Map<string, ComponentDef>();
  for (const { type, category, symbol, drivers, keepClear, nameLetter } of EDITOR_PARTS) {
    const c = byType.get(type);
    if (!c) continue;
    defs.set(type, {
      type,
      label: translateComponentLabel(type, c.label, locale),
      ...withShortLabel(translateTileLabel(type, locale)),
      prefix: c.prefix,
      pins: c.pins,
      params: (c.params ?? []).map((p) => ({
        ...p,
        label: translateParamLabel(type, p.name, p.label, locale),
        options: (p.options ?? []).map((o) => ({
          ...o,
          label: translateOptionLabel(type, p.name, o.value, o.label, locale),
        })),
        waveforms: p.waveforms ?? [],
        optional: p.optional ?? false,
      })),
      category,
      symbol,
      ...(drivers ? { drivers } : {}),
      ...(keepClear ? { keepClear } : {}),
      ...(nameLetter ? { nameLetter } : {}),
    });
  }
  library = defs;
  cachedLocale = locale;
}

function ensureLibrary(): ReadonlyMap<string, ComponentDef> {
  const locale = useLocaleStore.getState().locale;
  if (cachedLocale !== locale && rawComponents.length > 0) {
    rebuildLibrary(locale);
  }
  return library;
}

/** Fill the library from the API answer. Types the editor cannot draw yet are left out. */
export function setLibrary(components: readonly LibraryComponent[]): void {
  for (const c of components) {
    if (!EDITOR_PARTS.some((p) => p.type === c.type)) {
      console.warn(`Bibliothèque : le type « ${c.type} » n'a pas encore de symbole, ignoré.`);
    }
  }
  rawComponents = components;
  cachedLocale = null;
  rebuildLibrary(useLocaleStore.getState().locale);
  useLibraryRevision.setState((s) => ({ revision: s.revision + 1 }));
}

/**
 * Number of times the library was replaced: a view that shows its lists (the « Modèle » choices
 * of the inspector) reads it to be drawn again when a model file is added (#416).
 */
export const useLibraryRevision = create<{ revision: number }>(() => ({ revision: 0 }));

/** True once the library has been received from the backend. */
export const isLibraryLoaded = (): boolean => ensureLibrary().size > 0;

let loading: Promise<void> | null = null;

/** Fetch the library from the backend once; later calls share the same request. */
export function loadLibrary(fetchLibrary = getLibrary): Promise<void> {
  if (isLibraryLoaded()) return Promise.resolve();
  loading ??= fetchLibrary()
    .then(setLibrary)
    .finally(() => {
      loading = null; // a failed request can be retried
    });
  return loading;
}

/** Fetch the library again, after a model file was added to it (#416). */
export async function reloadLibrary(fetchLibrary = getLibrary): Promise<void> {
  setLibrary(await fetchLibrary());
}

/** Library components grouped as in the palette: categories in order, empty ones left out. */
export function paletteGroups(): { id: Category; label: string; defs: ComponentDef[] }[] {
  const defs = [...ensureLibrary().values()];
  return CATEGORIES.map((c) => ({
    id: c.id,
    label: translateCategory(c.id, c.label),
    defs: defs.filter((d) => d.category === c.id),
  })).filter((g) => g.defs.length > 0);
}

export function getDef(type: string): ComponentDef {
  const def = ensureLibrary().get(type);
  if (!def) throw new Error(`Unknown component type: ${type}`);
  return def;
}

/** Parameters to show for these values: those of the selected waveform, and the common ones. */
export function visibleParams(def: ComponentDef, params: Record<string, string>): ParamDef[] {
  const waveform = params.waveform;
  return def.params.filter(
    (p) => p.waveforms.length === 0 || (waveform !== undefined && p.waveforms.includes(waveform)),
  );
}

/**
 * The parameter edited by a double-click on the component (#197): its main value (resistance,
 * capacitance, voltage…), else its formula (a B source, #614), else its first text (the node name
 * of a label). Null when it has none.
 */
export function mainParam(def: ComponentDef, params: Record<string, string>): ParamDef | null {
  const shown = visibleParams(def, params);
  // Not an optional value: the initial voltage of a label is not its main field (#653).
  return (
    shown.find((p) => p.kind === "value" && !p.optional) ??
    shown.find((p) => p.kind === "expression") ??
    shown.find((p) => p.kind === "text") ??
    null
  );
}

/**
 * Value of a choice parameter as the editor uses it. A label's `direction` missing from a file
 * saved before it existed is "none", not the default ("auto"): old files keep their drawing.
 */
export function choiceValue(def: ComponentDef, params: Record<string, string>, param: ParamDef) {
  const value = params[param.name];
  if (value !== undefined) return value;
  return def.type === "label" && param.name === "direction" ? "none" : param.default;
}

/**
 * Drawing of a placed component: the symbol of its type, except for a label, whose flag follows
 * its direction (absent or unknown: no direction, as in files saved before it existed; "auto":
 * `autoDirection`, worked out from the circuit by `autoLabelDirections`, #295), and for a switch
 * or a push button, drawn open or closed by its state (absent or unknown: open).
 */
export function symbolOf(
  def: ComponentDef,
  params: Record<string, string>,
  autoDirection: string = "none",
): SymbolShape[] {
  if (def.type === "switch" || def.type === "push_button") {
    const states: Readonly<Record<string, SymbolShape[] | undefined>> = SWITCH_SYMBOLS[def.type];
    return states[params.state ?? "SW_OPEN"] ?? def.symbol;
  }
  if (def.type !== "label") return def.symbol;
  const flags: Readonly<Record<string, SymbolShape[] | undefined>> = LABEL_FLAGS;
  const direction = params.direction ?? "none";
  return flags[direction === "auto" ? autoDirection : direction] ?? def.symbol;
}

export interface Bounds {
  min: GridPoint;
  max: GridPoint;
}

/** Bounding box of a symbol and its pins, at rotation 0, in grid units. */
export function symbolBounds(def: ComponentDef): Bounds {
  const xs: number[] = [];
  const ys: number[] = [];
  const add = (x: number, y: number) => {
    xs.push(x);
    ys.push(y);
  };
  for (const pin of def.pins) add(pin.x, pin.y);
  for (const s of def.symbol) {
    switch (s.kind) {
      case "line":
        for (let i = 0; i + 1 < s.points.length; i += 2)
          add(s.points[i] ?? 0, s.points[i + 1] ?? 0);
        break;
      case "rect":
        add(s.x, s.y);
        add(s.x + s.width, s.y + s.height);
        break;
      case "circle":
      case "arc":
        add(s.x - s.radius, s.y - s.radius);
        add(s.x + s.radius, s.y + s.radius);
        break;
    }
  }
  return {
    min: { x: Math.min(...xs), y: Math.min(...ys) },
    max: { x: Math.max(...xs), y: Math.max(...ys) },
  };
}
