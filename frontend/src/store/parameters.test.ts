import { describe, expect, it } from "vitest";

import {
  addComponent,
  copyItems,
  deleteItems,
  emptyDoc,
  isEmptyDoc,
  pasteClip,
  turnClip,
} from "./document";
import {
  MAX_PARAM_LENGTH,
  MAX_SCHEMATIC_PARAMETERS,
  reopenProblem,
  serializeDoc,
} from "./fileFormat";
import {
  addSchematicParameter,
  bracedFormula,
  formulaNames,
  milliInFormula,
  nextParameterName,
  parameterFormula,
  parameterProblems,
  parameterValues,
  removeSchematicParameter,
  sourceFormulaProblem,
  updateSchematicParameter,
  valueFormulaProblem,
} from "./parameters";

describe("bracedFormula and parameterFormula", () => {
  it("extracts formulas inside braces only for bracedFormula", () => {
    expect(bracedFormula("{ 2 * Rbase }")).toBe(" 2 * Rbase ");
    expect(bracedFormula("1k")).toBeNull();
    expect(bracedFormula("{unclosed")).toBeNull();
  });

  it("treats plain SPICE numbers as non-formulas in parameterFormula", () => {
    expect(parameterFormula("1k")).toBeNull();
    expect(parameterFormula("2.2Meg")).toBeNull();
    expect(parameterFormula("-5")).toBeNull();
    expect(parameterFormula("2*Rbase")).toBe("2*Rbase");
    expect(parameterFormula(" {2*Rbase} ")).toBe("2*Rbase");
    expect(parameterFormula("   ")).toBe("");
  });

  it("extracts lowercased identifier names ignoring numbers and function calls", () => {
    expect(formulaNames("max(a, 2*Rb) + 1k + 1e3 + .5u")).toEqual(new Set(["a", "rb"]));
  });

  it("picks the first free default name", () => {
    expect(nextParameterName([])).toBe("P1");
    expect(nextParameterName([{ name: "p1", value: "1k" }])).toBe("P2");
    expect(
      nextParameterName([
        { name: "P1", value: "1k" },
        { name: "P3", value: "2k" },
      ]),
    ).toBe("P2");
  });
});

describe("valueFormulaProblem", () => {
  const known = new Set(["rbase", "gain"]);

  it("accepts valid arithmetic, functions, suffixes, and negative signs after operators", () => {
    for (const formula of [
      "2*Rbase",
      "max(Rbase, 3k)",
      "1k - (-500)",
      "-Rbase + 1",
      "2 * -Rbase",
      "max(-1, -Rbase)",
      "Rbase > 1k ? 2*Gain : Gain",
    ]) {
      expect(valueFormulaProblem(formula, known), formula).toBeNull();
    }
  });

  it("refuses unknown names, disallowed functions/constants, and probes", () => {
    expect(valueFormulaProblem("2*zz", known)?.message).toMatch(/« zz » n'est pas connu/);
    expect(valueFormulaProblem("2*pi", known)?.message).toMatch(/« pi » n'est pas connu/);
    expect(valueFormulaProblem("time*2", known)?.message).toMatch(/« time » n'est pas connu/);
    expect(valueFormulaProblem("u(1)", known)?.message).toMatch(/« u » n'est pas connu/);
    expect(valueFormulaProblem("2*v(out)", known)?.message).toMatch(/source à formule \(B\)/);
    expect(valueFormulaProblem("i(V1)", known)?.message).toMatch(/source à formule \(B\)/);
  });

  it("refuses empty formulas, bad chars, unbalanced parens, bad numbers, and double signs", () => {
    expect(valueFormulaProblem("  ", known)?.message).toMatch(/vide/);
    expect(valueFormulaProblem("Rbase;x", known)?.message).toMatch(/« ; »/);
    expect(valueFormulaProblem("(Rbase", known)?.message).toMatch(/parenthèses/);
    expect(valueFormulaProblem("2Rbase", known)?.message).toMatch(/préfixe/);
    expect(valueFormulaProblem("1k - -500", known)?.message).toMatch(/mal construite/);
    expect(valueFormulaProblem("Rbase + + 1", known)?.message).toMatch(/mal construite/);
    expect(valueFormulaProblem("1k - + 500", known)?.message).toMatch(/mal construite/);
  });
});

describe("parameterProblems", () => {
  it("accepts valid parameters in any order", () => {
    const params = [
      { name: "R2", value: "2*Rbase" },
      { name: "Rbase", value: "1k" },
      { name: "R3", value: "{max(Rbase, 500)}" },
    ];
    expect(parameterProblems(params)).toEqual([null, null, null]);
    expect([...parameterValues(params)]).toEqual([
      ["r2", 2000],
      ["rbase", 1000],
      ["r3", 1000],
    ]);
  });

  it("reports empty, invalid ASCII, reserved, and case-insensitive duplicate names", () => {
    expect(parameterProblems([{ name: "  ", value: "1k" }])).toEqual([
      { field: "name", level: "error", message: expect.stringMatching(/obligatoire/) },
    ]);
    for (const bad of ["2x", "R base", "R_é", "R_µ"]) {
      expect(parameterProblems([{ name: bad, value: "1" }])[0]).toEqual({
        field: "name",
        level: "error",
        message: expect.stringMatching(/lettres, des chiffres et _/),
      });
    }
    for (const reserved of [
      "pi",
      "SIN",
      "time",
      "u",
      "dc",
      "AC",
      "var",
      "limit",
      "sqr",
      "agauss",
    ]) {
      expect(parameterProblems([{ name: reserved, value: "1" }])[0]).toEqual({
        field: "name",
        level: "error",
        message: expect.stringMatching(/réservé/),
      });
    }
    expect(
      parameterProblems([
        { name: "Rbase", value: "1k" },
        { name: "RBASE", value: "2k" },
      ]),
    ).toEqual([
      null,
      { field: "name", level: "error", message: expect.stringMatching(/porte déjà ce nom/) },
    ]);
  });

  it("detects dependency cycles across parameters", () => {
    expect(
      parameterProblems([
        { name: "A", value: "{B}" },
        { name: "B", value: "A*2" },
      ]),
    ).toEqual([
      { field: "value", level: "error", message: expect.stringMatching(/A → B → A/) },
      { field: "value", level: "error", message: expect.stringMatching(/A → B → A/) },
    ]);
    expect(parameterProblems([{ name: "A", value: "A+1" }])).toEqual([
      { field: "value", level: "error", message: expect.stringMatching(/A → A/) },
    ]);
    expect(
      parameterProblems([
        { name: "A", value: "B" },
        { name: "B", value: "C" },
        { name: "C", value: "a" },
      ]).map((p) => p?.message),
    ).toEqual([
      expect.stringMatching(/A → B → C → A/),
      expect.stringMatching(/A → B → C → A/),
      expect.stringMatching(/A → B → C → A/),
    ]);
  });
});

describe("structure and result of a formula (#766)", () => {
  const known = new Set(["a", "b"]);

  it('refuses a "?" without its ":" and a wrong number of values', () => {
    for (const formula of ["1 ? 2", "a > 1 ? (1 ? 2) : 3"]) {
      expect(valueFormulaProblem(formula, known)?.message, formula).toMatch(/« \? » va avec/);
    }
    for (const formula of ["1 : 2", "1 ? 2 : 3 : 4", "(1 : 2)"]) {
      expect(valueFormulaProblem(formula, known)?.message, formula).toMatch(/près de « : »/);
    }
    expect(valueFormulaProblem("sqrt(4, 9)", known)?.message).toBe(
      "sqrt() attend 1 valeur(s) entre ses parenthèses, pas 2.",
    );
    expect(valueFormulaProblem("pow(2)", known)?.message).toMatch(/attend 2 .* pas 1/);
    expect(valueFormulaProblem("max(1)", known)?.message).toMatch(/attend 2 .* pas 1/);
    expect(valueFormulaProblem("max(1, a, 3)", known)).toBeNull();
    expect(valueFormulaProblem("!".repeat(5000) + "1", known)?.message).toMatch(/trop de/);
  });

  it("reports a parameter without a result once, not what reads it", () => {
    const params = [
      { name: "A", value: "2*B" },
      { name: "B", value: "sqrt(-1)" },
      { name: "C", value: "1/(D - 1k)" },
      { name: "D", value: "1k" },
      { name: "E", value: "1 ? 2 : 1/0" },
    ];
    expect(parameterProblems(params).map((p) => p?.message)).toEqual([
      undefined,
      expect.stringMatching(/pas de résultat/),
      expect.stringMatching(/pas de résultat/),
      undefined,
      undefined,
    ]);
    expect(Object.fromEntries(parameterValues(params))).toEqual({
      a: null,
      b: null,
      c: null,
      d: 1000,
      e: 2,
    });
  });

  it("computes a long chain, and leaves a loop or a wrong row unknown", () => {
    const chain = Array.from({ length: MAX_SCHEMATIC_PARAMETERS }, (_, i) => ({
      name: `p${i}`,
      value: i + 1 < MAX_SCHEMATIC_PARAMETERS ? `p${i + 1}` : "2k",
    }));
    expect(parameterProblems(chain).every((p) => p === null)).toBe(true);
    expect(parameterValues(chain).get("p0")).toBe(2000);
    const wrong = [
      { name: "A", value: "B" },
      { name: "B", value: "A" },
      { name: "C", value: "zz" },
      { name: "2x", value: "1" },
    ];
    expect([...parameterValues(wrong)]).toEqual([
      ["a", null],
      ["b", null],
      ["c", null],
    ]);
  });
});

describe("sourceFormulaProblem", () => {
  const values = new Map([["gain", 10]]);

  it("accepts what a B source can read, nodes and sources left to the backend", () => {
    for (const formula of [
      "v(in)*gain",
      "v( in , out ) + 2*i(V1)",
      "v(anywhere) > 0 ? sin(2*pi*50*time) : u(temper - 27)",
      "max(v(in), 0)",
      "v(v+) - v(-15) + v(v+, v-)/2", // signs in the names of the nodes (#741)
      "v(in)/(gain - 5)",
    ]) {
      expect(sourceFormulaProblem(formula, values), formula).toBeNull();
    }
  });

  it("refuses int(), max() of three values, and the errors of any formula", () => {
    const message = (formula: string) => sourceFormulaProblem(formula, values)?.message;
    expect(message("int(v(in))")).toMatch(/« int » n'est pas connu/);
    expect(message("max(v(a), v(b), 0)")).toMatch(/attend 2 .* pas 3/);
    expect(message("v(in) i(V1)")).toMatch(/près de « i\(V1\) »/);
    expect(message("2*zz")).toMatch(/« zz » n'est pas connu/);
    expect(message("v(in")).toMatch(/parenthèses/);
    expect(message("v(in) ? 1")).toMatch(/« \? » va avec/);
  });

  it("refuses a formula without a result whatever the simulation gives", () => {
    for (const formula of ["1/0", "v(out) + ln(0)", "v(in)/(gain - 10)", "sqrt(-gain)"]) {
      expect(sourceFormulaProblem(formula, values)?.message, formula).toMatch(/pas de résultat/);
    }
    expect(sourceFormulaProblem("v(in) > 0 ? 1 : 1/0", values)).toBeNull(); // may well be 1
  });
});

describe("M read as milli (#766)", () => {
  it("warns about the first number in M of a formula, with what was probably meant", () => {
    for (const [formula, suggestion] of [
      ["1M", "1Meg"],
      ["2*Rbase + 2.2M", "2.2Meg"],
      ["max(1k,.5M)", ".5Meg"],
      ["1e3M/2M", "1e3Meg"],
    ] as const) {
      expect(milliInFormula(formula), formula).toEqual({
        level: "warning",
        message: `« M » veut dire milli en SPICE. Pour méga, écris « ${suggestion} ».`,
      });
    }
  });

  it("says nothing about Meg, m, mil, or a name with an M", () => {
    for (const formula of ["1Meg", "1MEG", "1m", "1mil", "1MIL", "2*R1M", "M", "M2 + 1k", "_1M"]) {
      expect(milliInFormula(formula), formula).toBeNull();
    }
  });

  it("does not take the node of a probe for a number (#741)", () => {
    for (const formula of ["v(5M)", "v(-5M, +5M)", "1Meg*V( 5M )"]) {
      expect(milliInFormula(formula), formula).toBeNull();
    }
    expect(milliInFormula("v(5M)*2M")?.message).toMatch(/« 2Meg »/);
    // Not a probe: the end of a longer name.
    expect(milliInFormula("div(5M, 2)")?.message).toMatch(/« 5Meg »/);
  });

  it("warns about a parameter, a number or a formula", () => {
    const problems = parameterProblems([
      { name: "A", value: "1M" },
      { name: "B", value: "1MOhm" },
      { name: "C", value: "{2*A + 3M}" },
      { name: "D", value: "2*A" },
      { name: "E", value: "1Meg" },
    ]);
    expect(problems.map((p) => p && [p.field, p.level])).toEqual([
      ["value", "warning"],
      ["value", "warning"],
      ["value", "warning"],
      null,
      null,
    ]);
    expect(problems.map((p) => p?.message.match(/écris « (.*) »/)?.[1])).toEqual([
      "1Meg",
      "1MegOhm",
      "3Meg",
      undefined,
      undefined,
    ]);
  });

  it("never hides an error of the same row", () => {
    expect(
      parameterProblems([
        { name: "A", value: "B + 1M" },
        { name: "B", value: "A" },
        { name: "C", value: "1M + zz" },
        { name: "2x", value: "1M" },
      ]).map((p) => p?.level),
    ).toEqual(["error", "error", "error", "error"]);
  });
});

describe("EditorDoc parameter helpers", () => {
  it("adds, updates, removes parameters and counts in isEmptyDoc", () => {
    let doc = emptyDoc();
    expect(isEmptyDoc(doc)).toBe(true);
    doc = addSchematicParameter(doc);
    expect(doc.parameters).toEqual([{ name: "P1", value: "1k" }]);
    expect(isEmptyDoc(doc)).toBe(false);

    expect(updateSchematicParameter(doc, 0, { name: "P1" })).toBe(doc);
    expect(updateSchematicParameter(doc, 5, { name: "X" })).toBe(doc);
    doc = updateSchematicParameter(doc, 0, { name: "Rbase", value: "2k" });
    expect(doc.parameters).toEqual([{ name: "Rbase", value: "2k" }]);

    expect(removeSchematicParameter(doc, 5)).toBe(doc);
    doc = removeSchematicParameter(doc, 0);
    expect(doc.parameters).toEqual([]);
    expect(isEmptyDoc(doc)).toBe(true);
  });

  it("preserves parameters across pasteClip, turnClip, and deleteItems", () => {
    const added = addComponent(emptyDoc(), {
      type: "resistor",
      position: { x: 0, y: 0 },
      rotation: 0,
      mirror: false,
    });
    const doc = addSchematicParameter(added.doc, { name: "Rbase", value: "1k" });
    const clip = turnClip(copyItems(doc, new Set([added.id])), { x: 0, y: 0 }, "rotate");
    expect(clip.parameters).toEqual([]);
    const pasted = pasteClip(doc, clip, { x: 4, y: 0 });
    expect(pasted.doc.parameters).toEqual([{ name: "Rbase", value: "1k" }]);
    const afterDelete = deleteItems(pasted.doc, new Set(pasted.ids));
    expect(afterDelete.parameters).toEqual([{ name: "Rbase", value: "1k" }]);
  });
});

describe("limits of the schematic files (#766)", () => {
  it("reports a name or a value too long", () => {
    const long = "1".repeat(MAX_PARAM_LENGTH + 1);
    expect(
      parameterProblems([
        { name: `a${long}`, value: "1" },
        { name: "P2", value: long },
        { name: "P3", value: "1k" },
      ]),
    ).toEqual([
      { field: "name", level: "error", message: expect.stringMatching(/trop long/) },
      { field: "value", level: "error", message: expect.stringMatching(/trop long/) },
      null,
    ]);
  });

  it("adds no more parameters than a file may hold", () => {
    let doc = emptyDoc();
    for (let i = 0; i < MAX_SCHEMATIC_PARAMETERS; i++) doc = addSchematicParameter(doc);
    expect(doc.parameters).toHaveLength(MAX_SCHEMATIC_PARAMETERS);
    expect(reopenProblem(serializeDoc(doc))).toBeNull();
    expect(addSchematicParameter(doc)).toBe(doc);
  });
});
