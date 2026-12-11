// Search over every component the editor can place (#655): the types of the palette and each
// real model of their « Modèle » list (LT1055, BC547…), model files added by the user included.

import { paletteGroups, type ComponentDef, type ParamOption } from "../store";
import { foldText } from "./paletteLayout";

/** Name of the parameter whose options are the real models of a component. */
export const MODEL_PARAM = "model";

/** A search result: a component type, or one of its models. */
export interface ComponentHit {
  def: ComponentDef;
  /** Palette group of the type, shown next to a model. */
  category: string;
  /** The model chosen in the type's « Modèle » list; absent for the type itself. */
  model?: ParamOption;
}

/** True for Ctrl+K (Cmd+K on a Mac), the shortcut of the component search (#655). */
export const isComponentSearchShortcut = (e: KeyboardEvent) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k";

/** Most results shown at once: the list stays short enough to read. */
export const MAX_HITS = 30;

/** Parameter values to place for a hit: its model, over the defaults of the type. */
export const hitParams = (hit: ComponentHit): Record<string, string> | undefined =>
  hit.model ? { [MODEL_PARAM]: hit.model.value } : undefined;

/** Stable key of a hit, for React lists. */
export const hitKey = (hit: ComponentHit): string =>
  hit.model ? `${hit.def.type}:${hit.model.value}` : hit.def.type;

/**
 * Models offered by a type: the options of its « Modèle » parameter. A list of one option (the
 * ideal op-amp) is the type itself, not a model to choose.
 */
function models(def: ComponentDef): ParamOption[] {
  const param = def.params.find((p) => p.name === MODEL_PARAM && p.kind === "choice");
  return param && param.options.length > 1 ? param.options : [];
}

const matches = (words: string[], texts: string[]) => {
  const folded = texts.map(foldText);
  return words.every((w) => folded.some((t) => t.includes(w)));
};

/**
 * Components and models matching `query`: each word must be in the name, type, designator or
 * category of the component, or in the reference or label of the model, case and accents
 * ignored. Types come first, so "zener" gives the Zener diode before its models; then models
 * whose reference or label starts with the query (« lt10 » → LT1055) before the others. Nothing for an
 * empty query. At most `MAX_HITS` results.
 */
export function searchComponents(query: string): ComponentHit[] {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const types: ComponentHit[] = [];
  const found: ComponentHit[] = [];
  for (const group of paletteGroups()) {
    for (const def of group.defs) {
      const own = [def.label, def.type, def.prefix ?? "", group.label];
      if (matches(words, own)) types.push({ def, category: group.label });
      for (const model of models(def)) {
        if (matches(words, [...own, model.value, model.label])) {
          found.push({ def, category: group.label, model });
        }
      }
    }
  }
  const start = foldText(query.trim());
  const first = (hit: ComponentHit) =>
    [hit.model?.value ?? "", hit.model?.label ?? ""].some((t) => foldText(t).startsWith(start))
      ? 0
      : 1;
  // Array sort is stable: the library order is kept within each rank.
  found.sort((a, b) => first(a) - first(b));
  return [...types, ...found].slice(0, MAX_HITS);
}
