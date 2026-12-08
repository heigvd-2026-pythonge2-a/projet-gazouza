import { Circle, Group, Line, Text } from "react-konva";

import type { ProbeMark } from "../store";
import { GRID, useCanvasColors } from "./theme";

/** Colour of the marks when no curve colour is known (no simulation result). */
export const PROBE_MARK_COLOR = "#f59e0b";
/** Radius of the dot on a probed wire, ring on a probed pin, and half-diagonal of a power diamond, in grid units. */
const DOT = 0.18;
const RING = 0.45;
const DIAMOND = 0.28;
/** The name is written up and to the right of the mark, at the end of a short stem. */
const STEM = 0.7;
const FONT_SIZE = 11;

/**
 * The probes on the schematic (#167): a dot on the probed wire (voltage), a ring on the first pin
 * of the probed component (current), a diamond on the component centre (power), with the name of
 * the curve, and `+` / `−` for the two points of a difference. Not listening: a click on a mark
 * goes to the wire or the component under it, which removes the probe.
 */
export function ProbeMarks({
  marks,
  colorOf = () => PROBE_MARK_COLOR,
}: {
  marks: readonly ProbeMark[];
  colorOf?: (name: string) => string;
}) {
  const colors = useCanvasColors();
  return (
    <Group listening={false}>
      {marks.map((m, i) => {
        const color = colorOf(m.name);
        const x = m.at.x * GRID;
        const y = m.at.y * GRID;
        const end = (m.kind === "current" ? RING : m.kind === "power" ? DIAMOND : DOT) * GRID;
        const tip = { x: x + STEM * GRID, y: y - STEM * GRID };
        const label = m.sign === null ? m.name : `${m.sign === "+" ? "+" : "−"} ${m.name}`;
        const stemStart = m.kind === "power" ? end * 0.5 : end * 0.7;
        return (
          <Group key={i}>
            {m.kind === "current" ? (
              <Circle x={x} y={y} radius={end} stroke={color} strokeWidth={2.5} />
            ) : m.kind === "power" ? (
              <Line
                points={[x, y - end, x + end, y, x, y + end, x - end, y]}
                closed
                fill={color}
                stroke={colors.background}
                strokeWidth={1.5}
              />
            ) : (
              <Circle x={x} y={y} radius={end} fill={color} stroke={colors.background} />
            )}
            <Line
              points={[x + stemStart, y - stemStart, tip.x, tip.y]}
              stroke={color}
              strokeWidth={1.5}
            />
            <Text
              x={tip.x + 2}
              y={tip.y - FONT_SIZE}
              text={label}
              fontSize={FONT_SIZE}
              fontStyle="bold"
              fill={color}
              stroke={colors.background}
              strokeWidth={3}
              fillAfterStrokeEnabled
            />
          </Group>
        );
      })}
    </Group>
  );
}
