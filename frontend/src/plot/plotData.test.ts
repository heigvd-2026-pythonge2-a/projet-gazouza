import { describe, expect, it } from "vitest";

import dcResultJson from "../../../shared/fixtures/loaded_divider_dc/result.json";
import acResultJson from "../../../shared/fixtures/lowpass_ac/result.json";
import rcTranResult from "../../../shared/fixtures/rc_tran/result.json";
import type { SimulationResult } from "../api/client";
import {
  activeProbeNames,
  addChartGroup,
  buildBodePlotData,
  buildPlotData,
  computeCursorReadout,
  computeVisibleTraceNames,
  computeZoomBounds,
  createInitialChartGroups,
  dbToLinear,
  linearToDb,
  moveTraceToChart,
  nearestIndex,
  reconcileChartGroups,
  removeChartGroup,
  slicePlotDataForGroup,
  splitChartGroups,
} from "./plotData";

const rcResult = rcTranResult as SimulationResult;
const acResult = acResultJson as SimulationResult;
const dcResult = dcResultJson as SimulationResult;

describe("buildPlotData", () => {
  it("builds aligned uPlot data from the rc_tran fixture", () => {
    const plot = buildPlotData(rcResult);
    expect(plot).not.toBeNull();
    expect(plot!.xLabel).toBe("Temps (s)");
    expect(plot!.xUnit).toBe("s");
    expect(plot!.xLog).toBe(false);
    expect(plot!.xMin).toBe(0);
    expect(plot!.xMax).toBeCloseTo(0.005, 6);
    expect(plot!.hasVoltage).toBe(true);
    expect(plot!.hasCurrent).toBe(true);
    expect(plot!.series.map((s) => s.name)).toEqual(["v(in)", "v(out)", "i(V1)", "i(R1)", "i(C1)"]);
    expect(plot!.data).toHaveLength(6);
    expect(plot!.data[0]).toHaveLength(plot!.xValues.length);
  });

  it("builds X-Y data from loaded_divider_dc with swept source on X axis", () => {
    const plot = buildPlotData(dcResult);
    expect(plot).not.toBeNull();
    expect(plot!.xLabel).toBe("V1 (V)");
    expect(plot!.xUnit).toBe("V");
    expect(plot!.xLog).toBe(false);
    expect(plot!.xMin).toBe(0);
    expect(plot!.xMax).toBe(10);
    expect(plot!.series.map((s) => s.name)).toContain("v(n2)");
  });

  it("normalizes descending .dc sweeps to ascending X for uPlot and cursors", () => {
    const descending: SimulationResult = {
      analysis: "dc",
      axis: { name: "V1", unit: "V", values: [10, 5, 0] },
      traces: [{ name: "v(out)", kind: "voltage", unit: "V", net: "out", values: [5, 2.5, 0] }],
    };
    const plot = buildPlotData(descending)!;
    expect(plot.xValues).toEqual([0, 5, 10]);
    expect(plot.data[1]).toEqual([0, 2.5, 5]);
    expect(plot.xMin).toBe(0);
    expect(plot.xMax).toBe(10);
  });

  it("returns null when axis or traces are missing", () => {
    expect(buildPlotData({ analysis: "op", axis: null, traces: [] })).toBeNull();
    expect(
      buildPlotData({
        analysis: "tran",
        axis: { name: "time", unit: "s", values: [] },
        traces: [],
      }),
    ).toBeNull();
  });
});

describe("buildBodePlotData", () => {
  it("computes gain (dB) and phase (°) on lowpass_ac with -3 dB and -45° near 1 kHz", () => {
    const bode = buildBodePlotData(acResult);
    expect(bode).not.toBeNull();
    expect(bode!.gain.xLog).toBe(true);
    expect(bode!.phase.xLog).toBe(true);
    expect(bode!.gain.leftAxis).toEqual({ scale: "dB", label: "Gain (dB)" });
    expect(bode!.phase.leftAxis).toEqual({ scale: "°", label: "Phase (°)" });

    const fcIdx = nearestIndex(bode!.gain.xValues, 1000, true);
    expect(bode!.gain.xValues[fcIdx]).toBeCloseTo(1000, 3);

    const visible = new Set(["v(out)"]);
    const gainReadout = computeCursorReadout(bode!.gain, fcIdx, fcIdx, visible);
    const phaseReadout = computeCursorReadout(bode!.phase, fcIdx, fcIdx, visible);

    expect(gainReadout.traces[0]!.v1).toBeCloseTo(-3.01, 1);
    expect(phaseReadout.traces[0]!.v1).toBeCloseTo(-45, 1);
  });

  it("unwraps phase smoothly across -180°/+180°", () => {
    const acWrap: SimulationResult = {
      analysis: "ac",
      axis: { name: "frequency", unit: "Hz", values: [10, 100, 1000] },
      traces: [
        {
          name: "v(out)",
          kind: "voltage",
          unit: "V",
          net: "out",
          // Angles: -170° -> +170° (wrapped) should unwrap to -190°, then +150° -> -210°.
          values: [
            Math.cos((-170 * Math.PI) / 180),
            Math.cos((170 * Math.PI) / 180),
            Math.cos((150 * Math.PI) / 180),
          ],
          imag: [
            Math.sin((-170 * Math.PI) / 180),
            Math.sin((170 * Math.PI) / 180),
            Math.sin((150 * Math.PI) / 180),
          ],
        },
      ],
    };
    const bode = buildBodePlotData(acWrap)!;
    const phases = bode.phase.data[1] as number[];
    expect(phases[0]).toBeCloseTo(-170, 5);
    expect(phases[1]).toBeCloseTo(-190, 5);
    expect(phases[2]).toBeCloseTo(-210, 5);
  });

  it("converts between dB and linear gain and builds linear Bode data (#340)", () => {
    expect(dbToLinear(0)).toBeCloseTo(1, 8);
    expect(dbToLinear(20)).toBeCloseTo(10, 8);
    expect(dbToLinear(-20)).toBeCloseTo(0.1, 8);
    expect(linearToDb(1)).toBeCloseTo(0, 8);
    expect(linearToDb(10)).toBeCloseTo(20, 8);
    expect(linearToDb(0)).toBeNull();
    expect(linearToDb(-1)).toBeNull();

    const linearBode = buildBodePlotData(acResult, "linear")!;
    expect(linearBode.gain.leftAxis).toEqual({ scale: "V/V", label: "Gain (V/V)" });
    expect(linearBode.gain.series[0]!.unit).toBe("V/V");

    const fcIdx = nearestIndex(linearBode.gain.xValues, 1000, true);
    const readout = computeCursorReadout(linearBode.gain, fcIdx, fcIdx, new Set(["v(out)"]));
    expect(readout.traces[0]!.v1).toBeCloseTo(Math.SQRT1_2, 2);
    expect(readout.traces[0]!.unit).toBe("V/V");
  });
});

describe("nearestIndex", () => {
  it("finds the closest sample index using binary search in linear and log space", () => {
    const xs = [0, 0.001, 0.002, 0.005];
    expect(nearestIndex(xs, -1)).toBe(0);
    expect(nearestIndex(xs, 0.0004)).toBe(0);
    expect(nearestIndex(xs, 0.0006)).toBe(1);
    expect(nearestIndex(xs, 0.0034)).toBe(2);
    expect(nearestIndex(xs, 0.0036)).toBe(3);
    expect(nearestIndex(xs, 1)).toBe(3);

    // Geometric midpoint of 10 and 1000 is 100; 90 Hz is closer to 100 in log10 space than linear.
    const freqs = [10, 100, 1000];
    expect(nearestIndex(freqs, 90, true)).toBe(1);
  });
});

describe("computeCursorReadout", () => {
  it("computes cursor values and deltas for visible traces on rc_tran", () => {
    const plot = buildPlotData(rcResult)!;
    const i1 = nearestIndex(plot.xValues, 0.001);
    const i2 = nearestIndex(plot.xValues, 0.005);
    const visible = new Set(["v(in)", "v(out)"]);

    const readout = computeCursorReadout(plot, i1, i2, visible);
    expect(readout.x1).toBeCloseTo(0.001, 4);
    expect(readout.x2).toBeCloseTo(0.005, 4);
    expect(readout.dx).toBeCloseTo(0.004, 4);
    expect(readout.freqHz).toBeCloseTo(250, 0);
    expect(readout.traces.map((t) => t.name)).toEqual(["v(in)", "v(out)"]);

    const vOut = readout.traces.find((t) => t.name === "v(out)")!;
    expect(vOut.v1).toBeGreaterThan(3);
    expect(vOut.v2).toBeGreaterThan(4.9);
    expect(vOut.delta).toBeCloseTo(vOut.v2! - vOut.v1!, 8);
  });
});

describe("computeZoomBounds", () => {
  it("zooms in around the anchor in both linear and log space", () => {
    const zoomedIn = computeZoomBounds(0, 10, 0, 10, 2, 0.5);
    expect(zoomedIn.min).toBeCloseTo(1, 6);
    expect(zoomedIn.max).toBeCloseTo(6, 6);

    const zoomedOut = computeZoomBounds(1, 6, 0, 10, 5, 4);
    expect(zoomedOut.min).toBe(0);
    expect(zoomedOut.max).toBe(10);

    // Log zoom centered on geometric midpoint 1000 over [10, 100000] halves decade span [1, 5] -> [2, 4].
    const logZoom = computeZoomBounds(10, 100_000, 10, 100_000, 1000, 0.5, true);
    expect(logZoom.min).toBeCloseTo(100, 4);
    expect(logZoom.max).toBeCloseTo(10_000, 4);
  });
});

describe("probe trace visibility helpers (#105)", () => {
  it("filters probed names to existing series and derives visible traces", () => {
    const plot = buildPlotData(rcResult)!;
    const active = activeProbeNames(plot.series, ["v(out)", "i(R1)", "missing"]);
    expect([...active]).toEqual(["v(out)", "i(R1)"]);
    expect([...activeProbeNames(plot.series, [])]).toEqual([]);

    // No probes: .tran shows all traces, .ac hides currents.
    expect([...computeVisibleTraceNames(plot.series, new Set(), false)]).toEqual([
      "v(in)",
      "v(out)",
      "i(V1)",
      "i(R1)",
      "i(C1)",
    ]);
    expect([...computeVisibleTraceNames(plot.series, new Set(), true)]).toEqual([
      "v(in)",
      "v(out)",
    ]);

    // Active probes filter to probed traces even in Bode (.ac) mode for currents.
    const probedBode = new Set(["i(R1)"]);
    expect([...computeVisibleTraceNames(plot.series, probedBode, true)]).toEqual(["i(R1)"]);

    // Manual legend toggles flip traces symmetrically on top of active probes.
    const withToggle = computeVisibleTraceNames(
      plot.series,
      active,
      false,
      new Set(["i(R1)", "v(in)"]),
    );
    expect([...withToggle]).toEqual(["v(in)", "v(out)"]);
  });
});
describe("multi-chart group helpers (#420)", () => {
  it("creates, adds, moves, removes, and reconciles chart groups cleanly", () => {
    const plot = buildPlotData(rcResult)!;
    const initial = createInitialChartGroups(plot.series);
    expect(initial).toEqual([
      { id: 1, traceNames: ["v(in)", "v(out)", "i(V1)", "i(R1)", "i(C1)"] },
    ]);

    const withSecond = addChartGroup(initial);
    expect(withSecond).toHaveLength(2);
    expect(withSecond[1]).toEqual({ id: 2, traceNames: [] });

    const moved = moveTraceToChart(withSecond, "i(R1)", 2);
    expect(moved[0]!.traceNames).toEqual(["v(in)", "v(out)", "i(V1)", "i(C1)"]);
    expect(moved[1]!.traceNames).toEqual(["i(R1)"]);

    // Idempotent when moving to the same chart or unknown target.
    expect(moveTraceToChart(moved, "i(R1)", 2)[1]!.traceNames).toEqual(["i(R1)"]);
    expect(moveTraceToChart(moved, "i(R1)", 999)).toEqual(moved);

    // Adding a third chart after removing chart 2 produces a fresh unique id.
    const withThird = addChartGroup(moved);
    expect(withThird.map((g) => g.id)).toEqual([1, 2, 3]);
    const afterRemove2 = removeChartGroup(withThird, 2);
    expect(afterRemove2.map((g) => g.id)).toEqual([1, 3]);
    expect(afterRemove2[0]!.traceNames).toContain("i(R1)");
    expect(addChartGroup(afterRemove2).map((g) => g.id)).toEqual([1, 3, 4]);

    // Never removes the last remaining chart.
    expect(removeChartGroup(initial, 1)).toEqual(initial);

    // Reconcile drops vanished traces, deduplicates, adds new traces to Chart 1, preserves empty secondary chart.
    const subsetSeries = [
      ...plot.series.filter((s) => s.name !== "i(C1)"),
      { ...plot.series[0]!, name: "v(new)", seriesIndex: 99 },
    ];
    const dirtyGroups = [
      { id: 1, traceNames: ["v(in)", "i(C1)"] },
      { id: 2, traceNames: ["v(in)", "i(R1)"] },
      { id: 3, traceNames: [] },
    ];
    const reconciled = reconcileChartGroups(dirtyGroups, subsetSeries);
    expect(reconciled).toEqual([
      { id: 1, traceNames: ["v(in)", "v(out)", "i(V1)", "v(new)"] },
      { id: 2, traceNames: ["i(R1)"] },
      { id: 3, traceNames: [] },
    ]);
    expect(reconcileChartGroups([], plot.series)).toEqual(initial);
  });

  it("splits mixed V/A series into two charts and single-unit series into one chart per trace", () => {
    const tranPlot = buildPlotData(rcResult)!;
    expect(splitChartGroups(tranPlot.series)).toEqual([
      { id: 1, traceNames: ["v(in)", "v(out)"] },
      { id: 2, traceNames: ["i(V1)", "i(R1)", "i(C1)"] },
    ]);

    const voltageOnly = tranPlot.series.filter((s) => s.unit === "V");
    expect(splitChartGroups(voltageOnly)).toEqual([
      { id: 1, traceNames: ["v(in)"] },
      { id: 2, traceNames: ["v(out)"] },
    ]);

    expect(splitChartGroups([voltageOnly[0]!])).toEqual([{ id: 1, traceNames: ["v(in)"] }]);
  });

  it("slices TranPlotData per group while preserving colors, axis metadata, and aligned data", () => {
    const plot = buildPlotData(rcResult)!;
    expect(slicePlotDataForGroup(plot, [])).toBeNull();
    expect(slicePlotDataForGroup(plot, ["nonexistent"])).toBeNull();
    expect(
      slicePlotDataForGroup(
        plot,
        plot.series.map((s) => s.name),
      ),
    ).toBe(plot);

    const currentSlice = slicePlotDataForGroup(plot, ["i(R1)"])!;
    expect(currentSlice.leftAxis).toBeNull();
    expect(currentSlice.rightAxis).toEqual({ scale: "A", label: "Courant (A)" });
    expect(currentSlice.hasVoltage).toBe(false);
    expect(currentSlice.hasCurrent).toBe(true);
    expect(currentSlice.series).toEqual([
      {
        ...plot.series.find((s) => s.name === "i(R1)")!,
        seriesIndex: 1,
      },
    ]);
    expect(currentSlice.data).toHaveLength(2);
    expect(currentSlice.data[1]).toBe(plot.data[4]);

    const voltageSlice = slicePlotDataForGroup(plot, ["v(out)"])!;
    expect(voltageSlice.leftAxis).toEqual({ scale: "V", label: "Tension (V)" });
    expect(voltageSlice.rightAxis).toBeNull();
    expect(voltageSlice.series[0]!.seriesIndex).toBe(1);
    expect(voltageSlice.series[0]!.color).toBe(plot.series[1]!.color);
  });
});
