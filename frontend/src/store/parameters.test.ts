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
  definedParameterNames,
  formulaNames,
  milliInFormula,
  nextParameterName,
  parameterFormula,
  parameterProblems,
  removeSchematicParameter,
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
    expect(definedParameterNames(params)).toEqual(new Set(["r2", "rbase", "r3"]));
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
    for (const reserved of ["pi", "SIN", "time", "u"]) {
      expect(parameterProblems([{ name: reserved, value: "1" }])[0]).toEqual({
        field: "name",
        level: "error",
        message: expect.stringMatching(/fonction ou d'une constante/),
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
