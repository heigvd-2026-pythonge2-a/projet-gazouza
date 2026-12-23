import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type { SimulationResult } from "./api/client";
import App from "./App";
import { SHOW_INSPECTOR_EVENT } from "./editor";
import { DEFAULT_LAYOUT, MIN_RESULTS_HEIGHT, type Layout } from "./layout";
import { LAYOUT_STORAGE_KEY } from "./layout/storage";
import { COLLAPSED_GROUPS_KEY, useThemeStore } from "./store";
import { fixtureDoc, fixtureResult } from "./store/testFixtures";
import { editorState, resetEditorStore } from "./test/editorStore";

// The schematic is drawn by Konva on a <canvas>, which jsdom does not have: a placeholder takes
// its place. Everything around it (toolbar, panels, layout) is the real thing.
vi.mock("./editor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./editor")>()),
  SchematicCanvas: () => <div data-testid="schematic" />,
}));

vi.mock("uplot", () => {
  class MockUPlot {
    opts: {
      scales?: Record<string, unknown>;
      axes?: Array<{ label?: string; show?: boolean }>;
      series?: unknown[];
    };
    data: ArrayLike<number | null | undefined>[];
    over: HTMLDivElement;
    ctx: Record<string, unknown> = {};
    bbox = { left: 0, top: 0, width: 400, height: 240 };
    axes: Array<{ label?: string; show?: boolean }>;
    series: unknown[];
    scales: Record<string, { min: number; max: number }>;
    setData = vi.fn((nextData: ArrayLike<number | null | undefined>[]) => {
      this.data = nextData;
    });
    setScale = vi.fn((key: string, limits: { min: number; max: number }) => {
      this.scales[key] = limits;
    });
    setSeries = vi.fn();
    setSize = vi.fn();
    batch = vi.fn((fn: (u: MockUPlot) => void) => fn(this));
    redraw = vi.fn();
    destroy = vi.fn();
    posToVal = vi.fn(() => 0);
    valToPos = vi.fn(() => 0);
    static Axis = { Side: { Top: 0, Right: 1, Bottom: 2, Left: 3 } };
    static pxRatio = 1;

    constructor(
      opts: {
        scales?: Record<string, unknown>;
        axes?: Array<{ label?: string; show?: boolean }>;
        series?: unknown[];
      },
      data: ArrayLike<number | null | undefined>[],
      host: HTMLElement,
    ) {
      this.opts = opts;
      this.data = data;
      this.axes = (opts.axes ?? []).map((a) => ({ label: a.label, show: a.show ?? true }));
      this.series = opts.series ?? [];
      const xVals = data[0] ?? [0, 1];
      this.scales = {
        x: { min: Number(xVals[0] ?? 0), max: Number(xVals[xVals.length - 1] ?? 1) },
      };
      this.over = document.createElement("div");
      const selectEl = document.createElement("div");
      selectEl.className = "u-select";
      this.over.appendChild(selectEl);
      this.over.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 400, height: 240, right: 400, bottom: 240 }) as DOMRect;
      host.appendChild(this.over);
    }
  }
  return { default: MockUPlot };
});

beforeEach(() => {
  window.localStorage.clear();
  resetEditorStore();
  useThemeStore.setState({ theme: "light", chosen: false });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ status: "ok" })),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });

/** jsdom has no layout: the tests fire the resize observers themselves (#587). */
function fakeResizeObservers() {
  const callbacks = new Set<ResizeObserverCallback>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe() {
        callbacks.add(this.cb);
      }
      unobserve() {}
      disconnect() {
        callbacks.delete(this.cb);
      }
    },
  );
  return { fire: () => act(() => [...callbacks].forEach((cb) => cb([], {} as ResizeObserver))) };
}

/** Gives the column of the results 1000 px, and their content the height `height()`. */
function measureResults(height: () => number) {
  const section = document.querySelector('section[aria-label="Résultats"]')!;
  Object.defineProperty(section.parentElement, "clientHeight", { value: 1000 });
  const content = section.firstElementChild as HTMLElement;
  content.getBoundingClientRect = () => ({ height: height() }) as DOMRect;
}

const storedLayout = (): Partial<Layout> =>
  JSON.parse(window.localStorage.getItem(LAYOUT_STORAGE_KEY) ?? "{}");

describe("App", () => {
  it("has no header bar above the toolbar (#209)", () => {
    render(<App />);
    expect(screen.queryByRole("banner")).not.toBeInTheDocument();
    expect(screen.queryByText(/Backend :/)).not.toBeInTheDocument();
  });

  it("shows the schematic or the results in full screen, and Escape comes back", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(button("Résultats"));
    const results = screen.getByRole("region", { name: "Résultats" });
    const properties = screen.getByRole("region", { name: "Propriétés" });

    await user.click(button("Afficher le schéma en plein écran"));
    expect(screen.getByTestId("schematic")).toBeVisible();
    expect(results).not.toBeVisible();
    expect(properties).not.toBeVisible();

    await user.keyboard("{Escape}");
    expect(results).toBeVisible();
    expect(properties).toBeVisible();

    await user.click(within(results).getByRole("button", { name: /plein écran/ }));
    expect(screen.getByTestId("schematic")).not.toBeVisible();
    expect(screen.getByRole("region", { name: "Résultats" })).toBeVisible();
  });

  it("keeps Escape for the editor while a tool is active", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(button("Afficher le schéma en plein écran"));
    act(() => editorState().startWiring());
    await user.keyboard("{Escape}");
    // Still in full screen: the properties stay hidden.
    expect(screen.getByRole("region", { name: "Propriétés", hidden: true })).not.toBeVisible();
  });

  it("only closes what is open over the full screen with Escape, wherever the focus is (#766)", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(button("Afficher le schéma en plein écran"));
    const inFullScreen = () =>
      expect(screen.getByRole("region", { name: "Propriétés", hidden: true })).not.toBeVisible();

    for (const name of [
      "Balayage…",
      "Paramètres (.param)…",
      "Exporter le schéma en image (PNG ou SVG)…",
    ]) {
      await user.click(button(name));
      act(() => button(name).focus());
      expect(screen.getByRole("dialog"), name).toBeInTheDocument();
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog"), name).toBeNull();
      inFullScreen();
    }

    // A window that blocks the app, the focus lost by a click beside it.
    await user.keyboard("{Control>}{Shift>}E{/Shift}{/Control}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    act(() => (document.activeElement as HTMLElement).blur());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    inFullScreen();

    // Nothing is open any more: Escape leaves the full screen.
    await user.keyboard("{Escape}");
    expect(screen.getByRole("region", { name: "Propriétés" })).toBeVisible();
  });

  it("starts without the results, even if they were shown when the app was closed (#96)", () => {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ resultsVisible: true }));
    render(<App />);
    expect(document.querySelector('section[aria-label="Résultats"]')).not.toBeVisible();
  });

  it("shows the results only after a simulation, or on demand (#96)", async () => {
    const user = userEvent.setup();
    render(<App />);
    // Hidden itself (display: none), it has no accessible name: found by its label instead.
    const results = document.querySelector('section[aria-label="Résultats"]')!;
    expect(results).not.toBeVisible();

    act(() => {
      editorState().openDocument(fixtureDoc("divider_op"));
      editorState().setSimulation(fixtureResult("divider_op"));
    });
    expect(results).toBeVisible();

    await user.click(button("Masquer les résultats"));
    expect(results).not.toBeVisible();
    expect(JSON.parse(window.localStorage.getItem(LAYOUT_STORAGE_KEY) ?? "{}").resultsVisible).toBe(
      false,
    );
    // Every simulation shows them again.
    act(() => editorState().setSimulation(fixtureResult("divider_op")));
    expect(results).toBeVisible();

    // A new schematic starts without them.
    act(() => editorState().newDocument());
    expect(results).not.toBeVisible();
    await user.click(button("Résultats"));
    expect(results).toBeVisible();
  });

  it("closes the properties and shows them again (#164)", async () => {
    const user = userEvent.setup();
    render(<App />);
    const properties = screen.getByRole("region", { name: "Propriétés" });
    await user.click(button("Masquer les propriétés"));
    expect(properties).not.toBeVisible();
    await user.click(button("Propriétés"));
    expect(properties).toBeVisible();

    await user.click(button("Masquer les propriétés"));
    act(() => void window.dispatchEvent(new Event(SHOW_INSPECTOR_EVENT)));
    expect(properties).toBeVisible();
  });

  it("leaves a handle for each hidden panel, which opens it again (#198)", async () => {
    const user = userEvent.setup();
    render(<App />);
    const properties = screen.getByRole("region", { name: "Propriétés" });
    const results = document.querySelector('section[aria-label="Résultats"]')!;
    // Before any simulation the results are hidden: their handle is at the top of the column.
    await user.click(button("Afficher le panneau Résultats"));
    expect(results).toBeVisible();

    await user.click(button("Masquer les propriétés"));
    await user.click(button("Masquer les résultats"));
    expect(properties).not.toBeVisible();
    // Both hidden: two handles at the window edge.
    await user.click(button("Afficher le panneau Propriétés"));
    expect(properties).toBeVisible();
    expect(button("Afficher le panneau Résultats")).toBeVisible();
  });

  it("folds the right column when its splitter is dragged well under its width (#198)", () => {
    HTMLElement.prototype.setPointerCapture = vi.fn();
    render(<App />);
    const properties = screen.getByRole("region", { name: "Propriétés" });
    const bar = screen.getByRole("separator", { name: "Redimensionner le panneau de droite" });
    fireEvent.pointerDown(bar, { button: 0, clientX: 500, pointerId: 1 });
    fireEvent.pointerMove(bar, { clientX: 700, pointerId: 1 });
    // Still open while dragging, only faded.
    expect(properties).toBeVisible();
    fireEvent.pointerUp(bar, { pointerId: 1 });
    expect(properties).not.toBeVisible();
    // Reopened at the width it had before the drag.
    const stored = JSON.parse(window.localStorage.getItem(LAYOUT_STORAGE_KEY) ?? "{}");
    expect(stored).toMatchObject({ inspectorVisible: false, sideWidth: 440 });
    fireEvent.click(button("Afficher le panneau Propriétés"));
    expect(properties).toBeVisible();
  });

  it("keeps the results under the schematic when the right column is folded (#766)", async () => {
    HTMLElement.prototype.setPointerCapture = vi.fn();
    const user = userEvent.setup();
    render(<App />);
    const results = document.querySelector('section[aria-label="Résultats"]')!;
    await user.click(button("Résultats"));
    const fold = () => {
      const bar = screen.getByRole("separator", { name: "Redimensionner le panneau de droite" });
      fireEvent.pointerDown(bar, { button: 0, clientX: 500, pointerId: 1 });
      fireEvent.pointerMove(bar, { clientX: 700, pointerId: 1 });
      fireEvent.pointerUp(bar, { pointerId: 1 });
    };
    fold();
    expect(screen.queryByRole("region", { name: "Propriétés" })).not.toBeInTheDocument();
    expect(results).toBeVisible();

    // On the right, they are in the column: they fold with it.
    await user.click(button("Afficher le panneau Propriétés"));
    await user.click(button(/^Résultats : en bas/));
    const onTheRight = document.querySelector('section[aria-label="Résultats"]')!;
    expect(onTheRight).toBeVisible();
    fold();
    expect(onTheRight).not.toBeVisible();
  });

  it.each(["newDocument", "openDocument"] as const)(
    "shows the schematic again after %s while the results are in full screen (#766)",
    async (action) => {
      const user = userEvent.setup();
      render(<App />);
      act(() => {
        editorState().openDocument(fixtureDoc("divider_op"));
        editorState().setSimulation(fixtureResult("divider_op"));
      });
      await user.click(button("Afficher les résultats en plein écran"));
      expect(screen.getByTestId("schematic")).not.toBeVisible();
      act(() => {
        if (action === "newDocument") editorState().newDocument();
        else editorState().openDocument(fixtureDoc("rc_tran"));
      });
      expect(screen.getByTestId("schematic")).toBeVisible();
    },
  );

  it("goes back to full screen once the properties are done with (#95)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<App />);
    const properties = screen.getByRole("region", { name: "Propriétés" });

    await user.click(button("Afficher le schéma en plein écran"));
    act(() => void window.dispatchEvent(new Event(SHOW_INSPECTOR_EVENT)));
    expect(properties).toBeVisible();
    act(() => void vi.advanceTimersByTime(3500));
    expect(properties).not.toBeVisible();

    // Left by hand: it stays left.
    act(() => void window.dispatchEvent(new Event(SHOW_INSPECTOR_EVENT)));
    await user.click(button("Afficher le schéma en plein écran"));
    await user.click(button("Quitter le plein écran (Échap)"));
    act(() => void vi.advanceTimersByTime(3500));
    expect(properties).toBeVisible();
  });

  it("moves the results to the right of the schematic and remembers it", async () => {
    const user = userEvent.setup();
    render(<App />);
    // Under the schematic by default (#519). The button names where the results are now; its
    // tooltip says what a click does.
    expect(button("Résultats : en bas")).toHaveAttribute("title", "Placer les résultats à droite");
    await user.click(button("Résultats : en bas"));
    expect(button("Résultats : à droite")).toBeInTheDocument();
    const stored = JSON.parse(window.localStorage.getItem(LAYOUT_STORAGE_KEY) ?? "{}");
    expect(stored.resultsPosition).toBe("right");

    await user.click(button("Réinitialiser la disposition"));
    expect(button("Résultats : en bas")).toBeInTheDocument();
  });

  it("fits the results to their content at the end of each simulation only (#587)", () => {
    const { fire } = fakeResizeObservers();
    const storedFraction = () => storedLayout().resultsFraction;

    render(<App />);
    let contentHeight = 414;
    measureResults(() => contentHeight);

    // No simulation yet: the stored size stays.
    fire();
    expect(storedFraction()).toBe(DEFAULT_LAYOUT.resultsFraction);

    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    act(() => {
      editorState().openDocument(fixtureDoc("divider_op"));
      editorState().setSimulation(fixtureResult("divider_op"));
    });
    // A window in the background draws nothing for a while: the fit waits for the first measure.
    act(() => void vi.advanceTimersByTime(5000));
    fire();
    // 414 px of content plus 8 px of padding above and under it.
    expect(storedFraction()).toBeCloseTo(0.43);

    // A shorter result shrinks the panel, never under its smallest height.
    contentHeight = 20;
    act(() => editorState().setSimulation(fixtureResult("divider_op")));
    fire();
    expect(storedFraction()).toBeCloseTo(MIN_RESULTS_HEIGHT / 1000);

    // Once the content has settled, a later change of its height leaves the panel alone.
    act(() => void vi.advanceTimersByTime(2000));
    contentHeight = 414;
    fire();
    expect(storedFraction()).toBeCloseTo(MIN_RESULTS_HEIGHT / 1000);
  });

  it("leaves the size of results hidden or moved before the fit is done (#587)", () => {
    const { fire } = fakeResizeObservers();
    render(<App />);
    measureResults(() => 414);
    act(() => editorState().openDocument(fixtureDoc("divider_op")));
    const simulate = () => act(() => editorState().setSimulation(fixtureResult("divider_op")));

    // The schematic is full screen at the end of the simulation: shown again, the results
    // keep their size.
    fireEvent.click(button("Afficher le schéma en plein écran"));
    simulate();
    fireEvent.keyDown(document.body, { key: "Escape" });
    fire();
    expect(storedLayout().resultsFraction).toBe(DEFAULT_LAYOUT.resultsFraction);

    // Closed before their first measure (a window in the background), then opened again: same.
    simulate();
    fireEvent.click(button("Résultats"));
    fireEvent.click(button("Résultats"));
    fire();
    expect(storedLayout().resultsFraction).toBe(DEFAULT_LAYOUT.resultsFraction);

    // Moved to the right while the curves still draw: the fit ends there.
    simulate();
    fire();
    expect(storedLayout().resultsFraction).toBeCloseTo(0.43);
    fireEvent.click(button("Résultats : en bas"));
    measureResults(() => 414);
    fire();
    expect(storedLayout().inspectorFraction).toBe(DEFAULT_LAYOUT.inspectorFraction);
  });

  it("starts from the layout saved last time", () => {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ resultsPosition: "right" }));
    render(<App />);
    expect(button("Résultats : à droite")).toBeInTheDocument();
  });

  it("opens Settings with the button or Ctrl+,, changes preferences and resets layout (#520)", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Collapse a palette group first to verify layout reset unfolds it immediately.
    const passivesHeader = screen.getByRole("button", { name: /^Passifs$/ });
    await user.click(passivesHeader);
    expect(passivesHeader).toHaveAttribute("aria-expanded", "false");

    await user.click(button("Paramètres (Ctrl+,)"));
    const dialog = screen.getByRole("dialog", { name: "Paramètres" });
    await user.click(within(dialog).getByRole("radio", { name: /Bleu nuit/ }));
    expect(useThemeStore.getState()).toMatchObject({ theme: "dark", chosen: true });

    await user.click(within(dialog).getByRole("tab", { name: "Disposition" }));
    await user.click(within(dialog).getByRole("radio", { name: /À droite/ }));
    expect(button("Résultats : à droite")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Réinitialiser la disposition" }));
    expect(button("Résultats : en bas")).toBeInTheDocument();
    expect(passivesHeader).toHaveAttribute("aria-expanded", "true");
    expect(window.localStorage.getItem(COLLAPSED_GROUPS_KEY)).toBeNull();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Paramètres" })).toBeNull();

    // Ctrl+, toggles Settings open and closed.
    await user.keyboard("{Control>},{/Control}");
    expect(screen.getByRole("dialog", { name: "Paramètres" })).toBeInTheDocument();
    await user.keyboard("{Control>},{/Control}");
    expect(screen.queryByRole("dialog", { name: "Paramètres" })).toBeNull();
  });

  it("keeps full screen when Escape closes Settings (#552)", async () => {
    const user = userEvent.setup();
    render(<App />);
    const properties = screen.getByRole("region", { name: "Propriétés" });

    await user.click(button("Afficher le schéma en plein écran"));
    expect(properties).not.toBeVisible();

    await user.keyboard("{Control>},{/Control}");
    expect(screen.getByRole("dialog", { name: "Paramètres" })).toBeInTheDocument();

    // First Escape closes Settings only; second Escape leaves full screen.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Paramètres" })).toBeNull();
    expect(screen.getByRole("region", { name: "Propriétés", hidden: true })).not.toBeVisible();

    await user.keyboard("{Escape}");
    expect(properties).toBeVisible();
  });

  it("translates the app shell live when changing language in Settings (#521)", async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(button("Résultats")).toBeInTheDocument();
    expect(button("Propriétés")).toBeInTheDocument();

    await user.keyboard("{Control>},{/Control}");
    const dialog = screen.getByRole("dialog", { name: "Paramètres" });
    await user.click(within(dialog).getByRole("tab", { name: "Langue" }));
    await user.click(within(dialog).getByRole("radio", { name: "English" }));
    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    expect(button("Results")).toBeInTheDocument();
    expect(button("Properties")).toBeInTheDocument();
    expect(button("Results: bottom")).toBeInTheDocument();
    expect(button("Reset layout")).toBeInTheDocument();
  });

  it("keeps PlotPanel mounted across edits and re-simulations (#701)", async () => {
    const user = userEvent.setup();
    render(<App />);

    act(() => {
      editorState().openDocument(fixtureDoc("rc_tran"));
      editorState().setSimulation(fixtureResult("rc_tran"));
    });

    const eqInput = screen.getByRole("combobox", { name: "Ajouter une équation de trace" });
    await user.type(eqInput, "v(in) - v(out)");
    await user.click(screen.getByRole("button", { name: "Ajouter" }));
    expect(screen.getByRole("checkbox", { name: "v(in) - v(out)" })).toBeInTheDocument();

    // Editing the schematic keeps PlotPanel visible with its stale banner and custom equations.
    const resistor = editorState().doc.components.find((c) => c.type === "resistor")!;
    act(() => editorState().setParam(resistor.id, "value", "2k"));
    expect(screen.getByText("Le schéma a été modifié depuis cette simulation.")).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "v(in) - v(out)" })).toBeInTheDocument();

    // Running a new simulation hides PlotPanel via CSS without unmounting it.
    act(() => editorState().setSimulating(true));
    expect(screen.getByText("Simulation en cours…")).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "v(in) - v(out)", hidden: true }),
    ).not.toBeVisible();

    act(() => {
      editorState().setSimulating(false);
      editorState().setSimulation(fixtureResult("rc_tran"));
    });
    expect(screen.getByRole("checkbox", { name: "v(in) - v(out)" })).toBeVisible();
  });

  it("persists layout to localStorage only when a splitter drag ends (#701)", () => {
    HTMLElement.prototype.setPointerCapture = vi.fn();
    render(<App />);
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    const bar = screen.getByRole("separator", { name: "Redimensionner le panneau de droite" });
    fireEvent.pointerDown(bar, { button: 0, clientX: 500, pointerId: 1 });
    fireEvent.pointerMove(bar, { clientX: 460, pointerId: 1 });
    fireEvent.pointerMove(bar, { clientX: 430, pointerId: 1 });
    expect(setItemSpy.mock.calls.filter(([key]) => key === LAYOUT_STORAGE_KEY)).toHaveLength(0);

    fireEvent.pointerUp(bar, { pointerId: 1 });
    const savedCalls = setItemSpy.mock.calls.filter(([key]) => key === LAYOUT_STORAGE_KEY);
    expect(savedCalls).toHaveLength(1);
    expect(JSON.parse(savedCalls[0]![1]).sideWidth).toBe(510);
  });

  it("shows PlotPanel for stepped .op sweeps and SimulationReport for single .op (#608, #611)", () => {
    render(<App />);

    act(() => {
      editorState().openDocument(fixtureDoc("divider_op"));
      editorState().setSimulation(fixtureResult("divider_op"));
    });
    expect(screen.getByRole("checkbox", { name: "Afficher toutes les valeurs" })).toBeVisible();
    expect(
      screen.queryByRole("table", { name: "Point de fonctionnement" }),
    ).not.toBeInTheDocument();

    const baseOp = fixtureResult("divider_op");
    const steppedOp: SimulationResult = {
      ...baseOp,
      sweep: { target: "temperature", name: "temp", unit: "°C" },
      steps: [
        {
          value: 0,
          traces: [
            { name: "v(out)", kind: "voltage", unit: "V", net: "out", values: [5.02], imag: null },
          ],
        },
        {
          value: 25,
          traces: [
            { name: "v(out)", kind: "voltage", unit: "V", net: "out", values: [5.0], imag: null },
          ],
        },
      ],
    };

    act(() => {
      editorState().setSimulation(steppedOp);
    });
    const opTable = screen.getByRole("table", { name: "Point de fonctionnement" });
    expect(opTable).toBeVisible();
    expect(within(opTable).getByRole("columnheader", { name: "T = 0 °C" })).toBeInTheDocument();
    expect(within(opTable).getByRole("columnheader", { name: "T = 25 °C" })).toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: "Afficher toutes les valeurs" }),
    ).not.toBeInTheDocument();
  });
});
