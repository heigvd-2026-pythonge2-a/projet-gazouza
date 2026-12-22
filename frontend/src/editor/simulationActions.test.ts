import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { freshSimulation, useEditorStore } from "../store";
import { fixtureDoc, fixtureResult } from "../store/testFixtures";
import netlist from "../../../shared/fixtures/divider_op/netlist.json";
import { editorState, resetEditorStore } from "../test/editorStore";
import {
  exportNetlist,
  resimulateOperatingPoint,
  runSimulation,
  stopSimulation,
} from "./simulationActions";

const NativeReadableStream = new Response("").body!.constructor as typeof globalThis.ReadableStream;

/** Builds an NDJSON response like `POST /api/simulate/stream` emits. */
function ndjsonResponse(events: unknown[]): Response {
  return new Response(events.map((e) => JSON.stringify(e)).join("\n") + "\n", {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

/** Answers the backend routes like the real one would for the divider fixture. */
function stubBackend(
  simulate: () => Response = () =>
    ndjsonResponse([{ type: "result", result: fixtureResult("divider_op") }]),
) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) =>
    url === "/api/simulate/stream" && init ? simulate() : Response.json(netlist),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

let alert: ReturnType<typeof vi.fn>;
beforeEach(() => {
  resetEditorStore();
  alert = vi.fn();
  vi.stubGlobal("alert", alert);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("runSimulation (#100)", () => {
  it("simulates the schematic and keeps the result with the nodes of the netlist", async () => {
    const fetch = stubBackend();
    editorState().openDocument(fixtureDoc("divider_op"));
    const running = runSimulation();
    expect(editorState().simulating).toBe(true);
    await running;
    expect(editorState().simulating).toBe(false);
    expect(freshSimulation(editorState())?.analysis).toBe("op");
    expect(editorState().simulation?.nets).toEqual(netlist.nets);
    const body = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
    expect(body.analysis).toEqual({ kind: "op" });
    expect(body.schematic.version).toBe(2);
  });

  it("sends a transient analysis with its settings in seconds", async () => {
    const fetch = stubBackend(() =>
      ndjsonResponse([{ type: "result", result: fixtureResult("rc_tran") }]),
    );
    editorState().openDocument(fixtureDoc("rc_tran"));
    editorState().setAnalysis({ kind: "tran", stopTime: "5m", maxStep: "10u" });
    await runSimulation();
    const body = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
    expect(body.analysis).toEqual({ kind: "tran", stop_time: 0.005, max_step: 1e-5 });
    // The nodes too, so that the probe finds the node of a wire (#105).
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(editorState().simulation?.nets).toEqual(netlist.nets);
  });

  it("fetches the nodes when an error names one, to highlight its wires (#253)", async () => {
    const failed = {
      analysis: "tran",
      traces: [],
      errors: [{ code: "SINGULAR_MATRIX", message: "Flottant", targets: [{ net: "out" }] }],
    };
    const fetch = stubBackend(() => ndjsonResponse([{ type: "result", result: failed }]));
    editorState().openDocument(fixtureDoc("divider_op"));
    await runSimulation();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(editorState().simulation?.nets).toEqual(netlist.nets);
  });

  it("shows the errors in French, without calling the backend for invalid settings", async () => {
    const fetch = stubBackend(() => Response.json({ detail: "Erreur interne" }, { status: 500 }));
    await runSimulation();
    expect(editorState().simulationError).toMatch(/vide/);

    editorState().openDocument(fixtureDoc("rc_tran"));
    editorState().setAnalysis({ kind: "tran", stopTime: "abc" });
    await runSimulation();
    expect(editorState().simulationError).toMatch(/Durée/);
    expect(fetch).not.toHaveBeenCalled();

    editorState().setAnalysis({ stopTime: "1m" });
    await runSimulation();
    expect(editorState().simulationError).toBe("Erreur interne");
    expect(editorState().simulation).toBeNull();
  });

  it("refuses a schematic parameter without a name, instead of the backend's message on it", async () => {
    const fetch = stubBackend();
    editorState().openDocument(fixtureDoc("divider_op"));
    editorState().addSchematicParameter({ name: "  ", value: "1k" });
    await runSimulation();
    expect(editorState().simulationError).toMatch(/paramètre du schéma n'a pas de nom/);
    expect(fetch).not.toHaveBeenCalled();

    editorState().updateSchematicParameter(0, { name: "Rbase" });
    await runSimulation();
    expect(editorState().simulationError).toBeNull();
    expect(fetch).toHaveBeenCalled();
  });

  it("stops when run again while it runs", async () => {
    stubBackend();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_, reject) =>
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("", "AbortError")),
            ),
          ),
      ),
    );
    useEditorStore.getState().openDocument(fixtureDoc("divider_op"));
    const first = runSimulation();
    await runSimulation();
    await first;
    expect(editorState().simulating).toBe(false);
    expect(editorState().simulationError).toBeNull();
    expect(editorState().simulation).toBeNull();
  });

  it("also stops while the nodes of an operating point are fetched", async () => {
    // The simulation answers at once; the netlist (for the nodes) only when it is aborted.
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init: RequestInit) =>
        url === "/api/simulate/stream"
          ? Promise.resolve(
              ndjsonResponse([{ type: "result", result: fixtureResult("divider_op") }]),
            )
          : new Promise((_, reject) =>
              init.signal?.addEventListener("abort", () =>
                reject(new DOMException("", "AbortError")),
              ),
            ),
      ),
    );
    editorState().openDocument(fixtureDoc("divider_op"));
    const first = runSimulation();
    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2));
    await runSimulation();
    await first;
    expect(editorState().simulating).toBe(false);
    expect(editorState().simulationError).toBeNull();
    expect(editorState().simulation).toBeNull();
  });

  it("streams live progress into the store and clears it on completion (#242)", async () => {
    const encoder = new TextEncoder();
    const seenProgress: Array<ReturnType<typeof editorState>["simulationProgress"]> = [];
    const unsubscribe = useEditorStore.subscribe((s) => {
      if (s.simulationProgress !== seenProgress.at(-1)) {
        seenProgress.push(s.simulationProgress);
      }
    });
    const stream = new NativeReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(
          encoder.encode(
            JSON.stringify({
              type: "progress",
              progress: { fraction: 0.4, value: 0.004, target: 0.01, unit: "s" },
            }) + "\n",
          ),
        );
        await Promise.resolve();
        controller.enqueue(
          encoder.encode(
            JSON.stringify({ type: "result", result: fixtureResult("rc_tran") }) + "\n",
          ),
        );
        controller.close();
      },
    });
    stubBackend(() => new Response(stream, { status: 200 }));
    editorState().openDocument(fixtureDoc("rc_tran"));
    editorState().setAnalysis({ kind: "tran", stopTime: "10m" });
    await runSimulation();
    unsubscribe();

    expect(seenProgress).toContainEqual({ fraction: 0.4, value: 0.004, target: 0.01, unit: "s" });
    expect(editorState().simulating).toBe(false);
    expect(editorState().simulationProgress).toBeNull();
  });

  it("clears simulationProgress when stopped mid-stream (#242)", async () => {
    const encoder = new TextEncoder();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        const stream = new NativeReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                JSON.stringify({
                  type: "progress",
                  progress: { fraction: 0.25, value: 0.0025, target: 0.01, unit: "s" },
                }) + "\n",
              ),
            );
            init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
          },
        });
        return Promise.resolve(new Response(stream, { status: 200 }));
      }),
    );
    editorState().openDocument(fixtureDoc("rc_tran"));
    editorState().setAnalysis({ kind: "tran", stopTime: "10m" });
    const first = runSimulation();
    await vi.waitFor(() =>
      expect(editorState().simulationProgress).toEqual({
        fraction: 0.25,
        value: 0.0025,
        target: 0.01,
        unit: "s",
      }),
    );
    await runSimulation();
    await first;
    expect(editorState().simulating).toBe(false);
    expect(editorState().simulationProgress).toBeNull();
  });
});

describe("exportNetlist (#114)", () => {
  it("saves the netlist in a .cir file", async () => {
    stubBackend();
    const written: unknown[] = [];
    const handle = {
      name: "schema.cir",
      createWritable: async () => ({
        write: async (data: unknown) => void written.push(data),
        close: async () => {},
      }),
    };
    const showSaveFilePicker = vi.fn(async () => handle);
    vi.stubGlobal("showSaveFilePicker", showSaveFilePicker);
    vi.stubGlobal("showOpenFilePicker", vi.fn());
    editorState().openDocument(fixtureDoc("divider_op"));
    await exportNetlist();
    expect(showSaveFilePicker).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedName: "schema.cir" }),
    );
    expect(await (written[0] as Blob).text()).toBe(netlist.netlist);
  });

  it("says why there is no netlist", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ netlist: "", errors: [{ code: "NO_GROUND", message: "Pas de masse." }] }),
      ),
    );
    editorState().openDocument(fixtureDoc("divider_op"));
    await exportNetlist();
    expect(alert).toHaveBeenCalledWith(expect.stringMatching(/Pas de masse/));
  });
});

describe("switches and push buttons on an operating point (#43)", () => {
  /** The divider fixture with a push button `pb` in it (not wired: only its state matters). */
  function withButton() {
    const doc = fixtureDoc("divider_op");
    editorState().openDocument(doc);
    editorState().dropComponent("push_button", { x: 40, y: 0 });
    return editorState().doc.components.at(-1)!.id;
  }

  const sentState = (fetch: ReturnType<typeof stubBackend>, call: number, id: string) => {
    const body = JSON.parse(fetch.mock.calls[call]![1]!.body as string);
    return body.schematic.components.find((c: { id: string }) => c.id === id).params.state;
  };

  it("simulates a push button held down closed, without changing the document", async () => {
    const fetch = stubBackend();
    const id = withButton();
    const doc = editorState().doc;
    editorState().pressButton(id);
    await runSimulation();
    expect(sentState(fetch, 0, id)).toBe("SW_CLOSED");
    expect(editorState().doc).toBe(doc);
  });

  it("runs the operating point again, only after one", async () => {
    const fetch = stubBackend(() =>
      ndjsonResponse([{ type: "result", result: fixtureResult("rc_tran") }]),
    );
    const id = withButton();
    editorState().setAnalysis({ kind: "tran", stopTime: "5m" });
    await runSimulation();
    // The simulation and its nodes (for the probe, #105), then nothing: it is not an .op.
    expect(fetch).toHaveBeenCalledTimes(2);
    resimulateOperatingPoint();
    expect(fetch).toHaveBeenCalledTimes(2);

    stubBackend();
    editorState().setAnalysis({ kind: "op" });
    await runSimulation();
    const again = stubBackend();
    editorState().toggleSwitch(id);
    resimulateOperatingPoint();
    await vi.waitFor(() => expect(editorState().simulating).toBe(false));
    expect(sentState(again, 0, id)).toBe("SW_CLOSED");
    expect(freshSimulation(editorState())?.analysis).toBe("op");
  });

  it("does not start another analysis chosen since the operating point (#766)", async () => {
    stubBackend();
    const id = withButton();
    await runSimulation();
    expect(editorState().simulation?.result.analysis).toBe("op");
    editorState().setAnalysis({ kind: "tran", stopTime: "5m" });
    const later = stubBackend();
    editorState().toggleSwitch(id);
    resimulateOperatingPoint();
    expect(later).not.toHaveBeenCalled();
    expect(editorState().simulating).toBe(false);
  });

  it("stops a run still going and keeps showing the new one as running", async () => {
    let answer: (r: Response) => void = () => {};
    stubBackend(() => ndjsonResponse([{ type: "result", result: fixtureResult("divider_op") }]));
    const id = withButton();
    await runSimulation();
    const slow = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          answer = resolve;
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    vi.stubGlobal("fetch", slow);
    editorState().pressButton(id);
    resimulateOperatingPoint();
    editorState().pressButton(null);
    resimulateOperatingPoint();
    await Promise.resolve();
    expect(editorState().simulating).toBe(true);
    answer(ndjsonResponse([{ type: "result", result: fixtureResult("divider_op") }]));
  });
});

describe("parameter sweep in the request (#608)", () => {
  // A test above leaves a run going: Simulate would only stop it.
  beforeEach(stopSimulation);

  it("sends no step while the sweep is off, and the step once it is on", async () => {
    const fetch = stubBackend();
    editorState().openDocument(fixtureDoc("divider_op"));
    await runSimulation();
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).not.toHaveProperty("step");

    fetch.mockClear();
    editorState().setParameterStep({ enabled: true, componentId: "c3", list: "1k 2.2k" });
    await runSimulation();
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string).step).toEqual({
      target: "component",
      component_id: "c3",
      values: { kind: "list", values: [1000, 2200] },
    });
  });

  it("sends nothing when the values of the sweep are wrong, and says why", async () => {
    const fetch = stubBackend();
    editorState().openDocument(fixtureDoc("divider_op"));
    editorState().setParameterStep({ enabled: true, componentId: "c3", list: "1k 2,2k" });
    await runSimulation();
    expect(fetch).not.toHaveBeenCalled();
    expect(editorState().simulationError).toContain("2,2k");
  });

  it("turns the sweep off when another document is opened, and sends no step then", async () => {
    const fetch = stubBackend();
    editorState().openDocument(fixtureDoc("divider_op"));
    editorState().setParameterStep({ enabled: true, componentId: "c2", list: "500 1k 2k" });
    editorState().openDocument(fixtureDoc("rc_tran"));
    expect(editorState().parameterStep).toMatchObject({ enabled: false, componentId: "" });
    await runSimulation();
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).not.toHaveProperty("step");
  });

  it("does not sweep another component when the swept one is deleted", async () => {
    const fetch = stubBackend();
    editorState().openDocument(fixtureDoc("divider_op"));
    editorState().setParameterStep({ enabled: true, componentId: "c3", list: "500 1k 2k" });
    editorState().select(["c3"]);
    editorState().deleteSelection();
    await runSimulation();
    expect(fetch).not.toHaveBeenCalled();
    expect(editorState().simulationError).toContain("n'existe plus");
  });
});

describe("simulation lifecycle and race guards", () => {
  beforeEach(stopSimulation);

  it("stops an in-flight simulation and resets simulation state on newDocument and openDocument", async () => {
    let abortedCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_, reject) =>
            init.signal?.addEventListener("abort", () => {
              abortedCount++;
              reject(new DOMException("", "AbortError"));
            }),
          ),
      ),
    );

    editorState().openDocument(fixtureDoc("divider_op"));
    const first = runSimulation();
    editorState().setSimulationProgress({ fraction: 0.5, value: 0.5, target: 1, unit: "s" });
    editorState().setReportHighlight({ component: "c2" });
    expect(editorState().simulating).toBe(true);

    editorState().newDocument();
    expect(abortedCount).toBe(1);
    expect(editorState().simulating).toBe(false);
    expect(editorState().simulationProgress).toBeNull();
    expect(editorState().simulationError).toBeNull();
    expect(editorState().reportHighlight).toBeNull();
    await first;
    expect(editorState().simulationError).toBeNull();

    editorState().openDocument(fixtureDoc("divider_op"));
    const second = runSimulation();
    expect(editorState().simulating).toBe(true);
    editorState().openDocument(fixtureDoc("rc_tran"));
    expect(abortedCount).toBe(2);
    expect(editorState().simulating).toBe(false);
    expect(editorState().simulationProgress).toBeNull();
    expect(editorState().simulationError).toBeNull();
    expect(editorState().reportHighlight).toBeNull();
    await second;
    expect(editorState().simulationError).toBeNull();
  });

  it("does not let an aborted run clear simulationError set by a new run that fails validation", async () => {
    let rejectStream!: (err: unknown) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((_, reject) => {
            rejectStream = reject;
          }),
      ),
    );
    editorState().openDocument(fixtureDoc("divider_op"));
    const first = runSimulation();
    stopSimulation();
    // Next run fails validation immediately because the schematic is empty.
    editorState().newDocument();
    await runSimulation();
    const expectedError = editorState().simulationError;
    expect(expectedError).toMatch(/vide/);

    // Now the aborted first run settles late: it must not wipe the newer error.
    rejectStream(new DOMException("", "AbortError"));
    await first;
    expect(editorState().simulationError).toBe(expectedError);
  });

  it("rejects stale results when pressedButton, analysis, or parameterStep changed mid-simulation", async () => {
    const checkStale = async (mutate: () => void) => {
      stopSimulation();
      let resolveFetch!: (res: Response) => void;
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string) =>
          url === "/api/simulate/stream"
            ? new Promise<Response>((resolve) => {
                resolveFetch = resolve;
              })
            : Promise.resolve(Response.json(netlist)),
        ),
      );
      editorState().openDocument(fixtureDoc("divider_op"));
      editorState().dropComponent("push_button", { x: 40, y: 0 });
      const running = runSimulation();
      mutate();
      resolveFetch(ndjsonResponse([{ type: "result", result: fixtureResult("divider_op") }]));
      await running;
      expect(editorState().simulation).toBeNull();
      expect(editorState().simulationError).toMatch(/changé/);
    };

    await checkStale(() => editorState().pressButton("c4"));
    await checkStale(() => editorState().setAnalysis({ kind: "tran" }));
    await checkStale(() => editorState().setParameterStep({ enabled: true, componentId: "c2" }));
  });

  it("sends .tf and .noise requests without step even when parameterStep is enabled, and clears pins on document change", async () => {
    const fetch = stubBackend();
    editorState().openDocument(fixtureDoc("divider_op"));
    editorState().setParameterStep({ enabled: true, componentId: "c3", list: "1k 2k" });
    editorState().setAnalysis({
      kind: "tf",
      tfSource: "c1",
      tfOutputKind: "voltage",
      tfOutputPin: { comp: "c3", pin: "1" },
      tfRefPin: { comp: "c2", pin: "1" },
    });
    await runSimulation();
    const tfBody = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
    expect(tfBody.analysis).toEqual({
      kind: "tf",
      input_source_id: "c1",
      output_pin: { comp: "c3", pin: "1" },
      output_ref_pin: { comp: "c2", pin: "1" },
    });
    expect(tfBody).not.toHaveProperty("step");

    fetch.mockClear();
    editorState().setAnalysis({
      kind: "noise",
      noiseSource: "c1",
      noiseOutputPin: { comp: "c3", pin: "1" },
      noiseRefPin: null,
      noiseStart: "10",
      noiseStop: "100k",
      noisePoints: "20",
    });
    await runSimulation();
    const noiseBody = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
    expect(noiseBody.analysis).toEqual({
      kind: "noise",
      input_source_id: "c1",
      output_pin: { comp: "c3", pin: "1" },
      start_frequency: 10,
      stop_frequency: 1e5,
      points_per_decade: 20,
    });
    expect(noiseBody).not.toHaveProperty("step");

    editorState().newDocument();
    expect(editorState().analysis).toMatchObject({
      tfSource: "",
      tfOutputKind: "voltage",
      tfOutputPin: null,
      tfRefPin: null,
      tfOutputSource: "",
      noiseSource: "",
      noiseOutputPin: null,
      noiseRefPin: null,
    });
  });

  it("does not touch the store when a stopped or document-reset run settles late", async () => {
    let rejectFetch!: (err: unknown) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((_, reject) => {
            rejectFetch = reject;
          }),
      ),
    );
    editorState().openDocument(fixtureDoc("divider_op"));
    const first = runSimulation();
    editorState().newDocument();
    const afterReset = vi.fn();
    const unsubReset = useEditorStore.subscribe(afterReset);
    rejectFetch(new DOMException("", "AbortError"));
    await first;
    unsubReset();
    expect(afterReset).not.toHaveBeenCalled();

    editorState().openDocument(fixtureDoc("divider_op"));
    const second = runSimulation();
    expect(editorState().simulating).toBe(true);
    stopSimulation();
    expect(editorState().simulating).toBe(false);
    const afterStop = vi.fn();
    const unsubStop = useEditorStore.subscribe(afterStop);
    rejectFetch(new DOMException("", "AbortError"));
    await second;
    unsubStop();
    expect(afterStop).not.toHaveBeenCalled();
  });
});
