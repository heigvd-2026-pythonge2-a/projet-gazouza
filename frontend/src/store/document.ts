// Editor-internal document model and pure operations on it (doc -> new doc).
//
// These are NOT the API contract types: they follow what was agreed on PR #2 (explicit wires,
// junctions, free wire ends as {x, y}) so the editor can move forward before the contract PR
// lands. Once it does, a single `toSchematic()` serializer typed against `src/api/client.ts`
// will convert this model to the contract format.
//
// Every operation returns a new document and never mutates its input, so undo/redo can later
// be implemented by keeping snapshots.

import type { Schematic } from "../api/client";
import { t } from "../i18n";
import {
  isDiagonalRotation,
  samePoint,
  toWorld,
  turnedRect,
  type GridPoint,
  type GridRect,
  type Rotation,
} from "./geometry";
import { getDef, symbolBounds } from "./library";
import { pathBlocked, routeBetween } from "./routing";
import { endKey, pinKey, wireGroups, WireGroups } from "./wireGroups";

export {
  isDiagonalRotation,
  samePoint,
  toWorld,
  toWorldExact,
  turnedRect,
  turnPoint,
  type GridPlacement,
  type GridPoint,
  type GridRect,
  type Rotation,
} from "./geometry";

/** Only the components with two pins turn by 45 degrees (resistor, diode, source...). */
export const canTurnDiagonally = (type: string): boolean => getDef(type).pins.length === 2;

export interface PlacedComponent {
  id: string;
  type: string;
  /** SPICE name (e.g. "R1"). Absent for ground and label. */
  name?: string;
  position: GridPoint;
  rotation: Rotation;
  mirror: boolean;
  params: Record<string, string>;
  /**
   * Centre of the name (or of a label's net name) and of the value, when moved by hand: in grid
   * units, relative to the component, in its own frame (before mirror and rotation). Absent:
   * placed automatically (see `captions.ts`).
   */
  name_offset?: GridPoint;
  value_offset?: GridPoint;
}

export type WireEnd = { comp: string; pin: string } | { junction: string } | GridPoint;

export interface EditorWire {
  id: string;
  from: WireEnd;
  to: WireEnd;
  /** Bend points only; the end positions come from the pins/junctions they are attached to. */
  points: GridPoint[];
}

export interface EditorJunction {
  id: string;
  position: GridPoint;
}

export type TextSizeName = "small" | "normal" | "large" | "title";
/** A named size, or the height of the letters in grid units (`TEXT_SIZE_MIN` to `_MAX`, #591). */
export type TextSize = TextSizeName | number;
/** Reading direction of a vertical text: from bottom to top, or from top to bottom (#591). */
export type TextDirection = "up" | "down";
export type TextAlign = "left" | "center" | "right";
/** A name of the palette, not a hex value: the theme picks the shade (#375). */
export type TextColor = "default" | "red" | "blue" | "green" | "gray";

/** The ways a free text can be set (#375). */
export interface TextStyle {
  size: TextSize;
  bold: boolean;
  italic: boolean;
  align: TextAlign;
  color: TextColor;
  /** A border round the text, no background. */
  frame: boolean;
  /**
   * Degrees, counter-clockwise (unlike a component), round `position` (#517). The letters stay
   * readable: at 180 and 270 only the side the block grows on changes, not the letters.
   */
  rotation: TextRotation;
  /** Only for a text turned by 90 or 270, kept but ignored at 0 and 180; `mirror` leaves it. */
  vertical: TextDirection;
  /**
   * Flipped left to right before the rotation, like a component: the block grows on the other
   * side of `position` and its alignment is reversed. The letters are never mirrored.
   */
  mirror: boolean;
}

/** Quarter turns of a free text, counter-clockwise (#375, #517). */
export type TextRotation = 0 | 90 | 180 | 270;

/** What a text without a field looks like: an old file, or a text just placed. */
export const TEXT_STYLE_DEFAULTS: TextStyle = {
  size: "normal",
  bold: false,
  italic: false,
  align: "left",
  color: "default",
  frame: false,
  rotation: 0,
  vertical: "up",
  mirror: false,
};

/**
 * Free text on the schematic (#123): decorative, ignored by the netlist. A style field left out
 * has its default (`TEXT_STYLE_DEFAULTS`), so a file without them opens as plain text.
 */
export interface EditorText extends Partial<TextStyle> {
  id: string;
  /** Top-left corner of the text, on the grid. */
  position: GridPoint;
  /** Text as typed, line breaks included. */
  content: string;
}

/** The style of a text, defaults filled in. */
export const textStyle = (t: EditorText): TextStyle => ({
  size: t.size ?? TEXT_STYLE_DEFAULTS.size,
  bold: t.bold ?? TEXT_STYLE_DEFAULTS.bold,
  italic: t.italic ?? TEXT_STYLE_DEFAULTS.italic,
  align: t.align ?? TEXT_STYLE_DEFAULTS.align,
  color: t.color ?? TEXT_STYLE_DEFAULTS.color,
  frame: t.frame ?? TEXT_STYLE_DEFAULTS.frame,
  rotation: t.rotation ?? TEXT_STYLE_DEFAULTS.rotation,
  vertical: t.vertical ?? TEXT_STYLE_DEFAULTS.vertical,
  mirror: t.mirror ?? TEXT_STYLE_DEFAULTS.mirror,
});

export type SchematicParameter = NonNullable<Schematic["parameters"]>[number];

export interface EditorDoc {
  components: PlacedComponent[];
  wires: EditorWire[];
  junctions: EditorJunction[];
  texts: EditorText[];
  parameters: SchematicParameter[];
}

export const emptyDoc = (): EditorDoc => ({
  components: [],
  wires: [],
  junctions: [],
  texts: [],
  parameters: [],
});

/** True when the schematic holds nothing at all: no component, wire, junction, text or parameter. */
export const isEmptyDoc = (doc: EditorDoc): boolean =>
  doc.components.length === 0 &&
  doc.wires.length === 0 &&
  doc.junctions.length === 0 &&
  doc.texts.length === 0 &&
  doc.parameters.length === 0;

// --- Geometry -------------------------------------------------------------------------------

/** Size of the free texts, in grid units: font size, line height and (estimated) letter width. */
export const TEXT_FONT_SIZE = 0.7;
export const TEXT_LINE_HEIGHT = 0.9;
const TEXT_CHAR_WIDTH = 0.4;
/** Font size of each named size of text, in grid units (`TEXT_FONT_SIZE` is the "normal" one). */
export const TEXT_SIZES: Record<TextSizeName, number> = {
  small: 0.55,
  normal: TEXT_FONT_SIZE,
  large: 0.95,
  title: 1.3,
};
/** Smallest and largest height of the letters chosen freely, in grid units (the contract's limits). */
export const TEXT_SIZE_MIN = 0.3;
export const TEXT_SIZE_MAX = 5;

/** Font size of a text, in grid units. */
export const textFontSize = (size: TextSize): number =>
  typeof size === "number" ? size : TEXT_SIZES[size];

/** True for a height of the letters that a text can have. */
export const isTextHeight = (height: number): boolean =>
  height >= TEXT_SIZE_MIN && height <= TEXT_SIZE_MAX;

/**
 * The size to give to a text for this height of its letters, or null out of the limits. The height of a
 * named size gives its name, that every version of Psice can read (#591).
 */
export function textSizeOf(height: number): TextSize | null {
  if (!isTextHeight(height)) return null;
  const names = Object.keys(TEXT_SIZES) as TextSizeName[];
  return names.find((name) => TEXT_SIZES[name] === height) ?? height;
}
/** Bold letters are wider by about this much. */
const BOLD_WIDTH = 1.08;
/** Margin of the box shown around a selected free text, in grid units. */
export const TEXT_PAD = 0.2;

/**
 * Estimated width of one letter of a free text, in grid units. Lowercase letters and digits
 * keep the default; capitals and a few wide signs are wider and would stick out of the box.
 */
function charWidth(ch: string): number {
  if ("mwMW@%".includes(ch)) return 0.65;
  if (ch >= "A" && ch <= "Z") return 0.5;
  return TEXT_CHAR_WIDTH;
}

/** Estimated width of a line of a free text, in grid units. */
const lineWidth = (line: string): number =>
  line.length === 0 ? TEXT_CHAR_WIDTH : [...line].reduce((w, ch) => w + charWidth(ch), 0);
/** Longest content of a free text (the contract's limit). */
export const TEXT_MAX_LENGTH = 2000;
/** Longest name of a component, and longest id a file may hold: far beyond any real one (#766). */
export const NAME_MAX_LENGTH = 1000;

/**
 * Measures the width of one line of a free text as it is drawn, in grid units, for a font size
 * in grid units. Returns `undefined` when it cannot measure (no canvas): the width is then
 * estimated from the letters.
 */
export type TextMeasure = (
  line: string,
  fontSize: number,
  bold: boolean,
  italic: boolean,
) => number | undefined;

let measureLine: TextMeasure | null = null;

/**
 * Sets how the lines of the free texts are measured (#536): the editor gives the real font, so
 * that the frame, the hit area and the selection fit the letters. `null` goes back to the
 * estimate (the store's tests, where there is no font).
 */
export function setTextMeasure(measure: TextMeasure | null): void {
  measureLine = measure;
}

/** Size of the block of a free text before it is turned, in grid units: line length, lines. */
function textBlockSize(t: EditorText): { width: number; height: number } {
  const lines = t.content.split("\n");
  const fontSize = textFontSize(textStyle(t).size);
  // The estimates are for the normal size; the others, and bold, scale them.
  const scale = fontSize / TEXT_FONT_SIZE;
  const estimate = scale * (t.bold ? BOLD_WIDTH : 1);
  // An empty line, or an empty text, keeps the width of one letter.
  const widthOf = (line: string): number =>
    (line.length > 0 ? measureLine?.(line, fontSize, !!t.bold, !!t.italic) : undefined) ??
    lineWidth(line) * estimate;
  const width = Math.max(TEXT_CHAR_WIDTH * estimate, ...lines.map(widthOf));
  return { width, height: lines.length * TEXT_LINE_HEIGHT * scale };
}

/** How a free text is drawn: the same answer for its box, its hit area and its letters. */
export interface TextLayout {
  /** Box of the text on the grid, rotation and mirror applied. */
  box: GridRect;
  /** Size of the block before it is turned: along the lines, and across them. */
  width: number;
  height: number;
  /** The lines go up or down (read with the head tilted), else they are horizontal. */
  vertical: boolean;
  /**
   * Degrees the block is turned by to be drawn in the box, clockwise as on a canvas: -90 when the
   * lines are read upwards, 90 downwards (#591). Its first line then starts at the bottom left, or
   * at the top right, of the box.
   */
  angle: 0 | -90 | 90;
  /** Alignment of the lines as seen on the canvas. */
  align: TextAlign;
}

/**
 * The block `[0, width] x [0, height]` of a text, turned like a component (#517): mirrored
 * (x -> -x), then turned counter-clockwise by `rotation` (y down), round `position`. The letters
 * are then drawn upright in the box: across it at 90 and 270, in the direction chosen with
 * `vertical` (#591), along it at 0 and 180, so they are never upside down. When the lines are read
 * towards `position`, the alignment is reversed: a left-aligned text keeps its lines against the
 * corner it is anchored to.
 */
export function textLayout(t: EditorText): TextLayout {
  const { width, height } = textBlockSize(t);
  const style = textStyle(t);
  const { rotation, mirror } = style;
  const vertical = isVerticalText(t);
  const turn = (x: number, y: number): GridPoint => {
    const mx = mirror ? -x : x;
    switch (rotation) {
      case 90:
        return { x: y, y: -mx };
      case 180:
        return { x: -mx, y: -y };
      case 270:
        return { x: -y, y: mx };
      default:
        return { x: mx, y };
    }
  };
  const a = turn(0, 0);
  const b = turn(width, height);
  // `+ 0` turns -0 into 0.
  const box = {
    min: { x: t.position.x + Math.min(a.x, b.x) + 0, y: t.position.y + Math.min(a.y, b.y) + 0 },
    max: { x: t.position.x + Math.max(a.x, b.x) + 0, y: t.position.y + Math.max(a.y, b.y) + 0 },
  };
  return {
    box,
    width,
    height,
    vertical,
    angle: !vertical ? 0 : style.vertical === "down" ? 90 : -90,
    align: textAlignAsShown(t, style.align),
  };
}

/** True for a text turned by 90 or 270: only its reading direction can be chosen (#591). */
export const isVerticalText = (t: EditorText): boolean => textStyle(t).rotation % 180 === 90;

const flipAlign = (a: TextAlign): TextAlign =>
  a === "left" ? "right" : a === "right" ? "left" : a;

/**
 * The alignment a text keeps in its `align` field to be seen with `shown` on the canvas, and the
 * other way round (the change is its own inverse): the properties panel shows what is seen.
 */
export const textAlignAsShown = (t: EditorText, shown: TextAlign): TextAlign => {
  const { rotation, mirror, vertical } = textStyle(t);
  // Read towards `position`: the block grows backwards (180, up at 270, down at 90) or is flipped.
  const backwards = isVerticalText(t) && vertical === "down" ? rotation === 90 : rotation >= 180;
  return mirror !== backwards ? flipAlign(shown) : shown;
};

/**
 * Box of a free text, in grid units (its lines measured, see `setTextMeasure`, or estimated): used
 * by the selection rectangle and to fit the view. An empty text keeps the size of one letter.
 */
export const textBounds = (t: EditorText): GridRect => textLayout(t).box;

export function pinPosition(c: PlacedComponent, pinName: string): GridPoint {
  const pin = getDef(c.type).pins.find((p) => p.name === pinName);
  if (!pin) throw new Error(`${c.name ?? c.id} has no pin ${pinName}`);
  return toWorld(pin, c);
}

/** True if `p` lies on the segment [a, b], ends included. Exact on integer coordinates. */
export function onSegment(p: GridPoint, a: GridPoint, b: GridPoint): boolean {
  const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  return (
    cross === 0 &&
    Math.min(a.x, b.x) <= p.x &&
    p.x <= Math.max(a.x, b.x) &&
    Math.min(a.y, b.y) <= p.y &&
    p.y <= Math.max(a.y, b.y)
  );
}

/**
 * Removes repeated points and bends on the straight line through their neighbours: aligned bends,
 * and U-turns where the wire goes back along itself (a dead end that connects nothing).
 */
export function simplifyPath(path: readonly GridPoint[]): GridPoint[] {
  const out: GridPoint[] = [];
  for (const p of path) {
    let last = out[out.length - 1];
    if (last && samePoint(last, p)) continue;
    let prev = out[out.length - 2];
    while (prev && last && collinear(prev, last, p)) {
      out.pop();
      last = prev;
      prev = out[out.length - 2];
    }
    if (last && samePoint(last, p)) continue;
    out.push({ ...p });
  }
  return out;
}

const collinear = (a: GridPoint, b: GridPoint, c: GridPoint): boolean =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) === 0;

/** Grid position of a wire end. */
export function endPosition(doc: EditorDoc, end: WireEnd): GridPoint {
  if ("comp" in end) {
    const c = doc.components.find((comp) => comp.id === end.comp);
    if (!c) throw new Error(`Unknown component ${end.comp}`);
    return pinPosition(c, end.pin);
  }
  if ("junction" in end) {
    const j = doc.junctions.find((junction) => junction.id === end.junction);
    if (!j) throw new Error(`Unknown junction ${end.junction}`);
    return j.position;
  }
  return end;
}

/** Full polyline of a wire: its two ends and the bends in between. */
export function wirePath(doc: EditorDoc, w: EditorWire): GridPoint[] {
  return [endPosition(doc, w.from), ...w.points, endPosition(doc, w.to)];
}

/** Something a wire end can be attached to, found at a grid point. */
export type Anchor =
  | { kind: "pin"; comp: string; pin: string }
  | { kind: "junction"; junction: string }
  | { kind: "freeEnd" }
  | { kind: "wire"; wire: string };

/**
 * What a wire end dropped at `p` would attach to. Pins win over junctions, which win over wires,
 * so a wire is never split at one of its own attached ends.
 */
export function anchorAt(doc: EditorDoc, p: GridPoint): Anchor | null {
  for (const c of doc.components) {
    for (const pin of getDef(c.type).pins) {
      if (samePoint(toWorld(pin, c), p)) return { kind: "pin", comp: c.id, pin: pin.name };
    }
  }
  const junction = doc.junctions.find((j) => samePoint(j.position, p));
  if (junction) return { kind: "junction", junction: junction.id };
  const isFreeEndAtP = (end: WireEnd) =>
    !("comp" in end) && !("junction" in end) && samePoint(end, p);
  if (doc.wires.some((w) => isFreeEndAtP(w.from) || isFreeEndAtP(w.to))) return { kind: "freeEnd" };
  for (const w of doc.wires) {
    const path = wirePath(doc, w);
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i];
      const b = path[i + 1];
      if (a && b && onSegment(p, a, b)) return { kind: "wire", wire: w.id };
    }
  }
  return null;
}

/** A component pin that nothing is connected to, with its grid position. */
export interface UnconnectedPin {
  comp: string;
  pin: string;
  position: GridPoint;
}

/**
 * Pins connected to nothing: no wire end attached to them, as the backend sees it, once what
 * touches them is connected (`normalizeContacts`): a pin against another pin, on a junction or
 * under a free wire end counts as connected, even in a document not normalized yet (the one shown
 * while dragging). A wire merely passing over a pin does not connect it (wires only connect at
 * their ends), and a node label counts like any other component: its net name connects nothing
 * by itself.
 */
export function unconnectedPins(doc: EditorDoc): UnconnectedPin[] {
  const normalized = normalizeContacts(doc);
  const wired = new Set<string>();
  for (const w of normalized.wires) {
    for (const end of [w.from, w.to]) if ("comp" in end) wired.add(`${end.comp}/${end.pin}`);
  }
  return normalized.components.flatMap((c) =>
    getDef(c.type)
      .pins.filter((pin) => !wired.has(`${c.id}/${pin.name}`))
      .map((pin) => ({ comp: c.id, pin: pin.name, position: toWorld(pin, c) })),
  );
}

/** A connection dot drawn on the schematic. */
export interface ConnectionDot {
  /** Stable key: the junction's id when there is one, otherwise built from the position. */
  id: string;
  position: GridPoint;
  /** The junction lying there, if any (a click on the dot selects it). */
  junction?: string;
}

/**
 * Grid points where a connection dot is drawn: those where at least three connections meet
 * (#245). A connection is a component pin lying there, or a wire end attached there, to a pin or
 * to a junction. Two pins touching and a third component's pin make a dot, as do two wires on a
 * pin; two wires following each other, or a pin and its wire, do not. Free wire ends connect
 * nothing and do not count, nor does a wire reduced to a point (two touching pins count already).
 */
export function connectionDots(doc: EditorDoc): ConnectionDot[] {
  const points = new Map<string, { position: GridPoint; count: number; junction?: string }>();
  const add = (p: GridPoint, junction?: string) => {
    const k = `${p.x},${p.y}`;
    const entry = points.get(k) ?? { position: { ...p }, count: 0 };
    entry.count++;
    if (junction) entry.junction = junction;
    points.set(k, entry);
  };
  for (const c of doc.components) for (const pin of getDef(c.type).pins) add(toWorld(pin, c));
  for (const w of doc.wires) {
    if (wirePath(doc, w).every((p, _, path) => samePoint(p, path[0] as GridPoint))) continue;
    for (const end of [w.from, w.to]) {
      if ("comp" in end) add(endPosition(doc, end));
      else if ("junction" in end) add(endPosition(doc, end), end.junction);
    }
  }
  return [...points]
    .filter(([, entry]) => entry.count >= 3)
    .map(([k, { position, junction }]) =>
      junction ? { id: junction, position, junction } : { id: `dot-${k}`, position },
    );
}

/** Rectangle with corners `a` and `b`, in any order. */
export const rectFrom = (a: GridPoint, b: GridPoint): GridRect => ({
  min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
  max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
});

const inRect = (p: GridPoint, r: GridRect): boolean =>
  r.min.x <= p.x && p.x <= r.max.x && r.min.y <= p.y && p.y <= r.max.y;

/**
 * Ids of what lies entirely inside `r`: components whose symbol box does, wires whose points all
 * do, junctions, and texts whose box does. Used by the selection rectangle.
 */
export function itemsInRect(doc: EditorDoc, r: GridRect): string[] {
  const components = doc.components.filter((c) => {
    const box = componentBox(c);
    return inRect(box.min, r) && inRect(box.max, r);
  });
  const wires = doc.wires.filter((w) => wirePath(doc, w).every((p) => inRect(p, r)));
  const junctions = doc.junctions.filter((j) => inRect(j.position, r));
  const texts = doc.texts.filter((t) => {
    const box = textBounds(t);
    return inRect(box.min, r) && inRect(box.max, r);
  });
  return [...components, ...wires, ...junctions, ...texts].map((item) => item.id);
}

const rectsMeet = (a: GridRect, b: GridRect): boolean =>
  a.min.x <= b.max.x && b.min.x <= a.max.x && a.min.y <= b.max.y && b.min.y <= a.max.y;

/**
 * Ids of what touches `r`, even partly: components whose symbol box meets it, wires with a
 * segment crossing it, junctions inside, and texts whose box meets it. Used by the selection
 * rectangle with Shift (#93).
 */
export function itemsTouchingRect(doc: EditorDoc, r: GridRect): string[] {
  const components = doc.components.filter((c) => rectsMeet(componentBox(c), r));
  const wires = doc.wires.filter((w) => {
    const path = wirePath(doc, w);
    return path.some(
      (a, i) => i + 1 < path.length && rectsMeet(rectFrom(a, path[i + 1] as GridPoint), r),
    );
  });
  const junctions = doc.junctions.filter((j) => inRect(j.position, r));
  const texts = doc.texts.filter((t) => rectsMeet(textBounds(t), r));
  return [...components, ...wires, ...junctions, ...texts].map((item) => item.id);
}

/**
 * Segments with both ends inside `r`, of the wires that are not entirely inside it (those are
 * selected whole): selecting a section of a wire with the rectangle (#121).
 */
export function segmentsInRect(doc: EditorDoc, r: GridRect): WirePart[] {
  const parts: WirePart[] = [];
  for (const w of doc.wires) {
    const path = partPath(doc, w);
    if (path.every((p) => inRect(p, r))) continue;
    for (let i = 0; i + 1 < path.length; i++) {
      if (inRect(path[i] as GridPoint, r) && inRect(path[i + 1] as GridPoint, r)) {
        parts.push({ wire: w.id, kind: "segment", index: i });
      }
    }
  }
  return parts;
}

/**
 * Smallest rectangle holding the whole circuit: symbol boxes of the components, wires,
 * junctions and texts. Null for an empty document.
 */
export function docBounds(doc: EditorDoc): GridRect | null {
  const points: GridPoint[] = [
    ...doc.components.flatMap((c) => {
      const { min, max } = componentBox(c);
      return [min, max];
    }),
    ...doc.wires.flatMap((w) => wirePath(doc, w)),
    ...doc.junctions.map((j) => j.position),
    ...doc.texts.flatMap((t) => {
      const { min, max } = textBounds(t);
      return [min, max];
    }),
  ];
  if (points.length === 0) return null;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    min: { x: Math.min(...xs), y: Math.min(...ys) },
    max: { x: Math.max(...xs), y: Math.max(...ys) },
  };
}

// --- Overlapping components -----------------------------------------------------------------

/**
 * Box of a component's symbol and pins, on the grid (rotation and mirror applied). On a diagonal,
 * the turned box of the symbol, and the pins, which `toWorld` puts a little further out.
 */
export function componentBox(
  c: Pick<PlacedComponent, "type" | "position" | "rotation" | "mirror">,
): GridRect {
  const def = getDef(c.type);
  const box = turnedRect(symbolBounds(def), c);
  if (!isDiagonalRotation(c.rotation)) return box;
  const points = [box.min, box.max, ...def.pins.map((pin) => toWorld(pin, c))];
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    min: { x: Math.min(...xs), y: Math.min(...ys) },
    max: { x: Math.max(...xs), y: Math.max(...ys) },
  };
}

const pinPoints = (c: PlacedComponent): GridPoint[] =>
  getDef(c.type).pins.map((pin) => toWorld(pin, c));

/**
 * True if the symbols of two components overlap, even partly (boxes that only touch do not).
 * The one exception: two components with exactly one pin at the same point are connected
 * directly, without a wire, so their boxes may meet around that pin.
 */
export function componentsOverlap(a: PlacedComponent, b: PlacedComponent): boolean {
  const ra = componentBox(a);
  const rb = componentBox(b);
  const width = Math.min(ra.max.x, rb.max.x) - Math.max(ra.min.x, rb.min.x);
  const height = Math.min(ra.max.y, rb.max.y) - Math.max(ra.min.y, rb.min.y);
  if (width <= 0 || height <= 0) return false;
  const pa = pinPoints(a);
  const shared = pinPoints(b).filter((p) => pa.some((q) => samePoint(p, q))).length;
  return shared !== 1;
}

/** Pairs ("a|b") of a component of `ids` and another component, not in `ids`, that overlap. */
export function overlappingPairs(doc: EditorDoc, ids: ReadonlySet<string>): Set<string> {
  const pairs = new Set<string>();
  const moved = doc.components.filter((c) => ids.has(c.id));
  const others = doc.components.filter((c) => !ids.has(c.id));
  for (const a of moved) {
    for (const b of others) if (componentsOverlap(a, b)) pairs.add(`${a.id}|${b.id}`);
  }
  return pairs;
}

/** How far (grid steps, both axes added) `freeMove` looks for a free place around the target. */
const FREE_SEARCH_RADIUS = 8;
/** How many times `nudgeFree` shifts a new component before giving up. */
const MAX_NUDGES = 50;

export interface FreeMoveOptions extends MoveOptions {
  /** Overlaps to tolerate (by default, those already there before the move). */
  allowed?: ReadonlySet<string>;
}

/**
 * Moves `ids` by `delta` (see `moveItems`), or by the nearest delta that puts no component of
 * `ids` on top of another one. Overlaps listed in `options.allowed` are tolerated, so an old file
 * with overlapping symbols can still be edited. If nothing is free nearby, `doc` is returned
 * unchanged.
 */
export function freeMove(
  doc: EditorDoc,
  ids: ReadonlySet<string>,
  delta: GridPoint,
  { allowed = overlappingPairs(doc, ids), ...options }: FreeMoveOptions = {},
): EditorDoc {
  // Only the components matter for overlaps: the wires are moved (and maybe re-routed, which
  // costs more) once the place is found.
  const fits = (d: GridPoint): EditorDoc | null => {
    const components = doc.components.map((c) =>
      ids.has(c.id) ? { ...c, position: shift(c.position, d) } : c,
    );
    for (const pair of overlappingPairs({ ...doc, components }, ids)) {
      if (!allowed.has(pair)) return null;
    }
    return moveItems(doc, ids, d, options);
  };
  for (let r = 0; r <= FREE_SEARCH_RADIUS; r++) {
    for (let dx = -r; dx <= r; dx++) {
      const dy = r - Math.abs(dx);
      for (const sy of dy === 0 ? [0] : [-dy, dy]) {
        const moved = fits({ x: delta.x + dx, y: delta.y + sy });
        if (moved) return moved;
      }
    }
  }
  return doc;
}

/**
 * Shifts the new components `ids` by `step` again and again until they lie on no other
 * component: placing several components at the same point spreads them out. Gives up (and
 * leaves them where they are) after `MAX_NUDGES` steps.
 */
export function nudgeFree(doc: EditorDoc, ids: ReadonlySet<string>, step: GridPoint): EditorDoc {
  // A component just placed has no wire yet: only its position changes. (Moving it with
  // `moveItems` would wire it to the pins it touched where it was dropped.)
  let out = doc;
  for (let i = 0; i < MAX_NUDGES; i++) {
    if (overlappingPairs(out, ids).size === 0) return out;
    out = {
      ...out,
      components: out.components.map((c) =>
        ids.has(c.id) ? { ...c, position: shift(c.position, step) } : c,
      ),
    };
  }
  return doc;
}

// --- Ids and names --------------------------------------------------------------------------

/** Next value of the form `${prefix}${n}`, one above the highest existing n (case-insensitive). */
export function nextIndexed(prefix: string, existing: Iterable<string>): string {
  const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\d+)$`, "i");
  let max = 0;
  for (const value of existing) {
    const m = re.exec(value);
    if (m?.[1]) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${max + 1}`;
}

/** Prefix of the subcircuits (op-amps): their name is free, `U1` as in LTspice (#417). */
const SUBCIRCUIT_PREFIX = "X";

/**
 * The element name in the netlist: an op-amp called `U1` is `XU1`, one called `X1` stays `X1`.
 * Same rule as the backend (`spice_name`, docs/format-schema.md).
 */
export function spiceName(name: string, prefix: string | null): string {
  return prefix === SUBCIRCUIT_PREFIX && !name.toUpperCase().startsWith(SUBCIRCUIT_PREFIX)
    ? SUBCIRCUIT_PREFIX + name
    : name;
}

/** The prefix of a component type, or null when the type is unknown or has no name. */
function prefixOf(type: string): string | null {
  try {
    return getDef(type).prefix;
  } catch {
    return null;
  }
}

/** Netlist names of the named components (upper case: SPICE ignores case), except `exceptId`. */
function netlistNames(doc: EditorDoc, exceptId?: string): Set<string> {
  const names = new Set<string>();
  for (const c of doc.components) {
    if (c.id !== exceptId && c.name) names.add(spiceName(c.name, prefixOf(c.type)).toUpperCase());
  }
  return names;
}

/**
 * Next free name for a component whose type has `prefix`: R1, R2…, and for a subcircuit its
 * `nameLetter` (U1, U2… for an op-amp, T1, T2… for a transformer), as in LTspice. `names` are the
 * names already used and `taken` their netlist names: `U1` is not free next to an op-amp `XU1`.
 */
function nextComponentName(
  prefix: string,
  nameLetter: string | undefined,
  names: Iterable<string>,
  taken: ReadonlySet<string>,
): string {
  const letter = prefix !== SUBCIRCUIT_PREFIX ? prefix : (nameLetter ?? "U");
  let name = nextIndexed(letter, names);
  let n = Number(name.slice(letter.length));
  while (taken.has(spiceName(name, prefix).toUpperCase())) name = `${letter}${++n}`;
  return name;
}

const allIds = (doc: EditorDoc): string[] => [
  ...doc.components.map((c) => c.id),
  ...doc.wires.map((w) => w.id),
  ...doc.junctions.map((j) => j.id),
  ...doc.texts.map((t) => t.id),
];

/** Ids of every item of the document: components, wires, junctions and texts. */
export const docIds = allIds;

// --- Operations -----------------------------------------------------------------------------

export interface Placement {
  type: string;
  position: GridPoint;
  rotation: Rotation;
  mirror: boolean;
  /** Values set over the defaults of the type (a model chosen in the component search, #655). */
  params?: Readonly<Record<string, string>>;
}

/**
 * Adds a component with default parameters, except those given in `p.params` (if still offered,
 * for a choice); returns the new doc and the new component id.
 */
export function addComponent(doc: EditorDoc, p: Placement): { doc: EditorDoc; id: string } {
  const { params: chosen, ...placement } = p;
  const def = getDef(placement.type);
  const id = nextIndexed("c", allIds(doc));
  const names = doc.components.flatMap((c) => (c.name ? [c.name] : []));
  // A chosen value that is no longer offered (a model whose file was removed or replaced since
  // it was chosen) gives way to the default.
  const offered = (name: string, value: string) => {
    const options = def.params.find((param) => param.name === name)?.options ?? [];
    return options.length === 0 || options.some((o) => o.value === value);
  };
  const params = {
    ...Object.fromEntries(def.params.map((param) => [param.name, param.default])),
    ...Object.fromEntries(Object.entries(chosen ?? {}).filter(([name, v]) => offered(name, v))),
  };
  const component: PlacedComponent = {
    id,
    params,
    ...placement,
    position: { ...placement.position },
  };
  if (def.prefix !== null) {
    component.name = nextComponentName(def.prefix, def.nameLetter, names, netlistNames(doc));
  }
  return { doc: { ...doc, components: [...doc.components, component] }, id };
}

/** Adds a free text; returns the new doc and the new text id. */
export function addText(
  doc: EditorDoc,
  position: GridPoint,
  content: string,
): { doc: EditorDoc; id: string } {
  const id = nextIndexed("t", allIds(doc));
  const text: EditorText = { id, position: { ...position }, content };
  return { doc: { ...doc, texts: [...doc.texts, text] }, id };
}

/**
 * Sets some style fields of a free text (#375). A field set back to its default is left out of
 * the text, so the file stays as small as before. Returns `doc` itself when nothing changes.
 */
export function setTextStyle(doc: EditorDoc, id: string, patch: Partial<TextStyle>): EditorDoc {
  const text = doc.texts.find((t) => t.id === id);
  if (!text) return doc;
  const next: EditorText = { ...text, ...patch };
  for (const key of Object.keys(TEXT_STYLE_DEFAULTS) as (keyof TextStyle)[]) {
    if (next[key] === TEXT_STYLE_DEFAULTS[key]) delete next[key];
  }
  const same = (Object.keys(TEXT_STYLE_DEFAULTS) as (keyof TextStyle)[]).every(
    (key) => (next[key] ?? TEXT_STYLE_DEFAULTS[key]) === textStyle(text)[key],
  );
  if (same) return doc;
  return { ...doc, texts: doc.texts.map((t) => (t.id === id ? next : t)) };
}

/** Changes the content of a free text (cut to `TEXT_MAX_LENGTH`). */
export function setTextContent(doc: EditorDoc, id: string, content: string): EditorDoc {
  const clipped = content.slice(0, TEXT_MAX_LENGTH);
  const text = doc.texts.find((t) => t.id === id);
  if (!text || text.content === clipped) return doc;
  return { ...doc, texts: doc.texts.map((t) => (t.id === id ? { ...t, content: clipped } : t)) };
}

function updateComponents(
  doc: EditorDoc,
  ids: ReadonlySet<string>,
  update: (c: PlacedComponent) => PlacedComponent,
): EditorDoc {
  return {
    ...doc,
    components: doc.components.map((c) => (ids.has(c.id) ? update(c) : c)),
  };
}

// --- Keeping wires orthogonal -----------------------------------------------------------------

const isDiagonal = (a: GridPoint, b: GridPoint): boolean => a.x !== b.x && a.y !== b.y;

/**
 * Makes every wire orthogonal (#346): a segment that is neither horizontal nor vertical gets a
 * bend, horizontal first. The editor never draws one, but a file written by hand or by another
 * tool may hold one. Returns `doc` itself when every wire is already orthogonal.
 */
export function straightenWires(doc: EditorDoc): EditorDoc {
  let changed = false;
  const wires = doc.wires.map((w) => {
    const path = wirePath(doc, w);
    if (!path.some((p, i) => i > 0 && isDiagonal(path[i - 1] as GridPoint, p))) return w;
    changed = true;
    const points: GridPoint[] = [];
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1] as GridPoint;
      const b = path[i] as GridPoint;
      if (isDiagonal(a, b)) points.push({ x: b.x, y: a.y });
      if (i < path.length - 1) points.push({ ...b });
    }
    return { ...w, points };
  });
  return changed ? { ...doc, wires } : doc;
}

/**
 * Moves the bend next to a wire end that went from `oldEnd` to `newEnd`, so the segment between
 * them keeps its direction: a horizontal segment keeps the end's y, a vertical one its x. The
 * direction is read on `original` (the bend before any change), the result built from `bend`.
 */
function followEnd(
  bend: GridPoint,
  original: GridPoint,
  oldEnd: GridPoint,
  newEnd: GridPoint,
): GridPoint {
  if (original.y === oldEnd.y && original.x !== oldEnd.x) return { x: bend.x, y: newEnd.y };
  if (original.x === oldEnd.x && original.y !== oldEnd.y) return { x: newEnd.x, y: bend.y };
  return bend;
}

/** Adds a corner (horizontal then vertical) inside every diagonal segment of `path`. */
function squarePath(path: readonly GridPoint[]): GridPoint[] {
  const out: GridPoint[] = [];
  for (const p of path) {
    const last = out[out.length - 1];
    if (last && isDiagonal(last, p)) out.push({ x: p.x, y: last.y });
    out.push({ ...p });
  }
  return out;
}

/**
 * New bends of a wire whose ends moved from `a0`/`b0` to `a1`/`b1`, so that no segment becomes
 * diagonal. Both ends moved by the same amount: the whole wire is translated. Otherwise the
 * bends next to a moved end follow it, a corner is added where that is not enough, and bends left
 * useless (repeated or aligned) are removed.
 */
export function realignedBends(
  bends: readonly GridPoint[],
  a0: GridPoint,
  b0: GridPoint,
  a1: GridPoint,
  b1: GridPoint,
): GridPoint[] {
  const da = { x: a1.x - a0.x, y: a1.y - a0.y };
  const db = { x: b1.x - b0.x, y: b1.y - b0.y };
  if (da.x === db.x && da.y === db.y) return bends.map((p) => ({ x: p.x + da.x, y: p.y + da.y }));

  // Work on the simplified path, so consecutive segments always alternate direction.
  // A single bend follows the start for one coordinate and the end for the other.
  const original = simplifyPath([a0, ...bends, b0]).slice(1, -1);
  const inner = original.map((p) => ({ ...p }));
  const n = inner.length;
  const first = original[0];
  const last = original[n - 1];
  if (first && !samePoint(a0, a1)) inner[0] = followEnd(inner[0] ?? first, first, a0, a1);
  if (last && !samePoint(b0, b1)) inner[n - 1] = followEnd(inner[n - 1] ?? last, last, b0, b1);
  return simplifyPath(squarePath([a1, ...inner, b1])).slice(1, -1);
}

/**
 * Re-aligns the wires whose ends moved between `before` and `after` (a component was moved,
 * rotated or mirrored), so that every wire stays horizontal / vertical. Other wires are kept as is.
 */
export function realignWires(before: EditorDoc, after: EditorDoc): EditorDoc {
  let changed = false;
  const wires = after.wires.map((w) => {
    const a0 = endPosition(before, w.from);
    const b0 = endPosition(before, w.to);
    if (samePoint(a0, endPosition(after, w.from)) && samePoint(b0, endPosition(after, w.to))) {
      return w;
    }
    changed = true;
    return realignWire(after, w, w.points, a0, b0);
  });
  return changed ? { ...after, wires } : after;
}

/**
 * Direction (one grid step) in which a wire leaves the pin `end` is attached to: away from the
 * middle of its component. Null for a junction, a free end, or a pin in the middle (ground).
 */
export function outward(doc: EditorDoc, end: WireEnd): GridPoint | null {
  if (!("comp" in end)) return null;
  const c = doc.components.find((comp) => comp.id === end.comp);
  if (!c) return null;
  const p = pinPosition(c, end.pin);
  const dx = p.x - c.position.x;
  const dy = p.y - c.position.y;
  if (dx !== 0 && Math.abs(dx) >= Math.abs(dy)) return { x: Math.sign(dx), y: 0 };
  if (dy !== 0) return { x: 0, y: Math.sign(dy) };
  return null;
}

/**
 * `w` in `after`, re-aligned on its ends that moved from `a0`/`b0` (see `realignedBends`), with
 * `bends` as its bends before the move. If the re-aligned wire runs into a component, it is routed
 * again around the components, leaving its pins outwards (#125); if there is no such route, the
 * re-aligned one is kept.
 */
function realignWire(
  after: EditorDoc,
  w: EditorWire,
  bends: readonly GridPoint[],
  a0: GridPoint,
  b0: GridPoint,
  through?: ReadonlySet<string>,
): EditorWire {
  const a1 = endPosition(after, w.from);
  const b1 = endPosition(after, w.to);
  const points = realignedBends(bends, a0, b0, a1, b1);
  if (!pathBlocked(after, [a1, ...points, b1], through)) return { ...w, points };
  const route = routeBetween(after, a1, b1, outward(after, w.from), outward(after, w.to));
  return { ...w, points: route ? simplifyPath(route).slice(1, -1) : points };
}

// --- Editing part of a wire ---------------------------------------------------------------------

/**
 * A bend or a straight segment of a wire, as indexes in its simplified path (`partPath`): bend
 * `index` is the point `path[index]` (never an end), segment `index` goes from `path[index]` to
 * `path[index + 1]`.
 */
export interface WirePart {
  wire: string;
  kind: "bend" | "segment";
  index: number;
}

/** Distance (grid units) under which a press on a wire picks a bend rather than a segment. */
export const BEND_PICK_RADIUS = 0.4;

/** Path of a wire without repeated or aligned points: the one wire parts index into. */
export function partPath(doc: EditorDoc, w: EditorWire): GridPoint[] {
  return simplifyPath(wirePath(doc, w));
}

function distanceToSegment(p: GridPoint, a: GridPoint, b: GridPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** The bend or segment of wire `wireId` closest to `p` (grid units, not rounded). */
export function wirePartAt(doc: EditorDoc, wireId: string, p: GridPoint): WirePart | null {
  const w = doc.wires.find((wire) => wire.id === wireId);
  if (!w) return null;
  const path = partPath(doc, w);
  for (let i = 1; i + 1 < path.length; i++) {
    const bend = path[i] as GridPoint;
    if (Math.hypot(p.x - bend.x, p.y - bend.y) <= BEND_PICK_RADIUS) {
      return { wire: wireId, kind: "bend", index: i };
    }
  }
  let best: WirePart | null = null;
  let bestDistance = Infinity;
  for (let i = 0; i + 1 < path.length; i++) {
    const d = distanceToSegment(p, path[i] as GridPoint, path[i + 1] as GridPoint);
    if (d < bestDistance) {
      bestDistance = d;
      best = { wire: wireId, kind: "segment", index: i };
    }
  }
  return best;
}

/** Points of a wire part (one for a bend, two for a segment), or null if it no longer exists. */
export function wirePartPoints(doc: EditorDoc, part: WirePart): GridPoint[] | null {
  const w = doc.wires.find((wire) => wire.id === part.wire);
  if (!w) return null;
  const path = partPath(doc, w);
  const last = path.length - 1;
  if (part.kind === "bend") {
    const p = path[part.index];
    return p && part.index > 0 && part.index < last ? [p] : null;
  }
  const a = path[part.index];
  const b = path[part.index + 1];
  return a && b ? [a, b] : null;
}

function withPath(doc: EditorDoc, wireId: string, path: readonly GridPoint[]): EditorDoc {
  const points = simplifyPath(squarePath(path)).slice(1, -1);
  const w = doc.wires.find((wire) => wire.id === wireId);
  const same =
    w?.points.length === points.length && w.points.every((p, i) => samePoint(p, points[i] ?? p));
  if (same) return doc;
  return {
    ...doc,
    wires: doc.wires.map((w) => (w.id === wireId ? { ...w, points } : w)),
  };
}

/**
 * Moves a wire part so it goes through `target` (grid units), keeping the wire orthogonal and its
 * ends where they are. A bend moves to `target` and its neighbouring bends follow. A segment moves
 * across its direction to `target` (a horizontal one up or down), and slides along it by as much
 * as `target` is from `grab`, the point it was grabbed at (#261): its neighbours then follow,
 * staying parallel to themselves. Where a point that should move is a wire end, which cannot, a
 * corner is added next to it. Useless bends are removed afterwards.
 */
export function moveWirePart(
  doc: EditorDoc,
  part: WirePart,
  target: GridPoint,
  grab: GridPoint = target,
): EditorDoc {
  const w = doc.wires.find((wire) => wire.id === part.wire);
  if (!w || !wirePartPoints(doc, part)) return doc;
  const path = partPath(doc, w).map((p) => ({ ...p }));
  const last = path.length - 1;
  const isEnd = (i: number) => i === 0 || i === last;

  if (part.kind === "bend") {
    const i = part.index;
    const old = path[i] as GridPoint;
    for (const j of [i - 1, i + 1]) {
      const n = path[j] as GridPoint;
      if (isEnd(j)) continue;
      if (n.y === old.y) n.y = target.y;
      else n.x = target.x;
    }
    // A wire end cannot follow: add a corner between it and the bend, turning so the wire
    // crosses the bend at a right angle instead of folding back on itself.
    const prev = path[i - 1] as GridPoint;
    const next = path[i + 1] as GridPoint;
    let before = [prev];
    if (isDiagonal(prev, target)) {
      // Leaving horizontally: arrive vertically, and the other way round.
      const nextHorizontal = next.y === target.y && next.x !== target.x;
      before = [prev, nextHorizontal ? { x: target.x, y: prev.y } : { x: prev.x, y: target.y }];
    }
    let after = [next];
    if (isDiagonal(target, next)) {
      const arrival = before[before.length - 1] as GridPoint;
      const arrivesHorizontal = arrival.y === target.y;
      after = [arrivesHorizontal ? { x: target.x, y: next.y } : { x: next.x, y: target.y }, next];
    }
    return withPath(doc, w.id, [
      ...path.slice(0, i - 1),
      ...before,
      { ...target },
      ...after,
      ...path.slice(i + 2),
    ]);
  }

  const i = part.index;
  const a = path[i] as GridPoint;
  const b = path[i + 1] as GridPoint;
  const horizontal = a.y === b.y;
  // Along the segment: its two ends and the bends at the far end of its neighbours.
  const slide = horizontal ? { x: target.x - grab.x, y: 0 } : { x: 0, y: target.y - grab.y };
  const sliding = slide.x !== 0 || slide.y !== 0;
  const slid = (p: GridPoint): GridPoint => shift(p, slide);
  const across = (p: GridPoint): GridPoint =>
    horizontal ? { x: p.x, y: target.y } : { x: target.x, y: p.y };
  /** Points standing for `path[j]` once moved, in path order (a wire end stays and gets a bend). */
  const segmentEnd = (j: number): GridPoint[] => {
    const p = path[j] as GridPoint;
    // A segment end that is a wire end keeps its column (or row): the slide only makes the
    // segment longer or shorter there, so it never goes back over the pin it leaves.
    if (!isEnd(j)) return [slid(across(p))];
    return j === 0 ? [p, across(p)] : [across(p), p];
  };
  const neighbourEnd = (j: number, towards: GridPoint): GridPoint[] => {
    const p = path[j] as GridPoint;
    if (!isEnd(j)) return [slid(p)];
    // The wire end stays: the wire first leaves it one step the way it did, then turns.
    const step = {
      x: p.x + Math.sign(towards.x - p.x),
      y: p.y + Math.sign(towards.y - p.y),
    };
    return j === 0 ? [p, step, slid(step)] : [slid(step), step, p];
  };
  const prev = i - 1 >= 0 && sliding ? neighbourEnd(i - 1, a) : null;
  const next = i + 2 <= last && sliding ? neighbourEnd(i + 2, b) : null;
  const moved = [
    ...path.slice(0, prev ? i - 1 : i),
    ...(prev ?? []),
    ...segmentEnd(i),
    ...segmentEnd(i + 1),
    ...(next ?? []),
    ...path.slice(next ? i + 3 : i + 2),
  ];
  // A slide that would run the wire into a component is dropped: the segment only moves across.
  if (sliding && pathBlocked(doc, simplifyPath(squarePath(moved)))) {
    const plain = moveWirePart(doc, part, target);
    const plainWire = plain.wires.find((x) => x.id === w.id);
    if (plainWire && !pathBlocked(plain, wirePath(plain, plainWire))) return plain;
  }
  return withPath(doc, w.id, moved);
}

/**
 * Removes one segment of a wire: the wire is cut in two around it, each remaining piece keeping
 * its attached end and getting a free end where the segment was. A piece reduced to a single
 * point disappears, so removing the only segment removes the whole wire. Junctions left with
 * fewer than three wires are cleaned up (see `cleanJunctions`).
 */
export function deleteSegment(doc: EditorDoc, part: WirePart): EditorDoc {
  const w = doc.wires.find((wire) => wire.id === part.wire);
  if (!w || part.kind !== "segment" || !wirePartPoints(doc, part)) return doc;
  const path = partPath(doc, w);
  const i = part.index;
  const a = path[i] as GridPoint;
  const b = path[i + 1] as GridPoint;
  const pieces: EditorWire[] = [];
  // Before the segment: from the original start to a free end at `a`.
  if (i > 0) pieces.push({ ...w, to: { ...a }, points: path.slice(1, i).map((p) => ({ ...p })) });
  // After it: from a free end at `b` to the original end (a new id if the first piece kept it).
  if (i + 1 < path.length - 1) {
    const id = pieces.length > 0 ? nextIndexed("w", allIds(doc)) : w.id;
    const points = path.slice(i + 2, -1).map((p) => ({ ...p }));
    pieces.push({ ...w, id, from: { ...b }, points });
  }
  const cut = {
    ...doc,
    wires: doc.wires.flatMap((wire) => (wire.id === w.id ? pieces : [wire])),
  };
  return cleanJunctions(cut, junctionsOf([w]));
}

/** Ids of the junctions the ends of these wires are attached to. */
function junctionsOf(wires: readonly EditorWire[]): Set<string> {
  const ids = new Set<string>();
  for (const w of wires) {
    for (const end of [w.from, w.to]) if ("junction" in end) ids.add(end.junction);
  }
  return ids;
}

/** `w` turned around: from its `to` end to its `from` end. */
const reversed = (w: EditorWire): EditorWire => ({
  ...w,
  from: w.to,
  to: w.from,
  points: [...w.points].reverse(),
});

/**
 * Removes the junctions (among `ids`) that no longer join three wires, so no dot is left where
 * nothing meets any more. A junction with one wire end (or none) goes, and that end becomes a
 * free end in the same place. A junction between exactly two wires goes too: both wires are
 * merged into one going through its position (the first one keeps its id, unless the other one is
 * `keep`). A merge that would give a wire looping back to where it starts is not done, and the
 * junction is kept.
 */
export function cleanJunctions(doc: EditorDoc, ids: ReadonlySet<string>, keep?: string): EditorDoc {
  let out = doc;
  for (const id of ids) {
    const junction = out.junctions.find((j) => j.id === id);
    if (!junction) continue;
    const onJunction = (end: WireEnd) => "junction" in end && end.junction === id;
    const attached = out.wires.filter((w) => onJunction(w.from) || onJunction(w.to));
    const ends = attached.reduce(
      (n, w) => n + (onJunction(w.from) ? 1 : 0) + (onJunction(w.to) ? 1 : 0),
      0,
    );
    if (ends >= 3) continue;
    const position = junction.position;
    const without = out.junctions.filter((j) => j.id !== id);

    if (ends === 2 && attached.length === 2) {
      const [first, second] = attached as [EditorWire, EditorWire];
      // Orient them first -> junction -> second.
      const a = onJunction(first.to) ? first : reversed(first);
      const b = onJunction(second.from) ? second : reversed(second);
      if (sameEnd(a.from, b.to)) continue;
      const points = simplifyPath([
        endPosition(out, a.from),
        ...a.points,
        position,
        ...b.points,
        endPosition(out, b.to),
      ]).slice(1, -1);
      const id = second.id === keep ? keep : first.id;
      const merged: EditorWire = { id, from: a.from, to: b.to, points };
      out = {
        ...out,
        junctions: without,
        wires: out.wires.flatMap((w) =>
          w.id === first.id ? [merged] : w.id === second.id ? [] : [w],
        ),
      };
      continue;
    }
    // A wire with both ends on the junction (a loop) is left as it is.
    if (ends === 2) continue;
    const free = (end: WireEnd): WireEnd => (onJunction(end) ? { ...position } : end);
    out = {
      ...out,
      junctions: without,
      wires: out.wires.map((w) =>
        attached.includes(w) ? { ...w, from: free(w.from), to: free(w.to) } : w,
      ),
    };
  }
  return out;
}

/** A wire of zero length: both ends at the same point, no bend in between. */
const isPoint = (doc: EditorDoc, w: EditorWire): boolean =>
  wirePath(doc, w).every((p, _, path) => samePoint(p, path[0] as GridPoint));

/**
 * Turns every point contact of the schematic into a connection of the document (#255, #256).
 * The backend only knows wire ends attached to a pin or a junction (no geometry, see
 * docs/format-schema.md), so what touches on screen must be attached:
 * - a junction lying on a pin: its wires are attached to the pin instead, and it goes;
 * - a junction lying on another junction: both become one;
 * - a free wire end lying on a pin or a junction: attached to it (a pin first);
 * - free ends of different wires at the same point: two wires are merged into one, three or more
 *   meet at a new junction (#291);
 * - a pin lying on another pin: a wire of zero length joins them, unless wires already do (the
 *   same contact wire as `moveItems` adds, #124).
 * A wire then joining a point to itself, or of zero length with a free end, connects nothing and
 * is removed. Wires merely passing over a pin are left alone (see `connectPinsOnWires`). Returns
 * `doc` itself when nothing touches without being connected.
 */
export function normalizeContacts(doc: EditorDoc): EditorDoc {
  const key = (p: GridPoint) => `${p.x},${p.y}`;
  /** Pins by position, in the order of the components. */
  const pinsAt = new Map<string, { comp: string; pin: string }[]>();
  for (const c of doc.components) {
    for (const pin of getDef(c.type).pins) {
      const k = key(toWorld(pin, c));
      pinsAt.set(k, [...(pinsAt.get(k) ?? []), { comp: c.id, pin: pin.name }]);
    }
  }
  // 1. Junctions on a pin or on an earlier junction: what replaces them.
  const replaced = new Map<string, WireEnd>();
  const junctionAt = new Map<string, string>();
  for (const j of doc.junctions) {
    const k = key(j.position);
    const pin = pinsAt.get(k)?.[0];
    const first = junctionAt.get(k);
    if (pin) replaced.set(j.id, pin);
    else if (first) replaced.set(j.id, { junction: first });
    else junctionAt.set(k, j.id);
  }
  // 2. Ends attached to a replaced junction, or free on a pin or a junction.
  const attach = (end: WireEnd): WireEnd => {
    if ("junction" in end) return replaced.get(end.junction) ?? end;
    if ("comp" in end) return end;
    const k = key(end);
    const pin = pinsAt.get(k)?.[0];
    if (pin) return pin;
    const junction = junctionAt.get(k);
    return junction ? { junction } : end;
  };
  let changed = replaced.size > 0;
  let wires = doc.wires.map((w) => {
    const from = attach(w.from);
    const to = attach(w.to);
    if (from === w.from && to === w.to) return w;
    changed = true;
    return { ...w, from, to };
  });
  const taken = allIds(doc);
  // 2b. Free ends of different wires meeting where there is no pin or junction (#291): joined by
  //     a new junction, which `cleanJunctions` turns into a single wire when only two meet.
  const isFree = (end: WireEnd): end is GridPoint => !("comp" in end) && !("junction" in end);
  const freeWiresAt = new Map<string, Set<string>>();
  for (const w of wires) {
    for (const end of [w.from, w.to]) {
      if (!isFree(end)) continue;
      const k = key(end);
      freeWiresAt.set(k, (freeWiresAt.get(k) ?? new Set()).add(w.id));
    }
  }
  const meeting = new Map<string, string>();
  const added: EditorJunction[] = [];
  for (const [k, ids] of freeWiresAt) {
    if (ids.size < 2) continue;
    const id = nextIndexed("j", taken);
    taken.push(id);
    meeting.set(k, id);
    const [x, y] = k.split(",").map(Number) as [number, number];
    added.push({ id, position: { x, y } });
  }
  if (added.length > 0) {
    const join = (end: WireEnd): WireEnd => {
      const junction = isFree(end) ? meeting.get(key(end)) : undefined;
      return junction ? { junction } : end;
    };
    wires = wires.map((w) => ({ ...w, from: join(w.from), to: join(w.to) }));
    changed = true;
  }
  // 3. Pins on pins: join each one to the first pin there, unless wires already join them (a
  //    contact wire would then close a loop of wires, see `removeHiddenWires`).
  const groups = wireGroups(wires);
  for (const [first, ...others] of pinsAt.values()) {
    for (const other of others) {
      if (!first || !groups.union(pinKey(first.comp, first.pin), pinKey(other.comp, other.pin))) {
        continue;
      }
      const id = nextIndexed("w", taken);
      taken.push(id);
      wires = [...wires, { id, from: first, to: other, points: [] }];
      changed = true;
    }
  }
  // 4. Wires that connect nothing any more.
  const junctions = [...doc.junctions.filter((j) => !replaced.has(j.id)), ...added];
  const attached = { ...doc, junctions, wires };
  const useless = (w: EditorWire) =>
    sameEnd(w.from, w.to) || (isPoint(attached, w) && (isFree(w.from) || isFree(w.to)));
  const dropped = wires.filter(useless);
  if (dropped.length === 0 && added.length === 0) return changed ? attached : doc;
  return cleanJunctions(
    { ...attached, wires: wires.filter((w) => !useless(w)) },
    new Set([...junctionsOf(dropped), ...added.map((j) => j.id)]),
  );
}

/** A stretch of wire on a line: from `lo` to `hi` along it. */
interface Stretch {
  line: string;
  lo: number;
  hi: number;
}

/**
 * The stretches a wire's path covers, each line once (a wire that runs twice over the same stretch
 * covers it once). A horizontal segment lies on its row, a vertical one on its column. A segment
 * that is neither (`straightenWires` adds a bend to it, #346) is a line of its own, which only
 * the same segment covers. Working on stretches rather than grid steps keeps the cost independent
 * of the wires' lengths (#497).
 */
function wireStretches(doc: EditorDoc, w: EditorWire): Stretch[] {
  const byLine = new Map<string, [number, number][]>();
  const path = wirePath(doc, w);
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i] as GridPoint;
    const b = path[i + 1] as GridPoint;
    if (samePoint(a, b)) continue;
    let line: string;
    let range: [number, number];
    if (isDiagonal(a, b)) {
      const [u, v] = a.x < b.x ? [a, b] : [b, a];
      line = `d${u.x},${u.y}-${v.x},${v.y}`;
      range = [0, 1];
    } else if (a.y === b.y) {
      line = `h${a.y}`;
      range = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
    } else {
      line = `v${a.x}`;
      range = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    }
    byLine.set(line, [...(byLine.get(line) ?? []), range]);
  }
  const out: Stretch[] = [];
  for (const [line, ranges] of byLine) {
    ranges.sort((r, s) => r[0] - s[0]);
    let [lo, hi] = ranges[0] as [number, number];
    for (const [l, h] of ranges.slice(1)) {
      if (l > hi) {
        out.push({ line, lo, hi });
        lo = l;
      }
      hi = Math.max(hi, h);
    }
    out.push({ line, lo, hi });
  }
  return out;
}

/**
 * How many wires cover each piece of each line: `cuts` are the ends of all the stretches on the
 * line, sorted, and `count[i]` is the number of wires covering the piece from `cuts[i]` to
 * `cuts[i + 1]`.
 */
function lineCoverage(stretches: Iterable<Stretch[]>) {
  const lines = new Map<string, Stretch[]>();
  for (const list of stretches) {
    for (const s of list) lines.set(s.line, [...(lines.get(s.line) ?? []), s]);
  }
  const coverage = new Map<string, { index: Map<number, number>; count: number[] }>();
  for (const [line, list] of lines) {
    const cuts = [...new Set(list.flatMap((s) => [s.lo, s.hi]))].sort((a, b) => a - b);
    const index = new Map(cuts.map((c, i) => [c, i]));
    const count = cuts.map(() => 0);
    for (const s of list) {
      count[index.get(s.lo) as number]! += 1;
      count[index.get(s.hi) as number]! -= 1;
    }
    for (let i = 1; i < count.length; i++) count[i]! += count[i - 1]!;
    coverage.set(line, { index, count });
  }
  return coverage;
}

/**
 * Removes the wires that cannot be seen and connect nothing new (#259): those lying entirely
 * under other wires (a wire of zero length included) whose two ends are already joined by the
 * other wires. Moving a component along a wire can leave such duplicates. A wire that can be seen
 * is never removed, even if it closes a loop of wires: the user drew it (see `closesWireLoop`).
 * Junctions left with fewer than three wires are cleaned up. Returns `doc` itself when there is
 * nothing to remove.
 */
export function removeHiddenWires(doc: EditorDoc): EditorDoc {
  const stretches = new Map(doc.wires.map((w) => [w.id, wireStretches(doc, w)]));
  const coverage = lineCoverage(stretches.values());
  // Hidden: every piece of the wire is covered by at least one other wire as well.
  const covered = (s: Stretch) => {
    const { index, count } = coverage.get(s.line)!;
    for (let i = index.get(s.lo)!; i < index.get(s.hi)!; i++) if (count[i]! < 2) return false;
    return true;
  };
  const hiddenIds = new Set(
    doc.wires.filter((w) => (stretches.get(w.id) ?? []).every(covered)).map((w) => w.id),
  );
  const hidden = (w: EditorWire) => hiddenIds.has(w.id);
  // The wires that can be seen first: a hidden one goes when they already join its ends.
  const groups = new WireGroups();
  const dropped = new Set<string>();
  for (const w of [...doc.wires.filter((x) => !hidden(x)), ...doc.wires.filter(hidden)]) {
    if (!groups.addWire(w) && hidden(w)) dropped.add(w.id);
  }
  if (dropped.size === 0) return doc;
  const removed = doc.wires.filter((w) => dropped.has(w.id));
  return cleanJunctions(
    { ...doc, wires: doc.wires.filter((w) => !dropped.has(w.id)) },
    junctionsOf(removed),
  );
}

/**
 * The stretch two horizontal (or two vertical) segments share, when it has a length: null if
 * they only touch or cross at a point, are not aligned, or are diagonal.
 */
function sharedStretch(
  a1: GridPoint,
  a2: GridPoint,
  b1: GridPoint,
  b2: GridPoint,
): [GridPoint, GridPoint] | null {
  const horizontal = a1.y === a2.y && b1.y === b2.y && a1.y === b1.y;
  const vertical = a1.x === a2.x && b1.x === b2.x && a1.x === b1.x;
  if (!horizontal && !vertical) return null;
  const axis = horizontal ? "x" : "y";
  const lo = Math.max(Math.min(a1[axis], a2[axis]), Math.min(b1[axis], b2[axis]));
  const hi = Math.min(Math.max(a1[axis], a2[axis]), Math.max(b1[axis], b2[axis]));
  if (hi <= lo) return null;
  return horizontal
    ? [
        { x: lo, y: a1.y },
        { x: hi, y: a1.y },
      ]
    : [
        { x: a1.x, y: lo },
        { x: a1.x, y: hi },
      ];
}

/** The first two wires that run over each other on a length, and the stretch they share. */
function firstOverlap(
  doc: EditorDoc,
): { a: string; b: string; ends: [GridPoint, GridPoint] } | null {
  const paths = doc.wires.map((w) => wirePath(doc, w));
  for (let i = 0; i < paths.length; i++) {
    const pa = paths[i] as GridPoint[];
    for (let j = i + 1; j < paths.length; j++) {
      const pb = paths[j] as GridPoint[];
      for (let k = 0; k + 1 < pa.length; k++) {
        for (let m = 0; m + 1 < pb.length; m++) {
          const ends = sharedStretch(
            pa[k] as GridPoint,
            pa[k + 1] as GridPoint,
            pb[m] as GridPoint,
            pb[m + 1] as GridPoint,
          );
          if (ends) {
            return { a: (doc.wires[i] as EditorWire).id, b: (doc.wires[j] as EditorWire).id, ends };
          }
        }
      }
    }
  }
  return null;
}

/**
 * Merges wires that run over each other on a length (#418), as LTspice files often draw them: the
 * shared stretch is kept once, and the wires are cut at both ends of it, so they meet at a
 * junction where they part. They already touch, so they are on the same node: the circuit does
 * not change, only the drawing. Wires that cross at one point are left alone. Returns `doc`
 * itself when no two wires overlap; applying it twice changes nothing more.
 */
export function mergeOverlappingWires(doc: EditorDoc): EditorDoc {
  let out = doc;
  // Each round removes one stretch; the bound only guards against a case not foreseen.
  for (let round = 0; round < 1000; round++) {
    const found = firstOverlap(out);
    if (!found) return out;
    const next = mergeStretch(out, found.a, found.b, found.ends);
    if (!next) return out;
    out = next;
  }
  return out;
}

/** Cuts both wires at the ends of the shared stretch and drops the copy of it in the second. */
function mergeStretch(
  doc: EditorDoc,
  aId: string,
  bId: string,
  ends: readonly [GridPoint, GridPoint],
): EditorDoc | null {
  let out = doc;
  const created: string[] = [];
  const pieces = { [aId]: [aId], [bId]: [bId] } as Record<string, string[]>;
  for (const id of [aId, bId]) {
    for (const cut of ends) {
      const holder = (pieces[id] as string[]).find((pieceId) => {
        const w = out.wires.find((x) => x.id === pieceId);
        if (!w) return false;
        const path = wirePath(out, w);
        const inside =
          !samePoint(cut, path[0] as GridPoint) &&
          !samePoint(cut, path[path.length - 1] as GridPoint);
        return (
          inside &&
          path.some((q, i) => i + 1 < path.length && onSegment(cut, q, path[i + 1] as GridPoint))
        );
      });
      if (!holder) continue;
      const before = new Set(out.wires.map((w) => w.id));
      const split = splitWire(out, holder, cut);
      out = split.doc;
      created.push(split.junction);
      for (const w of out.wires) if (!before.has(w.id)) (pieces[id] as string[]).push(w.id);
    }
  }
  // The piece of the second wire that is exactly the shared stretch is the copy to drop.
  const exact = (pieceId: string) => {
    const w = out.wires.find((x) => x.id === pieceId);
    if (!w) return false;
    const path = wirePath(out, w);
    return (
      path.length === 2 &&
      ((samePoint(path[0] as GridPoint, ends[0]) && samePoint(path[1] as GridPoint, ends[1])) ||
        (samePoint(path[0] as GridPoint, ends[1]) && samePoint(path[1] as GridPoint, ends[0])))
    );
  };
  const copy = (pieces[bId] as string[]).find(exact);
  // Both wires have such a piece; if it cannot be found, leave the wires as they were.
  if (!copy || !(pieces[aId] as string[]).some(exact)) return null;
  const dropped = out.wires.find((w) => w.id === copy) as EditorWire;
  const joined = {
    ...out,
    wires: out.wires.filter((w) => w.id !== copy),
  };
  const touched = new Set([...created, ...junctionsOf([dropped])]);
  // Junctions at the same point become one; those left with fewer than three wires go.
  const attached = normalizeContacts(joined);
  return cleanJunctions(attached, touched);
}

/**
 * True if wire `wireId` joins two points that other wires already join: it only closes a loop
 * made of wires, which connects nothing new (#257). A wire between two pins of the same component
 * is not one of them: the component is then shorted (#262), which changes the circuit.
 */
export function closesWireLoop(doc: EditorDoc, wireId: string): boolean {
  const w = doc.wires.find((x) => x.id === wireId);
  return w !== undefined && !wireGroups(doc.wires, wireId).addWire(w);
}

/**
 * Removes several segments (see `deleteSegment`), of one or several wires. They are found again
 * by their end points after each cut, since cutting a wire changes the indexes of its parts.
 */
export function deleteSegments(doc: EditorDoc, parts: readonly WirePart[]): EditorDoc {
  const targets = parts.flatMap((part) => {
    const points = part.kind === "segment" ? wirePartPoints(doc, part) : null;
    return points ? [points as [GridPoint, GridPoint]] : [];
  });
  let out = doc;
  for (const [a, b] of targets) {
    for (const w of out.wires) {
      const path = partPath(out, w);
      const i = path.findIndex(
        (p, k) =>
          k + 1 < path.length &&
          onSegment(a, p, path[k + 1] as GridPoint) &&
          onSegment(b, p, path[k + 1] as GridPoint),
      );
      if (i < 0) continue;
      out = deleteSegment(out, { wire: w.id, kind: "segment", index: i });
      break;
    }
  }
  return out;
}

const shift = (p: GridPoint, d: GridPoint): GridPoint => ({ x: p.x + d.x, y: p.y + d.y });

export interface MoveOptions {
  /**
   * Ctrl + drag (#91): the wires attached to the moved components do not follow. Their ends get
   * free in place (where the pins were), and direct pin-to-pin connections are broken.
   */
  detach?: boolean;
  /**
   * The document at the start of the gesture (arrow keys held down, #462): a pin-to-pin contact
   * made since then was only passed over on the way, so it is dropped instead of being pulled
   * into a long wire. Contacts already there at the start are kept (#124).
   */
  since?: EditorDoc;
}

/** Wires joining pins `a` and `b` directly, either way round. */
const joins = (w: EditorWire, a: WireEnd, b: WireEnd): boolean =>
  (sameEnd(w.from, a) && sameEnd(w.to, b)) || (sameEnd(w.from, b) && sameEnd(w.to, a));

/**
 * Whether `w` is a contact between a pin of a component of `ids` and a pin of a component that
 * stays: a wire of zero length from pin to pin (see `contactWires`, `normalizeContacts`).
 */
function isContact(doc: EditorDoc, w: EditorWire, ids: ReadonlySet<string>): boolean {
  if (!("comp" in w.from) || !("comp" in w.to)) return false;
  return ids.has(w.from.comp) !== ids.has(w.to.comp) && w.points.length === 0 && isPoint(doc, w);
}

/** The contacts of `ids` that `since` had no wire for: they were made on the way (#462). */
function dropPassedContacts(doc: EditorDoc, ids: ReadonlySet<string>, since: EditorDoc): EditorDoc {
  const passed = (w: EditorWire) =>
    isContact(doc, w, ids) && !since.wires.some((old) => joins(old, w.from, w.to));
  const wires = doc.wires.filter((w) => !passed(w));
  return wires.length === doc.wires.length ? doc : { ...doc, wires };
}

/** Wire ends attached to components of `ids` become free ends where the pins are. */
function detachFrom(doc: EditorDoc, ids: ReadonlySet<string>): EditorDoc {
  const free = (end: WireEnd): WireEnd => {
    if (!("comp" in end) || !ids.has(end.comp)) return end;
    const c = doc.components.find((comp) => comp.id === end.comp);
    return c ? pinPosition(c, end.pin) : end;
  };
  return {
    ...doc,
    wires: doc.wires.map((w) => (ids.has(w.id) ? w : { ...w, from: free(w.from), to: free(w.to) })),
  };
}

/**
 * Adds a wire of zero length between each pin of a component of `ids` and the pin of another
 * component (not in `ids`) at the same point: once the component moves, this wire follows it like
 * the others, so a direct pin-to-pin connection is kept (#124).
 */
function contactWires(doc: EditorDoc, ids: ReadonlySet<string>, since?: EditorDoc): EditorDoc {
  const taken = allIds(doc);
  const wires: EditorWire[] = [];
  const joined = (a: WireEnd, b: WireEnd) => doc.wires.some((w) => joins(w, a, b));
  // Pins that touched only on the way (#462) are not kept together.
  const passed = (a: WireEnd, b: WireEnd) =>
    since !== undefined && !since.wires.some((w) => joins(w, a, b));
  for (const c of doc.components) {
    if (!ids.has(c.id)) continue;
    for (const pin of getDef(c.type).pins) {
      const p = toWorld(pin, c);
      for (const other of doc.components) {
        if (ids.has(other.id)) continue;
        for (const otherPin of getDef(other.type).pins) {
          if (!samePoint(toWorld(otherPin, other), p)) continue;
          const from = { comp: c.id, pin: pin.name };
          const to = { comp: other.id, pin: otherPin.name };
          if (joined(from, to) || passed(from, to)) continue;
          const id = nextIndexed("w", taken);
          taken.push(id);
          wires.push({ id, from, to, points: [] });
        }
      }
    }
  }
  return wires.length === 0 ? doc : { ...doc, wires: [...doc.wires, ...wires] };
}

/**
 * Moves components, junctions, texts and wires (by id) by `delta`, in grid units. A moved wire
 * takes its bends and free ends along. Wires attached to moved items on both sides are translated
 * whole; the others are re-aligned (see `realignWire`) so they stay connected and orthogonal,
 * unless `options.detach` leaves them where they are. A pin touching a pin of a component that
 * does not move gets a wire to it, so the connection is kept (none is left if they touch again),
 * unless they only touched since `options.since` (#462).
 */
export function moveItems(
  doc: EditorDoc,
  ids: ReadonlySet<string>,
  delta: GridPoint,
  { detach = false, since }: MoveOptions = {},
): EditorDoc {
  if ((delta.x === 0 && delta.y === 0) || ids.size === 0) return doc;
  if (detach) return moveWithWires(detachFrom(doc, ids), ids, delta);
  const kept = since ? dropPassedContacts(doc, ids, since) : doc;
  return moveWithWires(contactWires(kept, ids, since), ids, delta);
}

function moveWithWires(doc: EditorDoc, ids: ReadonlySet<string>, delta: GridPoint): EditorDoc {
  const moveEnd = (end: WireEnd): WireEnd =>
    "comp" in end || "junction" in end ? end : shift(end, delta);
  const after: EditorDoc = {
    components: doc.components.map((c) =>
      ids.has(c.id) ? { ...c, position: shift(c.position, delta) } : c,
    ),
    junctions: doc.junctions.map((j) =>
      ids.has(j.id) ? { ...j, position: shift(j.position, delta) } : j,
    ),
    wires: doc.wires.map((w) =>
      ids.has(w.id) ? { ...w, from: moveEnd(w.from), to: moveEnd(w.to) } : w,
    ),
    texts: doc.texts.map((t) => (ids.has(t.id) ? { ...t, position: shift(t.position, delta) } : t)),
    parameters: doc.parameters,
  };
  // Pins a re-aligned wire may run over: those its wires already reach (#259). Sliding a component
  // along a wire past another pin of the same node then keeps the wire straight, instead of making
  // it go round that pin; it is cut there below, which changes nothing in the circuit.
  const groups = wireGroups(doc.wires);
  const pinsByGroup = new Map<string, string[]>();
  for (const c of after.components) {
    for (const pin of getDef(c.type).pins) {
      const group = groups.find(pinKey(c.id, pin.name));
      const at = toWorld(pin, c);
      pinsByGroup.set(group, [...(pinsByGroup.get(group) ?? []), `${at.x},${at.y}`]);
    }
  }
  const through = (w: EditorWire) =>
    new Set(pinsByGroup.get(groups.find(endKey(w.from, w.id, "from"))) ?? []);
  const realigned = new Set<string>();
  /** Components with a pin some re-aligned wire may run over: the only ones it is cut at. */
  const sameNode = new Set<string>();
  const wires = after.wires.flatMap((w, i) => {
    const old = doc.wires[i] ?? w;
    const a1 = endPosition(after, w.from);
    const b1 = endPosition(after, w.to);
    // A moved wire is first carried along whole, then re-aligned to ends that did not follow.
    const carried = ids.has(w.id);
    const offset = carried ? delta : { x: 0, y: 0 };
    const bends = old.points.map((p) => shift(p, offset));
    const a0 = shift(endPosition(doc, old.from), offset);
    const b0 = shift(endPosition(doc, old.to), offset);
    if (samePoint(a0, a1) && samePoint(b0, b1)) return [carried ? { ...w, points: bends } : w];
    // Two pins brought together touch: the wire between them shrinks to a point and keeps them
    // connected (the backend only knows wires, #256).
    if ("comp" in w.from && "comp" in w.to && samePoint(a1, b1)) return [{ ...w, points: [] }];
    realigned.add(w.id);
    const own = through(w);
    const out = realignWire(after, w, bends, a0, b0, own);
    for (const c of after.components) {
      const onIt = getDef(c.type).pins.some((pin) => {
        const at = toWorld(pin, c);
        return own.has(`${at.x},${at.y}`);
      });
      if (onIt) sameNode.add(c.id);
    }
    return [out];
  });
  const moved = { ...after, wires };
  // A re-aligned wire running over a pin of its own node is attached to it there; the pieces
  // that then lie under other wires go when the document is tidied (`removeHiddenWires`).
  if (realigned.size === 0 || sameNode.size === 0) return moved;
  return connectPinsOnWires(moved, { comps: sameNode, wires: realigned });
}

export function moveComponent(doc: EditorDoc, id: string, position: GridPoint): EditorDoc {
  const moved = updateComponents(doc, new Set([id]), (c) => ({ ...c, position: { ...position } }));
  return realignWires(doc, moved);
}

/** Renames a component (the name is cut to `NAME_MAX_LENGTH`). */
export function renameComponent(doc: EditorDoc, id: string, name: string): EditorDoc {
  const clipped = name.slice(0, NAME_MAX_LENGTH);
  return updateComponents(doc, new Set([id]), (c) => ({ ...c, name: clipped }));
}

export function setParam(doc: EditorDoc, id: string, param: string, value: string): EditorDoc {
  return updateComponents(doc, new Set([id]), (c) => ({
    ...c,
    params: { ...c.params, [param]: value },
  }));
}

// --- Checks shown while editing ---------------------------------------------------------------
// The document accepts any value: the netlist module reports the same problems (MISSING_NAME,
// DUPLICATE_NAME, BAD_LABEL_NAME...). These checks only warn the user earlier. Texts in French.

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;

/**
 * Problem with the name of `c` (whose type has `prefix`), or null if it is fine. The name starts
 * with the prefix of its type, except for a subcircuit (op-amp): `U1` is free, the netlist
 * writes `XU1` (#417).
 */
export function nameProblem(doc: EditorDoc, c: PlacedComponent, prefix: string): string | null {
  const name = c.name ?? "";
  if (name === "") return t("store.name.required");
  if (prefix !== SUBCIRCUIT_PREFIX && !name.toUpperCase().startsWith(prefix.toUpperCase()))
    return t("store.name.prefix", { prefix });
  if (!IDENTIFIER.test(name)) {
    return prefix === SUBCIRCUIT_PREFIX
      ? t("store.name.identifierSubcircuit")
      : t("store.name.identifier");
  }
  // SPICE ignores case (R1 and r1 are the same element) and an op-amp gets an X in the netlist
  // (U1 and XU1 are the same element).
  const asked = spiceName(name, prefix).toUpperCase();
  const other = doc.components.find(
    (o) => o.id !== c.id && o.name && spiceName(o.name, prefixOf(o.type)).toUpperCase() === asked,
  );
  if (!other?.name) return null;
  if (other.name.toUpperCase() === name.toUpperCase()) {
    return t("store.name.duplicate", { name });
  }
  return t("store.name.netlistCollision", {
    name,
    other: other.name,
    spice: spiceName(other.name, prefixOf(other.type)),
  });
}

/**
 * A node name (#741): letters, digits, "_", "+" and "-", like "v+", "-15" or "5V", but not only
 * digits, and at least one letter or digit (`NODE_NAME` in `node_names.py`). The backend gives
 * ngspice a name it can read, and the results come back with this one.
 */
const NODE_NAME = /^(?!\d+$)(?=.*[A-Za-z0-9])[A-Za-z0-9_+-]+$/;

/** Node names that mean something else for ngspice (`RESERVED_NODE_NAMES` in `checks.py`). */
const SIMULATOR_NODES: ReadonlySet<string> = new Set([
  "gnd",
  "time",
  "frequency",
  "temper",
  "alli",
]);

/** Problem with a label's node name, or null if it is fine (docs/format-schema.md). */
export function netNameProblem(net: string): string | null {
  if (net === "") return t("store.netName.required");
  if (!NODE_NAME.test(net)) return t("store.netName.identifier");
  if (/^n\d+$/i.test(net)) return t("store.netName.reserved");
  if (SIMULATOR_NODES.has(net.toLowerCase())) return t("store.netName.simulator");
  return null;
}

export const rotateCw = (r: Rotation, step: 45 | 90 = 90): Rotation =>
  ((r + step) % 360) as Rotation;

/**
 * Turns the components `ids` clockwise by a quarter turn, or by 45 degrees (`step` 45, #161):
 * then only the components with two pins turn (`canTurnDiagonally`).
 */
export function rotateComponents(
  doc: EditorDoc,
  ids: ReadonlySet<string>,
  step: 45 | 90 = 90,
): EditorDoc {
  if (step === 45) {
    const turning = new Set(
      [...ids].filter((id) => {
        const c = doc.components.find((x) => x.id === id);
        return c !== undefined && canTurnDiagonally(c.type);
      }),
    );
    if (turning.size === 0) return doc;
    return realignWires(
      doc,
      updateComponents(doc, turning, (c) => ({ ...c, rotation: rotateCw(c.rotation, 45) })),
    );
  }
  const blockedOf = labelBlockedDirections(doc);
  const rotated = updateComponents(doc, ids, (c) => {
    // A node label skips the directions where its flag would lie on what it is connected to
    // (see `orientLabels`): pressing R goes round the free ones.
    let rotation = rotateCw(c.rotation);
    if (c.type === "label") {
      const taken = blockedOf(c);
      for (let i = 0; i < 3 && taken.has(dirKey(flagDirection({ ...c, rotation }))); i++) {
        rotation = rotateCw(rotation);
      }
    }
    return { ...c, rotation };
  });
  return realignWires(doc, rotated);
}

// --- Node label flags (#295) ---------------------------------------------------------------------

const ROTATIONS: readonly Rotation[] = [0, 90, 180, 270];
const dirKey = (d: GridPoint) => `${Math.sign(d.x)},${Math.sign(d.y)}`;

/** Direction the flag of a node label points to from its pin, as a unit step on the grid. */
function flagDirection(c: Pick<PlacedComponent, "position" | "rotation" | "mirror">): GridPoint {
  const tip = toWorld({ x: 1, y: 0 }, c);
  return { x: tip.x - c.position.x, y: tip.y - c.position.y };
}

/**
 * Directions (keys of unit steps) the flag of a label of `doc` must not point to: those its wires
 * leave its pin by, and those of the components whose pin touches it (towards their middle).
 * Built once for all the labels: the wires attached to a label and the pins of the other
 * components are each looked at once, so the cost grows with the size of the schematic, not with
 * the number of labels times that size (#498).
 */
function labelBlockedDirections(doc: EditorDoc): (label: PlacedComponent) => Set<string> {
  const labels = new Map(doc.components.filter((c) => c.type === "label").map((c) => [c.id, c]));
  const fromWires = new Map<string, Set<string>>();
  const fromPins = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, key: string, dir: GridPoint) => {
    const set = map.get(key) ?? new Set<string>();
    set.add(dirKey(dir));
    map.set(key, set);
  };
  if (labels.size === 0) return () => new Set();
  const labelOf = (end: WireEnd) => ("comp" in end ? labels.get(end.comp) : undefined);
  for (const w of doc.wires) {
    const from = labelOf(w.from);
    const to = labelOf(w.to);
    if (!from && !to) continue;
    const path = simplifyPath(wirePath(doc, w));
    if (path.length < 2) continue;
    if (from) {
      const next = path[1] as GridPoint;
      add(fromWires, from.id, { x: next.x - from.position.x, y: next.y - from.position.y });
    }
    if (to) {
      const prev = path[path.length - 2] as GridPoint;
      add(fromWires, to.id, { x: prev.x - to.position.x, y: prev.y - to.position.y });
    }
  }
  const pointKey = (p: GridPoint) => `${p.x},${p.y}`;
  const labelPoints = new Set([...labels.values()].map((l) => pointKey(l.position)));
  for (const other of doc.components) {
    if (other.type === "label") continue;
    const pins = getDef(other.type)
      .pins.map((p) => toWorld(p, other))
      .filter((p) => labelPoints.has(pointKey(p)));
    if (pins.length === 0) continue;
    const box = componentBox(other);
    const middle = { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2 };
    for (const pin of pins) {
      const d = { x: middle.x - pin.x, y: middle.y - pin.y };
      // Along the main axis only: a pin is at the end of its component.
      add(
        fromPins,
        pointKey(pin),
        Math.abs(d.x) >= Math.abs(d.y) ? { x: d.x, y: 0 } : { x: 0, y: d.y },
      );
    }
  }
  return (label) => {
    const taken = new Set([
      ...(fromWires.get(label.id) ?? []),
      ...(fromPins.get(pointKey(label.position)) ?? []),
    ]);
    taken.delete("0,0");
    return taken;
  };
}

/**
 * Turns the node labels whose flag lies on a wire (or a component) they are connected to, so the
 * flag points the other way and its text never covers the wire (#295). The flag goes opposite to
 * the first blocked direction if it is free, else to the first free direction clockwise. A label
 * turns around its pin, so nothing it is connected to moves. Labels already clear, and labels
 * connected to nothing, are left as they are (their rotation may have been chosen by hand).
 * Returns `doc` itself when no label turns.
 */
export function orientLabels(doc: EditorDoc): EditorDoc {
  let changed = false;
  const blockedOf = labelBlockedDirections(doc);
  const components = doc.components.map((c) => {
    if (c.type !== "label") return c;
    const taken = blockedOf(c);
    if (!taken.has(dirKey(flagDirection(c)))) return c;
    const [blocked] = taken;
    const opposite = blocked
      ? blocked
          .split(",")
          .map((v) => String(-Number(v) || 0))
          .join(",")
      : "";
    const free = (r: Rotation) => !taken.has(dirKey(flagDirection({ ...c, rotation: r })));
    const start = ROTATIONS.indexOf(c.rotation);
    const clockwise = [1, 2, 3].map((i) => ROTATIONS[(start + i) % 4] as Rotation);
    const rotation =
      ROTATIONS.find((r) => free(r) && dirKey(flagDirection({ ...c, rotation: r })) === opposite) ??
      clockwise.find(free);
    if (rotation === undefined) return c;
    changed = true;
    return { ...c, rotation };
  });
  return changed ? { ...doc, components } : doc;
}

/**
 * Turns the free texts `ids` a quarter turn round their `position` (#517): clockwise like a
 * component (`R`), or counter-clockwise (`Maj+R`). Returns `doc` itself when no text is in `ids`.
 */
export function rotateTexts(
  doc: EditorDoc,
  ids: ReadonlySet<string>,
  direction: "cw" | "ccw" = "cw",
): EditorDoc {
  // The rotation of a text is counter-clockwise: a clockwise quarter turn takes 90 off.
  const step = direction === "cw" ? 270 : 90;
  return updateTexts(doc, ids, (t) => ({
    rotation: ((textStyle(t).rotation + step) % 360) as TextRotation,
  }));
}

/** Flips the free texts `ids` left to right round their `position` (#517). */
export function mirrorTexts(doc: EditorDoc, ids: ReadonlySet<string>): EditorDoc {
  return updateTexts(doc, ids, (t) => ({ mirror: !textStyle(t).mirror }));
}

function updateTexts(
  doc: EditorDoc,
  ids: ReadonlySet<string>,
  patch: (t: EditorText) => Partial<TextStyle>,
): EditorDoc {
  if (!doc.texts.some((t) => ids.has(t.id))) return doc;
  return doc.texts
    .filter((t) => ids.has(t.id))
    .reduce((d, t) => setTextStyle(d, t.id, patch(t)), doc);
}

export function mirrorComponents(doc: EditorDoc, ids: ReadonlySet<string>): EditorDoc {
  return realignWires(
    doc,
    updateComponents(doc, ids, (c) => ({ ...c, mirror: !c.mirror })),
  );
}

/**
 * Cuts a wire in two at `p` (which must lie on it) and puts a junction there. A bend at `p`
 * becomes the junction. Returns the new doc and the junction id.
 */
export function splitWire(
  doc: EditorDoc,
  wireId: string,
  p: GridPoint,
): { doc: EditorDoc; junction: string } {
  const junction = nextIndexed("j", allIds(doc));
  const withJunction = {
    ...doc,
    junctions: [...doc.junctions, { id: junction, position: { ...p } }],
  };
  return { doc: cutWire(withJunction, wireId, p, { junction }).doc, junction };
}

/**
 * Cuts a wire in two at `p` (which must lie on it), both pieces ending on `end` there. Returns
 * the new doc and the id of the second piece (the first one keeps the wire's id).
 */
function cutWire(
  doc: EditorDoc,
  wireId: string,
  p: GridPoint,
  end: WireEnd,
): { doc: EditorDoc; second: string } {
  const w = doc.wires.find((wire) => wire.id === wireId);
  if (!w) throw new Error(`Unknown wire ${wireId}`);
  const path = wirePath(doc, w);
  let i = 0;
  while (i + 2 < path.length && !onSegment(p, path[i] as GridPoint, path[i + 1] as GridPoint)) i++;

  const second = nextIndexed("w", allIds(doc));
  const notP = (q: GridPoint) => !samePoint(q, p);
  const firstPiece: EditorWire = { ...w, to: end, points: path.slice(1, i + 1).filter(notP) };
  const secondPiece: EditorWire = {
    id: second,
    from: end,
    to: w.to,
    points: path.slice(i + 1, -1).filter(notP),
  };
  return {
    doc: {
      ...doc,
      wires: doc.wires.flatMap((wire) => (wire.id === wireId ? [firstPiece, secondPiece] : [wire])),
    },
    second,
  };
}

/**
 * The wires of `doc` (those of `only`, if given) by the rows and columns their segments lie on,
 * so that finding the wires that may pass over a point does not trace every wire. `near(p)` tells
 * whether a wire has a segment on the row or the column of `p`, or a diagonal one (always kept: a
 * diagonal is rare). `split(id, piece)` records that `piece` was cut from wire `id`: it lies on
 * the same lines.
 */
function wiresByLine(doc: EditorDoc, only: ReadonlySet<string> | null) {
  const lines = new Map<string, Set<string>>();
  const linesOf = new Map<string, string[]>();
  const add = (line: string, id: string) => {
    lines.set(line, (lines.get(line) ?? new Set()).add(id));
    linesOf.set(id, [...(linesOf.get(id) ?? []), line]);
  };
  for (const w of doc.wires) {
    if (only && !only.has(w.id)) continue;
    const path = wirePath(doc, w);
    const keys = new Set<string>();
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i] as GridPoint;
      const b = path[i + 1] as GridPoint;
      if (a.y === b.y) keys.add(`h${a.y}`);
      if (a.x === b.x) keys.add(`v${a.x}`);
      if (a.x !== b.x && a.y !== b.y) keys.add("diagonal");
    }
    for (const key of keys) add(key, w.id);
  }
  const none = new Set<string>();
  return {
    near(p: GridPoint) {
      const row = lines.get(`h${p.y}`) ?? none;
      const column = lines.get(`v${p.x}`) ?? none;
      const diagonal = lines.get("diagonal") ?? none;
      return (id: string) => row.has(id) || column.has(id) || diagonal.has(id);
    },
    split(id: string, piece: string) {
      for (const line of linesOf.get(id) ?? []) add(line, piece);
    },
  };
}

/** Which pins and wires `connectPinsOnWires` looks at (all of them when left out). */
export interface PinsOnWiresScope {
  comps?: ReadonlySet<string>;
  wires?: ReadonlySet<string>;
}

/**
 * Connects the pins that lie on a wire without being attached to it (#89): a wire passing over a
 * pin is cut there and both pieces are attached to the pin; a free wire end lying on a pin is
 * attached to it. A wire laid over two pins of the same component is cut at both, and the piece
 * between them removed: the component is inserted in the wire. A wire already attached to the
 * component is left alone, so a wire drawn across a component never shorts it. Only the pins of
 * `scope.comps` and the wires of `scope.wires` are looked at (the pieces of a cut wire included).
 */
export function connectPinsOnWires(doc: EditorDoc, scope: PinsOnWiresScope = {}): EditorDoc {
  const wireIds = scope.wires ? new Set(scope.wires) : null;
  let out = doc;
  const onComp = (e: WireEnd, comp: string) => "comp" in e && e.comp === comp;
  // Wires drawn from each component before: one crossing its own body must not short it. The
  // pieces cut below are not among them, so a wire laid over two pins is cut at both.
  const attachedTo = new Map<string, Set<string>>();
  for (const w of doc.wires) {
    for (const e of [w.from, w.to]) {
      if ("comp" in e) attachedTo.set(e.comp, (attachedTo.get(e.comp) ?? new Set()).add(w.id));
    }
  }
  const lines = wiresByLine(doc, wireIds);
  // The components do not move here, so a wire keeps its path until it is cut (which makes new
  // wire objects): trace each one once, not once per pin (#499).
  const paths = new WeakMap<EditorWire, GridPoint[]>();
  const pathOf = (w: EditorWire) => {
    const known = paths.get(w);
    if (known) return known;
    const path = wirePath(out, w);
    paths.set(w, path);
    return path;
  };
  for (const c of doc.components) {
    if (scope.comps && !scope.comps.has(c.id)) continue;
    const attached = attachedTo.get(c.id) ?? new Set<string>();
    for (const pin of getDef(c.type).pins) {
      const p = toWorld(pin, c);
      const end = { comp: c.id, pin: pin.name };
      const near = lines.near(p);
      // Each cut adds a piece: look again until nothing changes (a wire may cross a pin twice).
      for (let changed = true; changed;) {
        changed = false;
        for (const w of out.wires) {
          // Only the wires with a segment on the pin's row or column can pass over it (#499).
          if (!near(w.id)) continue;
          if (wireIds && !wireIds.has(w.id)) continue;
          if (attached.has(w.id)) continue;
          const isFreeAtP = (e: WireEnd) => !("comp" in e) && !("junction" in e) && samePoint(e, p);
          if (isFreeAtP(w.from) || isFreeAtP(w.to)) {
            const attach = (e: WireEnd) => (isFreeAtP(e) ? end : e);
            out = {
              ...out,
              wires: out.wires.map((x) =>
                x.id === w.id ? { ...x, from: attach(x.from), to: attach(x.to) } : x,
              ),
            };
            changed = true;
            break;
          }
          const path = pathOf(w);
          const inside = path.some(
            (a, i) => i + 1 < path.length && onSegment(p, a, path[i + 1] as GridPoint),
          );
          if (
            !inside ||
            samePoint(p, path[0] as GridPoint) ||
            samePoint(p, path.at(-1) as GridPoint)
          ) {
            continue;
          }
          const cut = cutWire(out, w.id, p, end);
          out = cut.doc;
          wireIds?.add(cut.second);
          lines.split(w.id, cut.second);
          changed = true;
          break;
        }
      }
    }
    // A piece now joining two pins of the component ran along its body: without it, the component
    // is inserted in the wire (in series), instead of being shorted by it.
    const across = (w: EditorWire) =>
      !attached.has(w.id) && onComp(w.from, c.id) && onComp(w.to, c.id);
    if (out.wires.some(across)) out = { ...out, wires: out.wires.filter((w) => !across(w)) };
  }
  return out;
}

/**
 * Attaches a wire end dropped at `p` to whatever is there: a pin, a junction, the free end of
 * another wire (both then meet at a new junction), the middle of a wire (split, see
 * `splitWire`), or nothing (free end).
 */
export function resolveEnd(doc: EditorDoc, p: GridPoint): { doc: EditorDoc; end: WireEnd } {
  const anchor = anchorAt(doc, p);
  switch (anchor?.kind) {
    case undefined:
      return { doc, end: { ...p } };
    case "pin":
      return { doc, end: { comp: anchor.comp, pin: anchor.pin } };
    case "junction":
      return { doc, end: { junction: anchor.junction } };
    case "freeEnd": {
      // Every free end lying at `p` (there may be several) is attached to the new junction.
      const junction = nextIndexed("j", allIds(doc));
      const attach = (end: WireEnd): WireEnd =>
        !("comp" in end) && !("junction" in end) && samePoint(end, p) ? { junction } : end;
      return {
        doc: {
          ...doc,
          junctions: [...doc.junctions, { id: junction, position: { ...p } }],
          wires: doc.wires.map((w) => ({ ...w, from: attach(w.from), to: attach(w.to) })),
        },
        end: { junction },
      };
    }
    case "wire": {
      const split = splitWire(doc, anchor.wire, p);
      return { doc: split.doc, end: { junction: split.junction } };
    }
  }
}

const sameEnd = (a: WireEnd, b: WireEnd): boolean =>
  ("comp" in a && "comp" in b && a.comp === b.comp && a.pin === b.pin) ||
  ("junction" in a && "junction" in b && a.junction === b.junction);

/**
 * Adds a wire along `path` (start, bends, end, in grid units). Both ends are attached with
 * `resolveEnd`. A wire starting or ending on the free end of another one is merged with it (a
 * junction of two wires would draw a dot where nothing branches, #245); the merged wire keeps the
 * returned id. Returns null, and changes nothing, for a wire of zero length or one that would
 * loop back to the pin or junction it starts from.
 */
export function addWire(
  doc: EditorDoc,
  path: readonly GridPoint[],
): { doc: EditorDoc; id: string } | null {
  const points = simplifyPath(path);
  const start = points[0];
  const end = points[points.length - 1];
  if (!start || !end || points.length < 2) return null;

  const from = resolveEnd(doc, start);
  const to = resolveEnd(from.doc, end);
  if (sameEnd(from.end, to.end)) return null;

  const id = nextIndexed("w", allIds(to.doc));
  const wire: EditorWire = { id, from: from.end, to: to.end, points: points.slice(1, -1) };
  const added = { ...to.doc, wires: [...to.doc.wires, wire] };
  return { doc: cleanJunctions(added, junctionsOf([wire]), id), id };
}

// --- Copy and paste ------------------------------------------------------------------------------

/** Part of a document copied with Ctrl+C, ready to be pasted (possibly several times). */
export type Clip = EditorDoc;

/**
 * The selected components, junctions and texts, plus the wires whose two ends are inside the
 * copy: both attached to copied items, or free ends of a selected wire. Wires going outside are
 * left out, and the copied junctions left with fewer than three wires are cleaned up (see
 * `cleanJunctions`).
 */
export function copyItems(doc: EditorDoc, ids: ReadonlySet<string>): Clip {
  const components = doc.components.filter((c) => ids.has(c.id));
  const junctions = doc.junctions.filter((j) => ids.has(j.id));
  const wires = doc.wires.filter((w) => {
    const inside = (end: WireEnd) =>
      "comp" in end ? ids.has(end.comp) : "junction" in end ? ids.has(end.junction) : ids.has(w.id);
    return inside(w.from) && inside(w.to);
  });
  const texts = doc.texts.filter((t) => ids.has(t.id));
  const clip = structuredClone({ components, wires, junctions, texts, parameters: [] });
  return cleanJunctions(clip, new Set(junctions.map((j) => j.id)));
}

/** How a group is turned: a quarter turn clockwise, or flipped left to right (x -> -x). */
export type GroupTurn = "rotate" | "mirror";

/** What turning a group as a whole round `centre` does to a point, a component or a text of it. */
function groupTurn(centre: GridPoint, turn: GroupTurn) {
  const point = (p: GridPoint): GridPoint => {
    const x = p.x - centre.x;
    const y = p.y - centre.y;
    // Same quarter turn as `toWorld`; `+ 0` turns -0 into 0.
    return turn === "rotate"
      ? { x: centre.x - y + 0, y: centre.y + x + 0 }
      : { x: centre.x - x + 0, y: p.y };
  };
  // Turning the group then the symbol: one more quarter turn. Flipping it: mirror x -> -x after
  // a rotation r is the same as a rotation -r after the mirror.
  const component = (c: PlacedComponent): PlacedComponent => ({
    ...c,
    position: point(c.position),
    ...(turn === "rotate"
      ? { rotation: rotateCw(c.rotation) }
      : { rotation: ((360 - c.rotation) % 360) as Rotation, mirror: !c.mirror }),
  });
  // A text turns round its corner like a component round its position (#517): its corner moves
  // with the group, and its own rotation and mirror change like a component's (the rotation of a
  // text is counter-clockwise, so the signs are the other way round).
  const text = (t: EditorText): EditorText => {
    const { rotation, mirror } = textStyle(t);
    const style: Partial<TextStyle> =
      turn === "rotate"
        ? { rotation: ((rotation + 270) % 360) as TextRotation }
        : { rotation: ((360 - rotation) % 360) as TextRotation, mirror: !mirror };
    const one = { components: [], wires: [], junctions: [], texts: [t], parameters: [] };
    const next = setTextStyle(one, t.id, style).texts[0] ?? t;
    return { ...next, position: point(t.position) };
  };
  return { point, component, text };
}

/**
 * `clip` turned as a whole around `centre` (grid point), before it is pasted (#260): "rotate"
 * turns it a quarter clockwise, "mirror" flips it left to right (x -> -x). Components, junctions,
 * bends, free wire ends and free texts all move together, so wires stay attached and orthogonal.
 */
export function turnClip(clip: Clip, centre: GridPoint, turn: GroupTurn): Clip {
  const { point, component, text } = groupTurn(centre, turn);
  const end = (e: WireEnd): WireEnd => ("comp" in e || "junction" in e ? { ...e } : point(e));
  return {
    components: clip.components.map((c) => component(structuredClone(c))),
    junctions: clip.junctions.map((j) => ({ ...j, position: point(j.position) })),
    wires: clip.wires.map((w) => ({
      ...w,
      from: end(w.from),
      to: end(w.to),
      points: w.points.map(point),
    })),
    texts: clip.texts.map(text),
    parameters: clip.parameters,
  };
}

/**
 * The point the items `ids` turn round: the middle of their positions, so that turning four times
 * (or flipping twice) brings them back exactly where they were. A quarter turn round the middle
 * may leave the grid (a group 3 wide and 2 high): the item nearest to the middle is then the
 * centre. Null when there is no component and no text to turn.
 */
function turnCentre(doc: EditorDoc, ids: ReadonlySet<string>, turn: GroupTurn): GridPoint | null {
  const positions = [...doc.components, ...doc.texts]
    .filter((item) => ids.has(item.id))
    .map((item) => item.position);
  const first = positions[0];
  if (!first) return null;
  const xs = positions.map((p) => p.x);
  const ys = positions.map((p) => p.y);
  const middle = {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
  if (turn === "mirror" || Number.isInteger(middle.x + middle.y)) return middle;
  const distance = (p: GridPoint) => (p.x - middle.x) ** 2 + (p.y - middle.y) ** 2;
  return positions.reduce((best, p) => (distance(p) < distance(best) ? p : best), first);
}

/**
 * Junctions that only join items of `ids`, directly or through other such junctions: they belong
 * to the group even when they are not selected (components picked one by one).
 */
function innerJunctions(doc: EditorDoc, ids: ReadonlySet<string>): Set<string> {
  const inner = new Set(doc.junctions.map((j) => j.id));
  const inside = (w: EditorWire, end: WireEnd) =>
    "comp" in end
      ? ids.has(end.comp)
      : "junction" in end
        ? ids.has(end.junction) || inner.has(end.junction)
        : ids.has(w.id);
  // A junction with a wire going outside is not an inner one, nor are those it is wired to.
  for (let changed = true; changed;) {
    changed = false;
    for (const w of doc.wires) {
      for (const [end, other] of [
        [w.from, w.to],
        [w.to, w.from],
      ] as const) {
        if ("junction" in end && inner.has(end.junction) && !inside(w, other)) {
          inner.delete(end.junction);
          changed = true;
        }
      }
    }
  }
  return inner;
}

/**
 * Turns the items `ids` as one block (#782), like a copy before it is pasted (`turnClip`): what
 * is between them (wires, bends, junctions) turns with them, so the nodes stay the same. The
 * wires going out of the group are re-aligned (see `realignWire`).
 */
export function turnItems(doc: EditorDoc, ids: ReadonlySet<string>, turn: GroupTurn): EditorDoc {
  const centre = turnCentre(doc, ids, turn);
  if (!centre) return doc;
  const { point, component, text } = groupTurn(centre, turn);
  const inner = innerJunctions(doc, ids);
  const turns = (id: string) => ids.has(id) || inner.has(id);
  const inside = (w: EditorWire, end: WireEnd) =>
    "comp" in end ? ids.has(end.comp) : "junction" in end ? turns(end.junction) : ids.has(w.id);
  const moveEnd = (w: EditorWire, end: WireEnd): WireEnd =>
    "comp" in end || "junction" in end || !ids.has(w.id) ? end : point(end);
  const after: EditorDoc = {
    components: doc.components.map((c) => (ids.has(c.id) ? component(c) : c)),
    junctions: doc.junctions.map((j) => (turns(j.id) ? { ...j, position: point(j.position) } : j)),
    wires: doc.wires.map((w) => ({ ...w, from: moveEnd(w, w.from), to: moveEnd(w, w.to) })),
    texts: doc.texts.map((t) => (ids.has(t.id) ? text(t) : t)),
    parameters: doc.parameters,
  };
  const wires = after.wires.map((w, i) => {
    const old = doc.wires[i] ?? w;
    const from = inside(old, old.from);
    const to = inside(old, old.to);
    if (from && to) return { ...w, points: old.points.map(point) };
    if (!from && !to) return old;
    return realignWire(after, w, old.points, endPosition(doc, old.from), endPosition(doc, old.to));
  });
  return { ...after, wires };
}

/**
 * Adds a copy of `clip`, moved by `offset`, with new ids and new SPICE names (R1 becomes R3 if R1
 * and R2 exist), so the netlist never gets two components with the same name. Returns the new
 * doc and the ids of the pasted items.
 */
export function pasteClip(
  doc: EditorDoc,
  clip: Clip,
  offset: GridPoint,
): { doc: EditorDoc; ids: string[] } {
  const taken = allIds(doc);
  const names = doc.components.flatMap((c) => (c.name ? [c.name] : []));
  const netlistTaken = netlistNames(doc);
  const newId = new Map<string, string>();
  const fresh = (oldId: string, prefix: string) => {
    const id = nextIndexed(prefix, taken);
    taken.push(id);
    newId.set(oldId, id);
    return id;
  };

  const components = clip.components.map((c): PlacedComponent => {
    const copy: PlacedComponent = {
      ...structuredClone(c),
      id: fresh(c.id, "c"),
      position: shift(c.position, offset),
    };
    const { prefix, nameLetter } = getDef(c.type);
    if (prefix !== null) {
      copy.name = nextComponentName(prefix, nameLetter, names, netlistTaken);
      names.push(copy.name);
      netlistTaken.add(spiceName(copy.name, prefix).toUpperCase());
    }
    return copy;
  });
  const junctions = clip.junctions.map((j) => ({
    id: fresh(j.id, "j"),
    position: shift(j.position, offset),
  }));
  const end = (e: WireEnd): WireEnd => {
    if ("comp" in e) return { comp: newId.get(e.comp) ?? e.comp, pin: e.pin };
    if ("junction" in e) return { junction: newId.get(e.junction) ?? e.junction };
    return shift(e, offset);
  };
  const wires = clip.wires.map((w) => ({
    id: fresh(w.id, "w"),
    from: end(w.from),
    to: end(w.to),
    points: w.points.map((p) => shift(p, offset)),
  }));
  // The style travels with the text (#375).
  const texts = clip.texts.map((t) => ({
    ...t,
    id: fresh(t.id, "t"),
    position: shift(t.position, offset),
  }));

  return {
    doc: {
      components: [...doc.components, ...components],
      wires: [...doc.wires, ...wires],
      junctions: [...doc.junctions, ...junctions],
      texts: [...doc.texts, ...texts],
      parameters: doc.parameters,
    },
    ids: [...components, ...wires, ...junctions, ...texts].map((item) => item.id),
  };
}

/**
 * Deletes components, wires, junctions and texts by id. Wire ends attached to a deleted component
 * or junction become free {x, y} ends at the same place, so no wire ever points to nothing. The
 * junctions the deleted wires ended on are cleaned up (see `cleanJunctions`).
 */
export function deleteItems(doc: EditorDoc, ids: ReadonlySet<string>): EditorDoc {
  const detach = (end: WireEnd): WireEnd => {
    if ("comp" in end && ids.has(end.comp)) {
      const c = doc.components.find((comp) => comp.id === end.comp);
      return c ? pinPosition(c, end.pin) : end;
    }
    if ("junction" in end && ids.has(end.junction)) {
      const j = doc.junctions.find((junction) => junction.id === end.junction);
      return j ? { ...j.position } : end;
    }
    return end;
  };
  const after = {
    components: doc.components.filter((c) => !ids.has(c.id)),
    junctions: doc.junctions.filter((j) => !ids.has(j.id)),
    texts: doc.texts.filter((t) => !ids.has(t.id)),
    parameters: doc.parameters,
    wires: doc.wires
      .filter((w) => !ids.has(w.id))
      .map((w) => ({ ...w, from: detach(w.from), to: detach(w.to) })),
  };
  return cleanJunctions(after, junctionsOf(doc.wires.filter((w) => ids.has(w.id))));
}
