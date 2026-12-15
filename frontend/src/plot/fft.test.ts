import { describe, expect, it } from "vitest";

import rcTranResult from "../../../shared/fixtures/rc_tran/result.json";
import type { SimulationResult } from "../api/client";
import { computeFft } from "./fft";

describe("computeFft", () => {
  it("detects exact frequency and amplitude of a pure sine wave with uniform time steps", () => {
    const duration = 0.01; // 10 ms -> 100 Hz bin spacing
    const freq = 1000; // 1 kHz = bin 10
    const amplitude = 2.5;
    const count = 1024;
    const xs: number[] = [];
    const ys: number[] = [];

    // Include endpoint t = duration so duration = tEnd - tStart = 0.01 exactly.
    for (let i = 0; i <= count; i++) {
      const t = (i / count) * duration;
      xs.push(t);
      ys.push(amplitude * Math.sin(2 * Math.PI * freq * t));
    }

    const res = computeFft(xs, ys, { maxPoints: 1024 });
    expect(res.error).toBeNull();
    expect(res.sampleCount).toBe(1024);
    expect(res.frequencies.length).toBe(513);
    expect(res.magnitudes.length).toBe(513);
    expect(res.magnitudesDb.length).toBe(513);
    expect(res.sampleRateHz).toBeCloseTo(102400, 3);
    expect(res.peakFreqHz).toBeCloseTo(freq, 6);
    expect(res.peakMagnitude).toBeCloseTo(amplitude, 3);
  });

  it("recovers frequency and amplitude from non-uniform ngspice-like time steps", () => {
    const duration = 0.02; // 20 ms -> 50 Hz bin spacing
    const freq = 500; // 500 Hz = bin 10
    const amplitude = 3.3;

    // Build a strongly non-uniform monotonic time grid (dense bursts + coarser regions).
    const xs: number[] = [0];
    let t = 0;
    let stepIdx = 0;
    while (t < duration) {
      const dt = stepIdx % 5 === 0 ? 5e-6 : stepIdx % 3 === 0 ? 4e-5 : 1.7e-5;
      t = Math.min(duration, t + dt);
      xs.push(t);
      stepIdx++;
    }
    const ys = xs.map((ti) => amplitude * Math.cos(2 * Math.PI * freq * ti + 0.4));

    const res = computeFft(xs, ys);
    expect(res.error).toBeNull();
    expect(res.sampleCount).toBeGreaterThanOrEqual(64);
    expect(res.sampleCount & (res.sampleCount - 1)).toBe(0);
    expect(res.peakFreqHz).toBeCloseTo(freq, 1);
    expect(res.peakMagnitude).not.toBeNull();
    expect(res.peakMagnitude!).toBeCloseTo(amplitude, 1);
  });

  it("resolves a two-tone signal with peaks at both frequencies", () => {
    const duration = 0.01; // 100 Hz bin spacing
    const f1 = 1000; // bin 10
    const a1 = 4.0;
    const f2 = 3500; // bin 35
    const a2 = 1.5;
    const n = 1024;
    const xs: number[] = [];
    const ys: number[] = [];

    for (let i = 0; i <= n; i++) {
      const t = (i / n) * duration;
      xs.push(t);
      ys.push(a1 * Math.sin(2 * Math.PI * f1 * t) + a2 * Math.sin(2 * Math.PI * f2 * t));
    }

    const res = computeFft(xs, ys, { maxPoints: 1024 });
    expect(res.error).toBeNull();
    expect(res.peakFreqHz).toBeCloseTo(f1, 6);
    expect(res.peakMagnitude).toBeCloseTo(a1, 2);

    const bin1 = res.frequencies.findIndex((f) => Math.abs(f - f1) < 1e-6);
    const bin2 = res.frequencies.findIndex((f) => Math.abs(f - f2) < 1e-6);
    expect(bin1).toBe(10);
    expect(bin2).toBe(35);
    expect(res.magnitudes[bin1]).toBeCloseTo(a1, 2);
    expect(res.magnitudes[bin2]).toBeCloseTo(a2, 2);
  });

  it("separates DC offset without leaking into bin 1 under a Hann window", () => {
    const duration = 0.01;
    const dc = 5.0;
    const freq = 1000;
    const acAmp = 0.8;
    const n = 1024;
    const xs: number[] = [];
    const ys: number[] = [];

    for (let i = 0; i <= n; i++) {
      const t = (i / n) * duration;
      xs.push(t);
      ys.push(dc + acAmp * Math.sin(2 * Math.PI * freq * t));
    }

    const res = computeFft(xs, ys, { window: "hann", maxPoints: 1024 });
    expect(res.error).toBeNull();
    expect(res.magnitudes[0]).toBeCloseTo(dc, 2);
    expect(res.magnitudes[1]).toBeLessThan(1e-3);
    expect(res.peakFreqHz).toBeCloseTo(freq, 6);
    expect(res.peakMagnitude).toBeCloseTo(acAmp, 2);
  });

  it("supports both Hann and rectangular windows and reduces spectral leakage with Hann", () => {
    // Non-integer number of cycles (10.5 cycles in 10 ms -> 1050 Hz) creates leakage.
    const duration = 0.01;
    const freq = 1050;
    const n = 1024;
    const xs: number[] = [];
    const ys: number[] = [];

    for (let i = 0; i <= n; i++) {
      const t = (i / n) * duration;
      xs.push(t);
      ys.push(Math.sin(2 * Math.PI * freq * t));
    }

    const hann = computeFft(xs, ys, { window: "hann", maxPoints: 1024 });
    const rect = computeFft(xs, ys, { window: "rect", maxPoints: 1024 });

    expect(hann.error).toBeNull();
    expect(rect.error).toBeNull();
    // Far from the 1050 Hz tone (e.g. bin 60 = 6 kHz), Hann sidelobes are much lower than rect.
    expect(hann.magnitudes[60]!).toBeLessThan(rect.magnitudes[60]! * 0.1);
  });

  it("computes accurate dB magnitudes with a finite floor", () => {
    const duration = 0.01;
    const freq = 1000;
    const amplitude = 10; // 20 * log10(10) = +20 dB
    const n = 512;
    const xs: number[] = [];
    const ys: number[] = [];

    for (let i = 0; i <= n; i++) {
      const t = (i / n) * duration;
      xs.push(t);
      ys.push(amplitude * Math.sin(2 * Math.PI * freq * t));
    }

    const res = computeFft(xs, ys, { window: "rect", maxPoints: 512, dbFloor: 1e-6 });
    expect(res.error).toBeNull();
    const peakBin = res.frequencies.findIndex((f) => Math.abs(f - freq) < 1e-6);
    expect(res.magnitudesDb[peakBin]).toBeCloseTo(20, 2);

    // Every dB value must be finite and at or above the floor (-120 dB).
    for (const db of res.magnitudesDb) {
      expect(Number.isFinite(db)).toBe(true);
      expect(db).toBeGreaterThanOrEqual(-120 - 1e-9);
    }
  });

  it("handles a constant DC signal cleanly with no AC peak", () => {
    const xs = Array.from({ length: 128 }, (_, i) => i * 1e-4);
    const ys = Array.from({ length: 128 }, () => 3.3);

    const res = computeFft(xs, ys);
    expect(res.error).toBeNull();
    expect(res.magnitudes[0]).toBeCloseTo(3.3, 6);
    expect(res.peakFreqHz).toBeNull();
    expect(res.peakMagnitude).toBeNull();
    for (let k = 1; k < res.magnitudes.length; k++) {
      expect(res.magnitudes[k]).toBeLessThan(1e-12);
    }
  });

  it("returns an error result without NaN for fewer than 4 points", () => {
    for (const count of [0, 1, 3]) {
      const xs = Array.from({ length: count }, (_, i) => i * 1e-3);
      const ys = Array.from({ length: count }, (_, i) => i);
      const res = computeFft(xs, ys);
      expect(res.error).not.toBeNull();
      expect(res.frequencies).toEqual([]);
      expect(res.magnitudes).toEqual([]);
      expect(res.magnitudesDb).toEqual([]);
      expect(res.peakFreqHz).toBeNull();
      expect(res.peakMagnitude).toBeNull();
      expect(res.sampleCount).toBe(0);
      expect(res.sampleRateHz).toBe(0);
    }
  });

  it("returns an error result when total duration is zero", () => {
    const xs = [0.001, 0.001, 0.001, 0.001, 0.001];
    const ys = [0, 1, 0, -1, 0];

    const res = computeFft(xs, ys);
    expect(res.error).not.toBeNull();
    expect(res.frequencies).toEqual([]);
    expect(res.sampleCount).toBe(0);
  });

  it("clamps FFT size to a power of 2 between 64 and maxPoints and ignores non-finite samples", () => {
    const xs = [0, 1e-3, 2e-3, 3e-3, Number.NaN, 4e-3, 5e-3];
    const ys = [0, 1, 0, -1, 5, 0, 1];

    const small = computeFft(xs, ys);
    expect(small.error).toBeNull();
    expect(small.sampleCount).toBe(64);
    expect(small.magnitudes.every((m) => Number.isFinite(m))).toBe(true);

    const largeX = Array.from({ length: 1000 }, (_, i) => i * 1e-5);
    const largeY = largeX.map((t) => Math.sin(2 * Math.PI * 1000 * t));
    const clamped = computeFft(largeX, largeY, { maxPoints: 300 });
    expect(clamped.error).toBeNull();
    expect(clamped.sampleCount).toBe(256);
  });

  it("detects peak and produces non-flat dB spectrum for very low-amplitude signals (100 pA)", () => {
    const duration = 0.01; // 100 Hz bin spacing
    const freq = 1000; // bin 10
    const amplitude = 1e-10; // 100 pA -> -200 dB
    const n = 1024;
    const xs: number[] = [];
    const ysZeroDc: number[] = [];
    const ysSmallDc: number[] = [];

    for (let i = 0; i <= n; i++) {
      const t = (i / n) * duration;
      const ac = amplitude * Math.sin(2 * Math.PI * freq * t);
      xs.push(t);
      ysZeroDc.push(ac);
      ysSmallDc.push(5e-10 + ac);
    }

    for (const ys of [ysZeroDc, ysSmallDc]) {
      const res = computeFft(xs, ys, { maxPoints: 1024 });
      expect(res.error).toBeNull();
      expect(res.peakFreqHz).toBeCloseTo(freq, 6);
      expect(res.peakMagnitude).not.toBeNull();
      expect(res.peakMagnitude!).toBeCloseTo(amplitude, 12);

      const peakBin = res.frequencies.findIndex((f) => Math.abs(f - freq) < 1e-6);
      expect(res.magnitudesDb[peakBin]).toBeCloseTo(-200, 1);
      const minDb = Math.min(...res.magnitudesDb);
      const maxDb = Math.max(...res.magnitudesDb);
      expect(maxDb - minDb).toBeGreaterThan(20);
    }
  });

  it("does not hang when maxPoints exceeds 32-bit signed integer range", () => {
    const xs = Array.from({ length: 128 }, (_, i) => i * 1e-4);
    const ys = xs.map((t) => Math.sin(2 * Math.PI * 1000 * t));

    const res = computeFft(xs, ys, { maxPoints: 2 ** 31 });
    expect(res.error).toBeNull();
    expect(res.sampleCount).toBe(128);
  });

  it("ignores numerical zero noise, detects small AC ripple on large DC, and flags aliasingRisk (#699)", () => {
    const xs = Array.from({ length: 1025 }, (_, i) => (i / 1024) * 0.01);

    // Symmetric float noise (~1e-17) with zero DC mean must report no peak.
    const zeroNoise = xs.map((_, i) => (i % 2 === 0 ? 1e-17 : -1e-17));
    const zeroRes = computeFft(xs, zeroNoise, { maxPoints: 1024 });
    expect(zeroRes.error).toBeNull();
    expect(zeroRes.peakFreqHz).toBeNull();
    expect(zeroRes.peakMagnitude).toBeNull();
    expect(zeroRes.aliasingRisk).toBe(false);

    // 1 uV AC ripple riding on a 1000 V DC offset is well above 1e-12 * 1000 V = 1 nV.
    const bigDcRipple = xs.map((t) => 1000 + 1e-6 * Math.sin(2 * Math.PI * 1000 * t));
    const rippleRes = computeFft(xs, bigDcRipple, { maxPoints: 1024 });
    expect(rippleRes.error).toBeNull();
    expect(rippleRes.peakFreqHz).toBeCloseTo(1000, 6);
    expect(rippleRes.peakMagnitude!).toBeCloseTo(1e-6, 9);

    // Downsampled input (xs.length - 1 > n) flags aliasingRisk.
    const downsampled = computeFft(xs, bigDcRipple, { maxPoints: 128 });
    expect(downsampled.aliasingRisk).toBe(true);

    // Adaptive SPICE steps with >= 5% fine steps flag aliasingRisk.
    const adaptiveX = [0, 1e-6, 2e-6, 0.002, 0.004, 0.006, 0.008, 0.01];
    const adaptiveY = adaptiveX.map((t) => Math.sin(2 * Math.PI * 500 * t));
    const adaptiveRes = computeFft(adaptiveX, adaptiveY);
    expect(adaptiveRes.error).toBeNull();
    expect(adaptiveRes.aliasingRisk).toBe(true);

    // Isolated ngspice startup ramp (< 5% tiny initial steps) does not falsely trigger aliasingRisk.
    const startupX = [0, 1e-11, 5e-11, ...Array.from({ length: 100 }, (_, i) => (i + 1) * 1e-5)];
    const startupY = startupX.map((t) => Math.sin(2 * Math.PI * 500 * t));
    const startupRes = computeFft(startupX, startupY);
    expect(startupRes.error).toBeNull();
    expect(startupRes.aliasingRisk).toBe(false);

    const rc = rcTranResult as SimulationResult;
    const rcFft = computeFft(rc.axis!.values, rc.traces![0]!.values);
    expect(rcFft.error).toBeNull();
    expect(rcFft.aliasingRisk).toBe(false);
  });
});
