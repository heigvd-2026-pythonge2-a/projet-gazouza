// SI prefix formatting for axes, cursor readouts and operating-point values.

import { numberLocale, useLocaleStore } from "../i18n";

const PREFIXES: readonly [number, string][] = [
  [1e12, "T"],
  [1e9, "G"],
  [1e6, "M"],
  [1e3, "k"],
  [1, ""],
  [1e-3, "m"],
  [1e-6, "µ"],
  [1e-9, "n"],
  [1e-12, "p"],
  [1e-15, "f"],
  [1e-18, "a"],
];

/** Units that are never scaled with SI metric prefixes (decibels, degrees, Celsius, linear gain). */
const NO_PREFIX_UNITS = new Set(["dB", "°", "°C", "V/V", "A/A"]);

/** Pick the SI prefix and scale factor for `value` (returns `1, ""` for zero). */
function pickPrefix(value: number): [number, string] {
  const abs = Math.abs(value);
  if (abs === 0 || !Number.isFinite(abs)) return [1, ""];
  return PREFIXES.find(([scale]) => abs >= scale * 0.999999) ?? [1e-18, "a"];
}

/**
 * Format a numeric value with an appropriate SI prefix (unless the unit is `dB`, `°`, `°C`, `V/V`
 * or `A/A`), e.g. `1,25 ms`, `-5 mA`, `-3,01 dB`, `0,707 V/V`, `25 °C`, `-45°` or `1 TΩ`.
 * Linear gains (`V/V`, `A/A`) below 0.01 keep significant digits (`0,00125 V/V`) instead of
 * rounding to `0 V/V`. Uses the active language's number formatting to match the rest of the
 * application.
 */
export function formatSI(value: number, unit: string, maxFractionDigits = 3): string {
  if (!Number.isFinite(value)) return "—";
  const locale = numberLocale(useLocaleStore.getState().locale);
  if (NO_PREFIX_UNITS.has(unit)) {
    const clean = Object.is(value, -0) ? 0 : value;
    const abs = Math.abs(clean);
    const options: Intl.NumberFormatOptions =
      (unit === "V/V" || unit === "A/A") && abs > 0 && abs < 0.01
        ? { maximumSignificantDigits: maxFractionDigits }
        : { maximumFractionDigits: maxFractionDigits };
    const formatted = clean.toLocaleString(locale, options);
    return unit === "°" ? `${formatted}°` : `${formatted} ${unit}`;
  }
  if (value === 0) return unit ? `0 ${unit}` : "0";
  if (Math.abs(value) < 5e-21) {
    const formatted = value.toLocaleString(locale, {
      notation: "scientific",
      maximumFractionDigits: maxFractionDigits,
    });
    return unit ? `${formatted} ${unit}` : formatted;
  }
  const [scale, prefix] = pickPrefix(value);
  const scaled = value / scale;
  const formatted = scaled.toLocaleString(locale, {
    maximumFractionDigits: maxFractionDigits,
  });
  return unit ? `${formatted} ${prefix}${unit}` : `${formatted}${prefix}`;
}

/** Format a signed difference (`Δ`), prefixing positive values with `+`. */
export function formatSignedSI(value: number, unit: string, maxFractionDigits = 3): string {
  if (!Number.isFinite(value)) return "—";
  if (value === 0) return formatSI(0, unit, maxFractionDigits);
  const body = formatSI(value, unit, maxFractionDigits);
  return value > 0 ? `+${body}` : body;
}

/**
 * Format a compact tick label for chart axes (keeps tick labels short so they do not overlap).
 * Returns an empty string for nullish or non-finite placeholders (e.g. unlabeled minor log ticks).
 */
export function formatAxisTick(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  return formatSI(value, unit, 2);
}
