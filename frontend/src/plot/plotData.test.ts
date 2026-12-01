import { describe, expect, it } from "vitest";

import dividerOpResult from "../../../shared/fixtures/divider_op/result.json";
import dcResultJson from "../../../shared/fixtures/loaded_divider_dc/result.json";
import acResultJson from "../../../shared/fixtures/lowpass_ac/result.json";
import rcTranResult from "../../../shared/fixtures/rc_tran/result.json";
import type { SimulationResult } from "../api/client";
import {
  activeProbeNames,
  addChartGroup,
  buildBodeCsv,
  buildBodePlotData,
  buildOpCsv,
  buildPlotCsv,
  buildPlotData,
  computeCursorReadout,
  computeTraceMeasurements,
  computeVisibleTraceNames,
  computeZoomBounds,
  createInitialChartGroups,
  dbToLinear,
  defaultVisibleTraceNames,
  linearToDb,
  moveTraceToChart,
  nearestIndex,
  pruneTraceChoices,
  reconcileChartGroups,
  removeChartGroup,
  slicePlotDataForGroup,
  splitChartGroups,
} from "./plotData";

const opResult = dividerOpResult as SimulationResult;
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

describe("probe and default trace visibility helpers (#105, #330)", () => {
  it("filters probed names to existing series and derives visible traces", () => {
    const plot = buildPlotData(rcResult)!;
    const active = activeProbeNames(plot.series, ["v(out)", "i(R1)", "missing"]);
    expect([...active]).toEqual(["v(out)", "i(R1)"]);
    expect([...activeProbeNames(plot.series, [])]).toEqual([]);

    // No probes: rc_tran hides currents by default and shows labeled voltages v(in), v(out).
    expect([...computeVisibleTraceNames(plot.series, new Set())]).toEqual(["v(in)", "v(out)"]);

    // Active probes filter to probed traces even for currents.
    const probedCurrent = new Set(["i(R1)"]);
    expect([...computeVisibleTraceNames(plot.series, probedCurrent)]).toEqual(["i(R1)"]);

    // Manual legend toggles flip traces symmetrically on top of active probes.
    const withToggle = computeVisibleTraceNames(plot.series, active, {
      probeToggles: new Set(["i(R1)", "v(in)"]),
    });
    expect([...withToggle]).toEqual(["v(in)", "v(out)"]);
  });

  it("picks labeled voltages or caps unnamed voltages at 3 and preserves valid user choices (#330)", () => {
    const plot = buildPlotData({
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 1] },
      traces: [
        {
          name: "v(n1)",
          kind: "voltage",
          unit: "V",
          net: "n1",
          component_id: null,
          values: [1, 1],
          imag: null,
        },
        {
          name: "v(n2)",
          kind: "voltage",
          unit: "V",
          net: "n2",
          component_id: null,
          values: [2, 2],
          imag: null,
        },
        {
          name: "v(n3)",
          kind: "voltage",
          unit: "V",
          net: "n3",
          component_id: null,
          values: [3, 3],
          imag: null,
        },
        {
          name: "v(n4)",
          kind: "voltage",
          unit: "V",
          net: "n4",
          component_id: null,
          values: [4, 4],
          imag: null,
        },
        {
          name: "i(R1)",
          kind: "current",
          unit: "A",
          net: null,
          component_id: "c1",
          values: [0.1, 0.1],
          imag: null,
        },
      ],
    })!;

    // Unnamed circuit: first 3 voltages only, currents hidden.
    expect([...defaultVisibleTraceNames(plot.series)]).toEqual(["v(n1)", "v(n2)", "v(n3)"]);

    // When explicit labels exist (even on a node named n4), only labeled voltages are picked.
    expect([...defaultVisibleTraceNames(plot.series, new Set(["v(n4)"]))]).toEqual(["v(n4)"]);

    // User overrides apply on top of defaults and disappeared traces are pruned cleanly.
    const choices = pruneTraceChoices(
      new Map([
        ["v(n1)", false],
        ["i(R1)", true],
        ["v(removed)", true],
      ]),
      new Set(plot.series.map((s) => s.name)),
    );
    expect([...choices.keys()]).toEqual(["v(n1)", "i(R1)"]);
    expect([...computeVisibleTraceNames(plot.series, new Set(), { userChoices: choices })]).toEqual(
      ["v(n2)", "v(n3)", "i(R1)"],
    );
  });
});

describe("computeTraceMeasurements (#111)", () => {
  it("computes peak, peak-to-peak, trapezoidal mean, and ~2.2 RC rise time on rc_tran", () => {
    const plot = buildPlotData(rcResult)!;
    const measurements = computeTraceMeasurements(plot, new Set(["v(in)", "v(out)"]));
    expect(measurements.map((m) => m.name)).toEqual(["v(in)", "v(out)"]);

    const vOut = measurements.find((m) => m.name === "v(out)")!;
    expect(vOut.min).toBeCloseTo(0, 6);
    expect(vOut.max).toBeCloseTo(4.966, 2);
    expect(vOut.peak).toBeCloseTo(4.966, 2);
    expect(vOut.peakToPeak).toBeCloseTo(4.966, 2);
    expect(vOut.mean).toBeCloseTo(4.007, 2);
    // 10% -> 90% of step response up to 5*tau gives ~2.14 ms (~2.2 * RC = 2.2 ms).
    expect(vOut.riseTime).toBeGreaterThan(0.0021);
    expect(vOut.riseTime).toBeLessThan(0.00225);

    const vIn = measurements.find((m) => m.name === "v(in)")!;
    expect(vIn.riseTime).toBeCloseTo(8e-10, 12);
  });

  it("weights the mean by step width, handles bipolar swings, cursor sub-ranges, and non-time axes", () => {
    const plot = buildPlotData({
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.001, 0.002, 1] },
      traces: [
        {
          name: "v(step)",
          kind: "voltage",
          unit: "V",
          net: "step",
          component_id: null,
          values: [0, 0, 10, 10],
          imag: null,
        },
        {
          name: "v(ac)",
          kind: "voltage",
          unit: "V",
          net: "ac",
          component_id: null,
          values: [-5, 5, -5, 5],
          imag: null,
        },
      ],
    })!;

    const all = computeTraceMeasurements(plot, new Set(["v(step)", "v(ac)"]));
    const step = all[0]!;
    expect(step.mean).toBeGreaterThan(9.98);
    expect(step.riseTime).toBeCloseTo(0.0008, 6);

    const ac = all[1]!;
    expect(ac.peak).toBe(5);
    expect(ac.peakToPeak).toBe(10);

    // Restricting to [startIndex: 2, endIndex: 3] measures only the plateau [10, 10].
    const sub = computeTraceMeasurements(plot, new Set(["v(step)"]), {
      startIndex: 3,
      endIndex: 2,
    });
    expect(sub[0]!.min).toBe(10);
    expect(sub[0]!.mean).toBe(10);
    expect(sub[0]!.riseTime).toBeNull();

    // DC sweep omits riseTime since xUnit !== "s".
    const dcPlot = buildPlotData(dcResult)!;
    const dcMeas = computeTraceMeasurements(dcPlot, new Set(["v(n2)"]));
    expect(dcMeas[0]!.riseTime).toBeNull();
    expect(dcMeas[0]!.max).toBeCloseTo(3.333, 2);
  });
});

describe("CSV export builders (#113)", () => {
  it("exports only visible .tran traces with axis and unit headers", () => {
    const plot = buildPlotData(rcResult)!;
    expect(buildPlotCsv(plot, new Set())).toBeNull();

    const csv = buildPlotCsv(plot, new Set(["v(in)", "v(out)"]))!;
    const lines = csv.split("\n");
    expect(lines[0]).toBe("Temps (s),v(in) (V),v(out) (V)");
    expect(lines).toHaveLength(plot.xValues.length + 1);
    expect(lines[1]).toMatch(/^0,/);
  });

  it("exports Bode .ac Gain and Phase columns with expected values near 1 kHz", () => {
    const bode = buildBodePlotData(acResult)!;
    expect(buildBodeCsv(bode, new Set())).toBeNull();

    const csv = buildBodeCsv(bode, new Set(["v(out)"]))!;
    const lines = csv.split("\n");
    expect(lines[0]).toBe("Fréquence (Hz),v(out) Gain (dB),v(out) Phase (°)");
    expect(lines).toHaveLength(bode.gain.xValues.length + 1);

    const fcIdx = nearestIndex(bode.gain.xValues, 1000, true);
    const [freqStr, gainStr, phaseStr] = lines[fcIdx + 1]!.split(",");
    expect(Number(freqStr)).toBeCloseTo(1000, 1);
    expect(Number(gainStr)).toBeCloseTo(-3.01, 1);
    expect(Number(phaseStr)).toBeCloseTo(-45, 1);
  });

  it("pairs Bode phase columns by trace name regardless of series order", () => {
    const bode = buildBodePlotData(acResult)!;
    const reordered = {
      ...bode,
      phase: { ...bode.phase, series: [...bode.phase.series].reverse() },
    };
    const csv = buildBodeCsv(reordered, new Set(["v(out)"]))!;
    const lines = csv.split("\n");
    expect(lines[0]).toBe("Fréquence (Hz),v(out) Gain (dB),v(out) Phase (°)");

    const fcIdx = nearestIndex(bode.gain.xValues, 1000, true);
    const [, gainStr, phaseStr] = lines[fcIdx + 1]!.split(",");
    expect(Number(gainStr)).toBeCloseTo(-3.01, 1);
    expect(Number(phaseStr)).toBeCloseTo(-45, 1);
  });

  it("exports .op results as Grandeur,Valeur,Unité CSV", () => {
    expect(buildOpCsv({ analysis: "op", axis: null, traces: [] })).toBeNull();

    const opCsv = buildOpCsv(opResult)!;
    expect(opCsv.split("\n")[0]).toBe("Grandeur,Valeur,Unité");
    expect(opCsv).toContain("v(in),10,V");
    expect(opCsv).toContain("v(out),5,V");
  });

  it("escapes commas and double quotes according to RFC 4180", () => {
    const quoted = buildOpCsv({
      analysis: "op",
      axis: null,
      traces: [
        {
          name: 'v("a,b")',
          kind: "voltage",
          unit: "V",
          net: "a",
          component_id: null,
          values: [3],
          imag: null,
        },
      ],
    })!;
    expect(quoted).toContain('"v(""a,b"")",3,V');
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
