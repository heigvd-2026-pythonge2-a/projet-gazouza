// Simulate button (#100) and netlist export (#114): send the schematic and the analysis set in the
// toolbar to the backend. Errors are shown to the user in French.

import { ApiError, generateNetlist, simulateStream, type SimulationRequest } from "../api/client";
import { t, translateDiagnostic } from "../i18n";
import {
  analysisNodes,
  analysisSources,
  namesNets,
  registerStopSimulation,
  simulatedDoc,
  toAnalysis,
  toParameterStep,
  toSchematic,
  useEditorStore,
} from "../store";
import { saveNewFile } from "./fileActions";

/** Cancels the simulation in progress, if any. */
let stop: AbortController | null = null;
/** Monotonically incremented on each run attempt so superseded runs cannot overwrite newer state. */
let runId = 0;

/** The request for the current document and analysis, or why there is none. */
function request(): { request: SimulationRequest } | { error: string } {
  const s = useEditorStore.getState();
  if (s.doc.components.length === 0) {
    return { error: t("editor.sim.action.emptySchematic") };
  }
  // The backend would only say that "" is not a valid name: say which mistake it is instead.
  if (s.doc.parameters.some((p) => p.name.trim() === "")) {
    return { error: t("editor.sim.action.unnamedParameter") };
  }
  const analysis = toAnalysis(s.analysis, analysisSources(s.doc), analysisNodes(s.doc));
  if ("error" in analysis) return analysis;
  const step = toParameterStep(s.parameterStep, s.doc, s.analysis);
  if ("error" in step) return step;
  // A push button held down is simulated closed (#43).
  const schematic = toSchematic(simulatedDoc(s.doc, s.pressedButton));
  // Without a sweep, no `step` key: the requests of the examples stay those of the fixtures.
  return {
    request: {
      schematic,
      analysis: analysis.analysis,
      ...(step.step ? { step: step.step } : {}),
    },
  };
}

const message = (error: unknown) =>
  error instanceof ApiError ? error.message : t("editor.sim.action.unexpectedError");

/**
 * Runs the simulation of the current document. The result is kept with the document it was run
 * on (see `setSimulation`); for an operating point, the netlist's nodes are fetched too, to show
 * the voltages on the schematic, and so they are when an error or a warning names a node, to
 * highlight its wires (#253). Running it again while it runs stops it.
 */
export async function runSimulation(): Promise<void> {
  if (stop) {
    stopSimulation();
    return;
  }
  const id = ++runId;
  const s = useEditorStore.getState();
  const built = request();
  if ("error" in built) {
    s.setSimulating(false, built.error);
    return;
  }
  const { doc, pressedButton, analysis, parameterStep } = s;
  const controller = new AbortController();
  stop = controller;
  s.setSimulating(true);
  try {
    const result = await simulateStream(built.request, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (id === runId && stop === controller && !controller.signal.aborted) {
          useEditorStore.getState().setSimulationProgress(progress);
        }
      },
    });
    let nets: Record<string, string[]> = {};
    const showValues = result.analysis === "op" && (result.errors ?? []).length === 0;
    // Voltages to probe: the probe finds the node of a wire through `nets` (#105).
    const probeable = (result.traces ?? []).some((t) => t.net);
    if (showValues || namesNets(result) || probeable) {
      // Needed to place the values, find the nodes named by the errors and probe the wires; the
      // result is shown without them if this fails.
      nets = await generateNetlist(built.request, { signal: controller.signal })
        .then((n) => n.nets ?? {})
        .catch(() => ({}));
    }
    if (id !== runId) return;
    // Stopped while the nodes were fetched (that error is swallowed above): drop the result.
    if (controller.signal.aborted) {
      useEditorStore.getState().setSimulating(false);
      return;
    }
    const now = useEditorStore.getState();
    // Edited meanwhile: the result is of another schematic/settings, it would show as stale at once.
    if (
      now.doc !== doc ||
      now.pressedButton !== pressedButton ||
      now.analysis !== analysis ||
      now.parameterStep !== parameterStep
    ) {
      now.setSimulating(false, t("editor.sim.action.changedDuringSim"));
      return;
    }
    now.setSimulation(result, nets);
    now.setSimulating(false);
  } catch (error: unknown) {
    if (id !== runId) return;
    const aborted = error instanceof ApiError && error.kind === "aborted";
    useEditorStore.getState().setSimulating(false, aborted ? null : message(error));
  } finally {
    if (stop === controller) stop = null;
  }
}

/** Aborts the in-flight simulation without touching the store (the caller updates it). */
function abortInFlight() {
  runId++;
  stop?.abort();
  stop = null;
}

/**
 * Runs the operating point again after a switch or a push button changed (#43), if the last
 * simulation was one: the values on the schematic follow the switch. Nothing runs if another
 * analysis was chosen since: a click on a switch must not start it (#766). A simulation still
 * running is stopped first.
 */
export function resimulateOperatingPoint(): void {
  const { simulation, analysis } = useEditorStore.getState();
  if (simulation?.result.analysis !== "op" || analysis.kind !== "op") return;
  abortInFlight();
  void runSimulation();
}

/** Stops the simulation in progress (its result is dropped). */
export function stopSimulation() {
  const wasRunning = stop !== null;
  abortInFlight();
  if (wasRunning && useEditorStore.getState().simulating) {
    useEditorStore.getState().setSimulating(false, null);
  }
}

registerStopSimulation(abortInFlight);

/** Name proposed for an exported netlist. */
export const NETLIST_FILE_NAME = "schema.cir";

/**
 * Exports the SPICE netlist of the schematic, with the analysis set in the toolbar, in a `.cir`
 * file that ngspice runs as is (#114). If the circuit has errors, says which instead.
 */
export async function exportNetlist(): Promise<void> {
  const built = request();
  if ("error" in built) {
    window.alert(built.error);
    return;
  }
  try {
    const result = await generateNetlist(built.request);
    const errors = result.errors ?? [];
    if (errors.length > 0 || !result.netlist) {
      window.alert(
        [
          t("editor.sim.action.netlistFailed"),
          ...errors.map((e) => `• ${translateDiagnostic(e)}`),
        ].join("\n"),
      );
      return;
    }
    const content = new Blob([result.netlist], { type: "text/plain" });
    await saveNewFile(NETLIST_FILE_NAME, content, [
      { description: t("editor.sim.action.netlistPicker"), accept: { "text/plain": [".cir"] } },
    ]);
  } catch (error: unknown) {
    window.alert(message(error));
  }
}
