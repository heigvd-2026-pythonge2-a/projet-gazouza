// Checks of the values typed in the properties panel (#122), shown while typing. Same syntax as
// the netlist module (backend/app/netlist/values.py), which reports the same errors (BAD_VALUE,
// MILLI_SUFFIX) at simulation time: these checks only warn the user earlier.

import { t } from "../i18n";
import { nameProblem, netNameProblem, type EditorDoc, type SchematicParameter } from "./document";
import { MAX_PARAM_LENGTH } from "./fileFormat";
import { getDef, visibleParams, type ParamDef } from "./library";
import {
  SPICE_VALUE_RE,
  bracedFormula,
  checkedValueFormula,
  milliInFormula,
  milliWarning,
  parameterValues,
  parseSpiceNumber,
  sourceFormulaProblem,
  tooLongMessage,
} from "./parameters";

export interface ValueProblem {
  /** An error makes the simulation fail; a warning is probably not what the user meant. */
  level: "error" | "warning";
  message: string;
}

/**
 * Values that must be above zero (`<type>.<parameter>`), as `POSITIVE_PARAMS` in
 * `backend/app/netlist/checks.py`: ngspice stops on zero, or gives a wrong result without a word.
 */
const POSITIVE_PARAMS: ReadonlySet<string> = new Set([
  "resistor.resistance",
  "capacitor.capacitance",
  "inductor.inductance",
  "voltage_source.frequency",
  "current_source.frequency",
  "zener_ideal.vz",
  "transformer.ratio",
  "transformer.inductance",
]);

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
      message: SPICE_VALUE_RE.test(fixed)
        ? t("store.value.decimalCommaSuggestion", { fixed })
        : t("store.value.decimalComma"),
    };
  }
  const match = SPICE_VALUE_RE.exec(value);
  if (!match?.groups) return { level: "error", message: t("store.value.unrecognized") };
  const { number = "", suffix, unit: typedUnit } = match.groups;
  if (suffix === "M") return milliWarning(`${number}Meg${typedUnit ?? ""}`);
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
      const problem = paramProblem(c.type, p, c.params[p.name] ?? "", doc.parameters);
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
 * the node name of a label, a braced formula of `parameters` (`{2*Rbase}`), or a SPICE number.
 * The nodes and sources that the formula of a B source reads are left to the backend, which has the
 * whole schematic. Of the other parameters, only a text too long for a schematic file is wrong (the
 * points of a PWL source, #766).
 */
export function paramProblem(
  type: string,
  p: ParamDef,
  value: string,
  parameters: readonly SchematicParameter[] = [],
): ValueProblem | null {
  if (value.length > MAX_PARAM_LENGTH) return { level: "error", message: tooLongMessage(value) };
  if (type === "label" && p.name === "net") {
    const message = netNameProblem(value);
    return message ? { level: "error", message } : null;
  }
  if (p.kind === "expression") {
    if (value.trim() === "") return null; // reported by the backend (MISSING_PARAM)
    return sourceFormulaProblem(value, parameterValues(parameters)) ?? milliInFormula(value);
  }
  if (p.kind !== "value") return null;
  // An optional value left empty means "none" (the initial voltage of a label, #653).
  if (p.optional && value.trim() === "") return null;
  const positive = POSITIVE_PARAMS.has(`${type}.${p.name}`);
  const formula = type === "label" ? null : bracedFormula(value);
  if (formula !== null) {
    const { problem, value: result } = checkedValueFormula(formula, parameterValues(parameters));
    if (problem) return problem;
    if (positive && result !== null && result <= 0) {
      const shown = String(Number(result.toPrecision(4)));
      return { level: "error", message: t("store.value.positiveFormula", { value: shown }) };
    }
    return milliInFormula(formula);
  }
  const number = positive ? parseSpiceNumber(value) : null;
  if (number !== null && number <= 0) {
    return { level: "error", message: t("store.value.positive") };
  }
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
      const problem = paramProblem(c.type, p, c.params[p.name] ?? "", doc.parameters);
      if (problem) found.push({ comp: c.id, param: p.name, ...problem });
    }
    const first = found.find((f) => f.level === "error") ?? found[0];
    return first ? [first] : [];
  });
}
