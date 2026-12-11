// Public API of the i18n module. Other modules import from "../i18n", not from its internal files.

export type { MessageKey } from "./locales/fr";
export {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  LOCALES,
  applyLocale,
  clearLocale,
  installLocale,
  loadLocale,
  numberLocale,
  parseLocale,
  saveLocale,
  useLocaleStore,
  type Locale,
  type LocaleInfo,
} from "./store";
export {
  COMPLETE_LOCALES,
  DICTIONARIES,
  formatMessage,
  pluralCategory,
  t,
  tPlural,
  translate,
  translatePlural,
  useLocale,
  useNumberLocale,
  useT,
  type Dictionary,
  type MessageParams,
  type PartialDictionary,
} from "./translate";
export {
  translateCategory,
  translateComponentLabel,
  translateTileLabel,
  translateOptionLabel,
  translateParamLabel,
} from "./library";
export { translateDiagnostic } from "./diagnostics";
