import { beforeEach, describe, expect, it } from "vitest";

import { t, useLocaleStore } from "../i18n";
import {
  evaluateTraceExpression,
  suggestTraceCompletions,
  type ExpressionContext,
  type TraceSignal,
} from "./traceExpressions";

const SAMPLE_TRACES: TraceSignal[] = [
  { name: "v(in)", kind: "voltage", unit: "V", values: [0, 5, 10] },
  { name: "v(out)", kind: "voltage", unit: "V", values: [0, 2, 4] },
  { name: "i(R1)", kind: "current", unit: "A", values: [0, 0.002, 0.004] },
];

const TRAN_CTX: ExpressionContext = {
  axisName: "time",
  axisUnit: "s",
  axisValues: [0, 1, 2],
  traces: SAMPLE_TRACES,
};

describe("trace expressions in English", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: "en" });
  });

  it("returns English parser errors", () => {
    const cases: Array<[string, string]> = [
      ["   ", "Enter an equation (e.g. v(in) - v(out))."],
      ["v(foo)", "Unknown signal: v(foo)"],
      ["(v(in) - v(out)", "Missing closing parenthesis."],
      ["v(in) )", "Unexpected closing parenthesis."],
      ["1M * v(in)", 'Ambiguous suffix "M": write "m" for milli or "Meg" for mega.'],
      ["10kk * v(in)", 'Unknown numeric suffix: "kk"'],
      ["v(in) # 2", 'Unexpected character: "#"'],
      ["v(in) +", "Incomplete expression."],
      ["()", "Empty parentheses."],
      ["sqrt + 1", "The sqrt() function requires parentheses."],
      ["foo(v(in))", "Unknown function: foo"],
      ["min(v(in))", "The min() function expects at least 2 arguments."],
      ["idt()", "The idt() function expects 1 or 2 arguments."],
      ["idt(v(out), 0, 1)", "The idt() function expects 1 or 2 arguments."],
      ["ddt(v(out), 1)", "The ddt() function expects 1 argument."],
      ["idt(v(out), v(in))", "The initial condition of idt() must be a numeric constant."],
      ["idt(v(out), 1 / 0)", "The initial condition of idt() must be a finite number."],
      ["frequency * 2", "Axis variable not available for this analysis: frequency"],
    ];
    for (const [input, error] of cases) {
      expect(evaluateTraceExpression(input, TRAN_CTX), input).toEqual({ ok: false, error });
    }

    const dcCtx: ExpressionContext = {
      axisName: "V1",
      axisUnit: "V",
      axisValues: [0, 5, 10],
      traces: SAMPLE_TRACES,
    };
    expect(evaluateTraceExpression("idt(v(out))", dcCtx)).toEqual({
      ok: false,
      error: "The idt() function is only available in transient analysis (.tran).",
    });
    expect(evaluateTraceExpression("ddt(v(out))", dcCtx)).toEqual({
      ok: false,
      error: "The ddt() function is only available in transient analysis (.tran).",
    });

    const singlePointTran: ExpressionContext = {
      axisName: "time",
      axisUnit: "s",
      axisValues: [0],
      traces: [{ name: "v(out)", kind: "voltage", unit: "V", values: [5] }],
    };
    expect(evaluateTraceExpression("idt(v(out))", singlePointTran)).toEqual({
      ok: false,
      error: "The idt() function requires at least 2 simulation points.",
    });
    expect(evaluateTraceExpression("ddt(v(out))", singlePointTran)).toEqual({
      ok: false,
      error: "The ddt() function requires at least 2 simulation points.",
    });
  });

  it("warns about incompatible units in English", () => {
    const mixed = evaluateTraceExpression("v(out) + i(R1)", TRAN_CTX);
    expect(mixed.ok).toBe(true);
    if (!mixed.ok) return;
    expect(mixed.value.warnings).toEqual([
      "Incompatible units (V and A): the result is shown without a unit.",
    ]);

    const odd = evaluateTraceExpression("v(out) * v(in) * v(in) + v(in)", TRAN_CTX);
    expect(odd.ok && odd.value.warnings).toEqual([
      "Incompatible units (other unit and V): the result is shown without a unit.",
    ]);
  });

  it("translates suggestion descriptions with dot decimal separators", () => {
    const items = suggestTraceCompletions("", 0, SAMPLE_TRACES, "frequency");
    const descOf = (label: string) => {
      const key = items.find((item) => item.label === label)?.description;
      return key ? t(key) : undefined;
    };
    expect(descOf("v(in)")).toBe("Voltage");
    expect(descOf("i(R1)")).toBe("Current");
    expect(descOf("frequency")).toBe("Frequency");
    expect(descOf("sqrt(x)")).toBe("Square root");
    expect(descOf("log(x)")).toBe("Natural logarithm");
    expect(descOf("pi")).toBe("π ≈ 3.14159");
    expect(descOf("e")).toBe("Euler's number ≈ 2.71828");

    const sweep = suggestTraceCompletions("", 0, SAMPLE_TRACES, "v1");
    expect(sweep.find((item) => item.label === "v1")).toMatchObject({ badge: "axis" });
    expect(t(sweep.find((item) => item.label === "v1")!.description!)).toBe("Swept source");

    const tranItems = suggestTraceCompletions("", 0, SAMPLE_TRACES, "time", "s");
    const tranDescOf = (label: string) => {
      const key = tranItems.find((item) => item.label === label)?.description;
      return key ? t(key) : undefined;
    };
    expect(tranDescOf("time")).toBe("Simulation time");
    expect(tranDescOf("idt(x[, ic])")).toBe("Time integral (optional ic)");
    expect(tranDescOf("ddt(x)")).toBe("Time derivative");
  });
});
