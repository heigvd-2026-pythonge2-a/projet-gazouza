import { act, render } from "@testing-library/react";
import Konva from "konva";
import { Layer, Stage } from "react-konva";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PALETTES, type PlacedComponent } from "../store";
import { installFakeCanvas } from "../test/canvas";
import { resetEditorStore } from "../test/editorStore";
import { ComponentSymbol } from "./ComponentSymbol";
import { CanvasColorsContext } from "./theme";

installFakeCanvas();

beforeEach(() => {
  resetEditorStore();
});

const RESISTOR: PlacedComponent = {
  id: "c1",
  type: "resistor",
  name: "R1",
  position: { x: 2, y: 3 },
  rotation: 0,
  mirror: false,
  params: { resistance: "1k" },
};

function renderSymbol(props: Partial<Parameters<typeof ComponentSymbol>[0]> = {}) {
  const view = render(
    <Stage width={300} height={300}>
      <CanvasColorsContext value={PALETTES.light}>
        <Layer>
          <ComponentSymbol component={RESISTOR} {...props} />
        </Layer>
      </CanvasColorsContext>
    </Stage>,
  );
  const stage = Konva.stages.at(-1)!;
  return { ...view, stage };
}

function fire(node: Konva.Node, event: string, button = 0) {
  const evt = new MouseEvent(event, { bubbles: true, cancelable: true, button });
  act(() => {
    node.fire(event, { evt }, true);
  });
}

describe("ComponentSymbol", () => {
  it("renders symbol shapes, marked pins, diagonal leads, and captions", () => {
    const { stage } = renderSymbol({
      component: { ...RESISTOR, rotation: 45 },
      markedPins: new Set(["1"]),
    });
    const rects = stage.find<Konva.Rect>("Rect");
    // Symbol body rect + hit area rect + 1 marked pin square (pin "2" is filtered out).
    expect(rects).toHaveLength(3);
    // Diagonal 45° adds extra lead lines from the rotated symbol pins back onto the grid.
    expect(stage.find("Line").length).toBeGreaterThan(1);
    expect(stage.find<Konva.Text>("Text").map((n) => n.text())).toEqual(["R1", "1kΩ"]);
  });

  it("handles click, context press, and double click", () => {
    const onSelect = vi.fn();
    const onContextPress = vi.fn();
    const onDoubleClick = vi.fn();
    const { stage } = renderSymbol({ onSelect, onContextPress, onDoubleClick });
    const outer = stage.findOne<Konva.Group>("Group")!;

    fire(outer, "mousedown", 0);
    expect(onSelect).toHaveBeenCalledTimes(1);
    fire(outer, "mousedown", 2);
    expect(onContextPress).toHaveBeenCalledTimes(1);
    fire(outer, "dblclick", 0);
    expect(onDoubleClick).toHaveBeenCalledTimes(1);
  });

  it("resets the stage container cursor when switching tools or unmounting while hovering a pin or caption", () => {
    const onPinMouseDown = vi.fn();
    const onPinHover = vi.fn();
    const onCaptionMove = vi.fn();
    const { stage, rerender, unmount } = renderSymbol({
      draggable: true,
      onPinMouseDown,
      onPinHover,
      onCaptionMove,
    });
    const container = stage.container();
    const pinHit = stage
      .find<Konva.Rect>("Rect")
      .filter((r) => r.getAttr("fill") === "rgba(0,0,0,0)")
      .at(-1)!;

    // Hover pin -> crosshair; switching away from select tool (onPinMouseDown becomes undefined) resets it.
    fire(pinHit, "mouseenter");
    expect(container.style.cursor).toBe("crosshair");
    expect(onPinHover).toHaveBeenCalledWith("2");

    rerender(
      <Stage width={300} height={300}>
        <CanvasColorsContext value={PALETTES.light}>
          <Layer>
            <ComponentSymbol component={RESISTOR} draggable={false} />
          </Layer>
        </CanvasColorsContext>
      </Stage>,
    );
    expect(container.style.cursor).toBe("");

    // Re-enable pin & caption drag, hover caption -> move; unmounting resets cursor.
    rerender(
      <Stage width={300} height={300}>
        <CanvasColorsContext value={PALETTES.light}>
          <Layer>
            <ComponentSymbol
              component={RESISTOR}
              draggable={true}
              onPinMouseDown={onPinMouseDown}
              onCaptionMove={onCaptionMove}
            />
          </Layer>
        </CanvasColorsContext>
      </Stage>,
    );
    const caption = stage.findOne<Konva.Text>("Text")!;
    fire(caption, "mouseenter");
    expect(container.style.cursor).toBe("move");

    unmount();
    expect(container.style.cursor).toBe("");
  });
});
