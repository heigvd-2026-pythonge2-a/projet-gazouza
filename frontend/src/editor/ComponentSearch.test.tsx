import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { editorState, resetEditorStore } from "../test/editorStore";
import { handleEditorKey } from "./keyboard";
import { EditorToolbar } from "./Toolbar";

beforeEach(resetEditorStore);

const searchButton = () =>
  screen.getByRole("button", { name: "Rechercher un composant ou un modèle (Ctrl+K)" });
const field = () => screen.getByRole("combobox", { name: "Rechercher un composant ou un modèle" });

describe("component search (#655)", () => {
  it("opens on Ctrl+K and arms the place tool with the model chosen by Enter", async () => {
    const user = userEvent.setup();
    render(<EditorToolbar />);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    await user.keyboard("{Control>}k{/Control}");
    expect(field()).toHaveFocus();
    await user.type(field(), "lt1055");
    expect(screen.getAllByRole("option")[0]).toHaveTextContent("LT1055 (Analog Devices");
    await user.keyboard("{Enter}");
    expect(editorState().tool).toEqual({
      kind: "place",
      type: "opamp_real",
      rotation: 0,
      mirror: false,
      params: { model: "LT1055" },
    });
    // Closed, and the keys go to the schematic again.
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(searchButton()).not.toHaveFocus();
  });

  it("starts a new search on Ctrl+K in the field, and keeps the key from the browser", async () => {
    const user = userEvent.setup();
    render(<EditorToolbar />);
    await user.keyboard("{Control>}k{/Control}");
    await user.type(field(), "lt1055");
    const event = createEvent.keyDown(field(), { key: "k", code: "KeyK", ctrlKey: true });
    fireEvent(field(), event);
    expect(event.defaultPrevented).toBe(true);
    expect(field()).toHaveValue("");
    expect(field()).toHaveFocus();
  });

  it("opens with its button, moves with the arrows and chooses with a click", async () => {
    const user = userEvent.setup();
    render(<EditorToolbar />);
    await user.click(searchButton());
    expect(searchButton()).toHaveAttribute("aria-expanded", "true");
    await user.type(field(), "zener");
    const options = screen.getAllByRole("option");
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowDown}");
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(options.at(-1)).toHaveAttribute("aria-selected", "true");
    // The first result is the type, placed with its default values.
    await user.click(options[0]!);
    expect(editorState().tool).toEqual({
      kind: "place",
      type: "zener",
      rotation: 0,
      mirror: false,
    });
  });

  it("does not let the digits and letters typed reach the editor shortcuts", async () => {
    const user = userEvent.setup();
    render(<EditorToolbar />);
    window.addEventListener("keydown", handleEditorKey);
    try {
      await user.keyboard("{Control>}k{/Control}");
      await user.type(field(), "1r");
      expect(editorState().tool).toEqual({ kind: "select" });
    } finally {
      window.removeEventListener("keydown", handleEditorKey);
    }
  });

  it("says when nothing matches, and closes on Escape back to its button", async () => {
    const user = userEvent.setup();
    render(<EditorToolbar />);
    await user.click(searchButton());
    expect(screen.getByText(/Tapez le nom d'un composant/)).toBeInTheDocument();
    await user.type(field(), "xyzzy");
    expect(screen.getByRole("status")).toHaveTextContent("Aucun composant ni modèle");
    await user.keyboard("{Enter}");
    expect(editorState().tool).toEqual({ kind: "select" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(searchButton()).toHaveFocus();
  });

  it("closes on a press outside", async () => {
    const user = userEvent.setup();
    render(
      <>
        <EditorToolbar />
        <p>dehors</p>
      </>,
    );
    await user.click(searchButton());
    await user.click(screen.getByText("dehors"));
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });
});
