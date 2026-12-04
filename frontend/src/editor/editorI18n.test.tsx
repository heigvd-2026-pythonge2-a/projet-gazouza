import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLocaleStore } from "../i18n";
import { setLibrary } from "../store";
import { fixtureLibrary } from "../store/testFixtures";
import { dropComponent, editorState, resetEditorStore } from "../test/editorStore";
import { componentMenu } from "./componentMenu";
import { EmptyCanvasHint } from "./EmptyCanvasHint";
import { ErrorBubbles } from "./ErrorBubbles";
import { Inspector } from "./Inspector";
import { LibraryGate } from "./LibraryGate";
import { Palette } from "./Palette";
import { StatusBar } from "./StatusBar";
import { ValuePopover } from "./ValuePopover";

beforeEach(() => {
  resetEditorStore();
  useLocaleStore.getState().setLocale("en");
});

afterEach(() => {
  setLibrary(fixtureLibrary());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Editor panels in English (#521)", () => {
  it("translates Palette and keeps wire search working", async () => {
    const user = userEvent.setup();
    render(<Palette />);

    expect(screen.getByRole("heading", { name: "Components" })).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Search (Ctrl+F)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Passive$/ })).toBeInTheDocument();
    expect(screen.getByText("Drag onto the schematic")).toBeInTheDocument();

    await user.type(screen.getByRole("searchbox", { name: "Search components" }), "wire");
    expect(screen.getByRole("button", { name: /Wire/ })).toBeInTheDocument();
  });

  it("translates Inspector for empty selection, components and free text styles", () => {
    const { rerender } = render(<Inspector />);
    expect(
      screen.getByText("Select a component or text to view and edit its properties."),
    ).toBeInTheDocument();

    act(() => void dropComponent("resistor"));
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
    expect(screen.getByLabelText("Resistance")).toBeInTheDocument();
    expect(screen.getByText(/Note: "M" means milli, not mega\./)).toBeInTheDocument();

    act(() => {
      editorState().startText();
      editorState().placeText({ x: 0, y: 0 });
    });
    rerender(<Inspector />);
    expect(screen.getByRole("heading", { name: "Text" })).toBeInTheDocument();
    expect(screen.getByLabelText("Content")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bold" })).toHaveTextContent("B");
    expect(screen.getByRole("button", { name: "Left" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Box around text" })).toBeInTheDocument();
  });

  it("translates ValuePopover", () => {
    const r = dropComponent("voltage_source");
    render(
      <div style={{ width: 600, height: 400 }}>
        <ValuePopover componentId={r.id} viewport={{ x: 0, y: 0, scale: 1 }} onClose={() => {}} />
      </div>,
    );
    expect(screen.getByRole("dialog", { name: `Value of ${r.name}` })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "More parameters…" })).toBeInTheDocument();
  });

  it("translates StatusBar, singular/plural unconnected pins and ShortcutsPanel", async () => {
    const user = userEvent.setup();
    render(<StatusBar />);

    expect(screen.getByText(/Click: select/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "About" })).toBeInTheDocument();

    act(() => void dropComponent("ground"));
    expect(screen.getByText("1 unconnected pin")).toBeInTheDocument();

    act(() => void dropComponent("resistor", { x: 10, y: 0 }));
    expect(screen.getByText("3 unconnected pins")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Shortcuts (?)" }));
    const dialog = screen.getByRole("dialog", { name: "Shortcuts" });
    expect(dialog).toHaveTextContent("New schematic");
    expect(dialog).toHaveTextContent("Ctrl+Shift+S");
  });

  it("translates componentMenu items and shortcuts", () => {
    expect(componentMenu(1).map((i) => [i.label, i.shortcut])).toEqual([
      ["Rotate", "R"],
      ["Rotate 45°", "Shift+R"],
      ["Mirror", "M"],
      ["Reset text positions", "O"],
      ["Duplicate", "Ctrl+D"],
      ["Copy", "Ctrl+C"],
      ["Delete", "Del"],
      ["Properties…", undefined],
    ]);
    expect(componentMenu(1, true)[1]?.label).toBe("Rotate the other way");
  });

  it("translates EmptyCanvasHint and its examples list", async () => {
    const user = userEvent.setup();
    render(<EmptyCanvasHint />);

    expect(screen.getByRole("note", { name: "Getting started" })).toHaveTextContent(
      "The schematic is empty",
    );
    await user.click(screen.getByRole("button", { name: "Open an example" }));
    expect(screen.getByRole("button", { name: "Voltage divider (.op)" })).toBeInTheDocument();
  });

  it("translates ErrorBubbles tooltips and aria-labels", () => {
    const r = dropComponent("resistor");
    act(() => void editorState().setParam(r.id, "resistance", ""));
    render(
      <ErrorBubbles
        doc={editorState().doc}
        viewport={{ x: 0, y: 0, scale: 1 }}
        onPick={() => {}}
        marks={[
          {
            key: "error:0",
            level: "error",
            message: "The circuit has no ground.",
            wires: [],
            components: [r.id],
            junctions: [],
            pins: [],
            anchor: { x: 0, y: 0 },
            bounds: { min: { x: 0, y: 0 }, max: { x: 1, y: 1 } },
          },
        ]}
      />,
    );

    expect(screen.getByRole("button", { name: `${r.name}: Value is required.` })).toHaveAttribute(
      "title",
      "Fix in the Properties panel",
    );
    expect(
      screen.getByRole("button", { name: "Simulation error: The circuit has no ground." }),
    ).toHaveAttribute("title", "Select affected elements");
  });

  it("translates LibraryGate loading and error screens", async () => {
    setLibrary([]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 502 })),
    );
    render(<LibraryGate>ready</LibraryGate>);

    expect(screen.getByText("Loading component library…")).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unable to load component library: the simulator is not responding.",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});
