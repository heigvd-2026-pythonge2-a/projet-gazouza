// Readable names of the nodes of the schematic (#292), for display only: the netlist keeps its
// own names ("n1", "n2"…), which mean nothing on the schematic. A node is named after a node label
// placed by the user, else after its most telling pin ("Base de Q1", "Borne + de V1"), else after
// the components it joins ("Entre R1 et C1").

import { t, type MessageKey } from "../i18n";
import { normalizeContacts, type EditorDoc } from "./document";
import { nodeIndex, type CircuitNode, type NodeItem } from "./nodes";

/** How a pin is named, and how telling it is (lower first). */
interface PinWording {
  rank: number;
  key: MessageKey;
}

const TRANSISTOR = 1;
const OUTPUT = 2;
const SOURCE = 3;
const INPUT = 4;
const DIODE = 5;

const BJT: Record<string, PinWording> = {
  B: { rank: TRANSISTOR, key: "store.net.pin.B" },
  C: { rank: TRANSISTOR, key: "store.net.pin.C" },
  E: { rank: TRANSISTOR, key: "store.net.pin.E" },
};
const MOSFET: Record<string, PinWording> = {
  D: { rank: TRANSISTOR, key: "store.net.pin.D" },
  G: { rank: TRANSISTOR, key: "store.net.pin.G" },
  S: { rank: TRANSISTOR, key: "store.net.pin.S" },
};
const OPAMP: Record<string, PinWording> = {
  out: { rank: OUTPUT, key: "store.net.pin.out" },
  "+": { rank: INPUT, key: "store.net.pin.inPlus" },
  "-": { rank: INPUT, key: "store.net.pin.inMinus" },
  "V+": { rank: INPUT, key: "store.net.pin.supplyPlus" },
  "V-": { rank: INPUT, key: "store.net.pin.supplyMinus" },
};
const TWO_TERMINAL_SOURCE: Record<string, PinWording> = {
  "+": { rank: SOURCE, key: "store.net.pin.termPlus" },
  "-": { rank: SOURCE, key: "store.net.pin.termMinus" },
};
const DIODE_PINS: Record<string, PinWording> = {
  A: { rank: DIODE, key: "store.net.pin.A" },
  K: { rank: DIODE, key: "store.net.pin.K" },
};

/** Wording of the pins worth naming a node after, by component type. */
const PIN_WORDING: Record<string, Record<string, PinWording>> = {
  npn: BJT,
  pnp: BJT,
  nmos: MOSFET,
  pmos: MOSFET,
  opamp: OPAMP,
  opamp_real: OPAMP,
  voltage_source: TWO_TERMINAL_SOURCE,
  current_source: TWO_TERMINAL_SOURCE,
  // Controlled sources: only the output is a source; the control pins name no node.
  vcvs: TWO_TERMINAL_SOURCE,
  vccs: TWO_TERMINAL_SOURCE,
  cccs: TWO_TERMINAL_SOURCE,
  ccvs: TWO_TERMINAL_SOURCE,
  behavioral_voltage: TWO_TERMINAL_SOURCE,
  behavioral_current: TWO_TERMINAL_SOURCE,
  diode: DIODE_PINS,
  led: DIODE_PINS,
  zener: DIODE_PINS,
  zener_ideal: DIODE_PINS,
};

/**
 * Readable name of a node of `doc`: the name of a node label on it, "Masse"/"Ground" for the
 * ground, else its most telling pin (transistors, then op-amp outputs, sources, op-amp inputs,
 * diodes, the first one drawn on a tie), else the components it joins. Null for a node with no
 * component.
 */
export function describeNode(doc: EditorDoc, node: CircuitNode): string | null {
  const comps = new Map(doc.components.map((c, i) => [c.id, { c, order: i }]));
  const pins = node.pins
    .flatMap((p) => {
      const entry = comps.get(p.comp);
      return entry ? [{ ...entry, pin: p.pin }] : [];
    })
    .sort((a, b) => a.order - b.order);

  const label = pins.find(({ c }) => c.type === "label" && (c.params.net ?? "").trim() !== "");
  if (label) return (label.c.params.net ?? "").trim();
  if (pins.some(({ c }) => c.type === "ground")) return t("store.net.ground");

  let best: { rank: number; text: string } | null = null;
  for (const { c, pin } of pins) {
    const wording = PIN_WORDING[c.type]?.[pin];
    if (wording && (!best || wording.rank < best.rank)) {
      best = {
        rank: wording.rank,
        text: t("store.net.pinOf", { pin: t(wording.key), name: c.name ?? c.id }),
      };
    }
  }
  if (best) return best.text;

  const names = [
    ...new Set(pins.filter(({ c }) => c.type !== "label").map(({ c }) => c.name ?? c.id)),
  ];
  const [first, second] = names;
  if (first && second) return t("store.net.between", { first, second });
  const only = pins.find(({ c }) => c.type !== "label");
  return only ? t("store.net.terminalOf", { pin: only.pin, name: only.c.name ?? only.c.id }) : null;
}

/**
 * Something of `doc` on the node formed by `wireIds` (the wires the netlist lists for it, see
 * `nets` in the netlist response): one of its wires, or, for a node only made of the contact
 * wires added by `normalizeContacts` (two pins touching), a pin at one end of them.
 */
export function netItem(doc: EditorDoc, wireIds: readonly string[]): NodeItem | null {
  const shown = wireIds.find((id) => doc.wires.some((w) => w.id === id));
  if (shown) return { wire: shown };
  const normalized = normalizeContacts(doc);
  for (const id of wireIds) {
    const w = normalized.wires.find((x) => x.id === id);
    const end = w && [w.from, w.to].find((e) => "comp" in e);
    if (end && "comp" in end) return { comp: end.comp, pin: end.pin };
  }
  return null;
}

/** A node of the netlist as shown to the user. */
export interface NetDescription {
  /** Readable name ("Base de Q1"), or "Nœud n3" when nothing better is found. */
  name: string;
  /** Something on the node, to highlight it on the schematic; null if it cannot be found. */
  item: NodeItem | null;
}

/** Readable name of the netlist node `net`, made of the wires `wireIds` (see `nets`). */
export function describeNet(
  doc: EditorDoc,
  net: string,
  wireIds: readonly string[] = [],
): NetDescription {
  const item = netItem(doc, wireIds);
  const node = item && nodeIndex(doc)(item);
  const name =
    (node && describeNode(doc, node)) ??
    (net === "0" ? t("store.net.ground") : t("store.net.node", { net }));
  return { name, item };
}
