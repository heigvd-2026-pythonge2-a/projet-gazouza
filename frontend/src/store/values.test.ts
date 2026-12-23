import { describe, expect, it } from "vitest";

import { addComponent, emptyDoc, renameComponent, setParam, type EditorDoc } from "./document";
import { pwlDoc } from "../test/longPwl";
import { MAX_PARAM_LENGTH } from "./fileFormat";
import { getDef, paletteGroups } from "./library";
import { componentProblems, invalidValues, paramProblem, valueProblem } from "./values";

describe("valueProblem", () => {
  it("accepts SPICE numbers, with a suffix and a unit, in any case", () => {
    for (const v of [
      "1",
      "4.7k",
      "10u",
      ".5",
      "-3",
      "1e3",
      "2.2Meg",
      "1kOhm",
      "10uF",
      "5 ",
      "1MEG",
    ]) {
      expect(valueProblem(v), v).toBeNull();
    }
  });

  it("refuses an empty field, text, and a double suffix", () => {
    expect(valueProblem("")).toEqual({ level: "error", message: "La valeur est obligatoire." });
    for (const v of ["abc", "1kk", "10 ohms", "4k7", "k1"]) {
      expect(valueProblem(v)?.level, v).toBe("error");
      expect(valueProblem(v)?.message, v).toMatch(/1k, 10u, 2.2Meg/);
    }
  });

  it("suggests the decimal point for a comma", () => {
    expect(valueProblem("1,5k")).toEqual({
      level: "error",
      message: "Le séparateur décimal est le point, pas la virgule : écris « 1.5k ».",
    });
  });

  it("warns about M (milli) and about F (femto) for a capacitance", () => {
    expect(valueProblem("1M")).toEqual({
      level: "warning",
      message: "« M » veut dire milli en SPICE. Pour méga, écris « 1Meg ».",
    });
    expect(valueProblem("1m")).toBeNull();
    expect(valueProblem("1F", "F")?.level).toBe("warning");
    expect(valueProblem("1F", "Hz")).toBeNull();
    expect(valueProblem("10uF", "F")).toBeNull();
  });

  it("accepts the default value of every parameter of the library", () => {
    for (const group of paletteGroups()) {
      for (const def of group.defs) {
        for (const p of def.params) {
          expect(paramProblem(def.type, p, p.default), `${def.type}.${p.name}`).toBeNull();
        }
      }
    }
  });
});

describe("invalidValues", () => {
  it("lists the errors of the document, not the warnings", () => {
    const added = addComponent(emptyDoc(), {
      type: "resistor",
      position: { x: 0, y: 0 },
      rotation: 0,
      mirror: false,
    });
    expect(invalidValues(added.doc)).toEqual([]);
    expect(invalidValues(setParam(added.doc, added.id, "resistance", "1M"))).toEqual([]);
    expect(invalidValues(setParam(added.doc, added.id, "resistance", "{1M}"))).toEqual([]);
    expect(invalidValues(setParam(added.doc, added.id, "resistance", "abc"))).toEqual([
      {
        comp: added.id,
        name: "R1",
        param: "resistance",
        label: "Résistance",
        message: expect.stringMatching(/non reconnue/),
      },
    ]);
  });
});

describe("componentProblems", () => {
  const place = (doc: EditorDoc, type: string) =>
    addComponent(doc, { type, position: { x: 0, y: 0 }, rotation: 0, mirror: false });

  it("finds nothing in a document with default values", () => {
    const r = place(emptyDoc(), "resistor");
    const g = place(r.doc, "ground");
    expect(componentProblems(place(g.doc, "label").doc)).toEqual([]);
  });

  it("gives one problem per component, errors before warnings", () => {
    const r = place(emptyDoc(), "resistor");
    const c = place(r.doc, "capacitor");
    let doc = setParam(c.doc, r.id, "resistance", "1M");
    doc = setParam(doc, c.id, "capacitance", "abc");
    expect(componentProblems(doc)).toEqual([
      {
        comp: r.id,
        param: "resistance",
        level: "warning",
        message: expect.stringMatching(/milli/),
      },
      {
        comp: c.id,
        param: "capacitance",
        level: "error",
        message: expect.stringMatching(/non reconnue/),
      },
    ]);
    // A wrong name comes before a warning on the value, and is reported with no parameter.
    expect(componentProblems(renameComponent(doc, r.id, "X1"))[0]).toEqual({
      comp: r.id,
      param: null,
      level: "error",
      message: "Le nom doit commencer par « R ».",
    });
  });

  it("checks the node name of a label", () => {
    const l = place(emptyDoc(), "label");
    expect(componentProblems(setParam(l.doc, l.id, "net", "n3"))).toEqual([
      { comp: l.id, param: "net", level: "error", message: expect.stringMatching(/réservé/) },
    ]);
  });
});

describe("paramProblem", () => {
  it("checks numbers, the node name of a label, and never a choice", () => {
    const [resistance] = getDef("resistor").params;
    const [net] = getDef("label").params;
    const waveform = getDef("voltage_source").params.find((p) => p.kind === "choice");
    expect(paramProblem("resistor", resistance!, "10l")?.level).toBe("error");
    expect(paramProblem("resistor", resistance!, "10k")).toBeNull();
    expect(paramProblem("label", net!, "n1")?.message).toMatch(/réservé/);
    expect(paramProblem("label", net!, "out")).toBeNull();
    expect(paramProblem("voltage_source", waveform!, "")).toBeNull();
  });

  it("lets the initial voltage of a label be empty, but not wrong (#653)", () => {
    const ic = getDef("label").params.find((p) => p.name === "ic");
    expect(ic?.optional).toBe(true);
    expect(paramProblem("label", ic!, "")).toBeNull();
    expect(paramProblem("label", ic!, "1u")).toBeNull();
    expect(paramProblem("label", ic!, "cinq")?.level).toBe("error");
    expect(paramProblem("label", ic!, "{Rbase}", [{ name: "Rbase", value: "5" }])?.level).toBe(
      "error",
    );
  });

  it("accepts braced formulas of schematic parameters on components (#612)", () => {
    const [resistance] = getDef("resistor").params;
    const params = [{ name: "Rbase", value: "1k" }];
    expect(paramProblem("resistor", resistance!, "{2*Rbase}", params)).toBeNull();
    expect(paramProblem("resistor", resistance!, "{2*rbase}", params)).toBeNull();
    expect(paramProblem("resistor", resistance!, "{2*Rbase}")?.level).toBe("error");
    expect(paramProblem("resistor", resistance!, "{2*v(out)}", params)?.level).toBe("error");
  });

  it("warns about M (milli) in a formula too, unless the formula is wrong (#766)", () => {
    const [resistance] = getDef("resistor").params;
    const params = [{ name: "R1M", value: "1k" }];
    expect(paramProblem("resistor", resistance!, "{R1M + 1M}", params)).toEqual({
      level: "warning",
      message: "« M » veut dire milli en SPICE. Pour méga, écris « 1Meg ».",
    });
    expect(paramProblem("resistor", resistance!, "{2*R1M}", params)).toBeNull();
    expect(paramProblem("resistor", resistance!, "{1M*zz}", params)?.level).toBe("error");
    // The formula of a B source too.
    for (const type of ["behavioral_voltage", "behavioral_current"]) {
      const expression = getDef(type).params.find((p) => p.kind === "expression")!;
      expect(paramProblem(type, expression, "1M*v(in)")?.level, type).toBe("warning");
      expect(paramProblem(type, expression, "1Meg*v(n1M)"), type).toBeNull();
      expect(paramProblem(type, expression, "1M*"), type).toMatchObject({ level: "error" });
      expect(paramProblem(type, expression, ""), type).toBeNull(); // the backend reports it
    }
  });

  it("checks the formula of a B source with the parameters of the schematic (#766)", () => {
    const expression = getDef("behavioral_voltage").params.find((p) => p.kind === "expression")!;
    const problem = (text: string) =>
      paramProblem("behavioral_voltage", expression, text, [{ name: "gain", value: "10" }]);
    expect(problem("gain*v(in)")).toBeNull();
    expect(problem("gains*v(in)")?.message).toMatch(/« gains » n'est pas connu/);
    expect(problem("v(in)/(gain - 10)")?.message).toMatch(/pas de résultat/);
  });
});

describe("values above zero (#766)", () => {
  const problem = (type: string, name: string, value: string) => {
    const p = getDef(type).params.find((x) => x.name === name)!;
    return paramProblem(type, p, value, [
      { name: "Rbase", value: "1k" },
      { name: "wrong", value: "1/0" },
    ]);
  };

  it("refuses zero and less where ngspice needs more", () => {
    for (const [type, name] of [
      ["resistor", "resistance"],
      ["capacitor", "capacitance"],
      ["inductor", "inductance"],
      ["voltage_source", "frequency"],
      ["current_source", "frequency"],
      ["zener_ideal", "vz"],
      ["transformer", "ratio"],
      ["transformer", "inductance"],
    ] as const) {
      for (const value of ["0", "-1", "-1M", "0k"]) {
        expect(problem(type, name, value), `${type}.${name} = ${value}`).toEqual({
          level: "error",
          message: "La valeur doit être plus grande que zéro.",
        });
      }
      expect(problem(type, name, "1"), `${type}.${name}`).toBeNull();
    }
    expect(problem("voltage_source", "dc", "0")).toBeNull();
    expect(problem("voltage_source", "dc", "{-Rbase}")).toBeNull();
  });

  it("says what a formula gives", () => {
    expect(problem("resistor", "resistance", "{Rbase - 1k}")?.message).toBe(
      "La formule donne 0 : la valeur doit être plus grande que zéro.",
    );
    expect(problem("resistor", "resistance", "{-Rbase/3}")?.message).toMatch(/donne -333.3 :/);
    expect(problem("resistor", "resistance", "{1/0}")?.message).toMatch(/pas de résultat/);
    // The parameter already has its own error.
    expect(problem("resistor", "resistance", "{2*wrong}")).toBeNull();
  });
});

describe("texts too long for a schematic file (#766)", () => {
  const points = getDef("voltage_source").params.find((p) => p.kind === "points")!;

  it("says it while typing, with the limit of the files", () => {
    expect(paramProblem("voltage_source", points, "1".repeat(MAX_PARAM_LENGTH))).toBeNull();
    const problem = paramProblem("voltage_source", points, "1".repeat(MAX_PARAM_LENGTH + 1));
    expect(problem?.level).toBe("error");
    expect(problem?.message).toMatch(/trop long.*100.001 caractères, 100.000 au plus/);
  });

  it("covers the values and the node names too", () => {
    const long = "1".repeat(MAX_PARAM_LENGTH + 1);
    const [resistance] = getDef("resistor").params;
    const [net] = getDef("label").params;
    expect(paramProblem("resistor", resistance!, long)?.message).toMatch(/trop long/);
    expect(paramProblem("label", net!, `a${long}`)?.message).toMatch(/trop long/);
  });

  it("shows on the schematic", () => {
    expect(componentProblems(pwlDoc("1".repeat(MAX_PARAM_LENGTH + 1)))).toEqual([
      { comp: "c1", param: "points", level: "error", message: expect.stringMatching(/trop long/) },
    ]);
  });
});
