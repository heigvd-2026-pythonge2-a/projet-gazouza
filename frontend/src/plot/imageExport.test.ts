import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import dividerNoiseResultJson from "../../../shared/fixtures/divider_op/result_noise.json";
import dcResultJson from "../../../shared/fixtures/loaded_divider_dc/result.json";
import acResultJson from "../../../shared/fixtures/lowpass_ac/result.json";
import rcTranResult from "../../../shared/fixtures/rc_tran/result.json";
import type { SimulationResult } from "../api/client";
import { useLocaleStore } from "../i18n";
import {
  PALETTES,
  PLOT_EXPORT_BACKGROUND_KEY,
  PLOT_EXPORT_FORMAT_KEY,
  loadPlotExportBackground,
  loadPlotExportFormat,
  savePlotExportBackground,
  savePlotExportFormat,
  useThemeStore,
} from "../store";
import { installFakeCanvas } from "../test/canvas";
import {
  buildPlotExportLayout,
  buildPlotSvg,
  exportPlotImage,
  renderPlotPng,
  type ExportChartSpec,
} from "./imageExport";
import { buildBodePlotData, buildNoisePlotData, buildPlotData } from "./plotData";

const rcResult = rcTranResult as SimulationResult;
const noiseResult = dividerNoiseResultJson as SimulationResult;
const acResult = acResultJson as SimulationResult;
const dcResult = dcResultJson as SimulationResult;
/** `.noise` result with 1/f-like densities over four decades (10 Hz … 100 kHz). */
const oneOverFNoise: SimulationResult = {
  ...noiseResult,
  axis: { name: "frequency", unit: "Hz", values: [10, 100, 1000, 10_000, 100_000] },
  noise: {
    ...noiseResult.noise!,
    output_spectrum: [1e-6, 1e-7, 2e-8, 5e-9, 4e-9],
    input_spectrum: [2e-6, 2e-7, 4e-8, 1e-8, 8e-9],
  },
};

const parseSvg = (svg: string) => new DOMParser().parseFromString(svg, "image/svg+xml");

beforeEach(() => {
  window.localStorage.clear();
  useLocaleStore.getState().setLocale("fr");
  useThemeStore.setState({ theme: "light", chosen: false });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("plot image export preferences", () => {
  it("defaults to PNG and white background, and persists choices in localStorage", () => {
    expect(loadPlotExportFormat()).toBe("png");
    expect(loadPlotExportBackground()).toBe("white");

    savePlotExportFormat("svg");
    savePlotExportBackground("transparent");
    expect(window.localStorage.getItem(PLOT_EXPORT_FORMAT_KEY)).toBe("svg");
    expect(window.localStorage.getItem(PLOT_EXPORT_BACKGROUND_KEY)).toBe("transparent");
    expect(loadPlotExportFormat()).toBe("svg");
    expect(loadPlotExportBackground()).toBe("transparent");
  });

  it("falls back safely when localStorage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(loadPlotExportFormat()).toBe("png");
    expect(loadPlotExportBackground()).toBe("white");
    expect(() => savePlotExportFormat("svg")).not.toThrow();
    expect(() => savePlotExportBackground("transparent")).not.toThrow();
  });
});

describe("buildPlotSvg", () => {
  it("renders a crisp light-theme SVG for .tran even when app theme is dark", () => {
    useThemeStore.setState({ theme: "dark", chosen: true });
    const plotData = buildPlotData(rcResult)!;
    const svg = buildPlotSvg(
      [
        {
          id: "tran",
          plotData,
          visibleNames: new Set(["v(in)", "v(out)", "i(R1)"]),
        },
      ],
      { background: "white" },
    );

    const doc = parseSvg(svg);
    expect(doc.querySelector("parsererror")).toBeNull();
    const bg = doc.querySelector('rect[data-role="background"]');
    expect(bg?.getAttribute("fill")).toBe(PALETTES.light.background);

    // Axes and titles
    expect(svg).toContain("Temps (s)");
    expect(svg).toContain("Tension (V)");
    expect(svg).toContain("Courant (A)");
    expect(svg).toContain(PALETTES.light.text);
    expect(svg).not.toContain(PALETTES.dark.background);

    // Legend and visible trace polylines (hidden trace i(C1) omitted)
    const legendTexts = [...doc.querySelectorAll(".plot-legend text")].map((n) => n.textContent);
    expect(legendTexts).toEqual(["v(in)", "v(out)", "i(R1)"]);
    expect(doc.querySelector('polyline[data-trace="v(out)"]')).not.toBeNull();
    expect(doc.querySelector('polyline[data-trace="i(R1)"]')).not.toBeNull();
    expect(doc.querySelector('polyline[data-trace="i(C1)"]')).toBeNull();
  });

  it("omits background rect when background is transparent", () => {
    const plotData = buildPlotData(dcResult)!;
    const svg = buildPlotSvg(
      [
        {
          id: "dc",
          plotData,
          visibleNames: new Set(["v(n2)"]),
        },
      ],
      { background: "transparent" },
    );
    const doc = parseSvg(svg);
    expect(doc.querySelector("parsererror")).toBeNull();
    expect(doc.querySelector('rect[data-role="background"]')).toBeNull();
    expect(svg).toContain("V1 (V)");
    expect(doc.querySelector('polyline[data-trace="v(n2)"]')).not.toBeNull();
  });

  it("includes C1/C2 cursor lines, tags, sample dots, and readout labels when cursors are shown", () => {
    const plotData = buildPlotData(rcResult)!;
    const withCursors = buildPlotSvg([
      {
        id: "tran",
        plotData,
        visibleNames: new Set(["v(out)"]),
        showCursors: true,
        c1X: 0.001,
        c2X: 0.003,
      },
    ]);
    const docWith = parseSvg(withCursors);
    expect(docWith.querySelector('g[data-cursor="C1"]')).not.toBeNull();
    expect(docWith.querySelector('g[data-cursor="C2"]')).not.toBeNull();
    expect(withCursors).toContain("Δ :");

    const withoutCursors = buildPlotSvg([
      {
        id: "tran",
        plotData,
        visibleNames: new Set(["v(out)"]),
        showCursors: false,
        c1X: 0.001,
        c2X: 0.003,
      },
    ]);
    const docWithout = parseSvg(withoutCursors);
    expect(docWithout.querySelector('g[data-cursor="C1"]')).toBeNull();
    expect(docWithout.querySelector('g[data-cursor="C2"]')).toBeNull();
  });

  it("places exported C1/C2 cursor badges above the plot area without clipping or overlapping (#660)", () => {
    const plotData = buildPlotData(rcResult)!;
    // Close cursors near the left edge to also verify horizontal separation stays above plotTop.
    const specs: ExportChartSpec[] = [
      {
        id: "tran",
        plotData,
        visibleNames: new Set(["v(out)"]),
        showCursors: true,
        c1X: 0.0001,
        c2X: 0.00015,
      },
    ];
    const layout = buildPlotExportLayout(specs);
    const chart = layout.charts[0]!;
    expect(chart.cursors).toHaveLength(2);
    const [c1, c2] = chart.cursors;
    for (const cur of [c1!, c2!]) {
      expect(cur.tagY).toBeGreaterThanOrEqual(0);
      expect(cur.tagY + cur.tagHeight).toBeLessThanOrEqual(chart.plotTop);
      expect(cur.tagX).toBeGreaterThanOrEqual(chart.plotLeft);
      expect(cur.tagX + cur.tagWidth).toBeLessThanOrEqual(chart.plotLeft + chart.plotWidth);
    }
    expect(Math.abs(c2!.tagX - c1!.tagX)).toBeGreaterThanOrEqual(c1!.tagWidth);

    // SVG cursor groups are outside the plot clip-path so badges above plotTop are never clipped.
    const svg = buildPlotSvg(specs);
    const doc = parseSvg(svg);
    for (const label of ["C1", "C2"]) {
      const group = doc.querySelector(`g[data-cursor="${label}"]`);
      expect(group).not.toBeNull();
      expect(group?.closest("[clip-path]")).toBeNull();
      const rect = group?.querySelector("rect");
      const y = Number(rect?.getAttribute("y"));
      const h = Number(rect?.getAttribute("height"));
      expect(y + h).toBeLessThanOrEqual(chart.plotTop);
    }
  });

  it("stacks Bode Gain and Phase vertically with aligned X plot boxes and supports partial selection", () => {
    const bode = buildBodePlotData(acResult, "db")!;
    const specs: ExportChartSpec[] = [
      {
        id: "gain",
        title: "Gain (dB)",
        plotData: bode.gain,
        visibleNames: new Set(["v(out)"]),
        showCursors: true,
        c1X: 100,
        c2X: 10000,
      },
      {
        id: "phase",
        title: "Phase (°)",
        plotData: bode.phase,
        visibleNames: new Set(["v(out)"]),
        showCursors: true,
        c1X: 100,
        c2X: 10000,
      },
    ];

    const layout = buildPlotExportLayout(specs);
    expect(layout.charts).toHaveLength(2);
    const [gainLayout, phaseLayout] = layout.charts;
    expect(gainLayout!.plotLeft).toBe(phaseLayout!.plotLeft);
    expect(gainLayout!.plotWidth).toBe(phaseLayout!.plotWidth);
    expect(phaseLayout!.plotTop).toBeGreaterThan(gainLayout!.plotTop + gainLayout!.plotHeight);
    expect(gainLayout!.minorXPositions.length).toBeGreaterThan(0);

    const fullSvg = buildPlotSvg(specs);
    const fullDoc = parseSvg(fullSvg);
    expect(fullDoc.querySelector('g[data-chart-id="gain"]')).not.toBeNull();
    expect(fullDoc.querySelector('g[data-chart-id="phase"]')).not.toBeNull();
    expect(fullSvg).toContain("1 kHz");

    const phaseOnlySvg = buildPlotSvg([specs[1]!]);
    const phaseDoc = parseSvg(phaseOnlySvg);
    expect(phaseDoc.querySelector('g[data-chart-id="gain"]')).toBeNull();
    expect(phaseDoc.querySelector('g[data-chart-id="phase"]')).not.toBeNull();
  });

  it("does not add an extra blank decade when Bode sweep overshoots 100 kHz by float rounding (#585)", () => {
    const step = 10 ** (1 / 25);
    const freqs: number[] = [10];
    for (let i = 1; i <= 100; i++) {
      freqs.push(freqs[i - 1]! * step);
    }
    expect(freqs[freqs.length - 1]!).toBeGreaterThan(100_000);

    const rcCutoff = 1000;
    const re = freqs.map((f) => 1 / (1 + (f / rcCutoff) ** 2));
    const im = freqs.map((f) => -(f / rcCutoff) / (1 + (f / rcCutoff) ** 2));
    const sim: SimulationResult = {
      analysis: "ac",
      axis: { name: "frequency", unit: "Hz", values: freqs },
      traces: [
        {
          name: "v(out)",
          kind: "voltage",
          unit: "V",
          net: "out",
          component_id: null,
          pin: null,
          values: re,
          imag: im,
        },
      ],
    };

    const bode = buildBodePlotData(sim, "db")!;
    const layout = buildPlotExportLayout([
      { id: "gain", title: "Gain (dB)", plotData: bode.gain, visibleNames: new Set(["v(out)"]) },
      { id: "phase", title: "Phase (°)", plotData: bode.phase, visibleNames: new Set(["v(out)"]) },
    ]);

    const gainLabels = layout.charts[0]!.xTicks.map((tk) => tk.label);
    expect(gainLabels).toEqual(["10 Hz", "100 Hz", "1 kHz", "10 kHz", "100 kHz"]);
    expect(gainLabels).not.toContain("1 MHz");

    // Non-decade sweep 20 Hz .. 20 kHz exports cleanly without clipping or extra decades.
    const audioFreqs = [20, 50, 100, 500, 1000, 5000, 10_000, 20_000];
    const audioSim: SimulationResult = {
      analysis: "ac",
      axis: { name: "frequency", unit: "Hz", values: audioFreqs },
      traces: [
        {
          name: "v(out)",
          kind: "voltage",
          unit: "V",
          net: "out",
          component_id: null,
          pin: null,
          values: audioFreqs.map(() => 1),
          imag: audioFreqs.map(() => 0),
        },
      ],
    };
    const audioBode = buildBodePlotData(audioSim, "db")!;
    const audioLayout = buildPlotExportLayout([
      { id: "gain", plotData: audioBode.gain, visibleNames: new Set(["v(out)"]) },
    ]);
    const audioLabels = audioLayout.charts[0]!.xTicks.map((tk) => tk.label);
    expect(audioLabels).toEqual(["100 Hz", "1 kHz", "10 kHz"]);
    expect(audioLayout.charts[0]!.traces[0]!.segments[0]).toHaveLength(audioFreqs.length);
  });

  it("supports zoomed xRange and per-chart legends when charts show different traces", () => {
    const plotData = buildPlotData(rcResult)!;
    const layout = buildPlotExportLayout([
      {
        id: "c1",
        title: "Tensions",
        plotData,
        visibleNames: new Set(["v(in)", "v(out)"]),
        xRange: { min: 0.001, max: 0.002 },
      },
      {
        id: "c2",
        title: "Courants",
        plotData,
        visibleNames: new Set(["i(R1)"]),
        xRange: { min: 0.001, max: 0.002 },
      },
    ]);
    expect(layout.sharedLegend).toBeNull();
    expect(layout.charts[0]!.legend?.items.map((i) => i.name)).toEqual(["v(in)", "v(out)"]);
    expect(layout.charts[1]!.legend?.items.map((i) => i.name)).toEqual(["i(R1)"]);
    expect(layout.charts[0]!.plotLeft).toBe(layout.charts[1]!.plotLeft);
    expect(layout.charts[0]!.plotWidth).toBe(layout.charts[1]!.plotWidth);
  });
  it("draws cursors placed between samples at their exact X with interpolated values (#243)", () => {
    const ramp: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 1, 2] },
      traces: [
        {
          name: "v(a)",
          kind: "voltage",
          unit: "V",
          net: "a",
          component_id: null,
          pin: null,
          values: [0, 10, 20],
          imag: null,
        },
      ],
    } as SimulationResult;
    const plotData = buildPlotData(ramp)!;
    const layout = buildPlotExportLayout([
      {
        id: "tran",
        plotData,
        visibleNames: new Set(["v(a)"]),
        showCursors: true,
        c1X: 0.5,
        c2X: 1.5,
      },
    ]);
    const lines = layout.charts[0]!.readoutLines.map((l) => l.text);
    expect(lines[0]).toMatch(/^C1 \(500 ms\) : v\(a\): 5 V$/);
    expect(lines[1]).toMatch(/^C2 \(1[.,]5 s\) : v\(a\): 15 V$/);
    expect(lines[2]).toContain("v(a): +10 V");
    const [c1, c2] = layout.charts[0]!.cursors;
    expect(c2!.xPos - c1!.xPos).toBeGreaterThan(0);
  });

  it("keeps a flat nV/√Hz noise density readable and widens noise density axes (#745)", () => {
    const tranLeft = buildPlotExportLayout([{ id: "tran", plotData: buildPlotData(rcResult)! }])
      .charts[0]!.plotLeft;

    // Output noise of a 1k/1k divider is flat at 2.879 nV/√Hz: alone on its axis, the axis must
    // stay around it instead of spanning ±0.5 V/√Hz (which drew the trace flat on 0).
    const noise = buildNoisePlotData(noiseResult)!;
    const outputName = noise.plot.series[0]!.name;
    const chart = buildPlotExportLayout([
      { id: "noise", plotData: noise.plot, visibleNames: new Set([outputName]) },
    ]).charts[0]!;
    const labels = chart.leftTicks.map((tk) => tk.label);
    expect(labels.length).toBeGreaterThan(1);
    for (const label of labels) expect(label).toMatch(/nV\/√Hz$/);
    const ys = chart.traces[0]!.segments.flat().map((p) => p.y);
    for (const y of ys) {
      expect(y).toBeGreaterThan(chart.plotTop + chart.plotHeight * 0.1);
      expect(y).toBeLessThan(chart.plotTop + chart.plotHeight * 0.9);
    }
    // Longer tick labels (`2,88 nV/√Hz`) get a wider left margin than volts.
    expect(chart.plotLeft).toBeGreaterThan(tranLeft);

    // Current-source input: A/√Hz on the right axis, alone, also gets a wider right margin.
    const currentNoise = buildNoisePlotData({
      ...noiseResult,
      noise: { ...noiseResult.noise!, input_unit: "A/√Hz", input_total_unit: "A" },
    })!;
    const both = buildPlotExportLayout([{ id: "noise", plotData: currentNoise.plot }]);
    const bothChart = both.charts[0]!;
    expect(bothChart.rightTicks.length).toBeGreaterThan(1);
    expect(both.width - (bothChart.plotLeft + bothChart.plotWidth)).toBe(bothChart.plotLeft);
  });

  it("draws .noise densities on a logarithmic Y axis with decade ticks and minor grid lines (#746)", () => {
    // 1/f-like noise falling from 2 µV/√Hz to a 4 nV/√Hz floor: four decades on one axis.
    const noise = buildNoisePlotData(oneOverFNoise)!;
    const logPlot = { ...noise.plot, yLog: true };
    const layout = buildPlotExportLayout([{ id: "noise", plotData: logPlot }]);
    const chart = layout.charts[0]!;

    expect(chart.leftTicks.map((tk) => tk.label)).toEqual([
      "1 nV/√Hz",
      "10 nV/√Hz",
      "100 nV/√Hz",
      "1 µV/√Hz",
      "10 µV/√Hz",
    ]);
    // Decades are evenly spaced, from the bottom of the plot to its top.
    const positions = chart.leftTicks.map((tk) => tk.pos);
    expect(positions[0]).toBeCloseTo(chart.plotTop + chart.plotHeight, 6);
    expect(positions[4]).toBeCloseTo(chart.plotTop, 6);
    for (let i = 1; i < positions.length; i++) {
      expect(positions[i - 1]! - positions[i]!).toBeCloseTo(chart.plotHeight / 4, 6);
    }
    // 2…9 × 10^k between the four decades are unlabelled grid lines.
    expect(chart.minorYPositions).toHaveLength(32);

    // The 100 nV/√Hz sample (100 Hz) sits on the 100 nV/√Hz grid line.
    const outputPoints = chart.traces[0]!.segments.flat();
    expect(outputPoints[1]!.y).toBeCloseTo(positions[2]!, 1);

    // The SVG draws those grid lines across the plot, and the linear export has none.
    const svg = parseSvg(buildPlotSvg([{ id: "noise", plotData: logPlot }]));
    const plotRight = chart.plotLeft + chart.plotWidth;
    const minorLines = Array.from(svg.querySelectorAll("line")).filter(
      (line) =>
        Number(line.getAttribute("x1")) === chart.plotLeft &&
        Number(line.getAttribute("x2")) === plotRight &&
        line.getAttribute("stroke") === PALETTES.light.handle,
    );
    expect(minorLines).toHaveLength(32);
    const linearChart = buildPlotExportLayout([{ id: "noise", plotData: noise.plot }]).charts[0]!;
    expect(linearChart.minorYPositions).toEqual([]);
    expect(linearChart.leftTicks.map((tk) => tk.label)).not.toEqual(
      chart.leftTicks.map((tk) => tk.label),
    );
  });

  it("labels 2× and 5× on a log axis spanning one decade (#746)", () => {
    // The flat divider densities (2.88 and 5.76 nV/√Hz) span the 1–10 nV/√Hz decade.
    const noise = buildNoisePlotData(noiseResult)!;
    const chart = buildPlotExportLayout([{ id: "noise", plotData: { ...noise.plot, yLog: true } }])
      .charts[0]!;
    expect(chart.leftTicks.map((tk) => tk.label)).toEqual([
      "1 nV/√Hz",
      "2 nV/√Hz",
      "5 nV/√Hz",
      "10 nV/√Hz",
    ]);
    expect(chart.minorYPositions).toHaveLength(6);
  });

  it("leaves a gap at non-positive densities on a log axis instead of breaking the export (#746)", () => {
    const withZero = buildNoisePlotData({
      ...oneOverFNoise,
      noise: {
        ...oneOverFNoise.noise!,
        output_spectrum: [1e-6, 1e-7, 0, 5e-9, -1e-9],
      },
    })!;
    const logPlot = { ...withZero.plot, yLog: true };
    const outputName = logPlot.series[0]!.name;
    const chart = buildPlotExportLayout([
      {
        id: "noise",
        plotData: logPlot,
        visibleNames: new Set([outputName]),
        showCursors: true,
        c1X: 1000,
        c2X: 10_000,
      },
    ]).charts[0]!;

    // Zero and negative values are skipped: two segments, none outside the plot box.
    const segments = chart.traces[0]!.segments;
    expect(segments).toHaveLength(2);
    for (const pt of segments.flat()) {
      expect(Number.isFinite(pt.y)).toBe(true);
      expect(pt.y).toBeGreaterThanOrEqual(chart.plotTop - 0.01);
      expect(pt.y).toBeLessThanOrEqual(chart.plotTop + chart.plotHeight + 0.01);
    }
    // The axis comes from the positive values only (5 nV/√Hz … 1 µV/√Hz).
    expect(chart.leftTicks[0]!.label).toBe("1 nV/√Hz");
    expect(chart.leftTicks[chart.leftTicks.length - 1]!.label).toBe("1 µV/√Hz");
    // No dot at C1 (0 V/√Hz has no place on the axis), a dot at C2; the readout keeps the value.
    expect(chart.cursors[0]!.dots).toHaveLength(0);
    expect(chart.cursors[1]!.dots).toHaveLength(1);
    expect(chart.readoutLines[0]!.text).toContain("0 V/√Hz");
  });

  it("keeps sub-1e-15 log Y ticks inside the plot frame with femto/atto labels (#746)", () => {
    const cases: Array<{ values: number[]; expectedLabels: string[] }> = [
      {
        values: [6e-16, 6e-16, 6e-16, 6e-16, 6e-16],
        expectedLabels: ["100 aV/√Hz", "200 aV/√Hz", "500 aV/√Hz", "1 fV/√Hz"],
      },
      {
        values: [3e-17, 3e-17, 3e-17, 3e-17, 3e-17],
        expectedLabels: ["10 aV/√Hz", "20 aV/√Hz", "50 aV/√Hz", "100 aV/√Hz"],
      },
    ];
    for (const { values, expectedLabels } of cases) {
      const noise = buildNoisePlotData({
        ...oneOverFNoise,
        noise: { ...oneOverFNoise.noise!, output_spectrum: values },
      })!;
      const logPlot = { ...noise.plot, yLog: true };
      const chart = buildPlotExportLayout([
        { id: "noise", plotData: logPlot, visibleNames: new Set([logPlot.series[0]!.name]) },
      ]).charts[0]!;
      expect(chart.leftTicks.map((tk) => tk.label)).toEqual(expectedLabels);
      for (const tk of chart.leftTicks) {
        expect(tk.pos).toBeGreaterThanOrEqual(chart.plotTop - 0.01);
        expect(tk.pos).toBeLessThanOrEqual(chart.plotTop + chart.plotHeight + 0.01);
      }
    }

    // 12-decade clamped range ([1e-30, 3e-6] -> [1e-17, 1e-5]) includes ticks down to 10 aV/√Hz.
    const clamped = buildNoisePlotData({
      ...oneOverFNoise,
      noise: { ...oneOverFNoise.noise!, output_spectrum: [1e-30, 1e-12, 1e-9, 1e-7, 3e-6] },
    })!;
    const clampedPlot = { ...clamped.plot, yLog: true };
    const clampedChart = buildPlotExportLayout([
      {
        id: "noise",
        plotData: clampedPlot,
        visibleNames: new Set([clampedPlot.series[0]!.name]),
      },
    ]).charts[0]!;
    expect(clampedChart.leftTicks[0]!.label).toBe("10 aV/√Hz");
    expect(clampedChart.leftTicks[clampedChart.leftTicks.length - 1]!.label).toBe("10 µV/√Hz");
    for (const tk of clampedChart.leftTicks) {
      expect(tk.label).not.toMatch(/^0 /);
      expect(tk.pos).toBeGreaterThanOrEqual(clampedChart.plotTop - 0.01);
      expect(tk.pos).toBeLessThanOrEqual(clampedChart.plotTop + clampedChart.plotHeight + 0.01);
    }
  });

  it("omits cursor dots inside a log Y gap while keeping the interpolated readout (#746)", () => {
    const withZero = buildNoisePlotData({
      ...oneOverFNoise,
      noise: {
        ...oneOverFNoise.noise!,
        output_spectrum: [1e-6, 1e-7, 0, 5e-9, 4e-9],
      },
    })!;
    const logPlot = { ...withZero.plot, yLog: true };
    const outputName = logPlot.series[0]!.name;
    // Halfway in log10(f) between 100 Hz (100 nV/√Hz) and 1 kHz (0 V/√Hz), where the curve has a gap.
    const chart = buildPlotExportLayout([
      {
        id: "noise",
        plotData: logPlot,
        visibleNames: new Set([outputName]),
        showCursors: true,
        c1X: Math.sqrt(100 * 1000),
        c2X: 10_000,
      },
    ]).charts[0]!;
    expect(chart.cursors[0]!.dots).toHaveLength(0);
    expect(chart.cursors[1]!.dots).toHaveLength(1);
    expect(chart.readoutLines[0]!.text).toContain("50 nV/√Hz");
  });

  it("draws and reads each step on its own samples in a large .step sweep (#764)", () => {
    const steps = Array.from({ length: 70 }, (_, step) => {
      const start = 1e-3 + step * 1e-4;
      const xs = Array.from({ length: 500 }, (_, i) =>
        i === 0 ? 0 : ((i + step / 70) / 500) * 1e-2,
      )
        .filter((x) => x < start - 1e-6 || x > start + 2e-6)
        .concat([start, start + 1e-8, start + 1e-6, start + 1.01e-6, 1e-2])
        .sort((p, q) => p - q);
      const pulse = xs.map((x) => (x > start && x < start + 1.005e-6 ? 5 : 0));
      return {
        step_index: step,
        value: step + 1,
        axis: { name: "time", unit: "s", values: xs },
        traces: ["v(a)", "v(b)"].map((name) => ({
          name,
          kind: "voltage" as const,
          unit: "V" as const,
          net: name,
          component_id: null,
          values: pulse,
          imag: null,
        })),
      };
    });
    const plotData = buildPlotData({
      analysis: "tran",
      sweep: { target: "component", name: "R1", unit: "Ω" },
      steps,
    })!;
    expect(plotData.samples).toBeDefined();

    const { name, seriesIndex } = plotData.series.find((s) => s.stepIndex === 40)!;
    const start = 1e-3 + 40 * 1e-4;
    const chart: ExportChartSpec = {
      id: "tran",
      plotData,
      visibleNames: new Set([name]),
      showCursors: true,
      c1X: start + 5e-7,
      c2X: 1e-2,
    };
    const [layout] = buildPlotExportLayout([chart]).charts;
    expect(layout!.readoutLines[0]!.text).toContain(`${name}: 5 V`);
    expect(layout!.readoutLines[1]!.text).toContain(`${name}: 0 V`);
    expect(layout!.cursors.map((c) => c.dots.length)).toEqual([1, 1]);
    // The 1 µs pulse is drawn up to its 5 V, where the C1 dot is.
    const points = layout!.traces[0]!.segments.flat();
    expect(points).toHaveLength(plotData.samples![seriesIndex - 1]!.xValues.length);
    expect(Math.min(...points.map((p) => p.y))).toBeCloseTo(layout!.cursors[0]!.dots[0]!.y, 1);
  });
});

describe("renderPlotPng & exportPlotImage", () => {
  it("draws light-theme graphics to a 2x canvas and resolves an image/png Blob", async () => {
    installFakeCanvas();
    const fillRectCalls: Array<{ fillStyle: unknown; args: number[] }> = [];
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
      type: string,
    ) {
      const ctx = origGetContext.call(this, type as "2d") as CanvasRenderingContext2D;
      const origFillRect = ctx.fillRect.bind(ctx);
      ctx.fillRect = (...args: [number, number, number, number]) => {
        fillRectCalls.push({ fillStyle: ctx.fillStyle, args });
        origFillRect(...args);
      };
      return ctx;
    });

    const plotData = buildPlotData(rcResult)!;
    const whiteBlob = await renderPlotPng(
      [{ id: "tran", plotData, visibleNames: new Set(["v(out)"]), showCursors: true, c1Index: 2 }],
      { background: "white" },
    );
    expect(whiteBlob).toBeInstanceOf(Blob);
    expect(whiteBlob?.type).toBe("image/png");
    expect(fillRectCalls.some((c) => c.fillStyle === PALETTES.light.background)).toBe(true);

    fillRectCalls.length = 0;
    const transparentBlob = await renderPlotPng(
      [{ id: "tran", plotData, visibleNames: new Set(["v(out)"]) }],
      { background: "transparent" },
    );
    expect(transparentBlob).toBeInstanceOf(Blob);
    expect(fillRectCalls.some((c) => c.fillStyle === PALETTES.light.background)).toBe(false);
  });

  it("draws the minor grid lines of a logarithmic Y axis in the PNG too (#746)", async () => {
    installFakeCanvas();
    const horizontalLines: Array<{ y: number; x1: number; x2: number }> = [];
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
      type: string,
    ) {
      const ctx = origGetContext.call(this, type as "2d") as CanvasRenderingContext2D;
      let start: { x: number; y: number } | null = null;
      ctx.moveTo = (x: number, y: number) => {
        start = { x, y };
      };
      ctx.lineTo = (x: number, y: number) => {
        if (start && start.y === y) horizontalLines.push({ y, x1: start.x, x2: x });
      };
      return ctx;
    });

    const noise = buildNoisePlotData(oneOverFNoise)!;
    const specs: ExportChartSpec[] = [{ id: "noise", plotData: { ...noise.plot, yLog: true } }];
    const chart = buildPlotExportLayout(specs).charts[0]!;
    const blob = await renderPlotPng(specs);
    expect(blob).toBeInstanceOf(Blob);

    const plotRight = chart.plotLeft + chart.plotWidth;
    for (const my of chart.minorYPositions) {
      expect(horizontalLines).toContainEqual({ y: my, x1: chart.plotLeft, x2: plotRight });
    }
  });

  it("downloads SVG via anchor fallback and uses showSaveFilePicker when available", async () => {
    const plotData = buildPlotData(rcResult)!;
    URL.createObjectURL = vi.fn(() => "blob:plot");
    URL.revokeObjectURL = vi.fn();
    onTestFinished(() => {
      delete (URL as { createObjectURL?: unknown }).createObjectURL;
      delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const blob = await exportPlotImage(
      [{ id: "tran", plotData, visibleNames: new Set(["v(out)"]) }],
      { format: "svg", background: "white", filenameBase: "mon-graphe" },
    );
    expect(blob?.type).toBe("image/svg+xml");
    expect(click).toHaveBeenCalledOnce();
    const anchor = click.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe("mon-graphe.svg");

    const write = vi.fn(async () => {});
    const close = vi.fn(async () => {});
    const showSaveFilePicker = vi.fn(async () => ({
      createWritable: async () => ({ write, close }),
    }));
    vi.stubGlobal("showSaveFilePicker", showSaveFilePicker);
    installFakeCanvas();

    await exportPlotImage([{ id: "tran", plotData, visibleNames: new Set(["v(out)"]) }], {
      format: "png",
      background: "transparent",
      filenameBase: "courbes",
    });
    expect(showSaveFilePicker).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedName: "courbes.png" }),
    );
    expect(write).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();

    // AbortError must neither alert nor fall back to anchor download
    const alertSpy = vi.fn();
    vi.stubGlobal("alert", alertSpy);
    showSaveFilePicker.mockRejectedValueOnce(new DOMException("aborted", "AbortError"));
    await exportPlotImage([{ id: "tran", plotData }], { format: "svg" });
    expect(alertSpy).not.toHaveBeenCalled();
    expect(click).toHaveBeenCalledOnce();

    // Non-AbortError falls back to <a download> without alerting
    showSaveFilePicker.mockRejectedValueOnce(new Error("picker blocked"));
    await exportPlotImage([{ id: "tran", plotData }], { format: "svg", filenameBase: "repli" });
    expect(alertSpy).not.toHaveBeenCalled();
    expect(click).toHaveBeenCalledTimes(2);
    const fallbackAnchor = click.mock.contexts[1] as HTMLAnchorElement;
    expect(fallbackAnchor.download).toBe("repli.svg");
  });

  it("returns null without calling window.alert when PNG rendering fails", async () => {
    const alertSpy = vi.fn();
    vi.stubGlobal("alert", alertSpy);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    const plotData = buildPlotData(rcResult)!;
    const blob = await exportPlotImage([{ id: "tran", plotData }], { format: "png" });
    expect(blob).toBeNull();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("streams min/max decimation for dense exports and localizes cursor readouts/filename in English (#699)", async () => {
    const n = 6000;
    const xValues = Array.from({ length: n }, (_, i) => i * 1e-4);
    const yValues = Array.from({ length: n }, (_, i) => Math.sin(i * 0.05) * 2);
    yValues[2500] = 9.5;
    yValues[2501] = -8.25;

    const denseSim: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: xValues },
      traces: [
        { name: "v(out)", kind: "voltage", unit: "V", net: "out", values: yValues, imag: null },
      ],
    };
    const densePlot = buildPlotData(denseSim)!;
    const layout = buildPlotExportLayout([
      { id: "dense", plotData: densePlot, visibleNames: new Set(["v(out)"]) },
    ]);
    const pts = layout.charts[0]!.traces[0]!.segments[0]!;
    expect(pts.length).toBeLessThan(3500);

    // Switch locale to English: cursor readout drops French spaces before colons and uses "curves.png".
    useLocaleStore.getState().setLocale("en");
    const enSvg = buildPlotSvg([
      {
        id: "dense",
        plotData: densePlot,
        visibleNames: new Set(["v(out)"]),
        showCursors: true,
        c1X: 0.1,
        c2X: 0.4,
      },
    ]);
    expect(enSvg).toContain("Δ:");
    expect(enSvg).not.toContain("Δ :");
    expect(enSvg).not.toContain(") :");

    const write = vi.fn(async () => {});
    const close = vi.fn(async () => {});
    const showSaveFilePicker = vi.fn(async () => ({
      createWritable: async () => ({ write, close }),
    }));
    vi.stubGlobal("showSaveFilePicker", showSaveFilePicker);
    installFakeCanvas();

    await exportPlotImage([{ id: "dense", plotData: densePlot }], { format: "png" });
    expect(showSaveFilePicker).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedName: "curves.png" }),
    );
    useLocaleStore.getState().setLocale("fr");
  });
});
