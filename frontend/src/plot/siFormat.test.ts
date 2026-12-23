import { describe, expect, it } from "vitest";

import { useLocaleStore } from "../i18n";
import { formatAxisTick, formatSI, formatSignedSI } from "./siFormat";

describe("formatSI", () => {
  it("formats zero cleanly with unit", () => {
    expect(formatSI(0, "s")).toBe("0 s");
    expect(formatSI(0, "V")).toBe("0 V");
    expect(formatSI(0, "")).toBe("0");
  });

  it("picks appropriate SI prefixes across scales", () => {
    expect(formatSI(0.005, "s")).toBe("5 ms");
    expect(formatSI(1.5e-6, "s")).toBe(
      "1.5 µs".replace(".", formatSI(1.5, "").includes(",") ? "," : "."),
    );
    expect(formatSI(-0.0025, "A")).toMatch(/^-2[.,]5 mA$/);
    expect(formatSI(1000, "Hz")).toBe("1 kHz");
    expect(formatSI(2.5e6, "Hz")).toMatch(/^2[.,]5 MHz$/);
  });

  it("does not scale decibels, degrees, Celsius temperature, or linear gain (V/V) with SI prefixes", () => {
    expect(formatSI(-3.01, "dB")).toMatch(/^-3[.,]01 dB$/);
    expect(formatSI(0.7071, "V/V")).toMatch(/^0[.,]707 V\/V$/);
    expect(formatSI(10, "V/V")).toBe("10 V/V");
    expect(formatSI(0.00125, "V/V")).toMatch(/^0[.,]00125 V\/V$/);
    expect(formatSI(0.5, "A/A")).toMatch(/^0[.,]5 A\/A$/);
    expect(formatSI(0.00125, "A/A")).toMatch(/^0[.,]00125 A\/A$/);
    expect(formatSI(2.8789e-9, "V/√Hz")).toMatch(/^2[.,]879 nV\/√Hz$/);
    expect(formatSI(1.5e-12, "A/√Hz")).toMatch(/^1[.,]5 pA\/√Hz$/);
    expect(formatSI(1e-15, "A/√Hz")).toBe("1 fA/√Hz");
    expect(formatSI(6e-16, "A/√Hz")).toBe("600 aA/√Hz");
    expect(formatSI(1e-17, "V/√Hz")).toBe("10 aV/√Hz");
    expect(formatSI(1e-18, "A/√Hz")).toBe("1 aA/√Hz");
    expect(formatSI(1e-22, "V/√Hz")).toMatch(/1.*E-22 V\/√Hz/i);
    expect(formatSI(-2.5e-23, "A/√Hz")).toMatch(/^-2[.,]5.*E-23 A\/√Hz$/i);
    expect(formatSI(0.002, "S")).toBe("2 mS");
    expect(formatSI(2000, "Ω")).toBe("2 kΩ");
    // Very large input resistances of a `.tf` (real op-amp models) use the tera prefix.
    expect(formatSI(1e12, "Ω")).toBe("1 TΩ");
    expect(formatSI(2.5e9, "Ω")).toMatch(/^2[.,]5 GΩ$/);
    expect(formatSI(-45, "°")).toBe("-45°");
    expect(formatSI(1200, "°")).toMatch(/^1.?200°$/);
    expect(formatSI(25, "°C")).toBe("25 °C");
    expect(formatSI(-40, "°C")).toBe("-40 °C");
    expect(formatSI(125, "°C")).toBe("125 °C");
    expect(formatSI(0, "°C")).toBe("0 °C");
    expect(formatSI(1200, "°C")).toMatch(/^1.?200 °C$/);
    expect(formatSignedSI(50, "°C")).toBe("+50 °C");
    expect(formatSI(-0.002, "V/°C")).toBe("-2 mV/°C");
    expect(formatSignedSI(-0.002, "V/°C")).toBe("-2 mV/°C");
  });

  it("handles non-finite values", () => {
    expect(formatSI(Number.NaN, "V")).toBe("—");
    expect(formatSI(Number.POSITIVE_INFINITY, "V")).toBe("—");
  });
});

describe("formatSignedSI", () => {
  it("adds + sign only for strictly positive values", () => {
    expect(formatSignedSI(0.001, "s")).toBe("+1 ms");
    expect(formatSignedSI(-0.001, "s")).toBe("-1 ms");
    expect(formatSignedSI(0, "V")).toBe("0 V");
  });
});

describe("formatAxisTick", () => {
  it("uses compact precision for axis ticks", () => {
    expect(formatAxisTick(0.002346, "s")).toMatch(/^2[.,]35 ms$/);
    expect(formatAxisTick(1e-15, "A/√Hz")).toBe("1 fA/√Hz");
    expect(formatAxisTick(6e-16, "A/√Hz")).toBe("600 aA/√Hz");
    expect(formatAxisTick(1e-17, "V/√Hz")).toBe("10 aV/√Hz");
    expect(formatAxisTick(1e-18, "A/√Hz")).toBe("1 aA/√Hz");
  });

  it("returns an empty string for nullish or non-finite placeholders", () => {
    expect(formatAxisTick(null, "Hz")).toBe("");
    expect(formatAxisTick(undefined, "Hz")).toBe("");
    expect(formatAxisTick(Number.NaN, "Hz")).toBe("");
    expect(formatAxisTick(Number.POSITIVE_INFINITY, "Hz")).toBe("");
  });
});

describe("formatSI locale switching (#521)", () => {
  it("uses dot decimals in English (en-GB) instead of hardcoded fr-CH", () => {
    useLocaleStore.getState().setLocale("en");
    expect(formatSI(0.00125, "V")).toBe("1.25 mV");
    expect(formatSI(1.5e-6, "s")).toBe("1.5 µs");
    expect(formatSI(-3.01, "dB")).toBe("-3.01 dB");
    expect(formatSignedSI(0.0025, "A")).toBe("+2.5 mA");
  });
});
