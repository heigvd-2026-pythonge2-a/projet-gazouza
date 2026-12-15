// Safe recursive-descent parser, evaluator, unit inference, and autocomplete for trace equations.
// Designed without eval() or new Function(); supports arithmetic, math functions, and idt()/ddt().

import { t, type MessageKey } from "../i18n";

export type ExprUnit =
  "V" | "A" | "W" | "Ω" | "s" | "Hz" | "V/s" | "A/s" | "W/s" | "V·s" | "A·s" | "J" | "";

export interface TraceSignal {
  name: string;
  kind: "voltage" | "current";
  unit: "V" | "A";
  values: readonly number[];
}

export interface ExpressionContext {
  axisName: string;
  axisUnit: string;
  axisValues: readonly number[];
  traces: readonly TraceSignal[];
}

export type ExprNode =
  | { kind: "number"; value: number; raw: string }
  | { kind: "constant"; name: "pi" | "e"; value: number }
  | { kind: "axis"; name: string }
  | { kind: "signal"; rawCall: string; traceName: string }
  | { kind: "ground" }
  | { kind: "unary"; op: "+" | "-"; operand: ExprNode }
  | { kind: "binary"; op: "+" | "-" | "*" | "/" | "^"; left: ExprNode; right: ExprNode }
  | { kind: "call"; callee: string; args: ExprNode[] };

export interface EvaluatedExpression {
  ast: ExprNode;
  unit: ExprUnit;
  values: (number | null)[];
  /** Non-blocking unit compatibility notices (e.g. adding V and A). */
  warnings?: string[];
}

export type ExpressionParseResult =
  { ok: true; value: EvaluatedExpression } | { ok: false; error: string };

interface Dimension {
  v: number;
  a: number;
  s: number;
}

const DIM_NONE: Dimension = { v: 0, a: 0, s: 0 };

function isDimensionless(dim: Dimension): boolean {
  return dim.v === 0 && dim.a === 0 && dim.s === 0;
}

function sameDimension(a: Dimension, b: Dimension): boolean {
  return a.v === b.v && a.a === b.a && a.s === b.s;
}

function dimensionForUnit(unit: string): Dimension {
  switch (unit) {
    case "V":
      return { v: 1, a: 0, s: 0 };
    case "A":
      return { v: 0, a: 1, s: 0 };
    case "s":
      return { v: 0, a: 0, s: 1 };
    case "Hz":
      return { v: 0, a: 0, s: -1 };
    default:
      return DIM_NONE;
  }
}

function unitForDimension(dim: Dimension | null): ExprUnit {
  if (!dim || isDimensionless(dim)) return "";
  if (dim.v === 1 && dim.a === 0 && dim.s === 0) return "V";
  if (dim.v === 0 && dim.a === 1 && dim.s === 0) return "A";
  if (dim.v === 1 && dim.a === 1 && dim.s === 0) return "W";
  if (dim.v === 1 && dim.a === -1 && dim.s === 0) return "Ω";
  if (dim.v === 0 && dim.a === 0 && dim.s === 1) return "s";
  if (dim.v === 0 && dim.a === 0 && dim.s === -1) return "Hz";
  if (dim.v === 1 && dim.a === 0 && dim.s === -1) return "V/s";
  if (dim.v === 0 && dim.a === 1 && dim.s === -1) return "A/s";
  if (dim.v === 1 && dim.a === 1 && dim.s === -1) return "W/s";
  if (dim.v === 1 && dim.a === 0 && dim.s === 1) return "V·s";
  if (dim.v === 0 && dim.a === 1 && dim.s === 1) return "A·s";
  if (dim.v === 1 && dim.a === 1 && dim.s === 1) return "J";
  return "";
}

function formatDimensionLabel(dim: Dimension): string {
  return unitForDimension(dim) || t("plot.equation.unitOther");
}

function combineAdditiveDimension(
  a: Dimension | null,
  b: Dimension | null,
  warnings?: string[],
): Dimension | null {
  if (!a || !b) return null;
  if (sameDimension(a, b)) return a;
  if (isDimensionless(b)) return a;
  if (isDimensionless(a)) return b;
  if (warnings) {
    const msg = t("plot.equation.incompatibleUnits", {
      a: formatDimensionLabel(a),
      b: formatDimensionLabel(b),
    });
    if (!warnings.includes(msg)) warnings.push(msg);
  }
  return null;
}

const SI_SUFFIXES: Record<string, number> = {
  f: 1e-15,
  F: 1e-15,
  p: 1e-12,
  P: 1e-12,
  n: 1e-9,
  N: 1e-9,
  u: 1e-6,
  U: 1e-6,
  µ: 1e-6,
  μ: 1e-6,
  m: 1e-3,
  k: 1e3,
  K: 1e3,
  g: 1e9,
  G: 1e9,
  t: 1e12,
  T: 1e12,
};

type TokenType =
  | "number"
  | "ident"
  | "plus"
  | "minus"
  | "star"
  | "slash"
  | "caret"
  | "lparen"
  | "rparen"
  | "comma"
  | "colon"
  | "eof";

interface Token {
  type: TokenType;
  raw: string;
  start: number;
  end: number;
  value?: number;
}

class ParseError extends Error {
  constructor(message: string) {
    super(message);
  }
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isIdentStart(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_";
}

function isIdentChar(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

function isSuffixChar(ch: string): boolean {
  return isIdentStart(ch) || ch === "µ" || ch === "μ";
}

function parseSiMultiplier(suffix: string): number {
  if (suffix === "") return 1;
  if (suffix.toLowerCase() === "meg") return 1e6;
  if (suffix === "M") {
    throw new ParseError(t("plot.equation.ambiguousMega"));
  }
  const direct = suffix.length === 1 ? SI_SUFFIXES[suffix] : undefined;
  if (direct !== undefined) return direct;
  throw new ParseError(t("plot.equation.unknownSuffix", { suffix }));
}

function readNumberToken(
  source: string,
  start: number,
  allowDecimalComma = true,
): { token: Token; nextPos: number } {
  let i = start;
  let numericText = "";

  if (source[i] === ".") {
    numericText += ".";
    i++;
    while (i < source.length && isDigit(source[i]!)) {
      numericText += source[i]!;
      i++;
    }
  } else {
    while (i < source.length && isDigit(source[i]!)) {
      numericText += source[i]!;
      i++;
    }
    if (source[i] === ".") {
      numericText += ".";
      i++;
      while (i < source.length && isDigit(source[i]!)) {
        numericText += source[i]!;
        i++;
      }
    } else if (
      allowDecimalComma &&
      source[i] === "," &&
      i + 1 < source.length &&
      isDigit(source[i + 1]!)
    ) {
      // Accept French decimal comma outside multi-argument function calls (`min`, `max`, `idt`).
      numericText += ".";
      i++;
      while (i < source.length && isDigit(source[i]!)) {
        numericText += source[i]!;
        i++;
      }
    }
  }

  // Optional scientific exponent `(e|E)[+-]?\d+`.
  if (source[i] === "e" || source[i] === "E") {
    let expLookahead = i + 1;
    let expText = source[i]!;
    if (source[expLookahead] === "+" || source[expLookahead] === "-") {
      expText += source[expLookahead]!;
      expLookahead++;
    }
    let expDigits = "";
    while (expLookahead < source.length && isDigit(source[expLookahead]!)) {
      expDigits += source[expLookahead]!;
      expLookahead++;
    }
    if (expDigits.length > 0) {
      numericText += expText + expDigits;
      i = expLookahead;
    } else if (
      expLookahead === i + 1 &&
      (i + 1 >= source.length || !isSuffixChar(source[i + 1]!))
    ) {
      throw new ParseError(t("plot.equation.invalidNumber", { text: source.slice(start, i + 1) }));
    } else if (expLookahead > i + 1) {
      throw new ParseError(
        t("plot.equation.invalidNumber", { text: source.slice(start, expLookahead) }),
      );
    }
  }

  let suffix = "";
  while (i < source.length && isSuffixChar(source[i]!)) {
    suffix += source[i]!;
    i++;
  }

  const base = Number(numericText);
  if (!Number.isFinite(base)) {
    throw new ParseError(t("plot.equation.invalidNumber", { text: source.slice(start, i) }));
  }
  const multiplier = parseSiMultiplier(suffix);
  const value = base * multiplier;
  if (!Number.isFinite(value)) {
    throw new ParseError(t("plot.equation.numberOutOfRange", { text: source.slice(start, i) }));
  }

  return {
    token: { type: "number", raw: source.slice(start, i), start, end: i, value },
    nextPos: i,
  };
}

const MULTI_ARG_FUNCTIONS = new Set(["min", "max", "idt"]);

function tokenizeExpression(source: string): Token[] {
  const tokens: Token[] = [];
  const parenStack: ("multi_call" | "group")[] = [];
  let i = 0;

  while (i < source.length) {
    const ch = source[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if (isDigit(ch) || (ch === "." && i + 1 < source.length && isDigit(source[i + 1]!))) {
      const allowDecimalComma = parenStack[parenStack.length - 1] !== "multi_call";
      const { token, nextPos } = readNumberToken(source, i, allowDecimalComma);
      tokens.push(token);
      i = nextPos;
      continue;
    }
    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < source.length && isIdentChar(source[i]!)) {
        i++;
      }
      tokens.push({ type: "ident", raw: source.slice(start, i), start, end: i });
      continue;
    }

    const singleType: Record<string, TokenType> = {
      "+": "plus",
      "-": "minus",
      "*": "star",
      "/": "slash",
      "^": "caret",
      "(": "lparen",
      ")": "rparen",
      ",": "comma",
      ":": "colon",
    };
    const mapped = singleType[ch];
    if (mapped) {
      if (mapped === "lparen") {
        const prevTok = tokens[tokens.length - 1];
        if (
          prevTok?.type === "ident" &&
          (prevTok.raw.toLowerCase() === "v" || prevTok.raw.toLowerCase() === "i")
        ) {
          // Raw-scan `v(...)` / `i(...)` contents so net names like `3V3` are not tokenized as SI numbers.
          tokens.push({ type: "lparen", raw: "(", start: i, end: i + 1 });
          let j = i + 1;
          while (j < source.length && source[j] !== ")" && source[j] !== "(") {
            j++;
          }
          if (j >= source.length || source[j] === "(") {
            throw new ParseError(t("plot.equation.missingCloseParen"));
          }
          tokens.push({ type: "rparen", raw: ")", start: j, end: j + 1 });
          i = j + 1;
          continue;
        }
        parenStack.push(
          prevTok?.type === "ident" && MULTI_ARG_FUNCTIONS.has(prevTok.raw.toLowerCase())
            ? "multi_call"
            : "group",
        );
      } else if (mapped === "rparen") {
        parenStack.pop();
      }
      tokens.push({ type: mapped, raw: ch, start: i, end: i + 1 });
      i++;
      continue;
    }
    throw new ParseError(t("plot.equation.unexpectedChar", { char: ch }));
  }

  tokens.push({ type: "eof", raw: "", start: source.length, end: source.length });
  return tokens;
}

const MATH_FUNCTIONS = new Set([
  "abs",
  "sqrt",
  "sin",
  "cos",
  "tan",
  "log",
  "log10",
  "exp",
  "min",
  "max",
  "idt",
  "ddt",
]);

class ExpressionParser {
  private readonly source: string;
  private readonly tokens: Token[];
  private readonly ctx: ExpressionContext;
  private readonly exactTraces: Map<string, TraceSignal>;
  private readonly lowerTraces: Map<string, TraceSignal>;
  private pos = 0;

  constructor(source: string, ctx: ExpressionContext) {
    this.source = source;
    this.tokens = tokenizeExpression(source);
    this.ctx = ctx;
    this.exactTraces = new Map(ctx.traces.map((t) => [t.name, t]));
    this.lowerTraces = new Map(ctx.traces.map((t) => [t.name.toLowerCase(), t]));
  }

  parse(): ExprNode {
    if (this.peek().type === "eof") {
      throw new ParseError(t("plot.equation.empty"));
    }
    const expr = this.parseAddSub();
    if (this.peek().type !== "eof") {
      const tok = this.peek();
      if (tok.type === "rparen") {
        throw new ParseError(t("plot.equation.unexpectedCloseParen"));
      }
      if (tok.type === "comma") {
        throw new ParseError(t("plot.equation.unexpectedComma"));
      }
      throw new ParseError(t("plot.equation.unexpectedToken", { token: tok.raw }));
    }
    return expr;
  }

  private peek(): Token {
    return this.tokens[this.pos] ?? this.tokens[this.tokens.length - 1]!;
  }

  private consume(): Token {
    const tok = this.peek();
    if (tok.type !== "eof") this.pos++;
    return tok;
  }

  private parseAddSub(): ExprNode {
    let left = this.parseMulDiv();
    while (this.peek().type === "plus" || this.peek().type === "minus") {
      const op = this.consume().type === "plus" ? "+" : "-";
      const right = this.parseMulDiv();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseMulDiv(): ExprNode {
    let left = this.parseUnary();
    while (this.peek().type === "star" || this.peek().type === "slash") {
      const op = this.consume().type === "star" ? "*" : "/";
      const right = this.parseUnary();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    if (this.peek().type === "plus" || this.peek().type === "minus") {
      const op = this.consume().type === "plus" ? "+" : "-";
      const operand = this.parseUnary();
      return { kind: "unary", op, operand };
    }
    return this.parsePower();
  }

  private parsePower(): ExprNode {
    const base = this.parsePrimary();
    if (this.peek().type === "caret") {
      this.consume();
      const exponent = this.parseUnary();
      return { kind: "binary", op: "^", left: base, right: exponent };
    }
    return base;
  }

  private resolveSignal(prefix: "v" | "i", target: string): ExprNode {
    const candidate = `${prefix}(${target})`;
    const exact = this.exactTraces.get(candidate) ?? this.lowerTraces.get(candidate.toLowerCase());
    if (exact) {
      return { kind: "signal", rawCall: candidate, traceName: exact.name };
    }
    if (prefix === "v" && target === "0") {
      return { kind: "ground" };
    }
    throw new ParseError(t("plot.equation.unknownSignal", { name: candidate }));
  }

  private parseSignalCall(prefix: "v" | "i", lparen: Token): ExprNode {
    // Scan raw source between '(' and ')' so pin names like `i(Q1:C)` or `i(U1:+)` parse intact.
    let i = lparen.end;
    let closeIdx = -1;
    while (i < this.source.length) {
      const ch = this.source[i]!;
      if (ch === "(") {
        throw new ParseError(t("plot.equation.missingCloseParen"));
      }
      if (ch === ")") {
        closeIdx = i;
        break;
      }
      i++;
    }
    if (closeIdx === -1) {
      throw new ParseError(t("plot.equation.missingCloseParen"));
    }

    const inner = this.source.slice(lparen.end, closeIdx);
    const parts = inner.split(",").map((p) => p.trim());
    if (parts.length === 1 && parts[0] === "") {
      throw new ParseError(
        prefix === "v" ? t("plot.equation.vNeedsNode") : t("plot.equation.iNeedsComponent"),
      );
    }
    if (prefix === "i" && parts.length !== 1) {
      throw new ParseError(t("plot.equation.iOneArg"));
    }
    if (prefix === "v" && parts.length > 2) {
      throw new ParseError(t("plot.equation.vOneOrTwoArgs"));
    }
    for (const part of parts) {
      if (!part || /\s/.test(part)) {
        throw new ParseError(
          t("plot.equation.invalidSignalName", { call: `${prefix}(${inner.trim()})` }),
        );
      }
    }

    // Advance the token cursor past the closing ')'.
    while (this.peek().type !== "eof" && this.peek().start <= closeIdx) {
      this.consume();
    }

    if (parts.length === 2) {
      const first = this.resolveSignal("v", parts[0]!);
      const second = this.resolveSignal("v", parts[1]!);
      return {
        kind: "binary",
        op: "-",
        left: first,
        right: second,
      };
    }

    return this.resolveSignal(prefix, parts[0]!);
  }

  private parsePrimary(): ExprNode {
    const tok = this.peek();

    if (tok.type === "number") {
      this.consume();
      return { kind: "number", value: tok.value!, raw: tok.raw };
    }

    if (tok.type === "lparen") {
      this.consume();
      if (this.peek().type === "rparen") {
        throw new ParseError(t("plot.equation.emptyParens"));
      }
      const expr = this.parseAddSub();
      if (this.peek().type !== "rparen") {
        throw new ParseError(t("plot.equation.missingCloseParen"));
      }
      this.consume();
      return expr;
    }

    if (tok.type === "ident") {
      this.consume();
      const lower = tok.raw.toLowerCase();

      if (this.peek().type === "lparen") {
        const lparen = this.consume();
        if (lower === "v" || lower === "i") {
          return this.parseSignalCall(lower, lparen);
        }
        if (!MATH_FUNCTIONS.has(lower)) {
          throw new ParseError(t("plot.equation.unknownFunction", { name: tok.raw }));
        }
        if (lower === "idt" || lower === "ddt") {
          assertTimeAnalysisForCalculus(lower, this.ctx);
        }
        const args: ExprNode[] = [];
        if (this.peek().type !== "rparen") {
          args.push(this.parseAddSub());
          while (this.peek().type === "comma") {
            this.consume();
            args.push(this.parseAddSub());
          }
        }
        if (this.peek().type !== "rparen") {
          throw new ParseError(t("plot.equation.missingCloseParen"));
        }
        this.consume();
        validateFunctionArity(lower, args.length);
        return { kind: "call", callee: lower, args };
      }

      if (lower === "pi") {
        return { kind: "constant", name: "pi", value: Math.PI };
      }
      if (lower === "e") {
        return { kind: "constant", name: "e", value: Math.E };
      }
      if (lower === this.ctx.axisName.toLowerCase()) {
        return { kind: "axis", name: this.ctx.axisName };
      }
      if (lower === "time" || lower === "frequency") {
        throw new ParseError(t("plot.equation.axisUnavailable", { name: lower }));
      }

      const direct = this.exactTraces.get(tok.raw) ?? this.lowerTraces.get(lower);
      if (direct) {
        return { kind: "signal", rawCall: tok.raw, traceName: direct.name };
      }
      if (MATH_FUNCTIONS.has(lower)) {
        throw new ParseError(t("plot.equation.functionNeedsParens", { name: lower }));
      }
      throw new ParseError(t("plot.equation.unknownIdentifier", { name: tok.raw }));
    }

    if (tok.type === "eof") {
      throw new ParseError(t("plot.equation.incomplete"));
    }
    throw new ParseError(t("plot.equation.invalidNear", { token: tok.raw }));
  }
}

function validateFunctionArity(fn: string, count: number): void {
  if (fn === "min" || fn === "max") {
    if (count < 2) {
      throw new ParseError(t("plot.equation.atLeastTwoArgs", { name: fn }));
    }
    return;
  }
  if (fn === "idt") {
    if (count < 1 || count > 2) {
      throw new ParseError(t("plot.equation.idtOneOrTwoArgs"));
    }
    return;
  }
  if (count !== 1) {
    throw new ParseError(t("plot.equation.oneArg", { name: fn }));
  }
}

/** Return true when the simulation axis represents transient time (`time` in seconds `s`). */
export function isTimeAxisContext(axisName: string, axisUnit: string): boolean {
  return axisName.toLowerCase() === "time" && axisUnit.toLowerCase() === "s";
}

function assertTimeAnalysisForCalculus(fn: "idt" | "ddt", ctx: ExpressionContext): void {
  if (!isTimeAxisContext(ctx.axisName, ctx.axisUnit)) {
    throw new ParseError(t("plot.equation.tranOnly", { name: fn }));
  }
  if (ctx.axisValues.length < 2) {
    throw new ParseError(t("plot.equation.minTwoPoints", { name: fn }));
  }
}

function isConstantExpr(node: ExprNode): boolean {
  switch (node.kind) {
    case "number":
    case "constant":
      return true;
    case "axis":
    case "signal":
    case "ground":
      return false;
    case "unary":
      return isConstantExpr(node.operand);
    case "binary":
      return isConstantExpr(node.left) && isConstantExpr(node.right);
    case "call":
      return node.callee !== "idt" && node.callee !== "ddt" && node.args.every(isConstantExpr);
  }
}

function dxTolerance(a: number, b: number): number {
  return Math.max(Math.abs(a), Math.abs(b)) * 1e-12 + 1e-30;
}

/**
 * Cumulative trapezoidal integral over a potentially non-uniform time axis, starting from `ic`.
 * Missing (`null` or non-finite) samples stay `null` in the output, and each gap is bridged
 * linearly by a single trapezoid between the last valid point and the next valid point (unlike
 * `ddt()`, which computes local differences at each valid point without accumulating across gaps).
 */
function computeTrapezoidalIntegral(
  axisValues: readonly number[],
  yValues: readonly (number | null)[],
  ic: number,
): (number | null)[] {
  const n = axisValues.length;
  const values: (number | null)[] = new Array(n);
  let acc = ic;
  let prevValidIdx = -1;

  for (let i = 0; i < n; i++) {
    const ti = axisValues[i];
    const yi = yValues[i] ?? null;
    if (ti === undefined || !Number.isFinite(ti) || yi === null || !Number.isFinite(yi)) {
      values[i] = null;
      continue;
    }
    if (prevValidIdx === -1) {
      values[i] = acc;
      prevValidIdx = i;
      continue;
    }
    const dt = ti - axisValues[prevValidIdx]!;
    const yPrev = yValues[prevValidIdx]!;
    const area = 0.5 * (yPrev + yi) * dt;
    const nextAcc = acc + area;
    if (Number.isFinite(area) && Number.isFinite(nextAcc)) {
      acc = nextAcc;
      values[i] = acc;
    } else {
      values[i] = null;
    }
    prevValidIdx = i;
  }

  return values;
}

/**
 * Numerical time derivative adapted to non-uniform steps: 3-point Lagrange weighted difference
 * in the interior (exact for quadratic polynomials) and one-sided differences at endpoints.
 * Skips zero or sub-epsilon intervals so it never emits `NaN` or `Infinity`.
 */
function computeNonUniformDerivative(
  axisValues: readonly number[],
  yValues: readonly (number | null)[],
): (number | null)[] {
  const n = axisValues.length;
  const values: (number | null)[] = new Array(n);

  for (let i = 0; i < n; i++) {
    const ti = axisValues[i];
    const yi = yValues[i] ?? null;
    if (ti === undefined || !Number.isFinite(ti) || yi === null || !Number.isFinite(yi)) {
      values[i] = null;
      continue;
    }

    let prev = i - 1;
    while (prev >= 0) {
      const tp = axisValues[prev];
      const yp = yValues[prev] ?? null;
      if (
        tp !== undefined &&
        Number.isFinite(tp) &&
        yp !== null &&
        Number.isFinite(yp) &&
        Math.abs(ti - tp) > dxTolerance(ti, tp)
      ) {
        break;
      }
      prev--;
    }

    let next = i + 1;
    while (next < n) {
      const tn = axisValues[next];
      const yn = yValues[next] ?? null;
      if (
        tn !== undefined &&
        Number.isFinite(tn) &&
        yn !== null &&
        Number.isFinite(yn) &&
        Math.abs(tn - ti) > dxTolerance(tn, ti)
      ) {
        break;
      }
      next++;
    }

    let deriv: number;
    if (prev >= 0 && next < n) {
      const h1 = ti - axisValues[prev]!;
      const h2 = axisValues[next]! - ti;
      const s1 = (yi - yValues[prev]!) / h1;
      const s2 = (yValues[next]! - yi) / h2;
      const sumH = h1 + h2;
      deriv = Math.abs(sumH) > dxTolerance(h1, h2) ? (h2 * s1 + h1 * s2) / sumH : 0.5 * (s1 + s2);
    } else if (next < n) {
      deriv = (yValues[next]! - yi) / (axisValues[next]! - ti);
    } else if (prev >= 0) {
      deriv = (yi - yValues[prev]!) / (ti - axisValues[prev]!);
    } else {
      deriv = NaN;
    }

    values[i] = Number.isFinite(deriv) ? deriv : null;
  }

  return values;
}

interface VectorResult {
  values: (number | null)[];
  dim: Dimension | null;
  constantExponent?: number;
}

function evaluateNode(
  node: ExprNode,
  ctx: ExpressionContext,
  traceMap: ReadonlyMap<string, TraceSignal>,
  warnings: string[],
): VectorResult {
  const n = ctx.axisValues.length;

  switch (node.kind) {
    case "number":
      return {
        values: new Array<number>(n).fill(node.value),
        dim: DIM_NONE,
        constantExponent: node.value,
      };
    case "constant":
      return {
        values: new Array<number>(n).fill(node.value),
        dim: DIM_NONE,
        constantExponent: node.value,
      };
    case "axis":
      return {
        values: ctx.axisValues.slice(),
        dim: dimensionForUnit(ctx.axisUnit),
      };
    case "ground":
      return {
        values: new Array<number>(n).fill(0),
        dim: dimensionForUnit("V"),
      };
    case "signal": {
      const trace = traceMap.get(node.traceName);
      if (!trace) {
        throw new ParseError(t("plot.equation.unknownSignal", { name: node.rawCall }));
      }
      const values: (number | null)[] = new Array(n);
      for (let i = 0; i < n; i++) {
        const val = trace.values[i];
        values[i] = typeof val === "number" && Number.isFinite(val) ? val : null;
      }
      return {
        values,
        dim: dimensionForUnit(trace.unit),
      };
    }
    case "unary": {
      const sub = evaluateNode(node.operand, ctx, traceMap, warnings);
      if (node.op === "+") return sub;
      const values = sub.values.map((v) => (v === null ? null : v === 0 ? 0 : -v));
      const constantExponent =
        sub.constantExponent !== undefined ? -sub.constantExponent : undefined;
      return { values, dim: sub.dim, constantExponent };
    }
    case "binary": {
      const left = evaluateNode(node.left, ctx, traceMap, warnings);
      const right = evaluateNode(node.right, ctx, traceMap, warnings);
      const values: (number | null)[] = new Array(n);
      for (let i = 0; i < n; i++) {
        const a = left.values[i] ?? null;
        const b = right.values[i] ?? null;
        if (a === null || b === null) {
          values[i] = null;
          continue;
        }
        let res: number;
        switch (node.op) {
          case "+":
            res = a + b;
            break;
          case "-":
            res = a - b;
            break;
          case "*":
            res = a * b;
            break;
          case "/":
            res = b === 0 ? NaN : a / b;
            break;
          case "^":
            res = a ** b;
            break;
        }
        values[i] = Number.isFinite(res) ? res : null;
      }

      let dim: Dimension | null = null;
      if (node.op === "+" || node.op === "-") {
        dim = combineAdditiveDimension(left.dim, right.dim, warnings);
      } else if (node.op === "*") {
        dim =
          left.dim && right.dim
            ? {
                v: left.dim.v + right.dim.v,
                a: left.dim.a + right.dim.a,
                s: left.dim.s + right.dim.s,
              }
            : null;
      } else if (node.op === "/") {
        dim =
          left.dim && right.dim
            ? {
                v: left.dim.v - right.dim.v,
                a: left.dim.a - right.dim.a,
                s: left.dim.s - right.dim.s,
              }
            : null;
      } else if (node.op === "^") {
        if (left.dim && right.dim && isDimensionless(right.dim)) {
          if (isDimensionless(left.dim)) {
            dim = DIM_NONE;
          } else if (
            right.constantExponent !== undefined &&
            Number.isInteger(right.constantExponent)
          ) {
            const p = right.constantExponent;
            dim = {
              v: left.dim.v * p,
              a: left.dim.a * p,
              s: left.dim.s * p,
            };
          }
        }
      }
      return { values, dim };
    }
    case "call": {
      if (node.callee === "idt") {
        assertTimeAnalysisForCalculus("idt", ctx);
        const arg = evaluateNode(node.args[0]!, ctx, traceMap, warnings);
        let ic = 0;
        let icDim: Dimension | null = DIM_NONE;
        if (node.args.length === 2) {
          const icNode = node.args[1]!;
          if (!isConstantExpr(icNode)) {
            throw new ParseError(t("plot.equation.idtIcConstant"));
          }
          const icRes = evaluateNode(icNode, ctx, traceMap, warnings);
          const icVal = icRes.values[0];
          if (icVal === null || icVal === undefined || !Number.isFinite(icVal)) {
            throw new ParseError(t("plot.equation.idtIcFinite"));
          }
          ic = icVal;
          icDim = icRes.dim;
        }
        const values = computeTrapezoidalIntegral(ctx.axisValues, arg.values, ic);
        const integralDim = arg.dim ? { v: arg.dim.v, a: arg.dim.a, s: arg.dim.s + 1 } : null;
        const dim =
          node.args.length === 2
            ? combineAdditiveDimension(integralDim, icDim, warnings)
            : integralDim;
        return { values, dim };
      }

      if (node.callee === "ddt") {
        assertTimeAnalysisForCalculus("ddt", ctx);
        const arg = evaluateNode(node.args[0]!, ctx, traceMap, warnings);
        const values = computeNonUniformDerivative(ctx.axisValues, arg.values);
        const dim = arg.dim ? { v: arg.dim.v, a: arg.dim.a, s: arg.dim.s - 1 } : null;
        return { values, dim };
      }

      const argResults = node.args.map((arg) => evaluateNode(arg, ctx, traceMap, warnings));
      const values: (number | null)[] = new Array(n);

      if (node.callee === "min" || node.callee === "max") {
        const fn = node.callee === "min" ? Math.min : Math.max;
        for (let i = 0; i < n; i++) {
          let valid = true;
          const vals: number[] = [];
          for (const argRes of argResults) {
            const v = argRes.values[i] ?? null;
            if (v === null) {
              valid = false;
              break;
            }
            vals.push(v);
          }
          if (!valid) {
            values[i] = null;
          } else {
            const res = fn(...vals);
            values[i] = Number.isFinite(res) ? res : null;
          }
        }
        let dim = argResults[0]?.dim ?? null;
        for (let j = 1; j < argResults.length; j++) {
          dim = combineAdditiveDimension(dim, argResults[j]?.dim ?? null, warnings);
        }
        return { values, dim };
      }

      const arg = argResults[0]!;
      let dim: Dimension | null = DIM_NONE;
      const scalarFn = getUnaryMathFn(node.callee);
      for (let i = 0; i < n; i++) {
        const x = arg.values[i] ?? null;
        if (x === null) {
          values[i] = null;
          continue;
        }
        const res = scalarFn(x);
        values[i] = Number.isFinite(res) ? res : null;
      }

      if (node.callee === "abs") {
        dim = arg.dim;
      } else if (node.callee === "sqrt") {
        if (arg.dim && arg.dim.v % 2 === 0 && arg.dim.a % 2 === 0 && arg.dim.s % 2 === 0) {
          dim = {
            v: arg.dim.v / 2,
            a: arg.dim.a / 2,
            s: arg.dim.s / 2,
          };
        } else {
          dim = null;
        }
      }

      return { values, dim };
    }
  }
}

function getUnaryMathFn(name: string): (x: number) => number {
  switch (name) {
    case "abs":
      return Math.abs;
    case "sqrt":
      return (x) => (x < 0 ? NaN : Math.sqrt(x));
    case "sin":
      return Math.sin;
    case "cos":
      return Math.cos;
    case "tan":
      return Math.tan;
    case "log":
      return (x) => (x <= 0 ? NaN : Math.log(x));
    case "log10":
      return (x) => (x <= 0 ? NaN : Math.log10(x));
    case "exp":
      return Math.exp;
    default:
      throw new ParseError(t("plot.equation.unknownFunction", { name }));
  }
}

/**
 * Parse and evaluate a trace equation against `ctx` without using `eval()` or `new Function()`.
 * Returns evaluated points (converting non-finite values to `null`) and the inferred SI unit.
 */
export function evaluateTraceExpression(
  expression: string,
  ctx: ExpressionContext,
): ExpressionParseResult {
  try {
    const parser = new ExpressionParser(expression, ctx);
    const ast = parser.parse();
    const traceMap = new Map(ctx.traces.map((t) => [t.name, t]));
    const warnings: string[] = [];
    const evaluated = evaluateNode(ast, ctx, traceMap, warnings);
    return {
      ok: true,
      value: {
        ast,
        unit: unitForDimension(evaluated.dim),
        values: evaluated.values,
        ...(warnings.length > 0 ? { warnings } : {}),
      },
    };
  } catch (err) {
    if (err instanceof ParseError) {
      return { ok: false, error: err.message };
    }
    return { ok: false, error: t("plot.equation.evalError") };
  }
}

export interface TraceCompletionItem {
  insertText: string;
  label: string;
  category: "signal" | "axis" | "function" | "constant";
  badge: string;
  /** Message key of the description, translated at render time. */
  description?: MessageKey;
  replaceStart: number;
  replaceEnd: number;
  cursorOffset: number;
}

const FUNCTION_COMPLETIONS: ReadonlyArray<{
  label: string;
  insertText: string;
  description: MessageKey;
  tranOnly?: boolean;
}> = [
  {
    label: "idt(x[, ic])",
    insertText: "idt(",
    description: "plot.equation.suggest.idt",
    tranOnly: true,
  },
  {
    label: "ddt(x)",
    insertText: "ddt(",
    description: "plot.equation.suggest.ddt",
    tranOnly: true,
  },
  { label: "abs(x)", insertText: "abs(", description: "plot.equation.suggest.abs" },
  { label: "sqrt(x)", insertText: "sqrt(", description: "plot.equation.suggest.sqrt" },
  { label: "sin(x)", insertText: "sin(", description: "plot.equation.suggest.sin" },
  { label: "cos(x)", insertText: "cos(", description: "plot.equation.suggest.cos" },
  { label: "tan(x)", insertText: "tan(", description: "plot.equation.suggest.tan" },
  { label: "log(x)", insertText: "log(", description: "plot.equation.suggest.log" },
  { label: "log10(x)", insertText: "log10(", description: "plot.equation.suggest.log10" },
  { label: "exp(x)", insertText: "exp(", description: "plot.equation.suggest.exp" },
  { label: "min(a, b)", insertText: "min(", description: "plot.equation.suggest.min" },
  { label: "max(a, b)", insertText: "max(", description: "plot.equation.suggest.max" },
];

const CONSTANT_COMPLETIONS: ReadonlyArray<{
  label: string;
  insertText: string;
  description: MessageKey;
}> = [
  { label: "pi", insertText: "pi", description: "plot.equation.suggest.pi" },
  { label: "e", insertText: "e", description: "plot.equation.suggest.e" },
];

function extractCompletionQuery(
  input: string,
  cursor: number,
): { query: string; replaceStart: number; replaceEnd: number } | null {
  const before = input.slice(0, cursor);

  // 1. Inside an unclosed signal reference like `v(`, `v(o`, `i(Q1:C`.
  const sigMatch = /([vViI]\([^(),\s]*)$/.exec(before);
  if (sigMatch) {
    const start = sigMatch.index;
    const token = sigMatch[1]!;
    let replaceEnd = cursor;
    // Consume an immediately following ')' only if parens are currently balanced (editing `v(o)`).
    if (input[cursor] === ")") {
      let openCount = 0;
      let closeCount = 0;
      for (const ch of input) {
        if (ch === "(") openCount++;
        else if (ch === ")") closeCount++;
      }
      if (openCount <= closeCount) {
        replaceEnd = cursor + 1;
      }
    }
    return { query: token.toLowerCase(), replaceStart: start, replaceEnd };
  }

  // 2. Identifier prefix not glued to a number literal (e.g. skip `10k`).
  const identMatch = /([A-Za-z_][A-Za-z0-9_]*)$/.exec(before);
  if (identMatch) {
    const start = identMatch.index;
    const prev = start > 0 ? before[start - 1]! : "";
    if ((prev >= "0" && prev <= "9") || prev === "." || prev === ",") {
      return null;
    }
    return { query: identMatch[1]!.toLowerCase(), replaceStart: start, replaceEnd: cursor };
  }

  // 3. Position expecting an operand (empty input or after operator / '(' / ',').
  const trimmed = before.trimEnd();
  if (
    trimmed === "" ||
    trimmed.endsWith("(") ||
    trimmed.endsWith("+") ||
    trimmed.endsWith("-") ||
    trimmed.endsWith("*") ||
    trimmed.endsWith("/") ||
    trimmed.endsWith("^") ||
    trimmed.endsWith(",")
  ) {
    return { query: "", replaceStart: cursor, replaceEnd: cursor };
  }

  return null;
}

/**
 * Suggest matching signals (`v(...)`, `i(...)`), axis variable, and math functions/constants
 * for the token at `cursorPos`, ready to replace `[replaceStart, replaceEnd)`.
 */
export function suggestTraceCompletions(
  input: string,
  cursorPos: number,
  traces: readonly Pick<TraceSignal, "name" | "kind" | "unit">[],
  axisName = "time",
  axisUnit = axisName.toLowerCase() === "time" ? "s" : "",
): TraceCompletionItem[] {
  const cursor = Math.min(Math.max(0, cursorPos), input.length);
  const extracted = extractCompletionQuery(input, cursor);
  if (!extracted) return [];

  const { query, replaceStart, replaceEnd } = extracted;

  type Candidate = Omit<TraceCompletionItem, "replaceStart" | "replaceEnd" | "cursorOffset"> & {
    matchName: string;
    order: number;
  };

  const candidates: Candidate[] = [];
  let order = 0;

  for (const trace of traces) {
    candidates.push({
      insertText: trace.name,
      label: trace.name,
      matchName: trace.name.toLowerCase(),
      category: "signal",
      badge: trace.unit,
      description:
        trace.kind === "voltage"
          ? "plot.equation.suggest.voltage"
          : "plot.equation.suggest.current",
      order: order++,
    });
  }

  const isTimeAxis = isTimeAxisContext(axisName, axisUnit);

  if (axisName) {
    const axisBadge =
      axisUnit ||
      (axisName === "time" ? "s" : axisName === "frequency" ? "Hz" : t("plot.equation.axisBadge"));
    candidates.push({
      insertText: axisName,
      label: axisName,
      matchName: axisName.toLowerCase(),
      category: "axis",
      badge: axisBadge,
      description: isTimeAxis
        ? "plot.equation.suggest.time"
        : axisName === "frequency"
          ? "plot.equation.suggest.frequency"
          : "plot.equation.suggest.sweep",
      order: order++,
    });
  }

  for (const fn of FUNCTION_COMPLETIONS) {
    if (fn.tranOnly && !isTimeAxis) continue;
    candidates.push({
      insertText: fn.insertText,
      label: fn.label,
      matchName: fn.label.toLowerCase(),
      category: "function",
      badge: "fn",
      description: fn.description,
      order: order++,
    });
  }

  for (const c of CONSTANT_COMPLETIONS) {
    candidates.push({
      insertText: c.insertText,
      label: c.label,
      matchName: c.label.toLowerCase(),
      category: "constant",
      badge: "const",
      description: c.description,
      order: order++,
    });
  }

  const matched =
    query === ""
      ? candidates.map((c) => ({ item: c, rank: 0 }))
      : candidates.flatMap((c) => {
          if (c.matchName.startsWith(query)) return [{ item: c, rank: 0 }];
          if (c.matchName.includes(query)) return [{ item: c, rank: 1 }];
          return [];
        });

  matched.sort((a, b) => a.rank - b.rank || a.item.order - b.item.order);

  return matched.map(({ item }) => ({
    insertText: item.insertText,
    label: item.label,
    category: item.category,
    badge: item.badge,
    description: item.description,
    replaceStart,
    replaceEnd,
    cursorOffset: replaceStart + item.insertText.length,
  }));
}

/** Apply a completion item to `input`, returning the updated text and cursor position. */
export function applyTraceCompletion(
  input: string,
  item: TraceCompletionItem,
): { text: string; cursorPos: number } {
  const text = input.slice(0, item.replaceStart) + item.insertText + input.slice(item.replaceEnd);
  return { text, cursorPos: item.cursorOffset };
}
