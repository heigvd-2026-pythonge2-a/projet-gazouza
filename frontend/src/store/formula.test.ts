import { describe, expect, it } from "vitest";

import { MAX_FORMULA_DEPTH, isImpossible, readFormula, scaledNumber } from "./formula";

const VALUES = new Map([
  ["a", 5],
  ["b", -2],
]);
const valueOf = (formula: string, many?: boolean) => {
  const result = readFormula(formula, VALUES, many);
  if ("error" in result) throw new Error(result.error);
  return result.value;
};

// The same formulas as `backend/tests/test_formula.py`, compared there with ngspice.
const FORMULAS: [string, number][] = [
  ["1 + 2*3", 7],
  ["7-3-2", 2],
  ["10/4*2", 5],
  ["-a^2", -25],
  ["2^3^2", 64],
  ["(-2)^3", 8],
  ["pow(-2, 3)", -8],
  ["2.5meg", 2.5e6],
  ["2*(a + 1)", 12],
  ["nint(2.5) + int(-2.7)", 0],
  ["!a + 1", 1],
  ["!-a", 0],
  ["a > 3 && b > 0 || a == 5", 1],
  ["2 < 1 != 2", 1],
  ["a > 3 ? 1 : 2", 1],
  ["1 ? 2 : 1/0", 2],
  ["2*-a^2", -50],
  ["2 / -a*3", -1.2],
  ["2*-sqrt(4)", -4],
  ["2*+a", 10],
  ["2^-1", 0.5],
  ["1 ? -a : 0", -5],
  ["1 ? 0 ? 4 : 5 : 6", 5],
  ["0 ? 1 : 0 ? 4 : 5", 5],
  ["max(1, 2, 0)", 2],
  ["min(3, 1, 2)", 1],
  ["1mil", 25.4e-6],
];

describe("readFormula", () => {
  it.each(FORMULAS)("computes %s as ngspice", (formula, value) => {
    expect(valueOf(formula)).toBeCloseTo(value, 12);
  });

  it("knows every function", () => {
    const formulas: [string, number][] = [
      ["abs(b) + ceil(1.2) + floor(1.8) + sgn(b)", 4],
      ["exp(0) + ln(1) + log(1) + log10(100)", 3],
      ["sin(0) + cos(0) + tan(0) + asin(0) + acos(1) + atan(0)", 1],
      ["sinh(0) + cosh(0) + tanh(0) + asinh(0) + acosh(1) + atanh(0)", 1],
      ["nint(3.5) + nint(-2.5) + nint(2.4)", 4],
      ["pwr(b, 3)", 8],
      ["u(a) + u(b) + u2(0.5) + u2(3) + uramp(a) + uramp(b)", 7.5],
      ["A*1K + 1e3", 6000],
    ];
    for (const [formula, value] of formulas) {
      expect(valueOf(formula), formula).toBeCloseTo(value, 12);
    }
  });

  it.each([
    "1/0",
    "-1/0",
    "0/0",
    "sqrt(-1)",
    "ln(0)",
    "log10(-1)",
    "exp(1000)",
    "0^-1",
    "pow(0, -1)",
    "pow(-2, 0.5)",
    "atanh(1)",
    "asin(2)",
    "1e999",
    "0*(1/0)",
    "int(1/0)",
    "max(1, sqrt(-1))",
    "sqrt(-1)^0",
    "v(in)/0",
    "v(in) > 0 ? 1/0 : ln(0)",
    "(1/0 - 1/0) ? 1 : 2",
  ])("finds no result for %s", (formula) => {
    expect(isImpossible(valueOf(formula))).toBe(true);
  });

  it("does not know what depends on the simulation or on an unknown name", () => {
    for (const formula of ["2*v(in)", "v(in) > 0 ? 1 : 1/0", "time", "sqrt(zz)", "-i(V1)", "!zz"]) {
      expect(valueOf(formula), formula).toBeNull();
    }
  });

  it("limits the depth, not the length", () => {
    const nested = (n: number) => "(".repeat(n) + "1" + ")".repeat(n);
    expect(readFormula(nested(MAX_FORMULA_DEPTH - 1))).toEqual({ value: 1 });
    expect(readFormula(nested(MAX_FORMULA_DEPTH))).toEqual({
      error: expect.stringMatching(/trop de parenthèses/),
    });
    expect(readFormula(Array(5000).fill("1").join("+"))).toEqual({ value: 5000 });
  });

  it("takes two values only for max() in a B source", () => {
    expect(valueOf("max(1, 2)", false)).toBe(2);
    expect(readFormula("max(1, 2, 3)", VALUES, false)).toEqual({
      error: "max() attend 2 valeur(s) entre ses parenthèses, pas 3.",
    });
  });
});

describe("scaledNumber", () => {
  it("puts the suffix in the exponent, without rounding", () => {
    expect(scaledNumber("10", "u")).toBe(1e-5);
    expect(scaledNumber("1.5e3", "MEG")).toBe(1.5e9);
    expect(scaledNumber("-.5", "")).toBe(-0.5);
  });
});
