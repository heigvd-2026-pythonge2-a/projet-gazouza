// Free texts on the schematic (#123): document operations, store actions, file format.

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  TEXT_MAX_LENGTH,
  TEXT_SIZES,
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
  setTextMeasure,
  setTextStyle,
  textBounds,
  turnClip,
  textStyle,
  mirrorTexts,
  rotateTexts,
  textAlignAsShown,
  textFontSize,
  textLayout,
  textSizeOf,
  type EditorDoc,
  type TextRotation,
  type TextSizeName,
} from "./document";
import { clipAnchor, defaultText, useEditorStore } from "./editorStore";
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
    expect(store().doc.texts).toEqual([
      { id: "t1", position: { x: 3, y: 1 }, content: defaultText() },
    ]);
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
    expect(store().doc.texts[0]?.content).toBe(defaultText());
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
      vertical: "up",
      mirror: false,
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
      mirror: true,
      size: "huge",
      color: "pink",
      bold: "yes",
      align: "center",
    };
    const text = parseDoc(JSON.stringify(file)).texts[0]!;
    expect(text.rotation).toBe(90);
    expect(text.mirror).toBe(true);
    expect(text.align).toBe("center");
    // A rotation a text does not take is dropped: the text opens flat.
    file.doc.texts[0] = { ...file.doc.texts[0], rotation: 45 };
    expect(parseDoc(JSON.stringify(file)).texts[0]!.rotation).toBeUndefined();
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

describe("text turned and flipped like a component (#517)", () => {
  const ids = new Set(["t1"]);
  const text = (doc: EditorDoc) => doc.texts.find((t) => t.id === "t1")!;

  it("goes back to the same text after four quarter turns, or two flips", () => {
    const { doc } = docWithText();
    let cw = doc;
    let ccw = doc;
    for (let i = 0; i < 4; i++) {
      cw = rotateTexts(cw, ids, "cw");
      ccw = rotateTexts(ccw, ids, "ccw");
    }
    expect(cw.texts).toEqual(doc.texts);
    expect(ccw.texts).toEqual(doc.texts);
    expect(mirrorTexts(mirrorTexts(doc, ids), ids).texts).toEqual(doc.texts);
    // Nothing to turn: the same document.
    expect(rotateTexts(doc, new Set(["c1"]))).toBe(doc);
    expect(mirrorTexts(doc, new Set(["c1"]))).toBe(doc);
  });

  it("turns clockwise with R, as a component does", () => {
    const { doc } = docWithText();
    // Clockwise is -90: 270 counter-clockwise, the way rotations of texts are counted.
    expect(text(rotateTexts(doc, ids, "cw")).rotation).toBe(270);
    expect(text(rotateTexts(doc, ids, "ccw")).rotation).toBe(90);
  });

  it("keeps its corner and turns its box round it, never upside down", () => {
    const { doc } = docWithText();
    const flat = textLayout(text(doc));
    const { width: w, height: h } = flat;
    const { x, y } = text(doc).position;
    const at = (rotation: 0 | 90 | 180 | 270, mirror = false) =>
      textLayout({ ...text(doc), rotation, mirror });
    expect(flat.box).toEqual({ min: { x, y }, max: { x: x + w, y: y + h } });
    expect(at(90).box).toEqual({ min: { x, y: y - w }, max: { x: x + h, y } });
    expect(at(180).box).toEqual({ min: { x: x - w, y: y - h }, max: { x, y } });
    expect(at(270).box).toEqual({ min: { x: x - h, y }, max: { x, y: y + w } });
    expect(at(0, true).box).toEqual({ min: { x: x - w, y }, max: { x, y: y + h } });
    // Lines along the box at 0 and 180, across it at 90 and 270: never upside down.
    expect([0, 90, 180, 270].map((r) => at(r as 0).vertical)).toEqual([false, true, false, true]);
  });

  it("keeps its lines against its corner: the alignment is reversed when they face it", () => {
    const { doc } = docWithText();
    const at = (rotation: 0 | 90 | 180 | 270, mirror = false) =>
      textLayout({ ...text(doc), rotation, mirror }).align;
    expect([at(0), at(90), at(180), at(270)]).toEqual(["left", "left", "right", "right"]);
    expect([at(0, true), at(90, true), at(180, true), at(270, true)]).toEqual([
      "right",
      "right",
      "left",
      "left",
    ]);
    expect(textLayout({ ...text(doc), align: "center", mirror: true }).align).toBe("center");
    // The panel shows and sets what is seen.
    const flipped = text(mirrorTexts(doc, ids));
    expect(textAlignAsShown(flipped, "left")).toBe("right");
    expect(textAlignAsShown(text(doc), "left")).toBe("left");
  });

  it("opens an old vertical text (rotation 90) exactly as before", () => {
    const { doc } = docWithText();
    const old = { ...text(doc), rotation: 90 as const };
    const { width: w, height: h } = textLayout(old);
    const { x, y } = old.position;
    // As drawn before #517: going up from its corner, its lines read upwards, left-aligned.
    expect(textLayout(old)).toMatchObject({
      box: { min: { x, y: y - w }, max: { x: x + h, y } },
      vertical: true,
      align: "left",
    });
  });

  it("turns and flips with R, Maj+R and M, alone or with components, one undo step each", () => {
    const { doc } = docWithText();
    useEditorStore.setState({ doc });
    store().select(["t1"]);
    store().rotate();
    expect(text(store().doc).rotation).toBe(270);
    // Maj+R: a quarter turn the other way, not 45 degrees.
    store().rotate(45);
    expect(text(store().doc).rotation).toBeUndefined();
    expect(store().notice).toBeNull();
    store().mirror();
    expect(text(store().doc).mirror).toBe(true);
    store().undo();
    expect(text(store().doc).mirror).toBeUndefined();

    // With the resistor: both turn in one step.
    store().select(["c1", "t1"]);
    store().rotate();
    expect(store().doc.components[0]!.rotation).toBe(90);
    expect(text(store().doc).rotation).toBe(270);
    store().mirror();
    expect(store().doc.components[0]!.mirror).toBe(true);
    expect(text(store().doc).mirror).toBe(true);
    store().undo();
    store().undo();
    expect(store().doc.components[0]!.rotation).toBe(0);
    expect(text(store().doc).rotation).toBeUndefined();
  });
});

describe("reading direction and free size (#591)", () => {
  const ids = new Set(["t1"]);
  const text = (doc: EditorDoc) => doc.texts.find((t) => t.id === "t1")!;
  const QUARTERS: TextRotation[] = [0, 90, 180, 270];

  it("reads a vertical text upwards or downwards, in the same box, never upside down", () => {
    const { doc } = docWithText();
    for (const mirror of [false, true]) {
      const at = (rotation: TextRotation, vertical?: "up" | "down") =>
        textLayout({ ...text(doc), rotation, mirror, vertical });
      expect(QUARTERS.map((r) => at(r).angle)).toEqual([0, -90, 0, -90]);
      expect(QUARTERS.map((r) => at(r, "down").angle)).toEqual([0, 90, 0, 90]);
      for (const r of QUARTERS) expect(at(r, "down").box).toEqual(at(r).box);
      // Horizontal, the direction changes nothing at all.
      for (const r of [0, 180] as const) expect(at(r, "down")).toEqual(at(r));
    }
  });

  it("keeps the lines against the corner of the text, read in either direction", () => {
    const { doc } = docWithText();
    const at = (rotation: TextRotation, mirror = false) =>
      textLayout({ ...text(doc), rotation, mirror, vertical: "down" }).align;
    // At 270 the block goes down from its corner, as the lines read; at 90 it goes up from it.
    expect(QUARTERS.map((r) => at(r))).toEqual(["left", "right", "right", "left"]);
    expect(QUARTERS.map((r) => at(r, true))).toEqual(["right", "left", "left", "right"]);
    const down = { ...text(doc), rotation: 90 as const, vertical: "down" as const };
    expect(textAlignAsShown(down, "left")).toBe("right");
    expect(textAlignAsShown(down, "center")).toBe("center");
  });

  it("keeps the direction and the size when the text is turned, flipped, copied and pasted", () => {
    const { doc, id } = docWithText();
    const styled = setTextStyle(doc, id, { rotation: 90, vertical: "down", size: 2.5 });
    const kept = { vertical: "down", size: 2.5 };
    let turned = styled;
    for (let i = 0; i < 4; i++) {
      turned = rotateTexts(turned, ids);
      expect(text(turned)).toMatchObject(kept);
    }
    expect(turned.texts).toEqual(styled.texts);
    expect(text(mirrorTexts(styled, ids))).toMatchObject(kept);
    const clip = turnClip(copyItems(styled, ids), { x: 0, y: 0 }, "mirror");
    expect(clip.texts[0]).toMatchObject(kept);
    expect(pasteClip(styled, clip, { x: 1, y: 1 }).doc.texts[1]).toMatchObject(kept);
  });

  it("takes any height between the limits, and the name of a named size", () => {
    for (const [name, height] of Object.entries(TEXT_SIZES)) {
      expect(textSizeOf(height)).toBe(name);
      expect(textFontSize(name as TextSizeName)).toBe(height);
    }
    expect(textSizeOf(0.3)).toBe(0.3);
    expect(textSizeOf(5)).toBe(5);
    expect(textFontSize(2.5)).toBe(2.5);
    for (const height of [0.29, 5.01, 0, -1, NaN, Infinity]) expect(textSizeOf(height)).toBeNull();
  });

  it("scales the box with the height", () => {
    const { doc } = docWithText();
    const at = (size: number) => textLayout({ ...text(doc), size });
    expect(at(1.4).width).toBeCloseTo(2 * at(0.7).width);
    expect(at(1.4).height).toBeCloseTo(2 * at(0.7).height);
    const title = textLayout({ ...text(doc), size: "title" });
    expect(textLayout({ ...text(doc), size: TEXT_SIZES.title })).toEqual(title);
  });

  it("is saved and opened as it is, and ignores a value it cannot use", () => {
    const { doc, id } = docWithText();
    const styled = setTextStyle(doc, id, { rotation: 270, vertical: "down", size: 0.7 });
    expect(parseDoc(serializeDoc(styled))).toEqual(styled);
    const opened = (fields: object) => {
      const file = JSON.parse(serializeDoc(doc));
      Object.assign(file.doc.texts[0], fields);
      return parseDoc(JSON.stringify(file)).texts[0]!;
    };
    for (const size of [0, 0.29, 5.01, -1, 99, "1.1", true, null]) {
      expect(opened({ size }).size, String(size)).toBeUndefined();
    }
    expect(opened({ vertical: "up" })).toEqual(doc.texts[0]);
    expect(opened({ vertical: "sideways" })).toEqual(doc.texts[0]);
  });

  it("merges the heights typed in a row into one undo step", () => {
    const { doc, id } = docWithText();
    store().openDocument(doc);
    store().setTextStyle(id, { bold: true });
    store().setTextStyle(id, { size: 1 }, { merge: true });
    store().setTextStyle(id, { size: 1.5 }, { merge: true });
    expect(text(store().doc).size).toBe(1.5);
    store().undo();
    expect(text(store().doc)).toEqual({ ...text(doc), bold: true });
  });
});

describe("box measured with the real font (#536)", () => {
  afterEach(() => setTextMeasure(null));

  const at = (content: string, style: Partial<EditorDoc["texts"][number]> = {}) =>
    textLayout({ id: "t1", position: { x: 0, y: 0 }, content, ...style });

  it("takes the widest measured line, at the size, weight and slant of the text", () => {
    const asked: unknown[] = [];
    setTextMeasure((line, size, bold, italic) => {
      asked.push([line, size, bold, italic]);
      return line.length * 0.1;
    });
    // A narrow measured text gets a narrow box, much less than the estimate.
    expect(at("il fait\nici").width).toBeCloseTo(0.7);
    expect(asked).toEqual([
      ["il fait", 0.7, false, false],
      ["ici", 0.7, false, false],
    ]);
    asked.length = 0;
    at("ab", { size: "title", bold: true, italic: true });
    expect(asked).toEqual([["ab", 1.3, true, true]]);
  });

  it("keeps the width of one letter for an empty text or a too narrow line", () => {
    setTextMeasure(() => 0.01);
    const oneLetter = textLayout({ id: "t1", position: { x: 0, y: 0 }, content: "" }).width;
    expect(at("i").width).toBe(oneLetter);
    expect(at("\n").width).toBe(oneLetter);
  });

  it("estimates the lines it cannot measure, and again once the measure is removed", () => {
    const estimated = at("abcd").width;
    setTextMeasure(() => undefined);
    expect(at("abcd").width).toBe(estimated);
    setTextMeasure(() => 0.5);
    expect(at("abcd").width).toBe(0.5);
    setTextMeasure(null);
    expect(at("abcd").width).toBe(estimated);
  });

  it("is used by the selection rectangle and the view to fit", () => {
    setTextMeasure((line) => line.length * 0.1);
    const box = textBounds({ id: "t1", position: { x: 2, y: 1 }, content: "abcdefghij" });
    expect(box.max.x).toBeCloseTo(3);
  });

  it("uses the active locale for newly placed text", () => {
    expect(defaultText()).toBe("Texte");
  });
});
