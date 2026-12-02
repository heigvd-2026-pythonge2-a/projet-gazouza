import { describe, expect, it } from "vitest";

import dividerOpResult from "../../../shared/fixtures/divider_op/result.json";
import dcResultJson from "../../../shared/fixtures/loaded_divider_dc/result.json";
import acResultJson from "../../../shared/fixtures/lowpass_ac/result.json";
import rcTranResult from "../../../shared/fixtures/rc_tran/result.json";
import type { SimulationResult } from "../api/client";
import type { Probe } from "../store";
import {
  TRACE_COLORS,
  activeProbeNames,
  buildBodeCsv,
  buildBodePlotData,
  buildOpCsv,
  buildPlotCsv,
  buildPlotData,
  colorForTrace,
  computeCursorReadout,
  computeTraceMeasurements,
  computeVisibleTraceNames,
  computeZoomBounds,
  dbToLinear,
  defaultVisibleTraceNames,
  linearToDb,
  nearestIndex,
  pruneTraceChoices,
  withDifferentialProbes,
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

describe("withDifferentialProbes and colorForTrace (#167)", () => {
  const diffVoltageProbe: Probe = {
    trace: "v(in)",
    kind: "voltage",
    at: { wire: "w1" },
    minus: { trace: "v(out)", at: { wire: "w6" } },
  };

  it("computes point-by-point v(in) - v(out) in .tran and integrates with buildPlotData", () => {
    const augmented = withDifferentialProbes(rcResult, [diffVoltageProbe]);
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
    const dcAug = withDifferentialProbes(dcResult, [dcProbe]);
    const v1 = dcResult.traces!.find((t) => t.name === "v(n1)")!;
    const v2 = dcResult.traces!.find((t) => t.name === "v(n2)")!;
    const dcDiff = dcAug.traces!.find((t) => t.name === "v(n1) - v(n2)")!;
    expect(dcDiff).toBeDefined();
    expect(dcDiff.values[dcDiff.values.length - 1]).toBeCloseTo(
      v1.values[v1.values.length - 1]! - v2.values[v2.values.length - 1]!,
      10,
    );

    expect(withDifferentialProbes(acResult, [diffVoltageProbe])).toBe(acResult);
    expect(withDifferentialProbes(opResult, [diffVoltageProbe])).toBe(opResult);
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
    expect(withDifferentialProbes(rcResult, [missingMinus, wrongKind])).toBe(rcResult);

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
    const aug = withDifferentialProbes(uneven, [probe, probe]);
    expect(aug.traces).toHaveLength(3);
    expect(aug.traces![2]!.values[0]).toBe(9);
    expect(Number.isNaN(aug.traces![2]!.values[1])).toBe(true);
    expect(aug.traces![2]!.values).toHaveLength(2);
  });

  it("colorForTrace matches buildPlotData and buildBodePlotData colors for raw and diff probes", () => {
    const probes: Probe[] = [diffVoltageProbe];
    const plot = buildPlotData(withDifferentialProbes(rcResult, probes))!;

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
