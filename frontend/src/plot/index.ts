// Public API of the plot module. Other modules import from "../plot" or "./plot".

export { BodeChart } from "./BodeChart";
export { PlotPanel } from "./PlotPanel";
export { TraceEquationBar, type BrokenEquation } from "./TraceEquationBar";
export {
  CursorReadoutTable,
  PlotToolbar,
  TranChart,
  type InteractionMode,
  type XRange,
} from "./TranChart";
export {
  MAX_DEFAULT_TRACES,
  activeProbeNames,
  buildBodeCsv,
  buildBodePlotData,
  buildOpCsv,
  buildPlotCsv,
  buildPlotData,
  computeCursorReadout,
  computeTraceMeasurements,
  computeVisibleTraceNames,
  computeZoomBounds,
  dbToLinear,
  defaultVisibleTraceNames,
  linearToDb,
  nearestIndex,
  pruneTraceChoices,
  type BodeGainUnit,
  type BodePlotData,
  type ComputedTraceInput,
  type CursorReadout,
  type CursorTraceDelta,
  type MeasurementRange,
  type PlotAxisMeta,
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
