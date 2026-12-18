import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLocaleStore } from "../i18n";
import { Stage, Layer } from "react-konva";
import Konva from "konva";
import { installFakeCanvas } from "../test/canvas";
import { defaultText, serializeDoc, setLibrary } from "../store";
import { fixtureDoc, fixtureLibrary, fixtureResult } from "../store/testFixtures";
import { dropComponent, editorState, resetEditorStore } from "../test/editorStore";
import { AnimateButton, AnimationControls } from "./AnimationControls";
import { CloseDialog } from "./CloseDialog";
import { componentMenu } from "./componentMenu";
import { SchematicCanvas } from "./Editor";
import { EmptyCanvasHint } from "./EmptyCanvasHint";
import { ErrorBubbles } from "./ErrorBubbles";
import { openDroppedFile } from "./fileActions";
import { FreeText } from "./FreeText";
import { Inspector } from "./Inspector";
import { LibraryGate } from "./LibraryGate";
import { Palette } from "./Palette";
import { clearRecovery, endRecovery, RECOVERY_KEY } from "./recovery";
import { RecoveryPrompt } from "./RecoveryPrompt";
import { runSimulation } from "./simulationActions";
import { SimulationControls, SimulationReport } from "./SimulationControls";
import { StatusBar } from "./StatusBar";
import { CanvasColorsContext } from "./theme";
import { PALETTES } from "../store";
import { EditorToolbar } from "./Toolbar";
import { answerUnsavedQuestion, askBeforeDroppingChanges } from "./unsavedDialog";
import { ValuePopover } from "./ValuePopover";

installFakeCanvas();

beforeEach(() => {
  resetEditorStore();
  useLocaleStore.getState().setLocale("en");
});

afterEach(() => {
  endRecovery();
  clearRecovery();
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

  it("translates EditorToolbar groups, buttons and export popover", async () => {
    const user = userEvent.setup();
    render(<EditorToolbar />);

    expect(screen.getByRole("group", { name: "File" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Edit" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "View" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New schematic (Ctrl+N)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Settings (Ctrl+,)" })).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Export schematic as image (PNG or SVG)…" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Export as image" });
    expect(dialog).toHaveTextContent("Transparent background");
    expect(screen.getByRole("button", { name: "Export…" })).toBeInTheDocument();
  });

  it("translates SimulationControls and SimulationReport including diagnostics", async () => {
    const user = userEvent.setup();
    render(
      <>
        <SimulationControls />
        <SimulationReport />
      </>,
    );

    expect(screen.getByLabelText("Analysis")).toHaveTextContent("Analysis: Transient (.tran)");
    expect(screen.getByRole("button", { name: "▶ Simulate" })).toBeInTheDocument();
    expect(screen.getByText("Curves will appear here after a simulation.")).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Analysis"), "ac");
    expect(screen.getByLabelText("Input source")).toHaveTextContent("no source");

    await user.selectOptions(screen.getByLabelText("Analysis"), "tf");
    expect(screen.getByLabelText("Analysis")).toHaveTextContent(
      "Analysis: Transfer function (.tf)",
    );
    expect(screen.getByLabelText("Output quantity")).toHaveTextContent("no node");

    await user.selectOptions(screen.getByLabelText("Analysis"), "noise");
    expect(screen.getByLabelText("Analysis")).toHaveTextContent("Analysis: Noise (.noise)");
    expect(screen.getByLabelText("Output node")).toHaveTextContent("no node");
    expect(screen.getByLabelText("Reference node")).toHaveTextContent("Ground (0 V)");

    act(() => {
      editorState().openDocument(fixtureDoc("divider_op"));
      editorState().setSimulation({
        analysis: "op",
        errors: [{ code: "NO_GROUND", message: "Le circuit n'a pas de masse." }],
        warnings: [],
        traces: [],
      });
    });
    expect(screen.getByText("Simulation failed:")).toBeInTheDocument();
    expect(screen.getByText("The circuit has no ground.")).toBeInTheDocument();

    act(() => {
      dropComponent("resistor", { x: 10, y: 10 });
    });
    expect(
      screen.getByText(
        "The schematic has changed since the last simulation: run it again to see the results.",
      ),
    ).toBeInTheDocument();
  });

  it("translates AnimateButton and AnimationControls with English number formatting", async () => {
    const user = userEvent.setup();
    render(
      <>
        <AnimateButton />
        <AnimationControls />
      </>,
    );

    act(() => {
      editorState().openDocument(fixtureDoc("rc_tran"));
      editorState().setSimulation(fixtureResult("rc_tran"));
    });

    await user.click(screen.getByRole("button", { name: "Animate current" }));
    expect(screen.getByRole("button", { name: "Stop animation" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Current animation" })).toBeInTheDocument();
    expect(screen.getByLabelText("Current direction")).toHaveTextContent("Conventional flow");
    expect(screen.getByLabelText("Playback speed")).toHaveTextContent("×0.25");
    await user.click(screen.getByRole("button", { name: "Pause" }));
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
  });

  it("translates CloseDialog and native confirm fallback", async () => {
    const { unmount } = render(<CloseDialog />);
    dropComponent("resistor");
    let pending!: Promise<boolean>;
    act(() => {
      pending = askBeforeDroppingChanges("close");
    });

    const dialog = screen.getByRole("alertdialog", { name: "Close Psice" });
    expect(dialog).toHaveTextContent("The schematic has unsaved changes.");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close without saving" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save and close" })).toBeInTheDocument();
    act(() => answerUnsavedQuestion(false));
    await pending;

    unmount();
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    await askBeforeDroppingChanges("new");
    expect(confirm).toHaveBeenCalledWith(
      "The schematic has unsaved changes. Discard them and continue?",
    );
  });

  it("translates RecoveryPrompt with English date separator", () => {
    window.localStorage.setItem(
      RECOVERY_KEY,
      JSON.stringify({
        format: "psice-recovery",
        version: 1,
        fileName: "bridge.psice",
        savedAt: "2026-11-26T13:05:00.000Z",
        content: serializeDoc(fixtureDoc("divider_op")),
      }),
    );

    render(<RecoveryPrompt />);
    const dialog = screen.getByRole("alertdialog", { name: "Unsaved schematic recovered" });
    expect(dialog).toHaveTextContent(
      /Psice did not close normally\. An unsaved schematic was found \("bridge\.psice"\) \(.* at .*\)\. Restore it\?/,
    );
    expect(screen.getByRole("button", { name: "Discard" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restore" })).toBeInTheDocument();
  });

  it("translates TeamDialog opened from StatusBar", async () => {
    const user = userEvent.setup();
    render(<StatusBar />);

    await user.keyboard("{Control>}{Shift>}E{/Shift}{/Control}");
    const dialog = screen.getByRole("dialog", { name: "The Psice team" });
    expect(dialog).toHaveTextContent("Schematic editor, website, repository management");
    expect(dialog).toHaveTextContent("Esc or click to close");
  });

  it("translates imperative errors in fileActions and simulationActions", async () => {
    const alert = vi.fn();
    vi.stubGlobal("alert", alert);

    await openDroppedFile(new File(["hello"], "notes.txt"));
    expect(alert).toHaveBeenCalledWith(
      '"notes.txt" is not a Psice schematic. Drop a .psice file or an LTspice .asc schematic to open it.',
    );

    await runSimulation();
    expect(editorState().simulationError).toBe(
      "The schematic is empty: place components before simulating.",
    );
  });

  it("translates defaultText, empty FreeText, and SchematicCanvas a11y/zoom in English", () => {
    expect(defaultText()).toBe("Text");

    render(
      <Stage width={200} height={200}>
        <CanvasColorsContext value={PALETTES.light}>
          <Layer>
            <FreeText text={{ id: "t1", position: { x: 0, y: 0 }, content: "" }} />
          </Layer>
        </CanvasColorsContext>
      </Stage>,
    );
    const emptyTextNode = Konva.stages.at(-1)!.findOne<Konva.Text>("Text")!;
    expect(emptyTextNode.text()).toBe("(empty text)");

    render(<SchematicCanvas />);
    expect(screen.getByRole("region", { name: "Schematic editor" })).toBeInTheDocument();
    expect(screen.getByText("100%")).toBeInTheDocument();
  });
});
