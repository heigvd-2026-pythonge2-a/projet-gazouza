// UI locale preference persisted in localStorage. French is always the default when the user
// has not chosen one (WebView2 follows the OS language, which is often English for French students).
import { create } from "zustand";

export type Locale = "fr" | "en";

export interface LocaleInfo {
  readonly id: Locale;
  /** Displayed in its own language so a wrong selection stays reversible. */
  readonly nativeLabel: string;
  /** Locale passed to Intl / toLocaleString for numbers and dates. */
  readonly numberLocale: string;
}

export const LOCALES: readonly LocaleInfo[] = [
  { id: "fr", nativeLabel: "Français", numberLocale: "fr-CH" },
  { id: "en", nativeLabel: "English", numberLocale: "en-GB" },
];

export const DEFAULT_LOCALE: Locale = "fr";
export const LOCALE_STORAGE_KEY = "psice.locale";

/** Parses a stored locale string, returning null when unknown or absent. */
export function parseLocale(raw: string | null): Locale | null {
  return raw === "fr" || raw === "en" ? raw : null;
}

/** Reads the saved locale from localStorage, falling back to French. */
export function loadLocale(): Locale {
  try {
    if (typeof window === "undefined") return DEFAULT_LOCALE;
    return parseLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY)) ?? DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

/** Saves the chosen locale in localStorage. */
export function saveLocale(locale: Locale): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Storage unavailable: keep choice in memory only.
  }
}

/** Removes any saved locale from localStorage so the app returns to the default. */
export function clearLocale(): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
  } catch {
    // Storage unavailable: keep choice in memory only.
  }
}

/** Returns the Intl number/date locale paired with `locale`. */
export function numberLocale(locale: Locale = useLocaleStore.getState().locale): string {
  return LOCALES.find((item) => item.id === locale)?.numberLocale ?? "fr-CH";
}

interface LocaleState {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  resetLocale: () => void;
  reload: () => void;
}

export const useLocaleStore = create<LocaleState>((set) => ({
  locale: loadLocale(),
  setLocale: (locale) => {
    saveLocale(locale);
    set({ locale });
  },
  resetLocale: () => {
    clearLocale();
    set({ locale: DEFAULT_LOCALE });
  },
  reload: () => set({ locale: loadLocale() }),
}));

/** Applies the active locale to the document root element. */
export function applyLocale(locale: Locale, root: HTMLElement = document.documentElement): void {
  root.lang = locale;
}

/** Applies the initial locale and keeps `document.documentElement.lang` in sync. */
export function installLocale(): () => void {
  applyLocale(useLocaleStore.getState().locale);
  return useLocaleStore.subscribe((state, previous) => {
    if (state.locale !== previous.locale) applyLocale(state.locale);
  });
}
