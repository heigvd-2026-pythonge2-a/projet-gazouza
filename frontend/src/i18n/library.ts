import type { MessageKey } from "./locales/fr";
import { useLocaleStore, type Locale } from "./store";
import { translate } from "./translate";

const CATEGORY_KEYS: Record<string, MessageKey> = {
  passive: "lib.category.passive",
  source: "lib.category.source",
  connection: "lib.category.connection",
  semiconductor: "lib.category.semiconductor",
  amplifier: "lib.category.amplifier",
};

const COMPONENT_KEYS: Record<string, MessageKey> = {
  capacitor: "lib.component.capacitor",
  current_source: "lib.component.current_source",
  diode: "lib.component.diode",
  ground: "lib.component.ground",
  inductor: "lib.component.inductor",
  label: "lib.component.label",
  led: "lib.component.led",
  nmos: "lib.component.nmos",
  npn: "lib.component.npn",
  opamp: "lib.component.opamp",
  opamp_real: "lib.component.opamp_real",
  pmos: "lib.component.pmos",
  pnp: "lib.component.pnp",
  push_button: "lib.component.push_button",
  resistor: "lib.component.resistor",
  switch: "lib.component.switch",
  voltage_source: "lib.component.voltage_source",
  zener: "lib.component.zener",
};

const PARAM_KEYS: Record<string, MessageKey> = {
  resistance: "lib.param.resistance",
  capacitance: "lib.param.capacitance",
  inductance: "lib.param.inductance",
  waveform: "lib.param.waveform",
  delay: "lib.param.delay",
  rise: "lib.param.rise",
  fall: "lib.param.fall",
  width: "lib.param.width",
  period: "lib.param.period",
  offset: "lib.param.offset",
  amplitude: "lib.param.amplitude",
  frequency: "lib.param.frequency",
  sin_delay: "lib.param.sin_delay",
  damping: "lib.param.damping",
  phase: "lib.param.phase",
  net: "lib.param.net",
  direction: "lib.param.direction",
  state: "lib.param.state",
  model: "lib.param.model",
  "voltage_source.dc": "lib.param.voltage_source.dc",
  "voltage_source.v1": "lib.param.voltage_source.v1",
  "voltage_source.v2": "lib.param.voltage_source.v2",
  "current_source.dc": "lib.param.current_source.dc",
  "current_source.i1": "lib.param.current_source.i1",
  "current_source.i2": "lib.param.current_source.i2",
  "led.model": "lib.param.led.model",
  "zener.model": "lib.param.zener.model",
};

const OPTION_KEYS: Record<string, MessageKey> = {
  dc: "lib.option.dc",
  pulse: "lib.option.pulse",
  sin: "lib.option.sin",
  D_SIGNAL: "lib.option.D_SIGNAL",
  D_RECT: "lib.option.D_RECT",
  auto: "lib.option.auto",
  none: "lib.option.none",
  input: "lib.option.input",
  output: "lib.option.output",
  bidir: "lib.option.bidir",
  D_LED_RED: "lib.option.D_LED_RED",
  D_LED_GREEN: "lib.option.D_LED_GREEN",
  D_LED_YELLOW: "lib.option.D_LED_YELLOW",
  D_LED_BLUE: "lib.option.D_LED_BLUE",
  D_LED_WHITE: "lib.option.D_LED_WHITE",
  M_NMOS_GP: "lib.option.M_NMOS_GP",
  M_PMOS_GP: "lib.option.M_PMOS_GP",
  Q_NPN_GP: "lib.option.Q_NPN_GP",
  OA_IDEAL: "lib.option.OA_IDEAL",
  OA_GENERIC: "lib.option.OA_GENERIC",
  Q_PNP_GP: "lib.option.Q_PNP_GP",
  SW_OPEN: "lib.option.SW_OPEN",
  SW_CLOSED: "lib.option.SW_CLOSED",
  D_Z3V3: "lib.option.D_Z3V3",
  D_Z5V1: "lib.option.D_Z5V1",
  D_Z12: "lib.option.D_Z12",
};

function lookup(map: Record<string, MessageKey>, key: string): MessageKey | undefined {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

/** Translates a palette category title, falling back to `fallback` when unknown. */
export function translateCategory(
  id: string,
  fallback: string,
  locale: Locale = useLocaleStore.getState().locale,
): string {
  const key = lookup(CATEGORY_KEYS, id);
  return key ? translate(locale, key) : fallback;
}

/** Translates a library component label, falling back to the backend `fallback`. */
export function translateComponentLabel(
  type: string,
  fallback: string,
  locale: Locale = useLocaleStore.getState().locale,
): string {
  const key = lookup(COMPONENT_KEYS, type);
  return key ? translate(locale, key) : fallback;
}

/** Translates a component parameter label, checking `type.paramName` before `paramName`. */
export function translateParamLabel(
  type: string,
  paramName: string,
  fallback: string,
  locale: Locale = useLocaleStore.getState().locale,
): string {
  const key = lookup(PARAM_KEYS, `${type}.${paramName}`) ?? lookup(PARAM_KEYS, paramName);
  return key ? translate(locale, key) : fallback;
}

/** Translates a choice option label (falling back to `fallback` for user-installed models). */
export function translateOptionLabel(
  _type: string,
  _paramName: string,
  optionValue: string,
  fallback: string,
  locale: Locale = useLocaleStore.getState().locale,
): string {
  const key = lookup(OPTION_KEYS, optionValue);
  return key ? translate(locale, key) : fallback;
}
