import type uPlot from "uplot";
import { describe, expect, it } from "vitest";

import dividerOpResult from "../../../shared/fixtures/divider_op/result.json";
import dividerNoiseResultJson from "../../../shared/fixtures/divider_op/result_noise.json";
import dividerTfResultJson from "../../../shared/fixtures/divider_op/result_tf.json";
import dcResultJson from "../../../shared/fixtures/loaded_divider_dc/result.json";
import acResultJson from "../../../shared/fixtures/lowpass_ac/result.json";
import acStepResultJson from "../../../shared/fixtures/lowpass_ac/result_step.json";
import rcTranResult from "../../../shared/fixtures/rc_tran/result.json";
import type { SimulationResult } from "../api/client";
import type { Probe } from "../store";
import {
  MAX_ALIGNED_VALUES,
  TRACE_COLORS,
  activeProbeNames,
  addChartGroup,
  alignStepAxes,
  axisLabelForUnit,
  buildBodeCsv,
  buildBodePlotData,
  buildFftTraceOptions,
  buildGroupDelayPlotData,
  buildNoiseCsv,
  buildNoisePlotData,
  buildNyquistCsv,
  buildNyquistData,
  buildOpCsv,
  buildPlotCsv,
  buildPlotData,
  buildRawCsv,
  buildStepLabels,
  buildSteppedOpPlotData,
  buildTfCsv,
  colorForTrace,
  computeAxisDataBounds,
  computeBodeMeasurements,
  computeCrossCursorReadout,
  computeCursorReadout,
  computeDefaultHorizontalPositions,
  computeDefaultVerticalPositions,
  computeGroupDelay,
  computeHorizontalCursorReadout,
  computeLogAxisSplits,
  computeLogXRange,
  computeLogYRange,
  computeNyquistBounds,
  computeTraceMeasurements,
  computeVisibleTraceNames,
  computeZoomBounds,
  createInitialChartGroups,
  dbToLinear,
  defaultVisibleTraceNames,
  findCrossing,
  formatSlope,
  formatStepLabel,
  formatStepSeriesName,
  formatStepValue,
  hitTestCursors,
  hoverCursorForHit,
  interpolateAt,
  interpolateDrawnAt,
  isNoiseDensityUnit,
  isSteppedResult,
  layoutTopCursorBadges,
  linearToDb,
  maskNonPositiveY,
  moveTraceToChart,
  nearestIndex,
  parseCursorInput,
  pixelToValue,
  pruneTraceChoices,
  reconcileChartGroups,
  removeChartGroup,
  resampleSeriesToAxis,
  seriesSamples,
  resolveCursorJump,
  resolveCursorYAxis,
  selectLegendTraceNames,
  seriesHasGraduatedAxis,
  slicePlotDataForGroup,
  sortSteppedEntries,
  splitChartGroups,
  toggleIsolateTrace,
  ungraduatedSeries,
  valueToPixel,
  visibleYAxes,
  wheelZoomFactor,
  withDerivedProbes,
  type CursorInputContext,
  type CursorTargetSeries,
  type TranPlotData,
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

  it("reuses ascending equal-length axis and trace arrays without copying", () => {
    const plot = buildPlotData(rcResult)!;
    expect(plot.xValues).toBe(rcResult.axis!.values);
    expect(plot.data[0]).toBe(rcResult.axis!.values);
    expect(plot.data[1]).toBe(rcResult.traces![0]!.values);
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
    const fcX = bode!.gain.xValues[fcIdx]!;
    const gainReadout = computeCursorReadout(bode!.gain, fcX, fcX, visible);
    const phaseReadout = computeCursorReadout(bode!.phase, fcX, fcX, visible);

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
    const fcX = linearBode.gain.xValues[fcIdx]!;
    const readout = computeCursorReadout(linearBode.gain, fcX, fcX, new Set(["v(out)", "i(R1)"]));
    expect(readout.traces[0]!.v1).toBeCloseTo(Math.SQRT1_2, 2);
    expect(readout.traces[0]!.unit).toBe("V/V");
    const iR1Series = linearBode.gain.series.find((s) => s.name === "i(R1)")!;
    expect(iR1Series.unit).toBe("A");
    expect(linearBode.gain.rightAxis).toEqual({ scale: "A", label: "Courant (A)" });
    expect(readout.traces.find((tr) => tr.name === "i(R1)")!.unit).toBe("A");
  });

  it("keeps missing imag samples null and avoids +-360 phase jumps on near-zero rounding noise (#699)", () => {
    const missingImag = buildBodePlotData({
      analysis: "ac",
      axis: { name: "frequency", unit: "Hz", values: [10, 100] },
      traces: [
        {
          name: "v(out)",
          kind: "voltage",
          unit: "V",
          net: "out",
          component_id: null,
          values: [1, 0.5],
          imag: null,
        },
      ],
    })!;
    expect(missingImag.gain.data[1]).toEqual([null, null]);
    expect(missingImag.phase.data[1]).toEqual([null, null]);

    const acZeroNoise: SimulationResult = {
      analysis: "ac",
      axis: { name: "frequency", unit: "Hz", values: [10, 100, 1000] },
      traces: [
        {
          name: "v(notch)",
          kind: "voltage",
          unit: "V",
          net: "notch",
          component_id: null,
          // Near-zero rounding noise flips angle by ~180 deg at 100 Hz; must not offset 1 kHz by 360 deg.
          values: [1, -1e-17, 1],
          imag: [0, 1e-17, -0.001],
        },
      ],
    };
    const bode = buildBodePlotData(acZeroNoise)!;
    const phases = bode.phase.data[1] as (number | null)[];
    expect(phases[0]).toBeCloseTo(0, 6);
    expect(phases[1]).toBeNull();
    expect(phases[2]).toBeCloseTo(-0.0573, 3);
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

    const readout = computeCursorReadout(plot, plot.xValues[i1]!, plot.xValues[i2]!, visible);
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

describe("wheelZoomFactor (#579)", () => {
  it("matches classic 0.8 / 1.25 factors for discrete mouse wheel ticks", () => {
    expect(wheelZoomFactor(-100, 0, false)).toBeCloseTo(0.8, 6);
    expect(wheelZoomFactor(100, 0, false)).toBeCloseTo(1.25, 6);

    // Line-mode mouse wheel (DOM_DELTA_LINE = 1, typically ±3 lines per notch).
    const lineIn = wheelZoomFactor(-3, 1, false);
    const lineOut = wheelZoomFactor(3, 1, false);
    expect(lineIn).toBeLessThan(1);
    expect(lineOut).toBeGreaterThan(1);
    expect(lineIn * lineOut).toBeCloseTo(1, 6);
    expect(lineIn).toBeCloseTo(0.8, 1);
  });

  it("scales smoothly for trackpad pinch-to-zoom (ctrlKey: true) with small deltas", () => {
    const pinchIn = wheelZoomFactor(-4, 0, true);
    const pinchOut = wheelZoomFactor(4, 0, true);
    expect(pinchIn).toBeLessThan(1);
    expect(pinchIn).toBeGreaterThan(0.9);
    expect(pinchOut).toBeGreaterThan(1);
    expect(pinchIn * pinchOut).toBeCloseTo(1, 6);
    // Pinch zoom is more responsive per pixel than regular scroll.
    expect(pinchIn).toBeLessThan(wheelZoomFactor(-4, 0, false));
  });

  it("scales smoothly for trackpad two-finger vertical scroll with fractional deltas", () => {
    const scrollIn = wheelZoomFactor(-3.5, 0, false);
    const scrollOut = wheelZoomFactor(3.5, 0, false);
    expect(scrollIn).toBeLessThan(1);
    expect(scrollIn).toBeGreaterThan(0.95);
    expect(scrollOut).toBeGreaterThan(1);
    expect(scrollIn * scrollOut).toBeCloseTo(1, 6);
  });

  it("returns 1 (no-op) for horizontal-only swipes (deltaY === 0) and non-finite deltas", () => {
    expect(wheelZoomFactor(0, 0, false)).toBe(1);
    expect(wheelZoomFactor(0, 0, true)).toBe(1);
    expect(wheelZoomFactor(Number.NaN, 0, false)).toBe(1);
    expect(wheelZoomFactor(Number.POSITIVE_INFINITY, 0, false)).toBe(1);
  });

  it("clamps extreme wheel deltas to a safe single-event range", () => {
    expect(wheelZoomFactor(-10_000, 0, false)).toBe(0.25);
    expect(wheelZoomFactor(10_000, 0, false)).toBe(4);
    expect(wheelZoomFactor(-1, 2, false)).toBeGreaterThanOrEqual(0.25);
    expect(wheelZoomFactor(1, 2, false)).toBeLessThanOrEqual(4);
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

  it("limits legend checkboxes to default I/O signals, probed history, and equations (#580)", () => {
    const allNames = [
      "v(in)",
      "v(out)",
      ...Array.from({ length: 10 }, (_, idx) => `v(n${idx + 1})`),
      ...Array.from({ length: 8 }, (_, idx) => `i(L${idx + 10})`),
    ];
    const plot = buildPlotData({
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 1] },
      traces: allNames.map((name) =>
        name.startsWith("v(")
          ? {
              name,
              kind: "voltage" as const,
              unit: "V" as const,
              net: name.slice(2, -1),
              component_id: null,
              values: [1, 2],
              imag: null,
            }
          : {
              name,
              kind: "current" as const,
              unit: "A" as const,
              net: null,
              component_id: name.slice(2, -1),
              values: [0.1, 0.2],
              imag: null,
            },
      ),
    })!;

    const defaults = defaultVisibleTraceNames(plot.series);
    expect([...defaults]).toEqual(["v(in)", "v(out)"]);

    // Default legend on a 20-signal circuit lists only v(in) and v(out).
    expect(selectLegendTraceNames(allNames, defaults, new Set())).toEqual(["v(in)", "v(out)"]);

    // Probing i(L13) adds it to the legend; unprobing keeps it via probedHistory; equations stay.
    const probedHistory = new Set(["i(L13)", "v(removed)"]);
    const equations = new Set(["v(in) - v(out)"]);
    expect(
      selectLegendTraceNames([...allNames, "v(in) - v(out)"], defaults, probedHistory, equations),
    ).toEqual(["v(in)", "v(out)", "i(L13)", "v(in) - v(out)"]);

    // Fallback when a circuit has no explicit in/out labels: keeps up to MAX_DEFAULT_TRACES voltages.
    const unnamedPlot = buildPlotData({
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 1] },
      traces: [
        { name: "v(n1)", kind: "voltage", unit: "V", net: "n1", values: [1, 1], imag: null },
        { name: "v(n2)", kind: "voltage", unit: "V", net: "n2", values: [2, 2], imag: null },
        { name: "v(n3)", kind: "voltage", unit: "V", net: "n3", values: [3, 3], imag: null },
        { name: "v(n4)", kind: "voltage", unit: "V", net: "n4", values: [4, 4], imag: null },
        {
          name: "i(R1)",
          kind: "current",
          unit: "A",
          component_id: "r1",
          values: [0.1, 0.1],
          imag: null,
        },
      ],
    })!;
    const unnamedNames = unnamedPlot.series.map((s) => s.name);
    const unnamedDefaults = defaultVisibleTraceNames(unnamedPlot.series);
    expect(selectLegendTraceNames(unnamedNames, unnamedDefaults, new Set())).toEqual([
      "v(n1)",
      "v(n2)",
      "v(n3)",
    ]);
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

  it("computes piecewise-linear RMS for sine waves, non-uniform steps, linear ramps, constants, cursor ranges, and edge cases (#605)", () => {
    // 1) Sine wave of amplitude 1 V over 2 periods with non-uniform time steps -> RMS ≈ 1/√2.
    const periods = 2;
    const freq = 1000;
    const duration = periods / freq;
    const sineX: number[] = [];
    const sineY: number[] = [];
    const totalSamples = 2000;
    for (let i = 0; i <= totalSamples; i++) {
      // Non-uniform spacing: warp u in [0, 1] via u^1.3 while preserving endpoints [0, duration].
      const u = i / totalSamples;
      const t = duration * u ** 1.3;
      sineX.push(t);
      sineY.push(Math.sin(2 * Math.PI * freq * t));
    }
    const sinePlot = buildPlotData({
      analysis: "tran",
      axis: { name: "time", unit: "s", values: sineX },
      traces: [
        {
          name: "v(sin)",
          kind: "voltage",
          unit: "V",
          net: "sin",
          component_id: null,
          values: sineY,
          imag: null,
        },
      ],
    })!;
    const sineAll = computeTraceMeasurements(sinePlot, new Set(["v(sin)"]));
    expect(sineAll[0]!.rms).toBeCloseTo(Math.SQRT1_2, 4);

    // Cursor window over the second period [1 ms, 2 ms] also yields 1/√2.
    const sineWindow = computeTraceMeasurements(sinePlot, new Set(["v(sin)"]), {
      startX: 1 / freq,
      endX: 2 / freq,
    });
    expect(sineWindow[0]!.rms).toBeCloseTo(Math.SQRT1_2, 4);

    // 2) Strongly non-uniform time steps: exact piecewise-linear RMS differs from unweighted sample RMS.
    // Integral of y^2 over [0, 1]: 0 + (0^2 + 0*10 + 10^2)/3 * 0.001 + 10^2 * 0.998 = 99.833333...
    const nonUniformPlot = buildPlotData({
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
          name: "v(pos)",
          kind: "voltage",
          unit: "V",
          net: "pos",
          component_id: null,
          values: [5, 5, 5, 5],
          imag: null,
        },
        {
          name: "v(neg)",
          kind: "voltage",
          unit: "V",
          net: "neg",
          component_id: null,
          values: [-3, -3, -3, -3],
          imag: null,
        },
      ],
    })!;
    const nuMeas = computeTraceMeasurements(
      nonUniformPlot,
      new Set(["v(step)", "v(pos)", "v(neg)"]),
    );
    expect(nuMeas[0]!.rms).toBeCloseTo(Math.sqrt(99.8 + (100 / 3) * 0.001), 8);
    expect(nuMeas[1]!.rms).toBeCloseTo(5, 8);
    expect(nuMeas[2]!.rms).toBeCloseTo(3, 8);

    // 3) Linear ramp 0 -> A given by only 2 endpoints: exact RMS is A / √3, not A / √2 (trapezoidal).
    const rampAmplitude = 10;
    const rampPlot = buildPlotData({
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 1] },
      traces: [
        {
          name: "v(ramp)",
          kind: "voltage",
          unit: "V",
          net: "ramp",
          component_id: null,
          values: [0, rampAmplitude],
          imag: null,
        },
      ],
    })!;
    const rampMeas = computeTraceMeasurements(rampPlot, new Set(["v(ramp)"]));
    expect(rampMeas[0]!.rms).toBeCloseTo(rampAmplitude / Math.sqrt(3), 8);
    expect(rampMeas[0]!.rms).not.toBeCloseTo(rampAmplitude / Math.SQRT2, 2);

    // 4) Edge cases: 0 finite points -> null, 1 point -> |y|, zero span -> sqrt(mean(y^2)).
    const edgePlot = buildPlotData({
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [1, 1] },
      traces: [
        {
          name: "v(empty)",
          kind: "voltage",
          unit: "V",
          net: "empty",
          component_id: null,
          values: [Number.NaN, Number.NaN],
          imag: null,
        },
        {
          name: "v(one)",
          kind: "voltage",
          unit: "V",
          net: "one",
          component_id: null,
          values: [-4, Number.NaN],
          imag: null,
        },
        {
          name: "v(zeroSpan)",
          kind: "voltage",
          unit: "V",
          net: "zeroSpan",
          component_id: null,
          values: [3, 4],
          imag: null,
        },
      ],
    })!;
    const edgeMeas = computeTraceMeasurements(
      edgePlot,
      new Set(["v(empty)", "v(one)", "v(zeroSpan)"]),
    );
    expect(edgeMeas[0]!.rms).toBeNull();
    expect(edgeMeas[1]!.rms).toBeCloseTo(4, 8);
    expect(edgeMeas[2]!.rms).toBeCloseTo(Math.sqrt(12.5), 8);
  });

  it("does not bridge mean, RMS, or riseTime across null or NaN gaps (#699)", () => {
    const plotWithGap: TranPlotData = {
      xLabel: "Temps (s)",
      xUnit: "s",
      xLog: false,
      xValues: [0, 1, 2, 3, 4],
      leftAxis: { scale: "V", label: "Tension (V)" },
      rightAxis: null,
      series: [{ seriesIndex: 1, name: "v(gap)", kind: "voltage", unit: "V", color: "#2563eb" }],
      data: [
        [0, 1, 2, 3, 4],
        [0, 10, null, Number.NaN, 20],
      ],
      xMin: 0,
      xMax: 4,
      hasVoltage: true,
      hasCurrent: false,
    };

    const [gapMeas] = computeTraceMeasurements(plotWithGap, new Set(["v(gap)"]));
    // Only defined over [0, 1] (mean=5, meanSq=100/3) and isolated point x=4 (span=1, no jump [1..4]).
    expect(gapMeas!.mean).toBeCloseTo(5, 8);
    expect(gapMeas!.rms).toBeCloseTo(Math.sqrt(100 / 3), 8);
    // Rising ramp hits 10% before gap (in [0..1]) and reaches 90% only after gap (at x=4) -> no continuous rise time.
    expect(gapMeas!.riseTime).toBeNull();
  });
});

describe("interpolateAt (#243)", () => {
  it("linearly interpolates between enclosing samples and returns null out of bounds or on gaps", () => {
    const xs = [0, 0.001, 0.003, 0.005];
    const ys = [0, 2, null, 10];

    expect(interpolateAt(xs, ys, 0)).toBe(0);
    expect(interpolateAt(xs, ys, 0.0005)).toBeCloseTo(1, 8);
    expect(interpolateAt(xs, ys, 0.001)).toBe(2);
    expect(interpolateAt(xs, ys, 0.002)).toBeNull();
    expect(interpolateAt(xs, ys, 0.004)).toBeNull();
    expect(interpolateAt(xs, ys, 0.005)).toBe(10);
    expect(interpolateAt(xs, ys, -0.001)).toBeNull();
    expect(interpolateAt(xs, ys, 0.006)).toBeNull();
  });

  it("interpolates in log10 space when log is true", () => {
    const freqs = [100, 10000];
    const gains = [0, -40];
    expect(interpolateAt(freqs, gains, 1000, true)).toBeCloseTo(-20, 8);
  });

  it("computes interpolated cursor readout at exact continuous X coordinates", () => {
    const plot = buildPlotData({
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.002, 0.004] },
      traces: [
        {
          name: "v(out)",
          kind: "voltage",
          unit: "V",
          net: "out",
          component_id: null,
          values: [0, 4, 8],
          imag: null,
        },
      ],
    })!;

    const readout = computeCursorReadout(plot, 0.001, 0.003, new Set(["v(out)"]));
    expect(readout.x1).toBeCloseTo(0.001, 8);
    expect(readout.x2).toBeCloseTo(0.003, 8);
    expect(readout.traces[0]!.v1).toBeCloseTo(2, 8);
    expect(readout.traces[0]!.v2).toBeCloseTo(6, 8);
    expect(readout.traces[0]!.delta).toBeCloseTo(4, 8);
  });
});

describe("parseCursorInput (#243)", () => {
  it("parses X positions with SI suffixes, decimal commas, and optional X unit", () => {
    expect(parseCursorInput("5ms", "s")).toEqual({ kind: "x", value: 0.005 });
    expect(parseCursorInput("4,5 ms", "s")).toEqual({ kind: "x", value: 0.0045 });
    expect(parseCursorInput("5m", "s")).toEqual({ kind: "x", value: 0.005 });
    expect(parseCursorInput("2.5u", "s")).toEqual({ kind: "x", value: 2.5e-6 });
    expect(parseCursorInput("500µs", "s")).toEqual({ kind: "x", value: 5e-4 });
    expect(parseCursorInput("0.005", "s")).toEqual({ kind: "x", value: 0.005 });
    expect(parseCursorInput("1k", "Hz")).toEqual({ kind: "x", value: 1000 });
    expect(parseCursorInput("1,5 kHz", "Hz")).toEqual({ kind: "x", value: 1500 });
    expect(parseCursorInput("1meg", "Hz")).toEqual({ kind: "x", value: 1e6 });
    expect(parseCursorInput("5MHz", "Hz")).toEqual({ kind: "x", value: 5e6 });
    expect(parseCursorInput("5mHz", "Hz")).toEqual({ kind: "x", value: 0.005 });
    expect(parseCursorInput("5MegHz", "Hz")).toEqual({ kind: "x", value: 5e6 });
    expect(parseCursorInput("5Meg", "Hz")).toEqual({ kind: "x", value: 5e6 });
  });

  it("parses Y level targets for voltage, current, gain, and phase", () => {
    expect(parseCursorInput("5V", "s")).toEqual({ kind: "y", value: 5, unit: "V" });
    expect(parseCursorInput("2,5mV", "s")).toEqual({ kind: "y", value: 0.0025, unit: "V" });
    expect(parseCursorInput("10 mA", "s")).toEqual({ kind: "y", value: 0.01, unit: "A" });
    expect(parseCursorInput("2MV", "s")).toEqual({ kind: "y", value: 2e6, unit: "V" });
    expect(parseCursorInput("1MA", "s")).toEqual({ kind: "y", value: 1e6, unit: "A" });
    expect(parseCursorInput("-3dB", "Hz")).toEqual({ kind: "y", value: -3, unit: "dB" });
    expect(parseCursorInput("0,707 V/V", "Hz")).toEqual({ kind: "y", value: 0.707, unit: "V/V" });
    expect(parseCursorInput("1mA", { xUnit: "Hz", yUnits: ["V/V", "A", "°"] })).toEqual({
      kind: "y",
      value: 0.001,
      unit: "A",
    });
    expect(parseCursorInput("-45°", "Hz")).toEqual({ kind: "y", value: -45, unit: "°" });
    expect(parseCursorInput("1kΩ", { xUnit: "s", yUnits: ["Ω"] })).toEqual({
      kind: "y",
      value: 1000,
      unit: "Ω",
    });
    expect(parseCursorInput("500 ohm", { xUnit: "s", yUnits: ["Ω"] })).toEqual({
      kind: "y",
      value: 500,
      unit: "Ω",
    });
    expect(parseCursorInput("2Ω", { xUnit: "s", yUnits: ["Ω"] })).toEqual({
      kind: "y",
      value: 2,
      unit: "Ω",
    });
    expect(parseCursorInput("1,5mJ", { xUnit: "s", yUnits: ["J"] })).toEqual({
      kind: "y",
      value: 0.0015,
      unit: "J",
    });
    expect(parseCursorInput("10mV/s", { xUnit: "s", yUnits: ["V/s"] })).toEqual({
      kind: "y",
      value: 0.01,
      unit: "V/s",
    });
    expect(parseCursorInput("2kA/s", { xUnit: "s", yUnits: ["A/s"] })).toEqual({
      kind: "y",
      value: 2000,
      unit: "A/s",
    });
    expect(parseCursorInput("5W/s", { xUnit: "s", yUnits: ["W/s"] })).toEqual({
      kind: "y",
      value: 5,
      unit: "W/s",
    });
    expect(parseCursorInput("2mV·s", { xUnit: "s", yUnits: ["V·s"] })).toEqual({
      kind: "y",
      value: 0.002,
      unit: "V·s",
    });
    expect(parseCursorInput("2V.s", { xUnit: "s", yUnits: ["V·s"] })).toEqual({
      kind: "y",
      value: 2,
      unit: "V·s",
    });
    expect(parseCursorInput("3uA*s", { xUnit: "s", yUnits: ["A·s"] })).toEqual({
      kind: "y",
      value: 3e-6,
      unit: "A·s",
    });
  });

  it("rejects empty, malformed, or incompatible inputs with French messages", () => {
    expect("error" in parseCursorInput("", "s")).toBe(true);
    expect("error" in parseCursorInput("abc", "s")).toBe(true);
    expect("error" in parseCursorInput("1 k", "s")).toBe(true);
    expect("error" in parseCursorInput("1kk", "s")).toBe(true);
    expect("error" in parseCursorInput("-3dB", "s")).toBe(true);
    expect("error" in parseCursorInput("5ms", "Hz")).toBe(true);
    expect("error" in parseCursorInput("1kdB", "Hz")).toBe(true);
  });
});

describe("findCrossing & resolveCursorJump (#243)", () => {
  it("steps forward and backward across crossings and respects rising/falling edge filter", () => {
    const xs = [0, 0.002, 0.004, 0.006, 0.008];
    const ys = [0, 10, 0, 10, 0];

    const c1 = findCrossing(xs, ys, 5, 0, "next", "both");
    expect(c1).toEqual({ status: "found", x: 0.001 });

    const c2 = findCrossing(xs, ys, 5, 0.001, "next", "both");
    expect(c2).toEqual({ status: "found", x: 0.003 });

    const c3 = findCrossing(xs, ys, 5, 0.003, "next", "rising");
    expect(c3).toEqual({ status: "found", x: 0.005 });

    const c4 = findCrossing(xs, ys, 5, 0.005, "next", "rising");
    expect(c4).toEqual({ status: "found", x: 0.001, wrapped: true });

    const back = findCrossing(xs, ys, 5, 0.005, "prev", "rising");
    expect(back).toEqual({ status: "found", x: 0.001 });

    const start = findCrossing(xs, ys, 5, 0.001, "prev", "rising");
    expect(start).toEqual({ status: "found", x: 0.005, wrapped: true });

    const fall1 = findCrossing(xs, ys, 5, 0, "next", "falling");
    expect(fall1).toEqual({ status: "found", x: 0.003 });

    expect(findCrossing(xs, ys, 12, 0, "next", "both")).toEqual({ status: "never" });
  });

  it("does not misclassify tangent touches (effleurement) as rising or falling crossings", () => {
    const xs = [0, 1, 2, 3, 4];
    const peakTouch = [0, 5, 0, 10, 0];

    // Touching 5 V at x=1 and turning back down is found once with "both", never rising/falling.
    expect(findCrossing(xs, peakTouch, 5, 0, "next", "both")).toEqual({ status: "found", x: 1 });
    expect(findCrossing(xs, peakTouch, 5, 1, "next", "both")).toEqual({ status: "found", x: 2.5 });
    expect(findCrossing(xs, peakTouch, 5, 0, "next", "rising")).toEqual({
      status: "found",
      x: 2.5,
    });
    expect(findCrossing(xs, peakTouch, 5, 0, "next", "falling")).toEqual({
      status: "found",
      x: 3.5,
    });

    // Pure tangent peaks/valleys never match rising or falling.
    expect(findCrossing([0, 1, 2], [0, 5, 0], 5, 0, "next", "rising")).toEqual({
      status: "never",
    });
    expect(findCrossing([0, 1, 2], [0, 5, 0], 5, 0, "next", "falling")).toEqual({
      status: "never",
    });
    expect(findCrossing([0, 1, 2], [10, 5, 10], 5, 0, "next", "both")).toEqual({
      status: "found",
      x: 1,
    });
    expect(findCrossing([0, 1, 2], [10, 5, 10], 5, 0, "next", "rising")).toEqual({
      status: "never",
    });
    expect(findCrossing([0, 1, 2], [10, 5, 10], 5, 0, "next", "falling")).toEqual({
      status: "never",
    });

    // Exact vertex crossing and flat plateau cases.
    expect(findCrossing([0, 1, 2], [0, 5, 10], 5, 0, "next", "rising")).toEqual({
      status: "found",
      x: 1,
    });
    expect(findCrossing([0, 1, 2], [0, 5, 10], 5, 0, "next", "falling")).toEqual({
      status: "never",
    });
    expect(findCrossing([0, 1, 2], [10, 5, 0], 5, 0, "next", "falling")).toEqual({
      status: "found",
      x: 1,
    });
    expect(findCrossing([0, 1, 2], [10, 5, 0], 5, 0, "next", "rising")).toEqual({
      status: "never",
    });
    expect(findCrossing([0, 1, 2, 3], [0, 5, 5, 0], 5, 0, "next", "rising")).toEqual({
      status: "never",
    });
    expect(findCrossing([0, 1, 2, 3], [0, 5, 5, 0], 5, 0, "next", "both")).toEqual({
      status: "found",
      x: 1,
    });
    expect(findCrossing([0, 1, 2, 3], [0, 5, 5, 10], 5, 0, "next", "rising")).toEqual({
      status: "found",
      x: 1,
    });
  });

  it("places cursor at 0.632 * Vfinal ≈ RC (1 ms) on rc_tran", () => {
    const plot = buildPlotData(rcResult)!;
    const vOutSeries = plot.series.find((s) => s.name === "v(out)")!;
    const vOutY = plot.data[vOutSeries.seriesIndex] as (number | null)[];
    const res = resolveCursorJump({
      rawInput: "3,16V", // 0.632 * 5 V
      xUnit: plot.xUnit,
      xMin: plot.xMin,
      xMax: plot.xMax,
      fromX: 0,
      direction: "next",
      edge: "rising",
      targetSeries: [
        {
          name: vOutSeries.name,
          unit: vOutSeries.unit,
          xValues: plot.xValues,
          yValues: vOutY,
          xLog: plot.xLog,
        },
      ],
    });
    expect("x" in res).toBe(true);
    if ("x" in res) {
      expect(res.x).toBeCloseTo(0.001, 4);
      expect(interpolateAt(plot.xValues, vOutY, res.x)).toBeCloseTo(3.16, 4);
    }
  });

  it("handles descending .dc sweeps after buildPlotData normalization and reports out-of-range X", () => {
    const descending = buildPlotData({
      analysis: "dc",
      axis: { name: "V1", unit: "V", values: [10, 5, 0] },
      traces: [
        {
          name: "i(R1)",
          kind: "current",
          unit: "A",
          net: null,
          component_id: "r1",
          values: [0.01, 0.005, 0],
          imag: null,
        },
      ],
    })!;

    const iR1 = descending.data[1] as number[];
    const levelHit = resolveCursorJump({
      rawInput: "2.5mA",
      xUnit: descending.xUnit,
      xMin: descending.xMin,
      xMax: descending.xMax,
      fromX: 0,
      direction: "next",
      edge: "both",
      targetSeries: [
        { name: "i(R1)", unit: "A", xValues: descending.xValues, yValues: iR1, xLog: false },
      ],
    });
    expect(levelHit).toEqual({ x: 2.5, matchedTraceName: "i(R1)" });

    const outOfRange = resolveCursorJump({
      rawInput: "12V",
      xUnit: descending.xUnit,
      xMin: descending.xMin,
      xMax: descending.xMax,
      fromX: 0,
      direction: "next",
      edge: "both",
      targetSeries: [
        { name: "i(R1)", unit: "A", xValues: descending.xValues, yValues: iR1, xLog: false },
      ],
    });
    expect(outOfRange).toEqual({
      error: "12 V est après la fin de la simulation (10 V)",
    });
  });

  it("supports continuous X sub-ranges in computeTraceMeasurements", () => {
    const plot = buildPlotData({
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.002, 0.004] },
      traces: [
        {
          name: "v(ramp)",
          kind: "voltage",
          unit: "V",
          net: "ramp",
          component_id: null,
          values: [0, 2, 4],
          imag: null,
        },
      ],
    })!;
    const meas = computeTraceMeasurements(plot, new Set(["v(ramp)"]), {
      startX: 0.001,
      endX: 0.003,
    });
    expect(meas[0]!.min).toBeCloseTo(1, 8);
    expect(meas[0]!.max).toBeCloseTo(3, 8);
    expect(meas[0]!.mean).toBeCloseTo(2, 8);
  });

  it("computes measurements accurately on large traces without per-point object allocations", () => {
    const n = 200_000;
    const x = new Array<number>(n);
    const y = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      x[i] = (i / (n - 1)) * 0.01;
      y[i] = i < 50_000 ? 0 : i < 100_000 ? ((i - 50_000) / 50_000) * 5 : 5;
    }
    const plot = buildPlotData({
      analysis: "tran",
      axis: { name: "time", unit: "s", values: x },
      traces: [{ name: "v(step)", kind: "voltage", unit: "V", net: "step", values: y }],
    })!;

    const full = computeTraceMeasurements(plot, new Set(["v(step)"]));
    expect(full[0]!.min).toBe(0);
    expect(full[0]!.max).toBe(5);
    expect(full[0]!.riseTime).toBeCloseTo(0.0025 * 0.8, 4);

    const sub = computeTraceMeasurements(plot, new Set(["v(step)"]), {
      startX: 0.0025,
      endX: 0.005,
    });
    expect(sub[0]!.min).toBeCloseTo(0, 3);
    expect(sub[0]!.max).toBeCloseTo(5, 3);
    expect(sub[0]!.mean).toBeCloseTo(2.5, 2);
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

describe("computed traces in plotData (#170)", () => {
  it("appends computed traces with custom units, reverses descending .dc sweeps, and exports clean CSV headers", () => {
    const descending: SimulationResult = {
      analysis: "dc",
      axis: { name: "V1", unit: "V", values: [10, 0] },
      traces: [
        {
          name: "v(out)",
          kind: "voltage",
          unit: "V",
          net: "out",
          component_id: null,
          values: [5, 0],
          imag: null,
        },
      ],
    };

    const plot = buildPlotData(descending, [
      { name: "v(out) * 2", unit: "V", values: [10, 0] },
      { name: "v(out) / 10", unit: "", values: [0.5, 0] },
    ]);
    expect(plot).not.toBeNull();
    expect(plot!.xValues).toEqual([0, 10]);
    expect(plot!.leftAxis).toEqual({ scale: "V", label: "Tension (V)" });
    expect(plot!.rightAxis).toEqual({ scale: "", label: "Sans unité" });
    expect(plot!.series.map((s) => ({ name: s.name, unit: s.unit, eq: s.isEquation }))).toEqual([
      { name: "v(out)", unit: "V", eq: undefined },
      { name: "v(out) * 2", unit: "V", eq: true },
      { name: "v(out) / 10", unit: "", eq: true },
    ]);
    expect(plot!.data[2]).toEqual([0, 10]);
    expect(plot!.data[3]).toEqual([0, 0.5]);

    const csv = buildPlotCsv(plot!, new Set(["v(out) / 10"]))!;
    expect(csv.split("\n")[0]).toBe("V1 (V),v(out) / 10");
  });

  it("keeps equation traces visible when schematic probes are active unless manually hidden", () => {
    const plot = buildPlotData(rcResult, [
      { name: "v(in) - v(out)", unit: "V", values: rcResult.axis!.values.map(() => 1) },
    ])!;
    const visible = computeVisibleTraceNames(plot.series, new Set(["v(out)"]), {
      userChoices: new Map([["v(in) - v(out)", true]]),
    });
    expect(visible.has("v(out)")).toBe(true);
    expect(visible.has("v(in)")).toBe(false);
    expect(visible.has("v(in) - v(out)")).toBe(true);

    const hidden = computeVisibleTraceNames(plot.series, new Set(["v(out)"]), {
      userChoices: new Map([["v(in) - v(out)", false]]),
    });
    expect(hidden.has("v(in) - v(out)")).toBe(false);
  });

  it("detects ungraduated 3rd-unit series and restores their axis when sliced or split", () => {
    const plot = buildPlotData(rcResult, [
      { name: "v(out) * i(R1)", unit: "W", values: rcResult.axis!.values.map(() => 0.01) },
      { name: "v(out) / i(R1)", unit: "Ω", values: rcResult.axis!.values.map(() => 1000) },
    ])!;
    expect(plot.leftAxis).toEqual({ scale: "V", label: "Tension (V)" });
    expect(plot.rightAxis).toEqual({ scale: "A", label: "Courant (A)" });

    const allVisible = new Set(plot.series.map((s) => s.name));
    expect(ungraduatedSeries(plot, allVisible).map((s) => s.name)).toEqual([
      "v(out) * i(R1)",
      "v(out) / i(R1)",
    ]);
    expect(
      seriesHasGraduatedAxis(
        plot,
        plot.series.find((s) => s.name === "v(out)")!,
      ),
    ).toBe(true);
    expect(
      seriesHasGraduatedAxis(
        plot,
        plot.series.find((s) => s.name === "v(out) * i(R1)")!,
      ),
    ).toBe(false);

    // Moving the W equation onto its own chart gives it a graduated leftAxis in W.
    const powerOnly = slicePlotDataForGroup(plot, ["v(out) * i(R1)"])!;
    expect(powerOnly.leftAxis).toEqual({ scale: "W", label: "Puissance (W)" });
    expect(powerOnly.rightAxis).toBeNull();
    expect(ungraduatedSeries(powerOnly, allVisible)).toEqual([]);

    // Moving W + Ω onto a 2nd chart gives W on left and Ω on right.
    const powerAndRes = slicePlotDataForGroup(plot, ["v(out) * i(R1)", "v(out) / i(R1)"])!;
    expect(powerAndRes.leftAxis).toEqual({ scale: "W", label: "Puissance (W)" });
    expect(powerAndRes.rightAxis).toEqual({ scale: "Ω", label: "Résistance (Ω)" });
    expect(ungraduatedSeries(powerAndRes, allVisible)).toEqual([]);

    // Moving A + W gives W on left and A on right.
    const currentAndPower = slicePlotDataForGroup(plot, ["i(R1)", "v(out) * i(R1)"])!;
    expect(currentAndPower.leftAxis).toEqual({ scale: "W", label: "Puissance (W)" });
    expect(currentAndPower.rightAxis).toEqual({ scale: "A", label: "Courant (A)" });
    expect(ungraduatedSeries(currentAndPower, allVisible)).toEqual([]);

    // Splitting by unit creates one chart per unit (V, A, W, Ω).
    const split = splitChartGroups(plot.series);
    expect(split).toEqual([
      { id: 1, traceNames: ["v(in)", "v(out)"] },
      { id: 2, traceNames: ["i(V1)", "i(R1)", "i(C1)"] },
      { id: 3, traceNames: ["v(out) * i(R1)"] },
      { id: 4, traceNames: ["v(out) / i(R1)"] },
    ]);
  });
});

describe("buildRawCsv (#487)", () => {
  it("exports all .tran and .dc traces in ascending X order regardless of legend visibility", () => {
    const tranCsv = buildRawCsv(rcResult)!;
    const tranLines = tranCsv.split("\n");
    expect(tranLines[0]).toBe("Temps (s),v(in) (V),v(out) (V),i(V1) (A),i(R1) (A),i(C1) (A)");
    expect(tranLines).toHaveLength(rcResult.axis!.values.length + 1);

    const dcCsv = buildRawCsv(dcResult)!;
    const dcLines = dcCsv.split("\n");
    expect(dcLines[0]).toBe("V1 (V),v(n1) (V),v(n2) (V),i(V1) (A),i(R1) (A),i(R2) (A),i(R3) (A)");
    expect(dcLines).toHaveLength(dcResult.axis!.values.length + 1);

    const descendingDc: SimulationResult = {
      analysis: "dc",
      axis: { name: "V1", unit: "V", values: [10, 0] },
      traces: [{ name: "v(out)", kind: "voltage", unit: "V", net: "out", values: [5, 0] }],
    };
    expect(buildRawCsv(descendingDc)).toBe("V1 (V),v(out) (V)\n0,0\n10,5");
  });

  it("exports all .ac traces with Re and Im columns and handles missing imag or descending axis", () => {
    const acCsv = buildRawCsv(acResult)!;
    const lines = acCsv.split("\n");
    expect(lines[0]).toBe(
      "Fréquence (Hz),v(in) Re (V),v(in) Im (V),v(out) Re (V),v(out) Im (V),i(V1) Re (A),i(V1) Im (A),i(R1) Re (A),i(R1) Im (A),i(C1) Re (A),i(C1) Im (A)",
    );
    expect(lines).toHaveLength(acResult.axis!.values.length + 1);

    const fcIdx = nearestIndex(acResult.axis!.values, 1000, true);
    const cols = lines[fcIdx + 1]!.split(",").map(Number);
    expect(cols[0]).toBeCloseTo(1000, 1);
    // Low-pass RC at cutoff: v(out) ≈ 0.5 - 0.5j (|H| ≈ 1/sqrt(2))
    expect(cols[3]).toBeCloseTo(0.5, 2);
    expect(cols[4]).toBeCloseTo(-0.5, 2);
    expect(Math.hypot(cols[3]!, cols[4]!)).toBeCloseTo(Math.SQRT1_2, 2);

    const noImagDescending: SimulationResult = {
      analysis: "ac",
      axis: { name: "frequency", unit: "Hz", values: [1000, 100] },
      traces: [
        {
          name: 'v("a,b")',
          kind: "voltage",
          unit: "V",
          net: "a",
          values: [0.25, 1],
          imag: null,
        },
      ],
    };
    expect(buildRawCsv(noImagDescending)).toBe(
      'Fréquence (Hz),"v(""a,b"") Re (V)","v(""a,b"") Im (V)"\n100,1,\n1000,0.25,',
    );
  });

  it("delegates .op to buildOpCsv and returns null when data is empty", () => {
    expect(buildRawCsv(opResult)).toBe(buildOpCsv(opResult));
    expect(buildRawCsv({ analysis: "op", axis: null, traces: [] })).toBeNull();
    expect(
      buildRawCsv({
        analysis: "tran",
        axis: { name: "time", unit: "s", values: [] },
        traces: [],
      }),
    ).toBeNull();
  });

  it("handles truncated imag arrays in .ac and preserves non-finite cells as empty", () => {
    const partialAc: SimulationResult = {
      analysis: "ac",
      axis: { name: "frequency", unit: "Hz", values: [10, 100] },
      traces: [
        {
          name: "v(out)",
          kind: "voltage",
          unit: "V",
          net: "out",
          values: [1, Number.NaN],
          imag: [-0.5],
        },
      ],
    };
    expect(buildRawCsv(partialAc)).toBe(
      "Fréquence (Hz),v(out) Re (V),v(out) Im (V)\n10,1,-0.5\n100,,",
    );
  });

  it("neutralizes CSV formula prefixes in text cells while keeping negative numbers raw (#699)", () => {
    const formulaOp: SimulationResult = {
      analysis: "op",
      axis: null,
      traces: [
        { name: "=SUM(A1)", kind: "voltage", unit: "V", net: "a", values: [-3.01], imag: null },
        {
          name: "+cmd",
          kind: "voltage",
          unit: "+V" as unknown as "V",
          net: "b",
          values: [1],
          imag: null,
        },
        {
          name: "-neg",
          kind: "voltage",
          unit: "-V" as unknown as "V",
          net: "c",
          values: [-2],
          imag: null,
        },
        {
          name: "@at",
          kind: "voltage",
          unit: "@V" as unknown as "V",
          net: "d",
          values: [0],
          imag: null,
        },
        {
          name: "\ttab",
          kind: "voltage",
          unit: "  =1" as unknown as "V",
          net: "e",
          values: [4],
          imag: null,
        },
        {
          name: "\n=1+1",
          kind: "voltage",
          unit: "V",
          net: "f",
          values: [2],
          imag: null,
        },
      ],
    };
    const opCsv = buildOpCsv(formulaOp)!;
    const rows = opCsv.split("\n");
    expect(rows[1]).toBe("'=SUM(A1),-3.01,V");
    expect(rows[2]).toBe("'+cmd,1,'+V");
    expect(rows[3]).toBe("'-neg,-2,'-V");
    expect(rows[4]).toBe("'@at,0,'@V");
    expect(rows[5]).toBe("'\ttab,4,'  =1");
    expect(rows.slice(6).join("\n")).toBe('"\'\n=1+1",2,V');

    const formulaTran: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.001] },
      traces: [
        {
          name: "=HYPERLINK(1)",
          kind: "voltage",
          unit: "V",
          net: "x",
          values: [-5, 5],
          imag: null,
        },
      ],
    };
    const plot = buildPlotData(formulaTran)!;
    const tranCsv = buildPlotCsv(plot, new Set(["=HYPERLINK(1)"]))!;
    expect(tranCsv).toBe("Temps (s),'=HYPERLINK(1) (V)\n0,-5\n0.001,5");
    expect(buildRawCsv(formulaTran)).toBe("Temps (s),'=HYPERLINK(1) (V)\n0,-5\n0.001,5");
  });
});

describe("withDerivedProbes (differential) and colorForTrace (#167)", () => {
  const diffVoltageProbe: Probe = {
    trace: "v(in)",
    kind: "voltage",
    at: { wire: "w1" },
    minus: { trace: "v(out)", at: { wire: "w6" } },
  };

  it("computes point-by-point v(in) - v(out) in .tran and integrates with buildPlotData", () => {
    const augmented = withDerivedProbes(rcResult, [diffVoltageProbe]);
    const baseLen = rcResult.traces!.length;
    expect(augmented.traces).toHaveLength(baseLen + 1);

    const diffTrace = augmented.traces![baseLen]!;
    expect(diffTrace.name).toBe("v(in) - v(out)");
    expect(diffTrace.kind).toBe("voltage");
    expect(diffTrace.unit).toBe("V");

    const vIn = rcResult.traces!.find((t) => t.name === "v(in)")!;
    const vOut = rcResult.traces!.find((t) => t.name === "v(out)")!;
    expect(diffTrace.values).toHaveLength(vIn.values.length);
    for (let i = 0; i < diffTrace.values.length; i++) {
      expect(diffTrace.values[i]).toBeCloseTo(vIn.values[i]! - vOut.values[i]!, 10);
    }

    const plot = buildPlotData(augmented)!;
    const diffSeries = plot.series.find((s) => s.name === "v(in) - v(out)")!;
    expect(diffSeries).toBeDefined();
    expect(diffSeries.color).toBe(TRACE_COLORS[baseLen % TRACE_COLORS.length]);

    const active = activeProbeNames(plot.series, ["v(in) - v(out)"]);
    expect([...computeVisibleTraceNames(plot.series, active)]).toEqual(["v(in) - v(out)"]);
  });

  it("supports differential probes in .dc sweeps and ignores .ac and .op", () => {
    const dcProbe: Probe = {
      trace: "v(n1)",
      kind: "voltage",
      at: { wire: "w1" },
      minus: { trace: "v(n2)", at: { wire: "w2" } },
    };
    const dcAug = withDerivedProbes(dcResult, [dcProbe]);
    const v1 = dcResult.traces!.find((t) => t.name === "v(n1)")!;
    const v2 = dcResult.traces!.find((t) => t.name === "v(n2)")!;
    const dcDiff = dcAug.traces!.find((t) => t.name === "v(n1) - v(n2)")!;
    expect(dcDiff).toBeDefined();
    expect(dcDiff.values[dcDiff.values.length - 1]).toBeCloseTo(
      v1.values[v1.values.length - 1]! - v2.values[v2.values.length - 1]!,
      10,
    );

    expect(withDerivedProbes(acResult, [diffVoltageProbe])).toBe(acResult);
    expect(withDerivedProbes(opResult, [diffVoltageProbe])).toBe(opResult);
  });

  it("skips missing or mismatched traces and safely handles unequal value lengths", () => {
    const missingMinus: Probe = {
      trace: "v(in)",
      kind: "voltage",
      at: { wire: "w1" },
      minus: { trace: "v(missing)", at: { wire: "w9" } },
    };
    const wrongKind: Probe = {
      trace: "v(in)",
      kind: "voltage",
      at: { wire: "w1" },
      minus: { trace: "i(R1)", at: { component: "c2" } },
    };
    expect(withDerivedProbes(rcResult, [missingMinus, wrongKind])).toBe(rcResult);

    const uneven: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 1, 2] },
      traces: [
        { name: "v(a)", kind: "voltage", unit: "V", values: [10, 20, 30] },
        { name: "v(b)", kind: "voltage", unit: "V", values: [1, Number.NaN] },
      ],
    };
    const probe: Probe = {
      trace: "v(a)",
      kind: "voltage",
      at: { wire: "w1" },
      minus: { trace: "v(b)", at: { wire: "w2" } },
    };
    const aug = withDerivedProbes(uneven, [probe, probe]);
    expect(aug.traces).toHaveLength(3);
    expect(aug.traces![2]!.values[0]).toBe(9);
    expect(Number.isNaN(aug.traces![2]!.values[1])).toBe(true);
    expect(aug.traces![2]!.values).toHaveLength(2);
  });

  it("colorForTrace matches buildPlotData and buildBodePlotData colors for raw and diff probes", () => {
    const probes: Probe[] = [diffVoltageProbe];
    const plot = buildPlotData(withDerivedProbes(rcResult, probes))!;

    for (const s of plot.series) {
      expect(colorForTrace(rcResult, probes, s.name)).toBe(s.color);
    }

    const bode = buildBodePlotData(acResult)!;
    for (const s of bode.gain.series) {
      expect(colorForTrace(acResult, [], s.name)).toBe(s.color);
    }

    expect(colorForTrace(null, probes, "v(in)")).toBe(TRACE_COLORS[0]);
    expect(colorForTrace(rcResult, probes, "v(unknown)")).toBe(TRACE_COLORS[0]);
  });
});

describe("withDerivedProbes and power probes (#604)", () => {
  const powerR1: Probe = {
    trace: "p(R1)",
    kind: "power",
    at: { component: "c2" },
    componentName: "R1",
    terms: [
      { voltage: "v(in)", current: "i(R1)", sign: 1 },
      { voltage: "v(out)", current: "i(R1)", sign: -1 },
    ],
  };

  it("computes dipole power p(R1) in .tran, preserves unit W, and computes mean power", () => {
    const augmented = withDerivedProbes(rcResult, [powerR1]);
    const baseLen = rcResult.traces!.length;
    expect(augmented.traces).toHaveLength(baseLen + 1);

    const pTrace = augmented.traces![baseLen]!;
    expect(pTrace.name).toBe("p(R1)");
    expect(pTrace.kind).toBe("computed");
    expect(pTrace.unit).toBe("W");

    const vIn = rcResult.traces!.find((t) => t.name === "v(in)")!;
    const vOut = rcResult.traces!.find((t) => t.name === "v(out)")!;
    const iR1 = rcResult.traces!.find((t) => t.name === "i(R1)")!;
    expect(pTrace.values).toHaveLength(iR1.values.length);
    for (let i = 0; i < pTrace.values.length; i++) {
      const expected = (vIn.values[i]! - vOut.values[i]!) * iR1.values[i]!;
      expect(pTrace.values[i]).toBeCloseTo(expected, 12);
    }

    const plot = buildPlotData(augmented)!;
    const pSeries = plot.series.find((s) => s.name === "p(R1)")!;
    expect(pSeries).toBeDefined();
    expect(pSeries.unit).toBe("W");
    expect(pSeries.kind).toBe("computed");
    expect(pSeries.isEquation).toBeUndefined();
    expect(pSeries.color).toBe(colorForTrace(rcResult, [powerR1], "p(R1)"));

    // When only p(R1) is visible, slicing with visibleNames promotes W to leftAxis.
    const visible = new Set(["p(R1)"]);
    const sliced = slicePlotDataForGroup(
      plot,
      plot.series.map((s) => s.name),
      visible,
    )!;
    expect(sliced.leftAxis).toEqual({ scale: "W", label: "Puissance (W)" });
    expect(sliced.rightAxis).toBeNull();
    expect(ungraduatedSeries(sliced, visible)).toEqual([]);

    // Measurements report average dissipated power in W.
    const meas = computeTraceMeasurements(plot, visible);
    expect(meas).toHaveLength(1);
    expect(meas[0]!.name).toBe("p(R1)");
    expect(meas[0]!.unit).toBe("W");
    expect(meas[0]!.mean).not.toBeNull();
    expect(meas[0]!.mean!).toBeGreaterThan(0);

    // Visible CSV includes p(R1) (W), while raw CSV excludes synthetic probes.
    const visibleCsv = buildPlotCsv(plot, visible)!;
    expect(visibleCsv.split("\n")[0]).toBe("Temps (s),p(R1) (W)");
    const rawCsv = buildRawCsv(rcResult)!;
    expect(rawCsv.split("\n")[0]).not.toContain("p(R1)");
  });

  it("supports power probes in .dc sweeps and ignores .ac and .op", () => {
    const dcPower: Probe = {
      trace: "p(R1)",
      kind: "power",
      at: { component: "c2" },
      componentName: "R1",
      terms: [
        { voltage: "v(n1)", current: "i(R1)", sign: 1 },
        { voltage: "v(n2)", current: "i(R1)", sign: -1 },
      ],
    };
    const dcAug = withDerivedProbes(dcResult, [dcPower]);
    const v1 = dcResult.traces!.find((t) => t.name === "v(n1)")!;
    const v2 = dcResult.traces!.find((t) => t.name === "v(n2)")!;
    const iR1 = dcResult.traces!.find((t) => t.name === "i(R1)")!;
    const pDc = dcAug.traces!.find((t) => t.name === "p(R1)")!;
    expect(pDc).toBeDefined();
    expect(pDc.unit).toBe("W");
    const last = pDc.values.length - 1;
    expect(pDc.values[last]).toBeCloseTo(
      (v1.values[last]! - v2.values[last]!) * iR1.values[last]!,
      12,
    );

    expect(withDerivedProbes(acResult, [powerR1])).toBe(acResult);
    expect(withDerivedProbes(opResult, [powerR1])).toBe(opResult);
  });

  it("sums multi-terminal transistor terms and ignores missing or empty terms", () => {
    const bjtResult: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 1e-3, 2e-3] },
      traces: [
        { name: "v(c)", kind: "voltage", unit: "V", net: "c", values: [10, 8, 6] },
        { name: "v(b)", kind: "voltage", unit: "V", net: "b", values: [0.7, 0.7, 0.7] },
        {
          name: "i(Q1:C)",
          kind: "current",
          unit: "A",
          component_id: "q1",
          pin: "C",
          values: [0.01, 0.02, 0.03],
        },
        {
          name: "i(Q1:B)",
          kind: "current",
          unit: "A",
          component_id: "q1",
          pin: "B",
          values: [0.0001, 0.0002, 0.0003],
        },
      ],
    };

    // Grounded emitter pin is omitted by powerProbeFor in store/probes.ts.
    const powerQ1: Probe = {
      trace: "p(Q1)",
      kind: "power",
      at: { component: "q1" },
      componentName: "Q1",
      terms: [
        { voltage: "v(c)", current: "i(Q1:C)", sign: 1 },
        { voltage: "v(b)", current: "i(Q1:B)", sign: 1 },
      ],
    };
    const missingTerm: Probe = {
      trace: "p(R99)",
      kind: "power",
      at: { component: "r99" },
      componentName: "R99",
      terms: [{ voltage: "v(c)", current: "i(R99)", sign: 1 }],
    };
    const emptyTerms: Probe = {
      trace: "p(Empty)",
      kind: "power",
      at: { component: "e1" },
      componentName: "Empty",
      terms: [],
    };

    const aug = withDerivedProbes(bjtResult, [powerQ1, powerQ1, missingTerm, emptyTerms]);
    expect(aug.traces).toHaveLength(bjtResult.traces!.length + 1);
    const pQ1 = aug.traces![bjtResult.traces!.length]!;
    expect(pQ1.name).toBe("p(Q1)");
    expect(pQ1.unit).toBe("W");
    expect(pQ1.values[0]).toBeCloseTo(10 * 0.01 + 0.7 * 0.0001, 12);
    expect(pQ1.values[1]).toBeCloseTo(8 * 0.02 + 0.7 * 0.0002, 12);
    expect(pQ1.values[2]).toBeCloseTo(6 * 0.03 + 0.7 * 0.0003, 12);
  });

  it("assigns consistent colorForTrace across differential and power probes and parses watt cursor inputs", () => {
    const diffProbe: Probe = {
      trace: "v(in)",
      kind: "voltage",
      at: { wire: "w1" },
      minus: { trace: "v(out)", at: { wire: "w6" } },
    };
    const probes: Probe[] = [diffProbe, powerR1];
    const plot = buildPlotData(withDerivedProbes(rcResult, probes))!;
    for (const s of plot.series) {
      expect(colorForTrace(rcResult, probes, s.name)).toBe(s.color);
    }

    expect(parseCursorInput("10mW", { xUnit: "s", yUnits: ["W"] })).toEqual({
      kind: "y",
      value: 0.01,
      unit: "W",
    });
    expect(parseCursorInput("2,5 W", { xUnit: "s", yUnits: ["V", "W"] })).toEqual({
      kind: "y",
      value: 2.5,
      unit: "W",
    });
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

describe("horizontal & cross cursor helpers (#270)", () => {
  it("resolves visible Y axes and defaults to left/voltage when available", () => {
    const plot = buildPlotData(rcResult)!;
    expect(visibleYAxes(plot, new Set(["v(out)"]))).toEqual(["V"]);
    expect(visibleYAxes(plot, new Set(["i(R1)"]))).toEqual(["A"]);
    expect(visibleYAxes(plot, new Set(["v(out)", "i(R1)"]))).toEqual(["V", "A"]);
    expect(visibleYAxes(plot, new Set())).toEqual(["V", "A"]);

    expect(resolveCursorYAxis("A", ["V", "A"])).toBe("A");
    expect(resolveCursorYAxis("A", ["V"])).toBe("V");
    expect(resolveCursorYAxis(undefined, ["A"])).toBe("A");
    expect(resolveCursorYAxis(undefined, [])).toBe("V");
  });

  it("computes axis data bounds and default vertical/horizontal cursor positions", () => {
    const plot = buildPlotData(rcResult)!;
    const vBounds = computeAxisDataBounds(plot, "V", new Set(["v(out)"]))!;
    expect(vBounds.min).toBeCloseTo(0, 6);
    expect(vBounds.max).toBeCloseTo(4.966, 2);

    const hDefaults = computeDefaultHorizontalPositions(plot, "V", new Set(["v(out)"]));
    expect(hDefaults.y1).toBeCloseTo(vBounds.min + 0.25 * (vBounds.max - vBounds.min), 6);
    expect(hDefaults.y2).toBeCloseTo(vBounds.min + 0.75 * (vBounds.max - vBounds.min), 6);

    const vDefaults = computeDefaultVerticalPositions(plot);
    expect(vDefaults.x1).toBeGreaterThan(plot.xMin);
    expect(vDefaults.x2).toBeGreaterThan(vDefaults.x1);
    expect(vDefaults.x2).toBeLessThanOrEqual(plot.xMax);

    // Flat constant signal pads symmetrically so H1 and H2 remain distinct.
    const flatSim: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.001] },
      traces: [{ name: "v(const)", kind: "voltage", unit: "V", values: [5, 5] }],
    };
    const flatPlot = buildPlotData(flatSim)!;
    const flatDefaults = computeDefaultHorizontalPositions(flatPlot, "V", new Set(["v(const)"]));
    expect(flatDefaults.y2).toBeGreaterThan(flatDefaults.y1);
  });

  it("maps values to pixels and back cleanly for linear, inverted Y, and log X axes", () => {
    // Inverted Y axis: top (0 px) = 5 V, bottom (200 px) = 0 V.
    expect(valueToPixel(5, 0, 5, 0, 200, { invert: true })).toBeCloseTo(0, 6);
    expect(valueToPixel(0, 0, 5, 0, 200, { invert: true })).toBeCloseTo(200, 6);
    expect(valueToPixel(2.5, 0, 5, 10, 200, { invert: true })).toBeCloseTo(110, 6);

    expect(pixelToValue(110, 0, 5, 10, 200, { invert: true })).toBeCloseTo(2.5, 6);
    expect(pixelToValue(-50, 0, 5, 0, 200, { invert: true, clampToBounds: true })).toBeCloseTo(
      5,
      6,
    );
    expect(pixelToValue(300, 0, 5, 0, 200, { invert: true, clampToBounds: true })).toBeCloseTo(
      0,
      6,
    );

    // Log X axis: 10 Hz .. 1000 Hz over 400 px -> 100 Hz is at 200 px.
    expect(valueToPixel(100, 10, 1000, 0, 400, { log: true })).toBeCloseTo(200, 6);
    expect(pixelToValue(200, 10, 1000, 0, 400, { log: true })).toBeCloseTo(100, 6);

    // Degenerate spans return null cleanly.
    expect(valueToPixel(1, 5, 5, 0, 200)).toBeNull();
    expect(pixelToValue(50, 0, 5, 0, 0)).toBeNull();
  });

  it("computes horizontal cursor readouts and hides ΔY when axes differ", () => {
    const same = computeHorizontalCursorReadout(1.2, "V", 3.5, "V");
    expect(same).toEqual({
      y1: 1.2,
      y1Unit: "V",
      y2: 3.5,
      y2Unit: "V",
      dy: 2.3,
      deltaUnit: "V",
    });

    const mixed = computeHorizontalCursorReadout(3.3, "V", 0.012, "A");
    expect(mixed.dy).toBeNull();
    expect(mixed.deltaUnit).toBeNull();
  });

  it("computes crosshair readouts, 1/ΔX frequency, and ΔY/ΔX slope", () => {
    const plot = buildPlotData(rcResult)!;
    const sameAxis = computeCrossCursorReadout(plot, 0.001, 1.0, "V", 0.003, 6.0, "V");
    expect(sameAxis.dx).toBeCloseTo(0.002, 8);
    expect(sameAxis.freqHz).toBeCloseTo(500, 6);
    expect(sameAxis.dy).toBeCloseTo(5.0, 8);
    expect(sameAxis.deltaYUnit).toBe("V");
    expect(sameAxis.slope).toBeCloseTo(2500, 6);
    expect(sameAxis.slopeUnit).toBe("V/s");
    expect(formatSlope(sameAxis.slope, sameAxis.deltaYUnit, plot.xUnit)).toMatch(
      /^\+2[.,]5 kV\/s$/,
    );

    // Zero ΔX produces null freqHz and null slope.
    const zeroDx = computeCrossCursorReadout(plot, 0.002, 1.0, "V", 0.002, 4.0, "V");
    expect(zeroDx.freqHz).toBeNull();
    expect(zeroDx.slope).toBeNull();
    expect(formatSlope(zeroDx.slope, zeroDx.deltaYUnit, plot.xUnit)).toBe("—");

    // Different Y axes produce null ΔY and null slope.
    const diffAxis = computeCrossCursorReadout(plot, 0.001, 3.3, "V", 0.003, 0.01, "A");
    expect(diffAxis.dy).toBeNull();
    expect(diffAxis.deltaYUnit).toBeNull();
    expect(diffAxis.slope).toBeNull();
    expect(formatSlope(diffAxis.slope, diffAxis.deltaYUnit, plot.xUnit)).toBe("—");

    // DC sweep slope uses V/V or A/V.
    const dcPlot = buildPlotData(dcResult)!;
    const dcCross = computeCrossCursorReadout(dcPlot, 2, 0.001, "A", 6, 0.005, "A");
    expect(dcCross.freqHz).toBeNull();
    expect(dcCross.slope).toBeCloseTo(0.001, 8);
    expect(dcCross.slopeUnit).toBe("A/V");
    expect(formatSlope(dcCross.slope, dcCross.deltaYUnit, dcPlot.xUnit)).toMatch(/^\+1 mA\/V$/);
  });

  it("hit-tests vertical lines, horizontal lines, and cross intersections with correct hover cursors", () => {
    const c1 = { xPos: 100, yPos: 80 };
    const c2 = { xPos: 250, yPos: 180 };

    // Vertical mode.
    expect(hitTestCursors(104, 150, "vertical", c1, c2)).toEqual({ which: "c1", axis: "x" });
    expect(hitTestCursors(245, 20, "vertical", c1, c2)).toEqual({ which: "c2", axis: "x" });
    expect(hitTestCursors(150, 80, "vertical", c1, c2)).toBeNull();

    // Horizontal mode.
    expect(hitTestCursors(10, 83, "horizontal", c1, c2)).toEqual({ which: "c1", axis: "y" });
    expect(hitTestCursors(300, 175, "horizontal", c1, c2)).toEqual({ which: "c2", axis: "y" });
    expect(hitTestCursors(100, 130, "horizontal", c1, c2)).toBeNull();

    // Cross mode: intersection wins over individual line when within threshold of both.
    const hitCross = hitTestCursors(103, 84, "cross", c1, c2);
    expect(hitCross).toEqual({ which: "c1", axis: "xy" });
    expect(hoverCursorForHit(hitCross)).toBe("move");

    const hitVert = hitTestCursors(252, 40, "cross", c1, c2);
    expect(hitVert).toEqual({ which: "c2", axis: "x" });
    expect(hoverCursorForHit(hitVert)).toBe("ew-resize");

    const hitHoriz = hitTestCursors(40, 177, "cross", c1, c2);
    expect(hitHoriz).toEqual({ which: "c2", axis: "y" });
    expect(hoverCursorForHit(hitHoriz)).toBe("ns-resize");

    expect(hitTestCursors(180, 120, "cross", c1, c2)).toBeNull();
    expect(hoverCursorForHit(null)).toBe("");

    // Clipped/missing axis (null yPos) still allows grabbing the visible vertical line.
    expect(hitTestCursors(101, 80, "cross", { xPos: 100, yPos: null }, c2)).toEqual({
      which: "c1",
      axis: "x",
    });
  });

  it("formats axis labels uniformly for calculus units (#171)", () => {
    expect(axisLabelForUnit("V/s")).toBe("Pente (V/s)");
    expect(axisLabelForUnit("A/s")).toBe("Pente (A/s)");
    expect(axisLabelForUnit("W/s")).toBe("Pente (W/s)");
    expect(axisLabelForUnit("V·s")).toBe("Flux (V·s)");
    expect(axisLabelForUnit("A·s")).toBe("Charge (A·s)");
    expect(axisLabelForUnit("J")).toBe("Énergie (J)");
  });

  it("keeps log X range tight on floating-point overshoot instead of adding an empty decade (#585)", () => {
    // Reproduce a 25 pts/decade geometric sweep from 10 Hz to 100 kHz where float rounding
    // makes the final frequency slightly exceed 100_000 (e.g. 100_000.0000001).
    const step = 10 ** (1 / 25);
    let f = 10;
    for (let i = 0; i < 100; i++) f *= step;
    expect(f).toBeGreaterThan(100_000);
    expect(f).toBeLessThan(100_001);

    const [lo, hi] = computeLogXRange(10, f);
    expect(lo).toBe(10);
    expect(hi).toBe(f);
    expect(hi!).toBeLessThan(100_001);

    // Non-decade sweeps and arbitrary zoomed bounds stay exact without clipping or padding.
    expect(computeLogXRange(20, 20_000)).toEqual([20, 20_000]);
    expect(computeLogXRange(20_000, 20)).toEqual([20, 20_000]);
    expect(computeLogXRange(34.72, 1842.5)).toEqual([34.72, 1842.5]);
    expect(computeLogXRange(1000, 1000)).toEqual([100, 10_000]);
    expect(computeLogXRange(0, 1000)).toEqual([100, 1000]);
    expect(computeLogXRange(-5, 1000)).toEqual([100, 1000]);
    expect(computeLogXRange(-10, -1)).toEqual([null, null]);
    expect(computeLogXRange(0, 0)).toEqual([null, null]);
    expect(computeLogXRange(null, 1000)).toEqual([null, null]);
  });

  it("computes exact decade-aligned log axis splits without an extra decade (#585)", () => {
    const splits = computeLogAxisSplits(10, 100_000.0000001);
    expect(splits[0]).toBe(10);
    expect(splits[splits.length - 1]).toBe(100_000);
    expect(splits).not.toContain(1_000_000);
    expect(splits).toContain(100);
    expect(splits).toContain(1000);
    expect(splits).toContain(10_000);

    // Slight undershoot at start or overshoot at end still includes exact decade ticks.
    const tolSplits = computeLogAxisSplits(9.999999999, 100_000.0000001);
    expect(tolSplits[0]).toBe(10);
    expect(tolSplits[tolSplits.length - 1]).toBe(100_000);

    // Arbitrary zoomed range keeps exact decade ticks (100, 1000) instead of drifting to 105, 210...
    const zoomedSplits = computeLogAxisSplits(34.72, 1842.5);
    expect(zoomedSplits[0]).toBe(40);
    expect(zoomedSplits).toContain(100);
    expect(zoomedSplits).toContain(1000);
    expect(zoomedSplits[zoomedSplits.length - 1]).toBe(1000);

    // Non-decade sweep 20 Hz .. 20 kHz
    const audioSplits = computeLogAxisSplits(20, 20_000);
    expect(audioSplits[0]).toBe(20);
    expect(audioSplits[audioSplits.length - 1]).toBe(20_000);

    // Sub-decade narrow zoom falls back to endpoints when no 1..9 * 10^k tick lies inside.
    expect(computeLogAxisSplits(1200, 1500)).toEqual([1200, 1500]);
    expect(computeLogAxisSplits(0, 100)).toEqual([]);
  });
});

describe("toggleIsolateTrace (#607)", () => {
  const all = ["v(in)", "v(out)", "i(R1)", "i(C1)"];

  it("isolates a trace on first double-click and restores the exact previous subset on second", () => {
    const initial = new Set(["v(in)", "v(out)"]);
    const first = toggleIsolateTrace(initial, "v(out)", all, null);
    expect([...first.visibleNames]).toEqual(["v(out)"]);
    expect([...first.previousSnapshot!]).toEqual(["v(in)", "v(out)"]);

    const second = toggleIsolateTrace(first.visibleNames, "v(out)", all, first.previousSnapshot);
    expect([...second.visibleNames]).toEqual(["v(in)", "v(out)"]);
    expect(second.previousSnapshot).toBeNull();
  });

  it("preserves the original snapshot when isolating another trace while already isolated", () => {
    const initial = new Set(["v(in)", "v(out)", "i(R1)"]);
    const iso1 = toggleIsolateTrace(initial, "v(in)", all, null);
    expect([...iso1.visibleNames]).toEqual(["v(in)"]);

    const iso2 = toggleIsolateTrace(iso1.visibleNames, "i(C1)", all, iso1.previousSnapshot);
    expect([...iso2.visibleNames]).toEqual(["i(C1)"]);
    expect([...iso2.previousSnapshot!]).toEqual(["v(in)", "v(out)", "i(R1)"]);

    const restored = toggleIsolateTrace(iso2.visibleNames, "i(C1)", all, iso2.previousSnapshot);
    expect([...restored.visibleNames]).toEqual(["v(in)", "v(out)", "i(R1)"]);
    expect(restored.previousSnapshot).toBeNull();
  });

  it("filters restored snapshot to existing traces and falls back to all traces when identical or empty", () => {
    // Snapshot contains a trace that disappeared on re-simulation; remaining subset is still restored.
    const partial = toggleIsolateTrace(
      new Set(["v(out)"]),
      "v(out)",
      ["v(out)", "i(R1)", "v(new)"],
      new Set(["v(removed)", "v(out)", "i(R1)"]),
    );
    expect([...partial.visibleNames]).toEqual(["v(out)", "i(R1)"]);
    expect(partial.previousSnapshot).toBeNull();

    // Snapshot filtered to only the isolated trace falls back to all traces.
    const identical = toggleIsolateTrace(
      new Set(["v(out)"]),
      "v(out)",
      ["v(out)", "v(new)"],
      new Set(["v(removed)", "v(out)"]),
    );
    expect([...identical.visibleNames]).toEqual(["v(out)", "v(new)"]);
    expect(identical.previousSnapshot).toBeNull();

    // Empty or missing snapshot falls back to all traces.
    const empty = toggleIsolateTrace(new Set(["v(out)"]), "v(out)", all, new Set());
    expect([...empty.visibleNames]).toEqual(all);
    expect(empty.previousSnapshot).toBeNull();

    const missing = toggleIsolateTrace(new Set(["v(out)"]), "v(out)", all, null);
    expect([...missing.visibleNames]).toEqual(all);
    expect(missing.previousSnapshot).toBeNull();
  });

  it("is a no-op on a single-trace circuit or unknown trace name", () => {
    const single = toggleIsolateTrace(new Set(["v(out)"]), "v(out)", ["v(out)"], null);
    expect([...single.visibleNames]).toEqual(["v(out)"]);
    expect(single.previousSnapshot).toBeNull();

    const unknown = toggleIsolateTrace(new Set(["v(in)", "v(out)"]), "v(missing)", all, null);
    expect([...unknown.visibleNames]).toEqual(["v(in)", "v(out)"]);
    expect(unknown.previousSnapshot).toBeNull();
  });
});

describe("computeBodeMeasurements (#606)", () => {
  it("finds the -3 dB cutoff near 1 kHz on the lowpass_ac fixture in both dB and linear modes", () => {
    const bodeDb = buildBodePlotData(acResult, "db")!;
    const measDb = computeBodeMeasurements(bodeDb, new Set(["v(in)", "v(out)"]));
    expect(measDb.map((m) => m.name)).toEqual(["v(in)", "v(out)"]);

    const vIn = measDb[0]!;
    expect(vIn.maxGainDb).toBeCloseTo(0, 4);
    expect(vIn.cutoffFreqsHz).toEqual([]);
    expect(vIn.bandwidthHz).toBeNull();

    const vOut = measDb[1]!;
    expect(vOut.maxGainDb).toBeCloseTo(0, 2);
    expect(vOut.cutoffFreqsHz).toHaveLength(1);
    expect(vOut.cutoffFreqsHz[0]!).toBeGreaterThan(990);
    expect(vOut.cutoffFreqsHz[0]!).toBeLessThan(1010);
    expect(vOut.bandwidthHz).toBeNull();

    // Linear (V/V) Bode dataset yields identical dB measurements.
    const bodeLin = buildBodePlotData(acResult, "linear")!;
    const measLin = computeBodeMeasurements(bodeLin, new Set(["v(out)"]));
    expect(measLin).toHaveLength(1);
    expect(measLin[0]!.maxGainDb).toBeCloseTo(vOut.maxGainDb!, 6);
    expect(measLin[0]!.cutoffFreqsHz[0]).toBeCloseTo(vOut.cutoffFreqsHz[0]!, 4);
  });

  it("finds two -3 dB cutoffs and bandwidth f2 - f1 on a synthetic bandpass filter", () => {
    // 2nd-order bandpass H(jw) = (j*w/w0 / Q) / (1 - (w/w0)^2 + j*w/w0 / Q) with f0 = 1 kHz, Q = 1.
    // Exact -3 dB cutoffs satisfy f2 - f1 = f0 / Q = 1000 Hz (f1 ≈ 618.03 Hz, f2 ≈ 1618.03 Hz).
    const f0 = 1000;
    const q = 1;
    const freqs: number[] = [];
    const reVals: number[] = [];
    const imVals: number[] = [];
    for (let i = 0; i <= 200; i++) {
      const f = 10 * 10 ** ((i / 200) * 4); // 10 Hz .. 100 kHz
      const u = f / f0;
      const denomRe = 1 - u * u;
      const denomIm = u / q;
      const denomMag2 = denomRe * denomRe + denomIm * denomIm;
      // H = (j * denomIm) / (denomRe + j * denomIm)
      const hRe = (denomIm * denomIm) / denomMag2;
      const hIm = (denomIm * denomRe) / denomMag2;
      freqs.push(f);
      reVals.push(hRe);
      imVals.push(hIm);
    }

    const sim: SimulationResult = {
      analysis: "ac",
      axis: { name: "frequency", unit: "Hz", values: freqs },
      traces: [
        {
          name: "v(bp)",
          kind: "voltage",
          unit: "V",
          net: "bp",
          component_id: null,
          values: reVals,
          imag: imVals,
        },
      ],
    };

    const bode = buildBodePlotData(sim)!;
    const [bp] = computeBodeMeasurements(bode);
    expect(bp).toBeDefined();
    expect(bp!.maxGainDb).toBeCloseTo(0, 2);
    expect(bp!.cutoffFreqsHz).toHaveLength(2);
    const [f1, f2] = bp!.cutoffFreqsHz;
    // Exact -3.000 dB points (10^(-3/20) ≈ 0.70795) sit at ~618.75 Hz and ~1616.17 Hz (vs 618.03/1618.03 at -3.0103 dB).
    expect(f1).toBeGreaterThan(615);
    expect(f1).toBeLessThan(622);
    expect(f2).toBeGreaterThan(1612);
    expect(f2).toBeLessThan(1622);
    expect(bp!.bandwidthHz).toBeCloseTo(f2! - f1!, 6);
    expect(bp!.bandwidthHz).toBeGreaterThan(990);
    expect(bp!.bandwidthHz).toBeLessThan(1005);
  });

  it("returns no cutoffs and null bandwidth for flat gain that never drops by 3 dB", () => {
    const sim: SimulationResult = {
      analysis: "ac",
      axis: { name: "frequency", unit: "Hz", values: [10, 100, 1000, 10000] },
      traces: [
        {
          name: "v(flat)",
          kind: "voltage",
          unit: "V",
          net: "flat",
          component_id: null,
          // Gain stays between 0 dB and -1 dB (never drops by 3 dB).
          values: [1, 0.95, 0.92, 0.9],
          imag: [0, 0, 0, 0],
        },
      ],
    };

    const bode = buildBodePlotData(sim)!;
    const [flat] = computeBodeMeasurements(bode);
    expect(flat!.maxGainDb).toBeCloseTo(0, 6);
    expect(flat!.cutoffFreqsHz).toEqual([]);
    expect(flat!.bandwidthHz).toBeNull();
  });

  it("returns null bandwidth for a notch filter and finds passband around peak with >3 dB ripple or exact zeros (#699)", () => {
    const notchSim: SimulationResult = {
      analysis: "ac",
      axis: { name: "frequency", unit: "Hz", values: [10, 100, 1000, 10000, 100000] },
      traces: [
        {
          name: "v(notch)",
          kind: "voltage",
          unit: "V",
          net: "notch",
          component_id: null,
          // Exact zero at 1 kHz: crosses -3 dB on falling [100..1000] and rising [1000..10000].
          values: [1, 1, 0, 1, 1],
          imag: [0, 0, 0, 0, 0],
        },
      ],
    };
    const [notch] = computeBodeMeasurements(buildBodePlotData(notchSim)!);
    expect(notch!.cutoffFreqsHz).toHaveLength(2);
    expect(notch!.bandwidthHz).toBeNull();

    const rippleBandpass: SimulationResult = {
      analysis: "ac",
      axis: {
        name: "frequency",
        unit: "Hz",
        values: [10, 100, 300, 500, 1000, 2000, 10000],
      },
      traces: [
        {
          name: "v(bp)",
          kind: "voltage",
          unit: "V",
          net: "bp",
          component_id: null,
          // Side lobe above -3 dB around 100 Hz, main peak (1.0) at 1000 Hz bounded by [500..2000].
          values: [0.1, 0.8, 0.5, 0.85, 1.0, 0.85, 0],
          imag: [0, 0, 0, 0, 0, 0, 0],
        },
      ],
    };
    const [ripple] = computeBodeMeasurements(buildBodePlotData(rippleBandpass)!);
    expect(ripple!.cutoffFreqsHz).toHaveLength(4);
    expect(ripple!.cutoffFreqsHz[2]).toBeGreaterThan(300);
    expect(ripple!.cutoffFreqsHz[2]).toBeLessThan(500);
    expect(ripple!.cutoffFreqsHz[3]).toBeGreaterThan(2000);
    expect(ripple!.bandwidthHz).toBeCloseTo(
      ripple!.cutoffFreqsHz[3]! - ripple!.cutoffFreqsHz[2]!,
      6,
    );

    const linCurrentBode = buildBodePlotData(acResult, "linear")!;
    const [curMeas] = computeBodeMeasurements(linCurrentBode, new Set(["i(R1)"]));
    expect(curMeas!.name).toBe("i(R1)");
    expect(curMeas!.cutoffFreqsHz).toHaveLength(1);
    expect(curMeas!.cutoffFreqsHz[0]!).toBeGreaterThan(990);
    expect(curMeas!.cutoffFreqsHz[0]!).toBeLessThan(1010);
  });
});

describe("layoutTopCursorBadges (#660)", () => {
  it("centers well-separated badges on their cursor X and clamps single/edge badges inside plot bounds", () => {
    const mid = layoutTopCursorBadges({ xPos: 100, width: 24 }, { xPos: 300, width: 24 }, 0, 400);
    expect(mid.c1).toEqual({ x: 88, width: 24 });
    expect(mid.c2).toEqual({ x: 288, width: 24 });

    const edges = layoutTopCursorBadges({ xPos: 2, width: 24 }, { xPos: 398, width: 24 }, 0, 400);
    expect(edges.c1).toEqual({ x: 0, width: 24 });
    expect(edges.c2).toEqual({ x: 376, width: 24 });

    const single = layoutTopCursorBadges(
      { xPos: null, width: 24 },
      { xPos: 65, width: 24 },
      60,
      400,
    );
    expect(single.c1).toBeNull();
    expect(single.c2).toEqual({ x: 60, width: 24 });
  });

  it("separates close C1 and C2 badges symmetrically side by side without overlapping", () => {
    const close = layoutTopCursorBadges(
      { xPos: 100, width: 24 },
      { xPos: 102, width: 24 },
      0,
      400,
      2,
    );
    expect(close.c1).toEqual({ x: 76, width: 24 });
    expect(close.c2).toEqual({ x: 102, width: 24 });
    expect(close.c1!.x + close.c1!.width).toBeLessThanOrEqual(close.c2!.x);

    // When C2 is to the left of C1, C2 stays on the left and C1 moves to the right.
    const reversed = layoutTopCursorBadges(
      { xPos: 102, width: 24 },
      { xPos: 100, width: 24 },
      0,
      400,
      2,
    );
    expect(reversed.c2).toEqual({ x: 76, width: 24 });
    expect(reversed.c1).toEqual({ x: 102, width: 24 });
    expect(reversed.c2!.x + reversed.c2!.width).toBeLessThanOrEqual(reversed.c1!.x);
  });

  it("keeps separated close badges inside [left, left + plotWidth] at both edges", () => {
    const leftEdge = layoutTopCursorBadges(
      { xPos: 60, width: 24 },
      { xPos: 62, width: 24 },
      60,
      400,
      2,
    );
    expect(leftEdge.c1).toEqual({ x: 60, width: 24 });
    expect(leftEdge.c2).toEqual({ x: 86, width: 24 });
    expect(leftEdge.c1!.x + leftEdge.c1!.width).toBeLessThanOrEqual(leftEdge.c2!.x);

    const rightEdge = layoutTopCursorBadges(
      { xPos: 458, width: 24 },
      { xPos: 460, width: 24 },
      60,
      400,
      2,
    );
    expect(rightEdge.c1).toEqual({ x: 410, width: 24 });
    expect(rightEdge.c2).toEqual({ x: 436, width: 24 });
    expect(rightEdge.c1!.x + rightEdge.c1!.width).toBeLessThanOrEqual(rightEdge.c2!.x);
    expect(rightEdge.c2!.x + rightEdge.c2!.width).toBeLessThanOrEqual(460);
  });
});

describe("multi-step .step parameter & temperature sweeps (#608, #611)", () => {
  const acStepResult = acStepResultJson as SimulationResult;

  it("expands shared/fixtures/lowpass_ac/result_step.json into 3 Bode curves per signal with distinct cutoffs", () => {
    expect(isSteppedResult(acStepResult)).toBe(true);
    expect(formatStepValue(1e-7, acStepResult.sweep)).toBe("100 nF");
    expect(formatStepLabel(1e-7, acStepResult.sweep)).toBe("C1 = 100 nF");

    const bode = buildBodePlotData(acStepResult, "db")!;
    expect(bode).not.toBeNull();
    expect(bode.gain.series.map((s) => s.name)).toEqual([
      "v(in) (C1 = 100 nF)",
      expect.stringMatching(/^v\(in\) \(C1 = 159[.,]15 nF\)$/),
      "v(in) (C1 = 330 nF)",
      "v(out) (C1 = 100 nF)",
      expect.stringMatching(/^v\(out\) \(C1 = 159[.,]15 nF\)$/),
      "v(out) (C1 = 330 nF)",
      "i(V1) (C1 = 100 nF)",
      expect.stringMatching(/^i\(V1\) \(C1 = 159[.,]15 nF\)$/),
      "i(V1) (C1 = 330 nF)",
      "i(R1) (C1 = 100 nF)",
      expect.stringMatching(/^i\(R1\) \(C1 = 159[.,]15 nF\)$/),
      "i(R1) (C1 = 330 nF)",
      "i(C1) (C1 = 100 nF)",
      expect.stringMatching(/^i\(C1\) \(C1 = 159[.,]15 nF\)$/),
      "i(C1) (C1 = 330 nF)",
    ]);
    expect(bode.gain.series[3]?.baseName).toBe("v(out)");
    expect(bode.gain.series[3]?.stepIndex).toBe(0);
    expect(bode.gain.series[5]?.stepIndex).toBe(2);
    // All 3 v(out) step series get distinct colors.
    expect(new Set(bode.gain.series.slice(3, 6).map((s) => s.color)).size).toBe(3);

    const outNames = new Set(
      bode.gain.series.filter((s) => s.baseName === "v(out)").map((s) => s.name),
    );
    const meas = computeBodeMeasurements(bode, outNames);
    expect(meas).toHaveLength(3);
    // Larger C1 -> lower RC cutoff frequency (~1591 Hz, ~1000 Hz, ~482 Hz).
    const cutoffs = meas.map((m) => m.cutoffFreqsHz[0]!);
    expect(cutoffs[0]).toBeGreaterThan(1500);
    expect(cutoffs[1]).toBeGreaterThan(950);
    expect(cutoffs[1]).toBeLessThan(1050);
    expect(cutoffs[2]).toBeLessThan(520);

    const bodeCsv = buildBodeCsv(bode, outNames)!;
    expect(bodeCsv.split("\n")[0]).toContain("v(out) (C1 = 100 nF) Gain (dB)");
    const rawCsv = buildRawCsv(acStepResult)!;
    const rawHeader = rawCsv.split("\n")[0]!;
    expect(rawHeader).toContain("v(out) (C1 = 100 nF) Re (V)");
    expect(rawHeader).toContain("v(out) (C1 = 330 nF) Im (V)");

    const linBode = buildBodePlotData(acStepResult, "linear")!;
    expect(linBode.gain.series[3]?.unit).toBe("V/V");
  });

  it("aligns adaptive step axes, resamples series cleanly, and disambiguates colliding step labels", () => {
    const identical = alignStepAxes([
      [0, 1, 2],
      [0, 1, 2],
    ]);
    expect(identical).toEqual([0, 1, 2]);

    const grid = alignStepAxes([
      [0, 1e-12, 1, 2],
      [0, 0.5, 2],
    ]);
    // Keeps tiny 1e-12 step distinct from 0 instead of collapsing it across span=2.
    expect(grid).toEqual([0, 1e-12, 0.5, 1, 2]);
    expect(resampleSeriesToAxis([0, 0.5, 2], [0, 1, 4], grid)).toEqual([0, 2e-12, 1, 2, 4]);
    // Out-of-bounds points become null gaps.
    expect(resampleSeriesToAxis([0.5, 1], [10, 20], [0, 0.5, 0.75, 1, 2])).toEqual([
      null,
      10,
      15,
      20,
      null,
    ]);
    // Log interpolation at geometric midpoint sqrt(10 * 1000) = 100.
    expect(resampleSeriesToAxis([10, 1000], [0, 20], [10, 100, 1000], true)[1]).toBeCloseTo(10, 9);

    const sweep = { target: "component" as const, component_id: "r1", name: "R1", unit: "Ω" };
    expect(buildStepLabels([{ value: 1000.1 }, { value: 1000.2 }], sweep)).toEqual([
      expect.stringMatching(/^R1 = 1[.,]0001 kΩ$/),
      expect.stringMatching(/^R1 = 1[.,]0002 kΩ$/),
    ]);
    expect(buildStepLabels([{ value: 1000 }, { value: 1000 }], sweep)).toEqual([
      "R1 = 1 kΩ #1",
      "R1 = 1 kΩ #2",
    ]);
  });

  it("aligns adaptive .tran steps, derives probes, handles equations/missing stepValues, and reverses descending .dc", () => {
    const stepTran: SimulationResult = {
      analysis: "tran",
      sweep: { target: "component", component_id: "r1", name: "R1", unit: "Ω" },
      axis: { name: "time", unit: "s", values: [0, 0.001, 0.002] },
      traces: [
        { name: "v(in)", kind: "voltage", unit: "V", net: "in", values: [5, 5, 5], imag: null },
        { name: "v(out)", kind: "voltage", unit: "V", net: "out", values: [0, 2, 4], imag: null },
        {
          name: "i(R1)",
          kind: "current",
          unit: "A",
          component_id: "r1",
          values: [0.005, 0.003, 0.001],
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
              values: [0, 2, 4],
              imag: null,
            },
            {
              name: "i(R1)",
              kind: "current",
              unit: "A",
              component_id: "r1",
              values: [0.005, 0.003, 0.001],
              imag: null,
            },
          ],
        },
        {
          value: 2000,
          axis: { name: "time", unit: "s", values: [0, 0.0005, 0.002] },
          traces: [
            { name: "v(in)", kind: "voltage", unit: "V", net: "in", values: [5, 5, 5], imag: null },
            {
              name: "v(out)",
              kind: "voltage",
              unit: "V",
              net: "out",
              values: [0, 0.5, 2],
              imag: null,
            },
            {
              name: "i(R1)",
              kind: "current",
              unit: "A",
              component_id: "r1",
              values: [0.0025, 0.00225, 0.0015],
              imag: null,
            },
          ],
        },
      ],
    };

    const probes: Probe[] = [
      { trace: "v(out)", kind: "voltage", at: { wire: "w1" } },
      {
        kind: "power",
        trace: "p(R1)",
        at: { component: "r1" },
        componentName: "R1",
        terms: [
          { voltage: "v(in)", current: "i(R1)", sign: 1 },
          { voltage: "v(out)", current: "i(R1)", sign: -1 },
        ],
      },
    ];
    const aug = withDerivedProbes(stepTran, probes);
    expect(aug.steps![0]!.traces?.some((t) => t.name === "p(R1)")).toBe(true);
    expect(aug.steps![1]!.traces?.some((t) => t.name === "p(R1)")).toBe(true);

    // Passing one computed trace with stepValues AND one without stepValues must not zero out points.
    const plot = buildPlotData(aug, [
      {
        name: "v(in) - v(out)",
        unit: "V",
        values: [5, 3, 1],
        stepValues: [
          [5, 3, 1],
          [5, 4.5, 3],
        ],
      },
      {
        name: "ref",
        unit: "V",
        values: [2.5, 2.5, 2.5],
      },
    ])!;
    expect(plot).not.toBeNull();
    expect(plot.xValues).toEqual([0, 0.0005, 0.001, 0.002]);

    const eqStep1 = plot.series.find((s) => s.name === "v(in) - v(out) (R1 = 2 kΩ)")!;
    expect(eqStep1.isEquation).toBe(true);
    expect(plot.data[eqStep1.seriesIndex]).toEqual([5, 4.5, 4, 3]);

    const refSingle = plot.series.find((s) => s.name === "ref")!;
    expect(plot.data[refSingle.seriesIndex]).toEqual([2.5, 2.5, 2.5, 2.5]);

    expect([...activeProbeNames(plot.series, ["v(out)"])]).toEqual([
      "v(out) (R1 = 1 kΩ)",
      "v(out) (R1 = 2 kΩ)",
    ]);

    const rawCsv = buildRawCsv(stepTran)!;
    expect(rawCsv.split("\n")).toHaveLength(5);
    expect(rawCsv.split("\n")[0]).toContain("v(out) (R1 = 2 kΩ) (V)");

    const descDc: SimulationResult = {
      analysis: "dc",
      sweep: { target: "component", component_id: "r1", name: "R1", unit: "Ω" },
      axis: { name: "V1", unit: "V", values: [5, 0] },
      traces: [
        { name: "v(out)", kind: "voltage", unit: "V", net: "out", values: [2.5, 0], imag: null },
      ],
      steps: [
        {
          value: 1000,
          axis: { name: "V1", unit: "V", values: [5, 0] },
          traces: [
            {
              name: "v(out)",
              kind: "voltage",
              unit: "V",
              net: "out",
              values: [2.5, 0],
              imag: null,
            },
          ],
        },
        {
          value: 2000,
          axis: { name: "V1", unit: "V", values: [5, 0] },
          traces: [
            { name: "v(out)", kind: "voltage", unit: "V", net: "out", values: [4, 0], imag: null },
          ],
        },
      ],
    };
    const dcPlot = buildPlotData(descDc)!;
    expect(dcPlot.xValues).toEqual([0, 5]);
    expect(dcPlot.data[1]).toEqual([0, 2.5]);
    expect(dcPlot.data[2]).toEqual([0, 4]);
  });

  it("builds stepped .op curves sorted by temperature, computes V/°C slope, parses °C/F/H, and exports table CSV", () => {
    const tempOp: SimulationResult = {
      analysis: "op",
      sweep: { target: "temperature", component_id: null, name: "temp", unit: "°C" },
      axis: null,
      traces: [{ name: "v(d)", kind: "voltage", unit: "V", net: "d", values: [0.48], imag: null }],
      steps: [
        {
          value: 125,
          axis: null,
          traces: [
            { name: "v(d)", kind: "voltage", unit: "V", net: "d", values: [0.48], imag: null },
            {
              name: "i(D1)",
              kind: "current",
              unit: "A",
              component_id: "d1",
              values: [0.004],
              imag: null,
            },
          ],
        },
        {
          value: -40,
          axis: null,
          traces: [
            { name: "v(d)", kind: "voltage", unit: "V", net: "d", values: [0.81], imag: null },
            {
              name: "i(D1)",
              kind: "current",
              unit: "A",
              component_id: "d1",
              values: [0.002],
              imag: null,
            },
          ],
        },
        {
          value: 25,
          axis: null,
          traces: [
            { name: "v(d)", kind: "voltage", unit: "V", net: "d", values: [0.68], imag: null },
            {
              name: "i(D1)",
              kind: "current",
              unit: "A",
              component_id: "d1",
              values: [0.003],
              imag: null,
            },
          ],
        },
      ],
    };

    expect(sortSteppedEntries(tempOp.steps!).map((e) => e.step.value)).toEqual([-40, 25, 125]);
    expect(formatStepSeriesName("v(d)", "T = 25 °C")).toBe("v(d) (T = 25 °C)");
    expect(axisLabelForUnit("°C")).toBe("Température (°C)");

    const plot = buildSteppedOpPlotData(tempOp, [
      { name: "v(d)*i(D1)", unit: "W", values: [0.00162, 0.00204, 0.00192] },
    ])!;
    expect(plot).not.toBeNull();
    expect(plot.xUnit).toBe("°C");
    expect(plot.xLabel).toBe("Température (°C)");
    expect(plot.xValues).toEqual([-40, 25, 125]);
    expect(plot.data[1]).toEqual([0.81, 0.68, 0.48]);

    // -2 mV/°C diode temperature coefficient via crosshair readout.
    const cross = computeCrossCursorReadout(plot, -40, 0.81, "V", 125, 0.48, "V");
    expect(cross.slopeUnit).toBe("V/°C");
    expect(cross.slope).toBeCloseTo(-0.002, 6);
    expect(formatSlope(cross.slope, "V", plot.xUnit)).toBe("-2 mV/°C");

    // Stepped .op CSV has Grandeur,Unité and ascending temperature step columns.
    const opCsv = buildOpCsv(tempOp)!;
    const lines = opCsv.split("\n");
    expect(lines[0]).toBe("Grandeur,Unité,T = -40 °C,T = 25 °C,T = 125 °C");
    expect(lines[1]).toBe("v(d),V,0.81,0.68,0.48");

    // Cursor input parsing handles °C, F, H without breaking bare femto `10f` on time axes.
    expect(parseCursorInput("25°C", { xUnit: "°C", yUnits: ["V", "A"] })).toEqual({
      kind: "x",
      value: 25,
    });
    expect(parseCursorInput("-40 °C", { xUnit: "°C", yUnits: ["V"] })).toEqual({
      kind: "x",
      value: -40,
    });
    expect("error" in parseCursorInput("5m°C", { xUnit: "°C", yUnits: ["V"] })).toBe(true);
    expect(parseCursorInput("100nF", { xUnit: "F", yUnits: ["V"] })).toEqual({
      kind: "x",
      value: 1e-7,
    });
    expect(parseCursorInput("10mH", { xUnit: "H", yUnits: ["V"] })).toEqual({
      kind: "x",
      value: 0.01,
    });
    expect(parseCursorInput("10f", { xUnit: "s", yUnits: ["V", "A"] })).toEqual({
      kind: "x",
      value: 1e-14,
    });
  });

  it("derives differential and power probes in stepped .op, aligns stepped colorForTrace, and builds FFT options", () => {
    const probes: Probe[] = [
      {
        kind: "voltage",
        trace: "v(in)",
        minus: { trace: "v(out)", at: { wire: "w2" } },
        at: { wire: "w1" },
      },
      {
        kind: "power",
        trace: "p(R1)",
        at: { component: "r1" },
        componentName: "R1",
        terms: [
          { voltage: "v(in)", current: "i(R1)", sign: 1 },
          { voltage: "v(out)", current: "i(R1)", sign: -1 },
        ],
      },
    ];

    const unsteppedOp = dividerOpResult as SimulationResult;
    expect(withDerivedProbes(unsteppedOp, probes)).toBe(unsteppedOp);

    const steppedOp: SimulationResult = {
      analysis: "op",
      sweep: { target: "component", component_id: "r1", name: "R1", unit: "Ω" },
      axis: null,
      traces: [
        { name: "v(in)", kind: "voltage", unit: "V", net: "in", values: [5], imag: null },
        { name: "v(out)", kind: "voltage", unit: "V", net: "out", values: [2.5], imag: null },
        {
          name: "i(R1)",
          kind: "current",
          unit: "A",
          component_id: "r1",
          values: [0.0025],
          imag: null,
        },
      ],
      steps: [
        {
          value: 1000,
          axis: null,
          traces: [
            { name: "v(in)", kind: "voltage", unit: "V", net: "in", values: [5], imag: null },
            { name: "v(out)", kind: "voltage", unit: "V", net: "out", values: [2.5], imag: null },
            {
              name: "i(R1)",
              kind: "current",
              unit: "A",
              component_id: "r1",
              values: [0.0025],
              imag: null,
            },
          ],
        },
        {
          value: 2000,
          axis: null,
          traces: [
            { name: "v(in)", kind: "voltage", unit: "V", net: "in", values: [5], imag: null },
            { name: "v(out)", kind: "voltage", unit: "V", net: "out", values: [3], imag: null },
            {
              name: "i(R1)",
              kind: "current",
              unit: "A",
              component_id: "r1",
              values: [0.001],
              imag: null,
            },
          ],
        },
      ],
    };

    const augOp = withDerivedProbes(steppedOp, probes);
    const opPlot = buildSteppedOpPlotData(augOp)!;
    const diffSeries = opPlot.series.find((s) => s.name === "v(in) - v(out)")!;
    const powerSeries = opPlot.series.find((s) => s.name === "p(R1)")!;
    expect(opPlot.data[diffSeries.seriesIndex]).toEqual([2.5, 2]);
    expect(opPlot.data[powerSeries.seriesIndex]![0]).toBeCloseTo(0.00625, 9);
    expect(opPlot.data[powerSeries.seriesIndex]![1]).toBeCloseTo(0.002, 9);
    expect(colorForTrace(steppedOp, probes, "v(out)")).toBe(
      opPlot.series.find((s) => s.name === "v(out)")!.color,
    );
    expect(colorForTrace(steppedOp, probes, "p(R1)")).toBe(powerSeries.color);

    const bode = buildBodePlotData(acStepResult, "db")!;
    for (const base of ["v(in)", "v(out)", "i(R1)"]) {
      const firstStepSeries = bode.gain.series.find(
        (s) => s.baseName === base && s.stepIndex === 0,
      )!;
      expect(colorForTrace(acStepResult, [], base)).toBe(firstStepSeries.color);
    }

    const stepTran: SimulationResult = {
      analysis: "tran",
      sweep: { target: "component", component_id: "r1", name: "R1", unit: "Ω" },
      axis: { name: "time", unit: "s", values: [0, 0.001, 0.002] },
      traces: [
        { name: "v(in)", kind: "voltage", unit: "V", net: "in", values: [5, 5, 5], imag: null },
        { name: "v(out)", kind: "voltage", unit: "V", net: "out", values: [0, 2, 4], imag: null },
        {
          name: "i(R1)",
          kind: "current",
          unit: "A",
          component_id: "r1",
          values: [0.005, 0.003, 0.001],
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
              values: [0, 2, 4],
              imag: null,
            },
            {
              name: "i(R1)",
              kind: "current",
              unit: "A",
              component_id: "r1",
              values: [0.005, 0.003, 0.001],
              imag: null,
            },
          ],
        },
        {
          value: 2000,
          axis: { name: "time", unit: "s", values: [0, 0.0005, 0.002] },
          traces: [
            { name: "v(in)", kind: "voltage", unit: "V", net: "in", values: [5, 5, 5], imag: null },
            {
              name: "v(out)",
              kind: "voltage",
              unit: "V",
              net: "out",
              values: [0, 0.5, 2],
              imag: null,
            },
            {
              name: "i(R1)",
              kind: "current",
              unit: "A",
              component_id: "r1",
              values: [0.0025, 0.00225, 0.0015],
              imag: null,
            },
          ],
        },
      ],
    };
    const tranPlot = buildPlotData(withDerivedProbes(stepTran, probes))!;
    expect(colorForTrace(stepTran, probes, "v(out)")).toBe(
      tranPlot.series.find((s) => s.baseName === "v(out)" && s.stepIndex === 0)!.color,
    );
    expect(colorForTrace(stepTran, probes, "p(R1)")).toBe(
      tranPlot.series.find((s) => s.baseName === "p(R1)" && s.stepIndex === 0)!.color,
    );

    const fftOpts = buildFftTraceOptions(stepTran);
    expect(fftOpts.map((o) => o.name)).toEqual([
      "v(in) (R1 = 1 kΩ)",
      "v(in) (R1 = 2 kΩ)",
      "v(out) (R1 = 1 kΩ)",
      "v(out) (R1 = 2 kΩ)",
      "i(R1) (R1 = 1 kΩ)",
      "i(R1) (R1 = 2 kΩ)",
    ]);
    expect(fftOpts[3]?.axisValues).toEqual([0, 0.0005, 0.002]);
    expect(buildFftTraceOptions(rcTranResult as SimulationResult).map((o) => o.name)).toEqual(
      (rcTranResult as SimulationResult).traces!.map((t) => t.name),
    );
  });
});

describe("group delay and Nyquist for .ac (#617)", () => {
  const acStepResult = acStepResultJson as SimulationResult;

  it("computes low-frequency RC group delay ≈ R·C and RC/2 near cutoff on lowpass_ac", () => {
    const rc = 1000 * 159.15494e-9; // ~159.15 us (fc = 1 kHz)
    const gd = buildGroupDelayPlotData(acResult)!;
    expect(gd).not.toBeNull();
    expect(gd.xLog).toBe(true);
    expect(gd.xUnit).toBe("Hz");
    expect(gd.leftAxis?.scale).toBe("s");

    const vOut = gd.series.find((s) => s.name === "v(out)")!;
    expect(vOut.unit).toBe("s");
    const delays = gd.data[vOut.seriesIndex]!;
    // Low-frequency point (10 Hz) is well below fc = 1 kHz, so tau_g ≈ RC.
    expect(delays[0]!).toBeGreaterThan(rc * 0.98);
    expect(delays[0]!).toBeLessThan(rc * 1.02);

    // At f = 1 kHz (fc), tau_g = RC / (1 + 1^2) = RC / 2.
    const fcIdx = nearestIndex(gd.xValues, 1000, true);
    expect(delays[fcIdx]!).toBeGreaterThan((rc / 2) * 0.95);
    expect(delays[fcIdx]!).toBeLessThan((rc / 2) * 1.05);

    // Works on stepped .ac: larger C1 gives proportionally larger low-frequency group delay.
    const steppedGd = buildGroupDelayPlotData(acStepResult)!;
    const out100 = steppedGd.series.find((s) => s.name === "v(out) (C1 = 100 nF)")!;
    const out330 = steppedGd.series.find((s) => s.name === "v(out) (C1 = 330 nF)")!;
    expect(steppedGd.data[out100.seriesIndex]![0]!).toBeCloseTo(100e-6, 5);
    expect(steppedGd.data[out330.seriesIndex]![0]!).toBeCloseTo(330e-6, 5);

    // Handles null phase gaps and short inputs cleanly.
    expect(computeGroupDelay([10], [0])).toEqual([null]);
    const gapped = computeGroupDelay([10, 20, 30, 40], [0, null, -90, -180]);
    expect(gapped[0]).toBeNull();
    expect(gapped[1]).toBeNull();
    expect(gapped[2]).toBeCloseTo(0.025, 6);
    expect(gapped[3]).toBeCloseTo(0.025, 6);
  });

  it("builds Nyquist complex trajectories, bounds, and CSV for single and stepped .ac", () => {
    const nyq = buildNyquistData(acResult)!;
    expect(nyq).not.toBeNull();
    const vOut = nyq.series.find((s) => s.name === "v(out)")!;
    expect(vOut.points.length).toBeGreaterThan(10);
    // Low freq ≈ (1, 0), high freq ≈ (0, 0), cutoff ≈ (0.5, -0.5).
    const first = vOut.points[0]!;
    const last = vOut.points[vOut.points.length - 1]!;
    expect(first.re).toBeGreaterThan(0.99);
    expect(Math.abs(first.im)).toBeLessThan(0.02);
    expect(last.re).toBeLessThan(0.01);
    expect(Math.abs(last.im)).toBeLessThan(0.02);

    const bounds = computeNyquistBounds(nyq, new Set(["v(out)"]))!;
    expect(bounds.reMin).toBeLessThan(0);
    expect(bounds.reMax).toBeGreaterThan(1);
    expect(bounds.imMin).toBeLessThan(-0.5);
    expect(bounds.imMax).toBeGreaterThan(0);

    const csv = buildNyquistCsv(nyq, new Set(["v(out)"]))!;
    expect(csv.split("\n")[0]).toBe("Fréquence (Hz),v(out) Re (V),v(out) Im (V)");

    const steppedNyq = buildNyquistData(acStepResult)!;
    expect(steppedNyq.series.filter((s) => s.baseName === "v(out)")).toHaveLength(3);
  });

  it("builds .tf CSV and delegates from buildRawCsv", () => {
    const tfResult = dividerTfResultJson as SimulationResult;
    const csv = buildTfCsv(tfResult);
    expect(csv?.split("\n")).toEqual([
      "Grandeur,Valeur,Unité",
      "Gain (v(out) / V1),0.5,V/V",
      "Résistance d'entrée (V1),2000,Ω",
      "Résistance de sortie (v(out)),500,Ω",
    ]);
    expect(buildRawCsv(tfResult)).toBe(csv);

    const emptyTf: SimulationResult = { ...tfResult, transfer: null };
    expect(buildTfCsv(emptyTf)).toBeNull();
    expect(buildRawCsv(emptyTf)).toBeNull();
  });

  it("builds .noise plot data and CSV from fixture and handles A/√Hz dual axis", () => {
    const noiseResult = dividerNoiseResultJson as SimulationResult;
    const data = buildNoisePlotData(noiseResult);
    expect(data).not.toBeNull();
    expect(data!.plot.xLog).toBe(true);
    expect(data!.plot.xUnit).toBe("Hz");
    expect(data!.plot.leftAxis?.scale).toBe("V/√Hz");
    expect(data!.plot.rightAxis).toBeNull();
    expect(data!.plot.series.map((s) => s.name)).toEqual([
      "Bruit en sortie (v(out))",
      "Bruit ramené à l'entrée (V1)",
    ]);
    expect(data!.outputTotal).toBeCloseTo(9.103408297e-7, 12);
    expect(data!.inputTotal).toBeCloseTo(1.820681659e-6, 12);
    expect(data!.inputTotalUnit).toBe("V");

    const csv = buildNoiseCsv(noiseResult);
    const header =
      "Fréquence (Hz),Bruit en sortie (v(out)) (V/√Hz),Bruit ramené à l'entrée (V1) (V/√Hz)";
    expect(csv?.split("\n")[0]).toBe(header);
    expect(buildRawCsv(noiseResult)).toBe(csv);
    // The "displayed curves" export names the traces as the raw export does.
    const allNames = new Set(data!.plot.series.map((s) => s.name));
    expect(buildPlotCsv(data!.plot, allNames)?.split("\n")[0]).toBe(header);

    // Current-source input produces dual axes (V/√Hz left, A/√Hz right).
    const currentNoise: SimulationResult = {
      ...noiseResult,
      noise: {
        ...noiseResult.noise!,
        input_unit: "A/√Hz",
        input_total_unit: "A",
      },
    };
    const dual = buildNoisePlotData(currentNoise)!;
    expect(dual.plot.leftAxis?.scale).toBe("V/√Hz");
    expect(dual.plot.rightAxis?.scale).toBe("A/√Hz");
    expect(dual.inputTotalUnit).toBe("A");

    // Empty / missing noise guards.
    expect(buildNoisePlotData({ ...noiseResult, noise: null })).toBeNull();
    expect(buildNoiseCsv({ ...noiseResult, noise: null })).toBeNull();
    expect(buildNoisePlotData({ ...noiseResult, axis: null })).toBeNull();
    expect(
      buildNoisePlotData({
        ...noiseResult,
        axis: { name: "frequency", unit: "Hz", values: [0, -10] },
      }),
    ).toBeNull();
  });

  it("sorts .noise frequencies, drops non-positive ones, and exports a descending axis in order", () => {
    const noiseResult = dividerNoiseResultJson as SimulationResult;
    const unsorted: SimulationResult = {
      ...noiseResult,
      axis: { name: "frequency", unit: "Hz", values: [1000, 0, 10, -5, 100] },
      noise: {
        ...noiseResult.noise!,
        output_spectrum: [3, 99, 1, 98, 2],
        input_spectrum: [30, 99, 10, 98, 20],
      },
    };
    const data = buildNoisePlotData(unsorted)!;
    expect(data.plot.xValues).toEqual([10, 100, 1000]);
    expect(data.plot.data[1]).toEqual([1, 2, 3]);
    expect(data.plot.data[2]).toEqual([10, 20, 30]);
    expect(data.fStart).toBe(10);
    expect(data.fStop).toBe(1000);

    const descending: SimulationResult = {
      ...noiseResult,
      axis: { name: "frequency", unit: "Hz", values: [1000, 100, 10] },
      noise: {
        ...noiseResult.noise!,
        output_spectrum: [3, 2, 1],
        input_spectrum: [30, 20, 10],
      },
    };
    expect(buildNoiseCsv(descending)?.split("\n").slice(1)).toEqual([
      "10,1,10",
      "100,2,20",
      "1000,3,30",
    ]);
  });

  it("parses noise density levels for cursor jumps (#745)", () => {
    const ctx: CursorInputContext = { xUnit: "Hz", yUnits: ["V/√Hz", "A/√Hz"] };
    const v = parseCursorInput("5nV/√Hz", ctx);
    expect(v).toMatchObject({ kind: "y", unit: "V/√Hz" });
    expect((v as { value: number }).value).toBeCloseTo(5e-9, 18);
    const ascii = parseCursorInput("2,5 nV/sqrt(Hz)", ctx);
    expect(ascii).toMatchObject({ kind: "y", unit: "V/√Hz" });
    expect((ascii as { value: number }).value).toBeCloseTo(2.5e-9, 18);
    const current = parseCursorInput("12pA/√Hz", ctx);
    expect(current).toMatchObject({ kind: "y", unit: "A/√Hz" });
    expect((current as { value: number }).value).toBeCloseTo(12e-12, 20);
    expect(parseCursorInput("1kHz", ctx)).toEqual({ kind: "x", value: 1000 });
    // A noise unit absent from the chart is refused, as any other unit.
    expect(parseCursorInput("5nV/√Hz", { xUnit: "Hz", yUnits: ["dB"] })).toHaveProperty("error");

    expect(isNoiseDensityUnit("V/√Hz")).toBe(true);
    expect(isNoiseDensityUnit("A/√Hz")).toBe(true);
    expect(isNoiseDensityUnit("V")).toBe(false);
  });
});

describe("logarithmic Y scale for .noise densities (#746)", () => {
  it("snaps the log Y range outward to whole decades", () => {
    // Flat densities of the divider fixture (2.88 and 5.76 nV/√Hz) still span one decade.
    expect(computeLogYRange(2.8788944e-9, 5.7577888e-9)).toEqual([1e-9, 1e-8]);
    // 1/f noise from 3 µV/√Hz down to a 4 nV/√Hz floor: four decades.
    expect(computeLogYRange(4e-9, 3e-6)).toEqual([1e-9, 1e-5]);
    // Bounds on an exact decade stay on it, despite log10 rounding (1e-9 → -8.999…).
    expect(computeLogYRange(1e-9, 1e-7)).toEqual([1e-9, 1e-7]);
    // A trace exactly on a decade is not drawn on the frame: one decade on each side.
    expect(computeLogYRange(1e-9, 1e-9)).toEqual([1e-10, 1e-8]);
    // Swapped bounds are accepted.
    expect(computeLogYRange(3e-6, 4e-9)).toEqual([1e-9, 1e-5]);
  });

  it("keeps the log Y range usable without positive values or with a stray tiny one", () => {
    expect(computeLogYRange(null, null)).toEqual([1, 10]);
    expect(computeLogYRange(0, 0)).toEqual([1, 10]);
    expect(computeLogYRange(-1, Number.NaN)).toEqual([1, 10]);
    // Only one usable bound: the range is built around it.
    expect(computeLogYRange(null, 5e-9)).toEqual([1e-9, 1e-8]);
    expect(computeLogYRange(-2, 5e-9)).toEqual([1e-9, 1e-8]);
    // One near-zero sample does not push the bottom more than 12 decades below the top.
    expect(computeLogYRange(1e-30, 3e-6)).toEqual([1e-17, 1e-5]);
  });

  it("gives decade-aligned splits whose ends match the log Y range", () => {
    const [lo, hi] = computeLogYRange(4e-9, 3e-6);
    const splits = computeLogAxisSplits(lo, hi);
    expect(splits[0]).toBe(1e-9);
    expect(splits[splits.length - 1]).toBe(1e-5);
    expect(splits).toContain(1e-8);
    expect(splits).toContain(5e-7);
    expect(splits).toHaveLength(37);
  });

  it("masks Y values a log axis cannot show and keeps the X column", () => {
    const xs = [10, 100, 1000, 10_000, 100_000];
    const data: uPlot.AlignedData = [
      xs,
      [1e-9, 0, -2e-9, Number.NaN, 3e-9],
      [null, 5e-9, undefined, 6e-9, Number.POSITIVE_INFINITY],
    ];
    const masked = maskNonPositiveY(data);
    expect(masked[0]).toBe(xs);
    expect(masked[1]).toEqual([1e-9, null, null, null, 3e-9]);
    expect(masked[2]).toEqual([null, 5e-9, null, 6e-9, null]);
    // The source data is left untouched (cursor readouts still see the real values).
    expect(data[1]).toEqual([1e-9, 0, -2e-9, Number.NaN, 3e-9]);
  });

  it("interpolates in log10(y) between positive samples when yLog is set", () => {
    // 1/f-like density: 100 nV/√Hz at 10 Hz, 10 nV/√Hz at 1 kHz.
    const freqs = [10, 1000];
    const density = [100e-9, 10e-9];
    // Halfway in log(f): the straight segment of a log-log chart passes through √(100·10) nV.
    expect(interpolateAt(freqs, density, 100, true, true)).toBeCloseTo(Math.sqrt(1000) * 1e-9, 18);
    // Linear Y interpolation is unchanged by default.
    expect(interpolateAt(freqs, density, 100, true)).toBeCloseTo(55e-9, 18);
    // A non-positive neighbour falls back to linear interpolation instead of NaN.
    expect(interpolateAt(freqs, [0, 10e-9], 100, true, true)).toBeCloseTo(5e-9, 18);
  });

  it("treats non-positive samples as gaps in interpolateDrawnAt when yLog is set", () => {
    const freqs = [10, 1000];
    const density = [100e-9, 10e-9];
    // Positive log-log segment and linear mode match interpolateAt.
    expect(interpolateDrawnAt(freqs, density, 100, true, true)).toBeCloseTo(
      Math.sqrt(1000) * 1e-9,
      18,
    );
    expect(interpolateDrawnAt(freqs, [0, 10e-9], 100, true, false)).toBeCloseTo(5e-9, 18);
    expect(interpolateDrawnAt(freqs, [0, 10e-9], 10, true, false)).toBe(0);
    // On a log Y axis, zero and negative samples (and segments touching them) return null.
    expect(interpolateDrawnAt(freqs, [0, 10e-9], 10, true, true)).toBeNull();
    expect(interpolateDrawnAt(freqs, [-1e-9, 10e-9], 10, true, true)).toBeNull();
    expect(interpolateDrawnAt(freqs, [0, 10e-9], 100, true, true)).toBeNull();
    expect(interpolateDrawnAt(freqs, [10e-9, -1e-9], 100, true, true)).toBeNull();
    // Single-point array at <= 0 also returns null when yLog is true.
    expect(interpolateDrawnAt([10], [0], 10, true, true)).toBeNull();
  });

  it("reads cursor values on the drawn log-log segment when the plot has yLog", () => {
    const noiseResult = dividerNoiseResultJson as SimulationResult;
    const oneOverF: SimulationResult = {
      ...noiseResult,
      axis: { name: "frequency", unit: "Hz", values: [10, 1000] },
      noise: {
        ...noiseResult.noise!,
        output_spectrum: [100e-9, 10e-9],
        input_spectrum: [200e-9, 20e-9],
      },
    };
    const linear = buildNoisePlotData(oneOverF)!.plot;
    const logY: TranPlotData = { ...linear, yLog: true };
    const names = new Set(linear.series.map((s) => s.name));

    const linReadout = computeCursorReadout(linear, 100, 1000, names);
    const logReadout = computeCursorReadout(logY, 100, 1000, names);
    expect(linReadout.traces[0]!.v1).toBeCloseTo(55e-9, 18);
    expect(logReadout.traces[0]!.v1).toBeCloseTo(Math.sqrt(1000) * 1e-9, 18);
    // Samples themselves read the same in both scales.
    expect(logReadout.traces[0]!.v2).toBeCloseTo(10e-9, 18);
    expect(logReadout.traces[1]!.v2).toBeCloseTo(20e-9, 18);
  });

  it("jumps to a typed level where the log readout shows that level", () => {
    // 100 nV/√Hz at 10 Hz, 10 nV/√Hz at 1 kHz: on a log-log chart, 50 nV/√Hz is reached at
    // 10^(1 + 2·log10(2)) = 40 Hz (a linear search in y would land near 129 Hz instead).
    const xs = [10, 1000];
    const ys = [100e-9, 10e-9];
    const target = (yLog: boolean): CursorTargetSeries => ({
      name: "onoise",
      unit: "V/√Hz",
      xValues: xs,
      yValues: ys,
      xLog: true,
      yLog,
    });
    const jump = (yLog: boolean) =>
      resolveCursorJump({
        rawInput: "50nV/√Hz",
        xUnit: "Hz",
        xMin: 10,
        xMax: 1000,
        fromX: 10,
        direction: "next",
        edge: "both",
        targetSeries: [target(yLog)],
        availableYUnits: ["V/√Hz"],
      });

    const logJump = jump(true);
    expect(logJump).toMatchObject({ matchedTraceName: "onoise" });
    const logX = (logJump as { x: number }).x;
    expect(logX).toBeCloseTo(40, 9);
    expect(interpolateAt(xs, ys, logX, true, true)).toBeCloseTo(50e-9, 18);

    // Without yLog, the jump and the linear readout agree as before.
    const linX = (jump(false) as { x: number }).x;
    expect(linX).toBeCloseTo(10 ** (1 + 2 * (50 / 90)), 6);
    expect(interpolateAt(xs, ys, linX, true)).toBeCloseTo(50e-9, 18);

    // A non-positive sample falls back to the linear placement instead of NaN.
    expect(findCrossing([0, 1], [0, 10e-9], 5e-9, 0, "next", "both", false, true)).toEqual({
      status: "found",
      x: 0.5,
    });
  });
});

describe("signed supply label names (#741)", () => {
  const tranResult: SimulationResult = {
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

  it("handles signed supply label names (v+, v-, +15, -15) in plot data, measurements, cursors, and CSV exports", () => {
    const plot = buildPlotData(tranResult)!;
    expect(plot.series.map((s) => s.name)).toEqual([
      "v(v+)",
      "v(v-)",
      "v(v_p)",
      "v(+15)",
      "v(-15)",
    ]);

    const visible = new Set(["v(v+)", "v(v-)", "v(v_p)", "v(+15)", "v(-15)"]);
    const readout = computeCursorReadout(plot, 0, 0.002, visible);
    expect(readout.traces.find((r) => r.name === "v(v+)")?.v1).toBe(15);
    expect(readout.traces.find((r) => r.name === "v(v-)")?.v1).toBe(-15);
    expect(readout.traces.find((r) => r.name === "v(v_p)")?.v1).toBe(5);

    const measurements = computeTraceMeasurements(plot, visible);
    expect(measurements.find((m) => m.name === "v(v+)")?.mean).toBeCloseTo(15, 9);
    expect(measurements.find((m) => m.name === "v(-15)")?.mean).toBeCloseTo(-15, 9);

    const plotCsv = buildPlotCsv(plot, visible)!;
    expect(plotCsv.split("\n")[0]).toContain("v(v+) (V)");
    expect(plotCsv.split("\n")[0]).toContain("v(+15) (V)");
    expect(plotCsv.split("\n")[0]).toContain("v(-15) (V)");

    const rawCsv = buildRawCsv(tranResult)!;
    expect(rawCsv.split("\n")[0]).toContain("v(v+) (V)");
    expect(rawCsv.split("\n")[0]).toContain("v(v_p) (V)");

    const opResult: SimulationResult = {
      analysis: "op",
      axis: null,
      traces: [
        {
          name: "v(+15)",
          kind: "voltage",
          unit: "V",
          net: "+15",
          component_id: null,
          values: [15],
          imag: null,
        },
        {
          name: "v(-15)",
          kind: "voltage",
          unit: "V",
          net: "-15",
          component_id: null,
          values: [-15],
          imag: null,
        },
      ],
    };
    const opCsv = buildOpCsv(opResult)!;
    expect(opCsv).toContain("v(+15),15,V");
    expect(opCsv).toContain("v(-15),-15,V");
  });

  it("supports differential probes across signed supply rails (v(v+) - v(v-))", () => {
    const diffProbe: Probe = {
      trace: "v(v+)",
      kind: "voltage",
      at: { wire: "w1" },
      minus: { trace: "v(v-)", at: { wire: "w2" } },
    };

    const augmented = withDerivedProbes(tranResult, [diffProbe]);
    const diffTrace = augmented.traces?.find((tr) => tr.name === "v(v+) - v(v-)");
    expect(diffTrace).toBeDefined();
    expect(diffTrace?.values).toEqual([30, 30, 30]);

    const diffPlot = buildPlotData(augmented)!;
    expect(diffPlot.series.map((s) => s.name)).toContain("v(v+) - v(v-)");
    expect([...activeProbeNames(diffPlot.series, ["v(v+) - v(v-)"])]).toEqual(["v(v+) - v(v-)"]);
  });

  it("accepts atto SI prefix in parseCursorInput for .noise jumps (issue #764)", () => {
    const ctx = { xUnit: "Hz", yUnits: ["V/√Hz", "A/√Hz", "V", "A"] as const };
    const r1 = parseCursorInput("100 aV/√Hz", ctx);
    expect(r1).toMatchObject({ kind: "y", unit: "V/√Hz" });
    if ("value" in r1) expect(r1.value).toBeCloseTo(1e-16, 28);
    const r2 = parseCursorInput("50aV", ctx);
    expect(r2).toMatchObject({ kind: "y", unit: "V" });
    if ("value" in r2) expect(r2.value).toBeCloseTo(5e-17, 28);
    const r3 = parseCursorInput("2.5 aA", ctx);
    expect(r3).toMatchObject({ kind: "y", unit: "A" });
    if ("value" in r3) expect(r3.value).toBeCloseTo(2.5e-18, 28);
  });

  it("clamps computeLogYRange exponent to -300 for subnormal positive values (issue #764)", () => {
    const [lo, hi] = computeLogYRange(1e-323, 1e-322);
    expect(lo).toBe(1e-300);
    expect(hi).toBe(1e-299);
    expect(lo).toBeGreaterThan(0);
    expect(Number.isFinite(Math.log10(lo))).toBe(true);
  });
});

describe("large .step .tran sweeps (#764)", () => {
  const STEPS = 60;
  const SIGNALS = 6;
  const POINTS = 400;
  const STOP = 10e-3;

  /**
   * One 1 µs pulse per step, on time points of its own as ngspice chooses them: a regular grid,
   * plus the edges of the pulse. The pulse height is the step number.
   */
  function pulseStep(step: number) {
    const start = 1e-3 + step * 1.37e-4;
    const edges = [start, start + 1e-8, start + 1e-6, start + 1.01e-6];
    const grid = Array.from({ length: POINTS }, (_, i) =>
      i === 0 ? 0 : i === POINTS - 1 ? STOP : ((i + step / STEPS) / POINTS) * STOP,
    );
    const xs = [...new Set([...grid, ...edges])].sort((a, b) => a - b);
    const pulse = xs.map((x) => (x >= edges[1]! && x <= edges[2]! ? step + 1 : 0));
    return {
      step_index: step,
      value: step + 1,
      axis: { name: "time", unit: "s", values: xs },
      traces: Array.from({ length: SIGNALS }, (_, k) => ({
        name: `v(n${k})`,
        kind: "voltage" as const,
        unit: "V" as const,
        net: `n${k}`,
        component_id: null,
        values: pulse.map((v) => v * (k + 1)),
        imag: null,
      })),
    };
  }

  function sweepOf(count: number) {
    const steps = Array.from({ length: count }, (_, s) => pulseStep(s));
    return {
      analysis: "tran" as const,
      sweep: {
        target: "component" as const,
        name: "R1",
        unit: "Ω",
        values: steps.map((s) => s.value),
      },
      steps,
    };
  }

  /** The same step simulated alone: the reference every value is compared with. */
  function aloneOf(step: number) {
    const { axis, traces } = pulseStep(step);
    return buildPlotData({ analysis: "tran" as const, axis, traces })!;
  }

  const bigSweep = sweepOf(STEPS);
  const plot = buildPlotData(bigSweep)!;
  const nameOf = (step: number, k: number) =>
    plot.series.find((s) => s.stepIndex === step && s.baseName === `v(n${k})`)!.name;

  it("does not copy every series onto the merged axis", () => {
    expect(plot.xValues.length * plot.series.length).toBeGreaterThan(MAX_ALIGNED_VALUES);
    expect(plot.series).toHaveLength(STEPS * SIGNALS);
    expect(plot.data).toHaveLength(1);
    // The samples are the simulated arrays themselves, not copies.
    expect(plot.samples).toHaveLength(STEPS * SIGNALS);
    expect(plot.samples![0]!.yValues).toBe(bigSweep.steps[0]!.traces[0]!.values);
    expect(plot.xMin).toBe(0);
    expect(plot.xMax).toBe(STOP);
  });

  it("keeps the merged axis for a small sweep", () => {
    const small = buildPlotData(sweepOf(3))!;
    expect(small.samples).toBeUndefined();
    expect(small.data).toHaveLength(1 + 3 * SIGNALS);
  });

  it("measures each step on its own samples", () => {
    for (const step of [0, 31, STEPS - 1]) {
      const alone = aloneOf(step);
      const start = 1e-3 + step * 1.37e-4;
      for (const range of [
        undefined,
        { startX: start - 1e-5, endX: start + 5e-7 },
        { startX: 0, endX: STOP },
      ]) {
        const [got] = computeTraceMeasurements(plot, new Set([nameOf(step, 2)]), range);
        const [want] = computeTraceMeasurements(alone, new Set(["v(n2)"]), range);
        expect(got).toEqual({ ...want, name: nameOf(step, 2), color: got!.color });
      }
      const [whole] = computeTraceMeasurements(plot, new Set([nameOf(step, 0)]));
      expect(whole!.max).toBe(step + 1);
      expect(whole!.riseTime).toBeCloseTo(8e-9, 12);
    }
  });

  it("converts a range of sample indexes to the matching time range", () => {
    const [byIndex] = computeTraceMeasurements(plot, new Set([nameOf(5, 0)]), {
      startIndex: 100,
      endIndex: 9000,
    });
    const [byTime] = computeTraceMeasurements(plot, new Set([nameOf(5, 0)]), {
      startX: plot.xValues[100]!,
      endX: plot.xValues[9000]!,
    });
    expect(byIndex).toEqual(byTime);
  });

  it("reads the cursors, the level jumps and the axis bounds on the samples of the step", () => {
    const step = 42;
    const start = 1e-3 + step * 1.37e-4;
    const readout = computeCursorReadout(plot, start + 5e-7, STOP, new Set([nameOf(step, 1)]));
    expect(readout.traces[0]!.v1).toBe((step + 1) * 2);
    expect(readout.traces[0]!.v2).toBe(0);
    expect(computeAxisDataBounds(plot, "V", new Set([nameOf(step, 1)]))).toEqual({
      min: 0,
      max: (step + 1) * 2,
    });
    const own = seriesSamples(
      plot,
      plot.series.find((s) => s.name === nameOf(step, 1))!.seriesIndex,
    );
    expect(findCrossing(own!.xValues, own!.yValues, step + 1, 0)).toMatchObject({
      status: "found",
      x: expect.closeTo(start + 5e-9, 12),
    });
  });

  it("reads a value at the end of the axis when steps end a rounding error apart", () => {
    const sweep = sweepOf(STEPS);
    const last = sweep.steps[7]!.axis.values;
    last[last.length - 1] = STOP * (1 - 1e-15);
    const rounded = buildPlotData(sweep)!;
    const readout = computeCursorReadout(rounded, 0, rounded.xMax, new Set([nameOf(7, 0)]));
    expect(readout.traces[0]!.v2).toBe(0);
  });

  it("keeps the samples of the right series in a chart group", () => {
    const names = [nameOf(3, 4), nameOf(50, 1)];
    const group = slicePlotDataForGroup(plot, names)!;
    expect(group.series.map((s) => s.name)).toEqual(
      plot.series.filter((s) => names.includes(s.name)).map((s) => s.name),
    );
    for (const s of group.series) {
      const source = plot.series.find((p) => p.name === s.name)!;
      expect(seriesSamples(group, s.seriesIndex)).toBe(seriesSamples(plot, source.seriesIndex));
    }
  });

  it("exports the raw values of each step next to its own time column", () => {
    const lines = buildRawCsv(bigSweep as unknown as SimulationResult)!.split("\n");
    const header = lines[0]!.split(",");
    expect(header).toHaveLength(STEPS * (1 + SIGNALS));
    const step = 12;
    const col = step * (1 + SIGNALS);
    expect(header[col]).toContain("R1 = 13 Ω");
    expect(header[col + 1]).toBe("v(n0) (R1 = 13 Ω) (V)");
    const cells = lines.slice(1).map((l) => l.split(","));
    const { axis, traces } = bigSweep.steps[step]!;
    const filled = cells.filter((r) => r[col] !== "");
    expect(filled.map((r) => Number(r[col]))).toEqual(axis.values);
    expect(filled.map((r) => Number(r[col + 3]))).toEqual(traces[2]!.values);
  });

  it("exports the displayed curves on the merged axis while it stays small enough", () => {
    const visible = new Set([nameOf(12, 0), nameOf(13, 0)]);
    const lines = buildPlotCsv(plot, visible)!.split("\n");
    expect(lines).toHaveLength(1 + plot.xValues.length);
    expect(lines[0]!.split(",")).toHaveLength(3);
    const peak = (col: number) => Math.max(...lines.slice(1).map((l) => Number(l.split(",")[col])));
    expect(peak(1)).toBe(13);
    expect(peak(2)).toBe(14);

    const all = buildPlotCsv(plot, new Set(plot.series.map((s) => s.name)))!.split("\n");
    expect(all[0]!.split(",")).toHaveLength(STEPS * (1 + SIGNALS));
    expect(all.length).toBeLessThan(POINTS + 10);
  });
});
