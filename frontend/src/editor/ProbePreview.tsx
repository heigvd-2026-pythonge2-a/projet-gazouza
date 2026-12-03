import Konva from "konva";
import { useMemo } from "react";
import { Label, Tag, Text } from "react-konva";

import type { GridPoint, ProbePreview } from "../store";
import { GRID, useCanvasColors } from "./theme";

const FONT_SIZE = 12;
const PADDING = 5;
/** Length and width of the tip of the bubble, which points at the pointer, in screen pixels. */
const TIP_LENGTH = 14;
const TIP_WIDTH = 10;
/** Room kept between the bubble and the edge of the canvas, and narrowest wrapped bubble. */
const MARGIN = 6;
const MIN_WIDTH = 120;

/**
 * Bubble next to the pointer saying what a click with the probe tool would do (#522): the trace it
 * would add, the probe it would remove, or why it would probe nothing. On the right of the
 * pointer, or on its left when it would be cut by the right edge of the canvas. Drawn at the same
 * size whatever the zoom, and not listening: the click goes to what is under it.
 */
export function ProbePreviewBubble({
  preview,
  at,
  scale,
  screenX,
  canvasWidth,
}: {
  preview: ProbePreview;
  /** The pointer, on the grid. */
  at: GridPoint;
  /** Zoom of the canvas, undone so that the text keeps its size. */
  scale: number;
  /** Where the pointer is on the canvas, and its width, in pixels: to choose the side. */
  screenX: number;
  canvasWidth: number;
}) {
  const colors = useCanvasColors();
  const width = useMemo(
    () => new Konva.Text({ text: preview.text, fontSize: FONT_SIZE, padding: PADDING }).width(),
    [preview.text],
  );
  // On the side with the most room when it fits on neither, and then on several lines.
  const left = screenX + TIP_LENGTH + width > canvasWidth && screenX > canvasWidth - screenX;
  const room = (left ? screenX : canvasWidth - screenX) - TIP_LENGTH - MARGIN;
  const wrapped = width > room ? Math.max(MIN_WIDTH, room) : undefined;
  const border =
    preview.kind === "error"
      ? colors.textRed
      : preview.kind === "remove"
        ? colors.textGray
        : colors.selected;
  return (
    <Label x={at.x * GRID} y={at.y * GRID} scaleX={1 / scale} scaleY={1 / scale} listening={false}>
      <Tag
        fill={colors.background}
        stroke={border}
        strokeWidth={1.5}
        cornerRadius={4}
        pointerDirection={left ? "right" : "left"}
        pointerWidth={TIP_WIDTH}
        pointerHeight={TIP_LENGTH}
      />
      <Text
        text={preview.text}
        width={wrapped}
        fontSize={FONT_SIZE}
        padding={PADDING}
        fill={colors.text}
      />
    </Label>
  );
}
