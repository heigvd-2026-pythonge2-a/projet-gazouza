import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import dividerOpResult from "../../../shared/fixtures/divider_op/result.json";
import dividerNoiseResultJson from "../../../shared/fixtures/divider_op/result_noise.json";
import dividerTfResultJson from "../../../shared/fixtures/divider_op/result_tf.json";
import dcResultJson from "../../../shared/fixtures/loaded_divider_dc/result.json";
import acResultJson from "../../../shared/fixtures/lowpass_ac/result.json";
import acStepResultJson from "../../../shared/fixtures/lowpass_ac/result_step.json";
import rcTranResult from "../../../shared/fixtures/rc_tran/result.json";
import type { SimulationResult } from "../api/client";
import {
  PALETTES,
  PLOT_EXPORT_BACKGROUND_KEY,
  PLOT_EXPORT_FORMAT_KEY,
  applyTheme,
  useEditorStore,
  usePreferencesStore,
  useThemeStore,
} from "../store";
import { fixtureDoc } from "../store/testFixtures";
import { installFakeCanvas } from "../test/canvas";
import { editorState, resetEditorStore } from "../test/editorStore";
import { FftChart } from "./FftChart";
import { PlotPanel } from "./PlotPanel";
import { TranChart } from "./TranChart";
import * as plotDataModule from "./plotData";
import { buildPlotData, colorForTrace } from "./plotData";

interface MockOpts {
  padding?: [number, number, number, number];
  scales?: Record<
    string,
    {
      time?: boolean;
      distr?: number;
      log?: number;
      auto?: boolean;
      range?: (
        u: unknown,
        min: number | null,
        max: number | null,
        scaleKey: string,
      ) => [number | null, number | null];
    }
  >;
  axes?: Array<{
    scale?: string;
    label?: string;
    show?: boolean;
    splits?: (u: unknown, axisIdx: number, scaleMin: number, scaleMax: number) => number[];
    values?: (u: unknown, splits: Array<number | null | undefined>) => Array<string | number>;
  }>;
  series?: Array<{
    label?: string;
    scale?: string;
    stroke?: string | ((u: unknown, idx: number) => string);
    show?: boolean;
  }>;
  hooks?: {
    setScale?: Array<(u: unknown, key: string) => void>;
    draw?: Array<(u: unknown) => void>;
  };
}

const mockInstances: Array<{
  opts: MockOpts;
  data: ArrayLike<number | null | undefined>[];
  over: HTMLDivElement;
  ctx: Record<string, unknown>;
  bbox: { left: number; top: number; width: number; height: number };
  axes: Array<{ label?: string; show?: boolean; space?: () => number }>;
  series: Array<{ label?: string; scale?: string; show?: boolean }>;
  scales: Record<string, { min: number; max: number }>;
  setData: ReturnType<typeof vi.fn>;
  addSeries: ReturnType<typeof vi.fn>;
  delSeries: ReturnType<typeof vi.fn>;
  batch: ReturnType<typeof vi.fn>;
  setScale: ReturnType<typeof vi.fn<(key: string, limits: { min: number; max: number }) => void>>;
  setSeries: ReturnType<typeof vi.fn>;
  setSize: ReturnType<typeof vi.fn>;
  redraw: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
}> = [];

vi.mock("uplot", () => {
  class MockUPlot {
    opts: MockOpts;
    data: ArrayLike<number | null | undefined>[];
    over: HTMLDivElement;
    ctx: Record<string, unknown> = {};
    bbox = { left: 0, top: 0, width: 400, height: 240 };
    axes: Array<{ label?: string; show?: boolean; space?: () => number }>;
    series: Array<{ label?: string; scale?: string; show?: boolean }>;
    scales: Record<string, { min: number; max: number }>;
    setData = vi.fn((nextData: ArrayLike<number | null | undefined>[], resetScales = true) => {
      this.data = nextData;
      if (resetScales !== false) {
        const xVals = nextData[0] ?? [0, 1];
        if (xVals.length > 0) {
          this.scales.x = this.applyXRange(xVals[0] ?? 0, xVals[xVals.length - 1] ?? 1);
        }
        this.syncYScales();
      }
    });
    addSeries = vi.fn(
      (
        seriesOpts: {
          label?: string;
          scale?: string;
          stroke?: string | ((u: unknown, idx: number) => string);
          show?: boolean;
        },
        idx?: number,
      ) => {
        this.opts.series = this.opts.series ?? [{}];
        const targetIdx = idx ?? this.opts.series.length;
        this.opts.series.splice(targetIdx, 0, seriesOpts);
        this.series = this.opts.series;
      },
    );
    delSeries = vi.fn((idx: number) => {
      if (this.opts.series && idx >= 1 && idx < this.opts.series.length) {
        this.opts.series.splice(idx, 1);
        this.series = this.opts.series;
      }
    });
    batch = vi.fn((fn: (u: MockUPlot) => void) => {
      fn(this);
    });
    setScale = vi.fn((key: string, limits: { min: number; max: number }) => {
      this.scales[key] = key === "x" ? this.applyXRange(limits.min, limits.max) : limits;
      for (const hook of this.opts.hooks?.setScale ?? []) {
        hook(this, key);
      }
    });
    setSeries = vi.fn((idx: number, opts: { show?: boolean }) => {
      if (this.opts.series?.[idx] && typeof opts.show === "boolean") {
        this.opts.series[idx]!.show = opts.show;
      }
      this.syncYScales();
    });
    setSize = vi.fn();
    redraw = vi.fn(() => {
      // Mirror uPlot: initAxis only populates `space` for axes that were shown at construction,
      // so revealing an axis created with `show: false` throws on the next redraw.
      for (const axis of this.axes) {
        if (axis.show && typeof axis.space !== "function") {
          throw new TypeError("axis.space is not a function");
        }
      }
    });
    destroy = vi.fn();

    constructor(opts: MockOpts, data: ArrayLike<number | null | undefined>[], host: HTMLElement) {
      this.opts = opts;
      this.data = data;
      const padTop = (opts.padding?.[0] ?? 0) * MockUPlot.pxRatio;
      this.bbox = { left: 0, top: padTop, width: 400, height: 240 };
      const xVals = data[0] ?? [0, 1];
      this.axes = (opts.axes ?? [{}, {}, {}]).map((a) => ({
        label: a.label,
        show: a.show ?? true,
        ...(a.show !== false ? { space: () => 30 } : {}),
      }));
      this.series = opts.series ?? [];
      this.scales = {
        x: this.applyXRange(xVals[0] ?? 0, xVals[xVals.length - 1] ?? 1),
      };
      this.syncYScales();
      this.over = document.createElement("div");
      const selectEl = document.createElement("div");
      selectEl.className = "u-select";
      this.over.appendChild(selectEl);
      this.over.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 400, height: 240, right: 400, bottom: 240 }) as DOMRect;
      host.appendChild(this.over);
      mockInstances.push(this);
    }

    applyXRange(min: number, max: number): { min: number; max: number } {
      const xScale = this.opts.scales?.x;
      if (xScale?.range) {
        const [rMin, rMax] = xScale.range(this, min, max, "x");
        return { min: rMin ?? min, max: rMax ?? max };
      }
      // Mirror uPlot's default snapLogX (rangeLog) when no custom range function is provided.
      if (xScale?.distr === 3 && min > 0 && max > 0) {
        const minIncr = 10 ** Math.floor(Math.log10(min));
        const maxIncr = 10 ** Math.ceil(Math.log10(max));
        return {
          min: Math.floor(min / minIncr) * minIncr,
          max: Math.ceil(max / maxIncr) * maxIncr,
        };
      }
      return { min, max };
    }

    syncYScales() {
      const series = this.opts.series ?? [];
      for (const key of Object.keys(this.opts.scales ?? {})) {
        if (key === "x") continue;
        let min = Infinity;
        let max = -Infinity;
        series.forEach((s, idx) => {
          if (idx === 0 || s.scale !== key || s.show === false) return;
          const arr = this.data[idx] ?? [];
          for (let i = 0; i < arr.length; i++) {
            const v = arr[i];
            if (typeof v === "number" && Number.isFinite(v)) {
              if (v < min) min = v;
              if (v > max) max = v;
            }
          }
        });
        if (Number.isFinite(min) && Number.isFinite(max)) {
          if (min === max) {
            min -= 1;
            max += 1;
          }
          this.scales[key] = { min, max };
        }
      }
    }

    posToVal(posCss: number, scaleKey = "x") {
      if (scaleKey !== "x") {
        const { min, max } = this.scales[scaleKey] ?? { min: 0, max: 1 };
        return max - (posCss / 240) * (max - min);
      }
      const { min, max } = this.scales.x ?? { min: 0, max: 1 };
      const isLog = this.opts.scales?.x?.distr === 3;
      if (isLog && min > 0 && max > 0) {
        const lMin = Math.log10(min);
        const lMax = Math.log10(max);
        return 10 ** (lMin + (posCss / 400) * (lMax - lMin));
      }
      return min + (posCss / 400) * (max - min);
    }

    valToPos(val: number, scaleKey = "x", canvasPixels = false) {
      if (scaleKey !== "x") {
        const { min, max } = this.scales[scaleKey] ?? { min: 0, max: 1 };
        const offset = canvasPixels ? this.bbox.top : 0;
        return offset + (max === min ? 0 : ((max - val) / (max - min)) * 240);
      }
      const { min, max } = this.scales.x ?? { min: 0, max: 1 };
      const isLog = this.opts.scales?.x?.distr === 3;
      if (isLog && min > 0 && max > 0 && val > 0) {
        const lMin = Math.log10(min);
        const lMax = Math.log10(max);
        return lMax === lMin ? 0 : ((Math.log10(val) - lMin) / (lMax - lMin)) * 400;
      }
      return max === min ? 0 : ((val - min) / (max - min)) * 400;
    }

    static Axis = { Side: { Top: 0, Right: 1, Bottom: 2, Left: 3 } };
    static pxRatio = 1;
  }
  return { default: MockUPlot };
});

const rcResult = rcTranResult as SimulationResult;
const opResult = dividerOpResult as SimulationResult;
const acResult = acResultJson as SimulationResult;
const dcResult = dcResultJson as SimulationResult;

beforeEach(() => {
  mockInstances.length = 0;
  window.sessionStorage.clear();
  window.localStorage.removeItem(PLOT_EXPORT_FORMAT_KEY);
  window.localStorage.removeItem(PLOT_EXPORT_BACKGROUND_KEY);
  resetEditorStore();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PlotPanel", () => {
  it("shows the placeholder message before any simulation", () => {
    render(<PlotPanel />);
    expect(
      screen.getByText("Les courbes s'afficheront ici après une simulation."),
    ).toBeInTheDocument();
  });

  it("renders rc_tran traces, legend checkboxes, zoom controls, and cursor table", async () => {
    const user = userEvent.setup();
    act(() => {
      editorState().openDocument(fixtureDoc("rc_tran"));
      editorState().setSimulation(rcResult);
    });
    render(<PlotPanel />);

    const legend = screen.getByRole("group", { name: "Traces affichées" });
    for (const name of ["v(in)", "v(out)"]) {
      expect(within(legend).getByLabelText(name)).toBeChecked();
    }
    for (const name of ["i(V1)", "i(R1)", "i(C1)"]) {
      expect(within(legend).queryByLabelText(name)).not.toBeInTheDocument();
    }

    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const chart = mockInstances[0]!;
    expect(chart.opts.scales?.x?.time).toBe(false);
    expect(chart.opts.series).toHaveLength(6);

    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText("Temps (s)")).toBeInTheDocument();
    expect(within(table).getByText("v(out)")).toBeInTheDocument();

    // Probe then unprobe R1 so i(R1) enters the legend history and can be toggled on/off.
    const r1Id = rcResult.traces!.find((t) => t.name === "i(R1)")!.component_id!;
    act(() => {
      editorState().startProbe();
      editorState().probeAt({ component: r1Id });
      editorState().probeAt({ component: r1Id });
    });
    await user.click(within(legend).getByLabelText("i(R1)"));
    expect(within(table).getByText("i(R1)")).toBeInTheDocument();
    await user.click(within(legend).getByLabelText("i(R1)"));
    expect(within(table).queryByText("i(R1)")).not.toBeInTheDocument();
    expect(chart.setSeries).toHaveBeenCalled();

    fireEvent.wheel(chart.over, { deltaY: -100, clientX: 200 });
    expect(chart.setScale).toHaveBeenCalledWith(
      "x",
      expect.objectContaining({
        min: expect.any(Number),
        max: expect.any(Number),
      }),
    );

    await user.click(screen.getByRole("button", { name: "Réinitialiser le zoom" }));
    expect(chart.setScale).toHaveBeenLastCalledWith("x", {
      min: 0,
      max: expect.closeTo(0.005, 6),
    });

    await user.click(screen.getByRole("button", { name: "Placer C1" }));
    fireEvent.mouseDown(chart.over, { button: 0, clientX: 80 });
    fireEvent.mouseUp(window);
    expect(within(table).getByText(/997[.,]617 µs/)).toBeInTheDocument();

    await user.click(within(legend).getByLabelText("v(in)"));
    await user.click(within(legend).getByLabelText("v(out)"));
    expect(mockInstances).toHaveLength(1);
    expect(chart.axes[1]?.show).toBe(false);

    await user.click(screen.getByRole("button", { name: "Masquer les curseurs" }));
    expect(screen.queryByRole("table", { name: "Mesures des curseurs" })).not.toBeInTheDocument();
  });

  it("initializes hidden Y axes before first draw so probing a current in .tran does not crash", async () => {
    const user = userEvent.setup();
    act(() => {
      editorState().openDocument(fixtureDoc("rc_tran"));
      editorState().setSimulation(rcResult);
    });
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const chart = mockInstances[0]!;
    // All axes must be passed to uPlot with show: true so uPlot initializes their functions,
    // then the unused current axis is hidden before the first draw.
    expect(chart.opts.axes?.every((a) => a.show !== false)).toBe(true);
    expect(chart.axes[1]?.show).toBe(true);
    expect(chart.axes[2]?.show).toBe(false);

    // Probe R1: switches visible traces from voltages to i(R1) only.
    const r1Id = rcResult.traces!.find((t) => t.name === "i(R1)")!.component_id!;
    act(() => {
      editorState().startProbe();
      editorState().probeAt({ component: r1Id });
    });

    await waitFor(() => {
      expect(chart.axes[1]?.show).toBe(false);
      expect(chart.axes[2]?.show).toBe(true);
    });
    expect(chart.redraw).toHaveBeenCalled();

    // Re-enabling a voltage trace shows both axes without error.
    const legend = screen.getByRole("group", { name: "Traces affichées" });
    await user.click(within(legend).getByLabelText("v(out)"));
    await waitFor(() => {
      expect(chart.axes[1]?.show).toBe(true);
      expect(chart.axes[2]?.show).toBe(true);
    });
  });

  it("dragging C1 directly on its line does not trigger uPlot drag-zoom", async () => {
    const user = userEvent.setup();
    act(() => editorState().setSimulation(rcResult));
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const chart = mockInstances[0]!;
    const uplotOwnListener = vi.fn();
    chart.over.addEventListener("mousedown", uplotOwnListener);

    await user.click(screen.getByRole("button", { name: "Placer C1" }));
    fireEvent.mouseDown(chart.over, { button: 0, clientX: 80 });
    fireEvent.mouseUp(window);

    await user.click(screen.getByRole("button", { name: "Zoom (glisser)" }));
    uplotOwnListener.mockClear();
    chart.setScale.mockClear();

    fireEvent.mouseDown(chart.over, { button: 0, clientX: 80 });
    fireEvent.mouseMove(window, { clientX: 200 });
    fireEvent.mouseUp(window);

    expect(uplotOwnListener).not.toHaveBeenCalled();
    expect(chart.setScale).not.toHaveBeenCalled();
    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText(/2[.,]498 ms|2[.,]5 ms/)).toBeInTheDocument();
  });

  it("renders Bode Gain and Phase charts for .ac with currents hidden by default and linked zoom", async () => {
    const user = userEvent.setup();
    act(() => editorState().setSimulation(acResult));
    render(<PlotPanel />);

    const legend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
    for (const currentName of ["i(V1)", "i(R1)", "i(C1)"]) {
      const box = within(legend).queryByLabelText(currentName);
      if (box) expect(box).not.toBeChecked();
    }

    await waitFor(() => expect(mockInstances).toHaveLength(2));
    const [gainChart, phaseChart] = mockInstances;
    expect(gainChart!.opts.scales?.x?.distr).toBe(3);
    expect(gainChart!.opts.scales?.x?.log).toBe(10);
    expect(phaseChart!.opts.scales?.x?.distr).toBe(3);

    // 10 Hz .. 100 kHz -> 1 kHz is at the exact visual midpoint (200 px of 400 px).
    await user.click(screen.getByRole("button", { name: "Placer C1" }));
    fireEvent.mouseDown(gainChart!.over, { button: 0, clientX: 200 });
    fireEvent.mouseUp(window);

    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText("1 kHz")).toBeInTheDocument();
    expect(within(table).getByText(/-3[.,]01 dB/)).toBeInTheDocument();
    expect(within(table).getByText(/-44[.,]999°|-45°/)).toBeInTheDocument();

    // Toggling a current trace on in the legend makes it appear in the readout table.
    const currentBox = within(legend).queryByLabelText("i(R1)");
    if (currentBox) {
      await user.click(currentBox);
      expect(within(table).getByText("i(R1)")).toBeInTheDocument();
    }

    // Zooming on the Gain chart synchronizes X scale to the Phase chart.
    phaseChart!.setScale.mockClear();
    fireEvent.wheel(gainChart!.over, { deltaY: -100, clientX: 200 });
    expect(phaseChart!.setScale).toHaveBeenCalledWith(
      "x",
      expect.objectContaining({
        min: expect.any(Number),
        max: expect.any(Number),
      }),
    );
  });

  it("renders DC sweep curves with the swept source on the X axis", async () => {
    act(() => editorState().setSimulation(dcResult));
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const chart = mockInstances[0]!;
    expect(chart.opts.scales?.x?.distr).toBeUndefined();

    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText("V1 (V)")).toBeInTheDocument();
    expect(within(table).getByText("v(n2)")).toBeInTheDocument();
  });

  it("renders operating point results as a table", () => {
    act(() => editorState().setSimulation(opResult));
    render(<PlotPanel />);
    const table = screen.getByRole("table", { name: "Point de fonctionnement" });
    expect(within(table).getByText("v(in)")).toBeInTheDocument();
    expect(within(table).getByText("10 V")).toBeInTheDocument();
    expect(within(table).getByText("5 V")).toBeInTheDocument();
  });

  it("warns when the schematic changed after simulation and shows errors", () => {
    act(() => {
      editorState().setSimulation({
        ...rcResult,
        errors: [{ code: "SIMULATION_FAILED", message: "Convergence impossible" }],
      });
      editorState().dropComponent("resistor", { x: 0, y: 0 });
    });
    render(<PlotPanel />);
    expect(
      screen.getByText("Le schéma a été modifié depuis cette simulation."),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Convergence impossible");
  });

  it("toggles Bode gain between dB and linear (V/V) and keeps the choice in session (#340)", async () => {
    const user = userEvent.setup();
    act(() => editorState().setSimulation(acResult));
    const { unmount } = render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(2));
    const dbBtn = screen.getByRole("button", { name: "dB" });
    const linBtn = screen.getByRole("button", { name: "Linéaire (V/V)" });
    expect(dbBtn).toHaveAttribute("aria-pressed", "true");
    expect(linBtn).toHaveAttribute("aria-pressed", "false");

    await user.click(screen.getByRole("button", { name: "Placer C1" }));
    fireEvent.mouseDown(mockInstances[0]!.over, { button: 0, clientX: 200 });
    fireEvent.mouseUp(window);

    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText(/-3[.,]01 dB/)).toBeInTheDocument();

    await user.click(linBtn);
    expect(dbBtn).toHaveAttribute("aria-pressed", "false");
    expect(linBtn).toHaveAttribute("aria-pressed", "true");
    expect(within(table).getByText(/0[.,]707 V\/V/)).toBeInTheDocument();

    unmount();
    render(<PlotPanel />);
    expect(screen.getByRole("button", { name: "Linéaire (V/V)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const table2 = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table2).getAllByText(/V\/V/).length).toBeGreaterThan(0);
  });

  it("filters plotted curves when schematic probes are active and resets when cleared (#105)", async () => {
    const user = userEvent.setup();
    act(() => {
      editorState().setSimulation(rcResult, { in: ["w1"], out: ["w2"] });
      editorState().startProbe();
      editorState().probeAt({ wire: "w2" });
    });
    render(<PlotPanel />);

    const legend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
    expect(within(legend).getByLabelText("v(in)")).not.toBeChecked();
    expect(within(legend).queryByLabelText("i(R1)")).not.toBeInTheDocument();

    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText("v(out)")).toBeInTheDocument();
    expect(within(table).queryByText("v(in)")).not.toBeInTheDocument();

    // Toggling the same wire again removes its probe and restores all default traces.
    act(() => editorState().probeAt({ wire: "w2" }));
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
    expect(screen.queryByRole("button", { name: "Effacer les sondes" })).not.toBeInTheDocument();

    // Probing again shows the clear-probes button, which resets to all default traces when clicked.
    act(() => editorState().probeAt({ wire: "w2" }));
    const clearBtn = screen.getByRole("button", { name: "Effacer les sondes" });
    await user.click(clearBtn);
    expect(editorState().probes).toHaveLength(0);
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
  });

  it("highlights probed rows in the .op table and shows probed currents in .ac Bode mode (#105)", () => {
    act(() => {
      editorState().setSimulation(opResult, { in: ["w1"] });
      editorState().startProbe();
      editorState().probeAt({ wire: "w1" });
    });
    const { rerender } = render(<PlotPanel />);
    const opTable = screen.getByRole("table", { name: "Point de fonctionnement" });
    const probedRow = within(opTable).getByText("v(in)").closest("tr");
    const otherRow = within(opTable).getByText("v(out)").closest("tr");
    expect(probedRow).toHaveAttribute("data-probed", "true");
    expect(otherRow).not.toHaveAttribute("data-probed", "true");

    act(() => {
      editorState().openDocument(fixtureDoc("lowpass_ac"));
      editorState().setSimulation(acResult, { out: ["w2"] });
      const r1Id = acResult.traces!.find((t) => t.name === "i(R1)")!.component_id!;
      editorState().startProbe();
      editorState().probeAt({ component: r1Id });
    });
    rerender(<PlotPanel />);
    const legend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(legend).getByLabelText("i(R1)")).toBeChecked();
    expect(within(legend).getByLabelText("v(in)")).not.toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).not.toBeChecked();
  });

  it("limits initial visible traces on larger circuits and preserves user choices on re-run (#330)", async () => {
    const user = userEvent.setup();
    const mkTrace = (name: string, kind: "voltage" | "current") => ({
      name,
      kind,
      unit: (kind === "voltage" ? "V" : "A") as "V" | "A",
      net: kind === "voltage" ? name.slice(2, -1) : null,
      component_id: kind === "current" ? "c1" : null,
      values: [1, 2],
      imag: null,
    });
    const largeSim: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.001] },
      traces: [
        mkTrace("v(n1)", "voltage"),
        mkTrace("v(n2)", "voltage"),
        mkTrace("v(n3)", "voltage"),
        mkTrace("v(n4)", "voltage"),
        mkTrace("i(R1)", "current"),
      ],
    };

    act(() => editorState().setSimulation(largeSim));
    render(<PlotPanel />);

    const legend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(legend).getByLabelText("v(n1)")).toBeChecked();
    expect(within(legend).getByLabelText("v(n2)")).toBeChecked();
    expect(within(legend).getByLabelText("v(n3)")).toBeChecked();
    expect(within(legend).queryByLabelText("v(n4)")).not.toBeInTheDocument();
    expect(within(legend).queryByLabelText("i(R1)")).not.toBeInTheDocument();

    // Probe then unprobe R1 so i(R1) enters the legend history, then toggle v(n1) off and i(R1) on.
    act(() => {
      useEditorStore.setState({
        probes: [{ trace: "i(R1)", kind: "current", at: { component: "c1" } }],
      });
    });
    act(() => {
      useEditorStore.setState({ probes: [] });
    });
    await user.click(within(legend).getByLabelText("v(n1)"));
    await user.click(within(legend).getByLabelText("i(R1)"));

    // Re-running with an added trace keeps the user's existing choices intact.
    const rerunSim: SimulationResult = {
      ...largeSim,
      traces: [...largeSim.traces!, mkTrace("i(R2)", "current")],
    };
    act(() => editorState().setSimulation(rerunSim));

    expect(within(legend).getByLabelText("v(n1)")).not.toBeChecked();
    expect(within(legend).getByLabelText("v(n2)")).toBeChecked();
    expect(within(legend).getByLabelText("i(R1)")).toBeChecked();
    expect(within(legend).queryByLabelText("i(R2)")).not.toBeInTheDocument();
  });

  it("preserves user choices when a simulation returns empty traces and resets when simulation becomes null (#330)", async () => {
    const user = userEvent.setup();
    const mkTrace = (name: string, kind: "voltage" | "current") => ({
      name,
      kind,
      unit: (kind === "voltage" ? "V" : "A") as "V" | "A",
      net: kind === "voltage" ? name.slice(2, -1) : null,
      component_id: kind === "current" ? "c1" : null,
      values: [1, 2],
      imag: null,
    });
    const baseSim: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.001] },
      traces: [
        mkTrace("v(n1)", "voltage"),
        mkTrace("v(n2)", "voltage"),
        mkTrace("i(R1)", "current"),
      ],
    };

    act(() => editorState().setSimulation(baseSim));
    render(<PlotPanel />);

    let legend = screen.getByRole("group", { name: "Traces affichées" });
    act(() => {
      useEditorStore.setState({
        probes: [{ trace: "i(R1)", kind: "current", at: { component: "c1" } }],
      });
    });
    act(() => {
      useEditorStore.setState({ probes: [] });
    });
    await user.click(within(legend).getByLabelText("v(n1)"));
    await user.click(within(legend).getByLabelText("i(R1)"));
    expect(within(legend).getByLabelText("v(n1)")).not.toBeChecked();
    expect(within(legend).getByLabelText("i(R1)")).toBeChecked();

    // Failed simulation returning empty traces must keep userChoices and probed history intact.
    act(() =>
      editorState().setSimulation({
        ...baseSim,
        traces: [],
        errors: [{ code: "SIMULATION_FAILED", message: "Convergence impossible" }],
      }),
    );
    act(() => editorState().setSimulation(baseSim));
    legend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(legend).getByLabelText("v(n1)")).not.toBeChecked();
    expect(within(legend).getByLabelText("i(R1)")).toBeChecked();

    // Clearing the simulation (e.g. opening/creating a document) resets userChoices and probed history.
    act(() => editorState().setSimulation(null));
    act(() => editorState().setSimulation(baseSim));
    legend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(legend).getByLabelText("v(n1)")).toBeChecked();
    expect(within(legend).queryByLabelText("i(R1)")).not.toBeInTheDocument();
  });

  it("leaves .u-select free of inline styles so CSS theme variables drive theme changes (#269)", async () => {
    act(() => {
      applyTheme("dark");
      useThemeStore.setState({ theme: "dark" });
      editorState().setSimulation(rcResult);
    });
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const selectEl = mockInstances[0]!.over.querySelector<HTMLElement>(".u-select");
    expect(selectEl).not.toBeNull();
    expect(selectEl!.style.background).toBe("");
    expect(selectEl!.style.outline).toBe("");
    expect(document.documentElement.style.getPropertyValue("--psice-band-fill")).toBe(
      PALETTES.dark.bandFill,
    );
    expect(document.documentElement.style.getPropertyValue("--psice-selected")).toBe(
      PALETTES.dark.selected,
    );

    act(() => {
      applyTheme("light");
      useThemeStore.setState({ theme: "light" });
    });
    expect(document.documentElement.style.getPropertyValue("--psice-band-fill")).toBe(
      PALETTES.light.bandFill,
    );
  });

  it("omits dashes on unlabeled minor log ticks in Bode axes (#412)", async () => {
    act(() => editorState().setSimulation(acResult));
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(2));
    const [gainChart, phaseChart] = mockInstances;

    const gainXValues = gainChart!.opts.axes?.[0]?.values;
    const phaseXValues = phaseChart!.opts.axes?.[0]?.values;
    expect(gainXValues).toBeTypeOf("function");
    expect(phaseXValues).toBeTypeOf("function");

    const gainXTicks = gainXValues!(gainChart, [10, null, undefined, 100]);
    expect(gainXTicks).toEqual(["10 Hz", "", "", "100 Hz"]);
    expect(gainXTicks).not.toContain("—");

    const phaseXTicks = phaseXValues!(phaseChart, [10, null, undefined, Number.NaN, 100]);
    expect(phaseXTicks).toEqual(["10 Hz", "", "", "", "100 Hz"]);
    expect(phaseXTicks).not.toContain("—");

    const gainYTicks = gainChart!.opts.axes?.[1]?.values?.(gainChart, [0, null, undefined, -3]);
    expect(gainYTicks).toEqual(["0 dB", "", "", "-3 dB"]);
    const phaseYTicks = phaseChart!.opts.axes?.[1]?.values?.(phaseChart, [0, null, undefined, -45]);
    expect(phaseYTicks).toEqual(["0°", "", "", "-45°"]);
  });

  it("displays waveform measurements on rc_tran and switches scope to Entre C1 et C2 (#111)", async () => {
    const user = userEvent.setup();
    act(() => editorState().setSimulation(rcResult));
    render(<PlotPanel />);

    const measTable = screen.getByRole("table", { name: "Mesures sur les courbes" });
    expect(
      within(measTable).getByRole("columnheader", { name: "Efficace (RMS)" }),
    ).toBeInTheDocument();
    expect(within(measTable).getByText("Montée (10–90 %)")).toBeInTheDocument();
    const vOutRow = within(measTable).getByText("v(out)").closest("tr")!;
    // Rise time ~2.14 ms (~2.2 * RC), mean ~4.01 V, and RMS ~4.19 V on rc_tran.
    expect(within(vOutRow).getByText(/2[.,]1\d+ ms/)).toBeInTheDocument();
    expect(within(vOutRow).getByText(/4[.,]00?\d V/)).toBeInTheDocument();
    expect(within(vOutRow).getByText(/4[.,]19\d V/)).toBeInTheDocument();

    const betweenBtn = screen.getByRole("button", { name: "Entre C1 et C2" });
    expect(betweenBtn).toHaveAttribute("aria-pressed", "false");
    await user.click(betweenBtn);
    expect(betweenBtn).toHaveAttribute("aria-pressed", "true");
    // Between default C1 (~0.8 ms) and C2 (~3.7 ms), v(out) spans ~2.75 V..4.88 V (peak 4.876 V,
    // peak-to-peak 2.128 V, mean 4.266 V).
    const vOutRowSub = within(measTable).getByText("v(out)").closest("tr")!;
    expect(within(vOutRowSub).queryByText(/4[.,]00?\d V/)).not.toBeInTheDocument();
    expect(within(vOutRowSub).getByText(/4[.,]876 V/)).toBeInTheDocument();
    expect(within(vOutRowSub).getByText(/2[.,]128 V/)).toBeInTheDocument();
    expect(within(vOutRowSub).getByText(/4[.,]266 V/)).toBeInTheDocument();
  });

  it("places cursors at exact typed time or level crossing with Enter/Shift+Enter and edge filter (#243)", async () => {
    const user = userEvent.setup();
    const oscSim: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.002, 0.004, 0.006, 0.008, 0.01] },
      traces: [
        {
          name: "v(ref)",
          kind: "voltage",
          unit: "V",
          net: "ref",
          component_id: null,
          values: [5, 5, 5, 5, 5, 5],
          imag: null,
        },
        {
          name: "v(sig)",
          kind: "voltage",
          unit: "V",
          net: "sig",
          component_id: null,
          values: [0, 5, 0, 5, 0, 5],
          imag: null,
        },
      ],
    };

    act(() => editorState().setSimulation(oscSim));
    render(<PlotPanel />);

    const c1Input = screen.getByLabelText("Position ou valeur pour C1");
    const traceSelect = screen.getByLabelText("Trace de recherche");
    const edgeSelect = screen.getByLabelText("Sens du passage");
    const table = screen.getByRole("table", { name: "Mesures des curseurs" });

    // Place C1 at an exact X time (0.5 ms, between samples 0 and 2 ms -> interpolated 1.25 V).
    await user.type(c1Input, "0,5ms{Enter}");
    expect(within(table).getByText("500 µs")).toBeInTheDocument();
    expect(within(table).getByText(/^1[.,]25 V$/)).toBeInTheDocument();

    // Select v(sig) and step through 2.5V crossings: 1 ms (rising), 3 ms (falling), 5 ms (rising).
    await user.selectOptions(traceSelect, "v(sig)");
    await user.clear(c1Input);
    await user.type(c1Input, "2.5V{Enter}");
    expect(within(table).getByText("1 ms")).toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(within(table).getByText("3 ms")).toBeInTheDocument();

    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(within(table).getByText("1 ms")).toBeInTheDocument();

    // Filter rising edges only: next rising crossing after 1 ms is 5 ms.
    await user.selectOptions(edgeSelect, "rising");
    await user.type(c1Input, "{Enter}");
    expect(within(table).getByText("5 ms")).toBeInTheDocument();

    // Out-of-range X shows French alert and keeps C1 at 5 ms.
    await user.clear(c1Input);
    await user.type(c1Input, "12ms{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "12 ms est après la fin de la simulation (10 ms)",
    );
    expect(within(table).getByText("5 ms")).toBeInTheDocument();

    // Unreached level shows French alert and keeps C1 at 5 ms.
    await user.clear(c1Input);
    await user.type(c1Input, "8V{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("8 V n'est jamais atteint sur v(sig)");
    expect(within(table).getByText("5 ms")).toBeInTheDocument();

    // Invalid syntax shows French alert and keeps C1 at 5 ms.
    await user.clear(c1Input);
    await user.type(c1Input, "abc{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("Valeur invalide");
    expect(within(table).getByText("5 ms")).toBeInTheDocument();
  });

  it("places Bode cursors by typed frequency or dB level (#243)", async () => {
    const user = userEvent.setup();
    act(() => editorState().setSimulation(acResult));
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(2));
    const c1Input = screen.getByLabelText("Position ou valeur pour C1");
    const traceSelect = screen.getByLabelText("Trace de recherche");
    const table = screen.getByRole("table", { name: "Mesures des curseurs" });

    await user.type(c1Input, "1kHz{Enter}");
    expect(within(table).getByText("1 kHz")).toBeInTheDocument();

    // Jump C2 to -3 dB on v(out) (starting from default C2 ~ 10 kHz, Shift+Enter finds ~1 kHz cutoff).
    await user.selectOptions(traceSelect, "v(out)");
    const c2Input = screen.getByLabelText("Position ou valeur pour C2");
    await user.type(c2Input, "-3dB{Shift>}{Enter}{/Shift}");
    expect(within(table).getByText(/-3 dB/)).toBeInTheDocument();
  });

  it("opens image export popover for .tran/.dc, persists PNG/SVG & background choices, and exports (#422)", async () => {
    const user = userEvent.setup();
    installFakeCanvas();
    const writtenBlobs: Blob[] = [];
    const showSaveFilePicker = vi.fn(async () => ({
      createWritable: async () => ({
        write: async (blob: Blob) => {
          writtenBlobs.push(blob);
        },
        close: async () => {},
      }),
    }));
    vi.stubGlobal("showSaveFilePicker", showSaveFilePicker);

    act(() => editorState().setSimulation(rcResult));
    const { unmount } = render(<PlotPanel />);

    const exportBtn = screen.getByRole("button", { name: "Exporter image" });
    await user.click(exportBtn);
    expect(exportBtn).toHaveAttribute("aria-expanded", "true");

    const dialog = screen.getByRole("dialog", { name: "Exporter les courbes en image" });
    expect(within(dialog).getByRole("radio", { name: /PNG/ })).toBeChecked();
    expect(within(dialog).getByRole("radio", { name: /Fond blanc/ })).toBeChecked();
    expect(within(dialog).queryByText("Graphiques à exporter")).not.toBeInTheDocument();

    // Switch to SVG + Transparent and verify persistence
    await user.click(within(dialog).getByRole("radio", { name: /SVG/ }));
    await user.click(within(dialog).getByRole("radio", { name: /Transparent/ }));
    expect(window.localStorage.getItem(PLOT_EXPORT_FORMAT_KEY)).toBe("svg");
    expect(window.localStorage.getItem(PLOT_EXPORT_BACKGROUND_KEY)).toBe("transparent");

    // Escape closes without exporting
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Exporter les courbes en image" })).toBeNull();
    expect(showSaveFilePicker).not.toHaveBeenCalled();

    // Remount on .dc and verify persisted options are restored, then trigger export
    unmount();
    act(() => {
      useThemeStore.setState({ theme: "dark", chosen: true });
      editorState().setSimulation(dcResult);
    });
    render(<PlotPanel />);

    await user.click(screen.getByRole("button", { name: "Exporter image" }));
    const dcDialog = screen.getByRole("dialog", { name: "Exporter les courbes en image" });
    expect(within(dcDialog).getByRole("radio", { name: /SVG/ })).toBeChecked();
    expect(within(dcDialog).getByRole("radio", { name: /Transparent/ })).toBeChecked();

    // Live sync from preferences store (#520)
    act(() => {
      usePreferencesStore.getState().setPlotExportFormat("png");
      usePreferencesStore.getState().setPlotExportBackground("white");
    });
    expect(within(dcDialog).getByRole("radio", { name: /PNG/ })).toBeChecked();
    expect(within(dcDialog).getByRole("radio", { name: /Fond blanc/ })).toBeChecked();
    act(() => {
      usePreferencesStore.getState().setPlotExportFormat("svg");
      usePreferencesStore.getState().setPlotExportBackground("transparent");
    });

    await user.click(within(dcDialog).getByRole("button", { name: "Exporter…" }));
    expect(screen.queryByRole("dialog", { name: "Exporter les courbes en image" })).toBeNull();
    await waitFor(() => expect(showSaveFilePicker).toHaveBeenCalledOnce());
    expect(showSaveFilePicker).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedName: "courbes.svg" }),
    );
    const exportedText = await writtenBlobs[0]!.text();
    expect(exportedText).toContain("V1 (V)");
    expect(exportedText).toContain(PALETTES.light.text);
    expect(exportedText).not.toContain('data-role="background"');
  });

  it("offers chart checkboxes on Bode (.ac), disables export when none checked, and exports selected charts (#422)", async () => {
    const user = userEvent.setup();
    URL.createObjectURL = vi.fn(() => "blob:bode");
    URL.revokeObjectURL = vi.fn();
    onTestFinished(() => {
      delete (URL as { createObjectURL?: unknown }).createObjectURL;
      delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const origBlob = globalThis.Blob;
    const createdSvgs: string[] = [];
    vi.stubGlobal(
      "Blob",
      class extends origBlob {
        constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
          super(parts, options);
          if (options?.type === "image/svg+xml" && parts) {
            createdSvgs.push(parts.map((p) => String(p)).join(""));
          }
        }
      },
    );

    act(() => editorState().setSimulation(acResult));
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(2));
    await user.click(screen.getByRole("button", { name: "Exporter image" }));

    const dialog = screen.getByRole("dialog", { name: "Exporter les courbes en image" });
    await user.click(within(dialog).getByRole("radio", { name: /SVG/ }));

    const gainBox = within(dialog).getByRole("checkbox", { name: "Gain (dB)" });
    const phaseBox = within(dialog).getByRole("checkbox", { name: "Phase (°)" });
    expect(gainBox).toBeChecked();
    expect(phaseBox).toBeChecked();

    const confirmBtn = within(dialog).getByRole("button", { name: "Exporter…" });
    expect(confirmBtn).toBeEnabled();

    // Unchecking both disables export
    await user.click(gainBox);
    await user.click(phaseBox);
    expect(confirmBtn).toBeDisabled();
    expect(within(dialog).getByText("Sélectionnez au moins un graphique.")).toBeInTheDocument();

    // Re-check Phase only and export
    await user.click(phaseBox);
    expect(confirmBtn).toBeEnabled();
    await user.click(confirmBtn);

    expect(clickSpy).toHaveBeenCalledOnce();
    const anchor = clickSpy.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe("bode.svg");
    expect(createdSvgs).toHaveLength(1);
    expect(createdSvgs[0]).toContain('data-chart-id="phase"');
    expect(createdSvgs[0]).not.toContain('data-chart-id="gain"');
  });

  it("offers one checkbox per chart when .tran traces are split across charts (#422, #420)", async () => {
    const user = userEvent.setup();
    URL.createObjectURL = vi.fn(() => "blob:multi");
    URL.revokeObjectURL = vi.fn();
    onTestFinished(() => {
      delete (URL as { createObjectURL?: unknown }).createObjectURL;
      delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const origBlob = globalThis.Blob;
    const createdSvgs: string[] = [];
    vi.stubGlobal(
      "Blob",
      class extends origBlob {
        constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
          super(parts, options);
          if (options?.type === "image/svg+xml" && parts) {
            createdSvgs.push(parts.map((p) => String(p)).join(""));
          }
        }
      },
    );

    act(() => editorState().setSimulation(rcResult));
    render(<PlotPanel />);
    await user.click(screen.getByRole("button", { name: "Séparer par grandeur" }));
    expect(screen.getByRole("region", { name: "Graphique 2" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Exporter image" }));
    const dialog = screen.getByRole("dialog", { name: "Exporter les courbes en image" });
    await user.click(within(dialog).getByRole("radio", { name: /SVG/ }));
    const chart1Box = within(dialog).getByRole("checkbox", { name: "Graphique 1" });
    const chart2Box = within(dialog).getByRole("checkbox", { name: "Graphique 2" });
    expect(chart1Box).toBeChecked();
    expect(chart2Box).toBeChecked();

    // Export only the first chart.
    await user.click(chart2Box);
    await user.click(within(dialog).getByRole("button", { name: "Exporter…" }));

    expect(clickSpy).toHaveBeenCalledOnce();
    expect((clickSpy.mock.contexts[0] as HTMLAnchorElement).download).toBe("courbes.svg");
    expect(createdSvgs).toHaveLength(1);
    expect(createdSvgs[0]!.match(/data-chart-id="/g)).toHaveLength(1);
    expect(createdSvgs[0]).toContain("v(out)");
    expect(createdSvgs[0]).not.toContain("i(R1)");
  });

  it("places shared cursors at a typed time or level when traces are split across charts (#243, #420)", async () => {
    const activeCharts = () => mockInstances.filter((c) => c.destroy.mock.calls.length === 0);
    const user = userEvent.setup();
    act(() => editorState().setSimulation(rcResult));
    render(<PlotPanel />);
    await user.click(screen.getByRole("button", { name: "Séparer par grandeur" }));
    await waitFor(() => expect(activeCharts()).toHaveLength(2));

    // One set of inputs in the shared toolbar drives the cursors of every chart.
    expect(screen.getAllByLabelText("Position ou valeur pour C1")).toHaveLength(1);
    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    const [chart1, chart2] = activeCharts() as [
      (typeof mockInstances)[number],
      (typeof mockInstances)[number],
    ];
    chart1.redraw.mockClear();
    chart2.redraw.mockClear();

    await user.type(screen.getByLabelText("Position ou valeur pour C1"), "0,5ms{Enter}");
    expect(within(table).getByText("500 µs")).toBeInTheDocument();
    expect(chart1.redraw).toHaveBeenCalled();
    expect(chart2.redraw).toHaveBeenCalled();

    await user.type(screen.getByLabelText("Position ou valeur pour C2"), "1ms{Enter}");
    expect(within(table).getByText("1 ms")).toBeInTheDocument();

    // Errors show in the shared toolbar too.
    await user.clear(screen.getByLabelText("Position ou valeur pour C1"));
    await user.type(screen.getByLabelText("Position ou valeur pour C1"), "abc{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("Valeur invalide");
  });

  it("shows inline error feedback instead of window.alert when image export fails (#422)", async () => {
    const user = userEvent.setup();
    const alertSpy = vi.fn();
    vi.stubGlobal("alert", alertSpy);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    act(() => editorState().setSimulation(rcResult));
    render(<PlotPanel />);

    await user.click(screen.getByRole("button", { name: "Exporter image" }));
    const dialog = screen.getByRole("dialog", { name: "Exporter les courbes en image" });
    await user.click(within(dialog).getByRole("button", { name: "Exporter…" }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Impossible de créer l'image des courbes.",
      ),
    );
    expect(alertSpy).not.toHaveBeenCalled();

    // Reopening the popover clears the previous error
    await user.click(screen.getByRole("button", { name: "Exporter image" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sets left textAlign before drawing C1 and C2 cursor badges inside their rectangles (#421)", async () => {
    act(() => editorState().setSimulation(rcResult));
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const chart = mockInstances[0]!;

    const fillRectCalls: Array<{ x: number; y: number; w: number; h: number; fillStyle: unknown }> =
      [];
    const fillTextCalls: Array<{
      text: string;
      x: number;
      y: number;
      textAlign: string;
      textBaseline: string;
    }> = [];
    const savedStates: Array<{ textAlign: string; textBaseline: string }> = [];

    // Simulate uPlot leaving textAlign="right" after drawing left y-axis labels.
    const ctx = {
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      fillStyle: "",
      textAlign: "right",
      textBaseline: "top",
      save() {
        savedStates.push({ textAlign: this.textAlign, textBaseline: this.textBaseline });
      },
      restore() {
        const prev = savedStates.pop();
        if (prev) {
          this.textAlign = prev.textAlign;
          this.textBaseline = prev.textBaseline;
        }
      },
      setLineDash: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 6 }),
      fillRect(x: number, y: number, w: number, h: number) {
        fillRectCalls.push({ x, y, w, h, fillStyle: this.fillStyle });
      },
      fillText(text: string, x: number, y: number) {
        fillTextCalls.push({
          text,
          x,
          y,
          textAlign: this.textAlign,
          textBaseline: this.textBaseline,
        });
      },
      arc: vi.fn(),
      fill: vi.fn(),
    };

    chart.ctx = ctx;
    for (const hook of chart.opts.hooks?.draw ?? []) {
      hook(chart);
    }

    expect(fillTextCalls).toHaveLength(2);
    expect(fillRectCalls).toHaveLength(2);
    for (const [idx, label] of ["C1", "C2"].entries()) {
      const textCall = fillTextCalls[idx]!;
      const rectCall = fillRectCalls[idx]!;
      expect(textCall.text).toBe(label);
      expect(textCall.textAlign).toBe("left");
      expect(textCall.textBaseline).toBe("middle");
      expect(textCall.x).toBeGreaterThanOrEqual(rectCall.x);
      expect(textCall.x + label.length * 6).toBeLessThanOrEqual(rectCall.x + rectCall.w);
    }
    expect(ctx.textAlign).toBe("right");
  });

  it("draws C1 and C2 cursor badges above the plot area so they never cover the top of the signal (#660)", async () => {
    const user = userEvent.setup();
    act(() => editorState().setSimulation(rcResult));
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const chart = mockInstances[0]!;

    // Top padding reserves a dedicated strip above u.bbox.top for the cursor badges.
    expect(chart.opts.padding?.[0]).toBeGreaterThanOrEqual(22);
    expect(chart.bbox.top).toBeGreaterThanOrEqual(22);

    const fillRectCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
    const makeCtx = () => ({
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      fillStyle: "",
      textAlign: "left",
      textBaseline: "middle",
      save: vi.fn(),
      restore: vi.fn(),
      setLineDash: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 6 }),
      fillRect(x: number, y: number, w: number, h: number) {
        fillRectCalls.push({ x, y, w, h });
      },
      strokeRect: vi.fn(),
      fillText: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
    });

    // Vertical cursor mode: both C1 and C2 badges lie strictly above chart.bbox.top.
    chart.ctx = makeCtx();
    for (const hook of chart.opts.hooks?.draw ?? []) {
      hook(chart);
    }
    expect(fillRectCalls).toHaveLength(2);
    for (const rect of fillRectCalls) {
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.y + rect.h).toBeLessThanOrEqual(chart.bbox.top);
      expect(rect.x).toBeGreaterThanOrEqual(chart.bbox.left);
      expect(rect.x + rect.w).toBeLessThanOrEqual(chart.bbox.left + chart.bbox.width);
    }

    // Crosshair cursor mode: vertical C1/C2 badges also stay strictly above chart.bbox.top.
    await user.click(screen.getByRole("button", { name: "Croix" }));
    fillRectCalls.length = 0;
    chart.ctx = makeCtx();
    for (const hook of chart.opts.hooks?.draw ?? []) {
      hook(chart);
    }
    const topBadges = fillRectCalls.filter((r) => r.y + r.h <= chart.bbox.top);
    expect(topBadges).toHaveLength(2);
    for (const rect of topBadges) {
      expect(rect.y).toBeGreaterThanOrEqual(0);
    }

    // Dragging C1 directly by its top badge above chart.over moves C1 horizontally.
    await user.click(screen.getByRole("button", { name: "Vertical" }));
    await user.click(screen.getByRole("button", { name: "Placer C1" }));
    fireEvent.mouseDown(chart.over, { button: 0, clientX: 80 });
    fireEvent.mouseUp(window);
    await user.click(screen.getByRole("button", { name: "Zoom (glisser)" }));

    const host = chart.over.parentElement!;
    // C1 is now at x=80; top badge sits at clientY = -10 relative to over.top (0).
    fireEvent.mouseDown(host, { button: 0, clientX: 80, clientY: -10 });
    fireEvent.mouseMove(window, { clientX: 200, clientY: -10 });
    fireEvent.mouseUp(window);
    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText(/2[.,]498 ms|2[.,]5 ms/)).toBeInTheDocument();
  });

  it("separates close C1/C2 top badges and hit-tests edge-shifted badge rectangles (#660)", async () => {
    const user = userEvent.setup();
    act(() => editorState().setSimulation(rcResult));
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const chart = mockInstances[0]!;

    // Place C1 at x=100 and C2 at x=102 (2 px apart on the 400 px mock plot).
    await user.click(screen.getByRole("button", { name: "Placer C1" }));
    fireEvent.mouseDown(chart.over, { button: 0, clientX: 100 });
    fireEvent.mouseUp(window);
    await user.click(screen.getByRole("button", { name: "Placer C2" }));
    fireEvent.mouseDown(chart.over, { button: 0, clientX: 102 });
    fireEvent.mouseUp(window);
    await user.click(screen.getByRole("button", { name: "Zoom (glisser)" }));

    const fillRectCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
    chart.ctx = {
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      fillStyle: "",
      textAlign: "left",
      textBaseline: "middle",
      save: vi.fn(),
      restore: vi.fn(),
      setLineDash: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 6 }),
      fillRect(x: number, y: number, w: number, h: number) {
        fillRectCalls.push({ x, y, w, h });
      },
      strokeRect: vi.fn(),
      fillText: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
    };

    for (const hook of chart.opts.hooks?.draw ?? []) {
      hook(chart);
    }
    expect(fillRectCalls).toHaveLength(2);
    const [rect1, rect2] = fillRectCalls as [
      { x: number; y: number; w: number; h: number },
      { x: number; y: number; w: number; h: number },
    ];
    expect(rect1.x + rect1.w).toBeLessThanOrEqual(rect2.x);
    expect(rect1.x).toBeGreaterThanOrEqual(chart.bbox.left);
    expect(rect2.x + rect2.w).toBeLessThanOrEqual(chart.bbox.left + chart.bbox.width);

    // Move C1 to the left border (x=0) and C2 far away (x=300): C1's badge is shifted right to [0, 20].
    await user.click(screen.getByRole("button", { name: "Placer C1" }));
    fireEvent.mouseDown(chart.over, { button: 0, clientX: 0 });
    fireEvent.mouseUp(window);
    await user.click(screen.getByRole("button", { name: "Placer C2" }));
    fireEvent.mouseDown(chart.over, { button: 0, clientX: 300 });
    fireEvent.mouseUp(window);
    await user.click(screen.getByRole("button", { name: "Zoom (glisser)" }));

    // Click at clientX=18 (on the edge-shifted right half of C1's badge [0, 20], > 12 px from x=0)
    // and drag C1 to the midpoint (x=200 => ~2.5 ms).
    const host = chart.over.parentElement!;
    fireEvent.mouseDown(host, { button: 0, clientX: 18, clientY: -10 });
    fireEvent.mouseMove(window, { clientX: 200, clientY: -10 });
    fireEvent.mouseUp(window);
    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText(/2[.,]498 ms|2[.,]5 ms/)).toBeInTheDocument();
  });

  it("exports visible curves to CSV and disables export when no trace is visible (#113)", async () => {
    const user = userEvent.setup();
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let savedBlob: Blob | null = null;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      savedBlob = blob;
      return "blob:csv";
    });
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    try {
      act(() => editorState().setSimulation(rcResult));
      render(<PlotPanel />);

      const legend = screen.getByRole("group", { name: "Traces affichées" });
      for (const name of ["i(V1)", "i(R1)", "i(C1)"]) {
        expect(within(legend).queryByLabelText(name)).not.toBeInTheDocument();
      }

      const exportBtn = screen.getByRole("button", { name: "Exporter CSV" });
      expect(exportBtn).toBeEnabled();
      await user.click(exportBtn);

      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(savedBlob).not.toBeNull();
      const bytes = new Uint8Array(await savedBlob!.arrayBuffer());
      expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      const text = await savedBlob!.text();
      expect(text.startsWith("Temps (s),v(in) (V),v(out) (V)\n")).toBe(true);

      for (const name of ["v(in)", "v(out)"]) {
        const box = within(legend).getByLabelText(name) as HTMLInputElement;
        if (box.checked) await user.click(box);
      }
      expect(exportBtn).toBeDisabled();
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it("exports .op table and .ac Bode curves to CSV via Exporter CSV buttons (#113)", async () => {
    const user = userEvent.setup();
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let savedBlob: Blob | null = null;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      savedBlob = blob;
      return "blob:csv";
    });
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    try {
      act(() => editorState().setSimulation(opResult));
      const { rerender } = render(<PlotPanel />);

      const opExportBtn = screen.getByRole("button", { name: "Exporter CSV" });
      await user.click(opExportBtn);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      const opText = await savedBlob!.text();
      expect(opText.startsWith("Grandeur,Valeur,Unité\n")).toBe(true);
      expect(opText).toContain("v(in),10,V");

      act(() => {
        editorState().openDocument(fixtureDoc("lowpass_ac"));
        editorState().setSimulation(acResult);
      });
      rerender(<PlotPanel />);

      const acExportBtn = screen.getByRole("button", { name: "Exporter CSV" });
      await user.click(acExportBtn);
      expect(clickSpy).toHaveBeenCalledTimes(2);
      const acText = await savedBlob!.text();
      expect(
        acText.startsWith(
          "Fréquence (Hz),v(in) Gain (dB),v(in) Phase (°),v(out) Gain (dB),v(out) Phase (°)\n",
        ),
      ).toBe(true);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it("supports equations in .dc, hides the bar in .ac Bode, and resets when simulation becomes null (#170)", async () => {
    const user = userEvent.setup();
    act(() => editorState().setSimulation(dcResult));
    const { rerender } = render(<PlotPanel />);

    const input = screen.getByRole("combobox", { name: "Ajouter une équation de trace" });
    await user.type(input, "V1 - v(n2)");
    await user.click(screen.getByRole("button", { name: "Ajouter" }));

    const legend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(legend).getByLabelText("V1 - v(n2)")).toBeChecked();

    // Switching to .ac renders BodeChart cleanly without the equation bar.
    act(() => editorState().setSimulation(acResult));
    rerender(<PlotPanel />);
    expect(
      screen.queryByRole("combobox", { name: "Ajouter une équation de trace" }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(mockInstances.length).toBeGreaterThanOrEqual(2));

    // Closing document (simulation = null) clears stored equations.
    act(() => editorState().setSimulation(null));
    rerender(<PlotPanel />);
    act(() => editorState().setSimulation(dcResult));
    rerender(<PlotPanel />);
    const resetLegend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(resetLegend).queryByLabelText("V1 - v(n2)")).not.toBeInTheDocument();
  });

  it("autocompletes and evaluates idt()/ddt() in .tran and rejects them in .dc (#171)", async () => {
    const user = userEvent.setup();
    act(() => editorState().setSimulation(rcResult));
    const { rerender } = render(<PlotPanel />);

    const input = screen.getByRole("combobox", { name: "Ajouter une équation de trace" });
    await user.click(input);
    await user.type(input, "dd");

    const listbox = screen.getByRole("listbox", { name: "Suggestions d'équation" });
    const ddtOption = within(listbox).getByRole("option", { name: /ddt\(x\)/ });
    expect(ddtOption).toHaveTextContent("Dérivée temporelle");
    await user.click(ddtOption);
    expect(input).toHaveValue("ddt(");

    await user.type(input, "v(out))");
    await user.click(screen.getByRole("button", { name: "Ajouter" }));

    const legend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(legend).getByLabelText("ddt(v(out))")).toBeChecked();

    await user.type(input, "idt(i(C1), 0)");
    await user.click(screen.getByRole("button", { name: "Ajouter" }));
    expect(within(legend).getByLabelText("idt(i(C1), 0)")).toBeChecked();

    // Switching to .dc marks the existing .tran calculus equations as broken with a French error,
    // and blocks adding a new ddt() equation.
    act(() => editorState().setSimulation(dcResult));
    rerender(<PlotPanel />);
    const alerts = screen.getAllByRole("alert");
    expect(alerts.some((a) => a.textContent?.includes("analyse transitoire (.tran)"))).toBe(true);

    const dcInput = screen.getByRole("combobox", { name: "Ajouter une équation de trace" });
    await user.type(dcInput, "ddt(v(n2))");
    await user.click(screen.getByRole("button", { name: "Ajouter" }));
    expect(
      screen.getByText("La fonction ddt() n'est disponible qu'en analyse transitoire (.tran)."),
    ).toBeInTheDocument();
  });

  it("exports all raw traces even when hidden and exports Re/Im in .ac (#487)", async () => {
    const user = userEvent.setup();
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let savedBlob: Blob | null = null;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      savedBlob = blob;
      return "blob:csv";
    });
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    try {
      act(() => editorState().setSimulation(rcResult));
      const { rerender } = render(<PlotPanel />);

      // Uncheck every trace so "Exporter CSV" (visible curves) is disabled.
      const legend = screen.getByRole("group", { name: "Traces affichées" });
      for (const box of within(legend).getAllByRole("checkbox") as HTMLInputElement[]) {
        if (box.checked) await user.click(box);
      }
      expect(screen.getByRole("button", { name: "Exporter CSV" })).toBeDisabled();

      const optionsBtn = screen.getByRole("button", { name: "Options d'export CSV" });
      expect(optionsBtn).toBeEnabled();
      expect(optionsBtn).toHaveAttribute("aria-expanded", "false");
      await user.click(optionsBtn);
      expect(optionsBtn).toHaveAttribute("aria-expanded", "true");

      expect(screen.getByRole("menuitem", { name: /Courbes affichées/ })).toBeDisabled();
      const rawMenuItem = screen.getByRole("menuitem", { name: /Toutes les valeurs brutes/ });
      expect(rawMenuItem).toHaveFocus();
      await user.click(rawMenuItem);

      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect((clickSpy.mock.contexts[0] as HTMLAnchorElement).download).toBe("psice-tran-brut.csv");
      const tranBytes = new Uint8Array(await savedBlob!.arrayBuffer());
      expect(Array.from(tranBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      const tranText = await savedBlob!.text();
      expect(
        tranText.startsWith("Temps (s),v(in) (V),v(out) (V),i(V1) (A),i(R1) (A),i(C1) (A)\n"),
      ).toBe(true);

      // Escape closes the dropdown menu and returns focus to the trigger button.
      await user.click(optionsBtn);
      expect(screen.getByRole("menu", { name: "Options d'export CSV" })).toBeInTheDocument();
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("menu", { name: "Options d'export CSV" })).not.toBeInTheDocument();
      expect(optionsBtn).toHaveFocus();

      // Clicking outside closes the dropdown menu.
      await user.click(optionsBtn);
      expect(screen.getByRole("menu", { name: "Options d'export CSV" })).toBeInTheDocument();
      fireEvent.pointerDown(document.body);
      expect(screen.queryByRole("menu", { name: "Options d'export CSV" })).not.toBeInTheDocument();

      // Switch to .dc (descending sweep) and verify raw export in MultiTranChart sorts ascending.
      const descendingDc: SimulationResult = {
        analysis: "dc",
        axis: { name: "V1", unit: "V", values: [10, 0] },
        traces: [
          { name: "v(n1)", kind: "voltage", unit: "V", net: "n1", values: [10, 0], imag: null },
          {
            name: "i(R1)",
            kind: "current",
            unit: "A",
            component_id: "r1",
            values: [0.01, 0],
            imag: null,
          },
        ],
      };
      act(() => editorState().setSimulation(descendingDc));
      rerender(<PlotPanel />);

      await user.click(screen.getByRole("button", { name: "Options d'export CSV" }));
      // ArrowDown/ArrowUp cycles between enabled menu items when at least one trace is visible.
      const visibleItem = screen.getByRole("menuitem", { name: /Courbes affichées/ });
      const dcRawItem = screen.getByRole("menuitem", { name: /Toutes les valeurs brutes/ });
      expect(visibleItem).toHaveFocus();
      // Only the focused entry is framed in Windows high contrast mode (#764).
      expect(visibleItem.style.outline).toBe("2px solid transparent");
      expect(dcRawItem.style.outline).not.toContain("solid");
      await user.keyboard("{ArrowDown}");
      expect(dcRawItem).toHaveFocus();
      expect(dcRawItem.style.outline).toBe("2px solid transparent");
      expect(visibleItem.style.outline).not.toContain("solid");
      await user.keyboard("{ArrowUp}");
      expect(visibleItem).toHaveFocus();
      await user.keyboard("{ArrowDown}");
      await user.click(dcRawItem);

      expect(clickSpy).toHaveBeenCalledTimes(2);
      expect((clickSpy.mock.contexts[1] as HTMLAnchorElement).download).toBe("psice-dc-brut.csv");
      const dcText = await savedBlob!.text();
      expect(dcText).toBe("V1 (V),v(n1) (V),i(R1) (A)\n0,0,0\n10,10,0.01");

      // Switch to .ac (BodeChart) and export raw Re/Im values even when all traces are hidden.
      act(() => {
        editorState().openDocument(fixtureDoc("lowpass_ac"));
        editorState().setSimulation(acResult);
      });
      rerender(<PlotPanel />);

      const acLegend = screen.getByRole("group", { name: "Traces affichées" });
      for (const box of within(acLegend).getAllByRole("checkbox") as HTMLInputElement[]) {
        if (box.checked) await user.click(box);
      }
      expect(screen.getByRole("button", { name: "Exporter CSV" })).toBeDisabled();

      const acOptionsBtn = screen.getByRole("button", { name: "Options d'export CSV" });
      await user.click(acOptionsBtn);
      expect(screen.getByRole("menuitem", { name: /Courbes affichées/ })).toBeDisabled();
      await user.click(screen.getByRole("menuitem", { name: /Toutes les valeurs brutes/ }));

      expect(clickSpy).toHaveBeenCalledTimes(3);
      expect((clickSpy.mock.contexts[2] as HTMLAnchorElement).download).toBe("psice-ac-brut.csv");
      const acText = await savedBlob!.text();
      const acLines = acText.trimEnd().split("\n");
      expect(acLines[0]).toBe(
        "Fréquence (Hz),v(in) Re (V),v(in) Im (V),v(out) Re (V),v(out) Im (V),i(V1) Re (A),i(V1) Im (A),i(R1) Re (A),i(R1) Im (A),i(C1) Re (A),i(C1) Im (A)",
      );
      expect(acLines).toHaveLength(acResult.axis!.values.length + 1);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it("excludes differential probes from raw CSV export and preserves raw export when charts are split (#487, #420)", async () => {
    const user = userEvent.setup();
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let savedBlob: Blob | null = null;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      savedBlob = blob;
      return "blob:csv";
    });
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    try {
      act(() => {
        editorState().setSimulation(rcResult, { in: ["w1"], out: ["w2"] });
        editorState().startProbe();
        editorState().probeAt({ wire: "w1" }, true);
        editorState().probeAt({ wire: "w2" }, true);
      });
      render(<PlotPanel />);

      await user.click(screen.getByRole("button", { name: "Séparer par grandeur" }));
      expect(screen.getByRole("region", { name: "Graphique 2" })).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Options d'export CSV" }));
      await user.click(screen.getByRole("menuitem", { name: /Toutes les valeurs brutes/ }));

      expect(clickSpy).toHaveBeenCalledOnce();
      const rawHeader = (await savedBlob!.text()).split("\n")[0];
      expect(rawHeader).toBe("Temps (s),v(in) (V),v(out) (V),i(V1) (A),i(R1) (A),i(C1) (A)");
      expect(rawHeader).not.toContain("v(in) - v(out)");
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it("supports accessible CSV export menu in standalone TranChart (#487)", async () => {
    const user = userEvent.setup();
    const onExportRawCsv = vi.fn();
    const plotData = buildPlotData(rcResult)!;

    render(
      <TranChart
        plotData={plotData}
        visibleNames={new Set()}
        showControls={true}
        onExportRawCsv={onExportRawCsv}
        rawExportHint="Toutes les traces, même masquées"
      />,
    );

    expect(screen.getByRole("button", { name: "Exporter CSV" })).toBeDisabled();
    const optionsBtn = screen.getByRole("button", { name: "Options d'export CSV" });
    await user.click(optionsBtn);

    const menu = screen.getByRole("menu", { name: "Options d'export CSV" });
    expect(within(menu).getByRole("menuitem", { name: /Courbes affichées/ })).toBeDisabled();
    const rawItem = within(menu).getByRole("menuitem", { name: /Toutes les valeurs brutes/ });
    expect(rawItem).toBeEnabled();
    expect(rawItem).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu", { name: "Options d'export CSV" })).not.toBeInTheDocument();
    expect(optionsBtn).toHaveFocus();

    await user.click(optionsBtn);
    await user.click(screen.getByRole("menuitem", { name: /Toutes les valeurs brutes/ }));
    expect(onExportRawCsv).toHaveBeenCalledOnce();
  });

  it("plots differential probes (v(in) - v(out)) with matching colorForTrace and subtracted data (#167)", async () => {
    const user = userEvent.setup();
    act(() => {
      editorState().setSimulation(rcResult, { in: ["w1"], out: ["w2"] });
      editorState().startProbe();
      editorState().probeAt({ wire: "w1" }, true);
      editorState().probeAt({ wire: "w2" }, true);
    });
    render(<PlotPanel />);

    const probes = editorState().probes;
    expect(probes).toHaveLength(1);
    const diffName = "v(in) - v(out)";
    const expectedColor = colorForTrace(rcResult, probes, diffName);

    const legend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(legend).getByLabelText(diffName)).toBeChecked();
    expect(within(legend).getByLabelText("v(in)")).not.toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).not.toBeChecked();

    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const chart = mockInstances[0]!;
    const diffSeries = chart.opts.series!.find(
      (s): s is { label: string; stroke: string; show: boolean } =>
        typeof s === "object" && s !== null && "label" in s && s.label === diffName,
    );
    expect(diffSeries).toBeDefined();
    expect(diffSeries!.show).toBe(true);
    expect(diffSeries!.stroke).toBe(expectedColor);

    const vIn = rcResult.traces!.find((t) => t.name === "v(in)")!.values;
    const vOut = rcResult.traces!.find((t) => t.name === "v(out)")!.values;
    const diffData = (chart.data as number[][])[6]!;
    expect(diffData).toHaveLength(vIn.length);
    expect(diffData[0]).toBeCloseTo(vIn[0]! - vOut[0]!, 10);
    expect(diffData[diffData.length - 1]).toBeCloseTo(
      vIn[vIn.length - 1]! - vOut[vOut.length - 1]!,
      10,
    );

    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText(diffName)).toBeInTheDocument();

    // Clearing probes removes the synthetic differential curve and restores default traces.
    await user.click(screen.getByRole("button", { name: "Effacer les sondes" }));
    expect(within(legend).queryByLabelText(diffName)).not.toBeInTheDocument();
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
  });

  it("supports adding charts, moving traces, syncing zoom/cursors, and closing secondary charts (#420)", async () => {
    const activeCharts = () => mockInstances.filter((c) => c.destroy.mock.calls.length === 0);
    const user = userEvent.setup();
    act(() => {
      editorState().openDocument(fixtureDoc("rc_tran"));
      editorState().setSimulation(rcResult);
    });
    render(<PlotPanel />);

    await waitFor(() => expect(activeCharts()).toHaveLength(1));
    // Currents are hidden by default: probe then unprobe R1 so i(R1) enters the legend and can be checked.
    const r1Id = rcResult.traces!.find((t) => t.name === "i(R1)")!.component_id!;
    act(() => {
      editorState().startProbe();
      editorState().probeAt({ component: r1Id });
      editorState().probeAt({ component: r1Id });
    });
    await user.click(
      within(screen.getByRole("group", { name: "Traces affichées" })).getByLabelText("i(R1)"),
    );
    const initialChartSeries = activeCharts()[0]!.opts.series as Array<{
      label?: string;
      stroke?: string;
    }>;
    const ir1Color = initialChartSeries.find((s) => s.label === "i(R1)")?.stroke;

    await user.click(screen.getByRole("button", { name: "Ajouter un graphique" }));
    const chart1Region = screen.getByRole("region", { name: "Graphique 1" });
    const chart2Region = screen.getByRole("region", { name: "Graphique 2" });
    expect(within(chart2Region).getByText(/Aucune courbe sur ce graphique/i)).toBeInTheDocument();
    expect(activeCharts()).toHaveLength(1);

    // Move i(R1) to Graphique 2 -> a second uPlot instance mounts and preserves i(R1) color.
    await user.click(within(chart2Region).getByRole("button", { name: "i(R1)" }));
    await waitFor(() => expect(activeCharts()).toHaveLength(2));

    const activeChart2Btn = within(chart2Region).getByRole("button", { name: "i(R1)" });
    expect(activeChart2Btn).toHaveAttribute("aria-pressed", "true");
    expect(activeChart2Btn).toBeDisabled();
    const inactiveChart1Btn = within(chart1Region).getByRole("button", { name: "i(R1)" });
    expect(inactiveChart1Btn).toHaveAttribute("aria-pressed", "false");
    expect(inactiveChart1Btn).not.toBeDisabled();

    const [chart1, chart2] = activeCharts() as [
      (typeof mockInstances)[number],
      (typeof mockInstances)[number],
    ];
    expect(chart1.opts.series).toHaveLength(5);
    expect(chart2.opts.series).toHaveLength(2);
    expect((chart2.opts.series as Array<{ stroke?: string }>)[1]?.stroke).toBe(ir1Color);

    // Zooming on Chart 2 synchronizes X scale to Chart 1, and Reset Zoom restores both.
    chart1.setScale.mockClear();
    fireEvent.wheel(chart2.over, { deltaY: -100, clientX: 200 });
    expect(chart1.setScale).toHaveBeenCalledWith(
      "x",
      expect.objectContaining({
        min: expect.any(Number),
        max: expect.any(Number),
      }),
    );

    await user.click(screen.getByRole("button", { name: "Réinitialiser le zoom" }));
    expect(chart1.setScale).toHaveBeenLastCalledWith("x", {
      min: 0,
      max: expect.closeTo(0.005, 6),
    });
    expect(chart2.setScale).toHaveBeenLastCalledWith("x", {
      min: 0,
      max: expect.closeTo(0.005, 6),
    });

    // Placing C1 on Chart 2 updates the readout table and redraws Chart 1 as well.
    chart1.redraw.mockClear();
    await user.click(screen.getByRole("button", { name: "Placer C1" }));
    fireEvent.mouseDown(chart2.over, { button: 0, clientX: 80 });
    fireEvent.mouseUp(window);
    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText(/997[.,]617 µs/)).toBeInTheDocument();
    expect(chart1.redraw).toHaveBeenCalled();

    // Closing Graphique 2 returns i(R1) back to Chart 1.
    await user.click(within(chart2Region).getByRole("button", { name: "Fermer ce graphique" }));
    expect(screen.queryByRole("region", { name: "Graphique 2" })).not.toBeInTheDocument();
    await waitFor(() => {
      const active = activeCharts();
      expect(active).toHaveLength(1);
      expect(active[0]!.opts.series).toHaveLength(6);
    });
    expect(within(table).getByText("i(R1)")).toBeInTheDocument();
  });

  it("splits voltages and currents in one click and works with .dc and probes (#420)", async () => {
    const activeCharts = () => mockInstances.filter((c) => c.destroy.mock.calls.length === 0);
    const user = userEvent.setup();
    act(() => editorState().setSimulation(rcResult));
    render(<PlotPanel />);
    await waitFor(() => expect(activeCharts()).toHaveLength(1));

    await user.click(screen.getByRole("button", { name: "Séparer par grandeur" }));
    const chart1Region = screen.getByRole("region", { name: "Graphique 1" });
    const chart2Region = screen.getByRole("region", { name: "Graphique 2" });
    expect(within(chart1Region).getByRole("button", { name: "v(out)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(chart2Region).getByRole("button", { name: "i(R1)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await waitFor(() => expect(activeCharts()).toHaveLength(2));

    // Switch to .dc and verify multi-chart splitting + probes work seamlessly.
    act(() => {
      editorState().setSimulation(dcResult, { n2: ["w2"] });
      editorState().startProbe();
      editorState().probeAt({ wire: "w2" });
    });

    await waitFor(() => expect(activeCharts()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Ajouter un graphique" }));
    const dcChart2 = screen.getByRole("region", { name: "Graphique 2" });
    await user.click(within(dcChart2).getByRole("button", { name: "v(n2)" }));
    await waitFor(() => expect(activeCharts()).toHaveLength(2));

    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText("v(n2)")).toBeInTheDocument();
  });

  it("resizes chart height via drag handle without recreating uPlot and clamps bounds (#419)", async () => {
    const user = userEvent.setup();
    act(() => editorState().setSimulation(rcResult));
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const chart = mockInstances[0]!;

    // Zoom in and place C1 before resizing to confirm state is preserved without reconstruction.
    fireEvent.wheel(chart.over, { deltaY: -100, clientX: 200 });
    await user.click(screen.getByRole("button", { name: "Placer C1" }));
    fireEvent.mouseDown(chart.over, { button: 0, clientX: 80 });
    fireEvent.mouseUp(window);
    const zoomedRange = { ...chart.scales.x! };

    const handle = screen.getByRole("separator", {
      name: "Redimensionner la hauteur du graphique",
    });
    expect(handle).toHaveAttribute("aria-valuenow", "240");
    chart.setSize.mockClear();

    fireEvent.pointerDown(handle, { button: 0, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 420, pointerId: 1 });
    fireEvent.pointerUp(handle, { pointerId: 1 });

    expect(handle).toHaveAttribute("aria-valuenow", "360");
    expect(chart.setSize).toHaveBeenCalledWith(expect.objectContaining({ height: 360 }));
    expect(mockInstances).toHaveLength(1);
    expect(chart.destroy).not.toHaveBeenCalled();
    expect(chart.scales.x).toEqual(zoomedRange);

    // Dragging well above or below clamps between 140 px and 800 px.
    fireEvent.pointerDown(handle, { button: 0, clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 0, pointerId: 1 });
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(handle).toHaveAttribute("aria-valuenow", "140");
    expect(chart.setSize).toHaveBeenLastCalledWith(expect.objectContaining({ height: 140 }));

    fireEvent.pointerDown(handle, { button: 0, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 1100, pointerId: 1 });
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(handle).toHaveAttribute("aria-valuenow", "800");
    expect(chart.setSize).toHaveBeenLastCalledWith(expect.objectContaining({ height: 800 }));

    // Double-clicking the handle restores the default height, and arrow keys nudge by 16 px.
    fireEvent.doubleClick(handle);
    expect(handle).toHaveAttribute("aria-valuenow", "240");
    expect(chart.setSize).toHaveBeenLastCalledWith(expect.objectContaining({ height: 240 }));

    fireEvent.keyDown(handle, { key: "ArrowDown" });
    expect(handle).toHaveAttribute("aria-valuenow", "256");
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    expect(handle).toHaveAttribute("aria-valuenow", "240");
    expect(mockInstances).toHaveLength(1);
  });

  it("resizes Bode Gain and Phase panes independently via their own drag handles (#419)", async () => {
    act(() => editorState().setSimulation(acResult));
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(2));
    const [gainChart, phaseChart] = mockInstances;
    const handles = screen.getAllByRole("separator", {
      name: "Redimensionner la hauteur du graphique",
    });
    expect(handles).toHaveLength(2);
    expect(handles[0]).toHaveAttribute("aria-valuenow", "175");
    expect(handles[1]).toHaveAttribute("aria-valuenow", "175");

    gainChart!.setSize.mockClear();
    phaseChart!.setSize.mockClear();

    fireEvent.pointerDown(handles[0]!, { button: 0, clientY: 200, pointerId: 1 });
    fireEvent.pointerMove(handles[0]!, { clientY: 275, pointerId: 1 });
    fireEvent.pointerUp(handles[0]!, { pointerId: 1 });

    expect(handles[0]).toHaveAttribute("aria-valuenow", "250");
    expect(handles[1]).toHaveAttribute("aria-valuenow", "175");
    expect(gainChart!.setSize).toHaveBeenCalledWith(expect.objectContaining({ height: 250 }));
    expect(phaseChart!.setSize).not.toHaveBeenCalled();

    fireEvent.pointerDown(handles[1]!, { button: 0, clientY: 400, pointerId: 2 });
    fireEvent.pointerMove(handles[1]!, { clientY: 375, pointerId: 2 });
    fireEvent.pointerUp(handles[1]!, { pointerId: 2 });

    expect(handles[1]).toHaveAttribute("aria-valuenow", "150");
    expect(phaseChart!.setSize).toHaveBeenCalledWith(expect.objectContaining({ height: 150 }));
    expect(mockInstances).toHaveLength(2);
  });

  it("opens FFT spectrum view in .tran, switches traces and options, and closes cleanly (#119)", async () => {
    const user = userEvent.setup();
    act(() => editorState().setSimulation(rcResult));
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(1));

    const fftToggle = screen.getByRole("button", { name: "FFT" });
    expect(fftToggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("region", { name: "Spectre FFT" })).not.toBeInTheDocument();

    await user.click(fftToggle);
    expect(fftToggle).toHaveAttribute("aria-pressed", "true");

    const fftRegion = screen.getByRole("region", { name: "Spectre FFT" });
    expect(within(fftRegion).getByText(/Pic principal :/)).toBeInTheDocument();
    await waitFor(() => expect(mockInstances).toHaveLength(2));

    const traceSelect = within(fftRegion).getByLabelText("Trace FFT");
    expect(traceSelect).toHaveValue("v(in)");

    await user.selectOptions(traceSelect, "v(out)");
    expect(traceSelect).toHaveValue("v(out)");

    await user.click(within(fftRegion).getByRole("button", { name: "dB" }));
    expect(within(fftRegion).getByRole("button", { name: "dB" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(within(fftRegion).getByRole("button", { name: "Rectangulaire" }));
    expect(within(fftRegion).getByRole("button", { name: "Rectangulaire" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(within(fftRegion).getByRole("button", { name: "Fermer la vue FFT" }));
    expect(screen.queryByRole("region", { name: "Spectre FFT" })).not.toBeInTheDocument();
    expect(fftToggle).toHaveAttribute("aria-pressed", "false");
  });

  it("hides the FFT toggle in .op, .ac, and .dc analyses (#119)", () => {
    act(() => editorState().setSimulation(opResult));
    const { rerender } = render(<PlotPanel />);
    expect(screen.queryByRole("button", { name: "FFT" })).not.toBeInTheDocument();

    act(() => editorState().setSimulation(acResult));
    rerender(<PlotPanel />);
    expect(screen.queryByRole("button", { name: "FFT" })).not.toBeInTheDocument();

    act(() => editorState().setSimulation(dcResult));
    rerender(<PlotPanel />);
    expect(screen.queryByRole("button", { name: "FFT" })).not.toBeInTheDocument();
  });

  it("supports Vertical, Horizontal, and Croix cursor modes in toolbar and standalone TranChart (#270)", async () => {
    const user = userEvent.setup();
    const plot = buildPlotData(rcResult)!;
    render(<TranChart plotData={plot} visibleNames={new Set(["v(in)", "v(out)", "i(R1)"])} />);

    await waitFor(() => expect(mockInstances).toHaveLength(1));

    const modeGroup = screen.getByRole("group", { name: "Type de curseurs" });
    const vertBtn = within(modeGroup).getByRole("button", { name: "Vertical" });
    const horizBtn = within(modeGroup).getByRole("button", { name: "Horizontal" });
    const crossBtn = within(modeGroup).getByRole("button", { name: "Croix" });

    expect(vertBtn).toHaveAttribute("aria-pressed", "true");
    expect(horizBtn).toHaveAttribute("aria-pressed", "false");
    expect(crossBtn).toHaveAttribute("aria-pressed", "false");

    await user.click(horizBtn);
    expect(horizBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Placer H1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Placer H2" })).toBeInTheDocument();
    expect(screen.getByLabelText("Axe du curseur H1")).toHaveValue("V");
    expect(screen.getByLabelText("Axe du curseur H2")).toHaveValue("V");

    await user.click(crossBtn);
    expect(crossBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Placer C1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Placer C2" })).toBeInTheDocument();
    expect(screen.getByLabelText("Axe du curseur C1")).toHaveValue("V");
    expect(screen.getByLabelText("Axe du curseur C2")).toHaveValue("V");
  });

  it("draws and drags horizontal cursors H1/H2 with dual Y-axis support and ΔY readout (#270)", async () => {
    const user = userEvent.setup();
    const mkCtx = () => {
      const texts: Array<{ text: string; x: number; y: number }> = [];
      const lines: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
      let lastX = 0;
      let lastY = 0;
      return {
        texts,
        lines,
        ctx: {
          strokeStyle: "",
          lineWidth: 1,
          font: "",
          fillStyle: "",
          textAlign: "left",
          textBaseline: "middle",
          save: vi.fn(),
          restore: vi.fn(),
          setLineDash: vi.fn(),
          beginPath: vi.fn(),
          moveTo(x: number, y: number) {
            lastX = x;
            lastY = y;
          },
          lineTo(x: number, y: number) {
            lines.push({ x1: lastX, y1: lastY, x2: x, y2: y });
          },
          stroke: vi.fn(),
          measureText: (text: string) => ({ width: text.length * 6 }),
          fillRect: vi.fn(),
          strokeRect: vi.fn(),
          fillText(text: string, x: number, y: number) {
            texts.push({ text, x, y });
          },
          arc: vi.fn(),
          fill: vi.fn(),
        },
      };
    };

    act(() => {
      editorState().openDocument(fixtureDoc("rc_tran"));
      editorState().setSimulation(rcResult);
    });
    render(<PlotPanel />);
    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const chart = mockInstances[0]!;

    // Probe then unprobe R1 so i(R1) enters the legend, then check it so both V and A axes are active.
    const r1Id = rcResult.traces!.find((t) => t.name === "i(R1)")!.component_id!;
    act(() => {
      editorState().startProbe();
      editorState().probeAt({ component: r1Id });
      editorState().probeAt({ component: r1Id });
    });
    const legend = screen.getByRole("group", { name: "Traces affichées" });
    await user.click(within(legend).getByLabelText("i(R1)"));

    await user.click(screen.getByRole("button", { name: "Horizontal" }));

    // Drag H1 using "Placer H1" to top quarter (clientY = 60 of 240 -> 3.75 V on 0..5 V),
    // then drag it directly in Zoom mode without triggering uPlot drag-zoom.
    const uplotOwnListener = vi.fn();
    chart.over.addEventListener("mousedown", uplotOwnListener);
    await user.click(screen.getByRole("button", { name: "Placer H1" }));
    fireEvent.mouseDown(chart.over, { button: 0, clientX: 150, clientY: 60 });
    fireEvent.mouseUp(window);

    await user.click(screen.getByRole("button", { name: "Zoom (glisser)" }));
    uplotOwnListener.mockClear();
    chart.setScale.mockClear();

    fireEvent.mouseMove(chart.over, { clientX: 150, clientY: 60 });
    expect(chart.over.style.cursor).toBe("ns-resize");

    fireEvent.mouseDown(chart.over, { button: 0, clientX: 150, clientY: 60 });
    fireEvent.mouseMove(window, { clientX: 150, clientY: 120 });
    fireEvent.mouseUp(window);

    expect(uplotOwnListener).not.toHaveBeenCalled();
    expect(chart.setScale).not.toHaveBeenCalled();

    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText("H1 (V)")).toBeInTheDocument();
    expect(within(table).getByText("H2 (V)")).toBeInTheDocument();
    expect(within(table).getByText("2,5 V")).toBeInTheDocument();

    // Switch H2 to right axis (A): badge renders on right side of plot and ΔY shows "—".
    await user.selectOptions(screen.getByLabelText("Axe du curseur H2"), "A");
    expect(within(table).getByText("H2 (A)")).toBeInTheDocument();
    expect(within(table).getByText("—")).toBeInTheDocument();

    const spy = mkCtx();
    chart.ctx = spy.ctx;
    for (const hook of chart.opts.hooks?.draw ?? []) hook(chart);

    expect(spy.lines).toHaveLength(2);
    expect(spy.texts).toHaveLength(2);
    const h1Text = spy.texts.find((t) => t.text.startsWith("H1:"))!;
    const h2Text = spy.texts.find((t) => t.text.startsWith("H2:"))!;
    expect(h1Text.text).toMatch(/^H1: 2[.,]5 V$/);
    expect(h2Text.text).toMatch(/^H2: .*A$/);
    // H1 is on left axis (near x=0), H2 is on right axis (near x=400).
    expect(h1Text.x).toBeLessThan(50);
    expect(h2Text.x).toBeGreaterThan(250);
  });

  it("supports crosshair cursors (free X/Y, intersection/line drag & hover cursors, ΔY/ΔX slope) (#270)", async () => {
    const user = userEvent.setup();
    const synthSim: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.002, 0.004] },
      traces: [
        { name: "v(out)", kind: "voltage", unit: "V", values: [0, 2, 4] },
        { name: "i(R1)", kind: "current", unit: "A", values: [0, 0.005, 0.01] },
      ],
    };

    act(() => editorState().setSimulation(synthSim));
    render(<PlotPanel />);
    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const chart = mockInstances[0]!;

    await user.click(screen.getByRole("button", { name: "Croix" }));

    // Place C1 at free (X=1 ms -> x=100px, Y=1 V -> y=180px) — 1 ms is NOT a sample point!
    await user.click(screen.getByRole("button", { name: "Placer C1" }));
    fireEvent.mouseDown(chart.over, { button: 0, clientX: 100, clientY: 180 });
    fireEvent.mouseUp(window);

    // Place C2 at free (X=3 ms -> x=300px, Y=3 V -> y=60px).
    await user.click(screen.getByRole("button", { name: "Placer C2" }));
    fireEvent.mouseDown(chart.over, { button: 0, clientX: 300, clientY: 60 });
    fireEvent.mouseUp(window);

    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText("1 ms")).toBeInTheDocument();
    expect(within(table).getByText("1 V")).toBeInTheDocument();
    expect(within(table).getByText("3 ms")).toBeInTheDocument();
    expect(within(table).getByText("3 V")).toBeInTheDocument();
    expect(within(table).getByText(/\+2 ms \(500 Hz\)/)).toBeInTheDocument();
    expect(within(table).getByText("+2 V")).toBeInTheDocument();
    expect(within(table).getByText("+1 kV/s")).toBeInTheDocument();

    // Switch back to Zoom mode and verify hover cursors: move at intersection, ew-resize on vertical, ns-resize on horizontal.
    await user.click(screen.getByRole("button", { name: "Zoom (glisser)" }));

    fireEvent.mouseMove(chart.over, { clientX: 101, clientY: 179 });
    expect(chart.over.style.cursor).toBe("move");

    fireEvent.mouseMove(chart.over, { clientX: 101, clientY: 30 });
    expect(chart.over.style.cursor).toBe("ew-resize");

    fireEvent.mouseMove(chart.over, { clientX: 30, clientY: 179 });
    expect(chart.over.style.cursor).toBe("ns-resize");

    // Dragging C1 intersection moves both X and Y to (2 ms = 200px, 2 V = 120px).
    fireEvent.mouseDown(chart.over, { button: 0, clientX: 100, clientY: 180 });
    fireEvent.mouseMove(window, { clientX: 200, clientY: 120 });
    fireEvent.mouseUp(window);
    expect(within(table).getByText("2 ms")).toBeInTheDocument();
    expect(within(table).getByText("2 V")).toBeInTheDocument();
    expect(within(table).getByText(/\+1 ms \(1 kHz\)/)).toBeInTheDocument();
    expect(within(table).getByText("+1 V")).toBeInTheDocument();

    // Dragging only the horizontal line of C2 (y=60, x=20) moves only Y to 4 V (y=0), keeping X at 3 ms.
    fireEvent.mouseDown(chart.over, { button: 0, clientX: 20, clientY: 60 });
    fireEvent.mouseMove(window, { clientX: 50, clientY: 0 });
    fireEvent.mouseUp(window);
    expect(within(table).getByText("3 ms")).toBeInTheDocument();
    expect(within(table).getByText("4 V")).toBeInTheDocument();
    expect(within(table).getByText("+2 kV/s")).toBeInTheDocument();
  });

  it("keeps cursor data values invariant across zoom/clipping and uses theme surface color (#270)", async () => {
    const user = userEvent.setup();
    const synthSim: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.002, 0.004] },
      traces: [{ name: "v(out)", kind: "voltage", unit: "V", values: [0, 2, 4] }],
    };

    act(() => {
      applyTheme("dark");
      useThemeStore.setState({ theme: "dark" });
      editorState().setSimulation(synthSim);
    });
    render(<PlotPanel />);
    await waitFor(() => expect(mockInstances).toHaveLength(1));

    await user.click(screen.getByRole("button", { name: "Croix" }));
    await user.click(screen.getByRole("button", { name: "Placer C1" }));
    fireEvent.mouseDown(mockInstances[0]!.over, { button: 0, clientX: 100, clientY: 120 });
    fireEvent.mouseUp(window);

    // Zoom into [0.002, 0.004] and zoom Y into [3, 4] so C1 (1 ms, 2 V) is outside viewport.
    const chart = mockInstances[mockInstances.length - 1]!;
    act(() => {
      chart.setScale("x", { min: 0.002, max: 0.004 });
      chart.scales.V = { min: 3, max: 4 };
    });

    const drawnArcs: Array<{ fillStyle: unknown }> = [];
    const drawnLines: number[] = [];
    chart.ctx = {
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      fillStyle: "",
      textAlign: "left",
      textBaseline: "middle",
      save: vi.fn(),
      restore: vi.fn(),
      setLineDash: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: () => drawnLines.push(1),
      stroke: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 6 }),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      fillText: vi.fn(),
      arc: vi.fn(),
      fill() {
        drawnArcs.push({ fillStyle: this.fillStyle });
      },
    };

    for (const hook of chart.opts.hooks?.draw ?? []) hook(chart);
    // Only C2 (default 3 ms, 3 V) is visible; C1 (1 ms, 2 V) is clipped outside viewport.
    expect(drawnLines).toHaveLength(2);
    // Intersection outer circle uses dark theme surface color.
    expect(drawnArcs.some((a) => a.fillStyle === PALETTES.dark.surface)).toBe(true);

    // Table still shows C1's exact physical values (1 ms, 2 V).
    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText("1 ms")).toBeInTheDocument();
    expect(within(table).getByText("2 V")).toBeInTheDocument();

    // Resetting zoom brings C1 back into viewport at the exact same physical values.
    await user.click(screen.getByRole("button", { name: "Réinitialiser le zoom" }));
    act(() => {
      chart.scales.V = { min: 0, max: 4 };
    });
    drawnLines.length = 0;
    for (const hook of chart.opts.hooks?.draw ?? []) hook(chart);
    expect(drawnLines).toHaveLength(4);
  });

  it("preserves horizontal cursor Y positions and axis choice across plotData refreshes with compatible bounds (#270)", async () => {
    const user = userEvent.setup();
    const plot1 = buildPlotData(rcResult)!;
    const { rerender } = render(
      <TranChart plotData={plot1} visibleNames={new Set(["v(in)", "v(out)", "i(R1)"])} />,
    );
    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const chart1 = mockInstances[0]!;

    await user.click(screen.getByRole("button", { name: "Horizontal" }));
    await user.click(screen.getByRole("button", { name: "Placer H1" }));
    // clientY = 120 of 240 -> 2.5 V on 0..5 V.
    fireEvent.mouseDown(chart1.over, { button: 0, clientX: 150, clientY: 120 });
    fireEvent.mouseUp(window);
    await user.selectOptions(screen.getByLabelText("Axe du curseur H2"), "A");

    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).getByText("2,5 V")).toBeInTheDocument();
    expect(within(table).getByText("H2 (A)")).toBeInTheDocument();

    // Recreate plotData with a new object identity (e.g. adding/removing a probe) and same bounds.
    const plot2 = buildPlotData(rcResult)!;
    expect(plot2).not.toBe(plot1);
    rerender(<TranChart plotData={plot2} visibleNames={new Set(["v(in)", "v(out)", "i(R1)"])} />);

    expect(within(table).getByText("2,5 V")).toBeInTheDocument();
    expect(within(table).getByText("H2 (A)")).toBeInTheDocument();

    // Switching to a dataset with incompatible Y bounds resets H1 to the new default (25% of 0..100 V = 25 V).
    const highVoltageSim: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.005] },
      traces: [{ name: "v(in)", kind: "voltage", unit: "V", values: [50, 100] }],
    };
    const plot3 = buildPlotData(highVoltageSim)!;
    rerender(<TranChart plotData={plot3} visibleNames={new Set(["v(in)"])} />);
    expect(within(table).getByText("62,5 V")).toBeInTheDocument();
    expect(within(table).getByText("H2 (V)")).toBeInTheDocument();
  });

  it("decimates large transient data for uPlot, re-decimates on zoom, and keeps full-resolution CSV, cursors, and measurements (#501)", async () => {
    const user = userEvent.setup();
    const n = 20_000;
    const xValues = Array.from({ length: n }, (_, i) => i * 1e-6);
    const vIn = Array.from({ length: n }, (_, i) => Math.sin(i * 0.01));
    // Inject a narrow 1-sample spike at index 5000 (t = 5 ms) that would be lost by naive sampling.
    vIn[5000] = 9.5;
    const vOut = Array.from({ length: n }, (_, i) => Math.cos(i * 0.01) * 2);

    const largeTran: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: xValues },
      traces: [
        { name: "v(in)", kind: "voltage", unit: "V", net: "in", values: vIn },
        { name: "v(out)", kind: "voltage", unit: "V", net: "out", values: vOut },
      ],
    };

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let savedBlob: Blob | null = null;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      savedBlob = blob;
      return "blob:large-csv";
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    try {
      act(() => editorState().setSimulation(largeTran));
      render(<PlotPanel />);

      await waitFor(() => expect(mockInstances).toHaveLength(1));
      const chart = mockInstances[0]!;

      // Initial render sends decimated Float64Array data (<< 20,000 points) while keeping spike peak.
      expect(chart.data[0]).toBeInstanceOf(Float64Array);
      expect(chart.data[0]!.length).toBeLessThan(1200);
      expect(Math.max(...Array.from(chart.data[1] as Float64Array))).toBe(9.5);

      // Measurements table shows full-resolution peak (9.5 V).
      const measTable = screen.getByRole("table", { name: "Mesures sur les courbes" });
      expect(within(measTable).getByText(/9[.,]5 V/)).toBeInTheDocument();

      // Wheel zoom re-decimates to the zoomed window via setData without resetting scales.
      chart.setData.mockClear();
      fireEvent.wheel(chart.over, { deltaY: -100, clientX: 200 });
      expect(chart.setData).toHaveBeenCalledTimes(1);
      expect(chart.setData.mock.calls[0]![1]).toBe(false);

      // Drag-zoom (or setScale) deep into a ~200-sample window switches to exact full-resolution points.
      chart.setData.mockClear();
      act(() => {
        chart.setScale("x", { min: 0.0049, max: 0.0051 });
      });
      await waitFor(() => expect(chart.setData).toHaveBeenCalled());
      const zoomedLen = chart.data[0]!.length;
      expect(zoomedLen).toBeGreaterThanOrEqual(201);
      expect(zoomedLen).toBeLessThanOrEqual(205);
      expect(Array.from(chart.data[1] as number[])).toContain(9.5);

      // Reset zoom restores decimated full-span view.
      chart.setData.mockClear();
      await user.click(screen.getByRole("button", { name: "Réinitialiser le zoom" }));
      expect(chart.setData).toHaveBeenCalled();
      expect(chart.scales.x).toEqual({ min: 0, max: xValues[n - 1] });

      // Cursor jump to exact spike position works on full-resolution data.
      const c1Input = screen.getByRole("textbox", { name: "Position ou valeur pour C1" });
      await user.clear(c1Input);
      await user.type(c1Input, "5ms{enter}");
      const cursorTable = screen.getByRole("table", { name: "Mesures des curseurs" });
      expect(within(cursorTable).getByText(/9[.,]5 V/)).toBeInTheDocument();

      // CSV export still contains all 20,000 full-resolution rows (+ 1 header line).
      await user.click(screen.getByRole("button", { name: "Exporter CSV" }));
      expect(savedBlob).not.toBeNull();
      const csvLines = (await savedBlob!.text()).split("\n");
      expect(csvLines).toHaveLength(n + 1);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it("displays automatic Bode -3 dB cutoff measurements and draws cutoff markers on the gain chart (#606)", async () => {
    const user = userEvent.setup();
    act(() => editorState().setSimulation(acResult));
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(2));
    const [gainChart] = mockInstances;

    const bodeTable = screen.getByRole("table", { name: "Mesures de Bode" });
    expect(
      within(bodeTable).getByRole("columnheader", { name: "Gain max (dB)" }),
    ).toBeInTheDocument();
    expect(
      within(bodeTable).getByRole("columnheader", { name: "Coupure (−3 dB)" }),
    ).toBeInTheDocument();
    expect(
      within(bodeTable).getByRole("columnheader", { name: "Bande passante" }),
    ).toBeInTheDocument();

    // v(out) on lowpass_ac has -3 dB cutoff near 1 kHz (998,9 Hz .. 1 kHz).
    const vOutRow = within(bodeTable).getByText("v(out)").closest("tr")!;
    expect(within(vOutRow).getByText(/99\d[.,]\d+ Hz|1 kHz/)).toBeInTheDocument();

    // v(in) is flat at 0 dB -> no cutoff, no bandwidth.
    const vInRow = within(bodeTable).getByText("v(in)").closest("tr")!;
    expect(within(vInRow).getAllByText("—")).toHaveLength(2);

    // Hide cursors: the Bode measurements table and -3 dB cutoff markers stay active.
    await user.click(screen.getByRole("button", { name: "Masquer les curseurs" }));
    expect(screen.getByRole("table", { name: "Mesures de Bode" })).toBeInTheDocument();

    const fillText = vi.fn();
    const arc = vi.fn();
    gainChart!.ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      arc,
      fill: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      fillText,
      measureText: vi.fn(() => ({ width: 40 })),
      setLineDash: vi.fn(),
    };
    for (const hook of gainChart!.opts.hooks?.draw ?? []) {
      hook(gainChart);
    }
    expect(arc).toHaveBeenCalled();
    expect(fillText).toHaveBeenCalledWith(
      expect.stringMatching(/99\d[.,]\d+ Hz|1 kHz/),
      expect.any(Number),
      expect.any(Number),
    );
  });

  it("plots power probes (p(R1)) with W axis, colorForTrace, measurements, and duplicate equation check (#604)", async () => {
    const user = userEvent.setup();
    const powerProbe = {
      trace: "p(R1)",
      kind: "power" as const,
      at: { component: "c2" },
      componentName: "R1",
      terms: [
        { voltage: "v(in)", current: "i(R1)", sign: 1 as const },
        { voltage: "v(out)", current: "i(R1)", sign: -1 as const },
      ],
    };

    act(() => {
      editorState().setSimulation(rcResult, { in: ["w1"], out: ["w2"] });
      useEditorStore.setState({ probes: [powerProbe] });
    });
    render(<PlotPanel />);

    const expectedColor = colorForTrace(rcResult, [powerProbe], "p(R1)");

    const legend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(legend).getByLabelText("p(R1)")).toBeChecked();
    expect(within(legend).getByLabelText("v(in)")).not.toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).not.toBeChecked();

    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const chart = mockInstances[0]!;
    const pSeriesIndex = chart.opts.series!.findIndex(
      (s) => typeof s === "object" && s !== null && "label" in s && s.label === "p(R1)",
    );
    expect(pSeriesIndex).toBeGreaterThan(0);
    const pSeries = chart.opts.series![pSeriesIndex]!;
    expect(pSeries.show).toBe(true);
    expect(pSeries.stroke).toBe(expectedColor);
    expect(pSeries.scale).toBe("W");

    // Chart Y axis displays Puissance (W) when only p(R1) is visible.
    const yAxis = chart.opts.axes!.find((a) => a.scale === "W");
    expect(yAxis).toBeDefined();
    expect(yAxis!.label).toBe("Puissance (W)");
    expect(yAxis!.show).toBe(true);

    // Underlying data equals (v(in) - v(out)) * i(R1).
    const vIn = rcResult.traces!.find((t) => t.name === "v(in)")!.values;
    const vOut = rcResult.traces!.find((t) => t.name === "v(out)")!.values;
    const iR1 = rcResult.traces!.find((t) => t.name === "i(R1)")!.values;
    const pData = (chart.data as number[][])[pSeriesIndex]!;
    expect(pData).toHaveLength(iR1.length);
    expect(pData[0]).toBeCloseTo((vIn[0]! - vOut[0]!) * iR1[0]!, 10);
    expect(pData[pData.length - 1]).toBeCloseTo(
      (vIn[vIn.length - 1]! - vOut[vOut.length - 1]!) * iR1[iR1.length - 1]!,
      10,
    );

    // Cursors and measurements tables display p(R1) in watts (W).
    const cursorTable = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(cursorTable).getByText("p(R1)")).toBeInTheDocument();
    const measTable = screen.getByRole("table", { name: "Mesures sur les courbes" });
    expect(within(measTable).getByText("p(R1)")).toBeInTheDocument();
    expect(within(measTable).getAllByText(/W$/).length).toBeGreaterThan(0);

    // Duplicate equation check rejects "p(R1)".
    const eqInput = screen.getByRole("combobox", { name: /Équation/i });
    await user.type(eqInput, "p(R1){enter}");
    expect(screen.getByRole("alert")).toHaveTextContent(/p\(R1\)/);

    // Clearing probes removes p(R1) and restores default voltage traces.
    await user.click(screen.getByRole("button", { name: "Effacer les sondes" }));
    expect(within(legend).queryByLabelText("p(R1)")).not.toBeInTheDocument();
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
  });

  it("does not add power probes in .ac or .op analyses (#604)", () => {
    const powerProbe = {
      trace: "p(R1)",
      kind: "power" as const,
      at: { component: "c2" },
      componentName: "R1",
      terms: [{ voltage: "v(out)", current: "i(R1)", sign: 1 as const }],
    };

    act(() => {
      editorState().setSimulation(acResult);
      useEditorStore.setState({ probes: [powerProbe] });
    });
    const { unmount } = render(<PlotPanel />);
    const legend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(legend).queryByLabelText("p(R1)")).not.toBeInTheDocument();
    unmount();

    act(() => {
      editorState().setSimulation(opResult);
      useEditorStore.setState({ probes: [powerProbe] });
    });
    render(<PlotPanel />);
    const opTable = screen.getByRole("table", { name: "Point de fonctionnement" });
    expect(within(opTable).queryByText("p(R1)")).not.toBeInTheDocument();
  });

  it("does not rebuild uPlot instances when toggling legend checkboxes leaves Y axes unchanged (#604)", async () => {
    const user = userEvent.setup();
    act(() => editorState().setSimulation(rcResult));
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const legend = screen.getByRole("group", { name: "Traces affichées" });
    const countBeforeSingleToggle = mockInstances.length;

    // Single-chart mode: toggling v(in) off and back on must not rebuild uPlot.
    await user.click(within(legend).getByLabelText("v(in)"));
    expect(mockInstances).toHaveLength(countBeforeSingleToggle);
    await user.click(within(legend).getByLabelText("v(in)"));
    expect(mockInstances).toHaveLength(countBeforeSingleToggle);

    // Split mode (« Séparer par grandeur »): toggling v(in) off and back on must not rebuild uPlot.
    await user.click(screen.getByRole("button", { name: "Séparer par grandeur" }));
    await waitFor(() => expect(mockInstances.length).toBeGreaterThan(countBeforeSingleToggle));
    const countAfterSplit = mockInstances.length;

    await user.click(within(legend).getByLabelText("v(in)"));
    expect(mockInstances).toHaveLength(countAfterSplit);
    await user.click(within(legend).getByLabelText("v(in)"));
    expect(mockInstances).toHaveLength(countAfterSplit);
  });

  it("isolates a trace on legend double-click and restores the previous subset on second double-click (#607)", async () => {
    const user = userEvent.setup();
    act(() => {
      editorState().openDocument(fixtureDoc("rc_tran"));
      editorState().setSimulation(rcResult);
    });
    render(<PlotPanel />);

    const legend = screen.getByRole("group", { name: "Traces affichées" });
    // Default legend on rc_tran shows v(in) and v(out) checked; currents stay hidden until probed.
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
    expect(within(legend).queryByLabelText("i(R1)")).not.toBeInTheDocument();
    expect(within(legend).queryByLabelText("i(V1)")).not.toBeInTheDocument();

    // Probe then unprobe R1 and C1 so i(R1) and i(C1) enter the legend history while i(V1) stays off-legend.
    const r1Id = rcResult.traces!.find((t) => t.name === "i(R1)")!.component_id!;
    const c1Id = rcResult.traces!.find((t) => t.name === "i(C1)")!.component_id!;
    act(() => {
      editorState().startProbe();
      editorState().probeAt({ component: r1Id });
      editorState().probeAt({ component: c1Id });
      editorState().clearProbes();
    });
    expect(within(legend).getByLabelText("i(R1)")).not.toBeChecked();
    expect(within(legend).getByLabelText("i(C1)")).not.toBeChecked();
    expect(within(legend).queryByLabelText("i(V1)")).not.toBeInTheDocument();

    // Also check i(R1) so the previous subset is a custom 3-trace subset: v(in), v(out), i(R1).
    await user.click(within(legend).getByLabelText("i(R1)"));
    expect(within(legend).getByLabelText("i(R1)")).toBeChecked();

    // Tooltip hints double-click isolation.
    const vOutLabel = within(legend).getByText("v(out)").closest("label")!;
    expect(vOutLabel).toHaveAttribute("title", "Double-clic pour isoler cette courbe");

    // First double-click on v(out) isolates v(out) alone.
    await user.dblClick(within(legend).getByText("v(out)"));
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
    expect(within(legend).getByLabelText("v(in)")).not.toBeChecked();
    expect(within(legend).getByLabelText("i(R1)")).not.toBeChecked();
    expect(within(legend).getByLabelText("i(C1)")).not.toBeChecked();

    // Second double-click on v(out) restores the exact 3-trace subset.
    await user.dblClick(within(legend).getByText("v(out)"));
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
    expect(within(legend).getByLabelText("i(R1)")).toBeChecked();
    expect(within(legend).getByLabelText("i(C1)")).not.toBeChecked();

    // Switching isolation to another trace preserves the original snapshot until restored.
    await user.dblClick(within(legend).getByText("v(in)"));
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).not.toBeChecked();

    await user.dblClick(within(legend).getByText("i(C1)"));
    expect(within(legend).getByLabelText("i(C1)")).toBeChecked();
    expect(within(legend).getByLabelText("v(in)")).not.toBeChecked();

    await user.dblClick(within(legend).getByText("i(C1)"));
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
    expect(within(legend).getByLabelText("i(R1)")).toBeChecked();
    expect(within(legend).getByLabelText("i(C1)")).not.toBeChecked();

    // Manual checkbox toggle clears the isolation snapshot so a later double-click doesn't jump back.
    await user.dblClick(within(legend).getByText("v(out)"));
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
    expect(within(legend).getByLabelText("v(in)")).not.toBeChecked();

    await user.click(within(legend).getByLabelText("i(C1)"));
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
    expect(within(legend).getByLabelText("i(C1)")).toBeChecked();

    await user.dblClick(within(legend).getByText("i(C1)"));
    expect(within(legend).getByLabelText("i(C1)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).not.toBeChecked();

    await user.dblClick(within(legend).getByText("i(C1)"));
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
    expect(within(legend).getByLabelText("i(C1)")).toBeChecked();
    expect(within(legend).getByLabelText("v(in)")).not.toBeChecked();

    // Double-clicking a manually isolated trace (no snapshot) restores only legend traces, not off-legend i(V1).
    await user.click(within(legend).getByLabelText("v(out)"));
    expect(within(legend).getByLabelText("i(C1)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).not.toBeChecked();

    await user.dblClick(within(legend).getByText("i(C1)"));
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
    expect(within(legend).getByLabelText("i(R1)")).toBeChecked();
    expect(within(legend).getByLabelText("i(C1)")).toBeChecked();
    expect(within(legend).queryByLabelText("i(V1)")).not.toBeInTheDocument();
    const table = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(table).queryByText("i(V1)")).not.toBeInTheDocument();
  });

  it("isolates and restores traces in probed mode without breaking chart double-click zoom reset (#607)", async () => {
    const user = userEvent.setup();
    act(() => {
      editorState().setSimulation(rcResult, { in: ["w1"], out: ["w2"] });
      editorState().startProbe();
      editorState().probeAt({ wire: "w1" });
      editorState().probeAt({ wire: "w2" });
    });
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const chart = mockInstances[0]!;
    const legend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();

    await user.dblClick(within(legend).getByText("v(out)"));
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
    expect(within(legend).getByLabelText("v(in)")).not.toBeChecked();

    await user.dblClick(within(legend).getByText("v(out)"));
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();

    // Chart double-click still resets zoom without affecting legend selection.
    fireEvent.wheel(chart.over, { deltaY: -100, clientX: 200 });
    chart.setScale.mockClear();
    fireEvent.dblClick(chart.over);
    expect(chart.setScale).toHaveBeenLastCalledWith("x", {
      min: 0,
      max: expect.closeTo(0.005, 6),
    });
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
  });

  it("limits legend checkboxes on large circuits to I/O signals and probed history (#580)", async () => {
    const user = userEvent.setup();
    const largeCircuit: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.001, 0.002] },
      traces: [
        { name: "v(in)", kind: "voltage", unit: "V", net: "in", values: [5, 5, 5], imag: null },
        { name: "v(out)", kind: "voltage", unit: "V", net: "out", values: [0, 3, 5], imag: null },
        ...Array.from({ length: 10 }, (_, idx) => ({
          name: `v(n${idx + 1})`,
          kind: "voltage" as const,
          unit: "V" as const,
          net: `n${idx + 1}`,
          component_id: null,
          values: [idx, idx + 1, idx + 2],
          imag: null,
        })),
        ...Array.from({ length: 8 }, (_, idx) => ({
          name: `i(L${idx + 10})`,
          kind: "current" as const,
          unit: "A" as const,
          net: null,
          component_id: `l${idx + 10}`,
          values: [0.001 * idx, 0.002 * idx, 0.003 * idx],
          imag: null,
        })),
      ],
    };

    act(() => editorState().setSimulation(largeCircuit, { in: ["w_in"], out: ["w_out"] }));
    render(<PlotPanel />);

    const legend = screen.getByRole("group", { name: "Traces affichées" });
    // Only v(in) and v(out) appear by default; internal nodes and branch currents stay out of the bar.
    expect(within(legend).getAllByRole("checkbox")).toHaveLength(2);
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();
    expect(within(legend).queryByLabelText("v(n5)")).not.toBeInTheDocument();
    expect(within(legend).queryByLabelText("i(L13)")).not.toBeInTheDocument();

    // Probing L13 adds i(L13) to the legend bar and checks it.
    act(() => {
      useEditorStore.setState({
        probes: [{ trace: "i(L13)", kind: "current", at: { component: "l13" } }],
      });
    });
    expect(within(legend).getAllByRole("checkbox")).toHaveLength(3);
    expect(within(legend).getByLabelText("i(L13)")).toBeChecked();
    expect(within(legend).getByLabelText("v(in)")).not.toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).not.toBeChecked();

    // Unprobing L13 keeps i(L13) in the probed history so the user can toggle it on/off easily.
    act(() => {
      useEditorStore.setState({ probes: [] });
    });
    expect(within(legend).getByLabelText("i(L13)")).not.toBeChecked();
    expect(within(legend).getByLabelText("v(in)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out)")).toBeChecked();

    await user.click(within(legend).getByLabelText("i(L13)"));
    expect(within(legend).getByLabelText("i(L13)")).toBeChecked();
    await user.click(within(legend).getByLabelText("i(L13)"));
    expect(within(legend).getByLabelText("i(L13)")).not.toBeChecked();

    // Clearing the simulation resets the probed history.
    act(() => editorState().setSimulation(null));
    act(() => editorState().setSimulation(largeCircuit, { in: ["w_in"], out: ["w_out"] }));
    const resetLegend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(resetLegend).getAllByRole("checkbox")).toHaveLength(2);
    expect(within(resetLegend).queryByLabelText("i(L13)")).not.toBeInTheDocument();
  });

  it("supports trackpad pinch-to-zoom and smooth two-finger scroll on TranChart (#579)", async () => {
    act(() => editorState().setSimulation(rcResult));
    render(<PlotPanel />);
    await waitFor(() => expect(mockInstances.length).toBeGreaterThan(0));
    const chart = mockInstances[0]!;
    const initialSpan = chart.scales.x!.max - chart.scales.x!.min;

    // Trackpad pinch-to-zoom in (ctrlKey: true, small negative deltaY) prevents page zoom and narrows X span.
    const pinchIn = new WheelEvent("wheel", {
      deltaY: -4,
      deltaMode: 0,
      ctrlKey: true,
      clientX: 200,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      chart.over.dispatchEvent(pinchIn);
    });
    expect(pinchIn.defaultPrevented).toBe(true);
    const afterPinchInSpan = chart.scales.x!.max - chart.scales.x!.min;
    expect(afterPinchInSpan).toBeLessThan(initialSpan);
    expect(afterPinchInSpan).toBeGreaterThan(initialSpan * 0.9);

    // Trackpad pinch-to-zoom out (ctrlKey: true, small positive deltaY) widens X span back.
    const pinchOut = new WheelEvent("wheel", {
      deltaY: 4,
      deltaMode: 0,
      ctrlKey: true,
      clientX: 200,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      chart.over.dispatchEvent(pinchOut);
    });
    expect(pinchOut.defaultPrevented).toBe(true);
    expect(chart.scales.x!.max - chart.scales.x!.min).toBeCloseTo(initialSpan, 6);

    // Trackpad two-finger vertical scroll (ctrlKey: false, small fractional deltaY) zooms smoothly.
    const smoothScroll = new WheelEvent("wheel", {
      deltaY: -3.5,
      deltaMode: 0,
      ctrlKey: false,
      clientX: 200,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      chart.over.dispatchEvent(smoothScroll);
    });
    expect(smoothScroll.defaultPrevented).toBe(true);
    const afterSmoothSpan = chart.scales.x!.max - chart.scales.x!.min;
    expect(afterSmoothSpan).toBeLessThan(initialSpan);
    expect(afterSmoothSpan).toBeGreaterThan(initialSpan * 0.95);

    // Horizontal-only trackpad swipe (deltaY === 0, ctrlKey: false) is a no-op and is not hijacked.
    chart.setScale.mockClear();
    const horizontalSwipe = new WheelEvent("wheel", {
      deltaX: 24,
      deltaY: 0,
      deltaMode: 0,
      ctrlKey: false,
      clientX: 200,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      chart.over.dispatchEvent(horizontalSwipe);
    });
    expect(horizontalSwipe.defaultPrevented).toBe(false);
    expect(chart.setScale).not.toHaveBeenCalled();
  });

  it("supports trackpad pinch-to-zoom synchronized across BodeChart panes (#579)", async () => {
    act(() => editorState().setSimulation(acResult));
    render(<PlotPanel />);
    await waitFor(() => expect(mockInstances.length).toBeGreaterThanOrEqual(2));
    const gainChart = mockInstances[0]!;
    const phaseChart = mockInstances[1]!;
    const initialGainSpan = gainChart.scales.x!.max - gainChart.scales.x!.min;

    phaseChart.setScale.mockClear();
    const pinchEvent = new WheelEvent("wheel", {
      deltaY: -6,
      deltaMode: 0,
      ctrlKey: true,
      clientX: 200,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      gainChart.over.dispatchEvent(pinchEvent);
    });

    expect(pinchEvent.defaultPrevented).toBe(true);
    expect(gainChart.scales.x!.max - gainChart.scales.x!.min).toBeLessThan(initialGainSpan);
    expect(phaseChart.setScale).toHaveBeenCalledWith(
      "x",
      expect.objectContaining({
        min: gainChart.scales.x!.min,
        max: gainChart.scales.x!.max,
      }),
    );
  });

  it("keeps Bode log X scale at 100 kHz (not 1 MHz) on float overshoot and preserves clean zoom/reset (#585)", async () => {
    const user = userEvent.setup();
    const step = 10 ** (1 / 25);
    const freqs: number[] = [10];
    for (let i = 1; i <= 100; i++) {
      freqs.push(freqs[i - 1]! * step);
    }
    const fMax = freqs[freqs.length - 1]!;
    expect(fMax).toBeGreaterThan(100_000);
    expect(fMax).toBeLessThan(100_001);

    const bodeOvershoot: SimulationResult = {
      analysis: "ac",
      axis: { name: "frequency", unit: "Hz", values: freqs },
      traces: [
        {
          name: "v(out)",
          kind: "voltage",
          unit: "V",
          net: "out",
          values: freqs.map((f) => 1 / (1 + (f / 1000) ** 2)),
          imag: freqs.map((f) => -(f / 1000) / (1 + (f / 1000) ** 2)),
        },
      ],
    };

    act(() => editorState().setSimulation(bodeOvershoot));
    render(<PlotPanel />);

    await waitFor(() => expect(mockInstances).toHaveLength(2));
    const [gainChart, phaseChart] = mockInstances;

    // Both Bode panes keep X max near 100 kHz instead of uPlot's default 1 MHz expansion.
    expect(gainChart!.scales.x!.min).toBe(10);
    expect(gainChart!.scales.x!.max).toBe(fMax);
    expect(gainChart!.scales.x!.max).toBeLessThan(100_001);
    expect(phaseChart!.scales.x!.max).toBe(fMax);

    // Custom log splits end at 100 kHz with no 1 MHz tick.
    const gainSplits = gainChart!.opts.axes?.[0]?.splits?.(
      gainChart,
      0,
      gainChart!.scales.x!.min,
      gainChart!.scales.x!.max,
    );
    expect(gainSplits).toBeDefined();
    expect(gainSplits![0]).toBe(10);
    expect(gainSplits![gainSplits!.length - 1]).toBe(100_000);
    expect(gainSplits).not.toContain(1_000_000);

    // Wheel zoom narrows the view cleanly on both linked panes.
    fireEvent.wheel(gainChart!.over, { deltaY: -100, clientX: 200 });
    await waitFor(() => {
      expect(gainChart!.scales.x!.min).toBeGreaterThan(10);
      expect(gainChart!.scales.x!.max).toBeLessThan(fMax);
    });
    expect(phaseChart!.scales.x).toEqual(gainChart!.scales.x);

    // Reset zoom button restores exact clean range without jumping to 1 MHz.
    await user.click(screen.getByRole("button", { name: "Réinitialiser le zoom" }));
    await waitFor(() => {
      expect(gainChart!.scales.x).toEqual({ min: 10, max: fMax });
      expect(phaseChart!.scales.x).toEqual({ min: 10, max: fMax });
    });

    // Drag zoom followed by double-click reset also returns to the clean range.
    act(() => {
      gainChart!.setScale("x", { min: 34.72, max: 1842.5 });
    });
    await waitFor(() => {
      expect(phaseChart!.scales.x).toEqual({ min: 34.72, max: 1842.5 });
    });
    fireEvent.dblClick(gainChart!.over);
    await waitFor(() => {
      expect(gainChart!.scales.x).toEqual({ min: 10, max: fMax });
      expect(phaseChart!.scales.x).toEqual({ min: 10, max: fMax });
    });
  });

  it("uses fixed table layout and explicit column widths on cursor and measurement tables (#627)", async () => {
    const user = userEvent.setup();
    const expectFixedCols = (table: HTMLElement, widths: readonly string[]) => {
      expect(table).toHaveStyle({ tableLayout: "fixed" });
      const cols = Array.from(table.querySelectorAll("colgroup > col")) as HTMLElement[];
      expect(cols.map((col) => col.style.width)).toEqual(widths);
    };

    act(() => editorState().setSimulation(rcResult));
    const { unmount } = render(<PlotPanel />);
    const cursorTable = await screen.findByRole("table", { name: "Mesures des curseurs" });
    expectFixedCols(cursorTable, ["22%", "26%", "26%", "26%"]);

    const tranMeasTable = screen.getByRole("table", { name: "Mesures sur les courbes" });
    expectFixedCols(tranMeasTable, ["20%", "16%", "16%", "16%", "16%", "16%"]);

    await user.click(screen.getByRole("button", { name: "Horizontal" }));
    expectFixedCols(screen.getByRole("table", { name: "Mesures des curseurs" }), [
      "22%",
      "26%",
      "26%",
      "26%",
    ]);

    await user.click(screen.getByRole("button", { name: "Croix" }));
    expectFixedCols(screen.getByRole("table", { name: "Mesures des curseurs" }), [
      "22%",
      "26%",
      "26%",
      "26%",
    ]);

    act(() => editorState().setSimulation(dcResult));
    const dcMeasTable = await screen.findByRole("table", { name: "Mesures sur les courbes" });
    expectFixedCols(dcMeasTable, ["24%", "19%", "19%", "19%", "19%"]);

    unmount();

    act(() => editorState().setSimulation(acResult));
    render(<PlotPanel />);
    const bodeCursorTable = await screen.findByRole("table", { name: "Mesures des curseurs" });
    expectFixedCols(bodeCursorTable, ["22%", "12%", "22%", "22%", "22%"]);
    const bodeMeasTable = screen.getByRole("table", { name: "Mesures de Bode" });
    expectFixedCols(bodeMeasTable, ["24%", "22%", "32%", "22%"]);
  });

  it("uses A for linear Bode currents, shows FFT aliasing hint on adaptive steps, and jumps to equation units (#699)", async () => {
    const user = userEvent.setup();
    const r1Id = acResult.traces!.find((t) => t.name === "i(R1)")!.component_id!;
    act(() => {
      editorState().openDocument(fixtureDoc("lowpass_ac"));
      editorState().setSimulation(acResult, { out: ["w2"] });
      editorState().startProbe();
      editorState().probeAt({ component: r1Id });
    });

    const { unmount } = render(<PlotPanel />);
    await waitFor(() => expect(mockInstances).toHaveLength(2));
    await user.click(screen.getByRole("button", { name: "Linéaire (V/V)" }));

    const cursorTable = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(cursorTable).getAllByText(/[µm]?A/).length).toBeGreaterThan(0);

    unmount();

    const adaptiveTran: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 1e-6, 2e-6, 0.002, 0.005, 0.01] },
      traces: [
        {
          name: "v(in)",
          kind: "voltage",
          unit: "V",
          net: "in",
          component_id: null,
          values: [0, 5, 0, 5, 5, 0],
          imag: null,
        },
        {
          name: "i(R1)",
          kind: "current",
          unit: "A",
          net: null,
          component_id: "r1",
          values: [0.001, 0.005, 0.001, 0.005, 0.005, 0.001],
          imag: null,
        },
      ],
    };

    act(() => {
      editorState().clearProbes();
      editorState().setSimulation(adaptiveTran);
    });
    render(<PlotPanel />);
    await user.click(screen.getByRole("button", { name: "FFT" }));
    expect(screen.getByText(/repliement spectral/i)).toBeInTheDocument();

    // Add an impedance equation (in Ω) alongside V and A, then jump C1 using 500Ω (range 0..1 kΩ).
    const eqInput = screen.getByLabelText("Ajouter une équation de trace");
    await user.type(eqInput, "v(in) / i(R1){enter}");
    const c1Input = screen.getByLabelText("Position ou valeur pour C1");
    await user.clear(c1Input);
    await user.type(c1Input, "500Ω{enter}");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps uPlot instances alive when adding/removing equations or toggling FFT scale, and skips measurements when showReadout=false (#699)", async () => {
    const user = userEvent.setup();
    const measSpy = vi.spyOn(plotDataModule, "computeTraceMeasurements");

    const tranPlot = buildPlotData(rcResult)!;
    const { unmount: unmountTran } = render(
      <TranChart
        plotData={tranPlot}
        visibleNames={new Set(["v(in)", "v(out)"])}
        showReadout={false}
      />,
    );
    await waitFor(() => expect(mockInstances).toHaveLength(1));
    expect(measSpy).not.toHaveBeenCalled();
    unmountTran();
    mockInstances.length = 0;

    act(() => {
      editorState().setSimulation(rcResult);
    });
    render(<PlotPanel />);
    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const mainInstance = mockInstances[0]!;
    expect(mainInstance.destroy).not.toHaveBeenCalled();

    // Add a same-unit (V) equation: uPlot updates series/data in-place without recreation.
    const eqInput = screen.getByRole("combobox", { name: "Ajouter une équation de trace" });
    await user.type(eqInput, "v(in) - v(out){enter}");
    expect(mockInstances).toHaveLength(1);
    expect(mainInstance.destroy).not.toHaveBeenCalled();
    expect(mainInstance.addSeries).toHaveBeenCalled();

    // Remove the equation: deleted in-place without recreating uPlot.
    await user.click(screen.getByRole("button", { name: "Supprimer l'équation v(in) - v(out)" }));
    expect(mockInstances).toHaveLength(1);
    expect(mainInstance.destroy).not.toHaveBeenCalled();
    expect(mainInstance.delSeries).toHaveBeenCalled();

    // Open FFT, zoom X, then toggle Linear <-> dB: keeps the FFT uPlot instance and X zoom.
    await user.click(screen.getByRole("button", { name: "FFT" }));
    await waitFor(() => expect(mockInstances).toHaveLength(2));
    const fftInstance = mockInstances[1]!;
    const zoomedMin = 200;
    const zoomedMax = 1500;
    act(() => {
      fftInstance.setScale("x", { min: zoomedMin, max: zoomedMax });
    });

    const fftRegion = screen.getByRole("region", { name: "Spectre FFT" });
    await user.click(within(fftRegion).getByRole("button", { name: "dB" }));
    expect(mockInstances).toHaveLength(2);
    expect(fftInstance.destroy).not.toHaveBeenCalled();
    expect(fftInstance.scales.x!.min).toBe(zoomedMin);
    expect(fftInstance.scales.x!.max).toBe(zoomedMax);
  });

  it("clips numeric table cells, resets cursors across analysis domains, and redraws FFT on trace color change", async () => {
    const user = userEvent.setup();

    act(() => {
      editorState().setSimulation(rcResult);
    });
    const { unmount } = render(<PlotPanel />);
    const cursorTable = await screen.findByRole("table", { name: "Mesures des curseurs" });
    const firstNumericCell = within(cursorTable).getAllByRole("cell")[1]!;
    expect(firstNumericCell).toHaveStyle({ overflow: "hidden", textOverflow: "ellipsis" });

    // Move C1 to 1 ms (0.001), which still lies inside dcResult's [0, 10] V range.
    const c1Input = screen.getByLabelText("Position ou valeur pour C1");
    await user.clear(c1Input);
    await user.type(c1Input, "1ms{enter}");
    expect(within(cursorTable).getByText("1 ms")).toBeInTheDocument();

    // Switching from .tran to .dc resets C1/C2 to the .dc default positions (2 V / 8 V).
    act(() => {
      editorState().setSimulation(dcResult);
    });
    const dcCursorTable = await screen.findByRole("table", { name: "Mesures des curseurs" });
    expect(within(dcCursorTable).getAllByText("2 V").length).toBeGreaterThan(0);
    expect(within(dcCursorTable).queryByText("1 mV")).not.toBeInTheDocument();

    unmount();
    mockInstances.length = 0;

    // Re-rendering FftChart when only traceColor changes (e.g. removing another trace) triggers redraw().
    const vIn = rcResult.traces![0]!;
    const vOut = rcResult.traces![1]!;
    const twoTraces: SimulationResult = { ...rcResult, traces: [vIn, vOut] };
    const oneTrace: SimulationResult = { ...rcResult, traces: [vOut] };
    const { rerender } = render(
      <FftChart result={twoTraces} selectedTraceName={vOut.name} onSelectTrace={() => {}} />,
    );
    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const fftInstance = mockInstances[0]!;
    fftInstance.redraw.mockClear();

    rerender(<FftChart result={oneTrace} selectedTraceName={vOut.name} onSelectTrace={() => {}} />);
    expect(mockInstances).toHaveLength(1);
    expect(fftInstance.destroy).not.toHaveBeenCalled();
    expect(fftInstance.redraw).toHaveBeenCalled();
  });

  it("renders multi-step .ac results with step filters, toggles, and probes (#608)", async () => {
    const user = userEvent.setup();
    render(<PlotPanel />);

    act(() => {
      editorState().setSimulation(acStepResultJson as SimulationResult);
    });

    const stepBar = await screen.findByRole("group", { name: "Valeurs du balayage" });
    expect(within(stepBar).getByText("C1 :")).toBeInTheDocument();
    const pill100 = within(stepBar).getByRole("button", { name: "100 nF" });
    const pill330 = within(stepBar).getByRole("button", { name: "330 nF" });
    expect(pill100).toHaveAttribute("aria-pressed", "true");

    const legend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(legend).getByLabelText("v(out) (C1 = 100 nF)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out) (C1 = 330 nF)")).toBeChecked();

    // Hiding the 100 nF step collapses its legend chips and shows "Toutes".
    await user.click(pill100);
    expect(pill100).toHaveAttribute("aria-pressed", "false");
    expect(within(legend).queryByLabelText("v(out) (C1 = 100 nF)")).not.toBeInTheDocument();
    const showAll = within(stepBar).getByRole("button", { name: "Toutes" });

    // Restoring all steps brings 100 nF back.
    await user.click(showAll);
    expect(pill100).toHaveAttribute("aria-pressed", "true");
    expect(pill330).toHaveAttribute("aria-pressed", "true");
    expect(within(legend).getByLabelText("v(out) (C1 = 100 nF)")).toBeInTheDocument();

    // Probing v(out) keeps only v(out) checked across every step and unchecks v(in).
    act(() => {
      useEditorStore.setState({
        probes: [{ trace: "v(out)", kind: "voltage", at: { wire: "w1" } }],
      });
    });
    expect(within(legend).getByLabelText("v(out) (C1 = 100 nF)")).toBeChecked();
    expect(within(legend).getByLabelText("v(out) (C1 = 330 nF)")).toBeChecked();
    expect(within(legend).getByLabelText("v(in) (C1 = 100 nF)")).not.toBeChecked();
    expect(within(legend).queryByLabelText("i(R1) (C1 = 100 nF)")).not.toBeInTheDocument();
  });

  it("evaluates trace equations across .tran steps and exposes per-step FFT options (#608)", async () => {
    const user = userEvent.setup();
    render(<PlotPanel />);

    const stepTran: SimulationResult = {
      analysis: "tran",
      sweep: { target: "component", component_id: "r1", name: "R1", unit: "Ω" },
      axis: { name: "time", unit: "s", values: [0, 0.001, 0.002, 0.003] },
      traces: [
        { name: "v(in)", kind: "voltage", unit: "V", net: "in", values: [5, 5, 5, 5], imag: null },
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
              name: "v(in)",
              kind: "voltage",
              unit: "V",
              net: "in",
              values: [5, 5, 5, 5],
              imag: null,
            },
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
              name: "v(in)",
              kind: "voltage",
              unit: "V",
              net: "in",
              values: [5, 5, 5, 5],
              imag: null,
            },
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

    const eqInput = await screen.findByRole("combobox", { name: "Ajouter une équation de trace" });
    await user.type(eqInput, "v(in) - v(out){enter}");
    const legend = screen.getByRole("group", { name: "Traces affichées" });
    expect(within(legend).getByLabelText("v(in) - v(out) (R1 = 1 kΩ)")).toBeChecked();
    expect(within(legend).getByLabelText(/^v\(in\) - v\(out\) \(R1 = 2[.,]2 kΩ\)$/)).toBeChecked();

    await user.click(screen.getByRole("button", { name: "FFT" }));
    const fftRegion = screen.getByRole("region", { name: "Spectre FFT" });
    const traceSelect = within(fftRegion).getByLabelText("Trace FFT") as HTMLSelectElement;
    expect([...traceSelect.options].map((o) => o.value)).toEqual([
      "v(in) (R1 = 1 kΩ)",
      "v(in) (R1 = 2.2 kΩ)".replace(".", formatSIValueDot()),
      "v(out) (R1 = 1 kΩ)",
      "v(out) (R1 = 2.2 kΩ)".replace(".", formatSIValueDot()),
    ]);

    function formatSIValueDot() {
      return screen.queryAllByText(/2,2 kΩ/).length > 0 ? "," : ".";
    }
  });

  it("renders a temperature curve above a multi-column comparison table for stepped .op (#611)", async () => {
    render(<PlotPanel />);

    const tempOp: SimulationResult = {
      analysis: "op",
      sweep: { target: "temperature", component_id: null, name: "temp", unit: "°C" },
      axis: null,
      traces: [{ name: "v(d)", kind: "voltage", unit: "V", net: "d", values: [0.68], imag: null }],
      steps: [
        {
          value: 125,
          axis: null,
          traces: [
            { name: "v(d)", kind: "voltage", unit: "V", net: "d", values: [0.48], imag: null },
          ],
        },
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
      editorState().setSimulation(tempOp);
    });

    // Cursor inputs display the °C placeholder above the comparison table.
    expect(await screen.findAllByPlaceholderText("25°C ou 5V")).toHaveLength(2);
    expect(screen.queryByRole("group", { name: "Valeurs du balayage" })).not.toBeInTheDocument();

    const opTable = screen.getByRole("table", { name: "Point de fonctionnement" });
    expect(within(opTable).getByRole("columnheader", { name: "Grandeur" })).toBeInTheDocument();
    expect(within(opTable).getByRole("columnheader", { name: "Unité" })).toBeInTheDocument();
    expect(within(opTable).getByRole("columnheader", { name: "T = -40 °C" })).toBeInTheDocument();
    expect(within(opTable).getByRole("columnheader", { name: "T = 25 °C" })).toBeInTheDocument();
    expect(within(opTable).getByRole("columnheader", { name: "T = 125 °C" })).toBeInTheDocument();
  });

  it("isolates and restores legend traces cleanly while a sweep step is hidden (#723)", async () => {
    const user = userEvent.setup();
    render(<PlotPanel />);

    act(() => {
      editorState().setSimulation(acStepResultJson as SimulationResult);
    });

    const stepBar = await screen.findByRole("group", { name: "Valeurs du balayage" });
    const pill100 = within(stepBar).getByRole("button", { name: "100 nF" });
    await user.click(pill100);

    const legend = screen.getByRole("group", { name: "Traces affichées" });
    const vOut330 = within(legend).getByLabelText("v(out) (C1 = 330 nF)");
    const vIn330 = within(legend).getByLabelText("v(in) (C1 = 330 nF)");

    // Without probes: isolate v(out) (330 nF), restore, then show all steps again.
    await user.dblClick(vOut330);
    expect(vOut330).toBeChecked();
    expect(vIn330).not.toBeChecked();

    await user.dblClick(vOut330);
    expect(vOut330).toBeChecked();
    expect(vIn330).toBeChecked();

    await user.click(within(stepBar).getByRole("button", { name: "Toutes" }));
    expect(within(legend).getByLabelText("v(out) (C1 = 100 nF)")).toBeChecked();
    expect(within(legend).getByLabelText("v(in) (C1 = 100 nF)")).toBeChecked();

    // With active probes: hide 100 nF again, isolate v(out) (330 nF), then restore & show all.
    act(() => {
      useEditorStore.setState({
        probes: [
          { trace: "v(in)", kind: "voltage", at: { wire: "w0" } },
          { trace: "v(out)", kind: "voltage", at: { wire: "w1" } },
        ],
      });
    });
    await user.click(within(stepBar).getByRole("button", { name: "100 nF" }));
    const vOut330Probed = within(legend).getByLabelText("v(out) (C1 = 330 nF)");
    const vIn330Probed = within(legend).getByLabelText("v(in) (C1 = 330 nF)");
    expect(vOut330Probed).toBeChecked();
    expect(vIn330Probed).toBeChecked();

    await user.dblClick(vOut330Probed);
    expect(vOut330Probed).toBeChecked();
    expect(vIn330Probed).not.toBeChecked();

    await user.dblClick(vOut330Probed);
    expect(vOut330Probed).toBeChecked();
    expect(vIn330Probed).toBeChecked();

    await user.click(within(stepBar).getByRole("button", { name: "Toutes" }));
    expect(within(legend).getByLabelText("v(out) (C1 = 100 nF)")).toBeChecked();
    expect(within(legend).getByLabelText("v(in) (C1 = 100 nF)")).toBeChecked();
  });

  it("preserves per-step equation visibility toggles across re-simulations (#723)", async () => {
    const user = userEvent.setup();
    render(<PlotPanel />);

    const makeStepTran = (scale: number): SimulationResult => ({
      analysis: "tran",
      sweep: { target: "component", component_id: "r1", name: "R1", unit: "Ω" },
      axis: { name: "time", unit: "s", values: [0, 0.001, 0.002] },
      traces: [
        { name: "v(in)", kind: "voltage", unit: "V", net: "in", values: [5, 5, 5], imag: null },
        {
          name: "v(out)",
          kind: "voltage",
          unit: "V",
          net: "out",
          values: [0, 1 * scale, 2 * scale],
          imag: null,
        },
      ],
      steps: [
        {
          value: 1000,
          axis: { name: "time", unit: "s", values: [0, 0.001, 0.002] },
          traces: [
            { name: "v(in)", kind: "voltage", unit: "V", net: "in", values: [5, 5, 5], imag: null },
            {
              name: "v(out)",
              kind: "voltage",
              unit: "V",
              net: "out",
              values: [0, 1 * scale, 2 * scale],
              imag: null,
            },
          ],
        },
        {
          value: 2000,
          axis: { name: "time", unit: "s", values: [0, 0.001, 0.002] },
          traces: [
            { name: "v(in)", kind: "voltage", unit: "V", net: "in", values: [5, 5, 5], imag: null },
            {
              name: "v(out)",
              kind: "voltage",
              unit: "V",
              net: "out",
              values: [0, 0.5 * scale, 1 * scale],
              imag: null,
            },
          ],
        },
      ],
    });

    act(() => {
      editorState().setSimulation(makeStepTran(1));
    });

    const eqInput = await screen.findByRole("combobox", { name: "Ajouter une équation de trace" });
    await user.type(eqInput, "v(in) - v(out){enter}");

    const legend = screen.getByRole("group", { name: "Traces affichées" });
    const eq1k = within(legend).getByLabelText("v(in) - v(out) (R1 = 1 kΩ)");
    const eq2k = within(legend).getByLabelText("v(in) - v(out) (R1 = 2 kΩ)");
    expect(eq1k).toBeChecked();
    expect(eq2k).toBeChecked();

    await user.click(eq1k);
    expect(eq1k).not.toBeChecked();
    expect(eq2k).toBeChecked();

    act(() => {
      editorState().setSimulation(makeStepTran(1.5));
    });

    expect(within(legend).getByLabelText("v(in) - v(out) (R1 = 1 kΩ)")).not.toBeChecked();
    expect(within(legend).getByLabelText("v(in) - v(out) (R1 = 2 kΩ)")).toBeChecked();
  });

  it("switches .ac view between Bode, Retard de groupe, and Nyquist (#617)", async () => {
    const user = userEvent.setup();
    render(<PlotPanel />);

    act(() => {
      editorState().setSimulation(acResult);
    });

    const viewGroup = await screen.findByRole("group", { name: "Vue d'analyse fréquentielle" });
    const bodeBtn = within(viewGroup).getByRole("button", { name: "Bode" });
    const gdBtn = within(viewGroup).getByRole("button", { name: "Retard de groupe" });
    const nyqBtn = within(viewGroup).getByRole("button", { name: "Nyquist" });
    expect(bodeBtn).toHaveAttribute("aria-pressed", "true");

    // Switch to Group Delay: shows log-frequency TranChart with group delay cursor placeholder.
    await user.click(gdBtn);
    expect(gdBtn).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findAllByPlaceholderText("1kHz ou 100µs")).toHaveLength(2);

    // Switch to Nyquist: shows SVG complex-plane chart and zoom/reset controls.
    await user.click(nyqBtn);
    expect(nyqBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("img", { name: "Diagramme de Nyquist" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réinitialiser la vue" })).toBeInTheDocument();

    // Unchecking all visible traces shows the empty Nyquist prompt.
    const legend = screen.getByRole("group", { name: "Traces affichées" });
    await user.click(within(legend).getByLabelText("v(in)"));
    await user.click(within(legend).getByLabelText("v(out)"));
    expect(
      screen.getByText("Coche au moins une trace pour afficher le diagramme de Nyquist."),
    ).toBeInTheDocument();
  });

  it("supports Nyquist zoom/reset, critical point (-1, 0), hover readout, CSV export, and 1-point .ac guard (#617)", async () => {
    const user = userEvent.setup();
    URL.createObjectURL = vi.fn(() => "blob:nyquist-csv");
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    onTestFinished(() => clickSpy.mockRestore());

    const loopAc: SimulationResult = {
      analysis: "ac",
      axis: { name: "frequency", unit: "Hz", values: [10, 100, 1000] },
      traces: [
        {
          name: "v(out)",
          kind: "voltage",
          unit: "V",
          net: "out",
          values: [-1.5, -0.8, 0.2],
          imag: [-0.4, 0.3, 0.5],
        },
      ],
    };

    render(<PlotPanel />);
    act(() => {
      editorState().setSimulation(loopAc);
    });

    const viewGroup = await screen.findByRole("group", { name: "Vue d'analyse fréquentielle" });
    await user.click(within(viewGroup).getByRole("button", { name: "Nyquist" }));

    const svg = screen.getByRole("img", { name: "Diagramme de Nyquist" });
    // Critical point (-1, 0) is inside [-1.5, 0.2] x [-0.4, 0.5].
    expect(within(svg).getByLabelText("Point critique (−1, 0)")).toBeInTheDocument();

    // Mock bounding rect for hover & wheel zoom inside the plot area.
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 520,
      height: 300,
      right: 520,
      bottom: 300,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Hover in the left margin ignores out-of-plot coordinates.
    fireEvent.mouseMove(svg, { clientX: 5, clientY: 100 });
    expect(
      screen.getByText("Survole une courbe pour lire la fréquence et la valeur complexe."),
    ).toBeInTheDocument();

    // Hover near the first point (-1.5, -0.4) updates the readout.
    const poly = svg.querySelector("polyline")!;
    const [firstX, firstY] = poly.getAttribute("points")!.split(" ")[0]!.split(",").map(Number);
    fireEvent.mouseMove(svg, { clientX: firstX!, clientY: firstY! });
    expect(screen.getByText(/10 Hz/)).toBeInTheDocument();
    expect(screen.getByText(/Re =/)).toBeInTheDocument();

    // Zoom in, wheel zoom (both horizontal no-op and vertical), repeated zoom out stay finite, then reset.
    const polyBefore = poly.getAttribute("points");
    await user.click(screen.getByRole("button", { name: "Zoom +" }));
    expect(svg.querySelector("polyline")!.getAttribute("points")).not.toBe(polyBefore);

    const pointsAfterZoomIn = svg.querySelector("polyline")!.getAttribute("points");
    fireEvent.wheel(svg, { deltaY: 0, clientX: 250, clientY: 150 });
    expect(svg.querySelector("polyline")!.getAttribute("points")).toBe(pointsAfterZoomIn);

    fireEvent.wheel(svg, { deltaY: -120, clientX: 250, clientY: 150 });
    expect(svg.querySelector("polyline")!.getAttribute("points")).not.toBe(pointsAfterZoomIn);

    const zoomOutBtn = screen.getByRole("button", { name: "Zoom −" });
    for (let i = 0; i < 6; i++) {
      await user.click(zoomOutBtn);
    }
    expect(svg.querySelector("polyline")!.getAttribute("points")).not.toContain("NaN");

    await user.click(screen.getByRole("button", { name: "Réinitialiser la vue" }));
    expect(svg.querySelector("polyline")!.getAttribute("points")).toBe(polyBefore);

    // Export CSV downloads psice-nyquist.csv.
    await user.click(screen.getByRole("button", { name: "Exporter CSV" }));
    const downloads = clickSpy.mock.contexts.map((el) => (el as HTMLAnchorElement).download);
    expect(downloads).toContain("psice-nyquist.csv");

    // Single-point .ac disables Group delay cleanly.
    const singleAc: SimulationResult = {
      analysis: "ac",
      axis: { name: "frequency", unit: "Hz", values: [1000] },
      traces: [
        { name: "v(out)", kind: "voltage", unit: "V", net: "out", values: [0.5], imag: [-0.5] },
      ],
    };
    act(() => {
      editorState().setSimulation(singleAc);
    });
    expect(within(viewGroup).getByRole("button", { name: "Retard de groupe" })).toBeDisabled();
  });

  it("shows a Listen button in .tran, plays and stops via Web Audio, and hides it in .ac (#618)", async () => {
    const user = userEvent.setup();
    const start = vi.fn();
    const stop = vi.fn();
    const close = vi.fn().mockResolvedValue(undefined);
    const originalAudioContext = globalThis.AudioContext;
    onTestFinished(() => {
      globalThis.AudioContext = originalAudioContext;
    });

    class MockAudioContext {
      state = "running";
      destination = {};
      createBuffer(_ch: number, len: number) {
        return { getChannelData: () => new Float32Array(len) };
      }
      createBufferSource() {
        return {
          buffer: null,
          onended: null as (() => void) | null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start,
          stop,
        };
      }
      createGain() {
        return { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() };
      }
      close = close;
    }
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = MockAudioContext;

    render(<PlotPanel />);
    act(() => {
      editorState().setSimulation(rcResult);
    });

    const listenBtn = await screen.findByRole("button", { name: "Écouter" });
    expect(listenBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByLabelText("Trace à écouter")).toHaveValue("v(out)");

    await user.click(listenBtn);
    expect(start).toHaveBeenCalledTimes(1);
    const stopBtn = screen.getByRole("button", { name: "Arrêter" });
    expect(stopBtn).toHaveAttribute("aria-pressed", "true");

    await user.click(stopBtn);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Écouter" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    // Changing simulation while playing stops audio AND resets button back to "Écouter".
    await user.click(screen.getByRole("button", { name: "Écouter" }));
    expect(screen.getByRole("button", { name: "Arrêter" })).toHaveAttribute("aria-pressed", "true");
    const nextTranResult: SimulationResult = {
      ...rcResult,
      traces: (rcResult.traces ?? []).map((tr) => ({ ...tr, values: [...tr.values] })),
    };
    act(() => {
      editorState().setSimulation(nextTranResult);
    });
    expect(stop).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Écouter" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    // Silent DC trace displays silentHint without starting Web Audio playback.
    const startsBeforeDc = start.mock.calls.length;
    const dcTranResult: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.001, 0.002, 0.003] },
      traces: [
        {
          name: "v(out)",
          kind: "voltage",
          unit: "V",
          net: "out",
          values: [3.3, 3.3, 3.3, 3.3],
          imag: null,
        },
      ],
    };
    act(() => {
      editorState().setSimulation(dcTranResult);
    });
    await user.click(screen.getByRole("button", { name: "Écouter" }));
    expect(start).toHaveBeenCalledTimes(startsBeforeDc);
    expect(screen.getByRole("button", { name: "Écouter" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Signal continu (aucune composante audible).",
    );

    // Unavailable Web Audio displays errorUnsupported notice.
    (globalThis as unknown as { AudioContext?: unknown }).AudioContext = undefined;
    act(() => {
      editorState().setSimulation(rcResult);
    });
    await user.click(screen.getByRole("button", { name: "Écouter" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "L'API Web Audio n'est pas disponible dans cet environnement.",
    );

    // Hidden in .ac analysis.
    act(() => {
      editorState().setSimulation(acResult);
    });
    expect(screen.queryByRole("button", { name: "Écouter" })).not.toBeInTheDocument();
  });

  /** Captures the CSV saved through the anchor download fallback (no File System Access API). */
  const captureCsvDownloads = () => {
    const saved: Blob[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      saved.push(blob);
      return "blob:csv";
    });
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    onTestFinished(() => {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      clickSpy.mockRestore();
    });
    return { saved, clickSpy };
  };

  it("renders the .tf table with one value column, exports it to CSV, and shows the empty state", async () => {
    const user = userEvent.setup();
    const { saved, clickSpy } = captureCsvDownloads();
    render(<PlotPanel />);
    const tfResult = dividerTfResultJson as SimulationResult;
    act(() => {
      editorState().setSimulation(tfResult);
    });

    const table = screen.getByRole("table", { name: "Résultats de la fonction de transfert" });
    // Each value carries its unit (as in the .op table): no separate "Unité" column.
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((th) => th.textContent),
    ).toEqual(["Grandeur", "Valeur"]);
    expect(within(table).getByText("Gain (v(out) / V1)")).toHaveAttribute(
      "title",
      "Gain (v(out) / V1)",
    );
    expect(within(table).getByText(/^0[.,]5 V\/V$/)).toBeInTheDocument();
    expect(within(table).getByText("Résistance d'entrée (V1)")).toBeInTheDocument();
    expect(within(table).getByText("2 kΩ")).toBeInTheDocument();
    expect(within(table).getByText("Résistance de sortie (v(out))")).toBeInTheDocument();
    expect(within(table).getByText("500 Ω")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Exporter CSV" }));
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect((await saved[0]!.text()).replace(/^\uFEFF/, "").split("\n")).toEqual([
      "Grandeur,Valeur,Unité",
      "Gain (v(out) / V1),0.5,V/V",
      "Résistance d'entrée (V1),2000,Ω",
      "Résistance de sortie (v(out)),500,Ω",
    ]);

    act(() => {
      editorState().setSimulation({ ...tfResult, transfer: null });
    });
    expect(screen.getByText("Aucun résultat de fonction de transfert.")).toBeInTheDocument();
  });

  it("renders .noise spectral density legend, cursor table, integrated totals and CSV export", async () => {
    const user = userEvent.setup();
    const { saved } = captureCsvDownloads();
    render(<PlotPanel />);
    const noiseResult = dividerNoiseResultJson as SimulationResult;
    act(() => {
      editorState().setSimulation(noiseResult);
    });

    // Legend, cursor table and CSV exports all name the traces the same way.
    const legend = await screen.findByRole("group", { name: "Traces affichées" });
    const outBox = within(legend).getByLabelText(/Bruit en sortie \(v\(out\)\)/);
    const inBox = within(legend).getByLabelText(/Bruit ramené à l'entrée \(V1\)/);
    expect(outBox).toBeChecked();
    expect(inBox).toBeChecked();

    const cursors = screen.getByRole("table", { name: "Mesures des curseurs" });
    expect(within(cursors).getByText("Bruit en sortie (v(out))")).toBeInTheDocument();
    expect(within(cursors).getByText("Bruit ramené à l'entrée (V1)")).toBeInTheDocument();
    expect(within(cursors).getAllByText(/^2[.,]879 nV\/√Hz$/).length).toBe(2);
    await user.click(screen.getByRole("button", { name: "Masquer les curseurs" }));
    expect(screen.queryByRole("table", { name: "Mesures des curseurs" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Afficher les curseurs" }));
    expect(screen.getByRole("table", { name: "Mesures des curseurs" })).toBeInTheDocument();

    await user.click(outBox);
    expect(outBox).not.toBeChecked();
    expect(
      within(screen.getByRole("table", { name: "Mesures des curseurs" })).queryByText(
        "Bruit en sortie (v(out))",
      ),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Exporter CSV" }));
    const csvLines = (await saved[0]!.text()).replace(/^\uFEFF/, "").split("\n");
    expect(csvLines[0]).toBe("Fréquence (Hz),Bruit ramené à l'entrée (V1) (V/√Hz)");
    expect(csvLines).toHaveLength(10);

    // Value and unit share one cell (`910,341 nV eff.`): no separate unit column.
    const totals = screen.getByRole("table", { name: "Bruit total intégré" });
    expect(
      within(totals)
        .getAllByRole("columnheader")
        .map((th) => th.textContent),
    ).toEqual(["Grandeur", "Valeur"]);
    expect(within(totals).getByText("Bruit total en sortie (v(out))")).toHaveAttribute(
      "title",
      "Bruit total en sortie (v(out))",
    );
    expect(within(totals).getByText(/^910[.,]341 nV eff\.$/)).toBeInTheDocument();
    expect(within(totals).getByText("Bruit total ramené à l'entrée (V1)")).toBeInTheDocument();
    expect(within(totals).getByText(/^1[.,]821 µV eff\.$/)).toBeInTheDocument();

    // A missing total shows a dash; a current-source input gives its total in A.
    act(() => {
      editorState().setSimulation({
        ...noiseResult,
        noise: {
          ...noiseResult.noise!,
          output_total: null,
          input_total: 2e-12,
          input_unit: "A/√Hz",
          input_total_unit: "A",
        },
      });
    });
    const updatedTotals = screen.getByRole("table", { name: "Bruit total intégré" });
    expect(within(updatedTotals).getByText("—")).toBeInTheDocument();
    expect(within(updatedTotals).getByText("2 pA eff.")).toBeInTheDocument();
  });

  it("starts .noise densities on a logarithmic Y axis and switches to linear (#746)", async () => {
    const user = userEvent.setup();
    render(<PlotPanel />);
    const noiseResult = dividerNoiseResultJson as SimulationResult;
    // A zero density at C1's default sample (index 1 of 9) cannot be placed on a log axis.
    const outputSpectrum = [...noiseResult.noise!.output_spectrum];
    outputSpectrum[1] = 0;
    act(() => {
      editorState().setSimulation({
        ...noiseResult,
        noise: { ...noiseResult.noise!, output_spectrum: outputSpectrum },
      });
    });

    const scaleGroup = await screen.findByRole("group", { name: "Échelle de l'axe vertical" });
    const logButton = within(scaleGroup).getByRole("button", { name: "Y log" });
    const linearButton = within(scaleGroup).getByRole("button", { name: "Y linéaire" });
    expect(logButton).toHaveAttribute("aria-pressed", "true");
    expect(linearButton).toHaveAttribute("aria-pressed", "false");

    await waitFor(() => expect(mockInstances).toHaveLength(1));
    const logChart = mockInstances[0]!;
    const densityScale = logChart.opts.scales?.["V/√Hz"];
    expect(densityScale?.distr).toBe(3);
    expect(densityScale?.log).toBe(10);
    // Whole decades around the flat 2.88 and 5.76 nV/√Hz densities.
    expect(densityScale?.range?.(logChart, 2.8788944e-9, 5.7577888e-9, "V/√Hz")).toEqual([
      1e-9, 1e-8,
    ]);
    const densityAxis = logChart.opts.axes?.find((axis) => axis.scale === "V/√Hz");
    const splits = densityAxis?.splits?.(logChart, 1, 1e-9, 1e-8);
    expect(splits?.[0]).toBe(1e-9);
    expect(splits?.[splits.length - 1]).toBe(1e-8);
    expect(splits).toHaveLength(10);

    // uPlot gets a gap at the zero density; the cursor table keeps the real value.
    expect(logChart.data[1]?.[1]).toBeNull();
    expect(logChart.data[1]?.[0]).toBeCloseTo(2.8788944e-9, 15);
    const cursors = screen.getByRole("table", { name: "Mesures des curseurs" });
    const outputRow = within(cursors).getByText("Bruit en sortie (v(out))").closest("tr")!;
    expect(within(outputRow).getByText("0 V/√Hz")).toBeInTheDocument();

    // Back to a linear axis: uPlot is rebuilt without the log scale and keeps the zero.
    await user.click(linearButton);
    expect(linearButton).toHaveAttribute("aria-pressed", "true");
    expect(logButton).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(mockInstances).toHaveLength(2));
    expect(logChart.destroy).toHaveBeenCalled();
    const linearChart = mockInstances[1]!;
    expect(linearChart.opts.scales?.["V/√Hz"]?.distr).toBeUndefined();
    expect(linearChart.opts.axes?.find((axis) => axis.scale === "V/√Hz")?.splits).toBeUndefined();
    expect(linearChart.data[1]?.[1]).toBe(0);
  });

  it("displays signed supply labels (v+, v-, +15, -15) in the legend and evaluates V(v+) - V(v-) equations (#741)", async () => {
    const user = userEvent.setup();
    const signedTran: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.001, 0.002] },
      traces: [
        {
          name: "v(v+)",
          kind: "voltage",
          unit: "V",
          net: "v+",
          component_id: null,
          values: [15, 15, 15],
          imag: null,
        },
        {
          name: "v(v-)",
          kind: "voltage",
          unit: "V",
          net: "v-",
          component_id: null,
          values: [-15, -15, -15],
          imag: null,
        },
        {
          name: "v(v_p)",
          kind: "voltage",
          unit: "V",
          net: "v_p",
          component_id: null,
          values: [5, 5, 5],
          imag: null,
        },
        {
          name: "v(+15)",
          kind: "voltage",
          unit: "V",
          net: "+15",
          component_id: null,
          values: [15, 15, 15],
          imag: null,
        },
        {
          name: "v(-15)",
          kind: "voltage",
          unit: "V",
          net: "-15",
          component_id: null,
          values: [-15, -15, -15],
          imag: null,
        },
      ],
    };

    act(() => {
      editorState().setSimulation(signedTran);
    });
    render(<PlotPanel />);

    expect(screen.getByRole("checkbox", { name: "v(v+)" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "v(v-)" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "v(v_p)" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "v(+15)" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "v(-15)" })).toBeChecked();

    const eqInput = screen.getByLabelText("Ajouter une équation de trace");
    await user.type(eqInput, "V(v+) - V(v-){enter}");

    expect(screen.getByRole("checkbox", { name: "V(v+) - V(v-)" })).toBeChecked();
    const measurements = screen.getByRole("table", { name: "Mesures sur les courbes" });
    const diffRow = within(measurements).getByText("V(v+) - V(v-)").closest("tr")!;
    expect(within(diffRow).getAllByText("30 V").length).toBeGreaterThan(0);
  });
});
