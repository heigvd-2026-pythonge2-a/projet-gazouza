import { useEffect, useMemo, useRef, useState } from "react";
import type uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import "./plot.css";

import type { SimulationResult } from "../api/client";
import { useT } from "../i18n";
import { useElementSize } from "../layout";
import { COLORS, PALETTES, UI, useThemeStore } from "../store";
import { DEFAULT_FFT_DB_FLOOR, computeFft, type FftWindow } from "./fft";
import {
  TRACE_COLORS,
  buildStepLabels,
  computeZoomBounds,
  formatStepSeriesName,
  isSteppedResult,
  wheelZoomFactor,
} from "./plotData";
import { PLOT_ACTIVE_BTN, PLOT_BTN, PLOT_INPUT } from "./plotStyles";
import { formatAxisTick, formatSI } from "./siFormat";

export type FftScale = "linear" | "db";

export interface FftChartProps {
  result: SimulationResult;
  selectedTraceName: string;
  onSelectTrace: (name: string) => void;
  onClose?: () => void;
  height?: number;
}

/**
 * Interactive single-sided FFT spectrum viewer powered by uPlot for `.tran` traces.
 * Supports trace selection, linear/dB amplitude scaling, Hann/rectangular windowing,
 * dominant peak readout, and mouse/wheel zoom.
 */
export function FftChart({
  result,
  selectedTraceName,
  onSelectTrace,
  onClose,
  height = 220,
}: FftChartProps) {
  const t = useT();
  const [scale, setScale] = useState<FftScale>("linear");
  const [windowKind, setWindowKind] = useState<FftWindow>("hann");

  const heightRef = useRef(height);
  useEffect(() => {
    heightRef.current = height;
  }, [height]);

  const [boxRef, boxSize] = useElementSize<HTMLDivElement>();
  const chartHostRef = useRef<HTMLDivElement>(null);
  const uplotRef = useRef<uPlot | null>(null);
  const lastSizeRef = useRef<{ width: number; height: number } | null>(null);
  const theme = useThemeStore((s) => s.theme);

  const traceOptions = useMemo(() => {
    if (isSteppedResult(result)) {
      const steps = result.steps!;
      const validSteps = steps.filter(
        (s) => s.axis && s.axis.values.length > 0 && (s.traces?.length ?? 0) > 0,
      );
      if (validSteps.length > 0) {
        const baseNames: string[] = [];
        const seen = new Set<string>();
        for (const s of validSteps) {
          for (const tr of s.traces ?? []) {
            if (!seen.has(tr.name)) {
              seen.add(tr.name);
              baseNames.push(tr.name);
            }
          }
        }
        const stepLabels = buildStepLabels(validSteps, result.sweep);
        const opts: {
          name: string;
          unit: string;
          axisValues: readonly number[];
          values: readonly number[];
          color: string;
        }[] = [];
        for (const baseName of baseNames) {
          for (let k = 0; k < validSteps.length; k++) {
            const step = validSteps[k]!;
            const tr = step.traces?.find((t) => t.name === baseName);
            const name = formatStepSeriesName(baseName, stepLabels[k]!);
            const idx = opts.length;
            opts.push({
              name,
              unit: tr?.unit ?? "",
              axisValues: tr ? (step.axis?.values ?? []) : [],
              values: tr?.values ?? [],
              color: TRACE_COLORS[idx % TRACE_COLORS.length] ?? TRACE_COLORS[0],
            });
          }
        }
        return opts;
      }
    }
    const baseTraces = result.traces ?? [];
    const baseAxis = result.axis?.values ?? [];
    return baseTraces.map((tr, idx) => ({
      name: tr.name,
      unit: tr.unit,
      axisValues: baseAxis,
      values: tr.values,
      color: TRACE_COLORS[idx % TRACE_COLORS.length] ?? TRACE_COLORS[0],
    }));
  }, [result]);

  const selectedIndex = useMemo(() => {
    const idx = traceOptions.findIndex((o) => o.name === selectedTraceName);
    return idx >= 0 ? idx : traceOptions.length > 0 ? 0 : -1;
  }, [traceOptions, selectedTraceName]);
  const selectedTrace = selectedIndex >= 0 ? traceOptions[selectedIndex] : undefined;
  const activeTraceName = selectedTrace?.name ?? "";
  const traceUnit = selectedTrace?.unit ?? "";
  const traceColor = selectedTrace?.color ?? TRACE_COLORS[0];
  const selectedAxisValues = selectedTrace?.axisValues;
  const selectedValues = selectedTrace?.values;

  const fft = useMemo(() => {
    if (!selectedAxisValues || !selectedValues) return null;
    return computeFft(selectedAxisValues, selectedValues, {
      window: windowKind,
    });
  }, [selectedAxisValues, selectedValues, windowKind]);

  const yValues = useMemo(
    () => (fft && !fft.error ? (scale === "db" ? fft.magnitudesDb : fft.magnitudes) : []),
    [fft, scale],
  );

  const yUnit = scale === "db" ? "dB" : traceUnit;
  const yLabel =
    scale === "db"
      ? t("plot.fft.amplitudeUnit", { unit: "dB" })
      : traceUnit
        ? t("plot.fft.amplitudeUnit", { unit: traceUnit })
        : t("plot.fft.amplitude");
  const xLabel = t("plot.fft.frequencyAxis");

  const fMin = fft && fft.frequencies.length > 0 ? (fft.frequencies[0] ?? 0) : 0;
  const fMax =
    fft && fft.frequencies.length > 0 ? (fft.frequencies[fft.frequencies.length - 1] ?? 1) : 1;
  const hasChart = Boolean(selectedTrace && fft && !fft.error && fft.frequencies.length > 0);

  const boundsRef = useRef({ fMin, fMax });
  const latestRef = useRef({
    fft,
    yValues,
    yLabel,
    yUnit,
    activeTraceName,
    traceColor,
    fMin,
    fMax,
  });
  const createdDataRef = useRef<{ fft: typeof fft; yValues: number[]; traceColor: string } | null>(
    null,
  );
  const domainKeyRef = useRef<string | null>(null);
  useEffect(() => {
    boundsRef.current = { fMin, fMax };
    latestRef.current = { fft, yValues, yLabel, yUnit, activeTraceName, traceColor, fMin, fMax };
  });

  useEffect(() => {
    const host = chartHostRef.current;
    if (!host || !hasChart) return;

    let cancelled = false;
    let teardown: (() => void) | undefined;

    import("uplot").then(({ default: UPlot }) => {
      if (cancelled) return;

      const cur = latestRef.current;
      if (!cur.fft || cur.fft.error || cur.fft.frequencies.length === 0) return;

      const palette = PALETTES[theme];
      const width = Math.max(260, Math.floor(boxSize.width || host.clientWidth || 480));
      const initialHeight = heightRef.current;

      const opts: uPlot.Options = {
        width,
        height: initialHeight,
        legend: { show: false },
        padding: [10, 12, 0, 4],
        cursor: {
          x: true,
          y: false,
          drag: { setScale: true, x: true, y: false, dist: 6 },
        },
        scales: {
          x: { time: false },
          y: { auto: true },
        },
        // uPlot Axis.Side values (avoid ambient const enum under verbatimModuleSyntax): 2=Bottom, 3=Left.
        axes: [
          {
            scale: "x",
            side: 2,
            label: xLabel,
            labelSize: 18,
            size: 28,
            font: "11px system-ui, sans-serif",
            labelFont: "600 11px system-ui, sans-serif",
            stroke: palette.text,
            grid: { stroke: palette.border, width: 1 },
            ticks: { stroke: palette.inputBorder, width: 1 },
            values: (_u, splits) => splits.map((v) => formatAxisTick(v, "Hz")),
          },
          {
            scale: "y",
            side: 3,
            label: cur.yLabel,
            labelSize: 18,
            size: 62,
            font: "11px system-ui, sans-serif",
            labelFont: "600 11px system-ui, sans-serif",
            stroke: palette.text,
            grid: { stroke: palette.border, width: 1 },
            ticks: { stroke: palette.inputBorder, width: 1 },
            values: (_u, splits) => splits.map((v) => formatAxisTick(v, latestRef.current.yUnit)),
          },
        ],
        series: [
          {},
          {
            label: cur.activeTraceName,
            scale: "y",
            stroke: () => latestRef.current.traceColor,
            width: 2,
            points: { show: false },
          },
        ],
      };

      const data: uPlot.AlignedData = [cur.fft.frequencies, cur.yValues];
      const instance = new UPlot(opts, data, host);
      uplotRef.current = instance;
      lastSizeRef.current = { width, height: initialHeight };
      createdDataRef.current = { fft: cur.fft, yValues: cur.yValues, traceColor: cur.traceColor };
      domainKeyRef.current = `${cur.activeTraceName}:${cur.fft.sampleRateHz}:${cur.fft.frequencies.length}`;

      const over = instance.over;

      const onWheel = (e: WheelEvent) => {
        const factor = wheelZoomFactor(e.deltaY, e.deltaMode, e.ctrlKey);
        if (factor === 1) {
          if (e.ctrlKey) e.preventDefault();
          return;
        }
        e.preventDefault();
        const curMin = instance.scales.x?.min;
        const curMax = instance.scales.x?.max;
        if (curMin === undefined || curMax === undefined) return;
        const rect = over.getBoundingClientRect();
        const leftCss = Math.min(Math.max(0, e.clientX - rect.left), rect.width);
        const anchorX = instance.posToVal(leftCss, "x");
        const next = computeZoomBounds(
          curMin,
          curMax,
          boundsRef.current.fMin,
          boundsRef.current.fMax,
          anchorX,
          factor,
          false,
        );
        if (next.min === curMin && next.max === curMax) return;
        instance.setScale("x", next);
      };

      const onDblClick = () => {
        instance.setScale("x", {
          min: boundsRef.current.fMin,
          max: boundsRef.current.fMax,
        });
      };

      host.addEventListener("wheel", onWheel, { passive: false });
      over.addEventListener("dblclick", onDblClick);

      teardown = () => {
        host.removeEventListener("wheel", onWheel);
        over.removeEventListener("dblclick", onDblClick);
        instance.destroy();
        uplotRef.current = null;
        lastSizeRef.current = null;
        createdDataRef.current = null;
        domainKeyRef.current = null;
      };
    });

    return () => {
      cancelled = true;
      teardown?.();
    };
    // Keep uPlot alive across trace, window, and Linear/dB switches so X zoom is preserved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasChart, theme, xLabel]);

  // Synchronize spectrum data, Y axis label/unit, and series label in-place while preserving X zoom on Linear/dB switches.
  useEffect(() => {
    const instance = uplotRef.current;
    if (!instance || !fft || fft.error || fft.frequencies.length === 0) return;
    const prev = createdDataRef.current;
    if (prev?.fft === fft && prev?.yValues === yValues) {
      if (prev.traceColor !== traceColor) {
        createdDataRef.current = { fft, yValues, traceColor };
        instance.redraw();
      }
      return;
    }

    if (instance.axes[1]) {
      instance.axes[1].label = yLabel;
    }
    if (instance.series[1]) {
      instance.series[1].label = activeTraceName;
    }

    const nextDomainKey = `${activeTraceName}:${fft.sampleRateHz}:${fft.frequencies.length}`;
    const sameDomain = domainKeyRef.current === nextDomainKey;
    const prevMin = instance.scales.x?.min;
    const prevMax = instance.scales.x?.max;
    const keepZoom =
      sameDomain &&
      prevMin !== undefined &&
      prevMax !== undefined &&
      Number.isFinite(prevMin) &&
      Number.isFinite(prevMax) &&
      (prevMin > fMin || prevMax < fMax);

    const data: uPlot.AlignedData = [fft.frequencies, yValues];
    if (keepZoom) {
      const clampedMin = Math.max(fMin, Math.min(prevMin, fMax));
      const clampedMax = Math.min(fMax, Math.max(prevMax, fMin));
      if (typeof instance.batch === "function") {
        instance.batch(() => {
          instance.setData(data, true);
          if (clampedMax > clampedMin) {
            instance.setScale("x", { min: clampedMin, max: clampedMax });
          }
        });
      } else {
        instance.setData(data, true);
        if (clampedMax > clampedMin) {
          instance.setScale("x", { min: clampedMin, max: clampedMax });
        }
      }
    } else {
      instance.setData(data, true);
    }
    createdDataRef.current = { fft, yValues, traceColor };
    domainKeyRef.current = nextDomainKey;
  }, [fft, yValues, yLabel, yUnit, activeTraceName, traceColor, fMin, fMax]);

  // Resize existing uPlot instance smoothly without losing zoom state.
  useEffect(() => {
    const instance = uplotRef.current;
    if (!instance) return;
    const width = Math.max(
      260,
      Math.floor(boxSize.width || chartHostRef.current?.clientWidth || 480),
    );
    if (
      lastSizeRef.current &&
      lastSizeRef.current.width === width &&
      lastSizeRef.current.height === height
    ) {
      return;
    }
    lastSizeRef.current = { width, height };
    instance.setSize({ width, height });
  }, [boxSize.width, height]);

  const resetZoom = () => {
    uplotRef.current?.setScale("x", { min: fMin, max: fMax });
  };

  const peakSummary = useMemo(() => {
    if (!fft || fft.error) return null;
    if (fft.peakFreqHz === null || fft.peakMagnitude === null) {
      return t("plot.fft.peakDc");
    }
    const freqText = formatSI(fft.peakFreqHz, "Hz");
    if (scale === "db") {
      const peakDb = 20 * Math.log10(Math.max(fft.peakMagnitude, DEFAULT_FFT_DB_FLOOR));
      return `${freqText} (${formatSI(peakDb, "dB")})`;
    }
    return `${freqText} (${formatSI(fft.peakMagnitude, traceUnit)})`;
  }, [fft, scale, traceUnit, t]);

  return (
    <section
      aria-label={t("plot.fft.regionAria")}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 8,
        padding: 10,
        borderRadius: 6,
        borderWidth: 1,
        borderStyle: "solid",
        borderColor: UI.border,
        background: UI.panel,
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          fontSize: 12,
        }}
      >
        <span style={{ fontWeight: 600, color: COLORS.text }}>FFT</span>

        {traceOptions.length > 0 && (
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              color: UI.muted,
            }}
          >
            <span>{t("plot.fft.traceLabel")}</span>
            <select
              aria-label={t("plot.fft.traceAria")}
              value={activeTraceName}
              onChange={(e) => onSelectTrace(e.target.value)}
              style={PLOT_INPUT}
            >
              {traceOptions.map((o) => (
                <option key={o.name} value={o.name}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
        )}

        <div
          role="group"
          aria-label={t("plot.fft.scaleAria")}
          style={{ display: "inline-flex", gap: 4 }}
        >
          <button
            type="button"
            style={scale === "linear" ? PLOT_ACTIVE_BTN : PLOT_BTN}
            aria-pressed={scale === "linear"}
            onClick={() => setScale("linear")}
            title={t("plot.fft.linearTitle")}
          >
            {t("plot.fft.linear")}
          </button>
          <button
            type="button"
            style={scale === "db" ? PLOT_ACTIVE_BTN : PLOT_BTN}
            aria-pressed={scale === "db"}
            onClick={() => setScale("db")}
            title={t("plot.fft.dbTitle")}
          >
            dB
          </button>
        </div>

        <div
          role="group"
          aria-label={t("plot.fft.windowAria")}
          style={{ display: "inline-flex", gap: 4 }}
        >
          <button
            type="button"
            style={windowKind === "hann" ? PLOT_ACTIVE_BTN : PLOT_BTN}
            aria-pressed={windowKind === "hann"}
            onClick={() => setWindowKind("hann")}
            title={t("plot.fft.hannTitle")}
          >
            Hann
          </button>
          <button
            type="button"
            style={windowKind === "rect" ? PLOT_ACTIVE_BTN : PLOT_BTN}
            aria-pressed={windowKind === "rect"}
            onClick={() => setWindowKind("rect")}
            title={t("plot.fft.rectTitle")}
          >
            {t("plot.fft.rect")}
          </button>
        </div>

        <button
          type="button"
          style={PLOT_BTN}
          onClick={resetZoom}
          disabled={!fft || Boolean(fft.error)}
          title={t("plot.fft.resetZoomTitle")}
        >
          {t("plot.fft.resetZoom")}
        </button>

        {onClose && (
          <button
            type="button"
            style={{ ...PLOT_BTN, marginLeft: "auto" }}
            onClick={onClose}
            aria-label={t("plot.fft.close")}
            title={t("plot.fft.close")}
          >
            {t("plot.fft.closeShort")}
          </button>
        )}
      </div>

      {!selectedTrace ? (
        <div
          role="status"
          style={{
            padding: "8px 10px",
            borderRadius: 4,
            borderWidth: 1,
            borderStyle: "solid",
            borderColor: UI.border,
            background: UI.surface,
            color: UI.muted,
            fontSize: 12,
          }}
        >
          {t("plot.fft.noTrace")}
        </div>
      ) : fft?.error ? (
        <div
          role="alert"
          style={{
            padding: "8px 10px",
            borderRadius: 4,
            borderWidth: 1,
            borderStyle: "solid",
            borderColor: UI.error,
            background: UI.errorBackground,
            color: UI.error,
            fontSize: 12,
          }}
        >
          {t(fft.error)}
        </div>
      ) : (
        <>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              fontSize: 12,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            <span style={{ color: COLORS.text }}>
              <strong>{t("plot.fft.peak")}</strong> {peakSummary}
            </span>
            {fft && (
              <span style={{ color: UI.muted }}>
                N = {fft.sampleCount} · fs = {formatSI(fft.sampleRateHz, "Hz")}
              </span>
            )}
          </div>
          {fft?.aliasingRisk && (
            <div style={{ color: UI.muted, fontSize: 11 }}>{t("plot.fft.aliasingHint")}</div>
          )}

          <div
            ref={boxRef}
            style={{
              width: "100%",
              minHeight: height,
              borderWidth: 1,
              borderStyle: "solid",
              borderColor: UI.border,
              borderRadius: 6,
              background: UI.surface,
              overflow: "hidden",
            }}
          >
            <div ref={chartHostRef} />
          </div>
        </>
      )}
    </section>
  );
}
