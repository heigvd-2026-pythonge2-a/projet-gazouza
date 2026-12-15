import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_ANALYSIS,
  addComponent,
  describeNet,
  diagnosticMarks,
  emptyDoc,
  formatSI,
  getDef,
  nameProblem,
  netNameProblem,
  operatingPointTable,
  paletteGroups,
  parseDoc,
  pinPosition,
  probeFor,
  slowSimulationWarning,
  terminalVoltageRows,
  toAnalysis,
  valueProblem,
} from "../store";
import { fixtureDoc, fixtureLibrary, fixtureResult } from "../store/testFixtures";
import {
  COMPLETE_LOCALES,
  DEFAULT_LOCALE,
  DICTIONARIES,
  LOCALE_STORAGE_KEY,
  applyLocale,
  clearLocale,
  formatMessage,
  installLocale,
  loadLocale,
  numberLocale,
  parseLocale,
  pluralCategory,
  saveLocale,
  t,
  tPlural,
  translate,
  translateCategory,
  translateComponentLabel,
  translateDiagnostic,
  translateOptionLabel,
  translateParamLabel,
  translatePlural,
  useLocaleStore,
  useT,
  type MessageKey,
  type PartialDictionary,
} from "./index";

function placeholders(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
}

beforeEach(() => {
  window.localStorage.clear();
  useLocaleStore.getState().reload();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("i18n store and persistence (#521)", () => {
  it("defaults to French even when navigator.language is en-US", () => {
    vi.stubGlobal("navigator", { language: "en-US", languages: ["en-US"] });
    expect(loadLocale()).toBe("fr");
    expect(useLocaleStore.getState().locale).toBe("fr");
  });

  it("parses, saves, loads, reloads and resets psice.locale in localStorage", () => {
    expect(parseLocale("fr")).toBe("fr");
    expect(parseLocale("en")).toBe("en");
    expect(parseLocale("de")).toBeNull();
    expect(parseLocale(null)).toBeNull();

    saveLocale("en");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");
    expect(loadLocale()).toBe("en");

    useLocaleStore.getState().reload();
    expect(useLocaleStore.getState().locale).toBe("en");

    window.localStorage.setItem(LOCALE_STORAGE_KEY, "invalid");
    expect(loadLocale()).toBe(DEFAULT_LOCALE);

    clearLocale();
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();

    useLocaleStore.getState().setLocale("en");
    expect(useLocaleStore.getState().locale).toBe("en");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");

    useLocaleStore.getState().resetLocale();
    expect(useLocaleStore.getState().locale).toBe("fr");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
  });

  it("keeps document.documentElement.lang synchronized via installLocale", () => {
    const unsubscribe = installLocale();
    expect(document.documentElement.lang).toBe("fr");

    useLocaleStore.getState().setLocale("en");
    expect(document.documentElement.lang).toBe("en");

    useLocaleStore.getState().resetLocale();
    expect(document.documentElement.lang).toBe("fr");

    applyLocale("en");
    expect(document.documentElement.lang).toBe("en");
    unsubscribe();
  });

  it("maps each UI locale to its paired number/date locale", () => {
    expect(numberLocale("fr")).toBe("fr-CH");
    expect(numberLocale("en")).toBe("en-GB");
  });
});

describe("i18n translation, fallback and plurals (#521)", () => {
  it("interpolates placeholders and keeps unknown placeholders intact", () => {
    expect(formatMessage("Bonjour {name}, {count} essais", { name: "Ada", count: 3 })).toBe(
      "Bonjour Ada, 3 essais",
    );
    expect(formatMessage("Valeur {missing}", { other: 1 })).toBe("Valeur {missing}");
    expect(translate("en", "app.resultsPosition.button", { position: "bottom" })).toBe(
      "Results: bottom",
    );
  });

  it("falls back to French when a key is missing in a partial dictionary", () => {
    const partial = {
      fr: DICTIONARIES.fr,
      en: {} as PartialDictionary,
    };
    expect(translate("en", "settings.title", undefined, partial)).toBe("Paramètres");
    expect(translate("en", "layout.maximize.enter", { panel: "the schematic" }, partial)).toBe(
      "Afficher the schematic en plein écran",
    );
  });

  it("handles French vs English plural rules for 0, 1 and 2", () => {
    expect(pluralCategory("fr", 0)).toBe("one");
    expect(pluralCategory("en", 0)).toBe("other");
    expect(pluralCategory("fr", 1)).toBe("one");
    expect(pluralCategory("en", 1)).toBe("one");
    expect(pluralCategory("fr", 2)).toBe("other");
    expect(pluralCategory("en", 2)).toBe("other");

    const forms = {
      one: "app.panel.results" as MessageKey,
      other: "settings.title" as MessageKey,
    };
    expect(translatePlural("fr", 0, forms)).toBe("Résultats");
    expect(translatePlural("en", 0, forms)).toBe("Settings");
    useLocaleStore.getState().setLocale("en");
    expect(t("settings.title")).toBe("Settings");
    expect(tPlural(0, forms)).toBe("Settings");
  });

  it("keeps complete dictionaries aligned with French keys, non-empty values and placeholders", () => {
    const frKeys = (Object.keys(DICTIONARIES.fr) as MessageKey[]).sort();
    for (const locale of COMPLETE_LOCALES) {
      const dict = DICTIONARIES[locale];
      const keys = (Object.keys(dict) as MessageKey[]).sort();
      expect(keys).toEqual(frKeys);
      for (const key of frKeys) {
        expect(dict[key].trim().length, `${locale}:${key} must be non-empty`).toBeGreaterThan(0);
        expect(placeholders(dict[key]), `${locale}:${key} placeholders`).toEqual(
          placeholders(DICTIONARIES.fr[key]),
        );
      }
    }
  });

  it("re-renders React components using useT() when the locale changes", () => {
    function Sample() {
      const tr = useT();
      return <p>{tr("settings.title")}</p>;
    }
    render(<Sample />);
    expect(screen.getByText("Paramètres")).toBeInTheDocument();

    act(() => useLocaleStore.getState().setLocale("en"));
    expect(screen.getByText("Settings")).toBeInTheDocument();
  });
});

describe("i18n library, diagnostics and store messages (#521)", () => {
  it("translates component library definitions, categories and keeps custom fallbacks", () => {
    expect(getDef("resistor").label).toBe("Résistance");
    expect(getDef("pmos").label).toBe("MOSFET canal P");
    expect(getDef("pmos").params.find((p) => p.name === "model")?.options[0]?.label).toBe(
      "Usage général (type BS250, seuil -2 V)",
    );
    expect(paletteGroups().map((g) => g.label)).toContain("Passifs");

    useLocaleStore.getState().setLocale("en");
    expect(getDef("resistor").label).toBe("Resistor");
    expect(getDef("pmos").label).toBe("P-channel MOSFET");
    expect(getDef("pmos").params.find((p) => p.name === "model")?.options[0]?.label).toBe(
      "General purpose (BS250-like, -2 V threshold)",
    );
    expect(getDef("resistor").params[0]?.label).toBe("Resistance");
    expect(getDef("voltage_source").params.find((p) => p.name === "dc")?.label).toBe("DC voltage");
    expect(getDef("current_source").params.find((p) => p.name === "dc")?.label).toBe("DC current");
    expect(getDef("led").params.find((p) => p.name === "model")?.label).toBe("Colour");
    expect(getDef("zener").params.find((p) => p.name === "model")?.label).toBe("Zener voltage");
    expect(
      getDef("voltage_source")
        .params.find((p) => p.name === "waveform")
        ?.options.map((o) => o.label),
    ).toEqual(["DC", "Pulse", "Sine", "Piecewise linear (PWL)"]);
    expect(paletteGroups().map((g) => g.label)).toEqual([
      "Passive",
      "Sources",
      "Connections",
      "Semiconductors",
      "Amplifiers",
      "Controlled sources",
      "Transformers",
    ]);

    expect(translateCategory("unknown", "Custom")).toBe("Custom");
    expect(translateComponentLabel("custom_part", "Custom part")).toBe("Custom part");
    expect(translateParamLabel("resistor", "custom", "Custom param")).toBe("Custom param");
    expect(translateOptionLabel("opamp_real", "model", "MY_OPAMP", "MY_OPAMP (custom)")).toBe(
      "MY_OPAMP (custom)",
    );
  });

  it("translates every choice of the library fixture and keeps French equal to the backend (#597)", () => {
    const missing = " missing";
    const untranslated: string[] = [];
    for (const component of fixtureLibrary()) {
      for (const param of component.params ?? []) {
        for (const option of param.options ?? []) {
          const id = `${component.type}.${param.name}=${option.value}`;
          expect(
            translateOptionLabel(component.type, param.name, option.value, missing, "fr"),
            id,
          ).toBe(option.label);
          if (
            translateOptionLabel(component.type, param.name, option.value, missing, "en") ===
            missing
          ) {
            untranslated.push(id);
          }
        }
      }
    }
    expect(untranslated).toEqual([]);
    expect(translateOptionLabel("opamp_real", "model", "UA741", "", "en")).toBe(
      "UA741 (TI, bipolar, 1 MHz)",
    );
  });

  it("translates parameterless diagnostics in English and keeps parameterized fallbacks", () => {
    const noGround = { code: "NO_GROUND", message: "Le circuit n'a pas de masse." };
    expect(translateDiagnostic(noGround, "fr")).toBe("Le circuit n'a pas de masse.");
    expect(translateDiagnostic(noGround, "en")).toBe("The circuit has no ground.");
    expect(translateDiagnostic({ code: "NO_CONVERGENCE", message: "ignored" }, "en")).toContain(
      "did not converge",
    );

    expect(
      translateDiagnostic(
        {
          code: "SINGULAR_MATRIX",
          message:
            "Matrice singulière : un nœud du circuit est flottant ou sans chemin DC vers la masse.",
        },
        "en",
      ),
    ).toContain("Singular matrix");
    const nodeSingular = {
      code: "SINGULAR_MATRIX",
      message: "Matrice singulière : le nœud « n2 » est flottant ou sans chemin DC vers la masse.",
    };
    expect(translateDiagnostic(nodeSingular, "en")).toBe(nodeSingular.message);

    expect(
      translateDiagnostic(
        {
          code: "VOLTAGE_SOURCE_LOOP",
          message: "Boucle de sources de tension (ou source court-circuitée) détectée.",
        },
        "en",
      ),
    ).toContain("Voltage source loop");
    const namedLoop = {
      code: "VOLTAGE_SOURCE_LOOP",
      message: "Boucle de sources de tension ou d'inductance détectée autour de V1.",
    };
    expect(translateDiagnostic(namedLoop, "en")).toBe(namedLoop.message);

    expect(
      translateDiagnostic(
        {
          code: "SINGULAR_MATRIX",
          message: "fr",
          params: { node: "n2" },
        },
        "en",
      ),
    ).toBe('Singular matrix: node "n2" is floating or has no DC path to ground.');

    expect(
      translateDiagnostic(
        {
          code: "VOLTAGE_SOURCE_LOOP",
          message: "fr",
          params: { variant: "one", name: "V1" },
        },
        "en",
      ),
    ).toBe("Voltage source or inductor loop detected around V1.");

    expect(
      translateDiagnostic(
        {
          code: "MISSING_PARAM",
          message: "fr",
          params: {
            subject_kind: "named",
            subject_name: "R1",
            comp_type: "resistor",
            param: "resistance",
            param_label: "Résistance",
          },
        },
        "en",
      ),
    ).toBe('R1: "Resistance" is missing.');

    expect(
      translateDiagnostic(
        {
          code: "PIN_NOT_CONNECTED",
          message: "fr",
          params: { subject_kind: "label", subject_name: "out", variant: "single" },
        },
        "en",
      ),
    ).toBe("Label out is not connected to anything.");

    expect(
      translateDiagnostic(
        {
          code: "SHORTED_COMPONENT",
          message: "fr",
          params: {
            subject_kind: "named",
            subject_name: "R3",
            variant: "node",
            node: "n2",
          },
        },
        "en",
      ),
    ).toBe("R3 is shorted: all its pins are connected to the same node (n2), so it has no effect.");

    expect(
      translateDiagnostic(
        {
          code: "LED_OVERCURRENT",
          message: "fr",
          params: { name: "D1", current_ma: 40 },
        },
        "en",
      ),
    ).toContain("LED D1 receives 40 mA");

    expect(
      translateDiagnostic(
        {
          code: "TRAN_STEP_TOO_LARGE",
          message: "fr",
          params: {
            variant: "min_points",
            comp: "V1",
            source_kind: "sin",
            frequency: 10_000,
            step: 1e-3,
            min_points: 200_000,
          },
        },
        "en",
      ),
    ).toBe(
      "V1 (10 kHz sine wave): one point every 1 ms, the waveform will be poorly drawn. Request at least 200,000 points.",
    );

    expect(
      translateDiagnostic(
        {
          code: "TRAN_STEP_TOO_LARGE",
          message: "fr",
          params: {
            variant: "too_many",
            comp: "V1",
            source_kind: "sin",
            frequency: 1e10,
            step: 1e-2,
          },
        },
        "en",
      ),
    ).toBe(
      "V1 (10 GHz sine wave): one point every 10 ms, the waveform will be poorly drawn. An excessive number of points would be required: reduce the simulation duration.",
    );

    expect(
      translateDiagnostic(
        {
          code: "TRAN_STEP_TOO_LARGE",
          message: "fr fallback",
          params: {
            comp: "V1",
            source_kind: "sin",
            frequency: 10_000,
            step: 1e-3,
          },
        },
        "en",
      ),
    ).toBe("fr fallback");

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fr",
          params: { variant: "many_points", points: 250_000, advice: "tran_points" },
        },
        "en",
      ),
    ).toContain("at least 250,000 points");

    const tooManyPoints = translateDiagnostic(
      {
        code: "SIMULATION_FAILED",
        message: "fr",
        params: { variant: "too_many_points", advice: "tran_max_step" },
      },
      "en",
    );
    expect(tooManyPoints).toContain("excessive number of points");
    expect(tooManyPoints).toContain("increase the maximum step or reduce the duration");

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_TIMEOUT",
          message: "fr",
          params: { timeout: 30 },
        },
        "en",
      ),
    ).toBe("The ngspice simulation exceeded the 30 s timeout and was aborted.");

    expect(
      translateDiagnostic(
        {
          code: "MODEL_FILE_INVALID",
          message: "fr",
          params: { reason: "Invalid JSON" },
        },
        "en",
      ),
    ).toContain("Invalid JSON");

    expect(
      translateDiagnostic(
        {
          code: "AC_SOURCE_NOT_FOUND",
          message: "fr",
          params: { variant: "not_in_netlist" },
        },
        "en",
      ),
    ).toBe("The AC analysis input source could not be found in the netlist.");

    expect(
      translateDiagnostic(
        {
          code: "DC_SOURCE_NOT_FOUND",
          message: "fr",
          params: { variant: "not_in_netlist" },
        },
        "en",
      ),
    ).toBe("The DC sweep source could not be found in the netlist.");

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fr",
          params: { variant: "exit_code", returncode: 2, summary: "fatal error" },
        },
        "en",
      ),
    ).toBe("The ngspice simulation failed (exit code 2): fatal error");

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fr",
          params: { variant: "exit_code", returncode: 2 },
        },
        "en",
      ),
    ).toBe("The ngspice simulation failed (exit code 2).");

    expect(
      translateDiagnostic(
        { code: "SIMULATION_FAILED", message: "fr", params: { variant: "unexpected" } },
        "en",
      ),
    ).toBe("The simulation stopped on an unexpected error of Psice.");

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fr",
          params: { variant: "no_raw_file", summary: "missing output" },
        },
        "en",
      ),
    ).toBe("The ngspice simulation finished without producing a result file: missing output");

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fr",
          params: { variant: "no_raw_file" },
        },
        "en",
      ),
    ).toBe("The ngspice simulation finished without producing a result file.");

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fr",
          params: { variant: "raw_too_large", bytes: 2048, max_bytes: 1024 },
        },
        "en",
      ),
    ).toBe("The ngspice result file exceeds the maximum allowed size (2048 > 1024 bytes).");

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fr",
          params: {
            variant: "insufficient_memory",
            estimated_bytes: 100 * 1024 * 1024,
            max_bytes: 50 * 1024 * 1024,
            needed_ram_bytes: 2000 * 1024 * 1024,
            available_ram_bytes: 1000 * 1024 * 1024,
          },
        },
        "en",
      ),
    ).toBe(
      "Insufficient memory for this simulation: results estimated at 100 MiB (about 2 GiB RAM required, 1000 MiB available). Reduce the number of points or simulation duration.",
    );

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fr",
          params: {
            variant: "insufficient_memory",
            estimated_bytes: 256 * 1024 * 1024,
            max_bytes: 192 * 1024 * 1024,
            needed_ram_bytes: 5 * 1024 * 1024 * 1024,
            available_ram_bytes: 32 * 1024 * 1024 * 1024,
            reason: "ceiling",
            step_count: 4,
          },
        },
        "en",
      ),
    ).toBe(
      "Estimated results too large for the 4 sweep steps: 256 MiB, exceeding the application safety ceiling (192 MiB). Reduce the number of points or simulation duration.",
    );

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fr",
          params: {
            variant: "raw_too_large",
            bytes: 150 * 1024 * 1024,
            max_bytes: 100 * 1024 * 1024,
            needed_ram_bytes: 3000 * 1024 * 1024,
            available_ram_bytes: 2000 * 1024 * 1024,
          },
        },
        "en",
      ),
    ).toBe(
      "The ngspice result file is too large for available memory (150 MiB, about 2.9 GiB RAM required for 2 GiB available; limit: 100 MiB).",
    );

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fr",
          params: {
            variant: "raw_too_large",
            bytes: 200 * 1024 * 1024,
            max_bytes: 192 * 1024 * 1024,
            needed_ram_bytes: 4000 * 1024 * 1024,
            available_ram_bytes: 32 * 1024 * 1024 * 1024,
            reason: "ceiling",
          },
        },
        "en",
      ),
    ).toBe("The ngspice result file exceeds the application safety ceiling (200 MiB > 192 MiB).");

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fr",
          params: {
            variant: "raw_too_large",
            bytes: 250,
            max_bytes: 200,
            step_count: 4,
          },
        },
        "en",
      ),
    ).toBe(
      "The ngspice result file for the 4 sweep steps exceeds the maximum allowed size (250 > 200 bytes).",
    );

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fr",
          params: { variant: "raw_inspect_error", detail: "EACCES" },
        },
        "en",
      ),
    ).toBe("Unable to inspect the result file produced by ngspice: EACCES.");

    expect(
      translateDiagnostic(
        {
          code: "SIMULATION_FAILED",
          message: "fr",
          params: { variant: "raw_read_error", detail: "EIO" },
        },
        "en",
      ),
    ).toBe("Unable to read the results produced by ngspice: EIO.");

    const badValue = { code: "BAD_VALUE", message: "R1 : valeur « foo » invalide." };
    expect(translateDiagnostic(badValue, "en")).toBe(badValue.message);
  });

  it("translates store validation, file parsing, probes, simulation and operating point in English", () => {
    expect(formatSI(0.0045, "A")).toBe("4,5 mA");

    useLocaleStore.getState().setLocale("en");
    expect(formatSI(0.0045, "A")).toBe("4.5 mA");

    expect(valueProblem("")?.message).toBe("Value is required.");
    expect(valueProblem("1,5k")?.message).toContain('"1.5k"');

    const doc = emptyDoc();
    expect(
      nameProblem(
        doc,
        {
          id: "c1",
          type: "resistor",
          position: { x: 0, y: 0 },
          rotation: 0,
          mirror: false,
          params: {},
        },
        "R",
      ),
    ).toBe("Name is required.");
    expect(netNameProblem("n1")).toContain("reserved");

    expect(() => parseDoc("not json")).toThrow("not valid JSON");

    const divider = fixtureDoc("divider_op");
    expect(describeNet(divider, "0").name).toBe("Ground");
    expect(probeFor(null, { wire: "w1" })).toEqual({
      error: "Run a simulation first to probe the circuit.",
    });

    expect(toAnalysis({ ...DEFAULT_ANALYSIS, kind: "tran", stopTime: "bad" })).toEqual({
      error: "Invalid simulation duration: for example 10m (10 milliseconds).",
    });
    const slow = slowSimulationWarning({
      ...DEFAULT_ANALYSIS,
      kind: "tran",
      stopTime: "1",
      tranPoints: "250000",
    });
    expect(slow).toContain("250,000");
    expect(slow).toContain("reduce the number of points or the duration");

    const opResult = fixtureResult("divider_op");
    const groups = operatingPointTable(divider, opResult, {});
    expect(groups.map((g) => g.title)).toEqual([
      "Node potentials (with respect to ground)",
      "Currents",
    ]);

    const bjtStart = addComponent(emptyDoc(), {
      type: "npn",
      position: { x: 0, y: 0 },
      rotation: 0,
      mirror: false,
    });
    const q = bjtStart.doc.components[0]!;
    const pc = pinPosition(q, "C");
    const pb = pinPosition(q, "B");
    const pe = pinPosition(q, "E");
    const bjtDoc = {
      ...bjtStart.doc,
      wires: [
        { id: "wc", from: { comp: q.id, pin: "C" }, to: { x: pc.x, y: pc.y - 2 }, points: [] },
        { id: "wb", from: { comp: q.id, pin: "B" }, to: { x: pb.x - 2, y: pb.y }, points: [] },
        { id: "we", from: { comp: q.id, pin: "E" }, to: { x: pe.x, y: pe.y + 2 }, points: [] },
      ],
    };
    const bjtResult = {
      analysis: "op" as const,
      traces: [
        { name: "v(nc)", kind: "voltage" as const, unit: "V" as const, net: "nc", values: [5] },
        { name: "v(nb)", kind: "voltage" as const, unit: "V" as const, net: "nb", values: [1.7] },
        { name: "v(ne)", kind: "voltage" as const, unit: "V" as const, net: "ne", values: [1] },
      ],
    };
    const vRows = terminalVoltageRows(bjtDoc, bjtResult, { nc: ["wc"], nb: ["wb"], ne: ["we"] });
    expect(vRows.map((r) => r.label)).toEqual([`V_CE of ${q.name}`, `V_BE of ${q.name}`]);

    const brokenResult = {
      ...opResult,
      errors: [
        {
          code: "NO_GROUND" as const,
          message: "Le circuit n'a pas de masse.",
          targets: [{ comp: divider.components[0]!.id }],
        },
      ],
    };
    expect(diagnosticMarks(divider, brokenResult, {})[0]?.message).toBe(
      "The circuit has no ground.",
    );
  });
});
