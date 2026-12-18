// Examples menu (#226): the reference circuits of shared/fixtures/, ready to simulate, so that a
// beginner sees at once what a working circuit looks like. Only their schematic and analysis are
// bundled in the app (a few kilobytes), not their results.

import type { SimulationRequest } from "../api/client";
import { t } from "../i18n";
import type { AnalysisSettings, EditorDoc, EditorWire } from "../store";

type Analysis = SimulationRequest["analysis"];

const files = import.meta.glob<unknown>("../../../shared/fixtures/*/{schematic,analysis}.json", {
  eager: true,
  import: "default",
});

const SUFFIXES: [number, string][] = [
  [1e9, "g"],
  [1e6, "Meg"],
  [1e3, "k"],
  [1, ""],
  [1e-3, "m"],
  [1e-6, "u"],
  [1e-9, "n"],
  [1e-12, "p"],
];

/** A number as typed in the toolbar: 0.005 -> "5m", 1e-5 -> "10u", 1e5 -> "100k", 0 -> "0". */
export function spiceNumber(value: number): string {
  if (value === 0) return "0";
  const abs = Math.abs(value);
  const [factor, suffix] = SUFFIXES.find(([f]) => abs >= f) ?? SUFFIXES.at(-1) ?? [1, ""];
  return `${Number((value / factor).toPrecision(6))}${suffix}`;
}

/** The toolbar settings of an analysis of the contract. */
export function analysisSettings(analysis: Analysis): Partial<AnalysisSettings> {
  switch (analysis.kind) {
    case "op":
      return { kind: "op" };
    case "tran":
      return {
        kind: "tran",
        stopTime: spiceNumber(analysis.stop_time),
        startTime: analysis.start_time ? spiceNumber(analysis.start_time) : "",
        tranPoints: analysis.points ? String(analysis.points) : "",
        maxStep: analysis.max_step ? spiceNumber(analysis.max_step) : "",
      };
    case "ac":
      return {
        kind: "ac",
        acSource: analysis.input_source_id,
        acStart: spiceNumber(analysis.start_frequency),
        acStop: spiceNumber(analysis.stop_frequency),
        acPoints: String(analysis.points_per_decade ?? 20),
      };
    case "dc":
      return {
        kind: "dc",
        dcSource: analysis.source_id,
        dcStart: spiceNumber(analysis.start),
        dcStop: spiceNumber(analysis.stop),
        dcStep: spiceNumber(analysis.step),
      };
    case "tf":
      return analysis.output_source_id
        ? {
            kind: "tf",
            tfSource: analysis.input_source_id,
            tfOutputKind: "current",
            tfOutputPin: null,
            tfRefPin: null,
            tfOutputSource: analysis.output_source_id,
          }
        : {
            kind: "tf",
            tfSource: analysis.input_source_id,
            tfOutputKind: "voltage",
            tfOutputPin: analysis.output_pin ?? null,
            tfRefPin: analysis.output_ref_pin ?? null,
            tfOutputSource: "",
          };
    case "noise":
      return {
        kind: "noise",
        noiseSource: analysis.input_source_id,
        noiseOutputPin: analysis.output_pin,
        noiseRefPin: analysis.output_ref_pin ?? null,
        noiseStart: spiceNumber(analysis.start_frequency),
        noiseStop: spiceNumber(analysis.stop_frequency),
        noisePoints: String(analysis.points_per_decade ?? 20),
      };
  }
}

/** A contract schematic (version 2) as an editor document: bends are optional there. */
export function fixtureDocument(schematic: EditorDoc): EditorDoc {
  const copy = structuredClone(schematic);
  return {
    components: copy.components,
    junctions: copy.junctions,
    wires: copy.wires.map((w: EditorWire) => ({ ...w, points: w.points ?? [] })),
    texts: copy.texts ?? [],
    parameters: copy.parameters ?? [],
  };
}

/** An example of the menu. */
export interface Example {
  /** Folder of the circuit in shared/fixtures/. */
  name: string;
  title: string;
  /** What it shows, in a few words (tooltip). */
  description: string;
}

/** The examples, in the order of the menu: from the simplest analysis to the hardest. */
export function examples(): Example[] {
  return [
    {
      name: "divider_op",
      title: t("editor.examples.divider_op.title"),
      description: t("editor.examples.divider_op.description"),
    },
    {
      name: "rc_tran",
      title: t("editor.examples.rc_tran.title"),
      description: t("editor.examples.rc_tran.description"),
    },
    {
      name: "lowpass_ac",
      title: t("editor.examples.lowpass_ac.title"),
      description: t("editor.examples.lowpass_ac.description"),
    },
    {
      name: "loaded_divider_dc",
      title: t("editor.examples.loaded_divider_dc.title"),
      description: t("editor.examples.loaded_divider_dc.description"),
    },
  ];
}

/** The document and the toolbar settings of an example, or null if its files are missing. */
export function exampleContent(
  name: string,
): { doc: EditorDoc; analysis: Partial<AnalysisSettings> } | null {
  const schematic = files[`../../../shared/fixtures/${name}/schematic.json`] as
    EditorDoc | undefined;
  const analysis = files[`../../../shared/fixtures/${name}/analysis.json`] as Analysis | undefined;
  if (!schematic || !analysis) return null;
  return { doc: fixtureDocument(schematic), analysis: analysisSettings(analysis) };
}
