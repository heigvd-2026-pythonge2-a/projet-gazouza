// Answers of the online demo (`vite build --mode demo`, shown on the website): there is no
// backend there, so the client asks this module instead of calling fetch. Everything comes from
// shared/fixtures/: the component library (kept equal to the real GET /api/library by a backend
// test), and the reference circuits with their netlist and their real ngspice result, given back
// when one of them is simulated as it is. Only imported in demo mode, so the fixtures are not
// bundled in the app.
import library from "../../../shared/fixtures/library.json";
import { t } from "../i18n";
import type { SimulationRequest } from "./client";

/** Message shown when the demo is asked for something only the real backend can do. */
export function demoUnavailable(): string {
  return t("api.demoUnavailable");
}

const files = import.meta.glob<unknown>(
  "../../../shared/fixtures/*/{schematic,analysis*,step*,result*,netlist*}.json",
  { eager: true, import: "default" },
);

/**
 * What a fixture circuit may hold: the files of its own analysis, of its parameter sweep (#608),
 * and of the other analyses simulated on it (`.tf` #609, `.noise` #610, temperature #611).
 */
const KINDS = [
  { analysis: "analysis", result: "result", netlist: "netlist" },
  { analysis: "analysis", step: "step", result: "result_step", netlist: "netlist" },
  { analysis: "analysis_tf", result: "result_tf", netlist: "netlist_tf" },
  { analysis: "analysis_noise", result: "result_noise", netlist: "netlist_noise" },
  {
    analysis: "analysis_temperature",
    step: "step_temperature",
    result: "result_temperature",
    netlist: "netlist_temperature",
  },
];

/** One simulation of a reference circuit: what is sent for it, and the backend's answers. */
interface Example {
  request: SimulationRequest;
  result: unknown;
  netlist: unknown;
}

const examples: Example[] = [
  ...new Set(Object.keys(files).map((k) => k.split("/").at(-2))),
].flatMap((name) => {
  const file = (kind: string) => files[`../../../shared/fixtures/${name}/${kind}.json`];
  return KINDS.flatMap((kind) => {
    const schematic = file("schematic");
    const analysis = file(kind.analysis);
    const step = kind.step ? file(kind.step) : undefined;
    const result = file(kind.result);
    if (!schematic || !analysis || !result || (kind.step && !step)) return [];
    const request = { schematic, analysis, ...(step ? { step } : {}) } as SimulationRequest;
    return [{ request, result, netlist: file(kind.netlist) }];
  });
});

type Schematic = SimulationRequest["schematic"];
type WireEnd = NonNullable<Schematic["wires"]>[number]["from"];

/**
 * The node of each pin, as the list of the pins its wires link: the same whatever the drawing.
 * Positions, bends and ids of wires and junctions are left out. A pin without a wire has no node.
 */
function nodesByPin(schematic: Schematic): Map<string, string> {
  // Union-find over the wire ends: pins ("p:comp:pin") and junctions ("j:id") of each wire join.
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let root = k;
    while (parent.has(root) && parent.get(root) !== root) root = parent.get(root) as string;
    parent.set(k, root);
    return root;
  };
  const key = (end: WireEnd, wire: string, side: string): string =>
    "comp" in end ? pinKey(end) : "junction" in end ? `j:${end.junction}` : `f:${wire}:${side}`;
  for (const w of schematic.wires ?? []) {
    const a = find(key(w.from, w.id, "from"));
    const b = find(key(w.to, w.id, "to"));
    parent.set(a, b);
  }
  const nodes = new Map<string, string[]>();
  for (const k of parent.keys()) {
    if (!k.startsWith("p:")) continue;
    const root = find(k);
    nodes.set(root, [...(nodes.get(root) ?? []), k]);
  }
  return new Map(
    [...nodes.values()].flatMap((pins) => {
      const node = pins.sort().join(",");
      return pins.map((pin): [string, string] => [pin, node]);
    }),
  );
}

const pinKey = (pin: { comp: string; pin: string }) => `p:${pin.comp}:${pin.pin}`;

/**
 * What makes the circuit, whatever its drawing: each component with its values, the parameters
 * (`.param`) and the nodes.
 */
function circuitKey(schematic: Schematic): string {
  const parts = (schematic.components ?? [])
    .map((c) => JSON.stringify([c.id, c.type, c.name ?? null, sortedEntries(c.params ?? {})]))
    .sort();
  const parameters = (schematic.parameters ?? []).map((p) => JSON.stringify([p.name, p.value]));
  const nets = [...new Set(nodesByPin(schematic).values())].sort();
  return JSON.stringify([parts, parameters.sort(), nets]);
}

/**
 * The analysis of a request, with the node of each output pin instead of the pin: the editor and
 * the fixtures may name the same node by different pins (`.tf`, `.noise`).
 */
function analysisKey({ schematic, analysis }: SimulationRequest): object {
  const nodes = nodesByPin(schematic);
  return Object.fromEntries(
    Object.entries(analysis).map(([field, value]: [string, unknown]) => {
      const isPin = typeof value === "object" && value !== null && "comp" in value;
      const pin = isPin ? pinKey(value as { comp: string; pin: string }) : "";
      return [field, isPin ? (nodes.get(pin) ?? pin) : value];
    }),
  );
}

/** The fields of an object in alphabetical order; one left out is the same as an empty one. */
const sortedEntries = (o: object) =>
  Object.entries(o)
    .filter(([, value]) => value !== undefined && value !== null)
    .sort(([a], [b]) => a.localeCompare(b));

/** Same settings: same keys, numbers equal up to rounding, lists and objects compared inside
 * (the values of a sweep). Used for the analysis and the parameter sweep. */
function sameSettings(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => sameSettings(v, b[i]))
    );
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return a === b;
  const ea = sortedEntries(a);
  const eb = sortedEntries(b);
  return (
    ea.length === eb.length &&
    ea.every(([k, v], i) => {
      const [kb, vb] = eb[i] ?? [];
      return k === kb && sameSettings(v, vb);
    })
  );
}

/** The examples with the circuit and the analysis of this request, whatever their sweep. */
function matching(body: unknown): Example[] {
  const request = body as SimulationRequest | undefined;
  if (!request?.schematic || !request.analysis) return [];
  const circuit = circuitKey(request.schematic);
  const analysis = analysisKey(request);
  return examples.filter(
    (e) =>
      sameSettings(analysisKey(e.request), analysis) && circuitKey(e.request.schematic) === circuit,
  );
}

/** The demo's answer to `method path` with this JSON body, or `undefined` when it has none. */
export function demoAnswer(method: string, path: string, body?: unknown): unknown {
  // Like the real backend's {"status": "ok"}: an identifier, not a text to translate.
  if (method === "GET" && path === "/api/health") return { status: "demo" };
  if (method === "GET" && path === "/api/library") return library;
  if (method === "POST" && (path === "/api/simulate" || path === "/api/simulate/stream")) {
    const step = (body as SimulationRequest | undefined)?.step ?? undefined;
    // A sweep (#608) is answered only for the one the fixture holds; otherwise no answer, and
    // the client says the demo cannot do it, instead of giving the result without the sweep.
    return matching(body).find((e) => sameSettings(e.request.step, step))?.result;
  }
  // The netlist does not depend on the sweep: the real backend leaves it out too.
  if (method === "POST" && path === "/api/netlist") return matching(body)[0]?.netlist;
  return undefined;
}
