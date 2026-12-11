import { describe, expect, it } from "vitest";

import { translateDiagnostic, translateImportDiagnostic } from "./diagnostics";
import { DICTIONARIES } from "./translate";

// The `variant` of every message of the LTspice import, as listed in
// backend/tests/test_api_import.py (CHANGED_VARIANTS, SKIPPED_VARIANTS, UNREADABLE_VARIANTS).
const IMPORT_VARIANTS = [
  "param_unresolved",
  "params_replaced",
  "renamed_taken",
  "renamed_prefix",
  "node_renamed",
  "label_on_ground",
  "labels_merged",
  "inductor_rser",
  "spice_line_ignored",
  "opamp_generic",
  "no_value",
  "cycles_ignored",
  "model_generic",
  "model_replaced",
  "model_closest",
  "ic_part_ignored",
  "ic_unknown_node",
  "zener_ideal",
  "zener_ideal_name",
  "tran_start_ignored",
  "opamp_pinout",
  "directive_ignored",
  "directive_unreadable",
  "several_analyses",
  "dc_linear_only",
  "dc_temperature",
  "dc_first_sweep",
  "ac_sweep_unsupported",
  "ac_bad_range",
  "ac_per_decade",
  "ac_no_source",
  "ac_many_sources",
  "unknown_symbol",
  "bad_orientation",
  "unsupported_waveform",
  "controlled_value",
  "controlling_source",
  "too_large",
  "bad_coordinates",
  "not_asc",
  "incomplete_wire",
  "incomplete_flag",
  "incomplete_symbol",
];
const WITH_COUNT = new Set(["label_on_ground", "opamp_pinout"]);

type Params = Record<string, string | number>;

describe("LTspice import diagnostics (#521)", () => {
  it("has an English message for every variant sent by the backend", () => {
    for (const variant of IMPORT_VARIANTS) {
      const params: Params = WITH_COUNT.has(variant) ? { variant, count: 2 } : { variant };
      const key = Object.keys(DICTIONARIES.en).find((k) =>
        k.startsWith(`diag.IMPORT.${variant.replace(/_(\w)/g, (_, c: string) => c.toUpperCase())}`),
      );
      // Give every placeholder of the entry a value, as the backend does.
      const template = key ? DICTIONARIES.en[key as keyof typeof DICTIONARIES.en] : "";
      for (const [, name = ""] of template.matchAll(/\{(\w+)\}/g))
        params[name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)] = "x";
      expect(translateImportDiagnostic("fr", params, "en"), variant).not.toBe("fr");
    }
  });

  it("rebuilds the backend's French text from the params", () => {
    // Messages copied from backend/app/importers/asc.py for these params.
    const cases: { message: string; params: Params }[] = [
      {
        message: "7 est renommé R7 : en SPICE, le nom de ce composant doit commencer par R.",
        params: { variant: "renamed_prefix", name: "7", new_name: "R7", prefix: "R" },
      },
      {
        message:
          "Étiquettes « A », « B » reliées à la masse : LTspice appelle ce nœud 0, elles " +
          "deviennent des masses.",
        params: { variant: "label_on_ground", names: "A, B", count: 2 },
      },
      {
        message:
          "Q1 : le modèle LTspice « (aucun) » est remplacé par le modèle générique Psice Q_NPN_GP.",
        params: { variant: "model_generic", name: "Q1", ltspice_model: "", model: "Q_NPN_GP" },
      },
      {
        message:
          "Analyse .ac « oct 10 » : Psice compte les points par décade, elle devient 34 points " +
          "par décade.",
        params: { variant: "ac_per_decade", sweep: "oct", points: "10", per_decade: 34 },
      },
    ];
    for (const { message, params } of cases) {
      expect(translateImportDiagnostic("?", params, "fr")).toBe(message);
    }
  });

  it("translates warnings and errors of the import in English", () => {
    expect(
      translateDiagnostic(
        {
          code: "IMPORT_CHANGED",
          message: "Étiquette « out » reliée à la masse…",
          params: { variant: "label_on_ground", names: "out", count: 1 },
        },
        "en",
      ),
    ).toBe(
      'Label "out" is connected to ground: LTspice calls this node 0, so it becomes a ground.',
    );
    expect(
      translateDiagnostic(
        {
          code: "IMPORT_CHANGED",
          message: "U1 : les broches…",
          params: { variant: "opamp_pinout", name: "U1", pins: "+, -", count: 2, symbol: "LT1" },
        },
        "en",
      ),
    ).toContain("U1: pins +, - are not connected");
    expect(
      translateDiagnostic(
        {
          code: "IMPORT_SKIPPED",
          message: "Le symbole « triode » (U1) n'est pas pris en charge par Psice.",
          params: { variant: "unknown_symbol", symbol: "triode", name: "U1" },
        },
        "en",
      ),
    ).toBe('The symbol "triode" (U1) is not supported by Psice.');
    expect(
      translateDiagnostic(
        {
          code: "IMPORT_UNREADABLE",
          message: "Ligne 3 : fil incomplet.",
          params: { variant: "incomplete_wire", line: 3 },
        },
        "en",
      ),
    ).toBe("Line 3: incomplete wire.");
  });

  it("keeps the French message when it cannot translate", () => {
    const message = "Message d'un ancien backend.";
    expect(translateDiagnostic({ code: "IMPORT_CHANGED", message }, "en")).toBe(message);
    expect(
      translateDiagnostic(
        { code: "IMPORT_CHANGED", message, params: { variant: "new_case" } },
        "en",
      ),
    ).toBe(message);
    // Known variant, but a placeholder value is missing: no raw "{name}" in the text.
    expect(
      translateDiagnostic(
        { code: "IMPORT_SKIPPED", message, params: { variant: "unknown_symbol", name: "U1" } },
        "en",
      ),
    ).toBe(message);
    expect(translateDiagnostic({ code: "IMPORT_CHANGED", message, params: {} }, "fr")).toBe(
      message,
    );
  });

  it("keeps the French and English entries in step", () => {
    const keys = (locale: "fr" | "en") =>
      Object.keys(DICTIONARIES[locale]).filter((key) => key.startsWith("diag.IMPORT."));
    expect(keys("en")).toEqual(keys("fr"));
  });
});

describe("parameter sweep diagnostics (#608)", () => {
  const message = "Message du backend.";
  const step = (params: Record<string, string | number>) =>
    translateDiagnostic({ code: "STEP_INVALID", message, params }, "en");

  it("translates each case of STEP_INVALID in English", () => {
    expect(step({ variant: "component_not_found", component_id: "c9" })).toBe(
      "The swept component does not exist: choose it again in the analysis window.",
    );
    expect(step({ variant: "not_steppable", name: "D1" })).toBe(
      "D1 has no value to sweep: choose a resistor, a capacitor, an inductor or a DC source.",
    );
    expect(step({ variant: "dc_source", name: "V1" })).toBe(
      "V1 is already the source swept by the DC analysis: sweep another component, or every curve would be the same.",
    );
    expect(step({ variant: "too_many_values", count: 250, max: 100 })).toBe(
      "The sweep gives 250 values: 100 at most. Narrow the range or reduce the number of points.",
    );
  });

  it("keeps the backend's message for the bounds and unknown cases", () => {
    expect(step({ variant: "bad_values", detail: "x" })).toBe(message);
    expect(step({ variant: "not_steppable" })).toBe(message);
  });
});
