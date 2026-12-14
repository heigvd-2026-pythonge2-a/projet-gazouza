import { useSyncExternalStore, type CSSProperties } from "react";

import { useNumberLocale, useT } from "../i18n";
import { animatable, freshSimulation, timeSpan, useEditorStore } from "../store";
import { getAnimationTime, subscribeAnimationTime } from "./animationClock";
import { COLORS, UI } from "./theme";

const SPEEDS = [0.25, 0.5, 1, 2, 4];

const control: CSSProperties = {
  font: "inherit",
  height: 22,
  padding: "0 8px",
  border: `1px solid ${UI.border}`,
  borderRadius: 4,
  background: UI.surface,
  color: COLORS.text,
  cursor: "pointer",
};

/** Time in seconds with an SI prefix, e.g. "1,25 ms". */
function formatTime(t: number, numLocale: string): string {
  if (!Number.isFinite(t)) return "—";
  if (t === 0) return "0 s";
  const units: [number, string][] = [
    [1, "s"],
    [1e-3, "ms"],
    [1e-6, "µs"],
    [1e-9, "ns"],
    [1e-12, "ps"],
    [1e-15, "fs"],
  ];
  const [scale, unit] = units.find(([u]) => Math.abs(t) >= u) ?? [1e-15, "fs"];
  const value = (t / scale).toLocaleString(numLocale, { maximumFractionDigits: 2 });
  return `${value} ${unit}`;
}

function TimeReadout({ end }: { end: number }) {
  const numLocale = useNumberLocale();
  const t = useSyncExternalStore(subscribeAnimationTime, getAnimationTime);
  return (
    <span style={{ fontVariantNumeric: "tabular-nums" }}>
      t = {formatTime(t, numLocale)} / {formatTime(end, numLocale)}
    </span>
  );
}

/**
 * Toolbar button that starts and stops the current animation. Enabled once a simulation of the
 * current schematic has succeeded (operating point or transient analysis).
 */
export function AnimateButton({ style }: { style?: CSSProperties }) {
  const t = useT();
  const result = useEditorStore(freshSimulation);
  const on = useEditorStore((s) => s.animation.on);
  const setAnimation = useEditorStore((s) => s.setAnimation);
  const enabled = result !== null && animatable(result);
  const title = !result
    ? t("editor.animation.button.needSim")
    : !enabled
      ? t("editor.animation.button.needOpOrTran")
      : on
        ? t("editor.animation.button.stopTitle")
        : t("editor.animation.button.startTitle");
  const active = enabled && on;
  return (
    <button
      type="button"
      disabled={!enabled}
      aria-pressed={active}
      title={title}
      onClick={() => setAnimation({ on: !on })}
      style={{
        ...style,
        ...(enabled ? {} : { opacity: 0.5, cursor: "not-allowed" }),
        // The whole `border`, not `borderColor` over the toolbar's `border`: React warns when the
        // two are mixed and one is then removed (#503).
        ...(active
          ? {
              border: `1px solid ${COLORS.selected}`,
              background: UI.activeBackground,
              color: COLORS.selected,
            }
          : {}),
      }}
    >
      {active ? t("editor.animation.button.stop") : t("editor.animation.button.start")}
    </button>
  );
}

/**
 * Settings of the running animation, over the bottom-left corner of the schematic: direction,
 * and for a transient analysis play/pause, speed and simulated time. A schematic changed since
 * the simulation shows why the animation stopped instead.
 */
export function AnimationControls() {
  const t = useT();
  const numLocale = useNumberLocale();
  const result = useEditorStore(freshSimulation);
  const stale = useEditorStore((s) => s.simulation !== null && freshSimulation(s) === null);
  const settings = useEditorStore((s) => s.animation);
  const setAnimation = useEditorStore((s) => s.setAnimation);

  const box: CSSProperties = {
    position: "absolute",
    left: 8,
    bottom: 6,
    // Leave room for the zoom box in the bottom-right corner; wrap when the canvas is narrow.
    maxWidth: "calc(100% - 140px)",
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    padding: "4px 6px",
    border: `1px solid ${UI.border}`,
    borderRadius: 6,
    background: UI.surfaceTranslucent,
    fontSize: 12,
    color: COLORS.text,
  };

  if (stale && settings.on) {
    return <div style={{ ...box, color: UI.muted }}>{t("editor.animation.stale")}</div>;
  }
  if (!result || !animatable(result) || !settings.on) return null;

  const transient = result.analysis === "tran";
  const [, end] = timeSpan(result);
  return (
    <div role="group" aria-label={t("editor.animation.group.aria")} style={box}>
      <select
        aria-label={t("editor.animation.direction.aria")}
        value={settings.electrons ? "electrons" : "conventional"}
        onChange={(e) => setAnimation({ electrons: e.target.value === "electrons" })}
        style={control}
      >
        <option value="conventional">{t("editor.animation.direction.conventional")}</option>
        <option value="electrons">{t("editor.animation.direction.electrons")}</option>
      </select>
      {transient && (
        <>
          <button
            type="button"
            title={settings.playing ? t("editor.animation.pause") : t("editor.animation.play")}
            aria-label={settings.playing ? t("editor.animation.pause") : t("editor.animation.play")}
            onClick={() => setAnimation({ playing: !settings.playing })}
            style={{ ...control, width: 28, padding: 0 }}
          >
            {settings.playing ? "❚❚" : "▶"}
          </button>
          <select
            aria-label={t("editor.animation.speed")}
            title={t("editor.animation.speed")}
            value={settings.speed}
            onChange={(e) => setAnimation({ speed: Number(e.target.value) })}
            style={control}
          >
            {SPEEDS.map((v) => (
              <option key={v} value={v}>
                ×{v.toLocaleString(numLocale)}
              </option>
            ))}
          </select>
          <TimeReadout end={end} />
        </>
      )}
    </div>
  );
}
