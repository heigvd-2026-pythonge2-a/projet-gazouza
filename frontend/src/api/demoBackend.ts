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
  "../../../shared/fixtures/*/{schematic,analysis,result,netlist,step,result_step}.json",
  { eager: true, import: "default" },
);

interface Example {
  request: SimulationRequest;
  result: unknown;
  netlist: unknown;
  /** A parameter sweep of this circuit (#608) and its result, when the fixture has one. */
  step?: unknown;
  resultStep?: unknown;
}

/** The reference circuits: what is sent to simulate them, and the backend's answers. */
const examples: Example[] = [...new Set(Object.keys(files).map((k) => k.split("/").at(-2)))].map(
  (name) => {
    const file = (kind: string) => files[`../../../shared/fixtures/${name}/${kind}.json`];
    return {
      request: { schematic: file("schematic"), analysis: file("analysis") } as SimulationRequest,
      result: file("result"),
      netlist: file("netlist"),
      step: file("step"),
      resultStep: file("result_step"),
    };
  },
);

type Schematic = SimulationRequest["schematic"];
type WireEnd = NonNullable<Schematic["wires"]>[number]["from"];

/**
 * What makes the circuit, whatever its drawing: each component with its values, and each node as
 * the set of pins it links. Positions, rotations, bends and ids of wires and junctions are left out.
 */
function circuitKey(schematic: Schematic): string {
  const parts = (schematic.components ?? [])
    .map((c) => JSON.stringify([c.id, c.type, c.name ?? null, sortedEntries(c.params ?? {})]))
    .sort();

  // Union-find over the wire ends: pins ("p:comp:pin") and junctions ("j:id") of each wire join.
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let root = k;
    while (parent.has(root) && parent.get(root) !== root) root = parent.get(root) as string;
    parent.set(k, root);
    return root;
  };
  const key = (end: WireEnd, wire: string, side: string): string =>
    "comp" in end
      ? `p:${end.comp}:${end.pin}`
      : "junction" in end
        ? `j:${end.junction}`
        : `f:${wire}:${side}`;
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
  const nets = [...nodes.values()].map((pins) => pins.sort().join(",")).sort();
  return JSON.stringify([parts, nets]);
}

const sortedEntries = (o: object) => Object.entries(o).sort(([a], [b]) => a.localeCompare(b));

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

/** The reference circuit that this request simulates, if any. */
function example(body: unknown): Example | undefined {
  const request = body as SimulationRequest | undefined;
  if (!request?.schematic || !request.analysis) return undefined;
  const circuit = circuitKey(request.schematic);
  return examples.find(
    (e) =>
      sameSettings(e.request.analysis, request.analysis) &&
      circuitKey(e.request.schematic) === circuit,
  );
}

/** The demo's answer to `method path` with this JSON body, or `undefined` when it has none. */
export function demoAnswer(method: string, path: string, body?: unknown): unknown {
  // Like the real backend's {"status": "ok"}: an identifier, not a text to translate.
  if (method === "GET" && path === "/api/health") return { status: "demo" };
  if (method === "GET" && path === "/api/library") return library;
  if (method === "POST" && (path === "/api/simulate" || path === "/api/simulate/stream")) {
    const found = example(body);
    const step = (body as SimulationRequest | undefined)?.step;
    // A sweep (#608) is answered only for the one the fixture holds; otherwise no answer, and
    // the client says the demo cannot do it, instead of giving the result without the sweep.
    if (step) return found?.step && sameSettings(found.step, step) ? found.resultStep : undefined;
    return found?.result;
  }
  if (method === "POST" && path === "/api/netlist") return example(body)?.netlist;
  return undefined;
}
