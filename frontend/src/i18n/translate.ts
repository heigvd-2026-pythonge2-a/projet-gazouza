import { useCallback } from "react";

import { en } from "./locales/en";
import { fr, type MessageKey } from "./locales/fr";
import { numberLocale, useLocaleStore, type Locale } from "./store";

export type MessageParams = Record<string, string | number>;
export type Dictionary = Record<MessageKey, string>;
export type PartialDictionary = Partial<Record<MessageKey, string>>;

export const DICTIONARIES: Record<Locale, Dictionary> = { fr, en };
export const COMPLETE_LOCALES: readonly Locale[] = ["fr", "en"];

const pluralRulesCache = new Map<Locale, Intl.PluralRules>();

/** Interpolates `{name}` placeholders in `template`, leaving unknown placeholders untouched. */
export function formatMessage(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}

/** Translates `key` in `locale`, falling back to French when a dictionary entry is missing. */
export function translate(
  locale: Locale,
  key: MessageKey,
  params?: MessageParams,
  dictionaries: Record<Locale, PartialDictionary> = DICTIONARIES,
): string {
  const template = dictionaries[locale]?.[key] ?? fr[key];
  return formatMessage(template, params);
}

/** Returns the CLDR plural category (`"one"` vs `"other"`) for `count` in `locale`. */
export function pluralCategory(locale: Locale, count: number): Intl.LDMLPluralRule {
  let rules = pluralRulesCache.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRulesCache.set(locale, rules);
  }
  return rules.select(count);
}

/** Translates a singular/plural key pair in `locale` using `Intl.PluralRules` and `{count}`. */
export function translatePlural(
  locale: Locale,
  count: number,
  forms: { one: MessageKey; other: MessageKey },
  params?: MessageParams,
): string {
  const key = pluralCategory(locale, count) === "one" ? forms.one : forms.other;
  return translate(locale, key, { count, ...params });
}

/** Imperative translation helper for non-React code (reads the current store locale). */
export function t(key: MessageKey, params?: MessageParams): string {
  return translate(useLocaleStore.getState().locale, key, params);
}

/** Imperative plural translation helper for non-React code. */
export function tPlural(
  count: number,
  forms: { one: MessageKey; other: MessageKey },
  params?: MessageParams,
): string {
  return translatePlural(useLocaleStore.getState().locale, count, forms, params);
}

/** Subscribes to the active UI locale. */
export function useLocale(): Locale {
  return useLocaleStore((s) => s.locale);
}

/** Subscribes to the Intl number/date locale paired with the active UI locale. */
export function useNumberLocale(): string {
  return numberLocale(useLocale());
}

/** React hook returning a reactive `t(key, params?)` bound to the active UI locale. */
export function useT(): (key: MessageKey, params?: MessageParams) => string {
  const locale = useLocale();
  return useCallback((key, params) => translate(locale, key, params), [locale]);
}
