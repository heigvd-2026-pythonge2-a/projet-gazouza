// Pure TypeScript radix-2 Cooley-Tukey FFT for time-domain simulation traces.

import type { MessageKey } from "../i18n";

export type FftWindow = "hann" | "rect";

export interface FftOptions {
  /** Window function applied to the AC component before the FFT (default `"hann"`). */
  window?: FftWindow;
  /** Maximum resampled FFT size, rounded down to a power of 2 (default `16384`). */
  maxPoints?: number;
  /** Magnitude floor used for dB conversion to avoid `-Infinity` (default `1e-12`). */
  dbFloor?: number;
}

export interface FftResult {
  /** Single-sided frequency bins in Hz (`0` to `sampleRateHz / 2`), length `N / 2 + 1`. */
  frequencies: number[];
  /** Single-sided linear peak magnitudes (same unit as input), length `N / 2 + 1`. */
  magnitudes: number[];
  /** Single-sided magnitudes in dB (`20 * log10(max(mag, floor))`), length `N / 2 + 1`. */
  magnitudesDb: number[];
  /** Dominant non-DC peak frequency (`k >= 1`), or `null` when unavailable or flat. */
  peakFreqHz: number | null;
  /** Linear magnitude at `peakFreqHz`, or `null` when unavailable or flat. */
  peakMagnitude: number | null;
  /** Power-of-2 resampled FFT size (`0` on error). */
  sampleCount: number;
  /** Uniform resampling rate in Hz (`0` on error). */
  sampleRateHz: number;
  /** True when adaptive or downsampled time steps exceed Nyquist guarantees without anti-aliasing. */
  aliasingRisk: boolean;
  /** Message key of the reason the spectrum cannot be computed, otherwise `null`. */
  error: MessageKey | null;
}

const MIN_FFT_SIZE = 64;
const DEFAULT_MAX_POINTS = 16384;
const MAX_ALLOWED_POINTS = 2 ** 20;
export const DEFAULT_FFT_DB_FLOOR = 1e-12;
const PEAK_ABS_EPSILON = 1e-15;
const PEAK_REL_EPSILON = 1e-12;

function emptyResult(error: MessageKey): FftResult {
  return {
    frequencies: [],
    magnitudes: [],
    magnitudesDb: [],
    peakFreqHz: null,
    peakMagnitude: null,
    sampleCount: 0,
    sampleRateHz: 0,
    aliasingRisk: false,
    error,
  };
}

/** Smallest power of 2 greater than or equal to `n` (at least 1). */
function nextPowerOf2(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

/** Largest power of 2 less than or equal to `n` (at least 1). */
function prevPowerOf2(n: number): number {
  let p = 1;
  while (p * 2 <= n) p *= 2;
  return p;
}

/**
 * In-place iterative radix-2 Cooley-Tukey FFT.
 * `re` and `im` must share the same power-of-2 length.
 */
function fftRadix2(re: Float64Array, im: Float64Array): void {
  const n = re.length;

  // Bit-reversal permutation.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tmpRe = re[i]!;
      re[i] = re[j]!;
      re[j] = tmpRe;
      const tmpIm = im[i]!;
      im[i] = im[j]!;
      im[j] = tmpIm;
    }
  }

  // Butterfly stages.
  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);

    for (let start = 0; start < n; start += len) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < halfLen; k++) {
        const evenIdx = start + k;
        const oddIdx = evenIdx + halfLen;
        const oddRe = re[oddIdx]!;
        const oddIm = im[oddIdx]!;

        const tRe = wRe * oddRe - wIm * oddIm;
        const tIm = wRe * oddIm + wIm * oddRe;

        re[oddIdx] = re[evenIdx]! - tRe;
        im[oddIdx] = im[evenIdx]! - tIm;
        re[evenIdx] = re[evenIdx]! + tRe;
        im[evenIdx] = im[evenIdx]! + tIm;

        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }
}

/**
 * Linearly resample a (possibly non-uniform) time series onto `n` uniform samples
 * `t_i = tStart + (i / n) * duration` for `i = 0 .. n - 1` (endpoint-exclusive).
 */
function resampleUniform(
  xs: readonly number[],
  ys: readonly number[],
  n: number,
  tStart: number,
  duration: number,
): Float64Array {
  const out = new Float64Array(n);
  const lastIdx = xs.length - 1;
  let j = 0;

  for (let i = 0; i < n; i++) {
    const targetT = tStart + (i / n) * duration;
    while (j + 1 < lastIdx && xs[j + 1]! < targetT) {
      j++;
    }
    const t0 = xs[j]!;
    const t1 = xs[j + 1]!;
    if (targetT <= t0 || t1 <= t0) {
      out[i] = ys[j]!;
    } else if (targetT >= t1) {
      out[i] = ys[j + 1]!;
    } else {
      const alpha = (targetT - t0) / (t1 - t0);
      out[i] = ys[j]! + alpha * (ys[j + 1]! - ys[j]!);
    }
  }
  return out;
}

/**
 * Compute the single-sided amplitude spectrum of a time-domain trace.
 *
 * Non-uniform `.tran` ngspice time steps are linearly resampled onto a uniform power-of-2 grid
 * before applying the chosen window (`hann` or `rect`) and radix-2 Cooley-Tukey FFT.
 * The DC mean is separated prior to windowing so that a DC offset does not leak into bin 1 under
 * a Hann window, while bin 0 still reports the true DC magnitude (`|mean|`).
 */
export function computeFft(
  xValues: readonly number[],
  values: readonly number[],
  options: FftOptions = {},
): FftResult {
  const pairCount = Math.min(xValues.length, values.length);
  const cleanX: number[] = [];
  const cleanY: number[] = [];
  let sorted = true;

  for (let i = 0; i < pairCount; i++) {
    const x = xValues[i]!;
    const y = values[i]!;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (cleanX.length > 0 && x < cleanX[cleanX.length - 1]!) {
      sorted = false;
    }
    cleanX.push(x);
    cleanY.push(y);
  }

  if (cleanX.length < 4) {
    return emptyResult("plot.fft.errorTooFewPoints");
  }

  let xs = cleanX;
  let ys = cleanY;
  if (!sorted) {
    const order = cleanX.map((_, idx) => idx).sort((a, b) => cleanX[a]! - cleanX[b]!);
    xs = order.map((idx) => cleanX[idx]!);
    ys = order.map((idx) => cleanY[idx]!);
  }

  const tStart = xs[0]!;
  const tEnd = xs[xs.length - 1]!;
  const duration = tEnd - tStart;
  if (!Number.isFinite(duration) || duration <= 0) {
    return emptyResult("plot.fft.errorZeroDuration");
  }

  const rawMax =
    options.maxPoints !== undefined && Number.isFinite(options.maxPoints)
      ? Math.floor(options.maxPoints)
      : DEFAULT_MAX_POINTS;
  const clampedMax = Math.min(Math.max(MIN_FFT_SIZE, rawMax), MAX_ALLOWED_POINTS);
  const maxN = prevPowerOf2(clampedMax);
  const n = Math.min(maxN, Math.max(MIN_FFT_SIZE, nextPowerOf2(Math.min(xs.length, maxN))));

  const resampled = resampleUniform(xs, ys, n, tStart, duration);

  const dtUniform = duration / n;
  let totalDt = 0;
  let fineDtCount = 0;
  for (let i = 1; i < xs.length; i++) {
    const dt = xs[i]! - xs[i - 1]!;
    if (dt > 0) {
      totalDt++;
      if (dtUniform > dt * 2) {
        fineDtCount++;
      }
    }
  }
  // Ignore isolated ngspice startup ramp steps (< 5% of intervals); flag genuine fine-step bursts or downsampling.
  const aliasingRisk = xs.length - 1 > n || (totalDt > 0 && fineDtCount / totalDt >= 0.05);

  // Separate DC mean before windowing to prevent Hann sidelobe leakage into bin 1.
  let sum = 0;
  let maxAbs = 0;
  for (let i = 0; i < n; i++) {
    const v = resampled[i]!;
    sum += v;
    const absV = Math.abs(v);
    if (absV > maxAbs) maxAbs = absV;
  }
  const mean = sum / n;

  const windowKind: FftWindow = options.window ?? "hann";
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  let windowSum = 0;

  if (windowKind === "hann") {
    const twoPiOverN = (2 * Math.PI) / n;
    for (let i = 0; i < n; i++) {
      const w = 0.5 * (1 - Math.cos(twoPiOverN * i));
      re[i] = (resampled[i]! - mean) * w;
      windowSum += w;
    }
  } else {
    for (let i = 0; i < n; i++) {
      re[i] = resampled[i]! - mean;
    }
    windowSum = n;
  }

  fftRadix2(re, im);

  const sampleRateHz = n / duration;
  const binWidthHz = sampleRateHz / n;
  const halfBins = (n >> 1) + 1;
  const dbFloor =
    options.dbFloor !== undefined && Number.isFinite(options.dbFloor) && options.dbFloor > 0
      ? options.dbFloor
      : DEFAULT_FFT_DB_FLOOR;

  const frequencies = new Array<number>(halfBins);
  const magnitudes = new Array<number>(halfBins);
  const magnitudesDb = new Array<number>(halfBins);

  const dcMag = Math.abs(mean);
  frequencies[0] = 0;
  magnitudes[0] = dcMag;
  magnitudesDb[0] = 20 * Math.log10(Math.max(dcMag, dbFloor));

  let peakFreqHz: number | null = null;
  let peakMagnitude: number | null = null;
  const peakNoiseFloor = Math.max(PEAK_ABS_EPSILON, PEAK_REL_EPSILON * maxAbs);

  for (let k = 1; k < halfBins; k++) {
    const rawMag = Math.hypot(re[k]!, im[k]!);
    const scale = k === halfBins - 1 ? 1 / windowSum : 2 / windowSum;
    const mag = rawMag * scale;
    const freq = k * binWidthHz;

    frequencies[k] = freq;
    magnitudes[k] = mag;
    magnitudesDb[k] = 20 * Math.log10(Math.max(mag, dbFloor));

    if (mag > peakNoiseFloor && (peakMagnitude === null || mag > peakMagnitude)) {
      peakMagnitude = mag;
      peakFreqHz = freq;
    }
  }

  return {
    frequencies,
    magnitudes,
    magnitudesDb,
    peakFreqHz,
    peakMagnitude,
    sampleCount: n,
    sampleRateHz,
    aliasingRisk,
    error: null,
  };
}
