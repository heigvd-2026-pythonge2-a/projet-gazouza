import { describe, expect, it } from "vitest";

import {
  MIN_DECIMATE_BUCKETS,
  decimatePlotDataForView,
  decimateSampledSeriesForView,
} from "./decimate";

describe("decimatePlotDataForView", () => {
  it("returns original arrays untouched when total points fit within 2 * buckets", () => {
    const xValues = [0, 1, 2, 3, 4];
    const y1 = [0, 2, -1, 3, 1];
    const y2 = [10, 11, 12, 13, 14];

    const res = decimatePlotDataForView({
      xValues,
      yArrays: [y1, y2],
      xMin: 0,
      xMax: 4,
      widthPx: 800,
    });

    expect(res.isDecimated).toBe(false);
    expect(res.startIdx).toBe(0);
    expect(res.endIdx).toBe(4);
    expect(res.data[0]).toBe(xValues);
    expect(res.data[1]).toBe(y1);
    expect(res.data[2]).toBe(y2);
  });

  it("returns exact sub-range with one neighbor on each side when zoomed into a dense curve", () => {
    const n = 5000;
    const xValues = Array.from({ length: n }, (_, i) => i * 0.001);
    const yValues = Array.from({ length: n }, (_, i) => Math.sin(i * 0.1));

    // Range [1.0005, 1.0105] covers indices 1001..1010 plus neighbors 1000 and 1011 (12 points <= 2 * 200).
    const res = decimatePlotDataForView({
      xValues,
      yArrays: [yValues],
      xMin: 1.0005,
      xMax: 1.0105,
      widthPx: 200,
    });

    expect(res.isDecimated).toBe(false);
    expect(res.startIdx).toBe(1000);
    expect(res.endIdx).toBe(1011);
    expect(res.data[0]).toHaveLength(12);
    expect(Array.from(res.data[0] as number[])).toEqual(xValues.slice(1000, 1012));
    expect(Array.from(res.data[1] as number[])).toEqual(yValues.slice(1000, 1012));
  });

  it("handles ranges outside bounds and ranges strictly between two sparse samples", () => {
    const xValues = [0, 10, 20];
    const yValues = [1, 5, 2];

    const outLeft = decimatePlotDataForView({
      xValues,
      yArrays: [yValues],
      xMin: -5,
      xMax: -1,
      widthPx: 400,
    });
    expect(outLeft.isDecimated).toBe(false);
    expect(outLeft.data[0]).toHaveLength(0);

    const between = decimatePlotDataForView({
      xValues,
      yArrays: [yValues],
      xMin: 2,
      xMax: 8,
      widthPx: 400,
    });
    expect(between.isDecimated).toBe(false);
    expect(Array.from(between.data[0] as number[])).toEqual([0, 10]);
    expect(Array.from(between.data[1] as number[])).toEqual([1, 5]);
  });

  it("preserves exact min/max envelope and sharp spikes across multiple traces using Float64Array", () => {
    const n = 20_000;
    const xValues = new Array<number>(n);
    const y1 = new Array<number>(n);
    const y2 = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      xValues[i] = i * 1e-6;
      y1[i] = Math.sin(i * 0.01);
      y2[i] = Math.cos(i * 0.01) * 0.5;
    }
    // Inject sharp spikes inside dense buckets on different traces at different indices.
    y1[3333] = 12.5;
    y1[3334] = -9.25;
    y2[12345] = -7.75;
    y2[12349] = 8.5;

    const res = decimatePlotDataForView({
      xValues,
      yArrays: [y1, y2],
      xMin: xValues[0]!,
      xMax: xValues[n - 1]!,
      widthPx: 400,
    });

    expect(res.isDecimated).toBe(true);
    expect(res.data[0]).toBeInstanceOf(Float64Array);
    expect(res.data[1]).toBeInstanceOf(Float64Array);
    expect(res.data[2]).toBeInstanceOf(Float64Array);
    expect(res.data[0].length).toBeLessThanOrEqual(2 + 2 * 400);

    const outX = res.data[0] as Float64Array;
    const out1 = res.data[1] as Float64Array;
    const out2 = res.data[2] as Float64Array;

    // Endpoints preserved.
    expect(outX[0]).toBe(xValues[0]);
    expect(out1[0]).toBe(y1[0]);
    expect(outX[outX.length - 1]).toBe(xValues[n - 1]);
    expect(out1[out1.length - 1]).toBe(y1[n - 1]);

    // X is monotonically non-decreasing.
    for (let i = 1; i < outX.length; i++) {
      expect(outX[i]!).toBeGreaterThanOrEqual(outX[i - 1]!);
    }

    // Every injected spike peak and trough is preserved in the decimated envelope.
    expect(Math.max(...out1)).toBe(12.5);
    expect(Math.min(...out1)).toBe(-9.25);
    expect(Math.min(...out2)).toBe(-7.75);
    expect(Math.max(...out2)).toBe(8.5);
  });

  it("orders bucket extrema chronologically (min then max when rising, max then min when falling)", () => {
    // 1000 points -> with widthPx=200 (400 threshold), decimated.
    // Put all points in [0, 1] with a rising spike in first half and falling spike in second half.
    const n = 1000;
    const xValues = Array.from({ length: n }, (_, i) => i / (n - 1));
    const yRising = Array.from({ length: n }, (_, i) => i);
    const yFalling = Array.from({ length: n }, (_, i) => n - 1 - i);

    const res = decimatePlotDataForView({
      xValues,
      yArrays: [yRising, yFalling],
      xMin: 0,
      xMax: 1,
      widthPx: 100, // clamped to MIN_DECIMATE_BUCKETS (200)
    });

    expect(res.isDecimated).toBe(true);
    expect(res.data[0].length).toBeLessThanOrEqual(2 + 2 * MIN_DECIMATE_BUCKETS);

    const outR = res.data[1] as Float64Array;
    const outF = res.data[2] as Float64Array;
    for (let i = 1; i < outR.length; i++) {
      expect(outR[i]!).toBeGreaterThanOrEqual(outR[i - 1]!);
      expect(outF[i]!).toBeLessThanOrEqual(outF[i - 1]!);
    }
  });

  it("handles null and non-finite values without emitting NaN into uPlot series", () => {
    const n = 2000;
    const xValues = Array.from({ length: n }, (_, i) => i);
    const clean = Array.from({ length: n }, (_, i) => Math.sin(i * 0.05));
    const withGaps: (number | null)[] = Array.from({ length: n }, (_, i) =>
      i >= 400 && i <= 600 ? null : i === 900 ? Number.NaN : i * 0.5,
    );

    const res = decimatePlotDataForView({
      xValues,
      yArrays: [clean, withGaps],
      xMin: 0,
      xMax: n - 1,
      widthPx: 200,
    });

    expect(res.isDecimated).toBe(true);
    // Clean series stays a compact Float64Array; gap series converts to nullable array with null (never NaN).
    expect(res.data[1]).toBeInstanceOf(Float64Array);
    expect(Array.isArray(res.data[2])).toBe(true);
    const gapOut = res.data[2] as (number | null)[];
    expect(gapOut.some((v) => v === null)).toBe(true);
    expect(gapOut.some((v) => typeof v === "number" && Number.isNaN(v))).toBe(false);
  });

  it("supports logarithmic X bucketing for dense .ac sweeps", () => {
    const n = 5000;
    const xValues = Array.from({ length: n }, (_, i) => 10 ** (1 + (4 * i) / (n - 1)));
    const yValues = Array.from({ length: n }, (_, i) => -20 * Math.log10(1 + xValues[i]! / 1000));

    const res = decimatePlotDataForView({
      xValues,
      yArrays: [yValues],
      xMin: xValues[0]!,
      xMax: xValues[n - 1]!,
      widthPx: 300,
      xLog: true,
    });

    expect(res.isDecimated).toBe(true);
    expect(res.data[0].length).toBeLessThanOrEqual(2 + 2 * 300);
    // Verify logarithmic coverage includes low-frequency decades, not just high-frequency tail.
    const outX = res.data[0] as Float64Array;
    const countUnder100Hz = Array.from(outX).filter((x) => x < 100).length;
    expect(countUnder100Hz).toBeGreaterThan(50);
  });

  it("decimates 8 x 1,000,000 points quickly with low memory overhead", () => {
    const n = 1_000_000;
    const xValues = new Array<number>(n);
    const yArrays: number[][] = Array.from({ length: 8 }, () => new Array<number>(n));
    for (let i = 0; i < n; i++) {
      xValues[i] = i * 1e-9;
      for (let s = 0; s < 8; s++) {
        yArrays[s]![i] = ((i + s * 17) % 100) * 0.05;
      }
    }

    const t0 = performance.now();
    const res = decimatePlotDataForView({
      xValues,
      yArrays,
      xMin: 0,
      xMax: xValues[n - 1]!,
      widthPx: 800,
    });
    const elapsedMs = performance.now() - t0;

    expect(res.isDecimated).toBe(true);
    expect(res.data).toHaveLength(9);
    expect(res.data[0].length).toBeLessThanOrEqual(2 + 2 * 800);
    // Generous upper bound so shared CI runners under parallel Vitest load do not flake,
    // while still catching accidental quadratic regressions.
    expect(elapsedMs).toBeLessThan(5000);
  });

  it("skips scanning hidden series when visibleMask is provided (#699)", () => {
    const n = 5000;
    const xValues = Array.from({ length: n }, (_, i) => i * 1e-4);
    const visibleY = Array.from({ length: n }, (_, i) => Math.sin(i * 0.05));
    const hiddenBacking = Array.from({ length: n }, (_, i) => i);
    const guardedHidden = new Proxy(hiddenBacking, {
      get(target, prop) {
        if (prop === "length") return target.length;
        throw new Error(`Hidden series index ${String(prop)} must not be read`);
      },
    });

    const decimated = decimatePlotDataForView({
      xValues,
      yArrays: [visibleY, guardedHidden],
      xMin: xValues[0]!,
      xMax: xValues[n - 1]!,
      widthPx: 250,
      visibleMask: [true, false],
    });
    expect(decimated.isDecimated).toBe(true);
    expect(decimated.data[1]).toBeInstanceOf(Float64Array);
    expect((decimated.data[2] as (number | null)[]).every((v) => v === null)).toBe(true);

    const sliced = decimatePlotDataForView({
      xValues,
      yArrays: [visibleY, guardedHidden],
      xMin: 0.1,
      xMax: 0.11,
      widthPx: 250,
      visibleMask: [true, false],
    });
    expect(sliced.isDecimated).toBe(false);
    expect((sliced.data[2] as (number | null)[]).every((v) => v === null)).toBe(true);
  });

  it("ignores non-positive Y values inside mixed buckets and emits gaps when yLog is set", () => {
    // 1000 points over widthPx=200 (200 buckets -> 5 points per bucket).
    const n = 1000;
    const xValues = Array.from({ length: n }, (_, i) => i);
    // Samples 100..109 (two full buckets) are <= 0; sample 502 has a stray 0 inside a positive bucket.
    const yValues = Array.from({ length: n }, (_, i) => {
      if (i >= 100 && i < 105) return 0;
      if (i >= 105 && i < 110) return -1e-9;
      if (i === 502) return 0;
      if (i === 503) return -2e-9;
      return 1e-9 + (i % 5) * 1e-10;
    });

    const res = decimatePlotDataForView({
      xValues,
      yArrays: [yValues],
      xMin: 0,
      xMax: n - 1,
      widthPx: 200,
      yLog: true,
    });

    expect(res.isDecimated).toBe(true);
    expect(Array.isArray(res.data[1])).toBe(true);
    const outX = Array.from(res.data[0]);
    const outY = res.data[1] as (number | null)[];

    // No <= 0 values leak through; all-non-positive buckets become null gaps.
    expect(outY.every((v) => v === null || v > 0)).toBe(true);
    const gapPoints = outX.filter((x, i) => x >= 100 && x < 110 && outY[i] === null);
    expect(gapPoints.length).toBeGreaterThan(0);

    // The mixed bucket around x = 500 keeps its positive minimum (1e-9), not 0 or -2e-9.
    const mixedIdxs = outX.map((x, i) => (x >= 498 && x <= 506 ? i : -1)).filter((i) => i >= 0);
    expect(mixedIdxs.length).toBeGreaterThan(0);
    for (const i of mixedIdxs) {
      expect(outY[i]).not.toBeNull();
      expect(outY[i]!).toBeGreaterThanOrEqual(1e-9);
    }
  });
});

describe("decimateSampledSeriesForView (#764)", () => {
  // Each series has a 1 µs pulse of its own height, on its own time points.
  const series = Array.from({ length: 80 }, (_, s) => {
    const start = 1e-3 + s * 1.1e-4;
    const xValues = [
      ...Array.from({ length: 100 }, (_, i) => (i === 0 ? 0 : ((i + s / 80) / 100) * 1e-2)),
      start,
      start + 1e-8,
      start + 1e-6,
      start + 1.01e-6,
      1e-2,
    ]
      .filter((x) => x <= 1e-2)
      .sort((a, b) => a - b);
    const yValues = xValues.map((x) => (x > start && x < start + 1.005e-6 ? s + 1 : 0));
    return { xValues, yValues };
  });
  const all = series.map(() => true);
  const peak = (values: ArrayLike<number | null | undefined>) =>
    Math.max(...Array.from(values, (v) => v ?? -Infinity));

  it("shows every pulse over the full range, in chronological order", () => {
    const view = decimateSampledSeriesForView({
      series,
      xMin: 0,
      xMax: 1e-2,
      widthPx: 600,
      visibleMask: all,
    });
    const xs = Array.from(view.data[0]);
    expect(xs).toHaveLength(2 + 2 * 600);
    expect(xs[0]).toBe(0);
    expect(xs[xs.length - 1]).toBe(1e-2);
    expect(xs.every((x, i) => i === 0 || x > xs[i - 1]!)).toBe(true);
    series.forEach((s, i) => {
      const ys = view.data[i + 1]!;
      expect(peak(ys)).toBe(i + 1);
      expect(Array.from(ys)).not.toContain(null);
      const start = s.xValues[s.yValues.findIndex((y) => y > 0) - 1]!;
      const at = xs[Array.from(ys).indexOf(i + 1)]!;
      expect(Math.abs(at - start)).toBeLessThan(2 * (1e-2 / 600));
    });
  });

  it("returns the exact samples when few of them are in view", () => {
    const start = 1e-3 + 10 * 1.1e-4;
    const view = decimateSampledSeriesForView({
      series,
      xMin: start - 1e-7,
      xMax: start + 2e-6,
      widthPx: 600,
      visibleMask: all,
    });
    const xs = Array.from(view.data[0]);
    const own = series[10]!;
    own.xValues.forEach((x, i) => {
      if (x < start - 1e-7 || x > start + 2e-6) return;
      expect(view.data[11]![xs.indexOf(x)]).toBe(own.yValues[i]);
    });
    expect(xs).toContain(start + 1e-8);
    // The other steps have no sample there: their curve is interpolated, not cut.
    expect(Array.from(view.data[1]!)).not.toContain(null);
  });

  it("leaves a gap for missing samples and outside of a series, and skips hidden series", () => {
    const xValues = Array.from({ length: 3000 }, (_, i) => i);
    const gap = xValues.map((x) => (x >= 1000 && x < 2000 ? null : 1));
    const short = { xValues: xValues.slice(0, 1500), yValues: xValues.slice(0, 1500) };
    const view = decimateSampledSeriesForView({
      series: [{ xValues, yValues: gap }, short, { xValues, yValues: xValues }],
      xMin: 0,
      xMax: 2999,
      widthPx: 300,
      visibleMask: [true, true, false],
    });
    const xs = Array.from(view.data[0]);
    xs.forEach((x, i) => {
      if (x > 1010 && x < 1990) expect(view.data[1]![i]).toBeNull();
      if (x < 990 || x > 2010) expect(view.data[1]![i]).toBe(1);
      if (x > 1510) expect(view.data[2]![i]).toBeNull();
      if (x < 1490) expect(view.data[2]![i]).toBeCloseTo(x, -1.3);
      expect(view.data[3]![i]).toBeNull();
    });
  });
});
