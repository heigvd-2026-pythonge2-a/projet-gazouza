import { describe, expect, it } from "vitest";

import rcTranResult from "../../../shared/fixtures/rc_tran/result.json";
import { t } from "../i18n";
import {
  applyTraceCompletion,
  evaluateTraceExpression,
  isTimeAxisContext,
  suggestTraceCompletions,
  type ExpressionContext,
  type TraceSignal,
} from "./traceExpressions";

const SAMPLE_TRACES: TraceSignal[] = [
  { name: "v(in)", kind: "voltage", unit: "V", values: [0, 5, 10] },
  { name: "v(out)", kind: "voltage", unit: "V", values: [0, 2, 4] },
  { name: "i(R1)", kind: "current", unit: "A", values: [0, 0.002, 0.004] },
  { name: "i(Q1:C)", kind: "current", unit: "A", values: [0.001, 0.003, 0.005] },
  { name: "i(U1:+)", kind: "current", unit: "A", values: [0, -0.001, -0.002] },
];

const TRAN_CTX: ExpressionContext = {
  axisName: "time",
  axisUnit: "s",
  axisValues: [0, 0.001, 0.002],
  traces: SAMPLE_TRACES,
};

const SIGNED_SUPPLY_TRACES: TraceSignal[] = [
  { name: "v(v+)", kind: "voltage", unit: "V", values: [15, 15, 15] },
  { name: "v(v-)", kind: "voltage", unit: "V", values: [-15, -15, -15] },
  { name: "v(v_p)", kind: "voltage", unit: "V", values: [5, 5, 5] },
  { name: "v(+15)", kind: "voltage", unit: "V", values: [15, 14.9, 14.8] },
  { name: "v(-15)", kind: "voltage", unit: "V", values: [-15, -14.9, -14.8] },
];

describe("evaluateTraceExpression", () => {
  it("evaluates signal arithmetic and infers units", () => {
    const diff = evaluateTraceExpression("v(in) - v(out)", TRAN_CTX);
    expect(diff.ok).toBe(true);
    if (!diff.ok) return;
    expect(diff.value.unit).toBe("V");
    expect(diff.value.values).toEqual([0, 3, 6]);

    const power = evaluateTraceExpression("v(out) * i(R1)", TRAN_CTX);
    expect(power.ok).toBe(true);
    if (!power.ok) return;
    expect(power.value.unit).toBe("W");
    expect(power.value.values[1]).toBeCloseTo(0.004, 9);
    expect(power.value.values[2]).toBeCloseTo(0.016, 9);

    const ratio = evaluateTraceExpression("v(out) / v(in)", TRAN_CTX);
    expect(ratio.ok).toBe(true);
    if (!ratio.ok) return;
    expect(ratio.value.unit).toBe("");
    // 0 / 0 becomes null without crashing
    expect(ratio.value.values[0]).toBeNull();
    expect(ratio.value.values[1]).toBeCloseTo(0.4, 9);
    expect(ratio.value.values[2]).toBeCloseTo(0.4, 9);

    const resistance = evaluateTraceExpression("v(out) / i(R1)", TRAN_CTX);
    expect(resistance.ok).toBe(true);
    if (!resistance.ok) return;
    expect(resistance.value.unit).toBe("Ω");
    expect(resistance.value.values[0]).toBeNull();
    expect(resistance.value.values[1]).toBeCloseTo(1000, 9);

    const invTime = evaluateTraceExpression("1 / time", TRAN_CTX);
    expect(invTime.ok).toBe(true);
    if (!invTime.ok) return;
    expect(invTime.value.unit).toBe("Hz");
    expect(invTime.value.values[0]).toBeNull();
    expect(invTime.value.values[1]).toBeCloseTo(1000, 9);
    expect(invTime.value.values[2]).toBeCloseTo(500, 9);
  });

  it("handles operator precedence, unary signs, parentheses, and right-associative power", () => {
    const prec = evaluateTraceExpression("1 + 2 * 3 - 4 / 2", TRAN_CTX);
    expect(prec.ok).toBe(true);
    if (prec.ok) expect(prec.value.values).toEqual([5, 5, 5]);

    const powerRight = evaluateTraceExpression("2 ^ 3 ^ 2", TRAN_CTX);
    expect(powerRight.ok).toBe(true);
    if (powerRight.ok) expect(powerRight.value.values).toEqual([512, 512, 512]);

    const negPower = evaluateTraceExpression("-2^2 + (-2)^2 + 2^-1", TRAN_CTX);
    expect(negPower.ok).toBe(true);
    if (negPower.ok) expect(negPower.value.values).toEqual([0.5, 0.5, 0.5]);

    const unarySig = evaluateTraceExpression("-v(out) + +v(in)", TRAN_CTX);
    expect(unarySig.ok).toBe(true);
    if (unarySig.ok) {
      expect(unarySig.value.unit).toBe("V");
      expect(unarySig.value.values).toEqual([0, 3, 6]);
    }
  });

  it("parses dot/comma decimals, scientific notation, and SPICE/SI suffixes (m milli, Meg mega, uppercase P/N/U/F)", () => {
    const cases: Array<[string, number]> = [
      ["1.5 + 2,5", 4],
      [".5 * 4", 2],
      ["1F", 1e-15],
      ["1p", 1e-12],
      ["1P", 1e-12],
      ["10n", 10e-9],
      ["10N", 10e-9],
      ["2.2u", 2.2e-6],
      ["2.2U", 2.2e-6],
      ["2,2µ", 2.2e-6],
      ["5m", 5e-3],
      ["4.7k", 4700],
      ["5meg", 5e6],
      ["5Meg", 5e6],
      ["5MEG", 5e6],
      ["1.5G", 1.5e9],
      ["1T", 1e12],
      ["1e-3 + 2.5E2", 250.001],
    ];
    for (const [expr, expected] of cases) {
      const res = evaluateTraceExpression(expr, TRAN_CTX);
      expect(res.ok, expr).toBe(true);
      if (res.ok) {
        expect(res.value.values[0], expr).toBeCloseTo(expected, 12);
      }
    }

    const ambiguousM = evaluateTraceExpression("5M * v(in)", TRAN_CTX);
    expect(ambiguousM).toEqual({
      ok: false,
      error: "Suffixe « M » ambigu : écris « m » pour milli ou « Meg » pour méga.",
    });
  });

  it("supports case-insensitive signals, multi-pin currents, differential v(a, b), and axis variables", () => {
    const caseInsensitive = evaluateTraceExpression("V(OUT) + 1", TRAN_CTX);
    expect(caseInsensitive.ok).toBe(true);
    if (caseInsensitive.ok) {
      expect(caseInsensitive.value.unit).toBe("V");
      expect(caseInsensitive.value.values).toEqual([1, 3, 5]);
    }

    const pinCurrent = evaluateTraceExpression("i(Q1:C) + i(U1:+)", TRAN_CTX);
    expect(pinCurrent.ok).toBe(true);
    if (pinCurrent.ok) {
      expect(pinCurrent.value.unit).toBe("A");
      expect(pinCurrent.value.values[1]).toBeCloseTo(0.002, 9);
    }

    const diffV = evaluateTraceExpression("v(in, out)", TRAN_CTX);
    expect(diffV.ok).toBe(true);
    if (diffV.ok) {
      expect(diffV.value.unit).toBe("V");
      expect(diffV.value.values).toEqual([0, 3, 6]);
    }

    const withTime = evaluateTraceExpression("time * 1k", TRAN_CTX);
    expect(withTime.ok).toBe(true);
    if (withTime.ok) {
      expect(withTime.value.unit).toBe("s");
      expect(withTime.value.values).toEqual([0, 1, 2]);
    }

    const dcCtx: ExpressionContext = {
      axisName: "V1",
      axisUnit: "V",
      axisValues: [0, 5, 10],
      traces: SAMPLE_TRACES,
    };
    const dcSweep = evaluateTraceExpression("V1 - v(out)", dcCtx);
    expect(dcSweep.ok).toBe(true);
    if (dcSweep.ok) {
      expect(dcSweep.value.unit).toBe("V");
      expect(dcSweep.value.values).toEqual([0, 3, 6]);
    }
  });

  it("supports direct simple trace identifiers when present", () => {
    const ctx: ExpressionContext = {
      axisName: "time",
      axisUnit: "s",
      axisValues: [0, 1],
      traces: [{ name: "Vin", kind: "voltage", unit: "V", values: [3, 6] }],
    };
    const res = evaluateTraceExpression("Vin / 2", ctx);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.unit).toBe("V");
      expect(res.value.values).toEqual([1.5, 3]);
    }
  });

  it("evaluates math constants and functions, handling non-finite outputs as null", () => {
    const fnRes = evaluateTraceExpression(
      "abs(-v(out)) + min(v(in), 3) + max(v(out), 1)",
      TRAN_CTX,
    );
    expect(fnRes.ok).toBe(true);
    if (fnRes.ok) {
      expect(fnRes.value.unit).toBe("V");
      expect(fnRes.value.values).toEqual([1, 7, 11]);
    }

    const trig = evaluateTraceExpression(
      "sin(pi / 2) + cos(0) + tan(0) + log(e) + log10(100) + exp(0)",
      TRAN_CTX,
    );
    expect(trig.ok).toBe(true);
    if (trig.ok) {
      expect(trig.value.unit).toBe("");
      expect(trig.value.values[0]).toBeCloseTo(6, 9);
    }

    const rmsLike = evaluateTraceExpression("sqrt(v(in)^2 + v(out)^2)", TRAN_CTX);
    expect(rmsLike.ok).toBe(true);
    if (rmsLike.ok) {
      expect(rmsLike.value.unit).toBe("V");
      expect(rmsLike.value.values[1]).toBeCloseTo(Math.hypot(5, 2), 9);
    }

    const domainErr = evaluateTraceExpression("sqrt(v(out) - 3) + log(v(out))", TRAN_CTX);
    expect(domainErr.ok).toBe(true);
    if (domainErr.ok) {
      expect(domainErr.value.values[0]).toBeNull();
      expect(domainErr.value.values[1]).toBeNull();
      expect(domainErr.value.values[2]).toBeCloseTo(1 + Math.log(4), 9);
    }
  });

  it("returns explicit French errors for unknown signals and invalid syntax", () => {
    const unknownSig = evaluateTraceExpression("v(foo)", TRAN_CTX);
    expect(unknownSig).toEqual({ ok: false, error: "Signal inconnu : v(foo)" });

    const unknownCur = evaluateTraceExpression("i(R99)", TRAN_CTX);
    expect(unknownCur).toEqual({ ok: false, error: "Signal inconnu : i(R99)" });

    const empty = evaluateTraceExpression("   ", TRAN_CTX);
    expect(empty.ok).toBe(false);

    const badParen = evaluateTraceExpression("(v(in) - v(out)", TRAN_CTX);
    expect(badParen).toEqual({ ok: false, error: "Parenthèse fermante manquante." });

    const badSigParen = evaluateTraceExpression("v(in + v(out))", TRAN_CTX);
    expect(badSigParen).toEqual({ ok: false, error: "Parenthèse fermante manquante." });

    const badSuffix = evaluateTraceExpression("10kk * v(in)", TRAN_CTX);
    expect(badSuffix.ok).toBe(false);

    const badFn = evaluateTraceExpression("foo(v(in))", TRAN_CTX);
    expect(badFn).toEqual({ ok: false, error: "Fonction inconnue : foo" });

    const badArity = evaluateTraceExpression("min(v(in))", TRAN_CTX);
    expect(badArity).toEqual({
      ok: false,
      error: "La fonction min() attend au moins 2 arguments.",
    });

    const wrongAxis = evaluateTraceExpression("frequency * 2", TRAN_CTX);
    expect(wrongAxis).toEqual({
      ok: false,
      error: "Variable d'axe non disponible pour cette analyse : frequency",
    });
  });

  it("disambiguates decimal comma from function argument commas, parses numeric net names, and resolves ground v(0) (#699)", () => {
    const fnNoSpace = evaluateTraceExpression("min(0,5) + max(1,5,2)", TRAN_CTX);
    expect(fnNoSpace.ok).toBe(true);
    if (fnNoSpace.ok) {
      expect(fnNoSpace.value.values).toEqual([5, 5, 5]);
    }

    const groupedDecimal = evaluateTraceExpression("min((0,5), 1)", TRAN_CTX);
    expect(groupedDecimal.ok).toBe(true);
    if (groupedDecimal.ok) {
      expect(groupedDecimal.value.values).toEqual([0.5, 0.5, 0.5]);
    }

    const unaryDecimal = evaluateTraceExpression("sin(0,5) + abs(-1,5) + sqrt(2,5)", TRAN_CTX);
    expect(unaryDecimal.ok).toBe(true);
    if (unaryDecimal.ok) {
      const expected = Math.sin(0.5) + Math.abs(-1.5) + Math.sqrt(2.5);
      expect(unaryDecimal.value.values[0]).toBeCloseTo(expected, 9);
    }

    const idtWithInitial = evaluateTraceExpression("idt(v(out),0)", TRAN_CTX);
    expect(idtWithInitial.ok).toBe(true);
    if (idtWithInitial.ok) {
      expect(idtWithInitial.value.values[0]).toBe(0);
    }

    const numericNetCtx: ExpressionContext = {
      axisName: "time",
      axisUnit: "s",
      axisValues: [0, 0.001, 0.002],
      traces: [
        ...SAMPLE_TRACES,
        { name: "v(3V3)", kind: "voltage", unit: "V", values: [3.3, 3.3, 3.3] },
        { name: "v(5V_rail)", kind: "voltage", unit: "V", values: [5, 5, 5] },
      ],
    };
    const net3v3 = evaluateTraceExpression("v(3V3) + v(5V_rail)", numericNetCtx);
    expect(net3v3.ok).toBe(true);
    if (net3v3.ok) {
      expect(net3v3.value.unit).toBe("V");
      expect(net3v3.value.values[0]).toBeCloseTo(8.3, 9);
    }

    const gndOnly = evaluateTraceExpression("v(0)", TRAN_CTX);
    expect(gndOnly.ok).toBe(true);
    if (gndOnly.ok) {
      expect(gndOnly.value.unit).toBe("V");
      expect(gndOnly.value.values).toEqual([0, 0, 0]);
    }

    const diffGround = evaluateTraceExpression("v(out, 0)", TRAN_CTX);
    expect(diffGround.ok).toBe(true);
    if (diffGround.ok) {
      expect(diffGround.value.unit).toBe("V");
      expect(diffGround.value.values).toEqual([0, 2, 4]);
    }

    expect(evaluateTraceExpression("i(0)", TRAN_CTX)).toEqual({
      ok: false,
      error: "Signal inconnu : i(0)",
    });
  });

  it("allows adding/subtracting incompatible units with a non-blocking French warning", () => {
    const mixed = evaluateTraceExpression("v(out) + i(R1)", TRAN_CTX);
    expect(mixed.ok).toBe(true);
    if (!mixed.ok) return;
    expect(mixed.value.unit).toBe("");
    expect(mixed.value.values[1]).toBeCloseTo(2.002, 9);
    expect(mixed.value.warnings).toEqual([
      "Unités incompatibles (V et A) : le résultat est affiché sans unité.",
    ]);

    const offsetVoltage = evaluateTraceExpression("v(out) + 1", TRAN_CTX);
    expect(offsetVoltage.ok).toBe(true);
    if (offsetVoltage.ok) {
      expect(offsetVoltage.value.unit).toBe("V");
      expect(offsetVoltage.value.warnings).toBeUndefined();
    }
  });

  it("integrates and differentiates signals accurately on non-uniform time steps (idt, ddt)", () => {
    const t = [0, 0.1, 0.4, 1.0, 2.5];
    const nonUniformCtx: ExpressionContext = {
      axisName: "time",
      axisUnit: "s",
      axisValues: t,
      traces: [
        { name: "v(lin)", kind: "voltage", unit: "V", values: t.map((x) => 2 * x) },
        {
          name: "v(quad)",
          kind: "voltage",
          unit: "V",
          values: t.map((x) => 3 * x * x + 2 * x + 1),
        },
      ],
    };

    // Trapezoidal integral of 2t from 0 to t is t^2 (exact for linear functions).
    const integ = evaluateTraceExpression("idt(v(lin))", nonUniformCtx);
    expect(integ.ok).toBe(true);
    if (!integ.ok) return;
    expect(integ.value.unit).toBe("V·s");
    t.forEach((x, idx) => {
      expect(integ.value.values[idx]).toBeCloseTo(x * x, 10);
    });

    // Optional initial condition (scalar and constant expression).
    const integIc = evaluateTraceExpression("idt(v(lin), -1.5 + 4)", nonUniformCtx);
    expect(integIc.ok).toBe(true);
    if (!integIc.ok) return;
    expect(integIc.value.unit).toBe("V·s");
    expect(integIc.value.warnings).toBeUndefined();
    t.forEach((x, idx) => {
      expect(integIc.value.values[idx]).toBeCloseTo(2.5 + x * x, 10);
    });

    // 3-point Lagrange derivative of 3t^2 + 2t + 1 is exact (6t + 2) at all interior points.
    const deriv = evaluateTraceExpression("ddt(v(quad))", nonUniformCtx);
    expect(deriv.ok).toBe(true);
    if (!deriv.ok) return;
    expect(deriv.value.unit).toBe("V/s");
    expect(deriv.value.values[1]).toBeCloseTo(6 * 0.1 + 2, 10);
    expect(deriv.value.values[2]).toBeCloseTo(6 * 0.4 + 2, 10);
    expect(deriv.value.values[3]).toBeCloseTo(6 * 1.0 + 2, 10);
    // Endpoints use one-sided finite differences.
    expect(deriv.value.values[0]).toBeCloseTo(
      (nonUniformCtx.traces[1]!.values[1]! - nonUniformCtx.traces[1]!.values[0]!) / 0.1,
      10,
    );
    expect(deriv.value.values[4]).toBeCloseTo(
      (nonUniformCtx.traces[1]!.values[4]! - nonUniformCtx.traces[1]!.values[3]!) / 1.5,
      10,
    );
  });

  it("matches physical capacitor laws on shared/fixtures/rc_tran/result.json (C = 1 uF)", () => {
    const rcCtx: ExpressionContext = {
      axisName: rcTranResult.axis.name,
      axisUnit: rcTranResult.axis.unit,
      axisValues: rcTranResult.axis.values,
      traces: rcTranResult.traces.map((tr) => ({
        name: tr.name,
        kind: tr.kind as "voltage" | "current",
        unit: tr.unit as "V" | "A",
        values: tr.values,
      })),
    };
    const vOut = rcTranResult.traces.find((tr) => tr.name === "v(out)")!.values;
    const iC1 = rcTranResult.traces.find((tr) => tr.name === "i(C1)")!.values;

    // (1 / C) * idt(i(C1)) ≈ v(out)
    const reconstructedV = evaluateTraceExpression("(1 / 1u) * idt(i(C1))", rcCtx);
    expect(reconstructedV.ok).toBe(true);
    if (!reconstructedV.ok) return;
    expect(reconstructedV.value.unit).toBe("A·s");
    let maxVErr = 0;
    for (let k = 0; k < vOut.length; k++) {
      const val = reconstructedV.value.values[k];
      expect(val).not.toBeNull();
      expect(Number.isFinite(val)).toBe(true);
      maxVErr = Math.max(maxVErr, Math.abs(val! - vOut[k]!));
    }
    expect(maxVErr).toBeLessThan(0.01);

    // C * ddt(v(out)) ≈ i(C1)
    const reconstructedI = evaluateTraceExpression("1u * ddt(v(out))", rcCtx);
    expect(reconstructedI.ok).toBe(true);
    if (!reconstructedI.ok) return;
    expect(reconstructedI.value.unit).toBe("V/s");
    for (let k = 0; k < iC1.length; k++) {
      const val = reconstructedI.value.values[k];
      expect(val).not.toBeNull();
      expect(Number.isFinite(val)).toBe(true);
    }
    // Check accuracy across the RC charge curve (t >= 20 us, well past the 1 ns pulse edge).
    let maxIErr = 0;
    for (let k = 0; k < iC1.length; k++) {
      if (rcTranResult.axis.values[k]! >= 2e-5) {
        maxIErr = Math.max(maxIErr, Math.abs(reconstructedI.value.values[k]! - iC1[k]!));
      }
    }
    expect(maxIErr).toBeLessThan(2e-5);
  });

  it("handles dx === 0, tiny intervals, and null gaps without NaN or Infinity", () => {
    const dupCtx: ExpressionContext = {
      axisName: "time",
      axisUnit: "s",
      axisValues: [0, 1, 1, 1 + 1e-16, 2],
      traces: [{ name: "v(a)", kind: "voltage", unit: "V", values: [0, 2, 2, 2, 4] }],
    };

    const deriv = evaluateTraceExpression("ddt(v(a))", dupCtx);
    expect(deriv.ok).toBe(true);
    if (!deriv.ok) return;
    for (const v of deriv.value.values) {
      expect(v).not.toBeNull();
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeCloseTo(2, 10);
    }

    const integ = evaluateTraceExpression("idt(v(a))", dupCtx);
    expect(integ.ok).toBe(true);
    if (!integ.ok) return;
    expect(integ.value.values).toEqual([0, 1, 1, 1, 4]);

    // Degenerate all-equal timestamps: ddt returns null (never NaN/Infinity), idt stays constant.
    const flatTimeCtx: ExpressionContext = {
      axisName: "time",
      axisUnit: "s",
      axisValues: [1, 1, 1],
      traces: [{ name: "v(a)", kind: "voltage", unit: "V", values: [0, 5, 10] }],
    };
    const flatDeriv = evaluateTraceExpression("ddt(v(a))", flatTimeCtx);
    expect(flatDeriv.ok).toBe(true);
    if (flatDeriv.ok) {
      expect(flatDeriv.value.values).toEqual([null, null, null]);
    }

    // Null sample at t = 0 (0 / 0) does not poison subsequent idt/ddt points.
    const withNull = evaluateTraceExpression("idt(v(out) / v(in))", TRAN_CTX);
    expect(withNull.ok).toBe(true);
    if (withNull.ok) {
      expect(withNull.value.values[0]).toBeNull();
      expect(withNull.value.values[1]).toBeCloseTo(0, 10);
      expect(withNull.value.values[2]).toBeCloseTo(0.4 * 0.001, 10);
    }
  });

  it("infers dimensional units for idt() and ddt() including compositions", () => {
    const cases: Array<[string, string]> = [
      ["ddt(v(out))", "V/s"],
      ["ddt(i(R1))", "A/s"],
      ["ddt(v(out) * i(R1))", "W/s"],
      ["ddt(time)", ""],
      ["idt(v(out))", "V·s"],
      ["idt(i(R1))", "A·s"],
      ["idt(v(out) * i(R1))", "J"],
      ["idt(1)", "s"],
      ["ddt(idt(v(out)))", "V"],
      ["idt(ddt(i(R1)))", "A"],
    ];
    for (const [expr, expectedUnit] of cases) {
      const res = evaluateTraceExpression(expr, TRAN_CTX);
      expect(res.ok, expr).toBe(true);
      if (res.ok) {
        expect(res.value.unit, expr).toBe(expectedUnit);
      }
    }
  });

  it("rejects idt()/ddt() on non-time analyses, < 2 points, bad arity, or non-constant ic", () => {
    const dcCtx: ExpressionContext = {
      axisName: "V1",
      axisUnit: "V",
      axisValues: [0, 5, 10],
      traces: SAMPLE_TRACES,
    };
    const acCtx: ExpressionContext = {
      axisName: "frequency",
      axisUnit: "Hz",
      axisValues: [10, 100, 1000],
      traces: SAMPLE_TRACES,
    };
    const opCtx: ExpressionContext = {
      axisName: "",
      axisUnit: "",
      axisValues: [0],
      traces: [{ name: "v(out)", kind: "voltage", unit: "V", values: [5] }],
    };

    for (const ctx of [dcCtx, acCtx, opCtx]) {
      expect(evaluateTraceExpression("idt(v(out))", ctx)).toEqual({
        ok: false,
        error: "La fonction idt() n'est disponible qu'en analyse transitoire (.tran).",
      });
      expect(evaluateTraceExpression("ddt(v(out))", ctx)).toEqual({
        ok: false,
        error: "La fonction ddt() n'est disponible qu'en analyse transitoire (.tran).",
      });
    }

    const singlePointTran: ExpressionContext = {
      axisName: "time",
      axisUnit: "s",
      axisValues: [0],
      traces: [{ name: "v(out)", kind: "voltage", unit: "V", values: [5] }],
    };
    expect(evaluateTraceExpression("idt(v(out))", singlePointTran)).toEqual({
      ok: false,
      error: "La fonction idt() nécessite au moins 2 points de simulation.",
    });
    expect(evaluateTraceExpression("ddt(v(out))", singlePointTran)).toEqual({
      ok: false,
      error: "La fonction ddt() nécessite au moins 2 points de simulation.",
    });

    expect(evaluateTraceExpression("idt()", TRAN_CTX)).toEqual({
      ok: false,
      error: "La fonction idt() attend 1 ou 2 arguments.",
    });
    expect(evaluateTraceExpression("idt(v(out), 0, 1)", TRAN_CTX)).toEqual({
      ok: false,
      error: "La fonction idt() attend 1 ou 2 arguments.",
    });
    expect(evaluateTraceExpression("ddt(v(out), 1)", TRAN_CTX)).toEqual({
      ok: false,
      error: "La fonction ddt() attend 1 argument.",
    });
    expect(evaluateTraceExpression("idt(v(out), v(in))", TRAN_CTX)).toEqual({
      ok: false,
      error: "La condition initiale de idt() doit être une constante numérique.",
    });
    expect(evaluateTraceExpression("idt(v(out), 1 / 0)", TRAN_CTX)).toEqual({
      ok: false,
      error: "La condition initiale de idt() doit être un nombre fini.",
    });
  });

  it("evaluates signed supply label names like v+, v-, +15, -15 (#741)", () => {
    const ctx: ExpressionContext = {
      axisName: "time",
      axisUnit: "s",
      axisValues: [0, 0.001, 0.002],
      traces: SIGNED_SUPPLY_TRACES,
    };

    const single = evaluateTraceExpression("V(v+)", ctx);
    expect(single.ok).toBe(true);
    if (single.ok) {
      expect(single.value.unit).toBe("V");
      expect(single.value.values).toEqual([15, 15, 15]);
    }

    const railSpan = evaluateTraceExpression("v(v+) - v(v-)", ctx);
    expect(railSpan.ok).toBe(true);
    if (railSpan.ok) {
      expect(railSpan.value.unit).toBe("V");
      expect(railSpan.value.values).toEqual([30, 30, 30]);
    }

    const twoArgDiff = evaluateTraceExpression("v(v+, v-)", ctx);
    expect(twoArgDiff.ok).toBe(true);
    if (twoArgDiff.ok) {
      expect(twoArgDiff.value.unit).toBe("V");
      expect(twoArgDiff.value.values).toEqual([30, 30, 30]);
    }

    const numericSigned = evaluateTraceExpression("v(+15) - v(-15)", ctx);
    expect(numericSigned.ok).toBe(true);
    if (numericSigned.ok) {
      expect(numericSigned.value.unit).toBe("V");
      expect(numericSigned.value.values[0]).toBeCloseTo(30, 9);
      expect(numericSigned.value.values[2]).toBeCloseTo(29.6, 9);
    }

    // Distinct nodes `v+` and `v_p` never collide.
    const distinct = evaluateTraceExpression("v(v+) - v(v_p)", ctx);
    expect(distinct.ok).toBe(true);
    if (distinct.ok) {
      expect(distinct.value.values).toEqual([10, 10, 10]);
    }

    // Calculus operator with signed net name.
    const integral = evaluateTraceExpression("idt(v(v+))", ctx);
    expect(integral.ok).toBe(true);
    if (integral.ok) {
      expect(integral.value.unit).toBe("V·s");
      expect(integral.value.values[2]).toBeCloseTo(0.03, 9);
    }
  });
});

describe("suggestTraceCompletions", () => {
  it("suggests all signals, axis, and functions when input is empty or after an operator", () => {
    const emptySuggestions = suggestTraceCompletions("", 0, SAMPLE_TRACES, "time");
    expect(emptySuggestions.map((s) => s.label).slice(0, 6)).toEqual([
      "v(in)",
      "v(out)",
      "i(R1)",
      "i(Q1:C)",
      "i(U1:+)",
      "time",
    ]);

    const afterOp = suggestTraceCompletions("v(in) - ", 8, SAMPLE_TRACES, "time");
    expect(afterOp[0]?.label).toBe("v(in)");
    expect(afterOp[1]?.label).toBe("v(out)");
  });

  it("filters signal references and replaces only the token at cursor", () => {
    const input = "2 * v(o + 1";
    const items = suggestTraceCompletions(input, 7, SAMPLE_TRACES, "time");
    expect(items.map((i) => i.label)).toEqual(["v(out)"]);
    expect(items[0]?.badge).toBe("V");

    const applied = applyTraceCompletion(input, items[0]!);
    expect(applied.text).toBe("2 * v(out) + 1");
    expect(applied.cursorPos).toBe(10);
  });

  it("avoids doubling closing paren when editing inside balanced v(o)", () => {
    const input = "v(o)";
    const items = suggestTraceCompletions(input, 3, SAMPLE_TRACES, "time");
    expect(items[0]?.label).toBe("v(out)");
    const applied = applyTraceCompletion(input, items[0]!);
    expect(applied.text).toBe("v(out)");
  });

  it("keeps outer closing paren when completing inside abs(v(o)", () => {
    const input = "abs(v(o)";
    const items = suggestTraceCompletions(input, 7, SAMPLE_TRACES, "time");
    const applied = applyTraceCompletion(input, items[0]!);
    expect(applied.text).toBe("abs(v(out))");
  });

  it("matches node substrings, current signals, axis variable, and math functions", () => {
    const nodeSub = suggestTraceCompletions("out", 3, SAMPLE_TRACES, "time");
    expect(nodeSub.map((i) => i.label)).toContain("v(out)");

    const curPin = suggestTraceCompletions("i(Q1", 4, SAMPLE_TRACES, "time");
    expect(curPin.map((i) => i.label)).toEqual(["i(Q1:C)"]);
    expect(curPin[0]?.badge).toBe("A");

    const fnItems = suggestTraceCompletions("sq", 2, SAMPLE_TRACES, "time");
    expect(fnItems[0]?.insertText).toBe("sqrt(");

    const axisItems = suggestTraceCompletions("ti", 2, SAMPLE_TRACES, "time");
    expect(axisItems[0]?.label).toBe("time");
    expect(axisItems[0]?.badge).toBe("s");

    const idtItems = suggestTraceCompletions("id", 2, SAMPLE_TRACES, "time");
    expect(idtItems[0]?.label).toBe("idt(x[, ic])");
    expect(idtItems[0]?.insertText).toBe("idt(");
    expect(t(idtItems[0]!.description!)).toContain("Intégrale");

    const ddtItems = suggestTraceCompletions("dd", 2, SAMPLE_TRACES, "time");
    expect(ddtItems[0]?.label).toBe("ddt(x)");
    expect(ddtItems[0]?.insertText).toBe("ddt(");
    expect(t(ddtItems[0]!.description!)).toContain("Dérivée");

    // In .dc, idt/ddt are hidden from autocomplete suggestions — including if a DC source is named "time".
    expect(suggestTraceCompletions("id", 2, SAMPLE_TRACES, "V1", "V")).toEqual([]);
    expect(suggestTraceCompletions("dd", 2, SAMPLE_TRACES, "V1", "V")).toEqual([]);
    expect(suggestTraceCompletions("id", 2, SAMPLE_TRACES, "time", "V")).toEqual([]);
    expect(suggestTraceCompletions("dd", 2, SAMPLE_TRACES, "time", "V")).toEqual([]);

    expect(isTimeAxisContext("time", "s")).toBe(true);
    expect(isTimeAxisContext("time", "V")).toBe(false);
    expect(isTimeAxisContext("V1", "s")).toBe(false);
  });

  it("does not pop up after a completed closing paren or numeric SI suffix", () => {
    expect(suggestTraceCompletions("v(in)", 5, SAMPLE_TRACES, "time")).toEqual([]);
    expect(suggestTraceCompletions("10k", 3, SAMPLE_TRACES, "time")).toEqual([]);
  });

  it("autocompletes signed supply label names like v+, v-, +15, -15 (#741)", () => {
    const plusItems = suggestTraceCompletions("v(v+", 4, SIGNED_SUPPLY_TRACES, "time");
    expect(plusItems.map((item) => item.label)).toEqual(["v(v+)"]);
    expect(applyTraceCompletion("v(v+", plusItems[0]!).text).toBe("v(v+)");

    const minusItems = suggestTraceCompletions("v(v-", 4, SIGNED_SUPPLY_TRACES, "time");
    expect(minusItems.map((item) => item.label)).toEqual(["v(v-)"]);
    expect(applyTraceCompletion("v(v-", minusItems[0]!).text).toBe("v(v-)");

    const railInput = "v(v+) - v(+1";
    const railItems = suggestTraceCompletions(
      railInput,
      railInput.length,
      SIGNED_SUPPLY_TRACES,
      "time",
    );
    expect(railItems.map((item) => item.label)).toEqual(["v(+15)"]);
    expect(applyTraceCompletion(railInput, railItems[0]!).text).toBe("v(v+) - v(+15)");

    const negRailInput = "v(v+) - v(-1";
    const negRailItems = suggestTraceCompletions(
      negRailInput,
      negRailInput.length,
      SIGNED_SUPPLY_TRACES,
      "time",
    );
    expect(negRailItems.map((item) => item.label)).toEqual(["v(-15)"]);
    expect(applyTraceCompletion(negRailInput, negRailItems[0]!).text).toBe("v(v+) - v(-15)");
  });
});
