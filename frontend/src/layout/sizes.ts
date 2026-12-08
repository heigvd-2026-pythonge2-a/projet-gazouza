/** Layout of the app shell (where the results go, panel sizes) and the rules that keep every panel usable. */

/** Thickness of a splitter, in pixels. */
export const SPLITTER_SIZE = 5;

// Below 148 px the longest labels ("Condensateur") overflow their tile.
export const PALETTE_WIDTH = { min: 148, max: 320, default: 148 } as const;
export const SIDE_WIDTH = { min: 300, default: 440 } as const;
/** Fraction of the side column given to the inspector, when the results are above it. */
export const INSPECTOR_FRACTION = { default: 0.45 } as const;
/** Fraction of the centre column given to the results, when they are under the schematic. */
export const RESULTS_FRACTION = { default: 0.35 } as const;

export const MIN_SCHEMATIC_WIDTH = 320;
export const MIN_SCHEMATIC_HEIGHT = 200;
export const MIN_RESULTS_HEIGHT = 120;
export const MIN_INSPECTOR_HEIGHT = 120;

/** "bottom": under the schematic, the default (#519); "right": above the inspector (layout C, #3). */
export type ResultsPosition = "right" | "bottom";

export type Layout = {
  resultsPosition: ResultsPosition;
  paletteWidth: number;
  sideWidth: number;
  inspectorFraction: number;
  resultsFraction: number;
  /** The results panel is shown: hidden until the first simulation (#96). */
  resultsVisible: boolean;
  /** The properties panel is shown: it can be closed to give its room to the others (#164). */
  inspectorVisible: boolean;
};

export const DEFAULT_LAYOUT: Layout = {
  resultsPosition: "bottom",
  paletteWidth: PALETTE_WIDTH.default,
  sideWidth: SIDE_WIDTH.default,
  inspectorFraction: INSPECTOR_FRACTION.default,
  resultsFraction: RESULTS_FRACTION.default,
  resultsVisible: false,
  inspectorVisible: true,
};

/** Clamps `value` to [min, max]; when the range is empty, `min` wins. */
export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

export function clampPaletteWidth(width: number): number {
  return clamp(width, PALETTE_WIDTH.min, PALETTE_WIDTH.max);
}

/** Widest side column that still leaves room for the schematic. 0 = row not measured yet. */
export function clampSideWidth(width: number, rowWidth: number, paletteWidth: number): number {
  if (rowWidth <= 0) return Math.max(width, SIDE_WIDTH.min);
  const max = rowWidth - paletteWidth - MIN_SCHEMATIC_WIDTH - 2 * SPLITTER_SIZE;
  return clamp(width, SIDE_WIDTH.min, max);
}

/** Inspector height in pixels, from its fraction of the side column. */
export function inspectorHeight(fraction: number, columnHeight: number): number {
  const max = columnHeight - MIN_RESULTS_HEIGHT - SPLITTER_SIZE;
  return Math.round(clamp(fraction * columnHeight, MIN_INSPECTOR_HEIGHT, max));
}

/** Results height in pixels when under the schematic, from their fraction of the centre column. */
export function resultsHeight(fraction: number, columnHeight: number): number {
  const max = columnHeight - MIN_SCHEMATIC_HEIGHT - SPLITTER_SIZE;
  return Math.round(clamp(fraction * columnHeight, MIN_RESULTS_HEIGHT, max));
}

/**
 * Results fraction of the centre column that fits `content` (the height the results need, in
 * pixels) at the end of a simulation (#587). It grows or shrinks the panel, but never under its
 * smallest size nor over the room left by the schematic's smallest size. Null while the column
 * or the content is not measured yet.
 */
export function fitResultsFraction(content: number, columnHeight: number): number | null {
  if (columnHeight <= 0 || content <= 0) return null;
  return resultsHeight(content / columnHeight, columnHeight) / columnHeight;
}

/**
 * Inspector fraction of the side column that leaves the results above it the `content` height
 * they need (#587), within the smallest sizes of both panels. Null while not measured yet.
 */
export function fitInspectorFraction(content: number, columnHeight: number): number | null {
  if (columnHeight <= 0 || content <= 0) return null;
  const inspector = columnHeight - content - SPLITTER_SIZE;
  return inspectorHeight(inspector / columnHeight, columnHeight) / columnHeight;
}

/** How far past its smallest size a panel must be dragged to fold away when released (#198). */
export const FOLD_DISTANCE = 40;

/**
 * Which panel folds away when a splitter is released with `wanted` as the size of the panel it
 * resizes: "panel" when that panel was dragged `FOLD_DISTANCE` under its smallest size `min`;
 * "other" when it was dragged that far past its largest size `max`, which squeezes the panel on
 * the other side of the splitter under its own smallest size; null when nothing folds. Leave
 * `max` out when the other side cannot fold (the schematic).
 */
export function foldOnRelease(
  wanted: number,
  min: number,
  max = Number.POSITIVE_INFINITY,
): "panel" | "other" | null {
  if (wanted <= min - FOLD_DISTANCE) return "panel";
  if (wanted >= max + FOLD_DISTANCE) return "other";
  return null;
}
