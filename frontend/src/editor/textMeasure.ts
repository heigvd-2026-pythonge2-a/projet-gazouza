import type { TextMeasure } from "../store";
import { GRID } from "./theme";

/** Font of the free texts: Konva's default, which `FreeText` does not change. */
export const TEXT_FONT_FAMILY = "Arial";

/** Measured widths, by font and line: the selection rectangle asks for them at every move. */
const cache = new Map<string, number>();
const CACHE_SIZE = 2000;
let context: CanvasRenderingContext2D | null | undefined;

/**
 * Width of a line of a free text, measured with the font Konva draws it in (same font string as
 * `Konva.Text`), in grid units. `undefined` without a 2D canvas: the store then estimates it.
 */
export const measureTextLine: TextMeasure = (line, fontSize, bold, italic) => {
  if (context === undefined) context = document.createElement("canvas").getContext("2d");
  if (!context) return undefined;
  const style = bold ? (italic ? "italic bold" : "bold") : italic ? "italic" : "normal";
  const font = `${style} normal ${fontSize * GRID}px ${TEXT_FONT_FAMILY}`;
  const key = `${font}|${line}`;
  let width = cache.get(key);
  if (width === undefined) {
    context.font = font;
    width = context.measureText(line).width / GRID;
    if (cache.size >= CACHE_SIZE) cache.clear();
    cache.set(key, width);
  }
  return width;
};
