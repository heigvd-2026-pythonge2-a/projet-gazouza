import { useCallback, useMemo, useState } from "react";

import {
  resolveCursorJump,
  type CrossingDirection,
  type CrossingEdge,
  type CursorTargetSeries,
  type PlotUnit,
} from "./plotData";

export interface CursorJumpControls {
  placeholder: string;
  traceOptions: readonly string[];
  selectedTrace: string;
  onSelectTrace: (name: string) => void;
  edge: CrossingEdge;
  onEdgeChange: (edge: CrossingEdge) => void;
  c1Input: string;
  c2Input: string;
  onInputChange: (which: "c1" | "c2", value: string) => void;
  onSubmit: (which: "c1" | "c2", direction: CrossingDirection) => void;
  error: string | null;
}

/** Shared state and jump handler for numeric cursor positioning in `TranChart` and `BodeChart`. */
export function useCursorNavigation(params: {
  xUnit: string;
  xMin: number;
  xMax: number;
  c1X: number;
  c2X: number;
  onMoveCursor: (which: "c1" | "c2", x: number) => void;
  targetSeries: readonly CursorTargetSeries[];
  availableYUnits: readonly PlotUnit[];
  placeholder: string;
}): { controls: CursorJumpControls; clearError: () => void } {
  const { xUnit, xMin, xMax, c1X, c2X, onMoveCursor, targetSeries, availableYUnits, placeholder } =
    params;

  const [c1Input, setC1Input] = useState("");
  const [c2Input, setC2Input] = useState("");
  const [selectedTrace, setSelectedTrace] = useState("");
  const [edge, setEdge] = useState<CrossingEdge>("both");
  const [error, setError] = useState<string | null>(null);

  const traceOptions = useMemo(
    () => Array.from(new Set(targetSeries.map((s) => s.name))),
    [targetSeries],
  );
  const effectiveTrace = traceOptions.includes(selectedTrace)
    ? selectedTrace
    : (traceOptions[0] ?? "");

  const onInputChange = useCallback((which: "c1" | "c2", value: string) => {
    if (which === "c1") setC1Input(value);
    else setC2Input(value);
    setError(null);
  }, []);

  const onSubmit = useCallback(
    (which: "c1" | "c2", direction: CrossingDirection) => {
      const rawInput = which === "c1" ? c1Input : c2Input;
      const fromX = which === "c1" ? c1X : c2X;
      const result = resolveCursorJump({
        rawInput,
        xUnit,
        xMin,
        xMax,
        fromX,
        direction,
        edge,
        targetSeries,
        availableYUnits,
        preferredTraceName: effectiveTrace,
      });
      if ("error" in result) {
        setError(result.error);
        return;
      }
      setError(null);
      if (result.matchedTraceName && result.matchedTraceName !== effectiveTrace) {
        setSelectedTrace(result.matchedTraceName);
      }
      onMoveCursor(which, result.x);
    },
    [
      availableYUnits,
      c1Input,
      c1X,
      c2Input,
      c2X,
      edge,
      effectiveTrace,
      onMoveCursor,
      targetSeries,
      xMax,
      xMin,
      xUnit,
    ],
  );

  const clearError = useCallback(() => setError(null), []);

  const controls = useMemo<CursorJumpControls>(
    () => ({
      placeholder,
      traceOptions,
      selectedTrace: effectiveTrace,
      onSelectTrace: (name: string) => {
        setSelectedTrace(name);
        setError(null);
      },
      edge,
      onEdgeChange: (nextEdge: CrossingEdge) => {
        setEdge(nextEdge);
        setError(null);
      },
      c1Input,
      c2Input,
      onInputChange,
      onSubmit,
      error,
    }),
    [
      c1Input,
      c2Input,
      edge,
      effectiveTrace,
      error,
      onInputChange,
      onSubmit,
      placeholder,
      traceOptions,
    ],
  );

  return { controls, clearError };
}
