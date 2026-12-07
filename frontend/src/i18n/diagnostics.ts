import { useLocaleStore, type Locale } from "./store";
import { DICTIONARIES, translate } from "./translate";

/**
 * Translates a backend diagnostic when its code has a parameterless message, keeping the backend's
 * French `message` as fallback for diagnostics carrying specific names or values until `params`
 * is added to the API contract (#521).
 */
export function translateDiagnostic(
  diagnostic: { code: string; message: string },
  locale: Locale = useLocaleStore.getState().locale,
): string {
  if (locale === "fr") return diagnostic.message;
  switch (diagnostic.code) {
    case "NO_GROUND":
      return translate(locale, "diag.NO_GROUND");
    case "NO_CONVERGENCE":
      return translate(locale, "diag.NO_CONVERGENCE");
    case "SINGULAR_MATRIX":
      return diagnostic.message === DICTIONARIES.fr["diag.SINGULAR_MATRIX"]
        ? translate(locale, "diag.SINGULAR_MATRIX")
        : diagnostic.message;
    case "VOLTAGE_SOURCE_LOOP":
      return diagnostic.message === DICTIONARIES.fr["diag.VOLTAGE_SOURCE_LOOP"]
        ? translate(locale, "diag.VOLTAGE_SOURCE_LOOP")
        : diagnostic.message;
    default:
      return diagnostic.message;
  }
}
