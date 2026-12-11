import { beforeEach, describe, expect, it } from "vitest";

import { setLibrary } from "../store";
import { fixtureLibrary } from "../store/testFixtures";
import { MAX_HITS, hitKey, hitParams, searchComponents, type ComponentHit } from "./componentHits";

beforeEach(() => setLibrary(fixtureLibrary()));

const keys = (hits: ComponentHit[]) => hits.map(hitKey);

describe("searchComponents", () => {
  it("finds nothing for an empty query", () => {
    expect(searchComponents("")).toEqual([]);
    expect(searchComponents("   ")).toEqual([]);
  });

  it("finds a real model by its reference, case ignored, with its type", () => {
    for (const query of ["lt1055", "LT10", "lt 1055 jfet"]) {
      const [first] = searchComponents(query);
      expect(first?.def.type).toBe("opamp_real");
      expect(first?.model?.value).toBe("LT1055");
    }
    expect(hitParams(searchComponents("lt1055")[0]!)).toEqual({ model: "LT1055" });
  });

  it("finds a model by the start of its label when its reference has a prefix", () => {
    const [first] = searchComponents("bc547");
    expect(first?.def.type).toBe("npn");
    expect(first?.model?.value).toBe("QBC547B");
  });

  it("still finds the ideal components, accents ignored, before their models", () => {
    expect(keys(searchComponents("resist"))).toEqual(["resistor"]);
    const zener = searchComponents("zener");
    expect(zener[0]?.model).toBeUndefined();
    expect(zener.some((h) => h.model?.value === "D1N4733A")).toBe(true);
    expect(hitParams(zener[0]!)).toBeUndefined();
  });

  it("puts the models whose reference starts with the query first", () => {
    // LT1055, LT1011 and LT1018 start with "lt", in library order; other labels only contain it.
    const refs = searchComponents("lt").flatMap((h) => (h.model ? [h.model.value] : []));
    expect(refs.slice(0, 3)).toEqual(["LT1055", "LT1011", "LT1018"]);
  });

  it("offers no model for a list of one option (the ideal op-amp)", () => {
    expect(searchComponents("idéal").some((h) => h.model?.value === "OA_IDEAL")).toBe(false);
  });

  it("offers only the options of the model parameter, not the other choices", () => {
    expect(searchComponents("SW_OPEN").filter((h) => h.model)).toEqual([]);
  });

  it("finds a model added by a model file once the library is reloaded", () => {
    expect(searchComponents("opa2134")).toEqual([]);
    const library = fixtureLibrary().map((c) =>
      c.type !== "opamp_real"
        ? c
        : {
            ...c,
            params: c.params?.map((p) =>
              p.name !== "model"
                ? p
                : { ...p, options: [...(p.options ?? []), { value: "OPA2134", label: "OPA2134" }] },
            ),
          },
    );
    setLibrary(library);
    expect(keys(searchComponents("opa2134"))).toEqual(["opamp_real:OPA2134"]);
  });

  it("gives at most MAX_HITS results", () => {
    expect(searchComponents("a").length).toBeLessThanOrEqual(MAX_HITS);
  });
});
