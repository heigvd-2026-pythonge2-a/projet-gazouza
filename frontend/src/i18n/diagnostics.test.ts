import { describe, expect, it } from "vitest";

import { formatByteSize, translateDiagnostic, translateImportDiagnostic } from "./diagnostics";
import type { MessageKey } from "./locales/fr";
import { DICTIONARIES, translate } from "./translate";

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
  "opamp_extra_pin",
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
  "coupled_transformer",
  "coupling_rounded",
  "coupling_weak",
  "coupling_many",
  "coupling_taken",
  "unknown_symbol",
  "bad_orientation",
  "unsupported_waveform",
  "controlled_value",
  "controlling_missing",
  "controlling_source",
  "behavioral_value",
  "behavioral_missing",
  "too_large",
  "bad_coordinates",
  "not_asc",
  "incomplete_wire",
  "incomplete_flag",
  "incomplete_symbol",
];
const WITH_COUNT = new Set(["label_on_ground", "opamp_pinout", "opamp_extra_pin"]);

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
        message: "Le nœud « 15 » est renommé « N_15 » (nom refusé par Psice ou déjà pris).",
        params: { variant: "node_renamed", node: "15", new_name: "N_15" },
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
      {
        message:
          "U1 : l'ampli-op de Psice n'a pas les broches COMP1, COMP2 de LTspice. Ce qui y est " +
          "branché n'a plus d'effet sur lui.",
        params: { variant: "opamp_extra_pin", name: "U1", pins: "COMP1, COMP2", count: 2 },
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
    const extraPins = (pins: string, count: number) =>
      translateImportDiagnostic("?", { variant: "opamp_extra_pin", name: "U1", pins, count }, "en");
    expect(extraPins("SHDN", 1)).toContain("does not have the SHDN pin of LTspice");
    expect(extraPins("COMP1, COMP2", 2)).toContain("does not have the COMP1, COMP2 pins of");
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

describe("points of a PWL source (#616)", () => {
  const subject = { subject_kind: "named", subject_name: "V1" };
  const cases: [Record<string, string | number>, string, string][] = [
    [
      { variant: "points_value", value: "five" },
      'V1: "five" is not a number.',
      "V1 : « five » n'est pas un nombre.",
    ],
    [
      { variant: "points_odd", count: 3 },
      'V1: 3 numbers: points are "time value" pairs, so the count must be even.',
      "V1 : 3 nombres : il faut des couples « temps valeur », donc un nombre pair.",
    ],
    [
      { variant: "points_negative", value: "-1m" },
      'V1: the first time ("-1m") is negative: the simulation starts at 0.',
      "V1 : le premier temps (« -1m ») est négatif : la simulation commence à 0.",
    ],
    [
      { variant: "points_order", before: "2m", after: "1m" },
      'V1: times must increase: "1m" comes after "2m".',
      "V1 : les temps doivent croître : « 1m » vient après « 2m ».",
    ],
    [
      { variant: "points_too_many", count: 1001, max: 1000 },
      "V1: 1001 points, at most 1000.",
      "V1 : 1001 points, 1000 au plus.",
    ],
  ];

  it("translates each case, and the French key is the backend's message", () => {
    for (const [params, english, french] of cases) {
      const diagnostic = { code: "BAD_VALUE", message: french, params: { ...subject, ...params } };
      expect(translateDiagnostic(diagnostic, "en")).toBe(english);
      const name = String(params.variant).replace(/^points_(\w)/, (_, c: string) =>
        c.toUpperCase(),
      );
      const key = `diag.BAD_VALUE.points${name.replace(/_(\w)/g, (_, c: string) => c.toUpperCase())}`;
      expect(translate("fr", key as MessageKey, { subject: "V1", ...params })).toBe(french);
    }
  });

  it("keeps the French message when a value is missing", () => {
    const message = "V1 : les temps doivent croître.";
    const params = { ...subject, variant: "points_order", before: "2m" };
    expect(translateDiagnostic({ code: "BAD_VALUE", message, params }, "en")).toBe(message);
  });
});

describe("formula of a B source (#614)", () => {
  const subject = { subject_kind: "named", subject_name: "B1" };
  const cases: [Record<string, string>, string, string][] = [
    [
      { variant: "expression_char", char: "{" },
      'B1: the character "{" has no place in a formula.',
      "B1 : le caractère « { » n'a pas sa place dans une formule.",
    ],
    [
      { variant: "expression_parens" },
      "B1: the parentheses do not pair up.",
      "B1 : les parenthèses ne vont pas par paires.",
    ],
    [
      { variant: "expression_probe", probe: "v(a, b, c)" },
      'B1: "v(a, b, c)": v() takes one or two nodes.',
      "B1 : « v(a, b, c) » : v() prend un ou deux nœuds.",
    ],
    [
      { variant: "expression_node", node: "sortie" },
      'B1: the node "sortie" does not exist: name it with a label.',
      "B1 : le nœud « sortie » n'existe pas : nomme-le avec une étiquette.",
    ],
    [
      { variant: "expression_source", probe: "i(R1)" },
      'B1: "i(R1)": i() takes the name of a voltage source of the schematic.',
      "B1 : « i(R1) » : i() prend le nom d'une source de tension du schéma.",
    ],
    [
      { variant: "expression_name", name: "x" },
      'B1: "x" is not known in a formula.',
      "B1 : « x » n'est pas connu dans une formule.",
    ],
    [{ variant: "expression_empty" }, "B1: the formula is empty.", "B1 : la formule est vide."],
    [
      { variant: "expression_syntax", near: "+" },
      'B1: the formula is badly built near "+": put an operator (+, -, *, /…) between two terms, and a term after each operator.',
      "B1 : la formule est mal construite près de « + » : il faut un opérateur (+, -, *, /…) entre deux termes, et un terme après chaque opérateur.",
    ],
    [
      { variant: "expression_number", number: "2pi" },
      'B1: "2pi": a number can only be followed by a prefix (k, m, u, meg…); to multiply, write * (2*pi).',
      "B1 : « 2pi » : un nombre ne peut être suivi que d'un préfixe (k, m, u, meg…) ; pour multiplier, écris * (2*pi).",
    ],
    [
      { variant: "expression_huge", number: "1e32 V" },
      "B1: the formula reaches 1e32 V during the simulation, which makes no sense. It divides by zero, takes the logarithm of zero or grows without limit: bound its value, for example 1/max(v(in), 1m).",
      "B1 : la formule atteint 1e32 V pendant la simulation, ce qui n'a pas de sens. Elle divise par zéro, prend le logarithme de zéro ou grandit sans limite : borne sa valeur, par exemple 1/max(v(in), 1m).",
    ],
    [
      { variant: "expression_domain", name: "ln" },
      "B1: the formula may be the cause, because ln() has no result for some values. It must be computable at any time, and also at 0 V, where ngspice starts: bound the value, for example ln(max(v(in), 1u)).",
      "B1 : la formule est peut-être la cause, car ln() n'a pas de résultat pour toutes les valeurs. Elle doit pouvoir se calculer à tout instant, et aussi à 0 V, d'où part ngspice : borne la valeur, par exemple ln(max(v(in), 1u)).",
    ],
  ];

  it.each(cases)("translates %o", (params, english, french) => {
    const diagnostic = { code: "BAD_VALUE", message: french, params: { ...subject, ...params } };
    expect(translateDiagnostic(diagnostic, "en")).toBe(english);
    expect(translateDiagnostic(diagnostic, "fr")).toBe(french);
  });

  it("keeps the French message when a value is missing or the variant is unknown", () => {
    const message = "B1 : le nœud n'existe pas.";
    for (const variant of ["expression_node", "expression_other"]) {
      const params = { ...subject, variant };
      expect(translateDiagnostic({ code: "BAD_VALUE", message, params }, "en")).toBe(message);
    }
  });
});

describe("noise analysis diagnostics (#610)", () => {
  const message = "Message du backend.";
  const noise = (params: Record<string, string | number>) =>
    translateDiagnostic({ code: "NOISE_INVALID", message, params }, "en");

  it("translates each case of NOISE_INVALID in English", () => {
    expect(noise({ variant: "output_pin" })).toBe(
      "The output or reference pin no longer exists: choose it again in the analysis window.",
    );
    expect(
      translateDiagnostic(
        { code: "SIMULATION_FAILED", message, params: { variant: "noise_missing" } },
        "en",
      ),
    ).toBe("ngspice did not give the noise.");
    expect(noise({ variant: "range", start: 1000, stop: 10 })).toMatch(
      /^The start frequency \(1 ?kHz\) must be lower than the stop frequency \(10 ?Hz\)\.$/,
    );
    for (const variant of ["input_source", "ground", "same_net", "step"]) {
      expect(noise({ variant })).not.toBe(message);
    }
  });

  it("keeps the backend's message for an unknown case", () => {
    expect(noise({ variant: "new_case" })).toBe(message);
    expect(noise({ variant: "range" })).toBe(message);
  });
});

describe("transfer function diagnostics (#609)", () => {
  const message = "Message du backend.";
  const tf = (params: Record<string, string | number>) =>
    translateDiagnostic({ code: "TF_INVALID", message, params }, "en");

  it("translates each case of TF_INVALID in English", () => {
    expect(tf({ variant: "output_pin" })).toBe(
      "The output or reference pin no longer exists: choose it again in the analysis window.",
    );
    expect(tf({ variant: "same_net" })).toBe(
      "The reference is on the same node as the output: choose a pin of another node.",
    );
    for (const variant of ["input_source", "output_source", "ground", "step"]) {
      expect(tf({ variant })).not.toBe(message);
    }
  });

  it("keeps the backend's message for an unknown case", () => {
    expect(tf({ variant: "new_case" })).toBe(message);
  });

  it("translates a transfer function that ngspice did not give", () => {
    const params = { variant: "tf_missing" };
    expect(translateDiagnostic({ code: "SIMULATION_FAILED", message, params }, "en")).toBe(
      "ngspice did not give the transfer function.",
    );
  });
});

describe("values written as a formula and parameters (#612)", () => {
  it("translates a value that reads a voltage", () => {
    const params = {
      subject_kind: "named",
      subject_name: "R1",
      variant: "expression_probe_value",
      probe: "v(out)",
    };
    expect(translateDiagnostic({ code: "BAD_VALUE", message: "fr", params }, "en")).toBe(
      'R1: "v(out)": a value is computed before the simulation and cannot read a voltage or a current; for that, use a formula source (B).',
    );
  });

  const parameter = (params: Record<string, string>) =>
    translateDiagnostic({ code: "BAD_PARAMETER", message: "Message du backend.", params }, "en");

  it("translates each case of BAD_PARAMETER in English", () => {
    expect(parameter({ parameter: "2x", variant: "name" })).toBe(
      'Parameter "2x": a name is made of letters, digits and _, starting with a letter or _.',
    );
    expect(parameter({ parameter: "pi", variant: "reserved" })).toBe(
      'Parameter "pi": this name is reserved (function, constant of the formulas or word of the simulator).',
    );
    expect(parameter({ parameter: "RBASE", variant: "duplicate" })).toBe(
      'Parameter "RBASE": another parameter already has this name (case does not matter).',
    );
    expect(parameter({ parameter: "A", variant: "cycle", cycle: "A → B → A" })).toBe(
      "The parameters A → B → A depend on each other: none of them can be computed.",
    );
    expect(parameter({ parameter: "A", variant: "expression_name", name: "zz" })).toBe(
      'Parameter "A": "zz" is not known in a formula.',
    );
  });

  it("keeps the backend's message when a value is missing or the case is unknown", () => {
    expect(parameter({ variant: "cycle" })).toBe("Message du backend.");
    expect(parameter({ variant: "name" })).toBe("Message du backend.");
    expect(parameter({ parameter: "A", variant: "other" })).toBe("Message du backend.");
  });

  it("matches the backend's French messages", () => {
    expect(translate("fr", "diag.BAD_PARAMETER.cycle", { cycle: "A → A" })).toBe(
      "Les paramètres A → A dépendent les uns des autres : aucun ne peut être calculé.",
    );
  });
});

describe("values and formulas checked before the simulation (#765)", () => {
  const english = (code: string, params: Record<string, string | number>) =>
    translateDiagnostic({ code, message: "Message du backend.", params }, "en");
  const r1 = { subject_kind: "named", subject_name: "R1" };

  it("translates a value of zero or less", () => {
    const param = { comp_type: "resistor", param: "resistance", param_label: "Résistance" };
    expect(english("BAD_VALUE", { ...r1, ...param, variant: "positive", value: "{a} = 0" })).toBe(
      'R1: "Resistance" only accepts a value above zero, not "{a} = 0".',
    );
    const width = { comp_type: "voltage_source", param: "width", param_label: "Durée haute" };
    const v1 = { subject_kind: "named", subject_name: "V1" };
    expect(english("BAD_VALUE", { ...v1, ...width, variant: "negative", value: "-1m" })).toBe(
      'V1: "Pulse width" does not accept a negative value ("-1m").',
    );
    expect(english("STEP_INVALID", { variant: "not_positive", name: "R1" })).toBe(
      "R1 can only take values above zero: change those of the sweep.",
    );
  });

  it("translates the errors of a formula", () => {
    const args = { variant: "expression_args", name: "pow", expected: "2", found: "1" };
    const pulse = { variant: "pulse_period", comp: "V1", duration: 0.0015, period: 0.001 };
    expect(english("BAD_VALUE", pulse)).toMatch(/^V1: the pulse .*: 1\.5 ms\).*period \(1 ms\)/);
    expect(english("BAD_VALUE", { ...r1, ...args })).toBe(
      "R1: pow() takes 2 value(s) between its brackets, not 1.",
    );
    expect(english("BAD_VALUE", { ...r1, variant: "expression_ternary" })).toMatch(/^R1: a "\?"/);
    expect(english("BAD_VALUE", { ...r1, variant: "expression_deep" })).toMatch(
      /too many brackets/,
    );
    expect(english("BAD_PARAMETER", { parameter: "P", variant: "expression_result" })).toMatch(
      /^Parameter "P": the calculation has no result/,
    );
  });

  it('translates "M" in a parameter of the schematic', () => {
    expect(english("MILLI_SUFFIX", { parameter: "P", value: "1M", mega: "1Meg" })).toBe(
      'Parameter "P": "1M" means "milli" in SPICE. For "mega", write "1Meg".',
    );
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

  it("translates impossible bounds and a count too large to be given (#766)", () => {
    expect(step({ variant: "bad_values", detail: "Le pas…" })).toMatch(/^This sweep is impossible/);
    expect(step({ variant: "too_many_values", max: 100 })).toBe(
      "The sweep gives far too many values: 100 at most. Narrow the range or reduce the number of points.",
    );
  });

  it("keeps the backend's message for unknown cases", () => {
    expect(step({ variant: "not_steppable" })).toBe(message);
  });
});

describe("memory size formatting (#701)", () => {
  it("formats byte sizes in French with o/Kio/Mio/Gio/Tio and comma decimals", () => {
    expect(formatByteSize(512, "fr")).toBe("512 o");
    expect(formatByteSize(2 * 1024 * 1024 * 1024, "fr")).toBe("2 Gio");
    expect(formatByteSize(1.5 * 1024 * 1024, "fr")).toBe("1,5 Mio");
    expect(formatByteSize(Math.round(2.9 * 1024 * 1024 * 1024), "fr")).toBe("2,9 Gio");
    expect(formatByteSize(1024 ** 5, "fr")).toBe("> 1 024 Tio");
  });

  it("formats byte sizes in English with B/KiB/MiB/GiB/TiB and dot decimals", () => {
    expect(formatByteSize(512, "en")).toBe("512 B");
    expect(formatByteSize(2 * 1024 * 1024 * 1024, "en")).toBe("2 GiB");
    expect(formatByteSize(1.5 * 1024 * 1024, "en")).toBe("1.5 MiB");
    expect(formatByteSize(1024 ** 5, "en")).toBe("> 1,024 TiB");

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fallback",
          params: {
            variant: "raw_too_large",
            bytes: 512,
            max_bytes: 256,
            reason: "ceiling",
          },
        },
        "en",
      ),
    ).toContain("(512 B > 256 B)");

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fallback",
          params: {
            variant: "insufficient_memory",
            estimated_bytes: 1.5 * 1024 * 1024,
            max_bytes: 2 * 1024 * 1024 * 1024,
            needed_ram_bytes: Math.round(2.9 * 1024 * 1024 * 1024),
            available_ram_bytes: 1024 ** 5,
          },
        },
        "en",
      ),
    ).toBe(
      "Insufficient memory for this simulation: results estimated at 1.5 MiB (about 2.9 GiB RAM required, > 1,024 TiB available). Reduce the number of points or simulation duration.",
    );
  });
});

// One line per message of the backend outside the import, the formulas, the points, `.tf`, `.noise`
// and `.step` (tested above): its code, its params and the English text.
const R1 = { subject_kind: "named", subject_name: "R1" };
const RESISTANCE = { comp_type: "resistor", param: "resistance", param_label: "Résistance" };
const MiB = 1024 ** 2;
const ENGLISH: [code: string, params: Params, text: string | RegExp][] = [
  ["NO_GROUND", {}, "The circuit has no ground."],
  ["NO_CONVERGENCE", {}, /^The simulation did not converge/],
  ["SINGULAR_MATRIX", { node: "out" }, /^Singular matrix: node "out" is floating/],
  ["VOLTAGE_SOURCE_LOOP", { variant: "one", name: "V1" }, /loop detected around V1\.$/],
  ["VOLTAGE_SOURCE_LOOP", { variant: "many", names: "V1, L1" }, /loop detected \(V1, L1\)\.$/],
  ["DUPLICATE_ID", { id: "c1" }, "Two elements share the same ID c1."],
  ["UNKNOWN_TYPE", { type: "tube" }, 'Component type "tube" does not exist in the library.'],
  [
    "MISSING_NAME",
    { type: "resistor", label: "Résistance" },
    'A "Resistor" component has no name.',
  ],
  [
    "BAD_PREFIX",
    { name: "C1", type: "resistor", label: "Résistance", prefix: "R" },
    /^C1 is not a valid name for "Resistor": it must start with R /,
  ],
  [
    "BAD_PREFIX",
    { name: "1U", type: "resistor", label: "Résistance", variant: "subcircuit" },
    /it must start with a letter .* \(e\.g\. U1\)\.$/,
  ],
  [
    "BAD_PREFIX",
    { name: "R__psice_1", type: "resistor", label: "Résistance", variant: "reserved" },
    /"__psice_" is reserved for the names added by Psice\.$/,
  ],
  ["MISSING_PARAM", { ...R1, ...RESISTANCE }, 'R1: "Resistance" is missing.'],
  ["BAD_VALUE", { variant: "analysis" }, "The analysis contains an infinite or invalid value."],
  [
    "BAD_VALUE",
    { variant: "tran_start", start: 0.002, stop: 0.001 },
    /^The recording start \(2.ms\) must come before the end of the simulation \(1.ms\)\.$/,
  ],
  [
    "BAD_VALUE",
    { variant: "ac_range", start: 1000, stop: 10 },
    /^The start frequency \(1.kHz\) must be lower than or equal to the stop frequency \(10.Hz\)\.$/,
  ],
  ["BAD_VALUE", { ...R1, variant: "choice", value: "x" }, 'R1: "x" is not a valid choice.'],
  [
    "BAD_VALUE",
    { ...R1, ...RESISTANCE, variant: "param", value: "1kk" },
    'R1: "1kk" is not a valid value for "Resistance".',
  ],
  ["BAD_LABEL_NAME", { value: "2out" }, /^"2out" is not a valid node name: letters, digits/],
  [
    "BAD_LABEL_NAME",
    { value: "gnd", variant: "reserved" },
    /^"gnd" is not a valid node name: gnd, time, .* are reserved by the simulator/,
  ],
  ["MILLI_SUFFIX", { ...R1, value: "1M", mega: "1Meg" }, /^R1: "1M" means "milli" in SPICE\./],
  ["DUPLICATE_NAME", { variant: "same", name: "R1" }, "Multiple components are named R1."],
  [
    "DUPLICATE_NAME",
    { variant: "spice", names: "U1, XU1", spice: "XU1" },
    /^U1, XU1 produce the same netlist name XU1/,
  ],
  ["UNKNOWN_ENDPOINT", { wire: "w1", variant: "pin" }, /^Wire w1 .* component or pin\.$/],
  ["UNKNOWN_ENDPOINT", { wire: "w1", variant: "junction" }, /^Wire w1 .* junction\.$/],
  ["WIRE_DANGLING", { wire: "w1" }, "Wire w1 has an unconnected end."],
  ["JUNCTION_DANGLING", { junction: "j1" }, "Junction j1 connects fewer than 2 wires."],
  ["AC_SOURCE_NOT_FOUND", { variant: "missing" }, /^The AC analysis .* is not a source\.$/],
  ["AC_SOURCE_NOT_FOUND", { variant: "not_in_netlist" }, /could not be found in the netlist\.$/],
  ["DC_SOURCE_NOT_FOUND", { variant: "missing" }, /^The swept source does not exist/],
  ["DC_SOURCE_NOT_FOUND", { variant: "not_in_netlist" }, /could not be found in the netlist\.$/],
  ["PIN_NOT_CONNECTED", { ...R1, variant: "single" }, "R1 is not connected to anything."],
  [
    "PIN_NOT_CONNECTED",
    { subject_kind: "unnamed", subject_name: "c7", variant: "pin", pin: "2" },
    "Pin 2 of component c7 is not connected to anything.",
  ],
  ["LABEL_CONFLICT", { names: "in, out" }, "The node has multiple names: in, out."],
  [
    "LABEL_ON_GROUND",
    { subject_kind: "label", subject_name: "out" },
    "Label out is connected to ground.",
  ],
  ["SHORTED_COMPONENT", { ...R1, variant: "ground" }, /^R1 is shorted: .* connected to ground/],
  ["SHORTED_COMPONENT", { ...R1, variant: "node", node: "in" }, /the same node \(in\)/],
  ["INITIAL_VOLTAGE", { net: "out", variant: "not_tran" }, /^The initial voltage of label out/],
  ["INITIAL_VOLTAGE", { net: "out", variant: "conflict", values: "1, 2" }, /\(1, 2\): keep only/],
  ["LED_OVERCURRENT", { name: "D1", current_ma: 45.5 }, /^LED D1 receives 45\.5 mA/],
  ["LED_REVERSE_VOLTAGE", { name: "D1", voltage_v: 12 }, /^LED D1 has 12\.0 V reverse voltage/],
  [
    "TRAN_STEP_TOO_LARGE",
    {
      comp: "V1",
      step: 0.01,
      source_kind: "sin",
      frequency: 1000,
      variant: "min_points",
      min_points: 20000,
    },
    /^V1 \(1.kHz sine wave\): one point every 10.ms, .* Request at least 20,000 points\.$/,
  ],
  [
    "TRAN_STEP_TOO_LARGE",
    { comp: "V1", step: 0.01, source_kind: "pulse_high", plateau: 1e-6, variant: "too_many" },
    /pulse, high duration 1.µs.* reduce the simulation duration\.$/,
  ],
  [
    "TRAN_STEP_TOO_LARGE",
    { comp: "V1", step: 0.01, source_kind: "pulse_low", plateau: 1e-6, variant: "too_many" },
    /pulse, low duration 1.µs/,
  ],
  ["SIMULATION_TIMEOUT", { timeout: 30 }, /^The ngspice simulation exceeded the 30 s timeout/],
  ["SIMULATION_TIMEOUT", { variant: "sweep_timeout", timeout: 30 }, /^The sweep exceeded the 30 s/],
  ["MODEL_FILE_INVALID", { reason: "x" }, /^This model file was rejected; .*: x$/],
];

/** The same for `SIMULATION_FAILED`, by variant. */
const FAILED: [params: Params, text: string | RegExp][] = [
  [
    { variant: "many_points", points: 250000, advice: "tran_points" },
    /at least 250,000 points.*duration\.$/,
  ],
  [
    { variant: "many_points", points: 250000, advice: "tran_max_step" },
    /increase the maximum step/,
  ],
  [
    { variant: "too_many_points", advice: "dc_step" },
    /excessive number.*increase the sweep step\.$/,
  ],
  [{ variant: "too_many_points", advice: "ac_points" }, /reduce the points per decade/],
  [{ variant: "empty_netlist" }, "The SPICE netlist is empty."],
  [{ variant: "unsupported_analysis", kind: "x" }, 'Analysis type "x" is not supported yet.'],
  [{ variant: "bad_timeout" }, /timeout must be strictly positive/],
  [{ variant: "bad_max_points" }, /points must be strictly positive/],
  [{ variant: "bad_max_raw_bytes" }, /file size must be strictly positive/],
  [{ variant: "cancelled" }, "The simulation was cancelled."],
  [{ variant: "unexpected" }, "The simulation stopped on an unexpected error of Psice."],
  [{ variant: "netlist_too_large", bytes: 20, max_bytes: 10 }, /\(20 > 10 bytes\)/],
  [{ variant: "ngspice_not_found" }, /^The ngspice simulator could not be found/],
  [{ variant: "os_error", detail: "x" }, "Unable to run the ngspice simulator: x."],
  [{ variant: "syntax" }, "Syntax or model error in SPICE netlist."],
  [{ variant: "syntax", summary: "x" }, "Error in SPICE netlist: x"],
  [{ variant: "exit_code", returncode: 1 }, "The ngspice simulation failed (exit code 1)."],
  [{ variant: "exit_code", returncode: 1, summary: "x" }, /\(exit code 1\): x$/],
  [{ variant: "no_raw_file" }, /without producing a result file\.$/],
  [{ variant: "no_raw_file", summary: "x" }, /without producing a result file: x$/],
  [
    { variant: "insufficient_memory", estimated_bytes: 3 * MiB, max_bytes: MiB, reason: "ceiling" },
    /^Estimated results too large: 3 MiB, exceeding .* \(1 MiB\)/,
  ],
  [
    { variant: "insufficient_memory", estimated_bytes: 3 * MiB, max_bytes: MiB, step_count: 4 },
    /^Insufficient memory for this simulation for the 4 sweep steps: .* limit \(1 MiB\)/,
  ],
  [
    {
      variant: "insufficient_memory",
      estimated_bytes: 3 * MiB,
      max_bytes: MiB,
      available_ram_bytes: 2 * MiB,
      needed_ram_bytes: 6 * MiB,
    },
    /about 6 MiB RAM required, 2 MiB available/,
  ],
  [{ variant: "raw_too_large", bytes: 3, max_bytes: 1 }, /maximum allowed size \(3 > 1 bytes\)/],
  [
    { variant: "raw_too_large", bytes: 3 * MiB, max_bytes: MiB, reason: "ceiling", step_count: 2 },
    /for the 2 sweep steps exceeds the application safety ceiling \(3 MiB > 1 MiB\)/,
  ],
  [
    {
      variant: "raw_too_large",
      bytes: 3 * MiB,
      max_bytes: MiB,
      available_ram_bytes: 2 * MiB,
      needed_ram_bytes: 6 * MiB,
    },
    /too large for available memory \(3 MiB, about 6 MiB RAM required for 2 MiB available/,
  ],
  [{ variant: "raw_inspect_error", detail: "x" }, /^Unable to inspect the result file .*: x\.$/],
  [{ variant: "raw_read_error", detail: "x" }, /^Unable to read the results .*: x\.$/],
  [{ variant: "undefined_parameter" }, "A parameter used in the circuit is not defined."],
  [
    { variant: "undefined_parameter", name: "a" },
    'The parameter "a" is not defined in the circuit.',
  ],
  [{ variant: "unknown_function" }, "A formula of the netlist uses an unknown function."],
  [{ variant: "unknown_function", name: "int" }, 'The function "int" is not known in a formula.'],
  [{ variant: "pwl_non_increasing" }, "The times of the PWL source must strictly increase."],
  [{ variant: "pwl_non_increasing", name: "V1" }, /source "V1" must strictly increase\.$/],
  [{ variant: "non_positive_definite" }, /^A magnetic coupling is impossible: K must be/],
  [{ variant: "non_positive_definite", name: "KT1" }, /^Impossible magnetic coupling \(KT1\)/],
  [{ variant: "non_positive_definite", names: "KT1, KT2" }, /coupling \(KT1, KT2\)/],
  [{ variant: "noise_failed" }, "The ngspice noise simulation failed without any result."],
  [{ variant: "noise_failed", summary: "x" }, "The ngspice noise simulation failed: x"],
];

describe("every other message in English (#766)", () => {
  const message = "Message du backend.";
  const english = (code: string, params?: Params) =>
    translateDiagnostic({ code, message, params }, "en");
  const check = (actual: string, expected: string | RegExp) =>
    typeof expected === "string" ? expect(actual).toBe(expected) : expect(actual).toMatch(expected);

  it.each(ENGLISH)("translates %s %o", (code, params, text) => {
    check(english(code, params), text);
  });

  it.each(FAILED)("translates SIMULATION_FAILED %o", (params, text) => {
    check(english("SIMULATION_FAILED", params), text);
  });

  it("explains in English what it can only quote in French", () => {
    expect(english("SIMULATION_FAILED", { variant: "unsafe_netlist", detail: "x" })).toBe(
      "Psice refuses to simulate this netlist, for safety. Details in French: Message du backend.",
    );
    for (const variant of [
      "raw_parse_error",
      "noise_parse_error",
      "noise_no_plot",
      "noise_missing_vectors",
      "tf_parse_error",
    ]) {
      expect(english("SIMULATION_FAILED", { variant }), variant).toBe(
        "The results of ngspice cannot be read. Details in French: Message du backend.",
      );
    }
    const unknown: (Params | undefined)[] = [undefined, {}, { variant: "new_case" }];
    for (const params of unknown) {
      expect(english("SIMULATION_FAILED", params)).toBe(
        "The simulation failed. Details in French: Message du backend.",
      );
    }
  });

  it("never shows a text half filled when a value is missing", () => {
    const all = [...ENGLISH, ...FAILED.map(([params]) => ["SIMULATION_FAILED", params] as const)];
    for (const [code, { variant = "" }] of all) {
      expect(english(code, { variant }), `${code} ${variant}`).not.toMatch(/\{\w+\}/);
    }
    expect(english("MISSING_PARAM", R1)).toBe(message);
    expect(english("NEW_CODE")).toBe(message);
  });

  it("shows the backend's message as is in French", () => {
    for (const [code, params] of ENGLISH) {
      expect(translateDiagnostic({ code, message, params }, "fr")).toBe(message);
    }
  });
});
