// Zooming or moving the view does not draw the schematic again with React (#500).

import { act, render } from "@testing-library/react";
import Konva from "konva";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fixtureDoc } from "../store/testFixtures";
import { installFakeCanvas } from "../test/canvas";
import { editorState, resetEditorStore } from "../test/editorStore";
import { SchematicCanvas } from "./Editor";
import { GRID } from "./theme";

installFakeCanvas();

/** How many times a component symbol was rendered by React. */
const renders = vi.hoisted(() => ({ symbols: 0 }));
vi.mock("./ComponentSymbol", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ComponentSymbol")>();
  return {
    ...actual,
    ComponentSymbol: (props: Parameters<typeof actual.ComponentSymbol>[0]) => {
      renders.symbols++;
      return actual.ComponentSymbol(props);
    },
  };
});

beforeEach(resetEditorStore);

function setup() {
  editorState().openDocument(fixtureDoc("divider_op"));
  render(<SchematicCanvas />);
  const stage = Konva.stages.at(-1)!;
  renders.symbols = 0;
  return stage;
}

const wheel = (stage: Konva.Stage, deltaY: number) => {
  const evt = new WheelEvent("wheel", { deltaY, cancelable: true, clientX: GRID, clientY: GRID });
  stage.setPointersPositions(evt);
  act(() => {
    stage.fire("wheel", { evt }, true);
  });
};

describe("SchematicItems (#500)", () => {
  it("draws no component again when zooming", () => {
    const stage = setup();
    const scale = stage.scaleX();
    wheel(stage, -100);
    wheel(stage, 100);
    wheel(stage, -100);
    expect(stage.scaleX()).not.toBe(scale);
    expect(renders.symbols).toBe(0);
  });

  it("draws again only the component whose selection changes", () => {
    setup();
    const components = editorState().doc.components;
    act(() => editorState().select([components[0]!.id]));
    expect(renders.symbols).toBe(1);
  });

  it("draws again only the component an edit or an undo changes", () => {
    setup();
    const resistor = editorState().doc.components.find((c) => c.type === "resistor")!;
    act(() => editorState().setParam(resistor.id, "resistance", "47k"));
    expect(renders.symbols).toBe(1);
    renders.symbols = 0;
    act(() => editorState().undo());
    expect(renders.symbols).toBe(1);
    expect(editorState().doc.components.find((c) => c.id === resistor.id)).toBe(resistor);
  });

  it("draws again the components given as new objects (a file opened)", () => {
    setup();
    const doc = editorState().doc;
    act(() =>
      editorState().openDocument({ ...doc, components: doc.components.map((c) => ({ ...c })) }),
    );
    expect(renders.symbols).toBe(doc.components.length);
  });
});
