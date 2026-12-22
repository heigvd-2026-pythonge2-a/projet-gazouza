// Thin client for the FastAPI backend. Types come from src/api/schema.gen.ts,
// generated from the Pydantic contract: never edit that file by hand, run `pnpm gen:api`.
import { t } from "../i18n";
import type { components } from "./schema.gen";

export type Schematic = components["schemas"]["Schematic"];
export type NetlistResult = components["schemas"]["NetlistResult"];
export type SimulationRequest = components["schemas"]["SimulationRequest"];
export type SimulationResult = components["schemas"]["SimulationResult"];
export type SimulationProgress = components["schemas"]["SimulationProgress"];
export type SimulationProgressEvent = components["schemas"]["SimulationProgressEvent"];
export type SimulationResultEvent = components["schemas"]["SimulationResultEvent"];
export type SimulationEvent = SimulationProgressEvent | SimulationResultEvent;
export type LibraryComponent = components["schemas"]["LibraryComponent"];
export type AscImportRequest = components["schemas"]["AscImportRequest"];
export type ImportResult = components["schemas"]["ImportResult"];
export type ModelFileRequest = components["schemas"]["ModelFileRequest"];
export type ModelFileResult = components["schemas"]["ModelFileResult"];

/** Longest wait for a response by default, in ms (a simulation can take a while). */
export const DEFAULT_TIMEOUT_MS = 60_000;
/**
 * Longest wait for a simulation, in ms: a little over the backend's last-resort delay
 * (`DEFAULT_TIMEOUT_SECONDS`, 1 h), so the backend answers first. In practice the user stops
 * a long simulation with Stop (#241).
 */
export const SIMULATE_TIMEOUT_MS = 3_610_000;
/** Longest wait for the health check, in ms: the backend answers it at once when it is up. */
const HEALTH_TIMEOUT_MS = 5_000;

/**
 * Why a request failed:
 * - "unreachable": no answer at all (backend not started, network error);
 * - "timeout": no answer within the time limit;
 * - "aborted": cancelled by the caller (e.g. the user stopped a simulation);
 * - "http": the backend answered with an error status (`status`, and its `detail`);
 * - "invalid": the backend answered, but not with the expected JSON;
 * - "tooLarge": the result is too big for the page to read (#668).
 */
export type ApiErrorKind = "unreachable" | "timeout" | "aborted" | "http" | "invalid" | "tooLarge";

/** A failed request. `message` is localized for the user and can be shown as is. */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  /** HTTP status, for kind "http". */
  readonly status: number | null;
  /** FastAPI's `detail` (a message, or the list of validation errors), for kind "http". */
  readonly detail: unknown;

  constructor(
    kind: ApiErrorKind,
    message: string,
    options: { status?: number; detail?: unknown; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ApiError";
    this.kind = kind;
    this.status = options.status ?? null;
    this.detail = options.detail;
  }
}

export interface RequestOptions {
  /** Cancels the request (it then fails with an `ApiError` of kind "aborted"). */
  signal?: AbortSignal;
  /** Time limit in ms (default `DEFAULT_TIMEOUT_MS`). */
  timeoutMs?: number;
}

export interface SimulateStreamOptions extends RequestOptions {
  /** Called with each live progress update while ngspice is running (#242). */
  onProgress?: (progress: SimulationProgress) => void;
}

/** Readable text for FastAPI's `detail`: a message, or a list of validation errors. */
export function describeDetail(detail: unknown): string | null {
  if (typeof detail === "string") return detail;
  if (!Array.isArray(detail)) return null;
  const lines = detail.map((d: unknown) => {
    if (typeof d !== "object" || d === null) return String(d);
    const { loc, msg } = d as { loc?: unknown; msg?: unknown };
    const where = Array.isArray(loc) ? loc.filter((p) => p !== "body").join(".") : "";
    return where ? `${where} : ${String(msg)}` : String(msg);
  });
  return lines.length > 0 ? lines.join("\n") : null;
}

async function demoRequest<T>(method: string, path: string, body: unknown): Promise<T> {
  const { demoAnswer, demoUnavailable } = await import("./demoBackend");
  const answer = demoAnswer(method, path, body);
  if (answer === undefined) throw new ApiError("unreachable", demoUnavailable());
  return answer as T;
}

function classifyFetchError(
  error: unknown,
  signal: AbortSignal | undefined,
  timeout: AbortSignal,
  timeoutMs: number,
): ApiError {
  if (signal?.aborted) return new ApiError("aborted", t("api.aborted"), { cause: error });
  if (timeout.aborted) {
    return new ApiError("timeout", t("api.timeout", { seconds: Math.ceil(timeoutMs / 1000) }), {
      cause: error,
    });
  }
  return new ApiError("unreachable", t("api.unreachable"), { cause: error });
}

/**
 * A result too big for the page (#668): one JavaScript string holds at most ~536 M characters
 * (`RangeError: Invalid string length`), and the result arrives as one JSON line. Without this,
 * the user read « server unreachable » after waiting for the whole simulation.
 */
const isTooLarge = (error: unknown) => error instanceof RangeError;

const tooLarge = (cause: unknown) => new ApiError("tooLarge", t("api.tooLarge"), { cause });

/** Why the body of an answer could not be read to its end: too big, or as for `fetch` itself. */
function classifyReadError(
  error: unknown,
  signal: AbortSignal | undefined,
  timeout: AbortSignal,
  timeoutMs: number,
): ApiError {
  if (isTooLarge(error) && !signal?.aborted) return tooLarge(error);
  return classifyFetchError(error, signal, timeout, timeoutMs);
}

/** The JSON of a body read whole; `what` names the request in the message of an "invalid" one. */
function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error: unknown) {
    if (isTooLarge(error)) throw tooLarge(error);
    throw new ApiError("invalid", t("api.invalid", { request: what }), { cause: error });
  }
}

async function send(
  path: string,
  init: RequestInit = {},
  { signal, timeoutMs = DEFAULT_TIMEOUT_MS }: RequestOptions = {},
): Promise<{ response: Response; timeout: AbortSignal }> {
  const timeout = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: { "Content-Type": "application/json", ...init.headers },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error: unknown) {
    throw classifyFetchError(error, signal, timeout, timeoutMs);
  }

  if (!response.ok) {
    let detail: unknown = undefined;
    try {
      detail = ((await response.json()) as { detail?: unknown }).detail;
    } catch (error: unknown) {
      if (signal?.aborted) throw classifyFetchError(error, signal, timeout, timeoutMs);
      // Not JSON, or cut short: only the status is known.
    }
    const text = describeDetail(detail);
    throw new ApiError("http", text ?? t("api.httpError", { status: response.status }), {
      status: response.status,
      detail,
    });
  }
  return { response, timeout };
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  { signal, timeoutMs = DEFAULT_TIMEOUT_MS }: RequestOptions = {},
): Promise<T> {
  const what = `${init.method ?? "GET"} ${path}`;
  // Online demo on the website: no backend, answers come from the fixtures. Vite replaces
  // MODE at build time, so this branch and its import are left out of the app's build.
  if (import.meta.env.MODE === "demo") {
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    return demoRequest<T>(init.method ?? "GET", path, body);
  }
  const { response, timeout } = await send(path, init, { signal, timeoutMs });
  // Read, then parsed: `response.json()` would mix a body cut short (cancelled, too slow, lost
  // connection) with one that is not JSON (#766).
  let text: string;
  try {
    text = await response.text();
  } catch (error: unknown) {
    throw classifyReadError(error, signal, timeout, timeoutMs);
  }
  return parseJson(text, what) as T;
}

function parseStreamEvent(line: string, what: string): SimulationEvent {
  const parsed = parseJson(line, what);
  if (typeof parsed !== "object" || parsed === null) {
    throw new ApiError("invalid", t("api.invalid", { request: what }));
  }
  const event = parsed as { type?: unknown; progress?: unknown; result?: unknown };
  if (event.type === "progress" && typeof event.progress === "object" && event.progress !== null) {
    return { type: "progress", progress: event.progress as SimulationProgress };
  }
  if (event.type === "result" && typeof event.result === "object" && event.result !== null) {
    return { type: "result", result: event.result as SimulationResult };
  }
  throw new ApiError("invalid", t("api.invalid", { request: what }));
}

export const getHealth = (options?: RequestOptions) =>
  request<{ status: string }>("/api/health", {}, { timeoutMs: HEALTH_TIMEOUT_MS, ...options });

/** The component library (pins, parameters, labels), sorted by type. */
export const getLibrary = (options?: RequestOptions) =>
  request<LibraryComponent[]>("/api/library", {}, options);

export const generateNetlist = (body: SimulationRequest, options?: RequestOptions) =>
  request<NetlistResult>("/api/netlist", { method: "POST", body: JSON.stringify(body) }, options);

export const simulate = (body: SimulationRequest, options?: RequestOptions) =>
  request<SimulationResult>(
    "/api/simulate",
    { method: "POST", body: JSON.stringify(body) },
    { timeoutMs: SIMULATE_TIMEOUT_MS, ...options },
  );

/**
 * Same as `simulate`, over `POST /api/simulate/stream` (NDJSON): calls `onProgress` as ngspice
 * reports live progress before returning the final `SimulationResult` (#242).
 */
export async function simulateStream(
  body: SimulationRequest,
  { onProgress, signal, timeoutMs = SIMULATE_TIMEOUT_MS }: SimulateStreamOptions = {},
): Promise<SimulationResult> {
  const path = "/api/simulate/stream";
  const what = `POST ${path}`;
  if (import.meta.env.MODE === "demo") {
    return demoRequest<SimulationResult>("POST", path, body);
  }
  const { response, timeout } = await send(
    path,
    { method: "POST", body: JSON.stringify(body) },
    { signal, timeoutMs },
  );
  if (!response.body) {
    throw new ApiError("invalid", t("api.invalid", { request: what }));
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  // Pieces of the line not finished yet. The result is one line of up to hundreds of MB: only
  // the new chunk is searched for "\n", and the pieces are joined once, when the line ends.
  // Appending each chunk to one string and splitting it all again took ~20 s at 4 M points (#628).
  let pending: string[] = [];
  let result: SimulationResult | null = null;
  let finished = false;
  const consumeLine = (raw: string) => {
    const line = raw.trim();
    if (!line) return;
    const event = parseStreamEvent(line, what);
    if (event.type === "progress") {
      onProgress?.(event.progress);
    } else {
      result = event.result;
    }
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = decoder.decode(value, { stream: true }).split("\n");
      const tail = lines.pop() ?? "";
      if (lines.length > 0) {
        // Joined once into one flat string (`join() + x` would be copied again by `trim()`), and
        // the pieces are let go before the line is parsed.
        pending.push(lines[0] ?? "");
        lines[0] = pending.join("");
        pending = [];
        for (const line of lines) consumeLine(line);
      }
      pending.push(tail);
    }
    pending.push(decoder.decode());
    consumeLine(pending.join(""));
    finished = true;
  } catch (error: unknown) {
    if (error instanceof ApiError) throw error;
    // Too large when joining the pieces of the result line, or decoding them.
    throw classifyReadError(error, signal, timeout, timeoutMs);
  } finally {
    if (!finished) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (result === null) {
    throw new ApiError("invalid", t("api.invalid", { request: what }));
  }
  return result;
}

/** An LTspice schematic (`.asc` text) translated into a Psice schematic (#224). */
export const importAsc = (body: AscImportRequest, options?: RequestOptions) =>
  request<ImportResult>("/api/import/asc", { method: "POST", body: JSON.stringify(body) }, options);

/**
 * Installs a model file (`*.json`) in the user's model folder (#416): its models are added to
 * the « Modèle » list of their component type at the next `getLibrary()`. A refused file is not
 * an HTTP error: `errors` says why.
 */
export const installModelFile = (body: ModelFileRequest, options?: RequestOptions) =>
  request<ModelFileResult>("/api/models", { method: "POST", body: JSON.stringify(body) }, options);
