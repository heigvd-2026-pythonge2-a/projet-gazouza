// Checks of the values typed in the properties panel (#122), shown while typing. Same syntax as
// the netlist module (backend/app/netlist/values.py), which reports the same errors (BAD_VALUE,
// MILLI_SUFFIX) at simulation time: these checks only warn the user earlier.

import { t } from "../i18n";
import { nameProblem, netNameProblem, type EditorDoc } from "./document";
import { getDef, visibleParams, type ParamDef } from "./library";

/** Units allowed after the suffix, ignored like in SPICE ("1kOhm", "10uF"). */
const UNITS = ["ohm", "Ω", "hz", "v", "a", "s", "h", "f"];

/** A SPICE number: number, optional exponent, optional suffix, optional unit. */
const VALUE = new RegExp(
  `^(?<number>[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?)(?<suffix>meg|[fpnumkgt])?(?<unit>${UNITS.join("|")})?$`,
  "i",
);

export interface ValueProblem {
  /** An error makes the simulation fail; a warning is probably not what the user meant. */
  level: "error" | "warning";
  message: string;
}

/**
 * What is wrong with a value typed for a parameter whose unit is `unit` ("Ω", "F"...), or null if
 * it is fine.
 */
export function valueProblem(text: string, unit = ""): ValueProblem | null {
  const value = text.trim();
  if (value === "") return { level: "error", message: t("store.value.required") };
  if (value.includes(",")) {
    const fixed = value.replace(",", ".");
    return {
      level: "error",
      message: VALUE.test(fixed)
        ? t("store.value.decimalCommaSuggestion", { fixed })
        : t("store.value.decimalComma"),
    };
  }
  const match = VALUE.exec(value);
  if (!match?.groups) return { level: "error", message: t("store.value.unrecognized") };
  const { number = "", suffix, unit: typedUnit } = match.groups;
  if (suffix === "M") {
    return {
      level: "warning",
      message: t("store.value.milliWarning", { suggestion: `${number}Meg${typedUnit ?? ""}` }),
    };
  }
  if (unit === "F" && suffix?.toLowerCase() === "f" && !typedUnit) {
    return {
      level: "warning",
      message: t("store.value.femtoWarning", { value, number }),
    };
  }
  return null;
}

/** A value of the document that cannot be simulated. */
export interface InvalidValue {
  comp: string;
  /** SPICE name of the component (e.g. "R1"). */
  name: string;
  param: string;
  label: string;
  message: string;
}

/** The values of the parameters shown for each component that are errors (not warnings). */
export function invalidValues(doc: EditorDoc): InvalidValue[] {
  return doc.components.flatMap((c) => {
    const def = getDef(c.type);
    return visibleParams(def, c.params).flatMap((p) => {
      if (p.kind !== "value") return [];
      const problem = paramProblem(c.type, p, c.params[p.name] ?? "");
      return problem?.level === "error"
        ? [
            {
              comp: c.id,
              name: c.name ?? c.id,
              param: p.name,
              label: p.label,
              message: problem.message,
            },
          ]
        : [];
    });
  });
}

/**
 * What is wrong with `value` typed for the parameter `p` of a component of type `type`, or null:
 * the node name of a label, or a SPICE number. Other parameters (choices) are never wrong.
 */
export function paramProblem(type: string, p: ParamDef, value: string): ValueProblem | null {
  if (type === "label" && p.name === "net") {
    const message = netNameProblem(value);
    return message ? { level: "error", message } : null;
  }
  if (p.kind !== "value") return null;
  // An optional value left empty means "none" (the initial voltage of a label, #653).
  if (p.optional && value.trim() === "") return null;
  return valueProblem(value, p.unit);
}

/** What is wrong with one field of a component, as shown next to it on the schematic (#196). */
export interface ComponentProblem extends ValueProblem {
  comp: string;
  /** Parameter whose value is wrong, or null for the SPICE name of the component. */
  param: string | null;
}

/**
 * The first problem of each component that has one, errors before warnings, fields in the order
 * of the properties panel (name, then parameters). Same checks as the panel: the schematic shows
 * them next to the components, so the user sees every problem at a glance.
 */
export function componentProblems(doc: EditorDoc): ComponentProblem[] {
  return doc.components.flatMap((c) => {
    const def = getDef(c.type);
    const found: ComponentProblem[] = [];
    if (def.prefix !== null) {
      const message = nameProblem(doc, c, def.prefix);
      if (message) found.push({ comp: c.id, param: null, level: "error", message });
    }
    for (const p of visibleParams(def, c.params)) {
      const problem = paramProblem(c.type, p, c.params[p.name] ?? "");
      if (problem) found.push({ comp: c.id, param: p.name, ...problem });
    }
    const first = found.find((f) => f.level === "error") ?? found[0];
    return first ? [first] : [];
  });
}
