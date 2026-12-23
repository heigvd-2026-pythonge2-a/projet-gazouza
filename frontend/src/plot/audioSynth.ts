// Pure Web Audio resampling, normalization, and safe playback for `.tran` waveforms.
// Zero external dependencies; resamples adaptive SPICE steps onto a uniform audio buffer.

import type { MessageKey } from "../i18n";

export const DEFAULT_AUDIO_SAMPLE_RATE = 44100;
export const DEFAULT_AUDIO_TARGET_DURATION_S = 1.5;
export const MAX_AUDIO_DURATION_S = 10;
export const DEFAULT_AUDIO_MAX_GAIN = 0.25;
export const HARD_AUDIO_GAIN_CAP = 0.5;
export const DEFAULT_AUDIO_FADE_S = 0.01;

export interface TranAudioOptions {
  sampleRate?: number;
  targetDurationSec?: number;
  maxDurationSec?: number;
  maxGain?: number;
  fadeSec?: number;
}

export interface TranAudioResult {
  samples: Float32Array;
  sampleRate: number;
  durationSec: number;
  looped: boolean;
  silent: boolean;
  error: MessageKey | null;
}

export interface TranAudioPlayback {
  stop: () => void;
  durationSec: number;
  looped: boolean;
  silent: boolean;
}

function emptyAudioError(error: MessageKey, sampleRate: number): TranAudioResult {
  return {
    samples: new Float32Array(0),
    sampleRate,
    durationSec: 0,
    looped: false,
    silent: true,
    error,
  };
}

/**
 * Resample a (possibly non-uniform) `.tran` waveform into a normalized mono PCM buffer:
 * - removes DC offset,
 * - normalizes peak amplitude to at most `HARD_AUDIO_GAIN_CAP` (default `0.25`) to prevent clipping,
 * - loops short simulations up to `targetDurationSec` so pitches are clearly audible,
 * - applies raised-cosine fade-in / fade-out ramps to prevent speaker clicks.
 */
export function buildTranAudioSamples(
  xValues: readonly number[],
  yValues: readonly number[],
  options: TranAudioOptions = {},
): TranAudioResult {
  const sampleRate = Math.max(
    8000,
    Math.min(96000, Math.round(options.sampleRate ?? DEFAULT_AUDIO_SAMPLE_RATE)),
  );
  const targetDurationSec = Math.max(
    0.1,
    Math.min(MAX_AUDIO_DURATION_S, options.targetDurationSec ?? DEFAULT_AUDIO_TARGET_DURATION_S),
  );
  const maxDurationSec = Math.max(
    targetDurationSec,
    Math.min(MAX_AUDIO_DURATION_S, options.maxDurationSec ?? MAX_AUDIO_DURATION_S),
  );
  const maxGain = Math.min(
    HARD_AUDIO_GAIN_CAP,
    Math.max(0, options.maxGain ?? DEFAULT_AUDIO_MAX_GAIN),
  );
  const fadeSec = Math.max(0, options.fadeSec ?? DEFAULT_AUDIO_FADE_S);

  const count = Math.min(xValues.length, yValues.length);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < count; i++) {
    const x = xValues[i];
    const y = yValues[i];
    if (
      typeof x === "number" &&
      Number.isFinite(x) &&
      typeof y === "number" &&
      Number.isFinite(y)
    ) {
      xs.push(x);
      ys.push(y);
    }
  }
  if (xs.length < 2) {
    return emptyAudioError("plot.audio.errorTooFewPoints", sampleRate);
  }
  if (xs[xs.length - 1]! < xs[0]!) {
    xs.reverse();
    ys.reverse();
  }

  const tStart = xs[0]!;
  const tEnd = xs[xs.length - 1]!;
  const rawDuration = tEnd - tStart;
  if (!(rawDuration > 0) || !Number.isFinite(rawDuration)) {
    return emptyAudioError("plot.audio.errorZeroDuration", sampleRate);
  }

  const baseDuration = Math.min(rawDuration, maxDurationSec);
  const baseCount = Math.max(2, Math.round(baseDuration * sampleRate));
  const base = new Float64Array(baseCount);

  // Two-pointer linear resampling from adaptive SPICE timestamps onto uniform audio samples.
  let seg = 0;
  let sum = 0;
  for (let i = 0; i < baseCount; i++) {
    const t = Math.min(tStart + i / sampleRate, tEnd);
    while (seg + 1 < xs.length - 1 && xs[seg + 1]! < t) {
      seg++;
    }
    const x0 = xs[seg]!;
    const x1 = xs[seg + 1]!;
    const y0 = ys[seg]!;
    const y1 = ys[seg + 1]!;
    const ratio = x1 > x0 ? Math.max(0, Math.min(1, (t - x0) / (x1 - x0))) : 0;
    const val = y0 + ratio * (y1 - y0);
    base[i] = val;
    sum += val;
  }

  // Remove DC offset and find peak magnitude (float64 avoids float32 rounding false positives on DC rails).
  const mean = sum / baseCount;
  let peak = 0;
  for (let i = 0; i < baseCount; i++) {
    const centered = base[i]! - mean;
    base[i] = centered;
    const abs = Math.abs(centered);
    if (abs > peak) peak = abs;
  }

  const looped = baseDuration < targetDurationSec;
  const totalCount = looped
    ? Math.max(baseCount, Math.round(targetDurationSec * sampleRate))
    : baseCount;
  const durationSec = totalCount / sampleRate;
  const samples = new Float32Array(totalCount);

  const silenceThreshold = Math.max(1e-12, Math.abs(mean) * 1e-7);
  if (peak <= silenceThreshold || maxGain === 0) {
    return {
      samples,
      sampleRate,
      durationSec,
      looped,
      silent: true,
      error: null,
    };
  }

  let loopStart = 0;
  let loopLen = baseCount;
  if (looped) {
    // Align looped periodic segments on rising zero-crossings so non-integer cycle simulations
    // (e.g. 10 ms of a 440 Hz sine = 4.4 cycles) repeat without pitch shift or boundary clicks.
    let firstCross = -1;
    let lastCross = -1;
    for (let i = 1; i < baseCount; i++) {
      if (base[i - 1]! <= 0 && base[i]! > 0) {
        if (firstCross === -1) firstCross = i;
        lastCross = i;
      }
    }
    if (firstCross !== -1 && lastCross > firstCross && lastCross - firstCross >= baseCount * 0.2) {
      loopStart = firstCross;
      loopLen = lastCross - firstCross;
      // Re-center the cropped loop slice to eliminate any residual DC offset from partial cycles.
      let loopSum = 0;
      for (let i = 0; i < loopLen; i++) {
        loopSum += base[loopStart + i]!;
      }
      const loopMean = loopSum / loopLen;
      let loopPeak = 0;
      for (let i = 0; i < loopLen; i++) {
        const c = base[loopStart + i]! - loopMean;
        base[loopStart + i] = c;
        const abs = Math.abs(c);
        if (abs > loopPeak) loopPeak = abs;
      }
      if (loopPeak > silenceThreshold) {
        peak = loopPeak;
      }
    }
  }

  const scale = maxGain / peak;
  for (let i = 0; i < totalCount; i++) {
    const srcIdx = looped ? loopStart + (i % loopLen) : i;
    const scaled = base[srcIdx]! * scale;
    samples[i] = Math.max(-HARD_AUDIO_GAIN_CAP, Math.min(HARD_AUDIO_GAIN_CAP, scaled));
  }

  // Apply raised-cosine fade-in / fade-out to avoid audible clicks at buffer boundaries.
  const fadeSamples = Math.min(Math.round(fadeSec * sampleRate), Math.floor(totalCount / 4));
  if (fadeSamples > 1) {
    for (let i = 0; i < fadeSamples; i++) {
      const ramp = 0.5 * (1 - Math.cos((Math.PI * i) / (fadeSamples - 1)));
      samples[i] = samples[i]! * ramp;
      const tailIdx = totalCount - 1 - i;
      samples[tailIdx] = samples[tailIdx]! * ramp;
    }
  }

  return {
    samples,
    sampleRate,
    durationSec,
    looped,
    silent: false,
    error: null,
  };
}

interface WebAudioContextCtor {
  new (): AudioContext;
}

function getAudioContextCtor(): WebAudioContextCtor | null {
  const win = globalThis as unknown as {
    AudioContext?: WebAudioContextCtor;
    webkitAudioContext?: WebAudioContextCtor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

/** How long the browser may take to start the audio output before playback is given up. */
export const AUDIO_RESUME_TIMEOUT_MS = 3000;

/**
 * Synthesize and play a `.tran` trace via the browser's Web Audio API with volume limiting.
 */
export function playTranAudio(
  xValues: readonly number[],
  yValues: readonly number[],
  options: TranAudioOptions & { onEnded?: () => void; onError?: (error: MessageKey) => void } = {},
): TranAudioPlayback | { error: MessageKey } {
  const AudioCtx = getAudioContextCtor();
  if (!AudioCtx) {
    return { error: "plot.audio.errorUnsupported" };
  }

  const built = buildTranAudioSamples(xValues, yValues, options);
  if (built.error) {
    return { error: built.error };
  }
  if (built.silent) {
    return {
      stop: () => {},
      durationSec: 0,
      looped: built.looped,
      silent: true,
    };
  }

  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioCtx();
    const buffer = ctx.createBuffer(1, built.samples.length, built.sampleRate);
    buffer.getChannelData(0).set(built.samples);

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const gainNode = ctx.createGain();
    gainNode.gain.value = 1;

    source.connect(gainNode);
    gainNode.connect(ctx.destination);

    const activeCtx = ctx;
    let stopped = false;
    let resumeTimer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(resumeTimer);
      try {
        source.stop();
      } catch {
        // Ignore InvalidStateError if playback already ended.
      }
      try {
        source.disconnect();
        gainNode.disconnect();
      } catch {
        // Ignore disconnect errors during teardown.
      }
      if (typeof activeCtx.close === "function") {
        void activeCtx.close().catch(() => {});
      }
    };

    source.onended = () => {
      if (!stopped) {
        stopped = true;
        if (typeof activeCtx.close === "function") {
          void activeCtx.close().catch(() => {});
        }
        options.onEnded?.();
      }
    };

    const reportError = () => {
      if (stopped) return;
      cleanup();
      options.onError?.("plot.audio.errorUnsupported");
    };

    if (typeof activeCtx.resume === "function" && activeCtx.state === "suspended") {
      // `resume()` may never settle, e.g. when the browser blocks audio or no output is available.
      resumeTimer = setTimeout(reportError, AUDIO_RESUME_TIMEOUT_MS);
      void activeCtx.resume().then(
        () => {
          clearTimeout(resumeTimer);
          if (stopped) return;
          if (activeCtx.state !== "running") {
            reportError();
            return;
          }
          try {
            source.start(0);
          } catch {
            reportError();
          }
        },
        () => {
          reportError();
        },
      );
    } else {
      source.start(0);
    }

    return {
      stop: cleanup,
      durationSec: built.durationSec,
      looped: built.looped,
      silent: false,
    };
  } catch {
    if (ctx && typeof ctx.close === "function") {
      void ctx.close().catch(() => {});
    }
    return { error: "plot.audio.errorUnsupported" };
  }
}
