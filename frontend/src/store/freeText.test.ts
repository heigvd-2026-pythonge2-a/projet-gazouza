// Free texts on the schematic (#123): document operations, store actions, file format.

import { beforeEach, describe, expect, it } from "vitest";

import {
  TEXT_MAX_LENGTH,
  addComponent,
  addText,
  copyItems,
  deleteItems,
  docBounds,
  emptyDoc,
  itemsInRect,
  itemsTouchingRect,
  moveItems,
  pasteClip,
  setTextContent,
  setTextStyle,
  textBounds,
  turnClip,
  textStyle,
} from "./document";
import { NEW_TEXT, clipAnchor, useEditorStore } from "./editorStore";
import { FileFormatError, parseDoc, serializeDoc } from "./fileFormat";
import { fixtureDoc } from "./testFixtures";

const store = () => useEditorStore.getState();

beforeEach(() => {
  useEditorStore.setState(useEditorStore.getInitialState(), true);
});

/** A document with one resistor and one two-line text at (4, -3). */
function docWithText() {
  const r = addComponent(emptyDoc(), {
    type: "resistor",
    position: { x: 0, y: 0 },
    rotation: 0,
    mirror: false,
  });
  return addText(r.doc, { x: 4, y: -3 }, "Entrée\n10 V");
}

describe("document operations", () => {
  it("adds texts with their own ids, never taken by another item", () => {
    const { doc, id } = docWithText();
    expect(id).toBe("t1");
    expect(addText(doc, { x: 0, y: 0 }, "").id).toBe("t2");
    expect(doc.texts).toEqual([{ id: "t1", position: { x: 4, y: -3 }, content: "Entrée\n10 V" }]);
  });

  it("changes the content, cut to the longest text allowed", () => {
    const { doc, id } = docWithText();
    expect(setTextContent(doc, id, "Sortie").texts[0]?.content).toBe("Sortie");
    const long = setTextContent(doc, id, "x".repeat(TEXT_MAX_LENGTH + 10));
    expect(long.texts[0]?.content).toHaveLength(TEXT_MAX_LENGTH);
    // Nothing changes: the same document, so no undo step.
    expect(setTextContent(doc, id, "Entrée\n10 V")).toBe(doc);
    expect(setTextContent(doc, "t9", "x")).toBe(doc);
  });

  it("estimates the box of a text from its lines", () => {
    const box = textBounds({ id: "t1", position: { x: 4, y: -3 }, content: "ab\nabcd" });
    expect(box.min).toEqual({ x: 4, y: -3 });
    expect(box.max.x).toBeGreaterThan(4);
    expect(box.max.y).toBeGreaterThan(-3 + 1); // two lines
    // The longest line sets the width.
    const shorter = textBounds({ id: "t1", position: { x: 4, y: -3 }, content: "ab" });
    expect(shorter.max.x).toBeLessThan(box.max.x);
  });

  it("makes the box wider for capitals and wide letters", () => {
    const width = (content: string) =>
      textBounds({ id: "t1", position: { x: 0, y: 0 }, content }).max.x;
    expect(width("ABCD")).toBeGreaterThan(width("abcd"));
    expect(width("WWWW")).toBeGreaterThan(width("ABCD"));
    // An empty text keeps the size of one letter.
    expect(width("")).toBe(width("a"));
  });

  it("moves, copies, pastes and deletes texts like the other items", () => {
    const { doc, id } = docWithText();
    const moved = moveItems(doc, new Set([id]), { x: 1, y: 2 });
    expect(moved.texts[0]?.position).toEqual({ x: 5, y: -1 });
    expect(moved.components).toEqual(doc.components);

    const clip = copyItems(doc, new Set([id]));
    expect(clip.texts).toHaveLength(1);
    const pasted = pasteClip(doc, clip, { x: 2, y: 2 });
    expect(pasted.ids).toEqual(["t2"]);
    expect(pasted.doc.texts[1]).toEqual({
      id: "t2",
      position: { x: 6, y: -1 },
      content: "Entrée\n10 V",
    });

    expect(deleteItems(doc, new Set([id])).texts).toEqual([]);
  });

  it("takes texts into the selection rectangle and the view to fit", () => {
    const { doc, id } = docWithText();
    expect(itemsInRect(doc, { min: { x: 3, y: -4 }, max: { x: 10, y: 0 } })).toEqual([id]);
    // Only partly inside: not selected, but it touches the rectangle (Shift + drag, #93).
    expect(itemsInRect(doc, { min: { x: 3, y: -4 }, max: { x: 5, y: 0 } })).toEqual([]);
    expect(itemsTouchingRect(doc, { min: { x: 3, y: -4 }, max: { x: 5, y: 0 } })).toEqual([id]);
    expect(itemsTouchingRect(doc, { min: { x: 20, y: -4 }, max: { x: 25, y: 0 } })).toEqual([]);
    expect(docBounds(doc)?.min.y).toBe(-3);
    expect(docBounds(addText(emptyDoc(), { x: 2, y: 1 }, "x").doc)?.min).toEqual({ x: 2, y: 1 });
  });
});

describe("store actions", () => {
  it("places a text with the text tool, selects it and goes back to selecting", () => {
    store().startText();
    expect(store().tool).toEqual({ kind: "text" });
    store().placeText({ x: 3, y: 1 });
    expect(store().doc.texts).toEqual([{ id: "t1", position: { x: 3, y: 1 }, content: NEW_TEXT }]);
    expect(store().selection).toEqual(["t1"]);
    expect(store().tool).toEqual({ kind: "select" });
    // Without the text tool, a click places nothing.
    store().placeText({ x: 0, y: 0 });
    expect(store().doc.texts).toHaveLength(1);
  });

  it("makes one undo step of a whole content edit", () => {
    store().startText();
    store().placeText({ x: 0, y: 0 });
    store().sealHistory();
    store().setTextContent("t1", "S");
    store().setTextContent("t1", "So");
    store().setTextContent("t1", "Sortie");
    store().undo();
    expect(store().doc.texts[0]?.content).toBe(NEW_TEXT);
    store().undo();
    expect(store().doc.texts).toEqual([]);
  });

  it("selects, copies, pastes and duplicates texts", () => {
    store().startText();
    store().placeText({ x: 0, y: 0 });
    store().selectAll();
    expect(store().selection).toEqual(["t1"]);

    store().copy();
    // The copy follows the mouse (#166), centred on it, until a click drops it.
    store().paste();
    expect(store().tool.kind).toBe("paste");
    const anchor = clipAnchor(store().clipboard!);
    store().pasteAt({ x: 10, y: 5 });
    expect(store().doc.texts[1]?.position).toEqual({ x: 10 - anchor.x, y: 5 - anchor.y });
    expect(store().selection).toEqual(["t2"]);

    store().duplicate();
    store().pasteAt({ x: 20, y: 5 });
    expect(store().doc.texts).toHaveLength(3);
    store().deleteSelection();
    expect(store().doc.texts.map((t) => t.id)).toEqual(["t1", "t2"]);
  });

  it("Escape leaves the text tool", () => {
    store().startText();
    store().cancel();
    expect(store().tool).toEqual({ kind: "select" });
  });
});

describe("file format", () => {
  it("saves and opens texts, line breaks included", () => {
    const { doc } = docWithText();
    expect(parseDoc(serializeDoc(doc))).toEqual(doc);
  });

  it("opens a file saved before the free texts", () => {
    const old: Partial<ReturnType<typeof fixtureDoc>> = fixtureDoc("divider_op");
    delete old.texts;
    const file = JSON.stringify({ format: "psice-schematic", version: 1, doc: old });
    expect(parseDoc(file).texts).toEqual([]);
  });

  it.each([
    ["not a list", "x", /textes invalides/],
    ["no content", [{ id: "t1", position: { x: 0, y: 0 } }], /texte invalide/],
    ["off the grid", [{ id: "t1", position: { x: 0.5, y: 0 }, content: "" }], /position/],
    ["too long", [{ id: "t1", position: { x: 0, y: 0 }, content: "x".repeat(2001) }], /trop long/],
    ["same id as a component", [{ id: "c1", position: { x: 0, y: 0 }, content: "" }], /double/],
  ])("rejects texts %s", (_, texts, detail) => {
    const doc = { ...fixtureDoc("divider_op"), texts };
    const file = JSON.stringify({ format: "psice-schematic", version: 1, doc });
    expect(() => parseDoc(file)).toThrow(FileFormatError);
    expect(() => parseDoc(file)).toThrow(detail);
  });
});

describe("style of a free text (#375)", () => {
  it("is plain by default, and a style field set back to its default is left out", () => {
    const { doc, id } = docWithText();
    expect(textStyle(doc.texts[0]!)).toEqual({
      size: "normal",
      bold: false,
      italic: false,
      align: "left",
      color: "default",
      frame: false,
      rotation: 0,
    });
    const styled = setTextStyle(doc, id, { size: "title", bold: true, color: "red" });
    expect(styled.texts[0]).toMatchObject({ size: "title", bold: true, color: "red" });
    expect(textStyle(styled.texts[0]!).italic).toBe(false);
    // Back to the defaults: the fields leave the text, as in a file never styled.
    const plain = setTextStyle(styled, id, { size: "normal", bold: false, color: "default" });
    expect(plain.texts).toEqual(doc.texts);
  });

  it("changes nothing, and gives the same document, when nothing is different", () => {
    const { doc, id } = docWithText();
    expect(setTextStyle(doc, id, { size: "normal", bold: false })).toBe(doc);
    expect(setTextStyle(doc, "t9", { bold: true })).toBe(doc);
  });

  it("makes the box of a text grow with its size and with bold", () => {
    const { doc, id } = docWithText();
    const width = (d: typeof doc) => {
      const b = textBounds(d.texts[0]!);
      return [b.max.x - b.min.x, b.max.y - b.min.y];
    };
    const [w0, h0] = width(doc) as [number, number];
    const [wSmall, hSmall] = width(setTextStyle(doc, id, { size: "small" })) as [number, number];
    const [wTitle, hTitle] = width(setTextStyle(doc, id, { size: "title" })) as [number, number];
    expect(wSmall).toBeLessThan(w0);
    expect(hSmall).toBeLessThan(h0);
    expect(wTitle).toBeGreaterThan(w0);
    expect(hTitle).toBeGreaterThan(h0);
    const [wBold] = width(setTextStyle(doc, id, { bold: true })) as [number, number];
    expect(wBold).toBeGreaterThan(w0);
  });

  it("is one step to undo and redo per change, through the store", () => {
    const { doc, id } = docWithText();
    useEditorStore.getState().openDocument(doc);
    store().setTextStyle(id, { bold: true });
    store().setTextStyle(id, { color: "blue" });
    expect(store().doc.texts[0]).toMatchObject({ bold: true, color: "blue" });
    store().undo();
    expect(store().doc.texts[0]).toMatchObject({ bold: true });
    expect(store().doc.texts[0]?.color).toBeUndefined();
    store().undo();
    expect(store().doc.texts[0]?.bold).toBeUndefined();
    store().redo();
    expect(store().doc.texts[0]).toMatchObject({ bold: true });
  });

  it("is saved with the file, and an old file opens with the defaults", () => {
    const { doc, id } = docWithText();
    const styled = setTextStyle(doc, id, {
      size: "large",
      italic: true,
      align: "center",
      frame: true,
    });
    expect(parseDoc(serializeDoc(styled))).toEqual(styled);
    // A plain text writes none of the style fields.
    expect(Object.keys(JSON.parse(serializeDoc(doc)).doc.texts[0]).sort()).toEqual([
      "content",
      "id",
      "position",
    ]);
    const file = JSON.parse(serializeDoc(doc));
    expect(parseDoc(JSON.stringify(file)).texts[0]).toEqual(doc.texts[0]);
  });

  it("keeps the rotation of a file, and ignores a value it does not know", () => {
    const { doc } = docWithText();
    const file = JSON.parse(serializeDoc(doc));
    file.doc.texts[0] = {
      ...file.doc.texts[0],
      rotation: 90,
      size: "huge",
      color: "pink",
      bold: "yes",
      align: "center",
    };
    const text = parseDoc(JSON.stringify(file)).texts[0]!;
    expect(text.rotation).toBe(90);
    expect(text.align).toBe("center");
    expect(text.size).toBeUndefined();
    expect(text.color).toBeUndefined();
    expect(text.bold).toBeUndefined();
  });

  it("is kept when the text is copied and pasted", () => {
    const { doc, id } = docWithText();
    const styled = setTextStyle(doc, id, { bold: true, color: "green" });
    const clip = copyItems(styled, new Set([id]));
    const pasted = pasteClip(styled, clip, { x: 3, y: 3 });
    const copy = pasted.doc.texts.find((t) => t.id !== id)!;
    expect(copy).toMatchObject({ bold: true, color: "green" });
  });
});

describe("turned free text (#375)", () => {
  it("goes up from its corner when turned by 90°, with the same area", () => {
    const { doc, id } = docWithText();
    const flat = textBounds(doc.texts[0]!);
    const turned = textBounds(setTextStyle(doc, id, { rotation: 90 }).texts[0]!);
    const w = flat.max.x - flat.min.x;
    const h = flat.max.y - flat.min.y;
    // The corner stays where it is: the text's width now runs up, its height to the right.
    expect(turned.max).toEqual({ x: flat.min.x + h, y: flat.min.y });
    expect(turned.min).toEqual({ x: flat.min.x, y: flat.min.y - w });
  });

  it("keeps a whole-grid position when the selection it belongs to is turned", () => {
    const { doc, id } = docWithText();
    const turned = setTextStyle(doc, id, { rotation: 90, size: "large" });
    let clip = copyItems(turned, new Set([id]));
    for (let i = 0; i < 4; i++) {
      clip = turnClip(clip, { x: 0, y: 0 }, "rotate");
      const p = clip.texts[0]!.position;
      expect(Number.isInteger(p.x) && Number.isInteger(p.y)).toBe(true);
    }
  });

  it("is saved and opened with its rotation", () => {
    const { doc, id } = docWithText();
    const turned = setTextStyle(doc, id, { rotation: 90, bold: true });
    expect(parseDoc(serializeDoc(turned))).toEqual(turned);
    expect(setTextStyle(turned, id, { rotation: 0 }).texts[0]?.rotation).toBeUndefined();
  });
});
