import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
