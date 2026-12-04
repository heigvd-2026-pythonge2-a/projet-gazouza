import { useCallback, useMemo, useState } from "react";

import {
  computeCrossCursorReadout,
  computeCursorReadout,
  computeDefaultHorizontalPositions,
  computeDefaultVerticalPositions,
  computeHorizontalCursorReadout,
  resolveCursorYAxis,
  visibleYAxes,
  type CrossCursorReadout,
  type CursorMode,
  type CursorReadout,
  type CursorTargetSeries,
  type HorizontalCursorReadout,
  type PlotUnit,
  type TranPlotData,
} from "./plotData";
import { useCursorNavigation, type CursorJumpControls } from "./useCursorNavigation";

export type InteractionMode = "zoom" | "c1" | "c2";

export interface ControlledCursors {
  showCursors: boolean;
  cursorMode?: CursorMode;
  mode: InteractionMode;
  c1X: number;
  c2X: number;
  c1Y?: number;
  c2Y?: number;
  c1YAxis?: PlotUnit;
  c2YAxis?: PlotUnit;
  onCursorChange: (which: "c1" | "c2", x: number) => void;
  onCursorYChange?: (which: "c1" | "c2", y: number, axis: PlotUnit) => void;
  onCursorXYChange?: (which: "c1" | "c2", x: number, y: number, axis: PlotUnit) => void;
}

export interface YAxisCursorControls {
  options: readonly PlotUnit[];
  c1Axis: PlotUnit;
  c2Axis: PlotUnit;
  onAxisChange: (which: "c1" | "c2", axis: PlotUnit) => void;
}

export interface PlotCursorState {
  showCursors: boolean;
  cursorMode: CursorMode;
  mode: InteractionMode;
  c1X: number;
  c2X: number;
  c1Y: number;
  c2Y: number;
  c1YAxis: PlotUnit;
  c2YAxis: PlotUnit;
  yAxisControls: YAxisCursorControls;
  cursorJump: CursorJumpControls;
  controlledCursors: ControlledCursors;
  verticalReadout: CursorReadout;
  horizontalReadout: HorizontalCursorReadout;
  crossReadout: CrossCursorReadout;
  setMode: (mode: InteractionMode) => void;
  onCursorModeChange: (nextMode: CursorMode) => void;
  onToggleCursors: () => void;
  clearError: () => void;
}

/**
 * Shared cursor state and readout hook for `TranChart` (standalone) and `MultiTranChart`.
 * Stores cursor coordinates in physical data units so zoom and theme changes preserve positions.
 */
export function usePlotCursors(params: {
  plotData: TranPlotData;
  visibleNames: ReadonlySet<string>;
}): PlotCursorState {
  const { plotData, visibleNames } = params;

  const defaultX = useMemo(() => computeDefaultVerticalPositions(plotData), [plotData]);
  const [showCursors, setShowCursors] = useState(true);
  const [cursorMode, setCursorMode] = useState<CursorMode>("vertical");
  const [mode, setMode] = useState<InteractionMode>("zoom");
  const [rawC1X, setRawC1X] = useState(defaultX.x1);
  const [rawC2X, setRawC2X] = useState(defaultX.x2);

  const c1X = rawC1X >= plotData.xMin && rawC1X <= plotData.xMax ? rawC1X : defaultX.x1;
  const c2X = rawC2X >= plotData.xMin && rawC2X <= plotData.xMax ? rawC2X : defaultX.x2;

  const yAxisOptions = useMemo(
    () => visibleYAxes(plotData, visibleNames),
    [plotData, visibleNames],
  );
  const [rawC1YAxis, setRawC1YAxis] = useState<PlotUnit | undefined>(undefined);
  const [rawC2YAxis, setRawC2YAxis] = useState<PlotUnit | undefined>(undefined);
  const c1YAxis = resolveCursorYAxis(rawC1YAxis, yAxisOptions);
  const c2YAxis = resolveCursorYAxis(rawC2YAxis, yAxisOptions);

  const [yState, setYState] = useState<{
    forPlotData: TranPlotData;
    c1: Partial<Record<PlotUnit, number>>;
    c2: Partial<Record<PlotUnit, number>>;
  }>(() => ({ forPlotData: plotData, c1: {}, c2: {} }));

  const defaultC1Y = useMemo(
    () => computeDefaultHorizontalPositions(plotData, c1YAxis, visibleNames).y1,
    [plotData, c1YAxis, visibleNames],
  );
  const defaultC2Y = useMemo(
    () => computeDefaultHorizontalPositions(plotData, c2YAxis, visibleNames).y2,
    [plotData, c2YAxis, visibleNames],
  );

  const storedC1Y = yState.forPlotData === plotData ? yState.c1[c1YAxis] : undefined;
  const storedC2Y = yState.forPlotData === plotData ? yState.c2[c2YAxis] : undefined;
  const c1Y = storedC1Y !== undefined && Number.isFinite(storedC1Y) ? storedC1Y : defaultC1Y;
  const c2Y = storedC2Y !== undefined && Number.isFinite(storedC2Y) ? storedC2Y : defaultC2Y;

  const handleMoveCursorX = useCallback((which: "c1" | "c2", x: number) => {
    if (which === "c1") setRawC1X(x);
    else setRawC2X(x);
  }, []);

  const targetSeries = useMemo<CursorTargetSeries[]>(
    () =>
      plotData.series
        .filter((s) => visibleNames.has(s.name))
        .flatMap((s) => {
          const yValues = plotData.data[s.seriesIndex];
          return yValues
            ? [
                {
                  name: s.name,
                  unit: s.unit,
                  xValues: plotData.xValues,
                  yValues,
                  xLog: plotData.xLog,
                },
              ]
            : [];
        }),
    [plotData, visibleNames],
  );

  const availableJumpUnits = useMemo<PlotUnit[]>(() => {
    const units: PlotUnit[] = [];
    if (plotData.leftAxis) units.push(plotData.leftAxis.scale);
    if (plotData.rightAxis) units.push(plotData.rightAxis.scale);
    return units;
  }, [plotData.leftAxis, plotData.rightAxis]);

  const placeholder =
    plotData.xUnit === "s" ? "5ms ou 5V" : plotData.xUnit === "A" ? "5mA ou 2,5V" : "2,5V ou 5mA";

  const cursorNav = useCursorNavigation({
    xUnit: plotData.xUnit,
    xMin: plotData.xMin,
    xMax: plotData.xMax,
    c1X,
    c2X,
    onMoveCursor: handleMoveCursorX,
    targetSeries,
    availableYUnits: availableJumpUnits,
    placeholder,
  });
  const clearNavError = cursorNav.clearError;

  const handleCursorDragX = useCallback(
    (which: "c1" | "c2", x: number) => {
      clearNavError();
      handleMoveCursorX(which, x);
    },
    [clearNavError, handleMoveCursorX],
  );

  const handleCursorDragY = useCallback(
    (which: "c1" | "c2", y: number, axis: PlotUnit) => {
      clearNavError();
      if (which === "c1") setRawC1YAxis(axis);
      else setRawC2YAxis(axis);
      setYState((prev) => {
        const base =
          prev.forPlotData === plotData ? prev : { forPlotData: plotData, c1: {}, c2: {} };
        return {
          ...base,
          [which]: { ...base[which], [axis]: y },
        };
      });
    },
    [clearNavError, plotData],
  );

  const handleCursorDragXY = useCallback(
    (which: "c1" | "c2", x: number, y: number, axis: PlotUnit) => {
      clearNavError();
      handleMoveCursorX(which, x);
      if (which === "c1") setRawC1YAxis(axis);
      else setRawC2YAxis(axis);
      setYState((prev) => {
        const base =
          prev.forPlotData === plotData ? prev : { forPlotData: plotData, c1: {}, c2: {} };
        return {
          ...base,
          [which]: { ...base[which], [axis]: y },
        };
      });
    },
    [clearNavError, handleMoveCursorX, plotData],
  );

  const onYAxisChange = useCallback((which: "c1" | "c2", axis: PlotUnit) => {
    if (which === "c1") setRawC1YAxis(axis);
    else setRawC2YAxis(axis);
  }, []);

  const onCursorModeChange = useCallback(
    (nextMode: CursorMode) => {
      setCursorMode(nextMode);
      setShowCursors(true);
      setMode("zoom");
      clearNavError();
    },
    [clearNavError],
  );

  const onToggleCursors = useCallback(() => {
    setShowCursors((prev) => {
      if (prev) {
        setMode("zoom");
        clearNavError();
      }
      return !prev;
    });
  }, [clearNavError]);

  const yAxisControls = useMemo<YAxisCursorControls>(
    () => ({
      options: yAxisOptions,
      c1Axis: c1YAxis,
      c2Axis: c2YAxis,
      onAxisChange: onYAxisChange,
    }),
    [yAxisOptions, c1YAxis, c2YAxis, onYAxisChange],
  );

  const controlledCursors = useMemo<ControlledCursors>(
    () => ({
      showCursors,
      cursorMode,
      mode,
      c1X,
      c2X,
      c1Y,
      c2Y,
      c1YAxis,
      c2YAxis,
      onCursorChange: handleCursorDragX,
      onCursorYChange: handleCursorDragY,
      onCursorXYChange: handleCursorDragXY,
    }),
    [
      showCursors,
      cursorMode,
      mode,
      c1X,
      c2X,
      c1Y,
      c2Y,
      c1YAxis,
      c2YAxis,
      handleCursorDragX,
      handleCursorDragY,
      handleCursorDragXY,
    ],
  );

  const verticalReadout = useMemo(
    () => computeCursorReadout(plotData, c1X, c2X, visibleNames),
    [plotData, c1X, c2X, visibleNames],
  );
  const horizontalReadout = useMemo(
    () => computeHorizontalCursorReadout(c1Y, c1YAxis, c2Y, c2YAxis),
    [c1Y, c1YAxis, c2Y, c2YAxis],
  );
  const crossReadout = useMemo(
    () => computeCrossCursorReadout(plotData, c1X, c1Y, c1YAxis, c2X, c2Y, c2YAxis),
    [plotData, c1X, c1Y, c1YAxis, c2X, c2Y, c2YAxis],
  );

  return {
    showCursors,
    cursorMode,
    mode,
    c1X,
    c2X,
    c1Y,
    c2Y,
    c1YAxis,
    c2YAxis,
    yAxisControls,
    cursorJump: cursorNav.controls,
    controlledCursors,
    verticalReadout,
    horizontalReadout,
    crossReadout,
    setMode,
    onCursorModeChange,
    onToggleCursors,
    clearError: clearNavError,
  };
}
