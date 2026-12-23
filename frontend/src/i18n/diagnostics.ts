import { translateComponentLabel, translateParamLabel } from "./library";
import { numberLocale, useLocaleStore, type Locale } from "./store";
import type { MessageKey } from "./locales/fr";
import { DICTIONARIES, translate } from "./translate";

type DiagnosticParams = Record<string, string | number>;

const SI_PREFIXES: readonly [number, string][] = [
  [1e9, "G"],
  [1e6, "M"],
  [1e3, "k"],
  [1, ""],
  [1e-3, "m"],
  [1e-6, "µ"],
  [1e-9, "n"],
  [1e-12, "p"],
];

function strParam(params: DiagnosticParams | undefined, key: string): string | undefined {
  const val = params?.[key];
  return typeof val === "string" ? val : undefined;
}

function numParam(params: DiagnosticParams | undefined, key: string): number | undefined {
  const val = params?.[key];
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

export function formatByteSize(numBytes: number, locale: Locale): string {
  const fr = locale === "fr";
  const byteUnit = fr ? "o" : "B";
  if (numBytes < 1024) {
    return `${Math.round(numBytes)} ${byteUnit}`;
  }
  if (numBytes >= 1024 ** 5) {
    return fr ? "> 1 024 Tio" : "> 1,024 TiB";
  }
  const units = fr ? ["Kio", "Mio", "Gio", "Tio"] : ["KiB", "MiB", "GiB", "TiB"];
  let value = numBytes;
  for (let i = 0; i < units.length; i++) {
    value /= 1024;
    if (Math.round(value * 10) / 10 < 1024 || i === units.length - 1) {
      let formatted = value.toFixed(1);
      if (formatted.endsWith(".0")) {
        formatted = formatted.slice(0, -2);
      } else if (fr) {
        formatted = formatted.replace(".", ",");
      }
      return `${formatted} ${units[i]}`;
    }
  }
  return `${Math.round(numBytes)} ${byteUnit}`;
}

function formatDiagSi(value: number, unit: string, locale: Locale): string {
  if (!Number.isFinite(value)) return `${value} ${unit}`;
  if (value === 0) return `0 ${unit}`;
  const abs = Math.abs(value);
  const [scale, prefix] =
    abs >= 1e-12 && abs < 1e12
      ? (SI_PREFIXES.find(([s]) => abs >= s * 0.999999) ?? [1e-12, "p"])
      : [1, ""];
  const scaled = value / scale;
  const formatted = scaled.toLocaleString(numberLocale(locale), { maximumSignificantDigits: 3 });
  return `${formatted} ${prefix}${unit}`;
}

function formatSubject(
  params: DiagnosticParams | undefined,
  locale: Locale,
  capitalized: boolean,
): string | undefined {
  const kind = strParam(params, "subject_kind");
  const name = strParam(params, "subject_name");
  switch (kind) {
    case "ground":
      return translate(locale, capitalized ? "diag.subject.groundCap" : "diag.subject.ground");
    case "label":
      return translate(locale, capitalized ? "diag.subject.labelCap" : "diag.subject.label", {
        name: name ?? "",
      }).trim();
    case "named":
      return name;
    case "unnamed":
      return name !== undefined
        ? translate(locale, capitalized ? "diag.subject.unnamedCap" : "diag.subject.unnamed", {
            id: name,
          })
        : undefined;
    default:
      return undefined;
  }
}

function translateManyPointsAdvice(key: string, locale: Locale): string | undefined {
  switch (key) {
    case "tran_points":
      return translate(locale, "diag.SIMULATION_FAILED.adviceTranPoints");
    case "tran_max_step":
      return translate(locale, "diag.SIMULATION_FAILED.adviceTranMaxStep");
    case "dc_step":
      return translate(locale, "diag.SIMULATION_FAILED.adviceDcStep");
    case "ac_points":
      return translate(locale, "diag.SIMULATION_FAILED.adviceAcPoints");
    default:
      return undefined;
  }
}

/** A failure that ngspice explains with a name, or without one when it could not be read. */
function translateNamed(
  key: "undefinedParameter" | "unknownFunction" | "pwlNonIncreasing",
  params: DiagnosticParams | undefined,
  locale: Locale,
): string {
  const name = strParam(params, "name");
  return name !== undefined
    ? translate(locale, `diag.SIMULATION_FAILED.${key}Name`, { name })
    : translate(locale, `diag.SIMULATION_FAILED.${key}`);
}

function translateSimulationFailed(
  params: DiagnosticParams | undefined,
  locale: Locale,
  fallback: string,
): string {
  switch (strParam(params, "variant")) {
    case "many_points": {
      const points = numParam(params, "points");
      const adviceKey = strParam(params, "advice");
      const advice = adviceKey ? translateManyPointsAdvice(adviceKey, locale) : undefined;
      if (points === undefined || !advice) return fallback;
      return translate(locale, "diag.SIMULATION_FAILED.manyPoints", {
        points: points.toLocaleString(numberLocale(locale)),
        advice,
      });
    }
    case "too_many_points": {
      const adviceKey = strParam(params, "advice");
      const advice = adviceKey ? translateManyPointsAdvice(adviceKey, locale) : undefined;
      if (!advice) return fallback;
      return translate(locale, "diag.SIMULATION_FAILED.tooManyPoints", { advice });
    }
    case "empty_netlist":
      return translate(locale, "diag.SIMULATION_FAILED.emptyNetlist");
    case "tf_missing":
      return translate(locale, "diag.SIMULATION_FAILED.tfMissing");
    case "noise_missing":
      return translate(locale, "diag.SIMULATION_FAILED.noiseMissing");
    case "unsupported_analysis": {
      const kind = strParam(params, "kind");
      return kind !== undefined
        ? translate(locale, "diag.SIMULATION_FAILED.unsupportedAnalysis", { kind })
        : fallback;
    }
    case "bad_timeout":
      return translate(locale, "diag.SIMULATION_FAILED.badTimeout");
    case "bad_max_points":
      return translate(locale, "diag.SIMULATION_FAILED.badMaxPoints");
    case "bad_max_raw_bytes":
      return translate(locale, "diag.SIMULATION_FAILED.badMaxRawBytes");
    case "cancelled":
      return translate(locale, "diag.SIMULATION_FAILED.cancelled");
    case "unexpected":
      return translate(locale, "diag.SIMULATION_FAILED.unexpected");
    case "netlist_too_large": {
      const bytes = numParam(params, "bytes");
      const maxBytes = numParam(params, "max_bytes");
      return bytes !== undefined && maxBytes !== undefined
        ? translate(locale, "diag.SIMULATION_FAILED.netlistTooLarge", { bytes, maxBytes })
        : fallback;
    }
    case "ngspice_not_found":
      return translate(locale, "diag.SIMULATION_FAILED.ngspiceNotFound");
    case "os_error": {
      const detail = strParam(params, "detail");
      return detail !== undefined
        ? translate(locale, "diag.SIMULATION_FAILED.osError", { detail })
        : fallback;
    }
    case "syntax": {
      const summary = strParam(params, "summary");
      return summary
        ? translate(locale, "diag.SIMULATION_FAILED.syntaxDetail", { summary })
        : translate(locale, "diag.SIMULATION_FAILED.syntax");
    }
    case "exit_code": {
      const returncode = numParam(params, "returncode");
      if (returncode === undefined) return fallback;
      const summary = strParam(params, "summary");
      return summary
        ? translate(locale, "diag.SIMULATION_FAILED.exitCodeDetail", { returncode, summary })
        : translate(locale, "diag.SIMULATION_FAILED.exitCode", { returncode });
    }
    case "no_raw_file": {
      const summary = strParam(params, "summary");
      return summary
        ? translate(locale, "diag.SIMULATION_FAILED.noRawFileDetail", { summary })
        : translate(locale, "diag.SIMULATION_FAILED.noRawFile");
    }
    case "insufficient_memory": {
      const estimatedBytes = numParam(params, "estimated_bytes");
      const maxBytes = numParam(params, "max_bytes");
      if (estimatedBytes === undefined || maxBytes === undefined) return fallback;
      const stepCount = numParam(params, "step_count");
      const sweepSuffix =
        stepCount !== undefined && stepCount > 1
          ? translate(locale, "diag.SIMULATION_FAILED.sweepSuffix", { stepCount })
          : "";
      const estimatedSize = formatByteSize(estimatedBytes, locale);
      const maxSize = formatByteSize(maxBytes, locale);
      const availableRamBytes = numParam(params, "available_ram_bytes");
      const neededRamBytes = numParam(params, "needed_ram_bytes");
      const reason = strParam(params, "reason");
      if (reason === "ceiling") {
        return translate(locale, "diag.SIMULATION_FAILED.insufficientMemoryCeiling", {
          sweepSuffix,
          estimatedSize,
          maxSize,
        });
      }
      if (availableRamBytes !== undefined && neededRamBytes !== undefined) {
        return translate(locale, "diag.SIMULATION_FAILED.insufficientMemoryRam", {
          sweepSuffix,
          estimatedSize,
          neededRam: formatByteSize(neededRamBytes, locale),
          availableRam: formatByteSize(availableRamBytes, locale),
        });
      }
      return translate(locale, "diag.SIMULATION_FAILED.insufficientMemoryLimit", {
        sweepSuffix,
        estimatedSize,
        maxSize,
      });
    }
    case "raw_too_large": {
      const bytes = numParam(params, "bytes");
      const maxBytes = numParam(params, "max_bytes");
      if (bytes === undefined || maxBytes === undefined) return fallback;
      const stepCount = numParam(params, "step_count");
      const sweepSuffix =
        stepCount !== undefined && stepCount > 1
          ? translate(locale, "diag.SIMULATION_FAILED.sweepSuffix", { stepCount })
          : "";
      const availableRamBytes = numParam(params, "available_ram_bytes");
      const neededRamBytes = numParam(params, "needed_ram_bytes");
      const reason = strParam(params, "reason");
      if (reason === "ceiling") {
        return translate(locale, "diag.SIMULATION_FAILED.rawTooLargeCeiling", {
          sweepSuffix,
          size: formatByteSize(bytes, locale),
          maxSize: formatByteSize(maxBytes, locale),
        });
      }
      if (availableRamBytes !== undefined && neededRamBytes !== undefined) {
        return translate(locale, "diag.SIMULATION_FAILED.rawTooLargeRam", {
          sweepSuffix,
          size: formatByteSize(bytes, locale),
          neededRam: formatByteSize(neededRamBytes, locale),
          availableRam: formatByteSize(availableRamBytes, locale),
          maxSize: formatByteSize(maxBytes, locale),
        });
      }
      return translate(locale, "diag.SIMULATION_FAILED.rawTooLarge", {
        sweepSuffix,
        bytes,
        maxBytes,
      });
    }
    case "raw_inspect_error": {
      const detail = strParam(params, "detail");
      return detail !== undefined
        ? translate(locale, "diag.SIMULATION_FAILED.rawInspectError", { detail })
        : fallback;
    }
    case "raw_read_error": {
      const detail = strParam(params, "detail");
      return detail !== undefined
        ? translate(locale, "diag.SIMULATION_FAILED.rawReadError", { detail })
        : fallback;
    }
    case "undefined_parameter":
      return translateNamed("undefinedParameter", params, locale);
    case "unknown_function":
      return translateNamed("unknownFunction", params, locale);
    case "pwl_non_increasing":
      return translateNamed("pwlNonIncreasing", params, locale);
    case "non_positive_definite": {
      const names = strParam(params, "names") ?? strParam(params, "name");
      return names !== undefined
        ? translate(locale, "diag.SIMULATION_FAILED.nonPositiveDefiniteNames", { names })
        : translate(locale, "diag.SIMULATION_FAILED.nonPositiveDefinite");
    }
    case "noise_failed": {
      const summary = strParam(params, "summary");
      return summary
        ? translate(locale, "diag.SIMULATION_FAILED.noiseFailedDetail", { summary })
        : translate(locale, "diag.SIMULATION_FAILED.noiseFailed");
    }
    case "unsafe_netlist":
      return translate(locale, "diag.SIMULATION_FAILED.unsafeNetlist", { message: fallback });
    case "raw_parse_error":
    case "noise_parse_error":
    case "noise_no_plot":
    case "noise_missing_vectors":
    case "tf_parse_error":
      return translate(locale, "diag.SIMULATION_FAILED.unreadable", { message: fallback });
    default:
      // The many ways ngspice's answer can be wrong have no `variant`: at least say in the user's
      // language what happened, and keep the backend's explanation.
      return translate(locale, "diag.SIMULATION_FAILED.other", { message: fallback });
  }
}

function translateTranStep(
  params: DiagnosticParams | undefined,
  locale: Locale,
  fallback: string,
): string {
  const comp = strParam(params, "comp");
  const step = numParam(params, "step");
  const sourceKind = strParam(params, "source_kind");
  if (!comp || step === undefined || !sourceKind) return fallback;

  let source: string | undefined;
  if (sourceKind === "sin") {
    const freq = numParam(params, "frequency");
    if (freq !== undefined) {
      source = translate(locale, "diag.TRAN_STEP_TOO_LARGE.sin", {
        frequency: formatDiagSi(freq, "Hz", locale),
      });
    }
  } else if (sourceKind === "pulse_high" || sourceKind === "pulse_low") {
    const plateau = numParam(params, "plateau");
    if (plateau !== undefined) {
      const key =
        sourceKind === "pulse_high"
          ? "diag.TRAN_STEP_TOO_LARGE.pulseHigh"
          : "diag.TRAN_STEP_TOO_LARGE.pulseLow";
      source = translate(locale, key, { plateau: formatDiagSi(plateau, "s", locale) });
    }
  }
  if (!source) return fallback;

  const variant = strParam(params, "variant");
  let advice: string | undefined;
  if (variant === "min_points") {
    const minPoints = numParam(params, "min_points");
    if (minPoints !== undefined) {
      advice = translate(locale, "diag.TRAN_STEP_TOO_LARGE.advicePoints", {
        minPoints: minPoints.toLocaleString(numberLocale(locale)),
      });
    }
  } else if (variant === "too_many") {
    advice = translate(locale, "diag.TRAN_STEP_TOO_LARGE.adviceStopTime");
  }
  if (!advice) return fallback;

  return translate(locale, "diag.TRAN_STEP_TOO_LARGE", {
    comp,
    source,
    step: formatDiagSi(step, "s", locale),
    advice,
  });
}

const IMPORT_CODES = new Set(["IMPORT_UNREADABLE", "IMPORT_SKIPPED", "IMPORT_CHANGED"]);

/** `variant`, `new_name` (backend) -> `variant`, `newName` (dictionary placeholder). */
function camelCase(text: string): string {
  return text.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());
}

/** "a, b" -> « a », « b » in French, "a", "b" otherwise. */
function quoteList(names: string, locale: Locale): string {
  const quote = (name: string) => (locale === "fr" ? `« ${name} »` : `"${name}"`);
  return names.split(", ").map(quote).join(", ");
}

/**
 * Messages of the LTspice import (`IMPORT_*`): one dictionary entry per `variant`, with
 * `.one` / `.many` when the backend sends a `count`; the other params are the placeholders.
 */
export function translateImportDiagnostic(
  message: string,
  params: DiagnosticParams | undefined,
  locale: Locale,
): string {
  const variant = strParam(params, "variant");
  if (!variant || !params) return message;
  const count = numParam(params, "count");
  const suffix = count === undefined ? "" : count === 1 ? ".one" : ".many";
  const key = `diag.IMPORT.${camelCase(variant)}${suffix}`;
  if (!Object.hasOwn(DICTIONARIES.fr, key)) return message;
  const values: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(params)) values[camelCase(name)] = value;
  if (typeof values.names === "string") values.names = quoteList(values.names, locale);
  if (values.ltspiceModel === "") values.ltspiceModel = translate(locale, "diag.IMPORT.noModel");
  const template = DICTIONARIES[locale][key as MessageKey] ?? DICTIONARIES.fr[key as MessageKey];
  for (const [, name = ""] of template.matchAll(/\{(\w+)\}/g)) {
    if (!Object.hasOwn(values, name)) return message;
  }
  return translate(locale, key as MessageKey, values);
}

/** The formula of a B source that ngspice would refuse (#614); undefined: keep the French. */
function translateExpression(
  variant: string,
  p: DiagnosticParams | undefined,
  subject: string | undefined,
  locale: Locale,
): string | undefined {
  const names = ["char", "probe", "node", "name", "near", "number", "expected", "found"] as const;
  const values: Record<string, string> = {};
  for (const name of names) {
    const value = strParam(p, name);
    if (value !== undefined) values[name] = value;
  }
  const key = `diag.BAD_VALUE.${camelCase(variant)}`;
  if (!subject || !Object.hasOwn(DICTIONARIES.fr, key)) return undefined;
  const template = DICTIONARIES.fr[key as MessageKey];
  for (const [, name = ""] of template.matchAll(/\{(\w+)\}/g)) {
    if (name !== "subject" && !Object.hasOwn(values, name)) return undefined;
  }
  return translate(locale, key as MessageKey, { subject, ...values });
}

/** The points of a PWL source that ngspice would refuse (#616); undefined: keep the French. */
function translatePoints(
  variant: string,
  p: DiagnosticParams | undefined,
  subject: string | undefined,
  locale: Locale,
): string | undefined {
  if (!subject) return undefined;
  const value = strParam(p, "value");
  const count = numParam(p, "count");
  const max = numParam(p, "max");
  const before = strParam(p, "before");
  const after = strParam(p, "after");
  if (variant === "points_value" && value !== undefined)
    return translate(locale, "diag.BAD_VALUE.pointsValue", { subject, value });
  if (variant === "points_odd" && count !== undefined)
    return translate(locale, "diag.BAD_VALUE.pointsOdd", { subject, count });
  if (variant === "points_negative" && value !== undefined)
    return translate(locale, "diag.BAD_VALUE.pointsNegative", { subject, value });
  if (variant === "points_order" && before !== undefined && after !== undefined)
    return translate(locale, "diag.BAD_VALUE.pointsOrder", { subject, before, after });
  if (variant === "points_too_many" && count !== undefined && max !== undefined)
    return translate(locale, "diag.BAD_VALUE.pointsTooMany", { subject, count, max });
  return undefined;
}

/**
 * Translates a backend diagnostic using `code` and structured `params`, falling back to the
 * backend's French `message` when expected parameters are absent (e.g. a backend too old to
 * send them).
 */
export function translateDiagnostic(
  diagnostic: { code: string; message: string; params?: DiagnosticParams },
  locale: Locale = useLocaleStore.getState().locale,
): string {
  if (locale === "fr") return diagnostic.message;
  const p = diagnostic.params;
  if (IMPORT_CODES.has(diagnostic.code))
    return translateImportDiagnostic(diagnostic.message, p, locale);
  switch (diagnostic.code) {
    case "NO_GROUND":
      return translate(locale, "diag.NO_GROUND");
    case "NO_CONVERGENCE":
      return translate(locale, "diag.NO_CONVERGENCE");
    case "SINGULAR_MATRIX": {
      const node = strParam(p, "node");
      if (node) return translate(locale, "diag.SINGULAR_MATRIX.node", { node });
      return diagnostic.message === DICTIONARIES.fr["diag.SINGULAR_MATRIX"]
        ? translate(locale, "diag.SINGULAR_MATRIX")
        : diagnostic.message;
    }
    case "VOLTAGE_SOURCE_LOOP": {
      const variant = strParam(p, "variant");
      if (variant === "one") {
        const name = strParam(p, "name");
        if (name) return translate(locale, "diag.VOLTAGE_SOURCE_LOOP.one", { name });
      }
      if (variant === "many") {
        const names = strParam(p, "names");
        if (names) return translate(locale, "diag.VOLTAGE_SOURCE_LOOP.many", { names });
      }
      return diagnostic.message === DICTIONARIES.fr["diag.VOLTAGE_SOURCE_LOOP"]
        ? translate(locale, "diag.VOLTAGE_SOURCE_LOOP")
        : diagnostic.message;
    }
    case "DUPLICATE_ID": {
      const id = strParam(p, "id");
      return id ? translate(locale, "diag.DUPLICATE_ID", { id }) : diagnostic.message;
    }
    case "UNKNOWN_TYPE": {
      const type = strParam(p, "type");
      return type ? translate(locale, "diag.UNKNOWN_TYPE", { type }) : diagnostic.message;
    }
    case "MISSING_NAME": {
      const type = strParam(p, "type");
      const rawLabel = strParam(p, "label");
      if (!type || !rawLabel) return diagnostic.message;
      const label = translateComponentLabel(type, rawLabel, locale);
      return translate(locale, "diag.MISSING_NAME", { label });
    }
    case "BAD_PREFIX": {
      const name = strParam(p, "name");
      const type = strParam(p, "type");
      const rawLabel = strParam(p, "label");
      if (!name || !type || !rawLabel) return diagnostic.message;
      const label = translateComponentLabel(type, rawLabel, locale);
      const variant = strParam(p, "variant");
      if (variant === "subcircuit" || variant === "reserved") {
        return translate(locale, `diag.BAD_PREFIX.${variant}`, { name, label });
      }
      const prefix = strParam(p, "prefix");
      return prefix
        ? translate(locale, "diag.BAD_PREFIX.regular", { name, label, prefix })
        : diagnostic.message;
    }
    case "MISSING_PARAM": {
      const subject = formatSubject(p, locale, true);
      const compType = strParam(p, "comp_type");
      const paramName = strParam(p, "param");
      const rawParamLabel = strParam(p, "param_label");
      if (!subject || !compType || !paramName || !rawParamLabel) return diagnostic.message;
      const param = translateParamLabel(compType, paramName, rawParamLabel, locale);
      return translate(locale, "diag.MISSING_PARAM", { subject, param });
    }
    case "BAD_VALUE": {
      const variant = strParam(p, "variant");
      if (variant === "analysis") return translate(locale, "diag.BAD_VALUE.analysis");
      if (variant === "ac_range") {
        const start = numParam(p, "start");
        const stop = numParam(p, "stop");
        return start !== undefined && stop !== undefined
          ? translate(locale, "diag.BAD_VALUE.acRange", {
              start: formatDiagSi(start, "Hz", locale),
              stop: formatDiagSi(stop, "Hz", locale),
            })
          : diagnostic.message;
      }
      if (variant === "tran_start") {
        const start = numParam(p, "start");
        const stop = numParam(p, "stop");
        return start !== undefined && stop !== undefined
          ? translate(locale, "diag.BAD_VALUE.tranStart", {
              start: formatDiagSi(start, "s", locale),
              stop: formatDiagSi(stop, "s", locale),
            })
          : diagnostic.message;
      }
      if (variant === "pulse_period") {
        const comp = strParam(p, "comp");
        const duration = numParam(p, "duration");
        const period = numParam(p, "period");
        return comp && duration !== undefined && period !== undefined
          ? translate(locale, "diag.BAD_VALUE.pulsePeriod", {
              comp,
              duration: formatDiagSi(duration, "s", locale),
              period: formatDiagSi(period, "s", locale),
            })
          : diagnostic.message;
      }
      const subject = formatSubject(p, locale, true);
      if (variant?.startsWith("expression_")) {
        return translateExpression(variant, p, subject, locale) ?? diagnostic.message;
      }
      if (variant?.startsWith("points_")) {
        return translatePoints(variant, p, subject, locale) ?? diagnostic.message;
      }
      const value = strParam(p, "value");
      if (!subject || value === undefined) return diagnostic.message;
      if (variant === "choice") {
        return translate(locale, "diag.BAD_VALUE.choice", { subject, value });
      }
      if (variant === "param" || variant === "positive" || variant === "negative") {
        const compType = strParam(p, "comp_type");
        const paramName = strParam(p, "param");
        const rawParamLabel = strParam(p, "param_label");
        if (!compType || !paramName || !rawParamLabel) return diagnostic.message;
        const param = translateParamLabel(compType, paramName, rawParamLabel, locale);
        return translate(locale, `diag.BAD_VALUE.${variant}`, { subject, value, param });
      }
      return diagnostic.message;
    }
    case "BAD_LABEL_NAME": {
      const value = strParam(p, "value");
      const reserved = strParam(p, "variant") === "reserved";
      return value !== undefined
        ? translate(locale, reserved ? "diag.BAD_LABEL_NAME.reserved" : "diag.BAD_LABEL_NAME", {
            value,
          })
        : diagnostic.message;
    }
    case "MILLI_SUFFIX": {
      // A component, or a parameter of the schematic (#765).
      const parameter = strParam(p, "parameter");
      const subject =
        parameter !== undefined
          ? translate(locale, "diag.BAD_PARAMETER.subject", { parameter })
          : formatSubject(p, locale, true);
      const value = strParam(p, "value");
      const mega = strParam(p, "mega");
      return subject && value !== undefined && mega !== undefined
        ? translate(locale, "diag.MILLI_SUFFIX", { subject, value, mega })
        : diagnostic.message;
    }
    case "DUPLICATE_NAME": {
      const variant = strParam(p, "variant");
      if (variant === "same") {
        const name = strParam(p, "name");
        return name ? translate(locale, "diag.DUPLICATE_NAME.same", { name }) : diagnostic.message;
      }
      if (variant === "spice") {
        const names = strParam(p, "names");
        const spice = strParam(p, "spice");
        return names && spice
          ? translate(locale, "diag.DUPLICATE_NAME.spice", { names, spice })
          : diagnostic.message;
      }
      return diagnostic.message;
    }
    case "UNKNOWN_ENDPOINT": {
      const wire = strParam(p, "wire");
      const variant = strParam(p, "variant");
      if (!wire) return diagnostic.message;
      if (variant === "pin") return translate(locale, "diag.UNKNOWN_ENDPOINT.pin", { wire });
      if (variant === "junction")
        return translate(locale, "diag.UNKNOWN_ENDPOINT.junction", { wire });
      return diagnostic.message;
    }
    case "WIRE_DANGLING": {
      const wire = strParam(p, "wire");
      return wire ? translate(locale, "diag.WIRE_DANGLING", { wire }) : diagnostic.message;
    }
    case "JUNCTION_DANGLING": {
      const junction = strParam(p, "junction");
      return junction
        ? translate(locale, "diag.JUNCTION_DANGLING", { junction })
        : diagnostic.message;
    }
    case "AC_SOURCE_NOT_FOUND": {
      const variant = strParam(p, "variant");
      if (
        variant === "missing" ||
        diagnostic.message === DICTIONARIES.fr["diag.AC_SOURCE_NOT_FOUND.missing"]
      ) {
        return translate(locale, "diag.AC_SOURCE_NOT_FOUND.missing");
      }
      if (
        variant === "not_in_netlist" ||
        diagnostic.message === DICTIONARIES.fr["diag.AC_SOURCE_NOT_FOUND.notInNetlist"]
      ) {
        return translate(locale, "diag.AC_SOURCE_NOT_FOUND.notInNetlist");
      }
      return diagnostic.message;
    }
    case "DC_SOURCE_NOT_FOUND": {
      const variant = strParam(p, "variant");
      if (
        variant === "missing" ||
        diagnostic.message === DICTIONARIES.fr["diag.DC_SOURCE_NOT_FOUND.missing"]
      ) {
        return translate(locale, "diag.DC_SOURCE_NOT_FOUND.missing");
      }
      if (
        variant === "not_in_netlist" ||
        diagnostic.message === DICTIONARIES.fr["diag.DC_SOURCE_NOT_FOUND.notInNetlist"]
      ) {
        return translate(locale, "diag.DC_SOURCE_NOT_FOUND.notInNetlist");
      }
      return diagnostic.message;
    }
    case "PIN_NOT_CONNECTED": {
      const variant = strParam(p, "variant");
      if (variant === "single") {
        const subject = formatSubject(p, locale, true);
        return subject
          ? translate(locale, "diag.PIN_NOT_CONNECTED.single", { subject })
          : diagnostic.message;
      }
      if (variant === "pin") {
        const subject = formatSubject(p, locale, false);
        const pin = strParam(p, "pin");
        return subject && pin
          ? translate(locale, "diag.PIN_NOT_CONNECTED.pin", { subject, pin })
          : diagnostic.message;
      }
      return diagnostic.message;
    }
    case "LABEL_CONFLICT": {
      const names = strParam(p, "names");
      return names ? translate(locale, "diag.LABEL_CONFLICT", { names }) : diagnostic.message;
    }
    case "LABEL_ON_GROUND": {
      const subject = formatSubject(p, locale, true);
      return subject ? translate(locale, "diag.LABEL_ON_GROUND", { subject }) : diagnostic.message;
    }
    case "SHORTED_COMPONENT": {
      const subject = formatSubject(p, locale, true);
      const variant = strParam(p, "variant");
      if (!subject) return diagnostic.message;
      if (variant === "ground")
        return translate(locale, "diag.SHORTED_COMPONENT.ground", { subject });
      if (variant === "node") {
        const node = strParam(p, "node");
        return node
          ? translate(locale, "diag.SHORTED_COMPONENT.node", { subject, node })
          : diagnostic.message;
      }
      return diagnostic.message;
    }
    case "BAD_PARAMETER": {
      // A parameter of the schematic (#612): its name, or its value checked like a formula.
      const variant = strParam(p, "variant");
      const parameter = strParam(p, "parameter");
      if (variant === "cycle") {
        const cycle = strParam(p, "cycle");
        return cycle !== undefined
          ? translate(locale, "diag.BAD_PARAMETER.cycle", { cycle })
          : diagnostic.message;
      }
      if (parameter === undefined) return diagnostic.message;
      if (variant === "name" || variant === "reserved" || variant === "duplicate") {
        return translate(locale, `diag.BAD_PARAMETER.${variant}`, { parameter });
      }
      if (variant?.startsWith("expression_")) {
        const subject = translate(locale, "diag.BAD_PARAMETER.subject", { parameter });
        return translateExpression(variant, p, subject, locale) ?? diagnostic.message;
      }
      return diagnostic.message;
    }
    case "INITIAL_VOLTAGE": {
      const net = strParam(p, "net");
      const variant = strParam(p, "variant");
      if (net === undefined) return diagnostic.message;
      if (variant === "not_tran") return translate(locale, "diag.INITIAL_VOLTAGE.notTran", { net });
      const values = strParam(p, "values");
      return variant === "conflict" && values !== undefined
        ? translate(locale, "diag.INITIAL_VOLTAGE.conflict", { net, values })
        : diagnostic.message;
    }
    case "LED_OVERCURRENT": {
      const name = strParam(p, "name");
      const current = numParam(p, "current_ma");
      return name && current !== undefined
        ? translate(locale, "diag.LED_OVERCURRENT", {
            name,
            current: current.toLocaleString(numberLocale(locale)),
          })
        : diagnostic.message;
    }
    case "LED_REVERSE_VOLTAGE": {
      const name = strParam(p, "name");
      const voltage = numParam(p, "voltage_v");
      return name && voltage !== undefined
        ? translate(locale, "diag.LED_REVERSE_VOLTAGE", {
            name,
            voltage: voltage.toLocaleString(numberLocale(locale), {
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
            }),
          })
        : diagnostic.message;
    }
    case "TRAN_STEP_TOO_LARGE":
      return translateTranStep(p, locale, diagnostic.message);
    case "STEP_INVALID": {
      const variant = strParam(p, "variant");
      if (variant === "bad_values") return translate(locale, "diag.STEP_INVALID.badValues");
      if (variant === "component_not_found")
        return translate(locale, "diag.STEP_INVALID.componentNotFound");
      const name = strParam(p, "name");
      if (variant === "not_steppable" && name)
        return translate(locale, "diag.STEP_INVALID.notSteppable", { name });
      if (variant === "dc_source" && name)
        return translate(locale, "diag.STEP_INVALID.dcSource", { name });
      if (variant === "not_positive" && name)
        return translate(locale, "diag.STEP_INVALID.notPositive", { name });
      const count = numParam(p, "count");
      const max = numParam(p, "max");
      if (variant === "too_many_values" && count !== undefined && max !== undefined)
        return translate(locale, "diag.STEP_INVALID.tooManyValues", { count, max });
      if (variant === "too_many_values" && max !== undefined)
        return translate(locale, "diag.STEP_INVALID.farTooManyValues", { max });
      return diagnostic.message;
    }
    case "TF_INVALID": {
      const variant = strParam(p, "variant");
      const keys = {
        input_source: "diag.TF_INVALID.inputSource",
        output_pin: "diag.TF_INVALID.outputPin",
        output_source: "diag.TF_INVALID.outputSource",
        ground: "diag.TF_INVALID.ground",
        same_net: "diag.TF_INVALID.sameNet",
        step: "diag.TF_INVALID.step",
      } as const;
      const key = variant ? keys[variant as keyof typeof keys] : undefined;
      return key ? translate(locale, key) : diagnostic.message;
    }
    case "NOISE_INVALID": {
      const variant = strParam(p, "variant");
      const start = numParam(p, "start");
      const stop = numParam(p, "stop");
      if (variant === "range" && start !== undefined && stop !== undefined)
        return translate(locale, "diag.NOISE_INVALID.range", {
          start: formatDiagSi(start, "Hz", locale),
          stop: formatDiagSi(stop, "Hz", locale),
        });
      const keys = {
        input_source: "diag.NOISE_INVALID.inputSource",
        output_pin: "diag.NOISE_INVALID.outputPin",
        ground: "diag.NOISE_INVALID.ground",
        same_net: "diag.NOISE_INVALID.sameNet",
        step: "diag.NOISE_INVALID.step",
      } as const;
      const key = variant ? keys[variant as keyof typeof keys] : undefined;
      return key ? translate(locale, key) : diagnostic.message;
    }
    case "SIMULATION_TIMEOUT": {
      const timeout = numParam(p, "timeout");
      const sweep = strParam(p, "variant") === "sweep_timeout";
      return timeout !== undefined
        ? translate(locale, sweep ? "diag.SIMULATION_TIMEOUT.sweep" : "diag.SIMULATION_TIMEOUT", {
            timeout: timeout.toLocaleString(numberLocale(locale)),
          })
        : diagnostic.message;
    }
    case "SIMULATION_FAILED":
      return translateSimulationFailed(p, locale, diagnostic.message);
    case "MODEL_FILE_INVALID": {
      const reason = strParam(p, "reason");
      return reason ? translate(locale, "diag.MODEL_FILE_INVALID", { reason }) : diagnostic.message;
    }
    default:
      return diagnostic.message;
  }
}
