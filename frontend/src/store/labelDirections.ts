// Direction of the node labels left on "Automatique" (#295), worked out from the circuit rather
// than from the side their wire comes from: a signal goes from where it is produced to where it
// is used.
//
// Each label sits on a piece of circuit: what its pin is connected to by wires and touching pins,
// WITHOUT the merging of the labels of the same name (grounds are still all one node). A piece
// produces the signal when it holds a driving pin (`drivers` in the editor's table of parts: the
// terminals of a source, the output of an op-amp) and is not the ground: the ground is not a
// signal. Then, for a label whose name is also on another piece:
// - its piece produces the signal, and no other piece of that name does: output;
// - its piece does not, another one does: input (the signal comes from the other label);
// - its piece and another one both produce it: bidirectional.
// A label alone with its name names the signal of its own piece: output if the piece produces it
// (the output of a filter), else input (a point of the circuit fed from elsewhere), but no
// direction when it is connected to nothing or to the ground.
// Otherwise (partners, but no piece produces the signal): no direction.

import { normalizeContacts, type EditorDoc } from "./document";
import { getDef } from "./library";
import { pinKey, wireGroups } from "./wireGroups";

/** The drawn direction of a label. */
export type LabelDirection = "none" | "input" | "output" | "bidir";

/** Value of the `direction` parameter that lets the editor choose (the library's default). */
export const AUTO_DIRECTION = "auto";

/**
 * An imported LTspice schematic (#471): its labels without a direction (no `IOPIN` in the `.asc`
 * file) are put on "Automatique", like a label placed in Psice. A missing direction otherwise
 * means a file saved before directions existed, drawn without one. Returns `doc` itself when no
 * label changes.
 */
export function autoImportedLabels(doc: EditorDoc): EditorDoc {
  let changed = false;
  const components = doc.components.map((c) => {
    if (c.type !== "label" || c.params.direction !== undefined) return c;
    changed = true;
    return { ...c, params: { ...c.params, direction: AUTO_DIRECTION } };
  });
  return changed ? { ...doc, components } : doc;
}

/** Directions already worked out, by document (documents are immutable, see the store). */
const cache = new WeakMap<EditorDoc, ReadonlyMap<string, LabelDirection>>();

/** Key of the name of a label: names are compared without case, like the backend does. */
const netKey = (net: string | undefined) => (net ?? "").trim().toLowerCase();

/**
 * The direction of every label of `doc` whose `direction` is "auto", by label id. Labels with a
 * direction chosen by hand are not in the map (they keep it), but they count as partners.
 */
export function autoLabelDirections(doc: EditorDoc): ReadonlyMap<string, LabelDirection> {
  const cached = cache.get(doc);
  if (cached) return cached;
  const directions = computeDirections(doc);
  cache.set(doc, directions);
  return directions;
}

function computeDirections(doc: EditorDoc): Map<string, LabelDirection> {
  const out = new Map<string, LabelDirection>();
  const auto = doc.components.filter(
    (c) => c.type === "label" && c.params.direction === AUTO_DIRECTION,
  );
  if (auto.length === 0) return out;

  const normalized = normalizeContacts(doc);
  const groups = wireGroups(normalized.wires);
  let ground: string | null = null;
  for (const c of normalized.components) {
    if (c.type !== "ground") continue;
    const key = pinKey(c.id, getDef(c.type).pins[0]?.name ?? "1");
    if (ground) groups.union(key, ground);
    ground = key;
  }
  const groundRoot = ground === null ? null : groups.find(ground);

  const producing = new Set<string>();
  for (const c of normalized.components) {
    for (const pin of getDef(c.type).drivers ?? []) {
      const root = groups.find(pinKey(c.id, pin));
      if (root !== groundRoot) producing.add(root);
    }
  }

  // How many pins of parts each piece holds, labels left out: a piece with only labels on it is
  // connected to nothing.
  const pins = new Map<string, number>();
  for (const c of normalized.components) {
    if (c.type === "label") continue;
    for (const pin of getDef(c.type).pins) {
      const root = groups.find(pinKey(c.id, pin.name));
      pins.set(root, (pins.get(root) ?? 0) + 1);
    }
  }

  // The pieces of each name.
  const labelRoot = new Map<string, string>();
  const piecesByNet = new Map<string, Set<string>>();
  for (const c of normalized.components) {
    if (c.type !== "label") continue;
    const net = netKey(c.params.net);
    if (!net) continue;
    const root = groups.find(pinKey(c.id, "1"));
    labelRoot.set(c.id, root);
    let pieces = piecesByNet.get(net);
    if (!pieces) piecesByNet.set(net, (pieces = new Set()));
    pieces.add(root);
  }

  for (const label of auto) {
    const root = labelRoot.get(label.id);
    const pieces = piecesByNet.get(netKey(label.params.net));
    if (root === undefined || !pieces) {
      out.set(label.id, "none");
      continue;
    }
    if (pieces.size < 2) {
      const wired = (pins.get(root) ?? 0) > 0 && root !== groundRoot;
      out.set(label.id, producing.has(root) ? "output" : wired ? "input" : "none");
      continue;
    }
    const producers = [...pieces].filter((p) => producing.has(p)).length;
    const mine = producing.has(root);
    out.set(
      label.id,
      producers === 0 ? "none" : !mine ? "input" : producers > 1 ? "bidir" : "output",
    );
  }
  return out;
}
