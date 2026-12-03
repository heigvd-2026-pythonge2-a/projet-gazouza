import type { KonvaEventObject } from "konva/lib/Node";
import { memo, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { Circle, Group, Line, Rect } from "react-konva";

import {
  anchorAt,
  connectionDots,
  routeThrough,
  routeTo,
  wirePartPoints,
  wirePath,
  type EditorDoc,
  type GridPoint,
  type WirePart,
} from "../store";
import { GRID, useCanvasColors } from "./theme";

const WIRE_WIDTH = 2;
/** Clickable width of a wire, in pixels. */
const WIRE_HIT = 10;
const DOT_RADIUS = 4;
/** Side of the square handle drawn on a selected bend, in pixels. */
const HANDLE = 8;

const flat = (points: readonly GridPoint[]) => points.flatMap((p) => [p.x * GRID, p.y * GRID]);

interface WiresProps {
  doc: EditorDoc;
  selection: readonly string[];
  /** Bend or segment selected on its own, highlighted. */
  part?: WirePart | null;
  /** Wire sections selected with the selection rectangle, highlighted. */
  segments?: readonly WirePart[];
  /** Left press on a wire or junction, with the select tool. */
  onSelect?: (id: string, e: KonvaEventObject<MouseEvent>) => void;
  /** Left press on a wire (instead of `onSelect`), to pick one of its bends or segments. */
  onWirePress?: (id: string, e: KonvaEventObject<MouseEvent>) => void;
  /** Double click on a wire. */
  onWireDoubleClick?: (id: string) => void;
  /**
   * The pointer enters a wire (its id) or leaves it (null). On a junction dot: one of its wires,
   * and the junction (`junction`).
   */
  onWireHover?: (id: string | null, junction?: string) => void;
}

/** What a wire does when worked, as `Wires` was last given it. */
interface WireCallbacks {
  press: (id: string, e: KonvaEventObject<MouseEvent>) => void;
  doubleClick?: (id: string) => void;
  hover?: (id: string | null) => void;
}

interface WireLineProps {
  id: string;
  points: number[];
  stroke: string;
  listening: boolean;
  callbacks: RefObject<WireCallbacks | null>;
}

const samePoints = (a: number[], b: number[]) =>
  a === b || (a.length === b.length && a.every((v, i) => v === b[i]));

/**
 * One wire. Memoized: its path is traced again for each new document, as a new array, but an
 * edit or an undo only changes a few wires, so it is compared by value (#500).
 */
const WireLine = memo(
  function WireLine({ id, points, stroke, listening, callbacks }: WireLineProps) {
    return (
      <Line
        points={points}
        stroke={stroke}
        strokeWidth={WIRE_WIDTH}
        hitStrokeWidth={WIRE_HIT}
        lineCap="round"
        lineJoin="round"
        listening={listening}
        onMouseDown={(e) => callbacks.current?.press(id, e)}
        onDblClick={(e) => {
          if (e.evt.button === 0) callbacks.current?.doubleClick?.(id);
        }}
        onMouseEnter={() => callbacks.current?.hover?.(id)}
        onMouseLeave={() => callbacks.current?.hover?.(null)}
      />
    );
  },
  (a, b) =>
    a.id === b.id &&
    a.stroke === b.stroke &&
    a.listening === b.listening &&
    a.callbacks === b.callbacks &&
    samePoints(a.points, b.points),
);

/** Wires of the document, and the connection dots (see `connectionDots`). */
export function Wires({
  doc,
  selection,
  part = null,
  segments = [],
  onSelect,
  onWirePress,
  onWireDoubleClick,
  onWireHover,
}: WiresProps) {
  const colors = useCanvasColors();
  const color = (id: string) => (selection.includes(id) ? colors.selected : colors.wire);
  const press = (id: string) => (e: KonvaEventObject<MouseEvent>) => {
    if (e.evt.button === 0) onSelect?.(id, e);
  };
  const wirePress = (id: string) => (e: KonvaEventObject<MouseEvent>) => {
    if (e.evt.button !== 0) return;
    if (onWirePress) onWirePress(id, e);
    else onSelect?.(id, e);
  };
  // The wires read the latest callbacks through this, so that new ones do not draw them again.
  const callbacks = useRef<WireCallbacks | null>(null);
  useLayoutEffect(() => {
    callbacks.current = {
      press: (id, e) => wirePress(id)(e),
      doubleClick: onWireDoubleClick,
      hover: onWireHover,
    };
  });
  const partPoints = part ? wirePartPoints(doc, part) : null;
  // Traced once per document, not on every render: a new selection only changes the colours.
  const paths = useMemo(() => new Map(doc.wires.map((w) => [w.id, flat(wirePath(doc, w))])), [doc]);
  const dots = useMemo(() => connectionDots(doc), [doc]);
  return (
    <Group>
      {doc.wires.map((w) => (
        <WireLine
          key={w.id}
          id={w.id}
          points={paths.get(w.id) ?? []}
          stroke={color(w.id)}
          listening={onSelect !== undefined}
          callbacks={callbacks}
        />
      ))}
      {segments.map((seg) => {
        const points = wirePartPoints(doc, seg);
        return points ? (
          <Line
            key={`${seg.wire}/${seg.index}`}
            points={flat(points)}
            stroke={colors.selected}
            strokeWidth={WIRE_WIDTH + 1}
            lineCap="round"
            listening={false}
          />
        ) : null;
      })}
      {partPoints?.length === 2 && (
        <Line
          points={flat(partPoints)}
          stroke={colors.selected}
          strokeWidth={WIRE_WIDTH + 1}
          lineCap="round"
          listening={false}
        />
      )}
      {dots.map((d) => (
        <Circle
          key={d.id}
          x={d.position.x * GRID}
          y={d.position.y * GRID}
          radius={DOT_RADIUS}
          fill={color(d.id)}
          hitStrokeWidth={WIRE_HIT}
          listening={onSelect !== undefined && d.junction !== undefined}
          onMouseDown={press(d.id)}
          // Hovering a junction is hovering its node: through a wire that ends on it (#522).
          onMouseEnter={() => {
            const wire = doc.wires.find((w) =>
              [w.from, w.to].some((end) => "junction" in end && end.junction === d.junction),
            );
            onWireHover?.(wire?.id ?? null, wire ? d.junction : undefined);
          }}
          onMouseLeave={() => onWireHover?.(null)}
        />
      ))}
      {partPoints?.length === 1 && partPoints[0] && (
        <Rect
          x={partPoints[0].x * GRID - HANDLE / 2}
          y={partPoints[0].y * GRID - HANDLE / 2}
          width={HANDLE}
          height={HANDLE}
          fill={colors.background}
          stroke={colors.selected}
          strokeWidth={1.5}
          listening={false}
        />
      )}
    </Group>
  );
}

interface WireDraftProps {
  doc: EditorDoc;
  /** Points clicked so far for the wire being drawn, if any. */
  points: readonly GridPoint[] | null;
  pointer: GridPoint | null;
}

/** Wire being drawn (dashed), and a ring on what its end would attach to under the pointer. */
export function WireDraft({ doc, points, pointer }: WireDraftProps) {
  const colors = useCanvasColors();
  // Routing goes around the components: only redo it when the clicks or the document change,
  // and for the last segment when the pointer moves to another grid point.
  const path = useMemo(() => (points ? routeThrough(doc, points) : []), [doc, points]);
  const last = path[path.length - 1];
  const px = pointer?.x;
  const py = pointer?.y;
  const tail = useMemo(
    () =>
      last && px !== undefined && py !== undefined ? routeTo(doc, last, { x: px, y: py }) : null,
    [doc, last, px, py],
  );
  const preview = tail ? [...path, ...tail] : null;
  const target = pointer ? anchorAt(doc, pointer) : null;
  return (
    <Group listening={false}>
      {preview && (
        <Line
          points={flat(preview)}
          stroke={colors.selected}
          strokeWidth={WIRE_WIDTH}
          dash={[6, 4]}
          lineCap="round"
          lineJoin="round"
        />
      )}
      {pointer && target && (
        <Circle
          x={pointer.x * GRID}
          y={pointer.y * GRID}
          radius={DOT_RADIUS + 3}
          stroke={colors.selected}
          strokeWidth={1.5}
        />
      )}
    </Group>
  );
}
