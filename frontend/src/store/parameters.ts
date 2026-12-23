// Schematic parameters (`.param`, #612) and component values written as a formula between braces
// (`{2*Rbase}`). The validation mirrors `backend/app/netlist/expression.py` and `checks.py` so
// errors show up immediately while typing, before running ngspice.

import { numberLocale, t } from "../i18n";
import type { EditorDoc, SchematicParameter } from "./document";
import { MAX_PARAM_LENGTH, MAX_SCHEMATIC_PARAMETERS } from "./fileFormat";
import { FORMULA_FUNCTIONS, isImpossible, readFormula, scaledNumber } from "./formula";
import type { ValueProblem } from "./values";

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
/** The words of a formula: its numbers, each with the letters stuck to it (`1k`), and its names. */
const WORD_RE =
  /(?<number>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?<letters>[A-Za-z]*)|[A-Za-z_][A-Za-z0-9_]*/g;
const PROBE_RE = /(?<![A-Za-z0-9_])([vViI])\s*\(([^()]*)\)/g;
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

const FUNCTIONS = new Set(FORMULA_FUNCTIONS);
const CONSTANTS = new Set(["time", "pi", "temper", "hertz"]);
/** Functions allowed in `.param` / braced value formulas (ngspice 47 refuses u, u2, uramp). */
const VALUE_FUNCTIONS = new Set(
  [...FUNCTIONS].filter((f) => f !== "u" && f !== "u2" && f !== "uramp"),
);
/** Functions of a B source: ngspice does not know `int()` there. */
const SOURCE_FUNCTIONS = new Set([...FUNCTIONS].filter((f) => f !== "int"));
/** Other names ngspice cannot give to a parameter: its own functions, and the words of a source. */
const NGSPICE_NAMES = [
  "ac",
  "agauss",
  "aunif",
  "dc",
  "gauss",
  "limit",
  "sqr",
  "ternary_fcn",
  "unif",
  "var",
];
const RESERVED_PARAM_NAMES = new Set([...FUNCTIONS, ...CONSTANTS, ...NGSPICE_NAMES]);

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

/**
 * "10m" -> 0.01, "1.5u" -> 1.5e-6, "100kHz" -> 1e5. Null if invalid. Reads what the values of the
 * components accept, as `parse_value` of `backend/app/netlist/values.py`: a unit may follow and is
 * ignored, so "5A" is 5 amperes (#766).
 */
export function parseSpiceNumber(text: string): number | null {
  const { number, suffix = "" } = SPICE_VALUE_RE.exec(text.trim())?.groups ?? {};
  if (!number) return null;
  const value = scaledNumber(number, suffix);
  return Number.isFinite(value) ? value : null;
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
  for (const match of text.matchAll(WORD_RE)) {
    const word = match[0];
    if (!word || !/^[A-Za-z_]/.test(word)) continue;
    const after = text.slice((match.index ?? 0) + word.length).trimStart();
    if (!after.startsWith("(")) names.add(word.toLowerCase());
  }
  return names;
}

/** "M" is milli in SPICE: `suggestion` is what was probably meant (`1Meg`). */
export function milliWarning(suggestion: string): ValueProblem {
  return { level: "warning", message: t("store.value.milliWarning", { suggestion }) };
}

/** Warns when a plain number ends in "M" (`"1M"`, `"1MOhm"`), or null. */
export function milliInNumber(value: string): ValueProblem | null {
  const { number = "", suffix, unit = "" } = SPICE_VALUE_RE.exec(value.trim())?.groups ?? {};
  return suffix === "M" ? milliWarning(`${number}Meg${unit}`) : null;
}

/**
 * Warns about the first number of a formula that ends in "M" (`"2*Rbase + 1M"`), or null. The node
 * read by a probe is not a number: `"v(5M)"` (#741).
 */
export function milliInFormula(formula: string): ValueProblem | null {
  for (const { groups } of formula.replace(PROBE_RE, "0").matchAll(WORD_RE)) {
    if (groups?.letters === "M") return milliWarning(`${groups.number}Meg`);
  }
  return null;
}

/** An error in a formula. */
type FormulaProblem = { level: "error"; message: string };
/** Names known in a formula, lowercased. */
type Names = Pick<ReadonlySet<string>, "has">;

const formulaError = (message: string): FormulaProblem => ({ level: "error", message });
const syntaxError = (near: string) => formulaError(t("store.param.formulaSyntax", { near }));

/** Not empty, only the characters of a formula, balanced parentheses. */
function textProblem(formula: string): FormulaProblem | null {
  if (!formula.trim()) return formulaError(t("store.param.formulaEmpty"));
  if (!ALLOWED_FORMULA.test(formula)) {
    const char = [...formula].find((c) => !ALLOWED_FORMULA.test(c)) ?? "";
    return formulaError(t("store.param.formulaChar", { char }));
  }
  let depth = 0;
  for (const char of formula) {
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    if (depth < 0) break;
  }
  return depth === 0 ? null : formulaError(t("store.param.formulaParens"));
}

/** A "?" without its ":", a function with the wrong number of values (`readFormula`). */
function structureProblem(formula: string, many: boolean): FormulaProblem | null {
  const result = readFormula(formula, undefined, many);
  return "error" in result ? formulaError(result.error) : null;
}

/** A formula without a result, whatever the simulation gives: `1/0`, `v(in) + ln(0)`. */
const resultProblem = (value: number | null): FormulaProblem | null =>
  isImpossible(value) ? formulaError(t("store.param.formulaResult")) : null;

/** The value of a formula already checked, null when it is unknown. */
function formulaValue(
  formula: string,
  values: ReadonlyMap<string, number | null>,
  many = true,
): number | null {
  const result = readFormula(formula, values, many);
  return "error" in result ? null : result.value;
}

/**
 * Checks a value formula (without its braces) against `knownNames` (lowercased parameter names).
 * Mirrors `check_value_formula` in `backend/app/netlist/expression.py`.
 */
export function valueFormulaProblem(formula: string, knownNames: Names): FormulaProblem | null {
  const problem = textProblem(formula);
  if (problem) return problem;
  const [probe] = formula.match(PROBE_RE) ?? [];
  if (probe) return formulaError(t("store.param.formulaProbeValue", { probe }));
  return (
    wordsProblem(formula, formula, VALUE_FUNCTIONS, knownNames) ?? structureProblem(formula, true)
  );
}

/**
 * Checks a component value written as a formula of the parameters of the schematic (`values`, from
 * `parameterValues`), its result included. `value`: the result, null when it is unknown.
 */
export function checkedValueFormula(
  formula: string,
  values: ReadonlyMap<string, number | null>,
): { problem: FormulaProblem | null; value: number | null } {
  const problem = valueFormulaProblem(formula, values);
  if (problem) return { problem, value: null };
  const value = formulaValue(formula, values);
  return { problem: resultProblem(value), value };
}

/**
 * Checks the formula of a B source, as `check_expression` in `backend/app/netlist/expression.py`,
 * except the nodes of `v()` and the sources of `i()`: only the backend, which has the whole
 * schematic, can tell whether they exist. `values`: the parameters, from `parameterValues`.
 */
export function sourceFormulaProblem(
  formula: string,
  values: ReadonlyMap<string, number | null>,
): FormulaProblem | null {
  const problem = textProblem(formula);
  if (problem) return problem;
  // Each probe becomes a "0" padded to the same length, so that the positions stay the same.
  const text = formula.replace(PROBE_RE, (probe) => "0".padEnd(probe.length));
  const names: Names = { has: (name) => CONSTANTS.has(name) || values.has(name) };
  return (
    wordsProblem(formula, text, SOURCE_FUNCTIONS, names) ??
    structureProblem(formula, false) ??
    resultProblem(formulaValue(formula, new Map([...values, ["pi", Math.PI]]), false))
  );
}

/**
 * Every word is a number, a function followed by "(" or a known name, and the terms and operators
 * alternate. `text` is `formula` with each probe replaced by a "0" of the same length.
 */
function wordsProblem(
  formula: string,
  text: string,
  functions: Names,
  knownNames: Names,
): FormulaProblem | null {
  let position = 0;
  let wantTerm = true;
  let afterSign = false;
  while (position < text.length) {
    const char = text[position] ?? "";
    if (char === " " || char === "\t") {
      position += 1;
      continue;
    }
    NUMBER_RE.lastIndex = position;
    const number = NUMBER_RE.exec(text);
    NAME_RE.lastIndex = position;
    const name = number ? null : NAME_RE.exec(text);
    const match = number ?? name;
    if (match) {
      let end = position + match[0].length;
      while (text[end] === " " && formula[end] !== " ") end += 1; // the rest of a probe
      const word = formula.slice(position, end);
      if (!wantTerm) return syntaxError(word);
      if (number && !SPICE_SUFFIXES.has((number[1] ?? "").toLowerCase())) {
        return formulaError(t("store.param.formulaNumber", { number: word }));
      }
      position += match[0].length;
      if (name) {
        const called = text.slice(position).trimStart().startsWith("(");
        const allowed = called ? functions : knownNames;
        if (!allowed.has(word.toLowerCase())) {
          return formulaError(t("store.param.formulaName", { name: word }));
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
    const operator = BINARY.find((op) => text.startsWith(op, position));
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

/** First problem of a schematic parameter row, or null when valid. */
export interface ParameterRowProblem extends ValueProblem {
  field: "name" | "value";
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
 * Validates every schematic parameter row (length, name, duplicate, formula, dependency cycles,
 * result), returning one problem per row (or null when valid). Mirrors `_check_parameters` in
 * `backend/app/netlist/checks.py`, which has no limit on the length. A valid row may still have a
 * warning: "M" read as milli (#766).
 */
export function parameterProblems(
  parameters: readonly SchematicParameter[],
): (ParameterRowProblem | null)[] {
  return checkParameters(parameters).problems;
}

const knownValues = new WeakMap<
  readonly SchematicParameter[],
  ReadonlyMap<string, number | null>
>();

/**
 * The parameters with a valid name, which a formula may read: name (lowercased) -> value, null when
 * it is wrong. Kept for each list of parameters, which the document never changes in place: every
 * value of a schematic asks for it.
 */
export function parameterValues(
  parameters: readonly SchematicParameter[],
): ReadonlyMap<string, number | null> {
  let values = knownValues.get(parameters);
  if (!values) {
    values = checkParameters(parameters).values;
    knownValues.set(parameters, values);
  }
  return values;
}

function checkParameters(parameters: readonly SchematicParameter[]): {
  problems: (ParameterRowProblem | null)[];
  values: ReadonlyMap<string, number | null>;
} {
  const problems: (ParameterRowProblem | null)[] = parameters.map(() => null);
  const allRawNames = new Set(parameters.map((p) => p.name.trim().toLowerCase()).filter(Boolean));
  const values = new Map<string, number | null>();
  const formulas = new Map<string, string>();
  const indexByKey = new Map<string, number>();
  const shownNames = new Map<string, string>();
  const reads = new Map<string, Set<string>>();

  parameters.forEach((param, i) => {
    if (param.name.length > MAX_PARAM_LENGTH) {
      problems[i] = { field: "name", level: "error", message: tooLongMessage(param.name) };
      return;
    }
    const name = param.name.trim();
    const key = name.toLowerCase();
    if (!name) {
      problems[i] = { field: "name", level: "error", message: t("store.param.nameRequired") };
      return;
    }
    if (!PARAM_NAME.test(name)) {
      problems[i] = { field: "name", level: "error", message: t("store.param.nameInvalid") };
      return;
    }
    if (RESERVED_PARAM_NAMES.has(key)) {
      problems[i] = { field: "name", level: "error", message: t("store.param.nameReserved") };
      return;
    }
    if (values.has(key)) {
      problems[i] = { field: "name", level: "error", message: t("store.param.nameDuplicate") };
      return;
    }
    values.set(key, null);
    indexByKey.set(key, i);
    shownNames.set(key, name);

    if (param.value.length > MAX_PARAM_LENGTH) {
      problems[i] = { field: "value", level: "error", message: tooLongMessage(param.value) };
      return;
    }
    const formula = parameterFormula(param.value);
    if (formula === null) {
      values.set(key, parseSpiceNumber(param.value));
      return;
    }
    const problem = valueFormulaProblem(formula, allRawNames);
    if (problem) {
      problems[i] = { field: "value", level: "error", message: problem.message };
      return;
    }
    formulas.set(key, formula);
    reads.set(key, new Set([...formulaNames(formula)].filter((n) => allRawNames.has(n))));
  });

  for (const cycle of findCycles(reads)) {
    if (cycle.length === 0) continue;
    const loop = [...cycle, cycle[0]!].map((n) => shownNames.get(n) ?? n).join(" → ");
    const message = t("store.param.cycle", { cycle: loop });
    for (const key of cycle) {
      const row = indexByKey.get(key);
      if (row !== undefined && problems[row] === null) {
        problems[row] = { field: "value", level: "error", message };
      }
    }
  }

  // Each formula after the ones it reads. What reads a wrong parameter has an unknown value, so
  // the problem is said once.
  const compute = (key: string) => {
    const formula = formulas.get(key);
    if (formula === undefined) return; // a number, an error, or already computed
    formulas.delete(key);
    reads.get(key)?.forEach(compute);
    const value = formulaValue(formula, values);
    const problem = resultProblem(value);
    if (!problem) values.set(key, value);
    const row = indexByKey.get(key);
    if (problem && row !== undefined) problems[row] ??= { field: "value", ...problem };
  };
  [...formulas.keys()].forEach(compute);

  // Last, once the errors are known: a warning must not take the place of one.
  parameters.forEach((param, i) => {
    if (problems[i] !== null) return;
    const formula = parameterFormula(param.value);
    const warning = formula === null ? milliInNumber(param.value) : milliInFormula(formula);
    if (warning) problems[i] = { field: "value", ...warning };
  });
  return { problems, values };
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
