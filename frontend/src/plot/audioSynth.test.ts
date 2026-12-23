import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AUDIO_RESUME_TIMEOUT_MS,
  DEFAULT_AUDIO_MAX_GAIN,
  HARD_AUDIO_GAIN_CAP,
  buildTranAudioSamples,
  playTranAudio,
} from "./audioSynth";
import { computeFft } from "./fft";

describe("buildTranAudioSamples (#618)", () => {
  it("resamples and loops a 440 Hz sine wave so its pitch stays at 440 Hz (A4) with safe volume", () => {
    // 10 ms transient of a 440 Hz sine with a +5 V DC offset and 10 V amplitude.
    const freq = 440;
    const duration = 0.01;
    const n = 400;
    const xs = Array.from({ length: n }, (_, i) => (i / (n - 1)) * duration);
    const ys = xs.map((t) => 5 + 10 * Math.sin(2 * Math.PI * freq * t));

    const res = buildTranAudioSamples(xs, ys, { sampleRate: 44100, targetDurationSec: 1.0 });
    expect(res.error).toBeNull();
    expect(res.silent).toBe(false);
    expect(res.looped).toBe(true);
    expect(res.durationSec).toBeCloseTo(1.0, 2);

    // Peak amplitude is normalized and strictly limited to DEFAULT_AUDIO_MAX_GAIN (<= HARD_AUDIO_GAIN_CAP).
    let maxAbs = 0;
    for (let i = 0; i < res.samples.length; i++) {
      const a = Math.abs(res.samples[i]!);
      if (a > maxAbs) maxAbs = a;
    }
    expect(maxAbs).toBeGreaterThan(DEFAULT_AUDIO_MAX_GAIN * 0.9);
    expect(maxAbs).toBeLessThanOrEqual(DEFAULT_AUDIO_MAX_GAIN + 1e-6);

    // Raised-cosine fade-in / fade-out starts and ends at 0 (no clicks).
    expect(Math.abs(res.samples[0]!)).toBe(0);
    expect(Math.abs(res.samples[res.samples.length - 1]!)).toBe(0);

    // Verify dominant frequency via FFT matches 440 Hz (A4).
    const audioX = Array.from({ length: 4096 }, (_, i) => i / res.sampleRate);
    const audioY = Array.from(res.samples.subarray(4096, 8192));
    const fft = computeFft(audioX, audioY);
    expect(fft.error).toBeNull();
    expect(fft.peakFreqHz).toBeGreaterThan(430);
    expect(fft.peakFreqHz).toBeLessThan(450);
  });

  it("hard-caps extreme gain requests and handles silent DC signals and invalid inputs", () => {
    const xs = [0, 0.001, 0.002, 0.003, 0.004];
    const huge = [0, 1000, 0, -1000, 0];
    const capped = buildTranAudioSamples(xs, huge, { maxGain: 10, targetDurationSec: 0.2 });
    expect(capped.error).toBeNull();
    for (let i = 0; i < capped.samples.length; i++) {
      expect(Math.abs(capped.samples[i]!)).toBeLessThanOrEqual(HARD_AUDIO_GAIN_CAP + 1e-6);
    }

    const dc = buildTranAudioSamples(xs, [5, 5, 5, 5, 5], { targetDurationSec: 0.2 });
    expect(dc.error).toBeNull();
    expect(dc.silent).toBe(true);
    expect(dc.samples.every((v) => v === 0)).toBe(true);

    // Non-float32-exact DC rail (3.3 V) and tiny ngspice numerical noise must also be detected as silent.
    const dc33 = buildTranAudioSamples(xs, [3.3, 3.3, 3.3, 3.3, 3.3], { targetDurationSec: 0.2 });
    expect(dc33.error).toBeNull();
    expect(dc33.silent).toBe(true);
    expect(dc33.samples.every((v) => v === 0)).toBe(true);

    const dcNoisy = buildTranAudioSamples(xs, [3.3, 3.3 + 1e-10, 3.3 - 1e-10, 3.3, 3.3], {
      targetDurationSec: 0.2,
    });
    expect(dcNoisy.silent).toBe(true);

    // Very short simulation (< 1 sample period at 44.1 kHz) must not extrapolate beyond tEnd.
    const ultraShort = buildTranAudioSamples([0, 5e-6, 10e-6], [0, 1, 0], {
      sampleRate: 44100,
      targetDurationSec: 0.1,
    });
    expect(ultraShort.error).toBeNull();
    expect(
      ultraShort.samples.every(
        (v) => Number.isFinite(v) && Math.abs(v) <= HARD_AUDIO_GAIN_CAP + 1e-6,
      ),
    ).toBe(true);

    expect(buildTranAudioSamples([0], [1]).error).toBe("plot.audio.errorTooFewPoints");
    expect(buildTranAudioSamples([1, 1], [0, 5]).error).toBe("plot.audio.errorZeroDuration");
  });
});

describe("playTranAudio (#618)", () => {
  const originalAudioContext = globalThis.AudioContext;

  afterEach(() => {
    globalThis.AudioContext = originalAudioContext;
  });

  it("returns an error when Web Audio is unavailable and plays/stops cleanly when supported", () => {
    (globalThis as unknown as { AudioContext?: unknown }).AudioContext = undefined;
    const unsupported = playTranAudio([0, 0.01], [0, 1]);
    expect(unsupported).toEqual({ error: "plot.audio.errorUnsupported" });

    const start = vi.fn();
    const stop = vi.fn();
    const connect = vi.fn();
    const disconnect = vi.fn();
    const close = vi.fn().mockResolvedValue(undefined);
    const ctorSpy = vi.fn();
    const channelData = new Float32Array(44100);
    let capturedSource: { onended: (() => void) | null } | null = null;

    class MockAudioContext {
      state = "running";
      destination = {};
      constructor() {
        ctorSpy();
      }
      createBuffer(_ch: number, len: number) {
        return { getChannelData: () => channelData.subarray(0, len) };
      }
      createBufferSource() {
        const src = {
          buffer: null,
          onended: null as (() => void) | null,
          connect,
          disconnect,
          start,
          stop,
        };
        capturedSource = src;
        return src;
      }
      createGain() {
        return { gain: { value: 1 }, connect, disconnect };
      }
      close = close;
    }

    (globalThis as unknown as { AudioContext: unknown }).AudioContext = MockAudioContext;

    const onEnded = vi.fn();
    const xs = [0, 0.001, 0.002, 0.003, 0.004];
    const ys = [0, 1, 0, -1, 0];
    const handle = playTranAudio(xs, ys, { sampleRate: 8000, targetDurationSec: 0.2, onEnded });
    expect("error" in handle).toBe(false);
    if (!("error" in handle)) {
      expect(start).toHaveBeenCalledWith(0);
      expect(connect).toHaveBeenCalledTimes(2);
      handle.stop();
      expect(stop).toHaveBeenCalledTimes(1);
      expect(close).toHaveBeenCalledTimes(1);
      // Calling stop again is a safe no-op.
      handle.stop();
      expect(stop).toHaveBeenCalledTimes(1);
      expect(capturedSource).not.toBeNull();
    }

    // Natural playback completion fires onEnded and closes the AudioContext.
    const onNaturalEnd = vi.fn();
    const handle2 = playTranAudio(xs, ys, {
      sampleRate: 8000,
      targetDurationSec: 0.2,
      onEnded: onNaturalEnd,
    });
    expect("error" in handle2).toBe(false);
    expect(capturedSource).not.toBeNull();
    (capturedSource as unknown as { onended: (() => void) | null }).onended?.();
    expect(onNaturalEnd).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(2);

    // Silent DC signal returns silent: true without instantiating AudioContext.
    const callsBeforeSilent = ctorSpy.mock.calls.length;
    const silentHandle = playTranAudio(xs, [3.3, 3.3, 3.3, 3.3, 3.3]);
    expect("error" in silentHandle).toBe(false);
    if (!("error" in silentHandle)) {
      expect(silentHandle.silent).toBe(true);
    }
    expect(ctorSpy).toHaveBeenCalledTimes(callsBeforeSilent);

    // Exceptions during Web Audio initialization are caught and close any opened context.
    const failClose = vi.fn().mockResolvedValue(undefined);
    class FailingAudioContext {
      createBuffer() {
        throw new Error("Audio device unavailable");
      }
      close = failClose;
    }
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = FailingAudioContext;
    const failed = playTranAudio(xs, ys);
    expect(failed).toEqual({ error: "plot.audio.errorUnsupported" });
    expect(failClose).toHaveBeenCalledTimes(1);
  });

  it("handles AudioContext.resume rejection, stuck suspended state, and early stop", async () => {
    const xs = [0, 0.001, 0.002, 0.003, 0.004];
    const ys = [0, 1, 0, -1, 0];

    const makeMockCtx = (resumeImpl: () => Promise<void>, finalState: AudioContextState) => {
      const start = vi.fn();
      const close = vi.fn().mockResolvedValue(undefined);
      const connect = vi.fn();
      const disconnect = vi.fn();
      const ctx = {
        state: "suspended" as AudioContextState,
        destination: {},
        resume: vi.fn(async () => {
          await resumeImpl();
          ctx.state = finalState;
        }),
        createBuffer: () => ({ getChannelData: () => new Float32Array(44100 * 2) }),
        createBufferSource: () => ({
          buffer: null,
          connect,
          disconnect,
          start,
          stop: vi.fn(),
          onended: null as (() => void) | null,
        }),
        createGain: () => ({ gain: { value: 1 }, connect, disconnect }),
        close,
      };
      return { ctx, start, close };
    };

    // 1. resume() rejects -> closes context and calls onError, never calls start().
    const rejected = makeMockCtx(() => Promise.reject(new Error("blocked")), "suspended");
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = class {
      constructor() {
        return rejected.ctx;
      }
    };
    const onErr1 = vi.fn();
    const h1 = playTranAudio(xs, ys, { sampleRate: 8000, targetDurationSec: 0.1, onError: onErr1 });
    expect("error" in h1).toBe(false);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(rejected.start).not.toHaveBeenCalled();
    expect(rejected.close).toHaveBeenCalledTimes(1);
    expect(onErr1).toHaveBeenCalledWith("plot.audio.errorUnsupported");

    // 2. resume() resolves but stays "suspended" -> closes context and calls onError.
    const stuck = makeMockCtx(() => Promise.resolve(), "suspended");
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = class {
      constructor() {
        return stuck.ctx;
      }
    };
    const onErr2 = vi.fn();
    const h2 = playTranAudio(xs, ys, { sampleRate: 8000, targetDurationSec: 0.1, onError: onErr2 });
    expect("error" in h2).toBe(false);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(stuck.start).not.toHaveBeenCalled();
    expect(stuck.close).toHaveBeenCalledTimes(1);
    expect(onErr2).toHaveBeenCalledWith("plot.audio.errorUnsupported");

    // 3. stop() before resume() settles -> does not start or call onError.
    let resolveResume!: () => void;
    const deferred = makeMockCtx(
      () => new Promise<void>((resolve) => (resolveResume = resolve)),
      "running",
    );
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = class {
      constructor() {
        return deferred.ctx;
      }
    };
    const onErr3 = vi.fn();
    const h3 = playTranAudio(xs, ys, { sampleRate: 8000, targetDurationSec: 0.1, onError: onErr3 });
    expect("error" in h3).toBe(false);
    if (!("error" in h3)) {
      h3.stop();
    }
    resolveResume();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(deferred.start).not.toHaveBeenCalled();
    expect(onErr3).not.toHaveBeenCalled();
  });

  it("gives up when AudioContext.resume never settles", async () => {
    vi.useFakeTimers();
    try {
      let resolveResume!: () => void;
      const makeCtx = () => {
        const start = vi.fn();
        const close = vi.fn().mockResolvedValue(undefined);
        const ctx = {
          state: "suspended" as AudioContextState,
          destination: {},
          resume: () =>
            new Promise<void>((resolve) => {
              resolveResume = () => {
                ctx.state = "running";
                resolve();
              };
            }),
          createBuffer: () => ({ getChannelData: () => new Float32Array(44100 * 2) }),
          createBufferSource: () => ({
            buffer: null,
            connect: vi.fn(),
            disconnect: vi.fn(),
            start,
            stop: vi.fn(),
            onended: null,
          }),
          createGain: () => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }),
          close,
        };
        (globalThis as unknown as { AudioContext: unknown }).AudioContext = class {
          constructor() {
            return ctx;
          }
        };
        return { start, close };
      };
      const play = (onError: () => void) =>
        playTranAudio([0, 0.001, 0.002, 0.003], [0, 1, 0, -1], {
          sampleRate: 8000,
          targetDurationSec: 0.1,
          onError,
        });

      const stuck = makeCtx();
      const onStuck = vi.fn();
      play(onStuck);
      vi.advanceTimersByTime(AUDIO_RESUME_TIMEOUT_MS - 1);
      expect(onStuck).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onStuck).toHaveBeenCalledExactlyOnceWith("plot.audio.errorUnsupported");
      expect(stuck.close).toHaveBeenCalledTimes(1);
      // An answer that comes too late does not start a playback nobody can stop.
      resolveResume();
      await vi.advanceTimersByTimeAsync(0);
      expect(stuck.start).not.toHaveBeenCalled();

      const slow = makeCtx();
      const onSlow = vi.fn();
      play(onSlow);
      vi.advanceTimersByTime(AUDIO_RESUME_TIMEOUT_MS / 2);
      resolveResume();
      await vi.advanceTimersByTimeAsync(AUDIO_RESUME_TIMEOUT_MS);
      expect(slow.start).toHaveBeenCalledTimes(1);
      expect(onSlow).not.toHaveBeenCalled();

      makeCtx();
      const onStopped = vi.fn();
      const handle = play(onStopped);
      if (!("error" in handle)) handle.stop();
      vi.advanceTimersByTime(AUDIO_RESUME_TIMEOUT_MS);
      expect(onStopped).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
