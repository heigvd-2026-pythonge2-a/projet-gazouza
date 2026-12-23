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

  it("puts the name and the value back when they are left empty", async () => {
    const user = userEvent.setup();
    dropComponent("resistor");
    render(<Inspector />);
    const name = screen.getByLabelText("Nom");
    const original = editorState().doc.components[0]!.name;
    await user.clear(name);
    expect(editorState().doc.components[0]!.name).toBe("");
    await user.keyboard("{Enter}");
    expect(editorState().doc.components[0]!.name).toBe(original);

    const value = screen.getByLabelText("Résistance");
    await user.clear(value);
    await user.tab();
    expect(editorState().doc.components[0]!.params.resistance).toBe("1k");

    // A new, non-empty name is kept; Escape still takes back what was typed.
    await user.clear(name);
    await user.type(name, "Rx");
    await user.keyboard("{Enter}");
    expect(editorState().doc.components[0]!.name).toBe("Rx");
    await user.clear(name);
    await user.keyboard("{Escape}");
    expect(editorState().doc.components[0]!.name).toBe("Rx");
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

  it("takes a label named after a supply, like v+ or -15 (#741)", async () => {
    const user = userEvent.setup();
    const label = dropComponent("label");
    render(<Inspector />);
    const net = screen.getByLabelText("Nom du nœud");
    const type = async (text: string) => {
      await user.clear(net);
      await user.type(net, text);
      expect(editorState().doc.components.find((c) => c.id === label.id)!.params.net).toBe(text);
    };

    for (const text of ["v+", "-15"]) {
      await type(text);
      expect(net, text).not.toHaveAttribute("aria-invalid");
      expect(net, text).not.toHaveAccessibleDescription();
    }
    await type("15");
    expect(net).toHaveAttribute("aria-invalid", "true");
    expect(net).toHaveAccessibleDescription(/pas que des chiffres/);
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

  it("edits the points of a PWL source over several lines, on the whole width", async () => {
    const user = userEvent.setup();
    dropComponent("voltage_source");
    render(<Inspector />);
    await user.selectOptions(screen.getByLabelText("Forme d'onde"), "Point par point (PWL)");
    const points = screen.getByLabelText("Points (temps en s, tension en V)");
    expect(points.tagName).toBe("TEXTAREA");
    expect(points).toHaveValue("0 0 1m 5");
    expect(points.closest("[style*='grid-column']")).not.toBeNull();

    // Enter starts a new line (a separator, as in LTspice); Ctrl+Enter keeps the points.
    await user.clear(points);
    await user.type(points, "0 0{Enter}1m 5{Enter}2m 0");
    expect(points).toHaveFocus();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(points).not.toHaveFocus();
    expect(editorState().doc.components[0]!.params.points).toBe("0 0\n1m 5\n2m 0");

    // Emptied then left: the points it had when the field got the focus come back.
    await user.clear(points);
    await user.tab();
    expect(editorState().doc.components[0]!.params.points).toBe("0 0\n1m 5\n2m 0");

    // Escape takes back what was typed.
    await user.type(points, " 3m 1");
    await user.keyboard("{Escape}");
    expect(editorState().doc.components[0]!.params.points).toBe("0 0\n1m 5\n2m 0");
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
