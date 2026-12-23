import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Konva from "konva";
import { Layer, Stage } from "react-konva";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TEXT_PAD, textBounds, useEditorStore, type EditorText, type TextStyle } from "../store";
import { installFakeCanvas } from "../test/canvas";
import { editorState, resetEditorStore } from "../test/editorStore";
import { FreeText } from "./FreeText";
import { TextStyleControls } from "./TextStyleControls";
import { GRID } from "./theme";

installFakeCanvas();
beforeEach(resetEditorStore);

const text = (): EditorText => editorState().doc.texts[0]!;

/** The controls of a text of the store, as in the properties panel. */
function Controls() {
  const shown = useEditorStore((s) => s.doc.texts[0]!);
  return <TextStyleControls text={shown} />;
}

function open(style: Partial<TextStyle> = {}) {
  act(() => {
    editorState().startText();
    editorState().placeText({ x: 2, y: 3 });
    editorState().setTextStyle("t1", style);
  });
  render(<Controls />);
}

const menu = () => screen.getByLabelText("Taille");
const height = () => screen.getByLabelText("Hauteur des lettres, en pas de grille");

describe("size of a free text (#591)", () => {
  it("writes the name of a size chosen in the menu, and shows its height", async () => {
    const user = userEvent.setup();
    open();
    expect(menu()).toHaveValue("normal");
    expect(height()).toHaveValue(0.7);
    await user.selectOptions(menu(), "Grand");
    expect(text().size).toBe("large");
    expect(height()).toHaveValue(0.95);
    expect(screen.queryByRole("option", { name: "Autre" })).toBeNull();
  });

  it("takes any height typed, in one undo step", async () => {
    const user = userEvent.setup();
    open({ size: "title" });
    await user.clear(height());
    await user.type(height(), "2.25");
    expect(text().size).toBe(2.25);
    expect(menu()).toHaveDisplayValue("Autre");
    await user.keyboard("{Enter}");
    expect(height()).not.toHaveFocus();
    expect(height()).toHaveValue(2.25);
    act(() => editorState().undo());
    expect(text().size).toBe("title");
    expect(height()).toHaveValue(1.3);
  });

  it("goes back to the name when the height of a named size is typed", async () => {
    const user = userEvent.setup();
    open({ size: 2 });
    await user.clear(height());
    await user.type(height(), "0.95");
    expect(text().size).toBe("large");
    expect(menu()).toHaveValue("large");
  });

  it("says the limits, and keeps the last good height", async () => {
    const user = userEvent.setup();
    open();
    await user.clear(height());
    expect(height()).toHaveAttribute("aria-invalid", "true");
    expect(height()).toHaveAccessibleDescription("Choisis une hauteur de 0,3 à 5 pas de grille.");
    await user.type(height(), "40");
    expect(height()).toHaveAttribute("aria-invalid", "true");
    expect(text().size).toBe(4);
    await user.tab();
    expect(height()).toHaveValue(4);
    expect(height()).not.toHaveAttribute("aria-invalid");
  });

  it("takes the height back on Escape, without undoing anything else nor reaching the app", async () => {
    const user = userEvent.setup();
    const keys = vi.fn();
    open({ bold: true });
    window.addEventListener("keydown", keys);
    await user.click(height());
    await user.keyboard("{Control>}a{/Control}3");
    expect(text().size).toBe(3);
    keys.mockClear();
    await user.keyboard("{Escape}");
    expect(text().size).toBeUndefined();
    expect(text().bold).toBe(true);
    expect(height()).toHaveValue(0.7);

    // Nothing usable was typed: there is nothing to take back.
    await user.clear(height());
    await user.keyboard("{Escape}");
    window.removeEventListener("keydown", keys);
    expect(text().bold).toBe(true);
    expect(keys).not.toHaveBeenCalledWith(expect.objectContaining({ key: "Escape" }));
  });
});

describe("reading direction of a free text (#591)", () => {
  const direction = () => screen.queryByRole("group", { name: "Sens de lecture" });
  const button = (name: string) => screen.getByRole("button", { name });

  it("is only asked for a vertical text, and kept while it is horizontal", async () => {
    const user = userEvent.setup();
    open();
    expect(direction()).toBeNull();
    act(() => editorState().rotate());
    expect(direction()).not.toBeNull();
    expect(button("De bas en haut")).toHaveAttribute("aria-pressed", "true");
    await user.click(button("De haut en bas"));
    expect(text().vertical).toBe("down");
    expect(button("De haut en bas")).toHaveAttribute("aria-pressed", "true");

    act(() => editorState().rotate());
    expect(direction()).toBeNull();
    act(() => editorState().rotate());
    expect(button("De haut en bas")).toHaveAttribute("aria-pressed", "true");
    await user.click(button("De bas en haut"));
    expect(text().vertical).toBeUndefined();
  });

  it("shows the alignment as it is read", async () => {
    const user = userEvent.setup();
    open({ rotation: 90 });
    expect(button("Gauche")).toHaveAttribute("aria-pressed", "true");
    await user.click(button("De haut en bas"));
    // The lines stay against the same side of the block: the right, once read downwards.
    expect(button("Droite")).toHaveAttribute("aria-pressed", "true");
    await user.click(button("Gauche"));
    expect(text().align).toBe("right");
    expect(button("Gauche")).toHaveAttribute("aria-pressed", "true");
  });

  it("draws the letters in the box of the text, whatever its turn, flip, direction and size", () => {
    for (const rotation of [0, 90, 180, 270] as const) {
      for (const vertical of ["up", "down"] as const) {
        for (const mirror of [false, true]) {
          const shown: EditorText = {
            id: "t1",
            position: { x: 2, y: 3 },
            content: "Entrée\n10 V",
            size: 2.5,
            rotation,
            vertical,
            mirror,
          };
          const view = render(
            <Stage width={400} height={400}>
              <Layer>
                <FreeText text={shown} />
              </Layer>
            </Stage>,
          );
          const stage = Konva.stages.at(-1)!;
          const name = `${rotation} ${vertical} ${mirror}`;
          const letters = stage.findOne<Konva.Text>("Text")!;
          expect(letters.fontSize(), name).toBe(2.5 * GRID);
          const expected = rotation % 180 === 0 ? 0 : vertical === "up" ? -90 : 90;
          expect(letters.getAbsoluteRotation(), name).toBeCloseTo(expected);

          const drawn = stage.findOne<Konva.Rect>("Rect")!.getClientRect();
          const { min, max } = textBounds(shown);
          expect(drawn.x, name).toBeCloseTo((min.x - TEXT_PAD) * GRID);
          expect(drawn.y, name).toBeCloseTo((min.y - TEXT_PAD) * GRID);
          expect(drawn.width, name).toBeCloseTo((max.x - min.x + 2 * TEXT_PAD) * GRID);
          expect(drawn.height, name).toBeCloseTo((max.y - min.y + 2 * TEXT_PAD) * GRID);
          view.unmount();
        }
      }
    }
  });
});
