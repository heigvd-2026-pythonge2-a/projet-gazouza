import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SimulationResult } from "../api/client";
import { analysisNodes, analysisSources, toAnalysis } from "../store";
import { fixtureDoc, fixtureResult } from "../store/testFixtures";
import { dropComponent, editorState, resetEditorStore } from "../test/editorStore";
import netlist from "../../../shared/fixtures/divider_op/netlist.json";
import { SETTINGS_ROW_HEIGHT, SimulationControls, SimulationReport } from "./SimulationControls";
import { registerViewCommands } from "./viewCommands";

beforeEach(resetEditorStore);

const analysisOf = () =>
  toAnalysis(
    editorState().analysis,
    analysisSources(editorState().doc),
    analysisNodes(editorState().doc),
  );

describe("SimulationControls (#222)", () => {
  it("sets an .ac analysis on the chosen input source", async () => {
    const user = userEvent.setup();
    const v1 = dropComponent("voltage_source");
    const v2 = dropComponent("voltage_source", { x: 6, y: 0 });
    render(<SimulationControls />);

    await user.selectOptions(screen.getByLabelText("Analyse"), "ac");
    const source = screen.getByLabelText("Source d'entrée");
    expect(source).toHaveValue(v1.id);
    await user.selectOptions(source, v2.id);
    const stop = screen.getByLabelText("Fréquence de fin (Hz)");
    await user.clear(stop);
    await user.type(stop, "1Meg");

    expect(analysisOf()).toEqual({
      analysis: {
        kind: "ac",
        input_source_id: v2.id,
        start_frequency: 10,
        stop_frequency: 1e6,
        points_per_decade: 20,
      },
    });
  });

  it("sweeps a current source in amperes", async () => {
    const user = userEvent.setup();
    dropComponent("current_source");
    render(<SimulationControls />);

    await user.selectOptions(screen.getByLabelText("Analyse"), "dc");
    expect(screen.getByLabelText("Pas du balayage (A)")).toHaveValue("100u");
    expect(analysisOf()).toMatchObject({
      analysis: { kind: "dc", start: 0, stop: 0.01, step: 1e-4 },
    });
  });

  it("gives the default range of its unit to another swept source, unless it was typed", async () => {
    const user = userEvent.setup();
    dropComponent("voltage_source");
    const i1 = dropComponent("current_source", { x: 6, y: 0 });
    render(<SimulationControls />);

    await user.selectOptions(screen.getByLabelText("Analyse"), "dc");
    const source = screen.getByLabelText("Source balayée");
    expect(screen.getByLabelText("Valeur de fin (V)")).toHaveValue("5");
    await user.selectOptions(source, i1.id);
    expect(screen.getByLabelText("Valeur de fin (A)")).toHaveValue("10m");

    const stop = screen.getByLabelText("Valeur de fin (A)");
    await user.clear(stop);
    await user.type(stop, "50m");
    await user.selectOptions(source, editorState().doc.components[0]!.id);
    expect(screen.getByLabelText("Valeur de fin (V)")).toHaveValue("50m");
  });

  it("offers no source to choose when the schematic has none", async () => {
    const user = userEvent.setup();
    render(<SimulationControls />);
    act(() => void dropComponent("resistor"));

    await user.selectOptions(screen.getByLabelText("Analyse"), "dc");
    expect(screen.getByLabelText("Source balayée")).toBeDisabled();
    expect(analysisOf()).toEqual({ error: expect.stringMatching(/source/) });
  });
});

describe("SimulationReport (#253)", () => {
  it("shows on the schematic what an error points at when it is clicked", async () => {
    const user = userEvent.setup();
    const show = vi.fn();
    const unregister = registerViewCommands({
      zoomIn() {},
      zoomOut() {},
      fit() {},
      show,
      exportImage: async () => null,
    });
    editorState().openDocument(fixtureDoc("divider_op"));
    const result = {
      analysis: "op",
      traces: [],
      errors: [
        {
          code: "SINGULAR_MATRIX",
          message: "Le nœud « out » est flottant.",
          targets: [{ net: "out" }],
        },
        { code: "SIMULATION_FAILED", message: "ngspice a échoué." },
      ],
    } as SimulationResult;
    act(() => editorState().setSimulation(result, netlist.nets));
    render(<SimulationReport />);

    // An error that points at nothing is plain text.
    expect(screen.queryByRole("button", { name: "ngspice a échoué." })).toBeNull();
    expect(screen.getByText("ngspice a échoué.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /« out » est flottant/ }));
    expect(show).toHaveBeenCalledOnce();
    expect(editorState().selection).toEqual(["w2", "w6", "w8"]);
    unregister();
  });

  it("names the nodes after the schematic and highlights a hovered line (#292)", async () => {
    const user = userEvent.setup();
    editorState().openDocument(fixtureDoc("divider_op"));
    act(() => editorState().setSimulation(fixtureResult("divider_op"), netlist.nets));
    render(<SimulationReport />);

    expect(screen.queryByText(/n\d/)).toBeNull();
    const nodes = screen.getByRole("region", { name: /Potentiels des nœuds/ });
    const out = within(nodes).getByText("out").closest("li")!;
    expect(out).toHaveTextContent("5 V");
    await user.hover(out);
    expect(editorState().reportHighlight).toEqual({ wire: "w2" });
    const source = screen.getByText("V1 fournit").closest("li")!;
    await user.hover(source);
    expect(editorState().reportHighlight).toEqual({ component: "c1" });
    await user.unhover(source);
    expect(editorState().reportHighlight).toBeNull();
    // The keyboard highlights a line too.
    act(() => out.focus());
    expect(editorState().reportHighlight).toEqual({ wire: "w2" });
    act(() => out.blur());
    expect(editorState().reportHighlight).toBeNull();
  });

  it("lays the groups side by side and spreads their lines over the width (#586)", () => {
    editorState().openDocument(fixtureDoc("divider_op"));
    act(() => editorState().setSimulation(fixtureResult("divider_op"), netlist.nets));
    render(<SimulationReport />);

    const groups = screen.getAllByRole("region");
    expect(groups.length).toBeGreaterThan(1);
    // The groups wrap onto a new line when the panel is too narrow for them side by side.
    expect(groups[0]!.parentElement).toHaveStyle({ display: "flex", flexWrap: "wrap" });
    for (const group of groups) {
      const lines = within(group).getAllByRole("listitem");
      // A group grows with its number of lines, from a minimum width of one column.
      expect(group.style.flex).toBe(`${lines.length} 1 200px`);
      expect(within(group).getByRole("list")).toHaveStyle({
        display: "grid",
        gridTemplateColumns: "repeat(auto-fill, minmax(min(200px, 100%), 280px))",
      });
    }
  });
});

describe("the line of the analysis settings (#339)", () => {
  it("holds the settings of every analysis, always as high and always last", async () => {
    const user = userEvent.setup();
    render(<SimulationControls />);
    const row = screen.getByRole("group", { name: "Réglages de l'analyse" });
    for (const [kind, field] of [
      ["op", null],
      ["tran", "Durée de la simulation (s)"],
      ["ac", "Fréquence de début (Hz)"],
      ["dc", "Valeur de début (V)"],
      ["tf", "Grandeur de sortie"],
      ["noise", "Nœud de sortie"],
    ] as const) {
      await user.selectOptions(screen.getByLabelText("Analyse"), kind);
      expect(screen.getByRole("group", { name: "Réglages de l'analyse" })).toBe(row);
      expect(row).toHaveStyle({ height: `${SETTINGS_ROW_HEIGHT}px`, order: "1" });
      if (field) expect(row).toContainElement(screen.getByLabelText(field));
      else expect(row).toHaveTextContent("sans réglage");
    }
  });

  it("keeps the Simulate button next to the choice of the analysis, outside that line", () => {
    render(<SimulationControls />);
    const choice = screen.getByLabelText("Analyse");
    const simulate = screen.getByRole("button", { name: /Simuler/ });
    expect(choice.nextElementSibling).toBe(simulate);
    expect(screen.getByRole("group", { name: "Réglages de l'analyse" })).not.toContainElement(
      simulate,
    );
  });
});

describe("the number of points of a transient analysis (#334)", () => {
  it("is typed in the toolbar, with the step it gives next to it", async () => {
    const user = userEvent.setup();
    render(<SimulationControls />);
    await user.selectOptions(screen.getByLabelText("Analyse"), "tran");
    const row = screen.getByRole("group", { name: "Réglages de l'analyse" });
    // 10 ms and 1000 points by default.
    expect(row).toHaveTextContent("soit un pas de 10 µs");

    await user.type(screen.getByLabelText("Nombre de points"), "20000");
    expect(row).toHaveTextContent("soit un pas de 500 ns");
    expect(analysisOf()).toEqual({ analysis: { kind: "tran", stop_time: 0.01, points: 20000 } });

    // An invalid number hides the step, and says what is wrong.
    await user.type(screen.getByLabelText("Nombre de points"), "x");
    expect(row).not.toHaveTextContent("soit un pas");
    expect(screen.getByLabelText("Nombre de points")).toBeInvalid();
    expect(within(row).getByRole("status")).toHaveTextContent(/Nombre de points invalide/);
  });
});

describe("warning about many points (#409)", () => {
  it("shows up next to the settings as soon as they give over 200 000 points", async () => {
    const user = userEvent.setup();
    render(<SimulationControls />);
    await user.selectOptions(screen.getByLabelText("Analyse"), "tran");
    const row = screen.getByRole("group", { name: "Réglages de l'analyse" });
    expect(screen.queryByRole("status")).toBeNull();

    await user.type(screen.getByLabelText("Nombre de points"), "1000000");
    expect(screen.getByRole("status")).toHaveTextContent(/Au moins 1.000.000 points.*longue/);
    expect(row).toContainElement(screen.getByRole("status"));

    // It goes away with the points, and simulating stays possible meanwhile.
    expect(screen.getByRole("button", { name: /Simuler/ })).toBeEnabled();
    await user.clear(screen.getByLabelText("Nombre de points"));
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("values typed in the settings (#766)", () => {
  it("marks a value that cannot be read while it is typed, and says why", async () => {
    const user = userEvent.setup();
    dropComponent("voltage_source");
    render(<SimulationControls />);
    await user.selectOptions(screen.getByLabelText("Analyse"), "ac");
    const stop = screen.getByLabelText("Fréquence de fin (Hz)");
    expect(stop).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByRole("status")).toBeNull();

    await user.clear(stop);
    await user.type(stop, "10kk");
    expect(stop).toBeInvalid();
    expect(stop.title).toMatch(/Valeur non reconnue/);
    const row = screen.getByRole("group", { name: "Réglages de l'analyse" });
    expect(within(row).getByRole("status")).toHaveTextContent(/Valeur non reconnue/);

    // Written with its unit, as the value of a component.
    await user.clear(stop);
    await user.type(stop, "100kHz");
    expect(stop).toBeValid();
    expect(screen.queryByRole("status")).toBeNull();
    expect(analysisOf()).toMatchObject({ analysis: { stop_frequency: 1e5 } });
  });

  it("warns that M is milli, without refusing the value", async () => {
    const user = userEvent.setup();
    render(<SimulationControls />);
    await user.selectOptions(screen.getByLabelText("Analyse"), "tran");
    const stop = screen.getByLabelText("Durée de la simulation (s)");
    await user.clear(stop);
    await user.type(stop, "10M");
    expect(stop).toBeValid();
    expect(screen.getByRole("status")).toHaveTextContent(/milli.*« 10Meg »/);
    expect(analysisOf()).toMatchObject({ analysis: { stop_time: 0.01 } });
  });

  it("says it with the warning about many points in one message, that never scrolls away", async () => {
    const user = userEvent.setup();
    render(<SimulationControls />);
    await user.selectOptions(screen.getByLabelText("Analyse"), "tran");
    const stop = screen.getByLabelText("Durée de la simulation (s)");
    await user.clear(stop);
    await user.type(stop, "10M");
    await user.type(screen.getByLabelText("Pas maximal (s)"), "1n");
    const message = screen.getByRole("status");
    expect(message).toHaveTextContent(/milli.*« 10Meg ».*Au moins 10.000.000 points/);
    // Cut in a narrow window: the whole text is read on hover.
    expect(message.title).toMatch(/milli[^]*Au moins 10.000.000 points[^]*Aucune limite/);
    // Room is kept for its « ⚠… », outside the settings that scroll.
    expect(Number.parseFloat(message.style.minWidth)).toBeGreaterThan(0);
    expect(message.parentElement).toBe(
      screen.getByRole("group", { name: "Réglages de l'analyse" }),
    );
    expect(message.previousElementSibling).toHaveStyle({ overflowX: "auto" });
    expect(message.previousElementSibling).toContainElement(stop);
  });

  it("warns about it in the values of a sweep too", async () => {
    const user = userEvent.setup();
    act(() => editorState().openDocument(fixtureDoc("divider_op")));
    render(<SimulationControls />);
    await user.click(screen.getByRole("button", { name: "Balayage…" }));
    const panel = screen.getByRole("dialog", { name: "Balayage d'un paramètre" });
    await user.selectOptions(
      within(panel).getByLabelText("Composant ou température à balayer"),
      "c3",
    );
    const list = within(panel).getByLabelText("Valeurs à balayer, séparées par des espaces");
    expect(within(panel).getByRole("status")).not.toHaveTextContent(/milli/);
    await user.clear(list);
    await user.type(list, "1k 1M");
    expect(within(panel).getByRole("status")).toHaveTextContent(/2 valeurs.*milli.*« 1Meg »/);

    // Next to an error too, when it is its reason: 1M is below 1k.
    await user.selectOptions(within(panel).getByLabelText("Façon de donner les valeurs"), "decade");
    act(() => editorState().setParameterStep({ start: "1k", stop: "1M" }));
    expect(within(panel).getByRole("status")).toHaveTextContent(/plus grande.*milli.*« 1Meg »/);
  });

  it("does not warn about the values of a component that can no longer be swept", async () => {
    const user = userEvent.setup();
    act(() => editorState().openDocument(fixtureDoc("divider_op")));
    act(() => {
      editorState().setParameterStep({ enabled: true, componentId: "c1", list: "1 1M" });
    });
    render(<SimulationControls />);
    await user.click(screen.getByRole("button", { name: /V1/ }));
    const status = () =>
      within(screen.getByRole("dialog", { name: "Balayage d'un paramètre" })).getByRole("status");
    expect(status()).toHaveTextContent(/milli/);

    // The source that .dc sweeps, then a component that is gone.
    act(() => editorState().setAnalysis({ kind: "dc", dcSource: "c1" }));
    expect(status()).toHaveTextContent(/La source du balayage DC/);
    expect(status()).not.toHaveTextContent(/milli/);
    act(() => {
      editorState().setAnalysis({ kind: "op" });
      editorState().setParameterStep({ componentId: "gone" });
    });
    expect(status()).not.toBeEmptyDOMElement();
    expect(status()).not.toHaveTextContent(/milli/);
  });
});

describe("simulation progress (#242)", () => {
  it("stays hidden when idle or when progress is unknown", () => {
    render(
      <>
        <SimulationControls />
        <SimulationReport />
      </>,
    );
    expect(screen.queryByRole("progressbar")).toBeNull();

    act(() => editorState().setSimulating(true));
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByText("Simulation en cours…")).toBeInTheDocument();
  });

  it("shows progress next to Stop without duplicating it in SimulationReport, and hides it when finished", () => {
    render(
      <>
        <SimulationControls />
        <SimulationReport />
      </>,
    );

    act(() => {
      editorState().setSimulating(true);
      editorState().setSimulationProgress({
        fraction: 0.42,
        value: 0.0042,
        target: 0.01,
        unit: "s",
      });
    });

    const bar = screen.getByRole("progressbar", { name: "Progression de la simulation" });
    expect(bar).toHaveAttribute("aria-valuenow", "42");
    expect(bar).toHaveAttribute("aria-valuetext", "42 % · 4,2 ms / 10 ms");
    expect(bar).toHaveTextContent("42 % · 4,2 ms / 10 ms");
    expect(screen.getByRole("button", { name: /Arrêter/ }).nextElementSibling).toBe(bar);
    expect(screen.getByRole("group", { name: "Réglages de l'analyse" })).not.toContainElement(bar);
    expect(screen.getByText("Simulation en cours…")).toBeInTheDocument();

    act(() => editorState().setSimulating(false));
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("renders indeterminate progress without aria-valuenow when fraction is unknown", () => {
    render(<SimulationControls />);
    act(() => {
      editorState().setSimulating(true);
      editorState().setSimulationProgress({ value: 0.0025, unit: "s" });
    });

    const bar = screen.getByRole("progressbar", { name: "Progression de la simulation" });
    expect(bar).not.toHaveAttribute("aria-valuenow");
    expect(bar).toHaveTextContent("2,5 ms");
  });

  it("coexists with SlowWarning without colliding on role status", async () => {
    const user = userEvent.setup();
    render(<SimulationControls />);
    await user.selectOptions(screen.getByLabelText("Analyse"), "tran");
    await user.type(screen.getByLabelText("Nombre de points"), "1000000");

    act(() => {
      editorState().setSimulating(true);
      editorState().setSimulationProgress({ fraction: 0.25 });
    });

    expect(screen.getByRole("status")).toHaveTextContent(/Au moins 1.000.000 points/);
    expect(screen.getByRole("progressbar")).toHaveTextContent("25 %");
  });
});

describe("a click on Stop handled after the simulation ended (#667)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A backend whose simulations never answer, until they are stopped. */
  function hangingBackend() {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_, reject) =>
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            ),
          ),
      ),
    );
  }

  /** A click on the button made at `timeStamp` (same clock as `performance.now()`). */
  function clickAt(button: HTMLElement, timeStamp: number) {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "timeStamp", { value: timeStamp });
    act(() => {
      button.dispatchEvent(event);
    });
  }

  it("does not run a new simulation, but a click made once Simulate is shown does", async () => {
    hangingBackend();
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((frame) => {
      frames.push(frame);
      return frames.length;
    });
    const clearTimer = vi.spyOn(window, "clearTimeout");
    dropComponent("resistor");
    render(<SimulationControls />);

    // A simulation ends; the page has not drawn a frame since.
    act(() => editorState().setSimulating(true));
    act(() => editorState().setSimulating(false));
    const button = screen.getByRole("button", { name: /Simuler/ });

    // Clicked on « Stop » while the page did not answer: handled now, it is ignored.
    clickAt(button, performance.now());
    expect(editorState().simulating).toBe(false);

    // The frame that shows « Simulate » is drawn; a click older than it is still ignored.
    clearTimer.mockClear();
    const shown = performance.now();
    act(() => frames.forEach((frame) => frame(shown)));
    expect(clearTimer).toHaveBeenCalledTimes(1);
    clickAt(button, shown - 100);
    expect(editorState().simulating).toBe(false);

    // A click made after: it simulates, and the button becomes « Stop ».
    clickAt(button, shown + 100);
    expect(editorState().simulating).toBe(true);
    expect(screen.getByRole("button", { name: /Arrêter/ })).toBeInTheDocument();

    // While it runs, the button stops it at once.
    clickAt(screen.getByRole("button", { name: /Arrêter/ }), shown + 200);
    expect(await screen.findByRole("button", { name: /Simuler/ })).toBeInTheDocument();
    expect(editorState().simulating).toBe(false);
  });

  it("listens again after a while when no frame is drawn (hidden window)", async () => {
    hangingBackend();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    const cancelFrame = vi.spyOn(window, "cancelAnimationFrame");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    dropComponent("resistor");
    render(<SimulationControls />);
    act(() => editorState().setSimulating(true));
    act(() => editorState().setSimulating(false));
    const button = screen.getByRole("button", { name: /Simuler/ });

    clickAt(button, performance.now());
    expect(editorState().simulating).toBe(false);

    act(() => vi.advanceTimersByTime(2000));
    expect(cancelFrame).toHaveBeenCalledWith(1);
    clickAt(button, performance.now() + 100);
    expect(editorState().simulating).toBe(true);

    vi.useRealTimers();
    clickAt(screen.getByRole("button", { name: /Arrêter/ }), performance.now() + 200);
    expect(await screen.findByRole("button", { name: /Simuler/ })).toBeInTheDocument();
  });
});

describe("parameter sweep (#608, #611)", () => {
  it("chooses a component, offers values around its own and counts them", async () => {
    const user = userEvent.setup();
    act(() => editorState().openDocument(fixtureDoc("divider_op")));
    render(<SimulationControls />);

    await user.click(screen.getByRole("button", { name: "Balayage…" }));
    const panel = screen.getByRole("dialog", { name: "Balayage d'un paramètre" });
    await user.selectOptions(
      within(panel).getByLabelText("Composant ou température à balayer"),
      "c3",
    );
    expect(within(panel).getByLabelText("Valeurs à balayer, séparées par des espaces")).toHaveValue(
      "500 1k 2k",
    );
    expect(within(panel).getByRole("status")).toHaveTextContent("3 valeurs");
    expect(screen.getByRole("button", { name: "Balayage : R2, 3 valeurs" })).toBeInTheDocument();

    await user.selectOptions(within(panel).getByLabelText("Façon de donner les valeurs"), "decade");
    const start = within(panel).getByLabelText("Première valeur du balayage");
    await user.clear(start);
    await user.type(start, "1");
    const stop = within(panel).getByLabelText("Dernière valeur du balayage");
    await user.clear(stop);
    await user.type(stop, "1meg");
    const points = within(panel).getByLabelText("Nombre de valeurs par décade ou par octave");
    await user.clear(points);
    await user.type(points, "20");
    expect(within(panel).getByRole("status")).toHaveTextContent("121 valeurs : 100 au plus");
    expect(screen.getByRole("button", { name: "Balayage : à corriger" })).toBeInTheDocument();
  });

  it("asks to choose again when the swept component is deleted, instead of taking another", async () => {
    const user = userEvent.setup();
    act(() => editorState().openDocument(fixtureDoc("divider_op")));
    render(<SimulationControls />);

    await user.click(screen.getByRole("button", { name: "Balayage…" }));
    const panel = screen.getByRole("dialog", { name: "Balayage d'un paramètre" });
    const target = within(panel).getByLabelText("Composant ou température à balayer");
    await user.selectOptions(target, "c3");
    act(() => {
      editorState().select(["c3"]);
      editorState().deleteSelection();
    });
    expect(screen.getByRole("button", { name: "Balayage : à corriger" })).toBeInTheDocument();
    expect(target).toHaveDisplayValue("Choisis ce qui varie…");
    expect(within(panel).getByRole("status")).toHaveTextContent("n'existe plus");

    await user.selectOptions(target, "c2");
    expect(screen.getByRole("button", { name: "Balayage : R1, 3 valeurs" })).toBeInTheDocument();
  });

  it("leaves the source of a .dc analysis out of the components to sweep", async () => {
    const user = userEvent.setup();
    act(() => {
      editorState().openDocument(fixtureDoc("divider_op"));
      editorState().setAnalysis({ kind: "dc", dcSource: "c1" });
    });
    render(<SimulationControls />);

    await user.click(screen.getByRole("button", { name: "Balayage…" }));
    const target = screen.getByLabelText("Composant ou température à balayer");
    expect(
      within(target)
        .getAllByRole("option")
        .map((o) => o.getAttribute("value")),
    ).toEqual(["", "c2", "c3", "@temperature"]);
  });

  it("sweeps the temperature by list or by step only, and turns the sweep off", async () => {
    const user = userEvent.setup();
    act(() => editorState().openDocument(fixtureDoc("divider_op")));
    render(<SimulationControls />);

    await user.click(screen.getByRole("button", { name: "Balayage…" }));
    const target = screen.getByLabelText("Composant ou température à balayer");
    await user.selectOptions(target, "@temperature");
    const modes = within(screen.getByLabelText("Façon de donner les valeurs")).getAllByRole(
      "option",
    );
    expect(modes.map((o) => o.textContent)).toEqual(["Liste", "De … à …, par pas"]);
    expect(screen.getByLabelText("Valeurs à balayer, séparées par des espaces")).toHaveValue(
      "-20 27 85",
    );
    expect(editorState().parameterStep).toMatchObject({ enabled: true, target: "temperature" });

    await user.selectOptions(target, "");
    expect(editorState().parameterStep.enabled).toBe(false);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Balayage…" })).toBeInTheDocument();
  });
});

describe("report of a sweep (#608)", () => {
  it("names the swept values, and which one the operating point shows", () => {
    const result = fixtureResult("divider_op");
    const swept: SimulationResult = {
      ...result,
      sweep: { target: "component", component_id: "c3", name: "R2", unit: "Ω" },
      steps: [
        { value: 1000, traces: result.traces },
        { value: 2200, traces: result.traces },
      ],
    };
    act(() => {
      editorState().openDocument(fixtureDoc("divider_op"));
      editorState().setSimulation(swept);
    });
    render(<SimulationReport />);
    expect(
      screen.getByText(/Balayage de R2 : 2 valeurs \(1 kΩ, 2,2 kΩ\)\. .*R2 = 1 kΩ\./),
    ).toBeInTheDocument();
  });
});

describe(".tf and .noise settings (#609, #610)", () => {
  it("configures a .tf analysis for node voltage, differential reference, and source current", async () => {
    const user = userEvent.setup();
    act(() => editorState().openDocument(fixtureDoc("divider_op")));
    render(<SimulationControls />);

    await user.selectOptions(screen.getByLabelText("Analyse"), "tf");
    expect(screen.queryByRole("button", { name: /Balayage/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Source d'entrée")).toHaveValue("c1");
    expect(screen.getByLabelText("Grandeur de sortie")).toHaveValue("node:c2:2");
    expect(screen.getByLabelText("Nœud de référence")).toHaveValue("");
    expect(analysisOf()).toEqual({
      analysis: {
        kind: "tf",
        input_source_id: "c1",
        output_pin: { comp: "c2", pin: "2" },
      },
    });

    await user.selectOptions(screen.getByLabelText("Nœud de référence"), "c1:+");
    expect(analysisOf()).toEqual({
      analysis: {
        kind: "tf",
        input_source_id: "c1",
        output_pin: { comp: "c2", pin: "2" },
        output_ref_pin: { comp: "c1", pin: "+" },
      },
    });

    // Picking the reference node as output resets the reference back to ground.
    await user.selectOptions(screen.getByLabelText("Grandeur de sortie"), "node:c1:+");
    expect(screen.getByLabelText("Nœud de référence")).toHaveValue("");
    expect(analysisOf()).toEqual({
      analysis: {
        kind: "tf",
        input_source_id: "c1",
        output_pin: { comp: "c1", pin: "+" },
      },
    });

    // Switching to voltage source current hides the reference node select.
    await user.selectOptions(screen.getByLabelText("Grandeur de sortie"), "src:c1");
    expect(screen.queryByLabelText("Nœud de référence")).not.toBeInTheDocument();
    expect(analysisOf()).toEqual({
      analysis: {
        kind: "tf",
        input_source_id: "c1",
        output_source_id: "c1",
      },
    });
  });

  it("shows a reference node that is gone instead of the ground, until one is chosen", async () => {
    const user = userEvent.setup();
    act(() => editorState().openDocument(fixtureDoc("divider_op")));
    render(<SimulationControls />);
    await user.selectOptions(screen.getByLabelText("Analyse"), "tf");
    // The reference chosen was on a component deleted since.
    act(() => editorState().setAnalysis({ tfRefPin: { comp: "deleted", pin: "1" } }));

    const ref = screen.getByLabelText("Nœud de référence");
    expect(ref).toHaveValue("stale");
    expect(ref).toHaveAttribute("aria-invalid", "true");
    expect(ref).toHaveAttribute("title", expect.stringMatching(/n'existe plus/));
    expect(analysisOf()).toEqual({ error: expect.stringMatching(/n'existe plus/) });

    await user.selectOptions(ref, "");
    expect(editorState().analysis.tfRefPin).toBeNull();
    expect(ref).toHaveValue("");
    expect(ref).not.toHaveAttribute("aria-invalid");
    expect(analysisOf()).toHaveProperty("analysis");
  });

  it("shows a reference node that is now the output node as one to choose again", async () => {
    const user = userEvent.setup();
    act(() => editorState().openDocument(fixtureDoc("divider_op")));
    render(<SimulationControls />);
    await user.selectOptions(screen.getByLabelText("Analyse"), "noise");
    // No output pin set: the output falls back on the "out" node, where the reference is.
    act(() =>
      editorState().setAnalysis({ noiseOutputPin: null, noiseRefPin: { comp: "c7", pin: "1" } }),
    );

    const ref = screen.getByLabelText("Nœud de référence");
    expect(ref).toHaveValue("stale");
    expect(ref).toHaveAttribute("title", expect.stringMatching(/différent du nœud de sortie/));
    await user.selectOptions(ref, "c1:+");
    expect(analysisOf()).toMatchObject({ analysis: { output_ref_pin: { comp: "c1", pin: "+" } } });
  });

  it("disables .tf selects when no sources or non-ground nodes exist", async () => {
    const user = userEvent.setup();
    render(<SimulationControls />);
    act(() => void dropComponent("ground"));

    await user.selectOptions(screen.getByLabelText("Analyse"), "tf");
    expect(screen.getByLabelText("Source d'entrée")).toBeDisabled();
    expect(screen.getByLabelText("Grandeur de sortie")).toBeDisabled();
  });

  it("configures a .noise analysis and warns when points exceed 200 000", async () => {
    const user = userEvent.setup();
    act(() => editorState().openDocument(fixtureDoc("divider_op")));
    render(<SimulationControls />);

    await user.selectOptions(screen.getByLabelText("Analyse"), "noise");
    expect(screen.queryByRole("button", { name: /Balayage/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Source d'entrée")).toHaveValue("c1");
    expect(screen.getByLabelText("Nœud de sortie")).toHaveValue("c2:2");
    expect(screen.getByLabelText("Nœud de référence")).toHaveValue("");

    await user.selectOptions(screen.getByLabelText("Nœud de référence"), "c1:+");
    const stop = screen.getByLabelText("Fréquence de fin (Hz)");
    await user.clear(stop);
    await user.type(stop, "1Meg");
    const points = screen.getByLabelText("Points par décade");
    await user.clear(points);
    await user.type(points, "50");

    expect(analysisOf()).toEqual({
      analysis: {
        kind: "noise",
        input_source_id: "c1",
        output_pin: { comp: "c2", pin: "2" },
        output_ref_pin: { comp: "c1", pin: "+" },
        start_frequency: 10,
        stop_frequency: 1e6,
        points_per_decade: 50,
      },
    });

    await user.clear(points);
    await user.type(points, "100000");
    expect(screen.getByRole("status")).toHaveTextContent(/réduis les points par décade/);
  });
});
