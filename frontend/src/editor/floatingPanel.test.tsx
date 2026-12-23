// The two panels of the analysis settings: parameters (`.param`) and sweep (`.step`).
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useEditorStore } from "../store";
import { fixtureDoc } from "../store/testFixtures";
import { editorState, resetEditorStore } from "../test/editorStore";
import { useKeyboardShortcuts } from "./keyboard";
import { ParameterStepControls } from "./ParameterStepControls";
import { SchematicParametersControls } from "./SchematicParametersControls";

const PANELS = [
  {
    name: "parameters",
    Controls: SchematicParametersControls,
    first: () => screen.getByLabelText("Nom du paramètre 1"),
  },
  {
    name: "sweep",
    Controls: ParameterStepControls,
    first: () => screen.getByLabelText("Composant ou température à balayer"),
  },
];

beforeEach(() => {
  resetEditorStore();
  editorState().openDocument({
    ...fixtureDoc("divider_op"),
    parameters: [{ name: "Rbase", value: "1k" }],
  });
  editorState().selectAll();
});
afterEach(() => vi.restoreAllMocks());

describe.each(PANELS)("the $name panel (#766)", ({ Controls, first }) => {
  function Page() {
    useKeyboardShortcuts();
    return (
      <>
        <button>Avant</button>
        <Controls />
        <button>Après</button>
      </>
    );
  }
  const opener = () => screen.getAllByRole("button")[1]!;

  it("opens on its first field; Escape closes it, keeps the selection, and goes back to its button", async () => {
    const user = userEvent.setup();
    render(<Page />);
    const selection = editorState().selection;
    expect(selection.length).toBeGreaterThan(0);

    await user.click(opener());
    expect(first()).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener()).toHaveFocus();
    expect(editorState().selection).toBe(selection);

    // With the focus on the button, outside the panel.
    await user.keyboard("{Enter}");
    await user.tab({ shift: true });
    expect(opener()).toHaveFocus();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(editorState().selection).toBe(selection);

    // Closed, Escape goes to the editor again.
    await user.keyboard("{Escape}");
    expect(editorState().selection).toEqual([]);
  });

  it("closes when Tab goes out of it, and on a press outside, leaving the focus there", async () => {
    const user = userEvent.setup();
    render(<Page />);
    const after = screen.getByRole("button", { name: "Après" });
    await user.click(opener());
    for (let i = 0; i < 10 && document.activeElement !== after; i++) await user.tab();
    expect(after).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(opener());
    await user.click(after);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(after).toHaveFocus();
  });

  it("takes the focus itself while its fields are greyed out", async () => {
    const user = userEvent.setup();
    render(<Page />);
    act(() => useEditorStore.setState({ simulating: true }));
    await user.click(opener());
    expect(screen.getByRole("dialog")).toHaveFocus();
  });

  it("stays inside the window", async () => {
    const user = userEvent.setup();
    let left = 0;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.getAttribute("role") === "dialog"
        ? new DOMRect(0, 0, 300, 100)
        : new DOMRect(left, 0, 80, 20);
    });
    render(<Page />);
    for (const [at, shown] of [
      [200, 200],
      [window.innerWidth - 90, window.innerWidth - 300 - 8],
      [-40, 8],
    ] as const) {
      left = at;
      await user.click(opener());
      expect(screen.getByRole("dialog").style.left, `button at ${at}`).toBe(`${shown}px`);
      await user.click(opener());
    }
  });
});

describe("the sweep panel", () => {
  it("is placed again when what is chosen makes it wider (#766)", async () => {
    const user = userEvent.setup();
    let width = 200;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.getAttribute("role") === "dialog"
        ? new DOMRect(0, 0, width, 100)
        : new DOMRect(window.innerWidth - 250, 0, 80, 20);
    });
    render(<ParameterStepControls />);
    await user.click(screen.getByRole("button"));
    const panel = screen.getByRole("dialog");
    expect(panel.style.left).toBe(`${window.innerWidth - 250}px`);
    width = 400;
    await user.selectOptions(
      within(panel).getByLabelText("Composant ou température à balayer"),
      "@temperature",
    );
    expect(panel.style.left).toBe(`${window.innerWidth - 400 - 8}px`);
  });
});
