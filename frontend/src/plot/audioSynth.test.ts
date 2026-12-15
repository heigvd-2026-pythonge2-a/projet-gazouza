import { afterEach, describe, expect, it, vi } from "vitest";

import {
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
    const channelData = new Float32Array(44100);
    let capturedSource: { onended: (() => void) | null } | null = null;

    class MockAudioContext {
      state = "running";
      destination = {};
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
  });
});
