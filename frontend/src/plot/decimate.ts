// Min/max per-pixel decimation for high-density waveform rendering in uPlot.

import type uPlot from "uplot";

import type { SeriesSamples } from "./plotData";

export const MIN_DECIMATE_BUCKETS = 200;

export interface DecimateViewOptions {
  xValues: readonly number[];
  /** Aligned Y series arrays (same length as `xValues`). */
  yArrays: readonly ArrayLike<number | null | undefined>[];
  xMin: number;
  xMax: number;
  /** Target chart plotting width in pixels. */
  widthPx: number;
  /** Whether the X axis is logarithmic (`log10`). */
  xLog?: boolean;
  /** Whether the Y axis is logarithmic (`<= 0` samples are treated as gaps). */
  yLog?: boolean;
  /** Optional per-series visibility mask; hidden series are skipped during decimation/slicing. */
  visibleMask?: readonly boolean[];
}

export interface DecimatedPlotView {
  data: uPlot.AlignedData;
  isDecimated: boolean;
  startIdx: number;
  endIdx: number;
}

/** First index `i` in sorted ascending `arr` where `arr[i] >= target` (or `arr.length`). */
function lowerBound(arr: readonly number[], target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((arr[mid] ?? 0) < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/** Last index `i` in sorted ascending `arr` where `arr[i] <= target` (or `-1`). */
function upperBound(arr: readonly number[], target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((arr[mid] ?? 0) <= target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo - 1;
}

function sliceArrayLike(
  arr: ArrayLike<number | null | undefined>,
  start: number,
  endExclusive: number,
): (number | null)[] | Float64Array {
  if (arr instanceof Float64Array) {
    return arr.subarray(start, endExclusive);
  }
  if (Array.isArray(arr)) {
    return (arr as (number | null)[]).slice(start, endExclusive);
  }
  const len = Math.max(0, endExclusive - start);
  const out = new Array<number | null>(len);
  for (let i = 0; i < len; i++) {
    const v = arr[start + i];
    out[i] = typeof v === "number" && Number.isFinite(v) ? v : null;
  }
  return out;
}

function emptyAlignedData(seriesCount: number): uPlot.AlignedData {
  const arrays: Float64Array[] = new Array<Float64Array>(seriesCount + 1);
  for (let i = 0; i <= seriesCount; i++) {
    arrays[i] = new Float64Array(0);
  }
  return arrays;
}

/**
 * Reduce `(xValues, yArrays)` to a min/max per-pixel envelope over `[xMin, xMax]` for uPlot.
 *
 * - Binary-searches `xValues` to locate the visible index range plus one neighbor on each side
 *   so curves connect cleanly across viewport edges.
 * - When the visible sample count fits within `2 * max(widthPx, 200)` points, returns the exact
 *   full-resolution slice without decimation.
 * - Otherwise, groups samples into X-axis pixel buckets and emits up to two points per non-empty
 *   bucket preserving exact per-series `(min, max)` values in chronological order using `Float64Array`
 *   buffers (falling back to `(number | null)[]` only for series that contain non-finite gaps).
 */
export function decimatePlotDataForView(options: DecimateViewOptions): DecimatedPlotView {
  const {
    xValues,
    yArrays,
    xMin,
    xMax,
    widthPx,
    xLog = false,
    yLog = false,
    visibleMask,
  } = options;
  const n = xValues.length;
  const seriesCount = yArrays.length;
  const isSeriesVisible = (s: number) => !visibleMask || Boolean(visibleMask[s]);
  const isUsableY = (v: unknown): v is number =>
    typeof v === "number" && Number.isFinite(v) && (!yLog || v > 0);

  if (n === 0) {
    return {
      data: [xValues as number[], ...(yArrays as (number | null)[][])],
      isDecimated: false,
      startIdx: 0,
      endIdx: -1,
    };
  }

  let loX = Math.min(xMin, xMax);
  let hiX = Math.max(xMin, xMax);
  if (!Number.isFinite(loX) || !Number.isFinite(hiX)) {
    loX = xValues[0] ?? 0;
    hiX = xValues[n - 1] ?? loX;
  }

  const firstX = xValues[0] ?? 0;
  const lastX = xValues[n - 1] ?? firstX;
  if (hiX < firstX || loX > lastX) {
    return {
      data: emptyAlignedData(seriesCount),
      isDecimated: false,
      startIdx: 0,
      endIdx: -1,
    };
  }

  const firstIn = lowerBound(xValues, loX);
  const lastIn = upperBound(xValues, hiX);
  const startIdx = Math.max(0, firstIn - 1);
  const endIdx = Math.min(n - 1, lastIn + 1);

  const buckets = Math.max(
    MIN_DECIMATE_BUCKETS,
    Math.round(Number.isFinite(widthPx) ? widthPx : MIN_DECIMATE_BUCKETS),
  );
  const visibleCount = endIdx - startIdx + 1;

  if (visibleCount <= 2 * buckets) {
    if (startIdx === 0 && endIdx === n - 1) {
      return {
        data: [xValues as number[], ...(yArrays as (number | null)[][])],
        isDecimated: false,
        startIdx,
        endIdx,
      };
    }
    const endExclusive = endIdx + 1;
    const xSlice = sliceArrayLike(xValues, startIdx, endExclusive) as number[] | Float64Array;
    const sliceLen = endExclusive - startIdx;
    const ySlices = yArrays.map((arr, s) =>
      isSeriesVisible(s)
        ? sliceArrayLike(arr, startIdx, endExclusive)
        : new Array<number | null>(sliceLen).fill(null),
    );
    return {
      data: [xSlice, ...ySlices] as uPlot.AlignedData,
      isDecimated: false,
      startIdx,
      endIdx,
    };
  }

  const maxOut = 2 + 2 * buckets;
  const xBuf = new Float64Array(maxOut);
  const yBufs: (Float64Array | (number | null)[] | null)[] = new Array(seriesCount);
  for (let s = 0; s < seriesCount; s++) {
    yBufs[s] = isSeriesVisible(s) ? new Float64Array(maxOut) : null;
  }
  let outLen = 0;

  const ensureNullableBuffer = (s: number): (number | null)[] => {
    const cur = yBufs[s];
    if (Array.isArray(cur)) return cur;
    const arr = new Array<number | null>(maxOut);
    if (cur) {
      for (let i = 0; i < outLen; i++) {
        arr[i] = cur[i]!;
      }
    }
    yBufs[s] = arr;
    return arr;
  };

  const writeSample = (s: number, slot: number, raw: number | null | undefined) => {
    const buf = yBufs[s];
    if (!buf) return;
    const val = isUsableY(raw) ? raw : null;
    if (val === null) {
      const nullable = ensureNullableBuffer(s);
      nullable[slot] = null;
    } else {
      buf[slot] = val;
    }
  };

  const pushSinglePoint = (srcIdx: number) => {
    xBuf[outLen] = xValues[srcIdx] ?? 0;
    for (let s = 0; s < seriesCount; s++) {
      if (!isSeriesVisible(s)) continue;
      const yArr = yArrays[s]!;
      writeSample(s, outLen, srcIdx < yArr.length ? yArr[srcIdx] : undefined);
    }
    outLen++;
  };

  // Emit exact left boundary sample.
  pushSinglePoint(startIdx);

  const innerStart = startIdx === firstIn ? firstIn + 1 : firstIn;
  const innerEnd = endIdx === lastIn ? lastIn - 1 : lastIn;

  if (innerStart <= innerEnd) {
    const useLog = xLog && loX > 0 && hiX > loX;
    const logMin = useLog ? Math.log10(loX) : 0;
    const xSpan = useLog ? Math.log10(hiX) - logMin : hiX - loX;
    const innerSpan = Math.max(1, innerEnd - innerStart + 1);

    const bucketForIndex = (idx: number): number => {
      if (xSpan <= 0) {
        const b = Math.floor(((idx - innerStart) * buckets) / innerSpan);
        return b < 0 ? 0 : b >= buckets ? buckets - 1 : b;
      }
      const x = xValues[idx] ?? loX;
      const raw = useLog
        ? x > 0
          ? ((Math.log10(x) - logMin) * buckets) / xSpan
          : 0
        : ((x - loX) * buckets) / xSpan;
      if (!Number.isFinite(raw)) return 0;
      const b = Math.floor(raw);
      return b < 0 ? 0 : b >= buckets ? buckets - 1 : b;
    };

    let idx = innerStart;
    while (idx <= innerEnd) {
      const b = bucketForIndex(idx);
      let bEnd = idx;
      while (bEnd + 1 <= innerEnd && bucketForIndex(bEnd + 1) === b) {
        bEnd++;
      }

      if (bEnd === idx) {
        pushSinglePoint(idx);
      } else {
        xBuf[outLen] = xValues[idx] ?? 0;
        xBuf[outLen + 1] = xValues[bEnd] ?? 0;

        for (let s = 0; s < seriesCount; s++) {
          if (!isSeriesVisible(s)) continue;
          const yArr = yArrays[s]!;
          const limit = Math.min(bEnd, yArr.length - 1);
          let minVal = Infinity;
          let maxVal = -Infinity;
          let minIdx = -1;
          let maxIdx = -1;

          for (let k = idx; k <= limit; k++) {
            const v = yArr[k];
            if (isUsableY(v)) {
              if (v < minVal) {
                minVal = v;
                minIdx = k;
              }
              if (v > maxVal) {
                maxVal = v;
                maxIdx = k;
              }
            }
          }

          if (minIdx === -1) {
            const nullable = ensureNullableBuffer(s);
            nullable[outLen] = null;
            nullable[outLen + 1] = null;
          } else if (minIdx <= maxIdx) {
            yBufs[s]![outLen] = minVal;
            yBufs[s]![outLen + 1] = maxVal;
          } else {
            yBufs[s]![outLen] = maxVal;
            yBufs[s]![outLen + 1] = minVal;
          }
        }
        outLen += 2;
      }
      idx = bEnd + 1;
    }
  }

  // Emit exact right boundary sample.
  if (endIdx > startIdx) {
    pushSinglePoint(endIdx);
  }

  const xOut = outLen === maxOut ? xBuf : xBuf.subarray(0, outLen);
  const yOut = yBufs.map((buf) => {
    if (!buf) {
      return new Array<number | null>(outLen).fill(null);
    }
    if (buf instanceof Float64Array) {
      return outLen === maxOut ? buf : buf.subarray(0, outLen);
    }
    buf.length = outLen;
    return buf;
  });

  return {
    data: [xOut, ...yOut] as uPlot.AlignedData,
    isDecimated: true,
    startIdx,
    endIdx,
  };
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Value at `x` of the segment ending at sample `next` (the first one with `xValues[next] >= x`).
 * `null` outside the samples or next to a missing one.
 */
function valueBefore(series: SeriesSamples, next: number, x: number): number | null {
  const { xValues, yValues } = series;
  const x1 = xValues[next];
  if (x1 === undefined) {
    // Steps end on the same time point up to rounding.
    const last = xValues.length - 1;
    const lastX = xValues[last];
    const isLast = lastX !== undefined && x - lastX <= Math.abs(x) * 1e-12;
    return isLast ? finiteOrNull(yValues[last]) : null;
  }
  if (x1 === x) return finiteOrNull(yValues[next]);
  const x0 = xValues[next - 1];
  if (x0 === undefined) return null;
  const y0 = finiteOrNull(yValues[next - 1]);
  const y1 = finiteOrNull(yValues[next]);
  if (y0 === null || y1 === null) return null;
  return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
}

/**
 * Same purpose as `decimatePlotDataForView` for series that each have their own X samples (large
 * `.step` sweeps, linear axes): builds the shared X axis uPlot needs for the view `[xMin, xMax]`
 * only.
 *
 * - When few samples are in view, that axis is the exact union of the samples of the visible
 *   series.
 * - Otherwise it has two points per pixel, on which each series gets its own minimum and maximum
 *   over that pixel, in chronological order. A short pulse therefore stays visible at any zoom.
 *
 * The result is only valid for this view, hence `isDecimated: true` in both cases.
 */
export function decimateSampledSeriesForView(options: {
  series: readonly SeriesSamples[];
  xMin: number;
  xMax: number;
  widthPx: number;
  visibleMask: readonly boolean[];
}): DecimatedPlotView {
  const { series, widthPx, visibleMask } = options;
  const lo = Math.min(options.xMin, options.xMax);
  const hi = Math.max(options.xMin, options.xMax);
  const buckets = Math.max(
    MIN_DECIMATE_BUCKETS,
    Math.round(Number.isFinite(widthPx) ? widthPx : MIN_DECIMATE_BUCKETS),
  );

  // The signals of one step share the same X array: count and merge it once.
  const axes = new Set(series.filter((_, s) => visibleMask[s]).map((s) => s.xValues));
  let inView = 0;
  for (const axis of axes) {
    inView += Math.max(0, upperBound(axis, hi) - lowerBound(axis, lo) + 1);
  }

  let xOut: number[];
  let toValues: (s: SeriesSamples) => (number | null)[];

  if (inView <= 2 * buckets || !(hi > lo)) {
    const merged = new Set<number>([lo, hi]);
    for (const axis of axes) {
      const end = upperBound(axis, hi);
      for (let i = lowerBound(axis, lo); i <= end; i++) merged.add(axis[i]!);
    }
    xOut = [...merged].sort((a, b) => a - b);
    toValues = (s) => {
      let next = lowerBound(s.xValues, lo);
      return xOut.map((x) => {
        while (next < s.xValues.length && s.xValues[next]! < x) next++;
        return valueBefore(s, next, x);
      });
    };
  } else {
    const width = (hi - lo) / buckets;
    xOut = [lo];
    for (let b = 0; b < buckets; b++) {
      xOut.push(lo + (b + 0.25) * width, lo + (b + 0.75) * width);
    }
    xOut.push(hi);
    toValues = (s) => {
      const { xValues, yValues } = s;
      let next = lowerBound(xValues, lo);
      let edgeValue = valueBefore(s, next, lo);
      const out: (number | null)[] = [edgeValue];
      for (let b = 0; b < buckets; b++) {
        // The envelope covers the segments crossing the pixel, hence the values on both edges.
        let min = edgeValue;
        let max = edgeValue;
        let minIsLast = false;
        const take = (y: number | null) => {
          if (y === null) return;
          if (min === null || y < min) {
            min = y;
            minIsLast = true;
          }
          if (max === null || y > max) {
            max = y;
            minIsLast = false;
          }
        };
        const edge = b === buckets - 1 ? hi : lo + (b + 1) * width;
        while (next < xValues.length && xValues[next]! < edge) {
          take(finiteOrNull(yValues[next]));
          next++;
        }
        edgeValue = valueBefore(s, next, edge);
        take(edgeValue);
        if (minIsLast) out.push(max, min);
        else out.push(min, max);
      }
      out.push(edgeValue);
      return out;
    };
  }

  const hidden = new Array<number | null>(xOut.length).fill(null);
  return {
    data: [xOut, ...series.map((s, i) => (visibleMask[i] ? toValues(s) : hidden))],
    isDecimated: true,
    startIdx: 0,
    endIdx: xOut.length - 1,
  };
}
