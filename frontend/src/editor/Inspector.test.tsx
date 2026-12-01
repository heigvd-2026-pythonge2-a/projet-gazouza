import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { dropComponent, editorState, resetEditorStore } from "../test/editorStore";
import { Inspector } from "./Inspector";

beforeEach(resetEditorStore);

describe("Inspector", () => {
  it("explains what to do when nothing is selected", () => {
    render(<Inspector />);
    expect(screen.getByText(/Sélectionnez un composant/)).toBeInTheDocument();
  });

  it("counts several selected items, and says a wire has no properties", () => {
    const a = dropComponent("resistor");
    const b = dropComponent("resistor", { x: 4, y: 0 });
    render(<Inspector />);
    act(() => editorState().select([a.id, b.id]));
    expect(screen.getByText("2 éléments sélectionnés.")).toBeInTheDocument();

    act(() => {
      editorState().startWiring();
      editorState().wireClick({ x: 10, y: 0 });
      editorState().wireClick({ x: 15, y: 0 });
      editorState().wireClick({ x: 15, y: 0 });
      editorState().setTool({ kind: "select" });
      editorState().select([editorState().doc.wires[0]!.id]);
    });
    expect(screen.getByText("Un fil n'a pas de propriétés.")).toBeInTheDocument();
  });

  it("shows the name and value of the selected component, with its unit", () => {
    dropComponent("resistor");
    render(<Inspector />);
    expect(screen.getByRole("heading")).toHaveTextContent("Résistance — R1");
    expect(screen.getByLabelText("Nom")).toHaveValue("R1");
    expect(screen.getByLabelText("Résistance")).toHaveValue("1k");
    expect(screen.getByText("Ω")).toBeInTheDocument();
    expect(screen.getByText(/« M » veut dire milli/)).toBeInTheDocument();
  });

  it("changes the document while typing, in a single undo step", async () => {
    const user = userEvent.setup();
    dropComponent("resistor");
    render(<Inspector />);
    const field = screen.getByLabelText("Résistance");

    await user.clear(field);
    await user.type(field, "4k7");
    expect(editorState().doc.components[0]!.params.resistance).toBe("4k7");

    act(() => editorState().undo());
    expect(editorState().doc.components[0]!.params.resistance).toBe("1k");
    expect(field).toHaveValue("1k");
  });

  it("edits the content of a selected text over several lines", async () => {
    const user = userEvent.setup();
    act(() => {
      editorState().startText();
      editorState().placeText({ x: 0, y: 0 });
    });
    render(<Inspector />);
    expect(screen.getByRole("heading")).toHaveTextContent("Texte");
    const field = screen.getByLabelText("Contenu");

    await user.clear(field);
    await user.type(field, "Entrée{Enter}10 V");
    expect(editorState().doc.texts[0]!.content).toBe("Entrée\n10 V");
    expect(field).toHaveFocus();

    // Ctrl+Enter keeps it and leaves the field.
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(field).not.toHaveFocus();
    expect(editorState().doc.texts[0]!.content).toBe("Entrée\n10 V");

    // Escape takes back what was just typed.
    await user.type(field, "!");
    await user.keyboard("{Escape}");
    expect(editorState().doc.texts[0]!.content).toBe("Entrée\n10 V");
  });

  it("sets the size, style, alignment, colour and frame of a text, one undo step each (#375)", async () => {
    const user = userEvent.setup();
    act(() => {
      editorState().startText();
      editorState().placeText({ x: 0, y: 0 });
    });
    render(<Inspector />);
    const text = () => editorState().doc.texts[0]!;

    await user.selectOptions(screen.getByLabelText("Taille"), "title");
    expect(text().size).toBe("title");
    await user.click(screen.getByRole("button", { name: "Gras" }));
    await user.click(screen.getByRole("button", { name: "Italique" }));
    expect(screen.getByRole("button", { name: "Gras" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Centre" }));
    await user.click(screen.getByRole("button", { name: "Rouge" }));
    await user.click(screen.getByLabelText("Cadre autour du texte"));
    await user.click(screen.getByLabelText("Texte vertical (tourné de 90°)"));
    expect(text().rotation).toBe(90);
    act(() => editorState().undo());
    expect(text().rotation).toBeUndefined();
    expect(text()).toMatchObject({
      size: "title",
      bold: true,
      italic: true,
      align: "center",
      color: "red",
      frame: true,
    });

    // Each change is a step of its own.
    act(() => editorState().undo());
    expect(text().frame).toBeUndefined();
    expect(text().color).toBe("red");
    act(() => editorState().undo());
    expect(text().color).toBeUndefined();
    act(() => editorState().undo());
    expect(text().align).toBeUndefined();

    // Pressing a button again sets it back, and the text is plain again.
    await user.click(screen.getByRole("button", { name: "Par défaut" }));
    await user.click(screen.getByRole("button", { name: "Gauche" }));
    await user.click(screen.getByRole("button", { name: "Gras" }));
    await user.click(screen.getByRole("button", { name: "Italique" }));
    await user.selectOptions(screen.getByLabelText("Taille"), "normal");
    expect(text().bold).toBeUndefined();
    expect(text().size).toBeUndefined();
  });

  it("Escape takes back what was typed, Enter keeps it; both leave the field", async () => {
    const user = userEvent.setup();
    dropComponent("resistor");
    render(<Inspector />);
    const field = screen.getByLabelText("Résistance");

    await user.type(field, "0");
    await user.keyboard("{Escape}");
    expect(field).toHaveValue("1k");
    expect(field).not.toHaveFocus();

    await user.type(field, "0");
    await user.keyboard("{Enter}");
    expect(field).toHaveValue("1k0");
    expect(field).not.toHaveFocus();
  });

  it("flags an invalid name", async () => {
    const user = userEvent.setup();
    dropComponent("resistor");
    render(<Inspector />);
    const name = screen.getByLabelText("Nom");

    await user.clear(name);
    await user.type(name, "C1");
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Le nom doit commencer par « R ».")).toBeInTheDocument();

    await user.clear(name);
    await user.type(name, "R5");
    expect(name).not.toHaveAttribute("aria-invalid");
  });

  it("checks the values while typing: errors and warnings", async () => {
    const user = userEvent.setup();
    dropComponent("resistor");
    render(<Inspector />);
    const field = screen.getByLabelText("Résistance");

    await user.clear(field);
    await user.type(field, "1,5k");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(/écris « 1.5k »/);

    await user.clear(field);
    await user.type(field, "1M");
    expect(field).not.toHaveAttribute("aria-invalid");
    expect(field).toHaveAccessibleDescription(/« M » veut dire milli/);

    await user.clear(field);
    await user.type(field, "1Meg");
    expect(field).not.toHaveAccessibleDescription();
  });

  it("lays out the many fields of a source on two columns", async () => {
    const user = userEvent.setup();
    dropComponent("voltage_source");
    render(<Inspector />);
    await user.selectOptions(screen.getByLabelText("Forme d'onde"), "Impulsion");
    const grid = screen.getByLabelText("Période").closest("[style*='grid']");
    expect(grid).not.toBeNull();
    // The double-click still goes to the main value, in the grid too.
    expect(grid!.querySelector("[data-value-field]")).not.toBeNull();
  });

  it("shows the parameters of the chosen waveform only", async () => {
    const user = userEvent.setup();
    dropComponent("voltage_source");
    render(<Inspector />);
    expect(screen.getByLabelText("Tension continue")).toBeInTheDocument();
    expect(screen.queryByLabelText("Période")).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Forme d'onde"), "Impulsion");
    expect(editorState().doc.components[0]!.params.waveform).toBe("pulse");
    expect(screen.getByLabelText("Période")).toBeInTheDocument();
    expect(screen.queryByLabelText("Tension continue")).not.toBeInTheDocument();
  });

  it("checks node names and has nothing to edit on a ground", async () => {
    const user = userEvent.setup();
    const label = dropComponent("label");
    render(<Inspector />);
    const net = screen.getByLabelText("Nom du nœud");
    await user.clear(net);
    await user.type(net, "n3");
    expect(screen.getByText(/réservé aux nœuds automatiques/)).toBeInTheDocument();

    act(() => {
      editorState().select([]);
      dropComponent("ground");
    });
    expect(screen.getByText("Ce composant n'a pas de paramètre.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Nom")).not.toBeInTheDocument();
    expect(label.id).toBeTruthy();
  });
});
