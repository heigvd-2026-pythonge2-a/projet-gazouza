import { useCallback, useMemo, useState } from "react";

import { useT } from "../i18n";

import {
  computeAxisDataBounds,
  computeCrossCursorReadout,
  computeCursorReadout,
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

const EMPTY_Y_AXES: readonly PlotUnit[] = [];
const EMPTY_TARGET_SERIES: readonly CursorTargetSeries[] = [];
const EMPTY_VERTICAL_READOUT: CursorReadout = {
  x1: 0,
  x2: 0,
  dx: 0,
  freqHz: null,
  traces: [],
};
const EMPTY_HORIZONTAL_READOUT: HorizontalCursorReadout = {
  y1: 0,
  y1Unit: "V",
  y2: 0,
  y2Unit: "V",
  dy: 0,
  deltaUnit: "V",
};
const EMPTY_CROSS_READOUT: CrossCursorReadout = {
  x1: 0,
  x2: 0,
  dx: 0,
  freqHz: null,
  y1: 0,
  y1Unit: "V",
  y2: 0,
  y2Unit: "V",
  dy: 0,
  deltaYUnit: "V",
  slope: null,
  slopeUnit: null,
};

function isWithinAxisRange(
  value: number | undefined,
  bounds: { min: number; max: number } | null,
): value is number {
  if (value === undefined || !Number.isFinite(value) || !bounds) return false;
  const pad = (bounds.max - bounds.min) * 0.25;
  return value >= bounds.min - pad && value <= bounds.max + pad;
}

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
 * Stores cursor coordinates in physical data units so zoom, theme, and `plotData` refreshes
 * preserve positions as long as they remain within the active axis bounds.
 * Pass `enabled: false` when cursors are controlled by a parent chart to skip redundant work.
 */
export function usePlotCursors(params: {
  plotData: TranPlotData;
  visibleNames: ReadonlySet<string>;
  enabled?: boolean;
}): PlotCursorState {
  const t = useT();
  const { plotData, visibleNames, enabled = true } = params;

  const defaultX = useMemo(
    () => (enabled ? computeDefaultVerticalPositions(plotData) : { x1: 0, x2: 0 }),
    [enabled, plotData],
  );
  const boundsKey = `${plotData.xUnit}:${plotData.xMin}:${plotData.xMax}`;
  const [showCursors, setShowCursors] = useState(true);
  const [cursorMode, setCursorMode] = useState<CursorMode>("vertical");
  const [mode, setMode] = useState<InteractionMode>("zoom");
  const [rawC1, setRawC1] = useState<{ x: number; boundsKey: string }>(() => ({
    x: defaultX.x1,
    boundsKey,
  }));
  const [rawC2, setRawC2] = useState<{ x: number; boundsKey: string }>(() => ({
    x: defaultX.x2,
    boundsKey,
  }));

  const c1X = enabled
    ? rawC1.boundsKey === boundsKey && rawC1.x >= plotData.xMin && rawC1.x <= plotData.xMax
      ? rawC1.x
      : defaultX.x1
    : 0;
  const c2X = enabled
    ? rawC2.boundsKey === boundsKey && rawC2.x >= plotData.xMin && rawC2.x <= plotData.xMax
      ? rawC2.x
      : defaultX.x2
    : 0;

  const yAxisOptions = useMemo(
    () => (enabled ? visibleYAxes(plotData, visibleNames) : EMPTY_Y_AXES),
    [enabled, plotData, visibleNames],
  );
  const [rawC1YAxis, setRawC1YAxis] = useState<PlotUnit | undefined>(undefined);
  const [rawC2YAxis, setRawC2YAxis] = useState<PlotUnit | undefined>(undefined);
  const c1YAxis = enabled ? resolveCursorYAxis(rawC1YAxis, yAxisOptions) : "V";
  const c2YAxis = enabled ? resolveCursorYAxis(rawC2YAxis, yAxisOptions) : "V";

  const [yState, setYState] = useState<{
    c1: Partial<Record<PlotUnit, number>>;
    c2: Partial<Record<PlotUnit, number>>;
  }>({ c1: {}, c2: {} });

  const c1YBounds = useMemo(
    () => (enabled ? computeAxisDataBounds(plotData, c1YAxis, visibleNames) : null),
    [enabled, plotData, c1YAxis, visibleNames],
  );
  const c2YBounds = useMemo(
    () =>
      enabled
        ? c2YAxis === c1YAxis
          ? c1YBounds
          : computeAxisDataBounds(plotData, c2YAxis, visibleNames)
        : null,
    [enabled, plotData, c2YAxis, c1YAxis, c1YBounds, visibleNames],
  );

  const defaultC1Y = c1YBounds ? c1YBounds.min + 0.25 * (c1YBounds.max - c1YBounds.min) : 0;
  const defaultC2Y = c2YBounds ? c2YBounds.min + 0.75 * (c2YBounds.max - c2YBounds.min) : 1;

  const storedC1Y = enabled ? yState.c1[c1YAxis] : undefined;
  const storedC2Y = enabled ? yState.c2[c2YAxis] : undefined;
  const c1Y = enabled ? (isWithinAxisRange(storedC1Y, c1YBounds) ? storedC1Y : defaultC1Y) : 0;
  const c2Y = enabled ? (isWithinAxisRange(storedC2Y, c2YBounds) ? storedC2Y : defaultC2Y) : 0;

  const handleMoveCursorX = useCallback(
    (which: "c1" | "c2", x: number) => {
      if (which === "c1") setRawC1({ x, boundsKey });
      else setRawC2({ x, boundsKey });
    },
    [boundsKey],
  );

  const targetSeries = useMemo<readonly CursorTargetSeries[]>(
    () =>
      enabled
        ? plotData.series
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
            })
        : EMPTY_TARGET_SERIES,
    [enabled, plotData, visibleNames],
  );

  const availableJumpUnits = useMemo<readonly PlotUnit[]>(() => {
    if (!enabled) return EMPTY_Y_AXES;
    const units: PlotUnit[] = [];
    if (plotData.leftAxis) units.push(plotData.leftAxis.scale);
    if (plotData.rightAxis && !units.includes(plotData.rightAxis.scale)) {
      units.push(plotData.rightAxis.scale);
    }
    for (const s of plotData.series) {
      if (visibleNames.has(s.name) && s.unit && !units.includes(s.unit)) {
        units.push(s.unit);
      }
    }
    return units;
  }, [enabled, plotData.leftAxis, plotData.rightAxis, plotData.series, visibleNames]);

  const placeholder =
    plotData.xUnit === "s"
      ? t("plot.cursor.placeholder.time")
      : plotData.xUnit === "Hz"
        ? t("plot.cursor.placeholder.groupDelay")
        : plotData.xUnit === "A"
          ? t("plot.cursor.placeholder.current")
          : plotData.xUnit === "°C"
            ? t("plot.cursor.placeholder.temperature")
            : plotData.xUnit === "Ω"
              ? t("plot.cursor.placeholder.resistance")
              : plotData.xUnit === "F"
                ? t("plot.cursor.placeholder.capacitance")
                : plotData.xUnit === "H"
                  ? t("plot.cursor.placeholder.inductance")
                  : t("plot.cursor.placeholder.voltage");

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
      setYState((prev) => ({
        ...prev,
        [which]: { ...prev[which], [axis]: y },
      }));
    },
    [clearNavError],
  );

  const handleCursorDragXY = useCallback(
    (which: "c1" | "c2", x: number, y: number, axis: PlotUnit) => {
      clearNavError();
      handleMoveCursorX(which, x);
      if (which === "c1") setRawC1YAxis(axis);
      else setRawC2YAxis(axis);
      setYState((prev) => ({
        ...prev,
        [which]: { ...prev[which], [axis]: y },
      }));
    },
    [clearNavError, handleMoveCursorX],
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
    () =>
      enabled ? computeCursorReadout(plotData, c1X, c2X, visibleNames) : EMPTY_VERTICAL_READOUT,
    [enabled, plotData, c1X, c2X, visibleNames],
  );
  const horizontalReadout = useMemo(
    () =>
      enabled
        ? computeHorizontalCursorReadout(c1Y, c1YAxis, c2Y, c2YAxis)
        : EMPTY_HORIZONTAL_READOUT,
    [enabled, c1Y, c1YAxis, c2Y, c2YAxis],
  );
  const crossReadout = useMemo(
    () =>
      enabled
        ? computeCrossCursorReadout(plotData, c1X, c1Y, c1YAxis, c2X, c2Y, c2YAxis)
        : EMPTY_CROSS_READOUT,
    [enabled, plotData, c1X, c1Y, c1YAxis, c2X, c2Y, c2YAxis],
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
