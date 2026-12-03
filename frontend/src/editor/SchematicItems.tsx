import type { KonvaEventObject } from "konva/lib/Node";
import { memo, type RefObject } from "react";

import {
  autoLabelDirections,
  layoutCaptions,
  resolveCaptionDrop,
  simulatedDoc,
  type EditorDoc,
  type EditorText,
  type GridPoint,
  type PlacedComponent,
  type WirePart,
} from "../store";
import { ComponentSymbol } from "./ComponentSymbol";
import { FreeText } from "./FreeText";
import { Wires } from "./Wires";

const NO_PINS: ReadonlySet<string> = new Set();

type CaptionKind = Parameters<typeof resolveCaptionDrop>[2];

/**
 * What the items of the schematic do when the user works them. The canvas sets these on every
 * render and the items call them through a ref, so that their own props do not change with them
 * (see `SchematicItems`).
 */
export interface SchematicItemHandlers {
  wireSelect: (id: string, e: KonvaEventObject<MouseEvent>) => void;
  wirePress: (id: string, e: KonvaEventObject<MouseEvent>) => void;
  wireDoubleClick: (id: string) => void;
  wireHover: (id: string | null) => void;
  componentPress: (c: PlacedComponent, e: KonvaEventObject<MouseEvent>) => void;
  componentDrag: (c: PlacedComponent, position: GridPoint, detach: boolean) => void;
  componentDrop: (c: PlacedComponent, position: GridPoint, detach: boolean) => void;
  componentDoubleClick: (c: PlacedComponent) => void;
  componentHover: (id: string, over: boolean) => void;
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
        onWireHover={(id) => h().wireHover(id)}
      />
      {doc.components.map((c) => (
        <ComponentSymbol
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
          onCaptionDrag={(kind, centre) => resolveCaptionDrop(doc, c.id, kind, centre)}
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
