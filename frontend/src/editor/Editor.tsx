import type Konva from "konva";
import type { KonvaEventObject } from "konva/lib/Node";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { Arrow, Circle, Group, Layer, Rect, Stage, Text } from "react-konva";

import { useLocale, useT } from "../i18n";
import {
  animatable,
  clipAnchor,
  connectPinsOnWires,
  diagnosticMarks,
  docBounds,
  freshSimulation,
  getDef,
  isSwitch,
  layoutCaptions,
  resolveCaptionDrop,
  mainParam,
  moveItems,
  moveWirePart,
  autoLabelDirections,
  nodeIndex,
  currentArrows,
  focusedValues,
  valueObstacles,
  operatingPointLabels,
  voltageArrows,
  pinPosition,
  probeMarks,
  probePreview,
  rectFrom,
  samePoint,
  unconnectedPins,
  PALETTES,
  useEditorStore,
  useThemeStore,
  wirePartAt,
  wirePartPoints,
  type GridPoint,
  type CircuitNode,
  type DiagnosticMark,
  type EditorText,
  type GridRect,
  type NodeItem,
  type OperatingPointLabel,
  type PlacedComponent,
  type ProbeTarget,
  type WirePart,
} from "../store";
import { AnimationControls } from "./AnimationControls";
import { CloseDialog } from "./CloseDialog";
import { ExternalOpenDialog } from "./ExternalOpenDialog";
import { ComponentSymbol } from "./ComponentSymbol";
import { ContextMenu } from "./ContextMenu";
import { componentMenu } from "./componentMenu";
import { DiagnosticHalos } from "./DiagnosticHalos";
import { EmptyCanvasHint } from "./EmptyCanvasHint";
import { ErrorBubbles } from "./ErrorBubbles";
import { Grid, type Viewport } from "./Grid";
import { useHitPauseWhileMoving } from "./hitPause";
import { fitViewport, showViewport } from "./fitView";
import { FreeText } from "./FreeText";
import { useFileDrop } from "./fileDrop";
import { useKeyboardShortcuts } from "./keyboard";
import { CurrentLayer } from "./CurrentLayer";
import { LedGlow } from "./LedGlow";
import { PROBE_MARK_COLOR, ProbeMarks } from "./ProbeMarks";
import { ProbePreviewBubble } from "./ProbePreview";
import { colorForTrace } from "../plot";
import { focusInspector } from "./inspectorFocus";
import { ComponentHighlight, NodeHighlight } from "./NodeHighlight";
import { DRAG_TYPE } from "./Palette";
import { resimulateOperatingPoint } from "./simulationActions";
import { HOVER_VALUES_DELAY, useRestingValue } from "./useRestingValue";
import { CanvasColorsContext, COLORS, GRID, MAX_SCALE, MIN_SCALE, UI } from "./theme";
import { useUnsavedChangesGuard } from "./unsavedGuard";
import { RecoveryPrompt } from "./RecoveryPrompt";
import { SchematicItems, type SchematicItemHandlers } from "./SchematicItems";
import { ValuePopover } from "./ValuePopover";
import { layerToSvg } from "./svgExport";
import { registerViewCommands, type ImageOptions } from "./viewCommands";
import { WireDraft, Wires } from "./Wires";

const ZOOM_STEP = 1.1;
/** Zoom factor of the toolbar zoom buttons (bigger than one wheel step). */
const BUTTON_ZOOM_STEP = 1.25;
/** Radius of the ring drawn around a pin connected to nothing, in grid units. */
const UNCONNECTED_RADIUS = 0.4;
const NO_SEGMENTS: readonly WirePart[] = [];
const NO_MARKS: DiagnosticMark[] = [];
/**
 * Cursor of the probe tool (#105): a probe whose tip, bottom left, is the hot spot. Drawn at
 * 32 px with a white halo under the dark outline, so it reads on the light and the dark canvas.
 */
const PROBE_BODY = "M14 3l7 7-7.5 7.5-7-7z";
const PROBE_TIP = "M9.5 14.5L1.5 22.5";
const PROBE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" stroke-linejoin="round" stroke-linecap="round">' +
    `<path d="${PROBE_BODY}" fill="none" stroke="#ffffff" stroke-width="4.5"/>` +
    `<path d="${PROBE_TIP}" stroke="#ffffff" stroke-width="5"/>` +
    `<path d="${PROBE_BODY}" fill="#f59e0b" stroke="#1f2937" stroke-width="1.5"/>` +
    `<path d="${PROBE_TIP}" stroke="#1f2937" stroke-width="2"/></svg>`,
)}") 2 30, crosshair`;
/** Thermometer cursor shown while Alt is held with the probe tool (power probe, #535). */
const THERMO_BODY = "M15.5 4.5a2 2 0 0 1 2.8 2.8L9.6 16a3.2 3.2 0 1 1-2.8-2.8z";
const POWER_PROBE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" stroke-linejoin="round" stroke-linecap="round">' +
    `<path d="${THERMO_BODY}" fill="none" stroke="#ffffff" stroke-width="4.5"/>` +
    `<path d="${PROBE_TIP}" stroke="#ffffff" stroke-width="5"/>` +
    `<path d="${THERMO_BODY}" fill="#ef4444" stroke="#1f2937" stroke-width="1.5"/>` +
    `<path d="${PROBE_TIP}" stroke="#1f2937" stroke-width="2"/></svg>`,
)}") 2 30, crosshair`;
/** A right press that moves more than this (screen pixels) pans the view instead of clicking. */
const DRAG_THRESHOLD = 4;
/** A left press in the void that moves more than this (screen pixels) draws a selection box. */
const BAND_THRESHOLD = 3;
/** Exported image: pixels per drawing pixel at zoom 1, and white margin around the circuit. */
const EXPORT_PIXEL_RATIO = 2;
const EXPORT_MARGIN = 20;

/** Middle or right button held on the canvas. */
interface Press {
  button: 1 | 2;
  /** Where the press started (client coordinates) and the viewport offset at that moment. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** The view is being moved (always for the middle button, after the threshold for the right). */
  panning: boolean;
  /** Component or text under the right press, if any. */
  componentId: string | null;
}

/** Width of the box of a value written on the schematic, and its font size, in pixels. */
const VALUE_WIDTH = 90;
const VALUE_FONT_SIZE = 11;

/** A value of the operating point written on the schematic, on its side of its anchor (#102). */
function ValueText({ label: l, color }: { label: OperatingPointLabel; color: string }) {
  const x = l.position.x * GRID;
  const y = l.position.y * GRID;
  const width = VALUE_WIDTH;
  if (l.angle !== undefined) {
    // Slanted along a diagonal arrow, centred on its anchor.
    return (
      <Text
        text={l.text}
        x={x}
        y={y}
        width={width}
        offsetX={width / 2}
        offsetY={VALUE_FONT_SIZE / 2}
        rotation={l.angle}
        align="center"
        fontSize={VALUE_FONT_SIZE}
        fontStyle="bold"
        fill={color}
        listening={false}
      />
    );
  }
  const at = {
    above: { x: x - width / 2, y: y - 16, align: "center" },
    below: { x: x - width / 2, y: y + 4, align: "center" },
    right: { x: x + 6, y: y - 6, align: "left" },
    left: { x: x - width - 2, y: y - 6, align: "right" },
  }[l.side];
  return (
    <Text
      text={l.text}
      {...at}
      width={width}
      fontSize={VALUE_FONT_SIZE}
      fontStyle="bold"
      fill={color}
      listening={false}
    />
  );
}

/** Tracks the size of an element, so the Konva stage can fill its container. */
function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

/** Schematic canvas: zoomable, pannable; accepts components dragged from the palette. */
export function SchematicCanvas() {
  const [containerRef, size] = useElementSize<HTMLDivElement>();
  /** False while the panel is hidden (`display: none`, the results in full screen, #766). */
  const canvasShown = size.width > 0 && size.height > 0;
  const stageRef = useRef<Konva.Stage>(null);
  /** Layer of the schematic itself (wires, components), the one exported as an image. */
  const contentRef = useRef<Konva.Layer>(null);
  /**
   * While set, the schematic is drawn for the image export (no grid, no selection, no marks),
   * and this receives the image once that drawing is done.
   */
  const [exporting, setExporting] = useState<{
    options: ImageOptions;
    done: (image: Blob | null) => void;
  } | null>(null);
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, scale: 1 });
  useHitPauseWhileMoving(contentRef, containerRef, viewport);
  const theme = useThemeStore((s) => s.theme);
  // An exported image goes in a report, on white: it is always drawn in the light colours.
  const canvasColors = PALETTES[exporting ? "light" : theme];
  const valueColor = (kind: "voltage" | "current") =>
    kind === "voltage" ? canvasColors.voltageLabel : canvasColors.currentLabel;
  const [pointer, setPointer] = useState<GridPoint | null>(null);
  const [panning, setPanning] = useState(false);
  /** Selection rectangle being drawn (grid units), and its mode (Shift: what touches it). */
  const [band, setBand] = useState<{ rect: GridRect; touching: boolean } | null>(null);
  /** Context menu, at this position in the canvas. */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** Component under the right press being handled (set by the component, read by the stage). */
  const rightPressed = useRef<string | null>(null);
  /**
   * Switch or push button pressed with the left button (#43), and whether it has been dragged
   * since: a press released where it started toggles the switch, a drag only moves it.
   */
  const switchPress = useRef<{ id: string; moved: boolean } | null>(null);
  /**
   * Items being dragged and how far (grid units): shown moved before the store changes. With
   * Ctrl (`detach`), the wires stay where they are.
   */
  const [drag, setDrag] = useState<{
    ids: ReadonlySet<string>;
    delta: GridPoint;
    detach: boolean;
  } | null>(null);
  /**
   * Where the selected wire part is being dragged (grid point) and where it was grabbed, before
   * the store changes.
   */
  const [partTarget, setPartTarget] = useState<{ grab: GridPoint; target: GridPoint } | null>(null);
  /** Component whose main value is being edited in the menu over it (double-click). */
  const [editing, setEditing] = useState<string | null>(null);
  /** Removes the window listeners of the press in progress, if any. */
  const endPress = useRef<(() => void) | null>(null);
  /** Removes the window mouseup listener for an active switch/push-button press, if any. */
  const endSwitchPress = useRef<(() => void) | null>(null);
  /** Resolves a superseded image export Promise with `null` if a newer export or unmount wins. */
  const pendingExport = useRef<((image: Blob | null) => void) | null>(null);

  const storeDoc = useEditorStore((s) => s.doc);
  const selection = useEditorStore((s) => s.selection);
  const reportHighlight = useEditorStore((s) => s.reportHighlight);
  const wirePart = useEditorStore((s) => s.wirePart);
  const segments = useEditorStore((s) => s.segments);
  const tool = useEditorStore((s) => s.tool);
  const placeAt = useEditorStore((s) => s.placeAt);
  const placeText = useEditorStore((s) => s.placeText);
  const pasteAt = useEditorStore((s) => s.pasteAt);
  const select = useEditorStore((s) => s.select);
  const toggleSelected = useEditorStore((s) => s.toggleSelected);
  const toggleSwitch = useEditorStore((s) => s.toggleSwitch);
  const probeAt = useEditorStore((s) => s.probeAt);
  const probes = useEditorStore((s) => s.probes);
  const probedSimulation = useEditorStore((s) => s.simulation);
  const pressButton = useEditorStore((s) => s.pressButton);
  const pressedButton = useEditorStore((s) => s.pressedButton);
  const moveSelection = useEditorStore((s) => s.moveSelection);
  const moveCaption = useEditorStore((s) => s.moveCaption);
  const draft = useEditorStore((s) => s.draft);
  const wireClick = useEditorStore((s) => s.wireClick);
  const startWireFrom = useEditorStore((s) => s.startWireFrom);
  const dropComponent = useEditorStore((s) => s.dropComponent);
  const t = useT();
  // The memos below build translated texts (labels, SI values) from the store: `locale` is in
  // their conditions (always true) so that they are computed again when the language changes.
  const locale = useLocale();
  const simulation = useEditorStore(freshSimulation);
  const animation = useEditorStore((s) => s.animation);
  const showValues = useEditorStore((s) => s.showValues);
  const nets = useEditorStore((s) => s.simulation?.nets);
  // Values of an operating point next to the nodes and components (#102).
  const valueLabels = useMemo(
    () =>
      locale && showValues && simulation && nets
        ? operatingPointLabels(storeDoc, simulation, nets)
        : [],
    [showValues, simulation, nets, storeDoc, locale],
  );
  /** Component under the pointer: its voltage is shown in detail after a .op (#290). */
  const [hoveredComponent, setHoveredComponent] = useState<string | null>(null);
  // Arrows of the currents and voltages of an operating point (#290): the voltage across a
  // component only for the hovered and selected ones (and the one of a hovered table line).
  // An exported image has the values of "Afficher toutes les valeurs" only: what the pointer or
  // the selection brings out stays off it (#378).
  const valueArrows = useMemo(() => {
    if (!locale || !showValues || !simulation || !nets) return [];
    const detail = new Set(exporting ? [] : selection);
    if (hoveredComponent && !exporting) detail.add(hoveredComponent);
    if (reportHighlight && "component" in reportHighlight && !exporting) {
      detail.add(reportHighlight.component);
    }
    // The arrows keep clear of what is on the schematic, of the node voltages and of each other
    // (#379): the currents and the transistors' voltages first, so hovering moves none of them.
    const obstacles = valueObstacles(storeDoc, valueLabels);
    return [
      ...currentArrows(storeDoc, simulation, obstacles),
      ...voltageArrows(storeDoc, simulation, nets, detail, obstacles),
    ];
  }, [
    showValues,
    simulation,
    nets,
    storeDoc,
    valueLabels,
    selection,
    hoveredComponent,
    reportHighlight,
    exporting,
    locale,
  ]);
  // What the errors and warnings of the simulation point at (#253).
  const marks = useMemo(
    () => (locale && simulation ? diagnosticMarks(storeDoc, simulation, nets ?? {}) : []),
    [simulation, nets, storeDoc, locale],
  );

  useKeyboardShortcuts();
  useUnsavedChangesGuard();
  /** A file from the Explorer is dragged over the schematic (#277). */
  const fileOver = useFileDrop(containerRef);

  /** Fits the view to the whole circuit (F key, "Ajuster" button). */
  const fitView = useCallback(() => {
    setViewport(fitViewport(docBounds(useEditorStore.getState().doc), size.width, size.height));
  }, [size]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable]")) return;
      if (e.ctrlKey || e.metaKey || e.altKey || (e.key !== "f" && e.key !== "F")) return;
      e.preventDefault();
      fitView();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fitView]);

  // While dragging, show the dragged items (and the wires they pull) at their new place.
  const doc = drag
    ? moveItems(storeDoc, drag.ids, drag.delta, { detach: drag.detach })
    : partTarget && wirePart
      ? moveWirePart(storeDoc, wirePart, partTarget.target, partTarget.grab)
      : storeDoc;
  // The probes on the schematic (#167), following what is dragged.
  const probePlus = tool.kind === "probe" ? (tool.plus ?? null) : null;
  const [altHeld, setAltHeld] = useState(false);
  useEffect(() => {
    if (tool.kind !== "probe") return;
    const onKey = (e: KeyboardEvent) => setAltHeld(e.altKey);
    const onBlur = () => setAltHeld(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      setAltHeld(false);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [tool.kind]);
  const probeAlt = tool.kind === "probe" && altHeld;
  const shownProbeMarks = useMemo(
    () => probeMarks(doc, probes, probePlus),
    [doc, probes, probePlus],
  );
  // Each mark takes the colour of its curve in the results panel.
  const probeResult = useEditorStore((s) => s.simulation?.result ?? null);
  const probeColor = useCallback(
    (name: string) => (probeResult ? colorForTrace(probeResult, probes, name) : PROBE_MARK_COLOR),
    [probeResult, probes],
  );
  // While dragging, the free pins are those left once dropped: a pin landing on a wire is cut in
  // as the drop would do, and what touches is connected (see `unconnectedPins`).
  const freePins = useMemo(() => {
    if (exporting) return [];
    if (drag) {
      const dropped = connectPinsOnWires(connectPinsOnWires(doc, { comps: drag.ids }), {
        wires: new Set(drag.ids),
      });
      return unconnectedPins(dropped);
    }
    if (partTarget && wirePart) {
      return unconnectedPins(connectPinsOnWires(doc, { wires: new Set([wirePart.wire]) }));
    }
    return unconnectedPins(doc);
  }, [doc, exporting, drag, partTarget, wirePart]);
  // Names and values of the components: those placed automatically avoid what is around them.
  // `locale` is a condition so captions refresh when the language switches (non-DC waveforms).
  const captions = useMemo(() => (locale ? layoutCaptions(doc) : new Map()), [doc, locale]);
  /** Unconnected pin names of each component: the only pins that keep their square. */
  const freePinsByComp = useMemo(() => {
    const byComp = new Map<string, Set<string>>();
    for (const p of freePins) {
      const pins = byComp.get(p.comp) ?? new Set<string>();
      pins.add(p.pin);
      byComp.set(p.comp, pins);
    }
    return byComp;
  }, [freePins]);
  /** What is drawn as selected (nothing in an exported image). */
  const shownSelection = exporting ? [] : selection;

  /** Wire or pin under the pointer, whose whole node is highlighted (#278). */
  const [hovered, setHovered] = useState<NodeItem | null>(null);
  /** The junction under the pointer, if `hovered` is the wire it stands for (#522). */
  const [hoveredJunction, setHoveredJunction] = useState<string | null>(null);
  // With the values hidden, the pointer brings out those of what it rests on, after a short
  // delay so that crossing the schematic shows nothing (#378).
  const restingComponent = useRestingValue(hoveredComponent, HOVER_VALUES_DELAY);
  const restingNode = useRestingValue(hovered, HOVER_VALUES_DELAY);
  const focusedValueSet = useMemo(() => {
    if (!locale || showValues || exporting || !simulation || !nets) return null;
    const components = new Set(selection);
    if (restingComponent) components.add(restingComponent);
    if (reportHighlight && "component" in reportHighlight)
      components.add(reportHighlight.component);
    return focusedValues(storeDoc, simulation, nets, { components, node: restingNode });
  }, [
    showValues,
    exporting,
    simulation,
    nets,
    storeDoc,
    selection,
    restingComponent,
    restingNode,
    reportHighlight,
    locale,
  ]);
  const shownArrows = focusedValueSet?.arrows ?? valueArrows;
  const shownLabels = focusedValueSet?.labels ?? valueLabels;
  /**
   * With the probe tool, what a click would do on the item under the pointer (#522), and the
   * component whose current it would measure, highlighted like a node. A junction is previewed by
   * its own id, as it is clicked: its wires are those of the simulated document (#523).
   */
  const probeTarget: ProbeTarget | null =
    tool.kind !== "probe" || exporting || drag
      ? null
      : hoveredComponent
        ? { component: hoveredComponent }
        : hovered && "wire" in hovered
          ? { wire: hoveredJunction ?? hovered.wire }
          : null;
  const shownProbePreview = probeTarget
    ? probePreview(probes, probedSimulation, probeTarget, probePlus, probeAlt)
    : null;
  // Nothing is highlighted where the click would probe nothing.
  const probeWouldMeasure = shownProbePreview !== null && shownProbePreview.kind !== "error";
  const probedComponent =
    probeWouldMeasure && probeTarget && "component" in probeTarget
      ? storeDoc.components.find(
          (c) => c.id === probeTarget.component && c.type !== "label" && c.type !== "ground",
        )
      : undefined;

  /**
   * Nodes to highlight: those of the selected wires (strong), then the one under the pointer.
   * Only on the schematic as it is in the store (not while dragging) and with the select tool.
   */
  const highlightedNodes = useMemo((): { node: CircuitNode; strong: boolean }[] => {
    if (exporting || doc !== storeDoc || (tool.kind !== "select" && tool.kind !== "probe"))
      return [];
    const index = nodeIndex(storeDoc);
    const out: { node: CircuitNode; strong: boolean }[] = [];
    const add = (node: CircuitNode | null, strong: boolean) => {
      if (node && !out.some((n) => n.node === node)) out.push({ node, strong });
    };
    if (tool.kind === "probe") {
      // What a click would probe (#522): the node of the wire or of the label under the pointer.
      if (!probeWouldMeasure) return out;
      const component = storeDoc.components.find((c) => c.id === hoveredComponent);
      if (component?.type === "label") add(index({ comp: component.id, pin: "1" }), false);
      else if (!component && hovered && "wire" in hovered) add(index(hovered), false);
      return out;
    }
    const wireIds = new Set(selection.filter((id) => storeDoc.wires.some((w) => w.id === id)));
    if (wirePart) wireIds.add(wirePart.wire);
    for (const wire of wireIds) add(index({ wire }), true);
    if (hovered) add(index(hovered), false);
    // A hovered label lights its node, with the other labels of the same name (#295).
    const hoveredLabel = storeDoc.components.find(
      (c) => c.id === hoveredComponent && c.type === "label",
    );
    if (hoveredLabel) add(index({ comp: hoveredLabel.id, pin: "1" }), false);
    if (reportHighlight && !("component" in reportHighlight)) add(index(reportHighlight), true);
    return out;
  }, [
    exporting,
    doc,
    storeDoc,
    tool.kind,
    selection,
    wirePart,
    hovered,
    hoveredComponent,
    reportHighlight,
    probeWouldMeasure,
  ]);

  /** Directions of the labels on "Automatique", from the circuit as drawn (#295). */
  const labelDirections = useMemo(() => autoLabelDirections(doc), [doc]);

  /** The component of a hovered line of the results panel (#292), glowing on the schematic. */
  const highlightedComponent =
    !exporting && doc === storeDoc && reportHighlight && "component" in reportHighlight
      ? storeDoc.components.find((c) => c.id === reportHighlight.component)
      : undefined;

  /** Dragging `c` moves the whole selection if `c` is part of it, else only `c`. */
  const dragIds = (c: { id: string }): ReadonlySet<string> =>
    new Set(selection.includes(c.id) ? selection : [c.id]);
  const deltaFrom = (c: { position: GridPoint }, position: GridPoint): GridPoint => ({
    x: position.x - c.position.x,
    y: position.y - c.position.y,
  });

  // Start with the origin in the middle of the canvas, once its size is known.
  const centered = useRef(false);
  useEffect(() => {
    if (centered.current || size.width === 0) return;
    centered.current = true;
    setViewport({ x: Math.round(size.width / 2), y: Math.round(size.height / 2), scale: 1 });
  }, [size]);

  useEffect(
    () => () => {
      endPress.current?.();
      endSwitchPress.current?.();
    },
    [],
  );

  // After a right-drag released outside the canvas (over the palette...), the browser would show
  // its context menu there: swallow the one that follows a right press on the canvas.
  const swallowContextMenu = useRef(false);
  useEffect(() => {
    const onMouseDown = () => {
      swallowContextMenu.current = false;
    };
    const onContextMenu = (e: MouseEvent) => {
      if (!swallowContextMenu.current) return;
      swallowContextMenu.current = false;
      e.preventDefault();
    };
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("contextmenu", onContextMenu, true);
    return () => {
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("contextmenu", onContextMenu, true);
    };
  }, []);

  const pointerGrid = (): GridPoint | null => {
    const p = stageRef.current?.getRelativePointerPosition();
    return p ? { x: Math.round(p.x / GRID), y: Math.round(p.y / GRID) } : null;
  };

  /**
   * Follows the pointer on the grid. The state only changes when it reaches another grid point:
   * moving within a cell must not redraw the schematic and route the wire being drawn again.
   */
  const trackPointer = () => {
    const p = pointerGrid();
    setPointer((prev) => (prev && p && samePoint(prev, p) ? prev : p));
  };

  /** Zooms by `factor`, keeping the canvas point `p` (pixels) where it is on screen. */
  const zoomAt = useCallback((factor: number, p: { x: number; y: number }) => {
    setViewport((v) => {
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * factor));
      const wx = (p.x - v.x) / v.scale;
      const wy = (p.y - v.y) / v.scale;
      return { scale, x: p.x - wx * scale, y: p.y - wy * scale };
    });
  }, []);

  // Toolbar zoom buttons: zoom around the middle of the canvas.
  useEffect(() => {
    const centre = { x: size.width / 2, y: size.height / 2 };
    return registerViewCommands({
      zoomIn: () => zoomAt(BUTTON_ZOOM_STEP, centre),
      zoomOut: () => zoomAt(1 / BUTTON_ZOOM_STEP, centre),
      fit: fitView,
      show: (area) => setViewport((v) => showViewport(v, area, size.width, size.height)),
      exportImage: (options) =>
        new Promise((done) => {
          pendingExport.current?.(null);
          pendingExport.current = done;
          setExporting({ options, done });
        }),
    });
  }, [size, zoomAt, fitView]);

  /**
   * The circuit drawn on a white or transparent background, as a PNG or an SVG (null: nothing to
   * draw). Both show the same area: the circuit and its captions, with a margin around.
   */
  const renderImage = ({ transparent, format = "png" }: ImageOptions): Promise<Blob | null> => {
    const stage = stageRef.current;
    const layer = contentRef.current;
    const layerBox = layer?.getClientRect();
    if (!stage || !layer || !layerBox || layerBox.width === 0 || layerBox.height === 0) {
      return Promise.resolve(null);
    }
    const glowLayer = stage.findOne<Konva.Layer>(".led-glow");
    const glowBox = glowLayer?.getClientRect();
    let box = layerBox;
    if (glowBox && glowBox.width > 0 && glowBox.height > 0) {
      const minX = Math.min(layerBox.x, glowBox.x);
      const minY = Math.min(layerBox.y, glowBox.y);
      const maxX = Math.max(layerBox.x + layerBox.width, glowBox.x + glowBox.width);
      const maxY = Math.max(layerBox.y + layerBox.height, glowBox.y + glowBox.height);
      box = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    }
    const scale = stage.scaleX();
    if (format === "svg") {
      // Back from screen pixels to the units of the schematic, which the SVG keeps.
      const frame = {
        x: (box.x - stage.x()) / scale - EXPORT_MARGIN,
        y: (box.y - stage.y()) / scale - EXPORT_MARGIN,
        width: box.width / scale + 2 * EXPORT_MARGIN,
        height: box.height / scale + 2 * EXPORT_MARGIN,
      };
      const svg = layerToSvg(glowLayer ? [glowLayer, layer] : layer, frame, transparent);
      return Promise.resolve(new Blob([svg], { type: "image/svg+xml" }));
    }
    const margin = EXPORT_MARGIN * scale;
    const area = {
      x: box.x - margin,
      y: box.y - margin,
      width: box.width + 2 * margin,
      height: box.height + 2 * margin,
      pixelRatio: EXPORT_PIXEL_RATIO / scale,
    };
    const drawn = layer.toCanvas(area);
    const image = document.createElement("canvas");
    image.width = drawn.width;
    image.height = drawn.height;
    const ctx = image.getContext("2d");
    if (!ctx) return Promise.resolve(null);
    if (!transparent) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, image.width, image.height);
    }
    if (glowLayer) ctx.drawImage(glowLayer.toCanvas(area), 0, 0);
    ctx.drawImage(drawn, 0, 0);
    return new Promise((done) => image.toBlob(done, "image/png"));
  };

  // Image export: once drawn without the editing marks, render the circuit (with its captions)
  // on a white (or transparent) background, whatever the zoom and the part shown on screen.
  useEffect(() => {
    if (!exporting) return;
    // On the next frame: the layers then show the schematic drawn for the export.
    const frame = requestAnimationFrame(() => {
      if (pendingExport.current === exporting.done) pendingExport.current = null;
      setExporting((current) => (current === exporting ? null : current));
      void renderImage(exporting.options).then(exporting.done);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (pendingExport.current === exporting.done) {
        pendingExport.current = null;
        exporting.done(null);
      }
    };
  }, [exporting]);

  useEffect(() => {
    const el = stageRef.current?.container();
    if (el) el.style.cursor = "";
  }, [tool.kind, panning]);

  const onWheel = (e: KonvaEventObject<WheelEvent>) => {
    e.evt.preventDefault();
    const p = stageRef.current?.getPointerPosition();
    // Keep the point under the cursor fixed.
    if (p) zoomAt(e.evt.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP, p);
  };

  /**
   * Right click without moving: leaves the wire being drawn or the current tool (like Escape);
   * with the select tool, opens the menu of the component (or text) clicked.
   */
  const rightClick = (press: Press, e: MouseEvent) => {
    const s = useEditorStore.getState();
    if (s.draft) s.cancelDraft();
    else if (s.tool.kind !== "select") s.cancel();
    else if (
      press.componentId &&
      [...s.doc.components, ...s.doc.texts].some((c) => c.id === press.componentId)
    ) {
      if (!s.selection.includes(press.componentId)) s.select([press.componentId]);
      const box = containerRef.current?.getBoundingClientRect();
      if (box) setMenu({ x: e.clientX - box.left, y: e.clientY - box.top });
    }
  };

  /**
   * Middle or right press: follows the mouse on the window, so the view keeps moving (and stops)
   * even outside the canvas. A right press that barely moves is a click, handled on release.
   */
  const startPress = (e: MouseEvent, button: 1 | 2) => {
    endPress.current?.();
    const press: Press = {
      button,
      x: e.clientX,
      y: e.clientY,
      vx: viewport.x,
      vy: viewport.y,
      panning: button === 1,
      componentId: button === 2 ? rightPressed.current : null,
    };
    rightPressed.current = null;
    setPanning(press.panning);

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - press.x;
      const dy = ev.clientY - press.y;
      if (!press.panning) {
        if (Math.hypot(dx, dy) <= DRAG_THRESHOLD) return;
        press.panning = true;
        setPanning(true);
        setMenu(null);
      }
      setViewport((v) => ({ ...v, x: press.vx + dx, y: press.vy + dy }));
    };
    const onUp = (ev: MouseEvent) => {
      if (ev.button !== press.button) return;
      stop();
      if (press.button === 2 && !press.panning) rightClick(press, ev);
    };
    const stop = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      endPress.current = null;
      setPanning(false);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    endPress.current = stop;
  };

  /** Pointer position in grid units, not rounded, for a mouse event anywhere on the page. */
  const pointerAt = (ev: MouseEvent): GridPoint | null => {
    const stage = stageRef.current;
    if (!stage) return null;
    stage.setPointersPositions(ev);
    const p = stage.getRelativePointerPosition();
    return p ? { x: p.x / GRID, y: p.y / GRID } : null;
  };

  /**
   * Left press in the void with the select tool: dragging draws a selection rectangle. Dragged
   * downwards, it selects what is entirely inside it, sections of wires included; dragged
   * upwards, everything that touches it (#446), as in most CAD software. With Shift, what it
   * picks is added to the selection, or removed from it if it was already there (see
   * `selectInRect`). A click without moving clears the selection (not with Shift). Escape while
   * drawing drops the rectangle.
   */
  const startBand = (e: MouseEvent) => {
    endPress.current?.();
    const start = pointerAt(e);
    if (!start) return;
    const toggle = e.shiftKey;
    const from = { x: e.clientX, y: e.clientY };
    let rect: GridRect | null = null;
    // Where the pointer is above the starting point (the y axis points down), the rectangle
    // takes what it touches; its look says so while it is drawn.
    let touching = false;

    const onMove = (ev: MouseEvent) => {
      if (!rect && Math.hypot(ev.clientX - from.x, ev.clientY - from.y) <= BAND_THRESHOLD) return;
      const p = pointerAt(ev);
      if (!p) return;
      rect = rectFrom(start, p);
      touching = p.y < start.y;
      setBand({ rect, touching });
    };
    const onUp = (ev: MouseEvent) => {
      if (ev.button !== 0) return;
      stop();
      const s = useEditorStore.getState();
      if (!rect) {
        if (!toggle) s.select([]);
        return;
      }
      s.selectInRect(rect, touching ? "touching" : "inside", toggle);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      // Keep the global Escape (which clears the selection) from running too.
      ev.stopPropagation();
      ev.preventDefault();
      stop();
    };
    const stop = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKeyDown, true);
      endPress.current = null;
      setBand(null);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKeyDown, true);
    endPress.current = stop;
  };

  /**
   * Left press on a wire with the select tool: selects the bend or segment under the mouse, and
   * dragging moves it (the wire stays orthogonal). Shift + click adds the whole wire instead.
   */
  const startWirePartPress = (wireId: string, e: KonvaEventObject<MouseEvent>) => {
    if (e.evt.shiftKey) {
      toggleSelected(wireId);
      return;
    }
    const s = useEditorStore.getState();
    const p = pointerAt(e.evt);
    const part = p ? wirePartAt(s.doc, wireId, p) : null;
    if (!p || !part) return;
    s.selectWirePart(part);
    endPress.current?.();
    const start = { x: Math.round(p.x), y: Math.round(p.y) };
    let target: GridPoint | null = null;

    const onMove = (ev: MouseEvent) => {
      const q = pointerAt(ev);
      if (!q) return;
      const g = { x: Math.round(q.x), y: Math.round(q.y) };
      if (!target && g.x === start.x && g.y === start.y) return;
      if (target && g.x === target.x && g.y === target.y) return;
      target = g;
      setPartTarget({ grab: start, target: g });
    };
    const onUp = (ev: MouseEvent) => {
      if (ev.button !== 0) return;
      stop();
      if (target) dropWirePart(part, target, start);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !target) return;
      // Drops the move only; the global Escape would also clear the selection.
      ev.stopPropagation();
      ev.preventDefault();
      stop();
    };
    const stop = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKeyDown, true);
      endPress.current = null;
      setPartTarget(null);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKeyDown, true);
    endPress.current = stop;
  };

  /** Ends a wire part drag: moves it, and keeps it selected where it landed. */
  const dropWirePart = (part: WirePart, target: GridPoint, grab: GridPoint) => {
    const s = useEditorStore.getState();
    const before = wirePartPoints(s.doc, part);
    if (!before) return;
    // A point that is on the part once moved: the bend itself, or the middle of the segment.
    let on = target;
    const [a, b] = before;
    if (part.kind === "segment" && a && b) {
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      on =
        a.y === b.y
          ? { x: mid.x + target.x - grab.x, y: target.y }
          : { x: target.x, y: mid.y + target.y - grab.y };
    }
    const landing = wirePartAt(moveWirePart(s.doc, part, target, grab), part.wire, on);
    s.moveWirePart(target, landing?.kind === part.kind ? landing : null, grab);
  };

  const onMouseDown = (e: KonvaEventObject<MouseEvent>) => {
    if (e.evt.button === 1) {
      e.evt.preventDefault(); // no auto-scroll
      startPress(e.evt, 1);
      return;
    }
    if (e.evt.button === 2) {
      swallowContextMenu.current = true;
      startPress(e.evt, 2);
      return;
    }
    if (e.evt.button !== 0) return;
    if (tool.kind === "wire") {
      const p = pointerGrid();
      if (p) wireClick(p);
    } else if (tool.kind === "place") {
      const p = pointerGrid();
      if (p) placeAt(p);
    } else if (tool.kind === "paste") {
      const p = pointerGrid();
      if (p) pasteAt(p);
    } else if (tool.kind === "text") {
      const p = pointerGrid();
      if (!p) return;
      placeText(p);
      // The new text is selected: type its content in the properties panel.
      focusInspector();
    } else if (tool.kind === "probe") {
      // Wires and components handle their own click (`probeAt`); the empty canvas does nothing.
    } else if (e.target === e.target.getStage()) {
      startBand(e.evt);
    }
  };

  const onMouseMove = () => {
    if (tool.kind !== "select") trackPointer();
  };

  /** `c` as it is in the store (the one drawn may be shifted by the drag in progress). */
  const storeComponent = (c: PlacedComponent): PlacedComponent =>
    storeDoc.components.find((x) => x.id === c.id) ?? c;
  const storeText = (t: EditorText): EditorText => storeDoc.texts.find((x) => x.id === t.id) ?? t;

  /**
   * While dragging `item`: shows the items that follow it moved by `delta` (with Ctrl, `detach`,
   * the wires stay where they are).
   */
  const dragTo = (item: { id: string }, delta: GridPoint, detach: boolean) =>
    setDrag((d) =>
      d && d.delta.x === delta.x && d.delta.y === delta.y && d.detach === detach
        ? d
        : { ids: d?.ids ?? dragIds(item), delta, detach },
    );
  /** End of a drag of `item` by `delta`: moves it with the rest of the selection. */
  const dropAt = (item: { id: string }, delta: GridPoint, detach: boolean) => {
    setDrag(null);
    if (!selection.includes(item.id)) select([item.id]);
    moveSelection(delta, { detach });
  };

  const closeMenu = useCallback(() => setMenu(null), []);
  const closeEditing = useCallback(() => setEditing(null), []);
  const onPickError = useCallback(
    (comp: string, param: string | null) => {
      select([comp]);
      focusInspector({ param });
    },
    [select],
  );
  const onPickMark = useCallback(
    (m: DiagnosticMark) => select([...m.components, ...m.wires, ...m.junctions]),
    [select],
  );

  const selectItem = (id: string, e: KonvaEventObject<MouseEvent>) => {
    if (tool.kind !== "select") return;
    if (e.evt.shiftKey) toggleSelected(id);
    else if (!selection.includes(id)) select([id]);
  };

  /**
   * Left press on a switch or a push button (#43), with the select tool and without Shift: it is
   * not selected (a click works it). A push button closes at once, until the button is released;
   * a switch toggles on release, unless it was dragged meanwhile.
   */
  const pressSwitch = (c: PlacedComponent) => {
    endSwitchPress.current?.();
    switchPress.current = { id: c.id, moved: false };
    if (c.type === "push_button") {
      pressButton(c.id);
      resimulateOperatingPoint();
    }
    const onUp = (ev: MouseEvent) => {
      if (ev.button !== 0) return;
      window.removeEventListener("mouseup", onUp);
      endSwitchPress.current = null;
      const press = switchPress.current;
      switchPress.current = null;
      if (!press || press.moved) return;
      if (c.type === "push_button") pressButton(null);
      else toggleSwitch(c.id);
      resimulateOperatingPoint();
    };
    window.addEventListener("mouseup", onUp);
    endSwitchPress.current = () => {
      window.removeEventListener("mouseup", onUp);
      const press = switchPress.current;
      switchPress.current = null;
      endSwitchPress.current = null;
      if (press && !press.moved && c.type === "push_button") pressButton(null);
    };
  };

  /** A pressed switch or push button that moves is dragged, not worked: it opens again. */
  const switchDragged = (c: PlacedComponent, delta: GridPoint) => {
    const press = switchPress.current;
    if (!press || press.id !== c.id || press.moved || (delta.x === 0 && delta.y === 0)) return;
    press.moved = true;
    if (c.type === "push_button") {
      pressButton(null);
      resimulateOperatingPoint();
    }
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const type = e.dataTransfer.getData(DRAG_TYPE);
    const stage = stageRef.current;
    if (!type || !stage) return;
    e.preventDefault();
    stage.setPointersPositions(e.nativeEvent);
    const p = pointerGrid();
    if (p) dropComponent(type, p);
  };

  // What the wires, components and texts do, read through a ref by `SchematicItems` so that it is
  // not drawn again when only the view or the pointer changes (#500).
  const itemHandlers = useRef<SchematicItemHandlers | null>(null);
  useLayoutEffect(() => {
    itemHandlers.current = {
      wireSelect: (id, e) =>
        tool.kind === "probe"
          ? probeAt(
              { wire: id },
              e.evt.ctrlKey || e.evt.metaKey ? "differential" : e.evt.altKey ? "power" : false,
            )
          : selectItem(id, e),
      wirePress: startWirePartPress,
      wireDoubleClick: (id) => select([id]),
      wireHover: (id, junction) => {
        setHovered(id === null ? null : { wire: id });
        setHoveredJunction(id === null ? null : (junction ?? null));
      },
      componentPress: (c, e) =>
        tool.kind === "probe"
          ? probeAt(
              { component: c.id },
              e.evt.ctrlKey || e.evt.metaKey ? "differential" : e.evt.altKey ? "power" : false,
            )
          : tool.kind === "select" && isSwitch(c.type) && !e.evt.shiftKey
            ? pressSwitch(c)
            : selectItem(c.id, e),
      componentDrag: (c, position, detach) => {
        const delta = deltaFrom(storeComponent(c), position);
        switchDragged(c, delta);
        dragTo(c, delta, detach);
      },
      componentDrop: (c, position, detach) =>
        dropAt(c, deltaFrom(storeComponent(c), position), detach),
      componentDoubleClick: (c) => {
        select([c.id]);
        // A component with no value to type (ground) goes to the panel instead.
        if (mainParam(getDef(c.type), c.params)) setEditing(c.id);
        else focusInspector();
      },
      componentHover: (id, over) =>
        setHoveredComponent((current) => (over ? id : current === id ? null : current)),
      captionDrag: (id, kind, centre) => resolveCaptionDrop(doc, id, kind, centre),
      captionMove: (id, kind, centre) => {
        if (!selection.includes(id)) select([id]);
        moveCaption(id, kind, centre);
      },
      pinHover: (comp, pin) => setHovered(pin === null ? null : { comp, pin }),
      pinPress: (c, pin) => {
        startWireFrom(pinPosition(c, pin));
        trackPointer();
      },
      textPress: (t, e) => selectItem(t.id, e),
      textDrag: (t, position, detach) => dragTo(t, deltaFrom(storeText(t), position), detach),
      textDrop: (t, position, detach) => dropAt(t, deltaFrom(storeText(t), position), detach),
      textDoubleClick: (t) => {
        select([t.id]);
        focusInspector();
      },
      contextPress: (id) => {
        rightPressed.current = id;
      },
    };
  });
  const ghost: PlacedComponent | null =
    tool.kind === "place" && pointer
      ? {
          id: "ghost",
          type: tool.type,
          position: pointer,
          rotation: tool.rotation,
          mirror: tool.mirror,
          params: { ...tool.params },
        }
      : null;

  // Pasted or duplicated items, centred on the pointer until a click drops them.
  const pasteGhost = useMemo(() => {
    if (tool.kind !== "paste" || !pointer) return null;
    const clip = tool.clip;
    const anchor = clipAnchor(clip);
    const ids = new Set([
      ...clip.components.map((c) => c.id),
      ...clip.wires.map((w) => w.id),
      ...clip.junctions.map((j) => j.id),
      ...clip.texts.map((t) => t.id),
    ]);
    return moveItems(clip, ids, { x: pointer.x - anchor.x, y: pointer.y - anchor.y });
  }, [tool, pointer]);

  return (
    <div
      ref={containerRef}
      role="region"
      aria-label={t("editor.canvas.aria")}
      style={{
        flex: 1,
        minWidth: 0,
        position: "relative",
        overflow: "hidden",
        background: COLORS.background,
        cursor: panning
          ? "grabbing"
          : tool.kind === "select"
            ? "default"
            : tool.kind === "text"
              ? "text"
              : tool.kind === "probe"
                ? probeAlt
                  ? POWER_PROBE_CURSOR
                  : PROBE_CURSOR
                : "crosshair",
      }}
      onContextMenu={(e) => e.preventDefault()}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <Stage
        ref={stageRef}
        width={size.width}
        height={size.height}
        x={viewport.x}
        y={viewport.y}
        scaleX={viewport.scale}
        scaleY={viewport.scale}
        onWheel={onWheel}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseLeave={() => setPointer(null)}
      >
        <CanvasColorsContext value={canvasColors}>
          <Layer listening={false} visible={!exporting}>
            <Grid viewport={viewport} width={size.width} height={size.height} />
          </Layer>
          {doc === storeDoc &&
            simulation &&
            (simulation.errors ?? []).length === 0 &&
            (simulation.analysis === "op" || (simulation.analysis === "tran" && animation.on)) && (
              <LedGlow
                doc={storeDoc}
                result={simulation}
                animated={simulation.analysis === "tran"}
                playing={animation.playing && !exporting && canvasShown}
              />
            )}
          <Layer ref={contentRef} name="content">
            {/* Hidden while something is dragged: the marks are those of the document simulated. */}
            {doc === storeDoc && !exporting && <DiagnosticHalos doc={doc} marks={marks} />}
            {highlightedComponent && <ComponentHighlight component={highlightedComponent} />}
            {probedComponent && <ComponentHighlight component={probedComponent} />}
            {highlightedNodes.map(({ node, strong }, i) => (
              <NodeHighlight key={i} doc={storeDoc} node={node} strong={strong} />
            ))}
            <SchematicItems
              doc={doc}
              selection={shownSelection}
              pressedButton={pressedButton}
              labelDirections={labelDirections}
              freePinsByComp={freePinsByComp}
              captions={captions}
              toolKind={tool.kind}
              part={tool.kind === "select" && !exporting ? wirePart : null}
              segments={tool.kind === "select" && !exporting ? segments : NO_SEGMENTS}
              handlers={itemHandlers}
            />
            {!exporting && <ProbeMarks marks={shownProbeMarks} colorOf={probeColor} />}
            {!drag &&
              shownArrows.map((a) => (
                <Arrow
                  key={a.key}
                  points={[a.from.x * GRID, a.from.y * GRID, a.to.x * GRID, a.to.y * GRID]}
                  stroke={valueColor(a.kind)}
                  fill={valueColor(a.kind)}
                  strokeWidth={1.5}
                  pointerLength={6}
                  pointerWidth={6}
                  listening={false}
                />
              ))}
            {!drag &&
              [...shownLabels, ...shownArrows.map((a) => a.label)].map((l) => (
                <ValueText key={l.key} label={l} color={valueColor(l.kind)} />
              ))}
            {freePins.map((p) => (
              <Circle
                key={`${p.comp}/${p.pin}`}
                x={p.position.x * GRID}
                y={p.position.y * GRID}
                radius={UNCONNECTED_RADIUS * GRID}
                fill={canvasColors.freePinFill}
                stroke={canvasColors.pin}
                strokeWidth={1.5}
                listening={false}
              />
            ))}
            {ghost && !exporting && <ComponentSymbol component={ghost} ghost />}
            {pasteGhost && !exporting && (
              <>
                <Group opacity={0.5} listening={false}>
                  <Wires doc={pasteGhost} selection={[]} />
                </Group>
                {pasteGhost.components.map((c) => (
                  <ComponentSymbol key={c.id} component={c} ghost />
                ))}
                {pasteGhost.texts.map((t) => (
                  <FreeText key={t.id} text={t} ghost />
                ))}
              </>
            )}
            {tool.kind === "text" && pointer && !exporting && (
              <FreeText
                text={{ id: "ghost", position: pointer, content: t("store.text.default") }}
                ghost
              />
            )}
            {band && !exporting && (
              // Solid: what is entirely inside. Dashed and green: what touches it (Shift).
              <Rect
                x={band.rect.min.x * GRID}
                y={band.rect.min.y * GRID}
                width={(band.rect.max.x - band.rect.min.x) * GRID}
                height={(band.rect.max.y - band.rect.min.y) * GRID}
                fill={band.touching ? canvasColors.bandTouchFill : canvasColors.bandFill}
                stroke={band.touching ? canvasColors.bandTouch : canvasColors.selected}
                strokeWidth={1 / viewport.scale}
                dash={band.touching ? [4 / viewport.scale, 4 / viewport.scale] : undefined}
                listening={false}
              />
            )}
            {tool.kind === "wire" && !exporting && (
              <WireDraft doc={doc} points={draft?.points ?? null} pointer={pointer} />
            )}
            {shownProbePreview && pointer && (
              <ProbePreviewBubble
                preview={shownProbePreview}
                at={pointer}
                scale={viewport.scale}
                screenX={viewport.x + pointer.x * GRID * viewport.scale}
                canvasWidth={size.width}
              />
            )}
          </Layer>
          {animation.on && simulation && animatable(simulation) && (
            <CurrentLayer
              doc={storeDoc}
              result={simulation}
              settings={animation}
              visible={canvasShown}
            />
          )}
        </CanvasColorsContext>
      </Stage>
      <EmptyCanvasHint />
      <ErrorBubbles
        doc={doc}
        viewport={viewport}
        canvasWidth={size.width}
        onPick={onPickError}
        marks={doc === storeDoc ? marks : NO_MARKS}
        onPickMark={onPickMark}
      />
      <AnimationControls />
      <div
        style={{
          position: "absolute",
          right: 8,
          bottom: 6,
          display: "flex",
          alignItems: "center",
          gap: 8,
          fontSize: 12,
          color: COLORS.text,
        }}
      >
        <button
          type="button"
          title={t("editor.canvas.fitTitle")}
          aria-keyshortcuts="F"
          onClick={fitView}
          style={{
            font: "inherit",
            padding: "1px 8px",
            border: `1px solid ${UI.border}`,
            borderRadius: 4,
            background: UI.surface,
            color: COLORS.text,
            cursor: "pointer",
          }}
        >
          {t("editor.canvas.fitLabel")}
        </button>
        <span>{t("editor.canvas.zoomPercent", { percent: Math.round(viewport.scale * 100) })}</span>
      </div>
      {editing && (
        <ValuePopover
          componentId={editing}
          viewport={viewport}
          canvasWidth={size.width}
          onClose={closeEditing}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={componentMenu(
            selection.length,
            selection.length > 0 &&
              selection.every((id) => storeDoc.texts.some((t) => t.id === id)),
          )}
          onClose={closeMenu}
        />
      )}
      {fileOver && (
        <div
          role="status"
          style={{
            position: "absolute",
            inset: 6,
            display: "grid",
            placeItems: "center",
            border: `2px dashed ${COLORS.selected}`,
            borderRadius: 8,
            background: UI.surfaceTranslucent,
            color: COLORS.selected,
            fontSize: 15,
            fontWeight: 600,
            pointerEvents: "none",
          }}
        >
          {t("editor.canvas.dropHint")}
        </div>
      )}
      <CloseDialog />
      <ExternalOpenDialog />
      <RecoveryPrompt />
    </div>
  );
}
