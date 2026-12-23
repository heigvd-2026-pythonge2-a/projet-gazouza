// Computes a formula (`2*Rbase`, `a > 0 ? 1k : 2k`) to check it while it is typed (#766): the
// structure that a word by word check cannot see (a "?" without its ":", the number of values of a
// function), and a result that does not exist (`1/0`) or is not allowed (a resistor of 0 Ω).
// Mirrors `backend/app/netlist/formula.py`. Never used for a simulation: ngspice computes its own
// values.

import { t } from "../i18n";

/** Power of ten of each SPICE suffix. */
const SUFFIX_POWERS: Record<string, number> = {
  f: -15,
  p: -12,
  n: -9,
  u: -6,
  m: -3,
  k: 3,
  meg: 6,
  g: 9,
  t: 12,
};
/** A thousandth of an inch, in metres: only in a formula ("1mil"). */
const MIL = 25.4e-6;

/** `digits` ("4.7", "1e-3") followed by a SPICE suffix ("k", or "" for none), as a number. */
export function scaledNumber(digits: string, suffix: string): number {
  // The suffix goes into the exponent of the text rather than in a product: "10u" is exactly 1e-5.
  const [mantissa, exponent = "0"] = digits.toLowerCase().split("e");
  const power = Number(exponent) + (SUFFIX_POWERS[suffix.toLowerCase()] ?? 0);
  return Number(`${mantissa}e${power}`);
}

const NUMBER = /((?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)([A-Za-z]*)/y;
const NAME = /[A-Za-z_][A-Za-z0-9_]*/y;
/** v(...) or i(...), whose value is only known during the simulation. */
const PROBE = /[vViI]\s*\([^()]*\)/y;

/**
 * Brackets, signs and "?" inside one another: as in the backend, far more than a formula needs and
 * few enough for the recursion below.
 */
export const MAX_FORMULA_DEPTH = 50;

/** Binary operators from the loosest to the tightest, all read from left to right, as ngspice. */
const LEVELS: readonly (readonly string[])[] = [
  ["||"],
  ["&&"],
  ["==", "!=", "<=", ">=", "<", ">"],
  ["+", "-"],
  ["*", "/"],
  ["**", "^"],
];
const POWER_LEVEL = LEVELS.length - 1;

/** `a ** b`, but like C: 1 to any power is 1, and what has no result stays without one. */
const raise = (a: number, b: number) => {
  if (Number.isNaN(a) || Number.isNaN(b)) return NaN;
  return a === 1 ? 1 : a ** b;
};

/** Powers use the absolute value of the base, as ngspice: `(-2)^3` is 8, `pow(-2, 3)` is -8. */
const power = (a: number, b: number) => raise(Math.abs(a), b);

const OPERATORS: Record<string, (a: number, b: number) => number> = {
  "||": (a, b) => Number(a !== 0 || b !== 0),
  "&&": (a, b) => Number(a !== 0 && b !== 0),
  "==": (a, b) => Number(a === b),
  "!=": (a, b) => Number(a !== b),
  "<=": (a, b) => Number(a <= b),
  ">=": (a, b) => Number(a >= b),
  "<": (a, b) => Number(a < b),
  ">": (a, b) => Number(a > b),
  "+": (a, b) => a + b,
  "-": (a, b) => a - b,
  "*": (a, b) => a * b,
  "/": (a, b) => a / b,
  "**": power,
  "^": power,
};

/** The nearest integer, the even one halfway (2.5 -> 2), as ngspice. */
const nearest = (x: number) => (Math.abs(x % 1) === 0.5 ? 2 * Math.round(x / 2) : Math.round(x));

const ONE_VALUE: Record<string, (x: number) => number> = {
  abs: Math.abs,
  acos: Math.acos,
  acosh: Math.acosh,
  asin: Math.asin,
  asinh: Math.asinh,
  atan: Math.atan,
  atanh: Math.atanh,
  ceil: Math.ceil,
  cos: Math.cos,
  cosh: Math.cosh,
  exp: Math.exp,
  floor: Math.floor,
  int: Math.trunc,
  ln: Math.log,
  log: Math.log,
  log10: Math.log10,
  nint: nearest,
  sgn: Math.sign,
  sin: Math.sin,
  sinh: Math.sinh,
  sqrt: Math.sqrt,
  tan: Math.tan,
  tanh: Math.tanh,
  u: (x) => Number(x > 0),
  u2: (x) => Math.min(Math.max(x, 0), 1),
  uramp: (x) => Math.max(x, 0),
};
const TWO_VALUES: Record<string, (a: number, b: number) => number> = {
  pow: raise,
  pwr: power,
  max: (a, b) => Math.max(a, b),
  min: (a, b) => Math.min(a, b),
};
/** Functions that take more than two values, except in a B source. */
const MANY_VALUES: ReadonlySet<string> = new Set(["max", "min"]);

/** Names of all the functions of the formulas. */
export const FORMULA_FUNCTIONS: readonly string[] = [
  ...Object.keys(ONE_VALUE),
  ...Object.keys(TWO_VALUES),
];

/**
 * What a formula gives: null when it is only known during the simulation (it reads `v()`, `i()` or
 * `time`) or when it reads a wrong parameter; infinite or NaN when there is no result (`1/0`).
 */
type Value = number | null;

class FormulaError extends Error {}

/**
 * Reads a formula whose words are already checked (`parameters.ts`): its value, or the message of
 * its error. `values`: the known names, lowercased (the parameters). `many`: `max()` and `min()`
 * take more than two values.
 */
export function readFormula(
  text: string,
  values: ReadonlyMap<string, Value> = new Map(),
  many = true,
): { value: Value } | { error: string } {
  try {
    return { value: new Reader(text, values, many).read() };
  } catch (error) {
    if (error instanceof FormulaError) return { error: error.message };
    throw error;
  }
}

/** True for a result that does not exist: a division by zero, the root of a negative number... */
export const isImpossible = (value: Value): boolean => value !== null && !Number.isFinite(value);

function binary(operator: string, a: Value, b: Value): Value {
  if (a === null || b === null) {
    // "v(in)/0" and "v(in) + ln(0)" have no result, whatever v(in) is.
    const broken = isImpossible(a) || isImpossible(b);
    const divided = operator === "/" && b === 0;
    return divided || (broken && ["+", "-", "*"].includes(operator)) ? NaN : null;
  }
  return OPERATORS[operator]!(a, b);
}

/** Recursive descent, one method per kind of term. */
class Reader {
  private position = 0;
  private depth = 0;

  constructor(
    private readonly text: string,
    private readonly values: ReadonlyMap<string, Value>,
    private readonly many: boolean,
  ) {}

  read(): Value {
    const value = this.ternary();
    if (this.peek() !== "") throw this.syntaxError(); // a ":" without its "?", for example
    return value;
  }

  private peek(): string {
    while (this.text[this.position] === " " || this.text[this.position] === "\t") {
      this.position += 1;
    }
    return this.text[this.position] ?? "";
  }

  private skip(token: string): boolean {
    this.peek();
    if (!this.text.startsWith(token, this.position)) return false;
    this.position += token.length;
    return true;
  }

  private match(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.position;
    const match = pattern.exec(this.text);
    if (match) this.position = pattern.lastIndex;
    return match;
  }

  private syntaxError(): FormulaError {
    const near = this.peek() || (this.text.trim().at(-1) ?? "");
    return new FormulaError(t("store.param.formulaSyntax", { near }));
  }

  private nested(read: () => Value): Value {
    this.depth += 1;
    if (this.depth > MAX_FORMULA_DEPTH) throw new FormulaError(t("store.param.formulaDeep"));
    const value = read();
    this.depth -= 1;
    return value;
  }

  private ternary(): Value {
    return this.nested(() => {
      const condition = this.binary(0);
      if (!this.skip("?")) return condition;
      const yes = this.ternary();
      if (!this.skip(":")) throw new FormulaError(t("store.param.formulaTernary"));
      const no = this.ternary();
      if (condition === null) return isImpossible(yes) && isImpossible(no) ? NaN : null;
      if (Number.isNaN(condition)) return NaN;
      return condition !== 0 ? yes : no;
    });
  }

  /** The operator of this level that comes next, taken. "*" is not the start of "**". */
  private operator(level: number): string | undefined {
    this.peek();
    const found = LEVELS[level]!.find((op) => this.text.startsWith(op, this.position));
    if (!found || (found === "*" && this.text.startsWith("**", this.position))) return undefined;
    this.position += found.length;
    return found;
  }

  private binary(level: number): Value {
    if (level > POWER_LEVEL) return this.primary();
    // "-a^2" is -(a^2).
    if (level === POWER_LEVEL && this.atSign()) return this.signed(() => this.binary(POWER_LEVEL));
    let left = this.binary(level + 1);
    for (let op = this.operator(level); op !== undefined; op = this.operator(level)) {
      // "2^-a^2" is (2^-a)^2: powers are read from left to right.
      const right =
        level === POWER_LEVEL && this.atSign()
          ? this.signed(() => this.primary())
          : this.binary(level + 1);
      left = binary(op, left, right);
    }
    return left;
  }

  private atSign(): boolean {
    return this.peek() === "-" || this.peek() === "+";
  }

  private signed(read: () => Value): Value {
    const minus = this.peek() === "-";
    this.position += 1;
    const value = read();
    return minus && value !== null ? -value : value;
  }

  private primary(): Value {
    if (this.skip("!")) {
      const value = this.nested(() =>
        this.atSign() ? this.signed(() => this.primary()) : this.primary(),
      );
      return value === null || Number.isNaN(value) ? value : Number(value === 0);
    }
    if (this.skip("(")) {
      const value = this.ternary();
      if (!this.skip(")")) throw this.syntaxError();
      return value;
    }
    this.peek(); // the spaces before the word
    if (this.match(PROBE)) return null;
    const number = this.match(NUMBER);
    if (number) {
      const [, digits = "", letters = ""] = number;
      return letters.toLowerCase() === "mil" ? Number(digits) * MIL : scaledNumber(digits, letters);
    }
    const name = this.match(NAME)?.[0];
    if (name === undefined) throw this.syntaxError();
    return this.skip("(") ? this.call(name) : (this.values.get(name.toLowerCase()) ?? null);
  }

  private call(name: string): Value {
    const args = [this.ternary()];
    while (this.skip(",")) args.push(this.ternary());
    if (!this.skip(")")) throw this.syntaxError();
    const key = name.toLowerCase();
    const one = ONE_VALUE[key];
    const expected = one ? 1 : 2;
    const extra = this.many && MANY_VALUES.has(key) && args.length > expected;
    if (args.length !== expected && !extra) {
      const found = args.length;
      throw new FormulaError(t("store.param.formulaArgs", { name, expected, found }));
    }
    const known = args.filter((a) => a !== null);
    if (known.length < args.length) return null;
    if (known.some(Number.isNaN)) return NaN;
    return one ? one(known[0]!) : known.reduce(TWO_VALUES[key]!);
  }
}
