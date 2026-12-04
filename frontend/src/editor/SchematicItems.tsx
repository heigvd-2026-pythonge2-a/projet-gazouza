import type { KonvaEventObject } from "konva/lib/Node";
import { memo, type RefObject } from "react";

import {
  autoLabelDirections,
  layoutCaptions,
  simulatedDoc,
  type Caption,
  type EditorDoc,
  type EditorText,
  type GridPoint,
  type LabelDirection,
  type PlacedComponent,
  type WirePart,
} from "../store";
import { ComponentSymbol } from "./ComponentSymbol";
import { FreeText } from "./FreeText";
import { sameCaptions, samePins } from "./sameDrawing";
import { Wires } from "./Wires";

const NO_PINS: ReadonlySet<string> = new Set();

type CaptionKind = Caption["kind"];

/**
 * What the items of the schematic do when the user works them. The canvas sets these on every
 * render and the items call them through a ref, so that their own props do not change with them
 * (see `SchematicItems`).
 */
export interface SchematicItemHandlers {
  wireSelect: (id: string, e: KonvaEventObject<MouseEvent>) => void;
  wirePress: (id: string, e: KonvaEventObject<MouseEvent>) => void;
  wireDoubleClick: (id: string) => void;
  /** The pointer enters a wire, or a junction dot through one of its wires (`junction`). */
  wireHover: (id: string | null, junction?: string) => void;
  componentPress: (c: PlacedComponent, e: KonvaEventObject<MouseEvent>) => void;
  componentDrag: (c: PlacedComponent, position: GridPoint, detach: boolean) => void;
  componentDrop: (c: PlacedComponent, position: GridPoint, detach: boolean) => void;
  componentDoubleClick: (c: PlacedComponent) => void;
  componentHover: (id: string, over: boolean) => void;
  /** While a text is dragged: where it would land, or null if nowhere free nearby. */
  captionDrag: (id: string, kind: CaptionKind, centre: GridPoint) => GridPoint | null;
  captionMove: (id: string, kind: CaptionKind, centre: GridPoint) => void;
  pinHover: (id: string, pin: string | null) => void;
  pinPress: (c: PlacedComponent, pin: string) => void;
  textPress: (t: EditorText, e: KonvaEventObject<MouseEvent>) => void;
  textDrag: (t: EditorText, position: GridPoint, detach: boolean) => void;
  textDrop: (t: EditorText, position: GridPoint, detach: boolean) => void;
  textDoubleClick: (t: EditorText) => void;
  /** Right press on a component or a text, read by the stage for its context menu. */
  contextPress: (id: string) => void;
}

interface SchematicItemsProps {
  doc: EditorDoc;
  /** What is drawn as selected. */
  selection: readonly string[];
  /** Push button held down, drawn closed (#43). */
  pressedButton: string | null;
  labelDirections: ReturnType<typeof autoLabelDirections>;
  /** Unconnected pins of each component: the only pins that keep their square. */
  freePinsByComp: ReadonlyMap<string, ReadonlySet<string>>;
  captions: ReturnType<typeof layoutCaptions>;
  /** Which tool is active: it decides what can be dragged and pressed. */
  toolKind: string;
  part: WirePart | null;
  segments: readonly WirePart[];
  handlers: RefObject<SchematicItemHandlers | null>;
}

interface SchematicComponentProps {
  component: PlacedComponent;
  autoDirection: LabelDirection | undefined;
  selected: boolean;
  markedPins: ReadonlySet<string>;
  captions: Caption[] | undefined;
  selecting: boolean;
  handlers: RefObject<SchematicItemHandlers | null>;
}

/**
 * Whether a component would be drawn the same. Its texts and free pins are worked out again for
 * each new document, as new objects: they are compared by value (#500).
 */
function sameComponentProps(a: SchematicComponentProps, b: SchematicComponentProps) {
  return (
    a.component === b.component &&
    a.autoDirection === b.autoDirection &&
    a.selected === b.selected &&
    a.selecting === b.selecting &&
    a.handlers === b.handlers &&
    samePins(a.markedPins, b.markedPins) &&
    sameCaptions(a.captions, b.captions)
  );
}

/**
 * One component of the schematic. Memoized: an edit or an undo only draws again the components
 * it changes, not all of them (#500). Its callbacks go through `handlers`.
 */
const SchematicComponent = memo(function SchematicComponent({
  component: c,
  autoDirection,
  selected,
  markedPins,
  captions,
  selecting,
  handlers,
}: SchematicComponentProps) {
  // Called from events only, once the canvas has set the handlers.
  const h = () => handlers.current as SchematicItemHandlers;
  return (
    <ComponentSymbol
      component={c}
      autoDirection={autoDirection}
      selected={selected}
      markedPins={markedPins}
      captions={captions}
      onCaptionDrag={(kind, centre) => h().captionDrag(c.id, kind, centre)}
      onCaptionMove={(kind, centre) => h().captionMove(c.id, kind, centre)}
      draggable={selecting}
      onSelect={(e) => h().componentPress(c, e)}
      onContextPress={() => h().contextPress(c.id)}
      onDrag={(position, detach) => h().componentDrag(c, position, detach)}
      onMove={(position, detach) => h().componentDrop(c, position, detach)}
      onDoubleClick={selecting ? () => h().componentDoubleClick(c) : undefined}
      onPinHover={(pin) => h().pinHover(c.id, pin)}
      onHover={(over) => h().componentHover(c.id, over)}
      onPinMouseDown={selecting ? (pin) => h().pinPress(c, pin) : undefined}
    />
  );
}, sameComponentProps);

/**
 * The wires, components and free texts of the schematic. Memoized: zooming, moving the view or
 * moving the pointer only changes the stage, so these are not drawn again by React (#500). Their
 * callbacks go through `handlers`, which keeps the same identity.
 */
export const SchematicItems = memo(function SchematicItems({
  doc,
  selection,
  pressedButton,
  labelDirections,
  freePinsByComp,
  captions,
  toolKind,
  part,
  segments,
  handlers,
}: SchematicItemsProps) {
  // Called from events only, once the canvas has set the handlers.
  const h = () => handlers.current as SchematicItemHandlers;
  const selecting = toolKind === "select";
  return (
    <>
      <Wires
        doc={doc}
        selection={selection}
        part={part}
        segments={segments}
        onSelect={selecting || toolKind === "probe" ? (id, e) => h().wireSelect(id, e) : undefined}
        onWirePress={selecting ? (id, e) => h().wirePress(id, e) : undefined}
        onWireDoubleClick={selecting ? (id) => h().wireDoubleClick(id) : undefined}
        onWireHover={(id, junction) => h().wireHover(id, junction)}
      />
      {doc.components.map((c) => (
        <SchematicComponent
          key={c.id}
          // A push button held down is drawn closed (#43).
          component={
            pressedButton === c.id
              ? (simulatedDoc(doc, c.id).components.find((x) => x.id === c.id) ?? c)
              : c
          }
          autoDirection={labelDirections.get(c.id)}
          selected={selection.includes(c.id)}
          markedPins={freePinsByComp.get(c.id) ?? NO_PINS}
          captions={captions.get(c.id)}
          selecting={selecting}
          handlers={handlers}
        />
      ))}
      {doc.texts.map((t) => (
        <FreeText
          key={t.id}
          text={t}
          selected={selection.includes(t.id)}
          draggable={selecting}
          onSelect={(e) => h().textPress(t, e)}
          onContextPress={() => h().contextPress(t.id)}
          onDrag={(position, detach) => h().textDrag(t, position, detach)}
          onMove={(position, detach) => h().textDrop(t, position, detach)}
          onDoubleClick={selecting ? () => h().textDoubleClick(t) : undefined}
        />
      ))}
    </>
  );
});
