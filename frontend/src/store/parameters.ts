// Schematic parameters (`.param`, #612) and component values written as a formula between braces
// (`{2*Rbase}`). The validation mirrors `backend/app/netlist/expression.py` and `checks.py` so
// errors show up immediately while typing, before running ngspice.

import { numberLocale, t } from "../i18n";
import type { EditorDoc, SchematicParameter } from "./document";
import { MAX_PARAM_LENGTH, MAX_SCHEMATIC_PARAMETERS } from "./fileFormat";

/** Units allowed after a SPICE suffix, ignored like in SPICE ("1kOhm", "10uF"). */
const UNITS = ["ohm", "Ω", "hz", "v", "a", "s", "h", "f"];

/** A plain SPICE number: number, optional exponent, optional suffix, optional unit. */
export const SPICE_VALUE_RE = new RegExp(
  `^(?<number>[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?)(?<suffix>meg|[fpnumkgt])?(?<unit>${UNITS.join("|")})?$`,
  "i",
);

/** Valid parameter identifier: ASCII letters, digits and _, starting with a letter or _. */
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ALLOWED_FORMULA = /^[A-Za-z0-9_.+\-*/^(),<>=!&|?: \t]*$/;
const NUMBER_RE = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?([A-Za-z]*)/y;
const NAME_RE = /[A-Za-z_][A-Za-z0-9_]*/y;
const PROBE_RE = /(?<![A-Za-z0-9_])([vViI])\s*\(([^()]*)\)/;
const SPICE_SUFFIXES = new Set(["", "f", "p", "n", "u", "m", "k", "meg", "g", "t", "mil"]);
const UNARY = "+-!";
const BINARY = [
  "**",
  "<=",
  ">=",
  "==",
  "!=",
  "&&",
  "||",
  "+",
  "-",
  "*",
  "/",
  "^",
  "<",
  ">",
  "?",
  ":",
];

const FUNCTIONS = new Set([
  "abs",
  "acos",
  "acosh",
  "asin",
  "asinh",
  "atan",
  "atanh",
  "ceil",
  "cos",
  "cosh",
  "exp",
  "floor",
  "int",
  "ln",
  "log",
  "log10",
  "max",
  "min",
  "nint",
  "pow",
  "pwr",
  "sgn",
  "sin",
  "sinh",
  "sqrt",
  "tan",
  "tanh",
  "u",
  "u2",
  "uramp",
]);
const CONSTANTS = new Set(["time", "pi", "temper", "hertz"]);
/** Functions allowed in `.param` / braced value formulas (ngspice 47 refuses u, u2, uramp). */
const VALUE_FUNCTIONS = new Set(
  [...FUNCTIONS].filter((f) => f !== "u" && f !== "u2" && f !== "uramp"),
);
const RESERVED_PARAM_NAMES = new Set([...FUNCTIONS, ...CONSTANTS]);

/**
 * The formula inside braces of a component value (`"{ 2 * Rbase }"` -> `" 2 * Rbase "`), or null
 * for a plain value (`"1k"`).
 */
export function bracedFormula(text: string): string | null {
  const value = text.trim();
  return value.length >= 2 && value.startsWith("{") && value.endsWith("}")
    ? value.slice(1, -1)
    : null;
}

/** True when `text` is a plain SPICE number (`"1k"`, `"2.2Meg"`, `"-5"`). */
export function isPlainSpiceNumber(text: string): boolean {
  return SPICE_VALUE_RE.test(text.trim());
}

/**
 * The formula of a parameter's value, or null for a plain number: `"1k"` -> null,
 * `"2*Rbase"` and `"{2*Rbase}"` -> `"2*Rbase"`. An empty value becomes an empty formula.
 */
export function parameterFormula(value: string): string | null {
  const formula = bracedFormula(value);
  if (formula !== null) return formula;
  return isPlainSpiceNumber(value) ? null : value.trim();
}

/**
 * Lowercased identifier names read by `text` (excluding called functions):
 * `'max(a, 2*Rb) + 1k'` -> `{'a', 'rb'}`.
 */
export function formulaNames(text: string): Set<string> {
  const names = new Set<string>();
  const tokenRe = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[A-Za-z]*|[A-Za-z_][A-Za-z0-9_]*/g;
  for (const match of text.matchAll(tokenRe)) {
    const word = match[0];
    if (!word || !/^[A-Za-z_]/.test(word)) continue;
    const after = text.slice((match.index ?? 0) + word.length).trimStart();
    if (!after.startsWith("(")) names.add(word.toLowerCase());
  }
  return names;
}

function syntaxError(near: string): { level: "error"; message: string } {
  return { level: "error", message: t("store.param.formulaSyntax", { near }) };
}

/**
 * Checks a value formula (without its braces) against `knownNames` (lowercased parameter names).
 * Mirrors `check_value_formula` in `backend/app/netlist/expression.py`.
 */
export function valueFormulaProblem(
  formula: string,
  knownNames: ReadonlySet<string>,
): { level: "error"; message: string } | null {
  if (!formula.trim()) {
    return { level: "error", message: t("store.param.formulaEmpty") };
  }
  if (!ALLOWED_FORMULA.test(formula)) {
    const char = [...formula].find((c) => !ALLOWED_FORMULA.test(c)) ?? "";
    return { level: "error", message: t("store.param.formulaChar", { char }) };
  }
  let depth = 0;
  for (const char of formula) {
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    if (depth < 0) break;
  }
  if (depth !== 0) {
    return { level: "error", message: t("store.param.formulaParens") };
  }
  const probe = PROBE_RE.exec(formula);
  if (probe) {
    return { level: "error", message: t("store.param.formulaProbeValue", { probe: probe[0] }) };
  }

  let position = 0;
  let wantTerm = true;
  let afterSign = false;
  while (position < formula.length) {
    const char = formula[position] ?? "";
    if (char === " " || char === "\t") {
      position += 1;
      continue;
    }
    NUMBER_RE.lastIndex = position;
    const number = NUMBER_RE.exec(formula);
    NAME_RE.lastIndex = position;
    const name = number ? null : NAME_RE.exec(formula);
    const match = number ?? name;
    if (match) {
      const word = match[0];
      if (!wantTerm) return syntaxError(word);
      if (number && !SPICE_SUFFIXES.has((number[1] ?? "").toLowerCase())) {
        return { level: "error", message: t("store.param.formulaNumber", { number: word }) };
      }
      position = match.index + word.length;
      if (name) {
        const called = formula.slice(position).trimStart().startsWith("(");
        const allowed = called ? VALUE_FUNCTIONS : knownNames;
        if (!allowed.has(word.toLowerCase())) {
          return { level: "error", message: t("store.param.formulaName", { name: word }) };
        }
        if (called) continue;
      }
      wantTerm = false;
      continue;
    }
    if (char === "(") {
      if (!wantTerm) return syntaxError("(");
      afterSign = false;
      position += 1;
      continue;
    }
    if (char === ")" || char === ",") {
      if (wantTerm) return syntaxError(char);
      wantTerm = char === ",";
      afterSign = false;
      position += 1;
      continue;
    }
    if (wantTerm) {
      if (!UNARY.includes(char) || (afterSign && (char === "+" || char === "-"))) {
        return syntaxError(char);
      }
      afterSign = char === "+" || char === "-";
      position += 1;
      continue;
    }
    const operator = BINARY.find((op) => formula.startsWith(op, position));
    if (!operator) return syntaxError(char);
    position += operator.length;
    wantTerm = true;
    afterSign = operator === "+" || operator === "-";
  }
  if (wantTerm) {
    const trimmed = formula.trim();
    return syntaxError(trimmed.at(-1) ?? "");
  }
  return null;
}

/** Valid parameter names of the schematic, lowercased (for component `{...}` formulas). */
export function definedParameterNames(parameters: readonly SchematicParameter[]): Set<string> {
  const names = new Set<string>();
  for (const param of parameters) {
    const name = param.name.trim();
    const key = name.toLowerCase();
    if (PARAM_NAME.test(name) && !RESERVED_PARAM_NAMES.has(key)) {
      names.add(key);
    }
  }
  return names;
}

/** First problem of a schematic parameter row, or null when valid. */
export interface ParameterRowProblem {
  field: "name" | "value";
  message: string;
}

function findCycles(reads: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  const cycles: string[][] = [];
  const state = new Map<string, "open" | "done">();

  const visit = (name: string, path: string[]) => {
    state.set(name, "open");
    const deps = [...(reads.get(name) ?? [])].sort();
    for (const other of deps) {
      const s = state.get(other);
      if (s === "open") {
        cycles.push(path.slice(path.indexOf(other)));
      } else if (s === undefined) {
        visit(other, [...path, other]);
      }
    }
    state.set(name, "done");
  };

  for (const name of [...reads.keys()].sort()) {
    if (!state.has(name)) visit(name, [name]);
  }
  return cycles;
}

/** What to tell about a text longer than a schematic file may hold (`MAX_PARAM_LENGTH`, #766). */
export function tooLongMessage(text: string): string {
  const shown = (n: number) => n.toLocaleString(numberLocale());
  return t("store.value.tooLong", { count: shown(text.length), max: shown(MAX_PARAM_LENGTH) });
}

/**
 * Validates every schematic parameter row (length, name, duplicate, formula syntax, dependency
 * cycles), returning one problem per row (or null when valid). Mirrors `_check_parameters` in
 * `backend/app/netlist/checks.py`, which has no limit on the length.
 */
export function parameterProblems(
  parameters: readonly SchematicParameter[],
): (ParameterRowProblem | null)[] {
  const problems: (ParameterRowProblem | null)[] = parameters.map(() => null);
  const allRawNames = new Set(parameters.map((p) => p.name.trim().toLowerCase()).filter(Boolean));
  const seen = new Set<string>();
  const indexByKey = new Map<string, number>();
  const shownNames = new Map<string, string>();
  const reads = new Map<string, Set<string>>();

  parameters.forEach((param, i) => {
    if (param.name.length > MAX_PARAM_LENGTH) {
      problems[i] = { field: "name", message: tooLongMessage(param.name) };
      return;
    }
    const name = param.name.trim();
    const key = name.toLowerCase();
    if (!name) {
      problems[i] = { field: "name", message: t("store.param.nameRequired") };
      return;
    }
    if (!PARAM_NAME.test(name)) {
      problems[i] = { field: "name", message: t("store.param.nameInvalid") };
      return;
    }
    if (RESERVED_PARAM_NAMES.has(key)) {
      problems[i] = { field: "name", message: t("store.param.nameReserved") };
      return;
    }
    if (seen.has(key)) {
      problems[i] = { field: "name", message: t("store.param.nameDuplicate") };
      return;
    }
    seen.add(key);
    indexByKey.set(key, i);
    shownNames.set(key, name);

    if (param.value.length > MAX_PARAM_LENGTH) {
      problems[i] = { field: "value", message: tooLongMessage(param.value) };
      return;
    }
    const formula = parameterFormula(param.value);
    if (formula === null) return;
    const problem = valueFormulaProblem(formula, allRawNames);
    if (problem) {
      problems[i] = { field: "value", message: problem.message };
      return;
    }
    reads.set(key, new Set([...formulaNames(formula)].filter((n) => allRawNames.has(n))));
  });

  for (const cycle of findCycles(reads)) {
    if (cycle.length === 0) continue;
    const loop = [...cycle, cycle[0]!].map((n) => shownNames.get(n) ?? n).join(" → ");
    const message = t("store.param.cycle", { cycle: loop });
    for (const key of cycle) {
      const row = indexByKey.get(key);
      if (row !== undefined && problems[row] === null) {
        problems[row] = { field: "value", message };
      }
    }
  }
  return problems;
}

/** First free default name (`P1`, `P2`…), case-insensitively. */
export function nextParameterName(parameters: readonly SchematicParameter[]): string {
  const taken = new Set(parameters.map((p) => p.name.trim().toLowerCase()));
  let index = 1;
  while (taken.has(`p${index}`)) index += 1;
  return `P${index}`;
}

/**
 * Appends a parameter to the schematic (`P1 = 1k` by default); returns `doc` unchanged when it
 * already has as many as a schematic file may hold (#766).
 */
export function addSchematicParameter(doc: EditorDoc, param?: SchematicParameter): EditorDoc {
  if (doc.parameters.length >= MAX_SCHEMATIC_PARAMETERS) return doc;
  const next = param ?? { name: nextParameterName(doc.parameters), value: "1k" };
  return { ...doc, parameters: [...doc.parameters, next] };
}

/** Updates one parameter row; returns `doc` unchanged if the index is out of range or nothing changed. */
export function updateSchematicParameter(
  doc: EditorDoc,
  index: number,
  patch: Partial<SchematicParameter>,
): EditorDoc {
  const current = doc.parameters[index];
  if (!current) return doc;
  const updated = { ...current, ...patch };
  if (updated.name === current.name && updated.value === current.value) return doc;
  return {
    ...doc,
    parameters: doc.parameters.map((p, i) => (i === index ? updated : p)),
  };
}

/** Removes one parameter row; returns `doc` unchanged if the index is out of range. */
export function removeSchematicParameter(doc: EditorDoc, index: number): EditorDoc {
  if (index < 0 || index >= doc.parameters.length) return doc;
  return { ...doc, parameters: doc.parameters.filter((_, i) => i !== index) };
}
