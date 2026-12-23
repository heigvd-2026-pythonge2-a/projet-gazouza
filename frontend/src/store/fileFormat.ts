// Schematic files saved and opened by the editor (File > Save / Open). This is the editor's own
// format, not the API contract: it stores the editor document as it is.

import { t } from "../i18n";
import {
  NAME_MAX_LENGTH,
  TEXT_MAX_LENGTH,
  TEXT_STYLE_DEFAULTS,
  type EditorDoc,
  type EditorJunction,
  type EditorText,
  type EditorWire,
  type GridPoint,
  type PlacedComponent,
  type Rotation,
  type SchematicParameter,
  type TextStyle,
  type WireEnd,
  isTextHeight,
} from "./document";

/** Rotations a file may hold: quarter turns and diagonals (#161). */
const ROTATIONS: readonly Rotation[] = [0, 45, 90, 135, 180, 225, 270, 315];
import { getDef } from "./library";

/** Marks a Psice schematic file; `version` changes if the format changes. */
const FORMAT = "psice-schematic";
const VERSION = 1;

/**
 * Name proposed when saving. The files are named `.psice` (#414), so that a double click in the
 * Explorer opens them in Psice; older files are named `.psice.json` and still open.
 */
export const DEFAULT_FILE_NAME = "schema.psice";

/** The schematic file content for `doc` (readable JSON). */
export function serializeDoc(doc: EditorDoc): string {
  return `${JSON.stringify({ format: FORMAT, version: VERSION, doc }, null, 2)}\n`;
}

/** A file that cannot be opened; the message is shown to the user. */
export class FileFormatError extends Error {
  /** The reason alone ("R1 : paramètre resistance trop long"), to put in another sentence. */
  readonly detail: string;

  constructor(detail: string) {
    super(t("store.file.invalid", { detail }));
    this.detail = detail;
  }
}

const fail = (detail: string): never => {
  throw new FileFormatError(detail);
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The largest coordinate a file may hold, in grid units (200 000 pixels at zoom 1): far beyond
 * any drawing, but a damaged file with a position of 10⁷ no longer freezes the page (#497).
 */
export const MAX_COORDINATE = 10_000;
export const MAX_COMPONENTS = 5_000;
export const MAX_WIRES = 10_000;
export const MAX_JUNCTIONS = 10_000;
export const MAX_TEXTS = 5_000;
export const MAX_SCHEMATIC_PARAMETERS = 200;
export const MAX_WIRE_POINTS = 1_000;
export const MAX_PARAMS = 64;
/**
 * The longest text of a parameter. The longest real one is the points of a PWL source: the 1000
 * points the backend takes (`MAX_POINTS` in `backend/app/netlist/pwl.py`) are 2000 numbers, up to
 * about 25 characters each with all their digits. `paramProblem` and `parameterProblems` say it
 * while typing, so that a schematic is not found too long only when it is opened again (#766).
 */
export const MAX_PARAM_LENGTH = 100_000;
const FORBIDDEN_PARAM_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const inRange = (n: unknown): n is number =>
  Number.isInteger(n) && Math.abs(n as number) <= MAX_COORDINATE;

function point(v: unknown, what: string): GridPoint {
  if (!isObject(v) || !inRange(v.x) || !inRange(v.y)) {
    return fail(t("store.file.position", { what }));
  }
  return { x: v.x, y: v.y };
}

/** The id of an item: not empty, and not longer than a name typed in the editor may be (#766). */
function itemId(v: unknown, missing: string): string {
  if (typeof v !== "string" || v === "") return fail(missing);
  if (v.length > NAME_MAX_LENGTH) return fail(t("store.file.idTooLong"));
  return v;
}

const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined =>
  list.includes(v as T) ? (v as T) : undefined;

/**
 * The style of a free text as a file gives it (#375): only the fields that differ from the
 * default, and a value that is not in the list is ignored (a file from a newer Psice).
 */
function textStyleFields(t: Record<string, unknown>): Partial<TextStyle> {
  const style: Partial<TextStyle> = {};
  const size =
    typeof t.size === "number" && isTextHeight(t.size)
      ? t.size
      : oneOf(t.size, ["small", "normal", "large", "title"] as const);
  if (size && size !== TEXT_STYLE_DEFAULTS.size) style.size = size;
  if (t.bold === true) style.bold = true;
  if (t.italic === true) style.italic = true;
  const align = oneOf(t.align, ["left", "center", "right"] as const);
  if (align && align !== TEXT_STYLE_DEFAULTS.align) style.align = align;
  const color = oneOf(t.color, ["default", "red", "blue", "green", "gray"] as const);
  if (color && color !== TEXT_STYLE_DEFAULTS.color) style.color = color;
  if (t.frame === true) style.frame = true;
  if (t.rotation === 90 || t.rotation === 180 || t.rotation === 270) style.rotation = t.rotation;
  if (t.vertical === "down") style.vertical = "down";
  if (t.mirror === true) style.mirror = true;
  return style;
}

/** Where a text of a component was moved by hand: absent (or unreadable) means automatic. */
function offset(v: unknown): GridPoint | undefined {
  if (!isObject(v) || typeof v.x !== "number" || typeof v.y !== "number") return undefined;
  if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) return undefined;
  if (Math.abs(v.x) > MAX_COORDINATE || Math.abs(v.y) > MAX_COORDINATE) return undefined;
  return { x: v.x, y: v.y };
}

function component(v: unknown): PlacedComponent {
  if (!isObject(v) || typeof v.type !== "string") {
    return fail(t("store.file.missingComponentIdOrType"));
  }
  const id = itemId(v.id, t("store.file.missingComponentIdOrType"));
  if (typeof v.name === "string" && v.name.length > NAME_MAX_LENGTH) {
    return fail(t("store.file.nameTooLong", { id }));
  }
  // In the messages: the name the user sees on the schematic, rather than the internal id.
  const shown = typeof v.name === "string" && v.name !== "" ? v.name : id;
  const def = (() => {
    try {
      return getDef(v.type as string);
    } catch {
      return fail(t("store.file.unknownComponentType", { type: String(v.type) }));
    }
  })();
  const rotation = v.rotation;
  if (!ROTATIONS.includes(rotation as Rotation)) {
    return fail(t("store.file.rotation", { id: shown }));
  }
  const params: Record<string, string> = {};
  if (v.params !== undefined) {
    if (!isObject(v.params)) return fail(t("store.file.params", { id: shown }));
    const entries = Object.entries(v.params);
    if (entries.length > MAX_PARAMS) return fail(t("store.file.tooManyParams", { id: shown }));
    for (const [k, value] of entries) {
      if (FORBIDDEN_PARAM_KEYS.has(k)) continue;
      if (typeof value !== "string") {
        return fail(t("store.file.param", { id: shown, name: k }));
      }
      if (value.length > MAX_PARAM_LENGTH) {
        return fail(t("store.file.paramTooLong", { id: shown, name: k }));
      }
      params[k] = value;
    }
  }
  // A sine saved before its delay was split from the pulse's (#165) kept it in `delay`: it
  // becomes `sin_delay`, as the backend does, so the old delay is shown and kept.
  if (
    params.waveform === "sin" &&
    params.delay !== undefined &&
    params.sin_delay === undefined &&
    def.params.some((p) => p.name === "sin_delay")
  ) {
    params.sin_delay = params.delay;
  }
  return {
    id,
    type: def.type,
    ...(typeof v.name === "string" ? { name: v.name } : {}),
    position: point(v.position, shown),
    rotation: rotation as Rotation,
    mirror: v.mirror === true,
    params,
    ...offsets(v),
  };
}

function offsets(
  v: Record<string, unknown>,
): Pick<PlacedComponent, "name_offset" | "value_offset"> {
  const name = offset(v.name_offset);
  const value = offset(v.value_offset);
  return { ...(name ? { name_offset: name } : {}), ...(value ? { value_offset: value } : {}) };
}

function wireEnd(v: unknown, doc: { comps: Map<string, string>; junctions: Set<string> }): WireEnd {
  if (isObject(v) && typeof v.comp === "string" && typeof v.pin === "string") {
    const type = doc.comps.get(v.comp);
    if (type === undefined) return fail(t("store.file.wireMissingComp", { comp: v.comp }));
    if (!getDef(type).pins.some((p) => p.name === v.pin)) {
      return fail(t("store.file.wireUnknownPin", { comp: v.comp, pin: v.pin }));
    }
    return { comp: v.comp, pin: v.pin };
  }
  if (isObject(v) && typeof v.junction === "string") {
    if (!doc.junctions.has(v.junction)) return fail(t("store.file.wireMissingJunction"));
    return { junction: v.junction };
  }
  return point(v, t("store.file.wireEnd"));
}

/** Reads a schematic file. Throws `FileFormatError` if it is not a valid one. */
export function parseDoc(text: string): EditorDoc {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return fail(t("store.file.notJson"));
  }
  if (!isObject(data) || data.format !== FORMAT) return fail(t("store.file.unknownFormat"));
  if (data.version !== VERSION) {
    return fail(t("store.file.unsupportedVersion", { version: String(data.version) }));
  }
  return readDoc(data.doc);
}

/**
 * Why Psice could not open `content` (a schematic file about to be written) again, or null if it
 * can: a file is never saved without a word when it could not be read back (#766).
 */
export function reopenProblem(content: string): string | null {
  try {
    parseDoc(content);
    return null;
  } catch (error: unknown) {
    if (error instanceof FileFormatError) return error.detail;
    throw error;
  }
}

/**
 * Checks the content of a schematic (`doc` of a file, or a schematic of the contract with all its
 * lists) and keeps what the editor knows of it. Throws `FileFormatError` if it is not valid.
 */
export function readDoc(raw: unknown): EditorDoc {
  if (
    !isObject(raw) ||
    !Array.isArray(raw.components) ||
    !Array.isArray(raw.wires) ||
    !Array.isArray(raw.junctions)
  ) {
    return fail(t("store.file.incompleteContent"));
  }

  if (raw.components.length > MAX_COMPONENTS) return fail(t("store.file.tooManyComponents"));
  if (raw.junctions.length > MAX_JUNCTIONS) return fail(t("store.file.tooManyJunctions"));
  if (raw.wires.length > MAX_WIRES) return fail(t("store.file.tooManyWires"));

  const components = raw.components.map(component);
  const junctions: EditorJunction[] = raw.junctions.map((j: unknown) => {
    if (!isObject(j)) return fail(t("store.file.missingJunctionId"));
    const id = itemId(j.id, t("store.file.missingJunctionId"));
    return { id, position: point(j.position, id) };
  });
  const ids = {
    comps: new Map(components.map((c) => [c.id, c.type])),
    junctions: new Set(junctions.map((j) => j.id)),
  };
  const wires: EditorWire[] = raw.wires.map((w: unknown) => {
    if (!isObject(w) || !Array.isArray(w.points)) return fail(t("store.file.invalidWire"));
    const id = itemId(w.id, t("store.file.invalidWire"));
    if (w.points.length > MAX_WIRE_POINTS) {
      return fail(t("store.file.tooManyWirePoints", { id }));
    }
    return {
      id,
      from: wireEnd(w.from, ids),
      to: wireEnd(w.to, ids),
      points: w.points.map((p: unknown) => point(p, id)),
    };
  });
  // Files saved before the free texts (#123) have none.
  if (raw.texts !== undefined && !Array.isArray(raw.texts)) {
    return fail(t("store.file.invalidTexts"));
  }
  const rawTexts = raw.texts ?? [];
  if (rawTexts.length > MAX_TEXTS) return fail(t("store.file.tooManyTexts"));
  const texts: EditorText[] = rawTexts.map((item: unknown) => {
    if (!isObject(item) || typeof item.content !== "string") {
      return fail(t("store.file.invalidText"));
    }
    const id = itemId(item.id, t("store.file.invalidText"));
    if (item.content.length > TEXT_MAX_LENGTH) {
      return fail(t("store.file.textTooLong", { id }));
    }
    return {
      id,
      position: point(item.position, id),
      content: item.content,
      ...textStyleFields(item),
    };
  });
  // Files saved before the schematic parameters (#612) have none.
  if (raw.parameters !== undefined && !Array.isArray(raw.parameters)) {
    return fail(t("store.file.invalidParameters"));
  }
  const rawParameters = raw.parameters ?? [];
  if (rawParameters.length > MAX_SCHEMATIC_PARAMETERS) {
    return fail(t("store.file.tooManyParameters"));
  }
  const parameters: SchematicParameter[] = rawParameters.map((item: unknown) => {
    if (!isObject(item) || typeof item.name !== "string" || typeof item.value !== "string") {
      return fail(t("store.file.invalidParameter"));
    }
    if (item.name.length > MAX_PARAM_LENGTH || item.value.length > MAX_PARAM_LENGTH) {
      return fail(t("store.file.parameterTooLong"));
    }
    return { name: item.name, value: item.value };
  });
  // From the lists, not from `ids`: a Map or a Set would hide two components (or junctions) with
  // the same id (#502).
  const seen = new Set<string>();
  for (const item of [...components, ...junctions, ...wires, ...texts]) {
    if (seen.has(item.id)) return fail(t("store.file.duplicateId", { id: item.id }));
    seen.add(item.id);
  }
  return { components, wires, junctions, texts, parameters };
}
