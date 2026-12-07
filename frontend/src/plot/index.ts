// Public API of the plot module. Other modules import from "../plot" or "./plot".

export { BodeChart } from "./BodeChart";
export { FftChart, type FftChartProps, type FftScale } from "./FftChart";
export { MultiTranChart } from "./MultiTranChart";
export { PlotPanel } from "./PlotPanel";
export { computeFft, type FftOptions, type FftResult, type FftWindow } from "./fft";
export { TraceEquationBar, type BrokenEquation, type EquationWarning } from "./TraceEquationBar";
export {
  CursorReadoutTable,
  PlotToolbar,
  TranChart,
  type InteractionMode,
  type XRange,
} from "./TranChart";
export {
  MAX_DEFAULT_TRACES,
  MIN_DECIMATE_BUCKETS,
  activeProbeNames,
  addChartGroup,
  buildBodeCsv,
  buildBodePlotData,
  buildOpCsv,
  buildPlotCsv,
  buildPlotData,
  buildRawCsv,
  colorForTrace,
  computeCursorReadout,
  computeTraceMeasurements,
  computeVisibleTraceNames,
  computeZoomBounds,
  createInitialChartGroups,
  dbToLinear,
  decimatePlotDataForView,
  defaultVisibleTraceNames,
  findCrossing,
  interpolateAt,
  linearToDb,
  moveTraceToChart,
  nearestIndex,
  parseCursorInput,
  pruneTraceChoices,
  reconcileChartGroups,
  removeChartGroup,
  resolveCursorJump,
  seriesHasGraduatedAxis,
  slicePlotDataForGroup,
  splitChartGroups,
  ungraduatedSeries,
  withDifferentialProbes,
  type BodeGainUnit,
  type BodePlotData,
  type ComputedTraceInput,
  type CrossingDirection,
  type CrossingEdge,
  type CrossingResult,
  type CursorInputContext,
  type CursorInputResult,
  type CursorJumpResult,
  type CursorReadout,
  type CursorTargetSeries,
  type CursorTraceDelta,
  type DecimateViewOptions,
  type DecimatedPlotView,
  type MeasurementRange,
  type PlotAxisMeta,
  type PlotChartGroup,
  type PlotSeriesMeta,
  type PlotUnit,
  type TraceMeasurement,
  type TranPlotData,
} from "./plotData";
export { saveCsvFile } from "./csvExport";
export { formatAxisTick, formatSI, formatSignedSI } from "./siFormat";
export {
  applyTraceCompletion,
  evaluateTraceExpression,
  suggestTraceCompletions,
  type EvaluatedExpression,
  type ExprNode,
  type ExprUnit,
  type ExpressionContext,
  type ExpressionParseResult,
  type TraceCompletionItem,
  type TraceSignal,
} from "./traceExpressions";
export { type CursorJumpControls } from "./useCursorNavigation";
export { PlotExportButton } from "./PlotExportButton";
export {
  buildPlotExportLayout,
  buildPlotSvg,
  exportPlotImage,
  renderPlotPng,
  savePlotBlob,
  type ExportChartSpec,
  type PlotExportLayout,
  type PlotExportOptions,
  type PlotImageBackground,
  type PlotImageFormat,
  type PlotPickerType,
} from "./imageExport";
