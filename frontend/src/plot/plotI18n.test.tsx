import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import dividerOpResult from "../../../shared/fixtures/divider_op/result.json";
import dividerNoiseResultJson from "../../../shared/fixtures/divider_op/result_noise.json";
import dividerTfResultJson from "../../../shared/fixtures/divider_op/result_tf.json";
import acResultJson from "../../../shared/fixtures/lowpass_ac/result.json";
import acStepResultJson from "../../../shared/fixtures/lowpass_ac/result_step.json";
import rcTranResult from "../../../shared/fixtures/rc_tran/result.json";
import type { SimulationResult } from "../api/client";
import { useLocaleStore } from "../i18n";
import { PLOT_EXPORT_BACKGROUND_KEY, PLOT_EXPORT_FORMAT_KEY } from "../store";
import { fixtureDoc } from "../store/testFixtures";
import { editorState, resetEditorStore } from "../test/editorStore";
import { PlotPanel } from "./PlotPanel";
import { computeFft } from "./fft";
import { axisLabelForUnit, buildOpCsv, parseCursorInput, resolveCursorJump } from "./plotData";

vi.mock("uplot", () => {
  class MockUPlot {
    opts: { axes?: unknown[]; hooks?: { setScale?: Array<(u: unknown, key: string) => void> } };
    over = document.createElement("div");
    ctx: Record<string, unknown> = {};
    bbox = { left: 0, top: 0, width: 400, height: 240 };
    axes = [{ show: true }, { show: true }, { show: true }];
    scales: Record<string, { min: number; max: number }> = { x: { min: 0, max: 1 } };
    series: Array<{ label?: string; scale?: string; show?: boolean }> = [];
    setData = vi.fn();
    addSeries = vi.fn();
    delSeries = vi.fn();
    batch = vi.fn((fn: (u: MockUPlot) => void) => fn(this));
    setScale = vi.fn();
    setSeries = vi.fn();
    setSize = vi.fn();
    redraw = vi.fn();
    destroy = vi.fn();

    constructor(
      opts: {
        axes?: unknown[];
        series?: Array<{ label?: string; scale?: string; show?: boolean }>;
        hooks?: { setScale?: Array<(u: unknown, key: string) => void> };
      },
      _data: unknown,
      host: HTMLElement,
    ) {
      this.opts = opts;
      this.series = opts.series ?? [];
      host.appendChild(this.over);
    }

    posToVal() {
      return 0;
    }

    valToPos() {
      return 0;
    }
  }
  return { default: MockUPlot };
});

const rcResult = rcTranResult as SimulationResult;
const opResult = dividerOpResult as SimulationResult;
const acResult = acResultJson as SimulationResult;

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.removeItem(PLOT_EXPORT_FORMAT_KEY);
  window.localStorage.removeItem(PLOT_EXPORT_BACKGROUND_KEY);
  resetEditorStore();
  useLocaleStore.getState().setLocale("en");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Plot module in English (#521)", () => {
  it("translates PlotPanel empty, stale, and diagnostic states", () => {
    render(<PlotPanel />);
    expect(screen.getByText("Curves will appear here after a simulation.")).toBeInTheDocument();

    act(() => {
      editorState().openDocument(fixtureDoc("divider_op"));
      editorState().setSimulation({
        analysis: "op",
        errors: [{ code: "NO_GROUND", message: "Le circuit n'a pas de masse." }],
        warnings: [],
        traces: [],
      });
    });

    expect(screen.getByRole("alert")).toHaveTextContent("Error: The circuit has no ground.");

    act(() => {
      editorState().dropComponent("resistor", { x: 10, y: 10 });
    });
    expect(
      screen.getByText("The schematic has changed since this simulation."),
    ).toBeInTheDocument();
  });

  it("translates PlotPanel operating point section and empty message", () => {
    render(<PlotPanel />);

    act(() => {
      editorState().openDocument(fixtureDoc("divider_op"));
      editorState().setSimulation({ analysis: "op", errors: [], warnings: [], traces: [] });
    });
    expect(screen.getByText("No operating point computed.")).toBeInTheDocument();

    act(() => {
      editorState().setSimulation(opResult);
    });
    expect(screen.getByRole("table", { name: "Operating point" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Quantity" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Value" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export CSV" })).toBeInTheDocument();
  });

  it("translates TranChart, MultiTranChart, measurements, and export popover", async () => {
    const user = userEvent.setup();
    render(<PlotPanel />);

    act(() => {
      editorState().openDocument(fixtureDoc("rc_tran"));
      editorState().setSimulation(rcResult);
    });

    expect(await screen.findByRole("group", { name: "Displayed traces" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Zoom (drag)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Place C1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Place C2" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset zoom" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide cursors" })).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Cursor measurements" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Cursor 1" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Delta (Δ)" })).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Waveform measurements" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "RMS" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Full curve" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Between C1 and C2" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add chart" }));
    expect(screen.getByRole("region", { name: "Chart 1" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Chart 2" })).toBeInTheDocument();
    expect(
      screen.getByText("No trace on this chart. Pick a quantity above to move it here."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close this chart" }));

    await user.click(screen.getByRole("button", { name: "Export image" }));
    const dialog = screen.getByRole("dialog", { name: "Export plots as image" });
    expect(dialog).toHaveTextContent("White background");
    expect(dialog).toHaveTextContent("Transparent");
    expect(screen.getByRole("button", { name: "Export…" })).toBeInTheDocument();
  });

  it("translates BodeChart gain unit controls and readout rows", async () => {
    const user = userEvent.setup();
    render(<PlotPanel />);

    act(() => {
      editorState().openDocument(fixtureDoc("lowpass_ac"));
      editorState().setSimulation(acResult);
    });

    expect(await screen.findByRole("group", { name: "Gain unit" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Linear (V/V)" })).toBeInTheDocument();
    expect(screen.getAllByRole("cell", { name: "Gain" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("cell", { name: "Phase" }).length).toBeGreaterThan(0);

    const bodeTable = screen.getByRole("table", { name: "Bode measurements" });
    expect(
      within(bodeTable).getByRole("columnheader", { name: "Max gain (dB)" }),
    ).toBeInTheDocument();
    expect(
      within(bodeTable).getByRole("columnheader", { name: "−3 dB cutoff" }),
    ).toBeInTheDocument();
    expect(within(bodeTable).getByRole("columnheader", { name: "Bandwidth" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Linear (V/V)" }));
    expect(screen.getAllByPlaceholderText("1kHz or 0.7V/V")).toHaveLength(2);

    // Group delay & Nyquist views are localized in English (#617).
    const viewGroup = screen.getByRole("group", { name: "Frequency response view" });
    await user.click(within(viewGroup).getByRole("button", { name: "Group delay" }));
    expect(screen.getAllByPlaceholderText("1kHz or 100µs")).toHaveLength(2);
    await user.click(within(viewGroup).getByRole("button", { name: "Nyquist" }));
    expect(screen.getByRole("img", { name: "Nyquist plot" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset view" })).toBeInTheDocument();
  });

  it("translates the FFT view and the equation label", async () => {
    const user = userEvent.setup();
    render(<PlotPanel />);

    act(() => {
      editorState().openDocument(fixtureDoc("rc_tran"));
      editorState().setSimulation(rcResult);
    });

    expect(await screen.findByText("Equation:")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Listen" })).toBeInTheDocument();
    expect(screen.getByLabelText("Trace to listen to")).toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "FFT" });
    expect(toggle).toHaveAttribute("title", "Show or hide the FFT spectrum of a time-domain trace");
    await user.click(toggle);

    const region = screen.getByRole("region", { name: "FFT spectrum" });
    expect(within(region).getByText("Main peak:")).toBeInTheDocument();
    expect(within(region).getByLabelText("FFT trace")).toBeInTheDocument();
    expect(within(region).getByRole("group", { name: "FFT scale" })).toBeInTheDocument();
    expect(within(region).getByRole("button", { name: "Linear" })).toBeInTheDocument();
    expect(within(region).getByRole("group", { name: "FFT window" })).toBeInTheDocument();
    expect(within(region).getByRole("button", { name: "Rectangular" })).toBeInTheDocument();
    expect(within(region).getByRole("button", { name: "Reset zoom" })).toBeInTheDocument();
    expect(within(region).getByRole("button", { name: "Close the FFT view" })).toBeInTheDocument();
  });

  it("returns translatable FFT error keys", () => {
    expect(computeFft([0, 1], [0, 1]).error).toBe("plot.fft.errorTooFewPoints");
    expect(computeFft([1, 1, 1, 1], [0, 1, 2, 3]).error).toBe("plot.fft.errorZeroDuration");
  });

  it("translates cursor parsing/jump errors and CSV header in plotData", () => {
    expect(parseCursorInput("", "s")).toEqual({
      error: "Enter a position or value (e.g. 5ms or 5V).",
    });
    expect(parseCursorInput("1kdB", "Hz")).toEqual({
      error: 'Invalid value: "1kdB" (no prefix allowed before dB).',
    });
    expect(parseCursorInput("5A", "Hz")).toEqual({
      error: 'Unit "A" does not match this chart.',
    });

    expect(
      resolveCursorJump({
        rawInput: "10V",
        xUnit: "s",
        xMin: 0,
        xMax: 1e-3,
        fromX: 0,
        direction: "next",
        edge: "rising",
        targetSeries: [
          { name: "v(out)", unit: "V", xValues: [0, 1e-3], yValues: [0, 5], xLog: false },
        ],
        preferredTraceName: "v(out)",
      }),
    ).toEqual({
      error: "10 V is never reached on v(out) (rising edge)",
    });

    const csv = buildOpCsv(opResult);
    expect(csv?.split("\n")[0]).toBe("Quantity,Value,Unit");

    expect(axisLabelForUnit("V/s")).toBe("Slope (V/s)");
    expect(axisLabelForUnit("A/s")).toBe("Slope (A/s)");
    expect(axisLabelForUnit("W/s")).toBe("Slope (W/s)");
    expect(axisLabelForUnit("V·s")).toBe("Flux (V·s)");
    expect(axisLabelForUnit("A·s")).toBe("Charge (A·s)");
    expect(axisLabelForUnit("J")).toBe("Energy (J)");
  });

  it("leaks no hardcoded French UI strings or filenames across .tran/.ac/.dc/.op in English (#699)", async () => {
    const user = userEvent.setup();
    URL.createObjectURL = vi.fn(() => "blob:en-csv");
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const { unmount } = render(<PlotPanel />);
    act(() => {
      editorState().openDocument(fixtureDoc("rc_tran"));
      editorState().setSimulation(rcResult);
    });

    const addBtn = await screen.findByRole("button", { name: "Add" });
    expect(addBtn).toBeInTheDocument();
    const eqInput = screen.getByRole("combobox", { name: "Add a trace equation" });
    expect(eqInput).toHaveAttribute("placeholder", "e.g. v(in) - v(out), v(out) * i(R1)");
    expect(screen.getByText("on:")).toBeInTheDocument();
    expect(screen.queryByText(/sur\s*:/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ajouter" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "FFT" }));

    // Open image export dialog too so all visible UI copy is mounted.
    await user.click(screen.getByRole("button", { name: "Export image" }));
    const frenchLeakPatterns = [
      /\bsur\s*:/i,
      /\bAjouter\b/,
      /\bCourbes\b/,
      /\bFréquence\b/,
      /\bTension\b/,
      /\bCourant\b/,
      /\bPic principal\b/,
      /\bMesures\b/,
      /\bFermer\b/,
    ];
    const bodyText = document.body.textContent ?? "";
    for (const pat of frenchLeakPatterns) {
      expect(bodyText, `Unexpected French leak matching ${pat}`).not.toMatch(pat);
    }

    // Export CSV filenames are localized to English.
    await user.click(screen.getByRole("button", { name: "Export CSV" }));
    await user.click(screen.getByRole("button", { name: "CSV export options" }));
    await user.click(screen.getByRole("menuitem", { name: /All raw values/ }));
    const downloads = clickSpy.mock.contexts.map((el) => (el as HTMLAnchorElement).download);
    expect(downloads).toContain("psice-curves.csv");
    expect(downloads).toContain("psice-tran-raw.csv");

    // Check .ac Bode and .op in English contain no French strings either.
    unmount();
    render(<PlotPanel />);
    act(() => {
      editorState().setSimulation(acResult);
    });
    expect(await screen.findByRole("table", { name: "Bode measurements" })).toBeInTheDocument();
    for (const pat of frenchLeakPatterns) {
      expect(document.body.textContent ?? "").not.toMatch(pat);
    }

    act(() => {
      editorState().setSimulation(opResult);
    });
    expect(await screen.findByRole("table", { name: "Operating point" })).toBeInTheDocument();
    for (const pat of frenchLeakPatterns) {
      expect(document.body.textContent ?? "").not.toMatch(pat);
    }

    // Check .tf and .noise in English contain no French strings either.
    act(() => {
      editorState().setSimulation(dividerTfResultJson as SimulationResult);
    });
    expect(
      await screen.findByRole("table", { name: "Transfer function results" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Input resistance (V1)")).toBeInTheDocument();
    for (const pat of frenchLeakPatterns) {
      expect(document.body.textContent ?? "").not.toMatch(pat);
    }

    act(() => {
      editorState().setSimulation(dividerNoiseResultJson as SimulationResult);
    });
    expect(
      await screen.findByRole("table", { name: "Integrated total noise" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Total output noise (v(out))")).toBeInTheDocument();
    for (const pat of frenchLeakPatterns) {
      expect(document.body.textContent ?? "").not.toMatch(pat);
    }

    // Stepped .ac sweep renders English step filter controls without French leaks.
    act(() => {
      editorState().setSimulation(acStepResultJson as SimulationResult);
    });
    const stepBar = await screen.findByRole("group", { name: "Sweep steps" });
    expect(within(stepBar).getByText("C1:")).toBeInTheDocument();
    await user.click(within(stepBar).getByRole("button", { name: "100 nF" }));
    expect(within(stepBar).getByRole("button", { name: "All" })).toBeInTheDocument();

    // Stepped .op temperature sweep translates table columns, cursor placeholders, and CSV headers cleanly.
    const steppedTempOp: SimulationResult = {
      analysis: "op",
      sweep: { target: "temperature", component_id: null, name: "temp", unit: "°C" },
      axis: null,
      traces: [{ name: "v(d)", kind: "voltage", unit: "V", net: "d", values: [0.68], imag: null }],
      steps: [
        {
          value: -40,
          axis: null,
          traces: [
            { name: "v(d)", kind: "voltage", unit: "V", net: "d", values: [0.81], imag: null },
          ],
        },
        {
          value: 25,
          axis: null,
          traces: [
            { name: "v(d)", kind: "voltage", unit: "V", net: "d", values: [0.68], imag: null },
          ],
        },
      ],
    };
    act(() => {
      editorState().setSimulation(steppedTempOp);
    });
    expect(await screen.findAllByPlaceholderText("25°C or 5V")).toHaveLength(2);
    const steppedTable = screen.getByRole("table", { name: "Operating point" });
    expect(
      within(steppedTable).getByRole("columnheader", { name: "Quantity" }),
    ).toBeInTheDocument();
    expect(within(steppedTable).getByRole("columnheader", { name: "Unit" })).toBeInTheDocument();
    expect(
      within(steppedTable).getByRole("columnheader", { name: "T = -40 °C" }),
    ).toBeInTheDocument();
    expect(buildOpCsv(steppedTempOp)?.split("\n")[0]).toBe("Quantity,Unit,T = -40 °C,T = 25 °C");

    const extraFrenchPatterns = [
      ...frenchLeakPatterns,
      /\bToutes\b/,
      /\bUnité\b/,
      /\bGrandeur\b/,
      /\bTempérature\b/,
      /\bÉtapes\b/,
    ];
    for (const pat of extraFrenchPatterns) {
      expect(document.body.textContent ?? "", `Unexpected French leak matching ${pat}`).not.toMatch(
        pat,
      );
    }
    clickSpy.mockRestore();
  });

  it("updates stepped FFT trace options and selection when switching locale FR -> EN", async () => {
    const user = userEvent.setup();
    useLocaleStore.getState().setLocale("fr");
    render(<PlotPanel />);

    const stepTran: SimulationResult = {
      analysis: "tran",
      sweep: { target: "component", component_id: "r1", name: "R1", unit: "Ω" },
      axis: { name: "time", unit: "s", values: [0, 0.001, 0.002, 0.003] },
      traces: [
        {
          name: "v(out)",
          kind: "voltage",
          unit: "V",
          net: "out",
          values: [0, 1, 3, 4],
          imag: null,
        },
      ],
      steps: [
        {
          value: 1000,
          axis: { name: "time", unit: "s", values: [0, 0.001, 0.002, 0.003] },
          traces: [
            {
              name: "v(out)",
              kind: "voltage",
              unit: "V",
              net: "out",
              values: [0, 1, 3, 4],
              imag: null,
            },
          ],
        },
        {
          value: 2200,
          axis: { name: "time", unit: "s", values: [0, 0.001, 0.002, 0.003] },
          traces: [
            {
              name: "v(out)",
              kind: "voltage",
              unit: "V",
              net: "out",
              values: [0, 0.5, 1.5, 2.5],
              imag: null,
            },
          ],
        },
      ],
    };

    act(() => {
      editorState().setSimulation(stepTran);
    });

    await user.click(await screen.findByRole("button", { name: "FFT" }));
    const fftRegionFr = screen.getByRole("region", { name: "Spectre FFT" });
    const traceSelectFr = within(fftRegionFr).getByLabelText("Trace FFT") as HTMLSelectElement;
    expect([...traceSelectFr.options].map((o) => o.value)).toEqual([
      "v(out) (R1 = 1 kΩ)",
      "v(out) (R1 = 2,2 kΩ)",
    ]);

    act(() => {
      useLocaleStore.getState().setLocale("en");
    });

    const fftRegionEn = await screen.findByRole("region", { name: "FFT spectrum" });
    const traceSelectEn = within(fftRegionEn).getByLabelText("FFT trace") as HTMLSelectElement;
    expect([...traceSelectEn.options].map((o) => o.value)).toEqual([
      "v(out) (R1 = 1 kΩ)",
      "v(out) (R1 = 2.2 kΩ)",
    ]);
    expect(traceSelectEn.value).toBe("v(out) (R1 = 1 kΩ)");
  });
});
