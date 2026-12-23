import { afterEach, describe, expect, it, vi } from "vitest";

import dividerAnalysis from "../../../shared/fixtures/divider_op/analysis.json";
import dividerResult from "../../../shared/fixtures/divider_op/result.json";
import dividerSchematic from "../../../shared/fixtures/divider_op/schematic.json";
import { useLocaleStore } from "../i18n";
import { fixtureLibrary } from "../store/testFixtures";
import {
  ApiError,
  describeDetail,
  generateNetlist,
  getHealth,
  getLibrary,
  SIMULATE_TIMEOUT_MS,
  simulate,
  simulateStream,
  type SimulationProgress,
  type SimulationRequest,
} from "./client";
import { demoUnavailable } from "./demoBackend";

const request = {} as SimulationRequest;
const NativeReadableStream = new Response("").body!.constructor as typeof globalThis.ReadableStream;

/** Replaces fetch for one test. */
const stubFetch = (impl: (url: string, init: RequestInit) => Promise<Response>) =>
  vi.stubGlobal("fetch", vi.fn(impl));

/** fetch that never answers, until its signal aborts it. */
const hanging = (_url: string, init: RequestInit) =>
  new Promise<Response>((_, reject) =>
    init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
  );

/** The ApiError a call fails with. */
async function failure(call: Promise<unknown>): Promise<ApiError> {
  const error = await call.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("API client", () => {
  it("returns the JSON of a successful answer, sent as JSON", async () => {
    stubFetch(async () => Response.json({ status: "ok" }));
    await expect(getHealth()).resolves.toEqual({ status: "ok" });
    stubFetch(async (_url, init) => {
      expect(init.method).toBe("POST");
      expect(new Headers(init.headers).get("Content-Type")).toBe("application/json");
      return Response.json({ analysis: "op" });
    });
    await expect(simulate(request)).resolves.toEqual({ analysis: "op" });
  });

  it("turns FastAPI's validation errors into a readable message", async () => {
    stubFetch(async () =>
      Response.json(
        {
          detail: [
            { type: "missing", loc: ["body", "schematic"], msg: "Field required" },
            { type: "missing", loc: ["body", "analysis", "kind"], msg: "Field required" },
          ],
        },
        { status: 422 },
      ),
    );
    const e = await failure(simulate(request));
    expect(e).toMatchObject({ kind: "http", status: 422 });
    expect(e.message).toBe("schematic : Field required\nanalysis.kind : Field required");
  });

  it("keeps the status when the error has no JSON", async () => {
    stubFetch(async () => new Response("<html>Bad gateway</html>", { status: 502 }));
    const e = await failure(simulate(request));
    expect(e).toMatchObject({ kind: "http", status: 502 });
    expect(e.message).toMatch(/HTTP 502/);
  });

  it("waits longer than the usual limit for a simulation (#241)", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    stubFetch(async () => Response.json({ analysis: "op" }));
    await simulate(request);
    expect(timeout).toHaveBeenCalledWith(SIMULATE_TIMEOUT_MS);
    expect(SIMULATE_TIMEOUT_MS).toBeGreaterThan(3_600_000);
    timeout.mockRestore();
  });

  it("tells apart an unreachable backend, a timeout and a cancellation", async () => {
    stubFetch(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect((await failure(getHealth())).kind).toBe("unreachable");

    stubFetch(hanging);
    const timeout = await failure(simulate(request, { timeoutMs: 20 }));
    expect(timeout.kind).toBe("timeout");
    expect(timeout.message).toMatch(/pas répondu à temps \(1 s\)/);

    const controller = new AbortController();
    const call = simulate(request, { signal: controller.signal, timeoutMs: 10_000 });
    controller.abort();
    expect((await failure(call)).kind).toBe("aborted");
  });

  it("reports an answer that is not JSON", async () => {
    stubFetch(async () => new Response("pas du JSON", { status: 200 }));
    expect((await failure(getHealth())).kind).toBe("invalid");
    stubFetch(async () => new Response("", { status: 200 }));
    expect((await failure(getHealth())).kind).toBe("invalid");
  });
});

describe("a body that stops before its end (#766)", () => {
  /** An answer whose headers and first characters came, then nothing until its signal aborts it. */
  const cutBody = (init: RequestInit, status = 200) =>
    new Response(
      new NativeReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"analysis": '));
          init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
        },
      }),
      { status },
    );
  /** An answer whose body fails with `error`. */
  const failingBody = (error: Error) =>
    new Response(
      new NativeReadableStream<Uint8Array>({ start: (controller) => controller.error(error) }),
    );
  /** Cancels the request once its body is being read. */
  const cancelledWhileReading = async (status?: number) => {
    const controller = new AbortController();
    stubFetch(async (_url, init) => {
      setTimeout(() => controller.abort(), 5);
      return cutBody(init, status);
    });
    return failure(simulate(request, { signal: controller.signal, timeoutMs: 10_000 }));
  };

  it("is a cancellation, a timeout or a lost connection, not an unreadable answer", async () => {
    const aborted = await cancelledWhileReading();
    expect(aborted.kind).toBe("aborted");
    expect(aborted.message).toBe("Requête annulée.");

    stubFetch(async (_url, init) => cutBody(init));
    const timeout = await failure(generateNetlist(request, { timeoutMs: 20 }));
    expect(timeout.kind).toBe("timeout");
    expect(timeout.message).toMatch(/pas répondu à temps \(1 s\)/);

    stubFetch(async () => failingBody(new TypeError("network error")));
    expect((await failure(getLibrary())).kind).toBe("unreachable");
  });

  it("is a cancellation too in an HTTP error, whose status is kept otherwise", async () => {
    expect((await cancelledWhileReading(500)).kind).toBe("aborted");

    stubFetch(async (_url, init) => cutBody(init, 500));
    const slow = await failure(simulate(request, { timeoutMs: 20 }));
    expect(slow).toMatchObject({ kind: "http", status: 500 });
  });

  it("says that an answer is too large, when read or when parsed", async () => {
    stubFetch(async () => failingBody(new RangeError("Invalid string length")));
    expect((await failure(simulate(request))).kind).toBe("tooLarge");

    stubFetch(async () => new Response("{}"));
    vi.spyOn(JSON, "parse").mockImplementationOnce(() => {
      throw new RangeError("Invalid array length");
    });
    expect((await failure(simulate(request))).kind).toBe("tooLarge");
  });
});

describe("API client in the online demo (mode demo)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("answers health and the library from the fixtures, without fetch", async () => {
    vi.stubEnv("MODE", "demo");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(getHealth()).resolves.toEqual({ status: "demo" });
    await expect(getLibrary()).resolves.toEqual(fixtureLibrary());
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("says that the demo cannot simulate", async () => {
    vi.stubEnv("MODE", "demo");
    const error = await failure(simulate(request));
    expect(error.kind).toBe("unreachable");
    expect(error.message).toBe(demoUnavailable());

    useLocaleStore.getState().setLocale("en");
    const enError = await failure(simulate(request));
    expect(enError.message).toBe(
      "The online demo only simulates the built-in example circuits as-is: install Psice to simulate your own.",
    );
  });
});

describe("API client in English (#521)", () => {
  it("translates network, timeout, abort, HTTP, and invalid JSON errors", async () => {
    useLocaleStore.getState().setLocale("en");

    stubFetch(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect((await failure(getHealth())).message).toBe("The simulation server is unreachable.");

    stubFetch(hanging);
    expect((await failure(simulate(request, { timeoutMs: 20 }))).message).toMatch(
      /The simulation server did not respond in time \(1 s\)\./,
    );

    const controller = new AbortController();
    const call = simulate(request, { signal: controller.signal, timeoutMs: 10_000 });
    controller.abort();
    expect((await failure(call)).message).toBe("Request cancelled.");

    stubFetch(async () => new Response("<html>Bad gateway</html>", { status: 502 }));
    expect((await failure(simulate(request))).message).toBe(
      "The simulation server returned an error (HTTP 502).",
    );

    stubFetch(async () => new Response("not JSON", { status: 200 }));
    expect((await failure(getHealth())).message).toBe(
      "Unreadable response from the simulation server (GET /api/health).",
    );
  });
});

/** ReadableStream response built from text chunks (simulating NDJSON streaming). */
function streamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new NativeReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

describe("simulateStream (#242)", () => {
  it("streams progress events split across chunks and resolves with the result", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const line1 = JSON.stringify({
      type: "progress",
      progress: { fraction: 0.25, value: 0.0025, target: 0.01, unit: "s" },
    });
    const line2 = JSON.stringify({
      type: "progress",
      progress: { fraction: 0.75, value: 0.0075, target: 0.01, unit: "s" },
    });
    const resultLine = JSON.stringify({
      type: "result",
      result: { analysis: "tran", traces: [] },
    });
    const cut = Math.floor(line2.length / 2);
    stubFetch(async (url, init) => {
      expect(url).toBe("/api/simulate/stream");
      expect(init.method).toBe("POST");
      expect(new Headers(init.headers).get("Content-Type")).toBe("application/json");
      return streamResponse([
        `${line1}\n${line2.slice(0, cut)}`,
        `${line2.slice(cut)}\n\n${resultLine}\n`,
      ]);
    });

    const seen: SimulationProgress[] = [];
    const result = await simulateStream(request, { onProgress: (p) => seen.push(p) });

    expect(seen).toEqual([
      { fraction: 0.25, value: 0.0025, target: 0.01, unit: "s" },
      { fraction: 0.75, value: 0.0075, target: 0.01, unit: "s" },
    ]);
    expect(result).toEqual({ analysis: "tran", traces: [] });
    expect(timeout).toHaveBeenCalledWith(SIMULATE_TIMEOUT_MS);
    timeout.mockRestore();
  });

  it("joins a result line split over many chunks without a newline (#628)", async () => {
    const progress = JSON.stringify({
      type: "progress",
      progress: { fraction: 0.5, value: 0.005, target: 0.01, unit: "s" },
    });
    const traces = [{ name: "V(out)", values: Array.from({ length: 200 }, (_, i) => i / 7) }];
    // Ends with "\n" like the backend's lines: joined in the read loop, not at the end of the stream.
    const resultLine = `${JSON.stringify({ type: "result", result: { analysis: "tran", traces } })}\n`;
    // Progress line and the start of the result in one chunk, then the result in 13-char pieces.
    const chunks = [`${progress}\n${resultLine.slice(0, 5)}`];
    for (let i = 5; i < resultLine.length; i += 13) chunks.push(resultLine.slice(i, i + 13));
    stubFetch(async () => streamResponse(chunks));

    const onProgress = vi.fn();
    const result = await simulateStream(request, { onProgress });

    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ analysis: "tran", traces });
  });

  it("handles a stream with only a result line", async () => {
    stubFetch(async () =>
      streamResponse([JSON.stringify({ type: "result", result: { analysis: "op" } })]),
    );
    const onProgress = vi.fn();
    await expect(simulateStream(request, { onProgress })).resolves.toEqual({ analysis: "op" });
    expect(onProgress).not.toHaveBeenCalled();
  });

  it("surfaces HTTP 422 and non-JSON HTTP errors", async () => {
    stubFetch(async () =>
      Response.json(
        { detail: [{ type: "missing", loc: ["body", "analysis"], msg: "Field required" }] },
        { status: 422 },
      ),
    );
    const err422 = await failure(simulateStream(request));
    expect(err422).toMatchObject({
      kind: "http",
      status: 422,
      message: "analysis : Field required",
    });

    stubFetch(async () => new Response("Bad gateway", { status: 502 }));
    const err502 = await failure(simulateStream(request));
    expect(err502).toMatchObject({ kind: "http", status: 502 });
  });

  it("rejects invalid JSON, malformed events, missing result, and missing body", async () => {
    stubFetch(async () => streamResponse(["{not json\n"]));
    expect((await failure(simulateStream(request))).kind).toBe("invalid");

    stubFetch(async () => streamResponse(["123\n"]));
    expect((await failure(simulateStream(request))).kind).toBe("invalid");

    stubFetch(async () => streamResponse([JSON.stringify({ type: "other" }) + "\n"]));
    expect((await failure(simulateStream(request))).kind).toBe("invalid");

    stubFetch(async () =>
      streamResponse([JSON.stringify({ type: "progress", progress: { fraction: 0.5 } }) + "\n"]),
    );
    expect((await failure(simulateStream(request))).kind).toBe("invalid");

    stubFetch(async () => ({ ok: true, status: 200, body: null }) as unknown as Response);
    expect((await failure(simulateStream(request))).kind).toBe("invalid");
  });

  it("classifies mid-stream abort, timeout, and network failures", async () => {
    const encoder = new TextEncoder();
    const hangStream = (init: RequestInit) =>
      new Response(
        new NativeReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                JSON.stringify({ type: "progress", progress: { fraction: 0.1 } }) + "\n",
              ),
            );
            init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
          },
        }),
      );

    stubFetch(async (_url, init) => hangStream(init));
    const abortCtrl = new AbortController();
    const abortedCall = simulateStream(request, {
      signal: abortCtrl.signal,
      timeoutMs: 10_000,
      onProgress: () => abortCtrl.abort(),
    });
    expect((await failure(abortedCall)).kind).toBe("aborted");

    stubFetch(async (_url, init) => hangStream(init));
    expect((await failure(simulateStream(request, { timeoutMs: 20 }))).kind).toBe("timeout");

    stubFetch(
      async () =>
        new Response(
          new NativeReadableStream<Uint8Array>({
            start(controller) {
              controller.error(new TypeError("network reset"));
            },
          }),
        ),
    );
    expect((await failure(simulateStream(request))).kind).toBe("unreachable");
  });

  it("says the result is too large instead of « unreachable » (#668)", async () => {
    // Joining the pieces of a result line over the string limit of JavaScript.
    stubFetch(
      async () =>
        new Response(
          new NativeReadableStream<Uint8Array>({
            start(controller) {
              controller.error(new RangeError("Invalid string length"));
            },
          }),
        ),
    );
    const read = await failure(simulateStream(request));
    expect(read.kind).toBe("tooLarge");
    expect(read.message).toBe(
      "Le résultat de la simulation est trop gros pour être affiché : réduis le nombre de points de l'analyse.",
    );

    // Parsing a line that holds too many values.
    stubFetch(async () => new Response(JSON.stringify({ type: "result", result: {} }) + "\n"));
    vi.spyOn(JSON, "parse").mockImplementationOnce(() => {
      throw new RangeError("Invalid array length");
    });
    expect((await failure(simulateStream(request))).kind).toBe("tooLarge");
  });

  describe("in the online demo (mode demo)", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("returns fixture results without fetch and rejects modified circuits", async () => {
      vi.stubEnv("MODE", "demo");
      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);
      const fixtureReq = {
        schematic: dividerSchematic,
        analysis: dividerAnalysis,
      } as unknown as SimulationRequest;

      await expect(simulateStream(fixtureReq)).resolves.toEqual(dividerResult);
      expect(fetchSpy).not.toHaveBeenCalled();

      const err = await failure(simulateStream(request));
      expect(err.kind).toBe("unreachable");
      expect(err.message).toBe(demoUnavailable());
    });
  });
});

describe("describeDetail", () => {
  it("handles a message, a list, and anything else", () => {
    expect(describeDetail("Not implemented yet")).toBe("Not implemented yet");
    expect(describeDetail([{ loc: ["body"], msg: "Invalid JSON" }])).toBe("Invalid JSON");
    expect(describeDetail([])).toBeNull();
    expect(describeDetail(undefined)).toBeNull();
  });
});
