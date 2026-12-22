import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_SCHEMATIC_PARAMETERS } from "../store";
import { dropComponent, editorState, resetEditorStore } from "../test/editorStore";
import { Inspector } from "./Inspector";
import { SchematicParametersControls } from "./SchematicParametersControls";
import { ValuePopover } from "./ValuePopover";

beforeEach(resetEditorStore);

describe("SchematicParametersControls (#612)", () => {
  it("adds, edits, undoes, and removes schematic parameters", async () => {
    const user = userEvent.setup();
    render(<SchematicParametersControls />);

    const trigger = screen.getByRole("button", { name: "Paramètres (.param)…" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);

    const panel = screen.getByRole("dialog", { name: "Paramètres du schéma" });
    expect(within(panel).getByText(/Aucun paramètre/)).toBeInTheDocument();

    await user.click(within(panel).getByRole("button", { name: "+ Ajouter un paramètre" }));
    const nameInput = within(panel).getByLabelText("Nom du paramètre 1");
    const valueInput = within(panel).getByLabelText("Valeur du paramètre 1");
    expect(nameInput).toHaveFocus();
    expect(nameInput).toHaveValue("P1");
    expect(valueInput).toHaveValue("1k");
    expect(screen.getByRole("button", { name: "Paramètres (.param) : 1" })).toBeInTheDocument();

    await user.clear(nameInput);
    await user.type(nameInput, "Rbase");
    await user.clear(valueInput);
    await user.type(valueInput, "2.2k");
    expect(editorState().doc.parameters).toEqual([{ name: "Rbase", value: "2.2k" }]);

    // Editing the value is one undo step.
    act(() => editorState().undo());
    expect(editorState().doc.parameters).toEqual([{ name: "Rbase", value: "1k" }]);

    await user.click(within(panel).getByRole("button", { name: "Supprimer le paramètre Rbase" }));
    expect(editorState().doc.parameters).toEqual([]);
    expect(screen.getByRole("button", { name: "Paramètres (.param)…" })).toBeInTheDocument();
  });

  it("reports invalid names, duplicates, and cycles live on the panel and trigger button", async () => {
    const user = userEvent.setup();
    render(<SchematicParametersControls />);
    await user.click(screen.getByRole("button", { name: "Paramètres (.param)…" }));
    const panel = screen.getByRole("dialog", { name: "Paramètres du schéma" });

    await user.click(within(panel).getByRole("button", { name: "+ Ajouter un paramètre" }));
    const name1 = within(panel).getByLabelText("Nom du paramètre 1");
    await user.clear(name1);
    await user.type(name1, "2x");
    expect(name1).toHaveAttribute("aria-invalid", "true");
    expect(within(panel).getByText(/commençant par une lettre/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Paramètres (.param) : à corriger" }),
    ).toBeInTheDocument();

    await user.clear(name1);
    await user.type(name1, "A");
    await user.click(within(panel).getByRole("button", { name: "+ Ajouter un paramètre" }));
    const name2 = within(panel).getByLabelText("Nom du paramètre 2");
    await user.clear(name2);
    await user.type(name2, "a");
    expect(name2).toHaveAttribute("aria-invalid", "true");
    expect(within(panel).getByText(/porte déjà ce nom/)).toBeInTheDocument();

    await user.clear(name2);
    await user.type(name2, "B");
    const val1 = within(panel).getByLabelText("Valeur du paramètre 1");
    const val2 = within(panel).getByLabelText("Valeur du paramètre 2");
    await user.clear(val1);
    await user.type(val1, "B*2");
    await user.clear(val2);
    await user.type(val2, "A/2");
    expect(val1).toHaveAttribute("aria-invalid", "true");
    expect(val2).toHaveAttribute("aria-invalid", "true");
    expect(within(panel).getAllByText(/A → B → A/)).toHaveLength(2);
  });

  it("closes on Escape or outside click and stops typing shortcuts from reaching the editor", async () => {
    const user = userEvent.setup();
    const keySpy = vi.fn();
    window.addEventListener("keydown", keySpy);
    try {
      render(
        <div>
          <SchematicParametersControls />
          <button type="button">Dehors</button>
        </div>,
      );
      await user.click(screen.getByRole("button", { name: "Paramètres (.param)…" }));
      const panel = screen.getByRole("dialog", { name: "Paramètres du schéma" });
      await user.click(within(panel).getByRole("button", { name: "+ Ajouter un paramètre" }));

      keySpy.mockClear();
      await user.type(within(panel).getByLabelText("Nom du paramètre 1"), "r");
      expect(keySpy).not.toHaveBeenCalled();

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog", { name: "Paramètres du schéma" })).toBeNull();

      await user.click(screen.getByRole("button", { name: "Paramètres (.param) : 1" }));
      expect(screen.getByRole("dialog", { name: "Paramètres du schéma" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Dehors" }));
      expect(screen.queryByRole("dialog", { name: "Paramètres du schéma" })).toBeNull();
    } finally {
      window.removeEventListener("keydown", keySpy);
    }
  });

  it("lets Inspector and ValuePopover accept braced formulas of schematic parameters", async () => {
    const user = userEvent.setup();
    const r = dropComponent("resistor");
    act(() => editorState().addSchematicParameter({ name: "Rbase", value: "1k" }));
    render(
      <>
        <Inspector />
        <ValuePopover
          componentId={r.id}
          viewport={{ x: 200, y: 200, scale: 1 }}
          canvasWidth={800}
          onClose={() => {}}
        />
      </>,
    );

    const inspectorField = screen.getByLabelText("Résistance");
    await user.clear(inspectorField);
    await user.type(inspectorField, "{2*Rbase}".replaceAll("{", "{{"));
    expect(inspectorField).not.toHaveAttribute("aria-invalid");
    expect(screen.getByLabelText("Résistance", { selector: "input" })).toHaveValue("{2*Rbase}");
    for (const input of screen.getAllByDisplayValue("{2*Rbase}")) {
      expect(input).not.toHaveAttribute("aria-invalid");
    }

    await user.clear(inspectorField);
    await user.type(inspectorField, "{2*inconnu}".replaceAll("{", "{{"));
    for (const input of screen.getAllByDisplayValue("{2*inconnu}")) {
      expect(input).toHaveAttribute("aria-invalid", "true");
    }
    expect(screen.getAllByText(/« inconnu » n'est pas connu/).length).toBeGreaterThanOrEqual(1);
  });
});

describe("M read as milli in a parameter (#766)", () => {
  const MILLI = "« M » veut dire milli en SPICE. Pour méga, écris « 1Meg ».";

  it("warns on the button while the panel is closed, then under the value", async () => {
    const user = userEvent.setup();
    act(() => editorState().addSchematicParameter({ name: "P", value: "1M" }));
    render(<SchematicParametersControls />);
    const trigger = screen.getByRole("button", { name: "Paramètres (.param) : à vérifier" });
    expect(trigger).toHaveAttribute("title", MILLI);

    await user.click(trigger);
    const value = screen.getByLabelText("Valeur du paramètre 1");
    expect(value).toHaveAccessibleDescription(MILLI);
    // A warning: the value can be simulated.
    expect(value).not.toHaveAttribute("aria-invalid");

    await user.type(value, "eg");
    expect(screen.queryByText(MILLI)).toBeNull();
    expect(trigger).toHaveAccessibleName("Paramètres (.param) : 1");
  });

  it("shows an error of another parameter first", () => {
    act(() => {
      editorState().addSchematicParameter({ name: "P", value: "1M" });
      editorState().addSchematicParameter({ name: "2x", value: "1" });
    });
    render(<SchematicParametersControls />);
    const trigger = screen.getByRole("button", { name: "Paramètres (.param) : à corriger" });
    expect(trigger).toBeInTheDocument();
    expect(trigger).toHaveAttribute("title", expect.stringMatching(/commençant par une lettre/));
  });
});

describe("as many parameters as a schematic file may hold (#766)", () => {
  it("stops adding, and says why", async () => {
    const user = userEvent.setup();
    act(() => {
      for (let i = 0; i < MAX_SCHEMATIC_PARAMETERS - 1; i++) editorState().addSchematicParameter();
    });
    render(<SchematicParametersControls />);
    await user.click(screen.getByRole("button", { name: /^Paramètres \(\.param\)/ }));
    const add = screen.getByRole("button", { name: "+ Ajouter un paramètre" });
    expect(add).toBeEnabled();
    act(() => editorState().addSchematicParameter());
    expect(add).toBeDisabled();
    expect(screen.getByText("Un schéma peut avoir 200 paramètres au plus.")).toBeInTheDocument();
  });
});
