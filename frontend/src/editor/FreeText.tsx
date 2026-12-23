import type { KonvaEventObject } from "konva/lib/Node";
import { Group, Rect, Text } from "react-konva";

import { useT } from "../i18n";
import {
  TEXT_FONT_SIZE,
  TEXT_LINE_HEIGHT,
  TEXT_PAD as PAD,
  setTextMeasure,
  textFontSize,
  textLayout,
  textStyle,
  type EditorText,
  type GridPoint,
  type TextColor,
  type ThemePalette,
} from "../store";
import { measureTextLine, TEXT_FONT_FAMILY } from "./textMeasure";
import { GRID, useCanvasColors } from "./theme";

// The box of a text (frame, hit area, selection) is measured with the font it is drawn in (#536).
setTextMeasure(measureTextLine);

/** Space between the frame of a text and the selection ring round it, in grid units. */
const FRAME_GAP = 0.15;

interface FreeTextProps {
  text: EditorText;
  selected?: boolean;
  ghost?: boolean;
  draggable?: boolean;
  onSelect?: (e: KonvaEventObject<MouseEvent>) => void;
  /** Right press on the text (the canvas decides on release what it means). */
  onContextPress?: () => void;
  /**
   * While dragging: the grid position the text would be dropped at, and whether Ctrl is held
   * (the wires of the other selected items stay where they are).
   */
  onDrag?: (position: GridPoint, detach: boolean) => void;
  /** End of a drag, with the grid position the text was dropped at (and Ctrl, as above). */
  onMove?: (position: GridPoint, detach: boolean) => void;
  onDoubleClick?: () => void;
}

/** Konva's `fontStyle` for a bold and/or italic text. */
const fontStyleOf = (bold: boolean, italic: boolean): string =>
  bold ? (italic ? "italic bold" : "bold") : italic ? "italic" : "normal";

/** The colour a text of this palette name is drawn in, on the canvas of the current theme. */
function textFill(color: TextColor, colors: ThemePalette): string {
  switch (color) {
    case "red":
      return colors.textRed;
    case "blue":
      return colors.textBlue;
    case "green":
      return colors.textGreen;
    case "gray":
      return colors.textGray;
    default:
      return colors.text;
  }
}

/** A free text of the schematic (#123): decorative, its top-left corner on the grid. */
export function FreeText({
  text: t,
  selected = false,
  ghost = false,
  draggable = false,
  onSelect,
  onContextPress,
  onDrag,
  onMove,
  onDoubleClick,
}: FreeTextProps) {
  const translate = useT();
  const colors = useCanvasColors();
  const empty = t.content === "";
  const emptyLabel = translate("editor.freeText.empty");
  // Everything is drawn in the block before the turn, in a group put on the turned box: lying
  // across it (the lines going up or down) or along it, never upside down (#517, #591).
  const layout = textLayout(empty ? { ...t, content: emptyLabel, italic: true } : t);
  const { box } = layout;
  const style = textStyle(t);
  const fill = textFill(style.color, colors);
  // A frame is drawn on the box; the selection ring then goes a little outside it.
  const ring = style.frame ? PAD + FRAME_GAP : PAD;
  const width = (layout.width + 2 * ring) * GRID;
  const height = (layout.height + 2 * ring) * GRID;
  const toGrid = (v: number) => Math.round(v / GRID);

  return (
    <Group
      x={t.position.x * GRID}
      y={t.position.y * GRID}
      opacity={ghost ? 0.5 : 1}
      listening={!ghost}
      draggable={draggable}
      onMouseDown={(e) => {
        if (e.evt.button === 0) onSelect?.(e);
        else if (e.evt.button === 2) onContextPress?.();
      }}
      onDblClick={(e) => {
        if (e.evt.button === 0) onDoubleClick?.();
      }}
      onDragMove={(e) => {
        const node = e.target;
        node.position({ x: toGrid(node.x()) * GRID, y: toGrid(node.y()) * GRID });
        onDrag?.({ x: toGrid(node.x()), y: toGrid(node.y()) }, e.evt.ctrlKey || e.evt.metaKey);
      }}
      onDragEnd={(e) => {
        const node = e.target;
        const position = { x: toGrid(node.x()), y: toGrid(node.y()) };
        // Force the node onto the grid even if the store value does not change.
        node.position({ x: position.x * GRID, y: position.y * GRID });
        onMove?.(position, e.evt.ctrlKey || e.evt.metaKey);
      }}
    >
      <Group
        x={((layout.angle === 90 ? box.max.x : box.min.x) - t.position.x) * GRID}
        y={((layout.angle === -90 ? box.max.y : box.min.y) - t.position.y) * GRID}
        rotation={layout.angle}
      >
        {/* Clickable area (the letters alone are hard to hit), and the selection box. */}
        <Rect
          x={-ring * GRID}
          y={-ring * GRID}
          width={width}
          height={height}
          fill="rgba(0,0,0,0)"
          stroke={selected ? colors.selected : undefined}
          strokeWidth={selected ? 1 : 0}
          dash={[4, 4]}
        />
        {style.frame && (
          <Rect
            x={-PAD * GRID}
            y={-PAD * GRID}
            width={(layout.width + 2 * PAD) * GRID}
            height={(layout.height + 2 * PAD) * GRID}
            stroke={selected ? colors.selected : fill}
            strokeWidth={1.25}
            listening={false}
          />
        )}
        <Text
          text={empty ? emptyLabel : t.content}
          // The box is measured (or estimated): the text must neither wrap nor be cut at its edge.
          width={layout.width * GRID}
          wrap="none"
          fontFamily={TEXT_FONT_FAMILY}
          align={layout.align}
          fontSize={textFontSize(style.size) * GRID}
          lineHeight={TEXT_LINE_HEIGHT / TEXT_FONT_SIZE}
          fill={selected ? colors.selected : fill}
          fontStyle={empty ? "italic" : fontStyleOf(style.bold, style.italic)}
          opacity={empty ? 0.6 : 1}
          listening={false}
        />
      </Group>
    </Group>
  );
}
