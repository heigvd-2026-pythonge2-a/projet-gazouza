import type { MessageKey } from "./locales/fr";
import { useLocaleStore, type Locale } from "./store";
import { translate } from "./translate";

const CATEGORY_KEYS: Record<string, MessageKey> = {
  passive: "lib.category.passive",
  source: "lib.category.source",
  connection: "lib.category.connection",
  semiconductor: "lib.category.semiconductor",
  amplifier: "lib.category.amplifier",
  controlled: "lib.category.controlled",
  transformer: "lib.category.transformer",
};

const COMPONENT_KEYS: Record<string, MessageKey> = {
  behavioral_current: "lib.component.behavioral_current",
  behavioral_voltage: "lib.component.behavioral_voltage",
  capacitor: "lib.component.capacitor",
  cccs: "lib.component.cccs",
  ccvs: "lib.component.ccvs",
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
  transformer: "lib.component.transformer",
  vccs: "lib.component.vccs",
  vcvs: "lib.component.vcvs",
  voltage_source: "lib.component.voltage_source",
  zener: "lib.component.zener",
  zener_ideal: "lib.component.zener_ideal",
};

/**
 * Short names for the palette tiles, for the components whose full name would be cut in the
 * middle of a word there ("command-ée"); the full name stays in the tooltip and the inspector.
 */
const TILE_KEYS: Record<string, MessageKey> = {
  behavioral_current: "lib.tile.behavioral_current",
  behavioral_voltage: "lib.tile.behavioral_voltage",
  cccs: "lib.tile.cccs",
  ccvs: "lib.tile.ccvs",
  transformer: "lib.tile.transformer",
  vccs: "lib.tile.vccs",
  vcvs: "lib.tile.vcvs",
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
  gain: "lib.param.gain",
  transconductance: "lib.param.transconductance",
  transresistance: "lib.param.transresistance",
  "voltage_source.dc": "lib.param.voltage_source.dc",
  "voltage_source.v1": "lib.param.voltage_source.v1",
  "voltage_source.v2": "lib.param.voltage_source.v2",
  "current_source.dc": "lib.param.current_source.dc",
  "current_source.i1": "lib.param.current_source.i1",
  "current_source.i2": "lib.param.current_source.i2",
  "led.model": "lib.param.led.model",
  "zener.model": "lib.param.zener.model",
  "label.ic": "lib.param.label.ic",
  "zener_ideal.vz": "lib.param.zener_ideal.vz",
  "voltage_source.points": "lib.param.voltage_source.points",
  "current_source.points": "lib.param.current_source.points",
  "behavioral_voltage.expression": "lib.param.behavioral_voltage.expression",
  "behavioral_current.expression": "lib.param.behavioral_current.expression",
  "transformer.ratio": "lib.param.transformer.ratio",
  "transformer.inductance": "lib.param.transformer.inductance",
};

const OPTION_KEYS: Record<string, MessageKey> = {
  dc: "lib.option.dc",
  pulse: "lib.option.pulse",
  sin: "lib.option.sin",
  pwl: "lib.option.pwl",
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
  D1N4148: "lib.option.D1N4148",
  D1N4001: "lib.option.D1N4001",
  D1N4007: "lib.option.D1N4007",
  D1N5819: "lib.option.D1N5819",
  DBAT54: "lib.option.DBAT54",
  M2N7000: "lib.option.M2N7000",
  MBS170: "lib.option.MBS170",
  MIRF540N: "lib.option.MIRF540N",
  MIRLZ44N: "lib.option.MIRLZ44N",
  Q2N2222A: "lib.option.Q2N2222A",
  QBC547B: "lib.option.QBC547B",
  QBC337_40: "lib.option.QBC337_40",
  QBD139: "lib.option.QBD139",
  QTIP31C: "lib.option.QTIP31C",
  UA741: "lib.option.UA741",
  LF356: "lib.option.LF356",
  LT1055: "lib.option.LT1055",
  AD820: "lib.option.AD820",
  TL072: "lib.option.TL072",
  LM358: "lib.option.LM358",
  NE5532: "lib.option.NE5532",
  OP07: "lib.option.OP07",
  MCP6002: "lib.option.MCP6002",
  LT1011: "lib.option.LT1011",
  LT1018: "lib.option.LT1018",
  Q2N2907A: "lib.option.Q2N2907A",
  QBC557B: "lib.option.QBC557B",
  QBC327_40: "lib.option.QBC327_40",
  QBD140: "lib.option.QBD140",
  QTIP32C: "lib.option.QTIP32C",
  D1N4728A: "lib.option.D1N4728A",
  D1N4733A: "lib.option.D1N4733A",
  D1N4742A: "lib.option.D1N4742A",
  D1N4744A: "lib.option.D1N4744A",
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

/** Short name of a component on its palette tile, or undefined to show its full name there. */
export function translateTileLabel(
  type: string,
  locale: Locale = useLocaleStore.getState().locale,
): string | undefined {
  const key = lookup(TILE_KEYS, type);
  return key ? translate(locale, key) : undefined;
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
