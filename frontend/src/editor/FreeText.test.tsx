import { render } from "@testing-library/react";
import Konva from "konva";
import type { ComponentProps } from "react";
import { Layer, Stage } from "react-konva";
import { describe, expect, it, vi } from "vitest";

import { PALETTES, TEXT_SIZES, type EditorText } from "../store";
import { installFakeCanvas } from "../test/canvas";
import { FreeText } from "./FreeText";
import { CanvasColorsContext, GRID } from "./theme";

installFakeCanvas();

const colors = PALETTES.light;

function renderText(
  style: Partial<EditorText> = {},
  props: Omit<ComponentProps<typeof FreeText>, "text"> = {},
) {
  render(
    <Stage width={400} height={400}>
      <CanvasColorsContext value={colors}>
        <Layer>
          <FreeText
            text={{ id: "t1", position: { x: 2, y: 3 }, content: "Gain", ...style }}
            {...props}
          />
        </Layer>
      </CanvasColorsContext>
    </Stage>,
  );
  const stage = Konva.stages.at(-1)!;
  const [group, block] = stage.find<Konva.Group>("Group");
  return {
    group: group!,
    block: block!,
    letters: stage.findOne<Konva.Text>("Text")!,
    rects: stage.find<Konva.Rect>("Rect"),
  };
}

describe("FreeText", () => {
  it("draws the text on its grid point, in the colour of the theme", () => {
    const { group, block, letters, rects } = renderText();
    expect(group.position()).toEqual({ x: 2 * GRID, y: 3 * GRID });
    expect(block.rotation()).toBe(0);
    expect(letters.text()).toBe("Gain");
    expect(letters.fill()).toBe(colors.text);
    expect(letters.fontStyle()).toBe("normal");
    expect(letters.fontSize()).toBe(TEXT_SIZES.normal * GRID);
    expect(rects).toHaveLength(1); // the clickable area only
    expect(rects[0]!.stroke()).toBeUndefined();
  });

  it("follows the colour, the size and the letters of its style", () => {
    const palette = {
      default: colors.text,
      red: colors.textRed,
      blue: colors.textBlue,
      green: colors.textGreen,
      gray: colors.textGray,
    } as const;
    for (const [color, fill] of Object.entries(palette)) {
      const { letters } = renderText({ color: color as keyof typeof palette });
      expect(letters.fill(), color).toBe(fill);
    }
    expect(renderText({ size: "title" }).letters.fontSize()).toBe(TEXT_SIZES.title * GRID);
    expect(renderText({ bold: true }).letters.fontStyle()).toBe("bold");
    expect(renderText({ italic: true }).letters.fontStyle()).toBe("italic");
    expect(renderText({ bold: true, italic: true }).letters.fontStyle()).toBe("italic bold");
  });

  it("stands up when turned by a quarter, and stays readable upside down", () => {
    expect(renderText({ rotation: 90 }).block.rotation()).toBe(-90);
    expect(renderText({ rotation: 180 }).block.rotation()).toBe(0);
  });

  it("draws a frame, with the selection ring outside it", () => {
    const { rects, letters } = renderText({ frame: true, color: "red" }, { selected: true });
    expect(rects).toHaveLength(2);
    const [ring, frame] = rects;
    expect(ring!.stroke()).toBe(colors.selected);
    expect(frame!.stroke()).toBe(colors.selected);
    expect(ring!.width()).toBeGreaterThan(frame!.width());
    expect(letters.fill()).toBe(colors.selected);
    expect(renderText({ frame: true, color: "red" }).rects[1]!.stroke()).toBe(colors.textRed);
  });

  it("tells the left press, the right press and the double-click apart", () => {
    const props = { onSelect: vi.fn(), onContextPress: vi.fn(), onDoubleClick: vi.fn() };
    const { group } = renderText({}, props);
    const fire = (type: string, button: number) =>
      group.fire(type, { evt: new MouseEvent(type, { button }) });

    fire("mousedown", 0);
    expect(props.onSelect).toHaveBeenCalledTimes(1);
    expect(props.onContextPress).not.toHaveBeenCalled();
    fire("mousedown", 2);
    expect(props.onSelect).toHaveBeenCalledTimes(1);
    expect(props.onContextPress).toHaveBeenCalledTimes(1);
    fire("dblclick", 2);
    expect(props.onDoubleClick).not.toHaveBeenCalled();
    fire("dblclick", 0);
    expect(props.onDoubleClick).toHaveBeenCalledTimes(1);
  });

  it("moves from grid point to grid point, and says when Ctrl is held", () => {
    const onDrag = vi.fn();
    const onMove = vi.fn();
    const { group } = renderText({}, { draggable: true, onDrag, onMove });
    const drag = (type: string, x: number, y: number, init: MouseEventInit = {}) => {
      group.position({ x, y });
      group.fire(type, { target: group, evt: new MouseEvent("mousemove", init) });
    };

    drag("dragmove", 4.4 * GRID, 2.6 * GRID);
    expect(onDrag).toHaveBeenLastCalledWith({ x: 4, y: 3 }, false);
    expect(group.position()).toEqual({ x: 4 * GRID, y: 3 * GRID });
    drag("dragmove", 5 * GRID, 3 * GRID, { ctrlKey: true });
    expect(onDrag).toHaveBeenLastCalledWith({ x: 5, y: 3 }, true);
    expect(onMove).not.toHaveBeenCalled();

    drag("dragend", 2.3 * GRID, 3.2 * GRID, { metaKey: true });
    expect(onMove).toHaveBeenCalledExactlyOnceWith({ x: 2, y: 3 }, true);
    // Back on the grid, although the text has not moved in the document.
    expect(group.position()).toEqual({ x: 2 * GRID, y: 3 * GRID });
  });

  it("lets the mouse through while it is being placed", () => {
    const { group } = renderText({}, { ghost: true });
    expect(group.listening()).toBe(false);
    expect(group.opacity()).toBe(0.5);
  });
});
