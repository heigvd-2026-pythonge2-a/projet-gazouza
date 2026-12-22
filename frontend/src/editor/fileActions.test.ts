import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import rcAnalysis from "../../../shared/fixtures/rc_tran/analysis.json";
import rcSchematic from "../../../shared/fixtures/rc_tran/schematic.json";
import { autoImportedLabels } from "../store/labelDirections";
import { fixtureDoc, fixtureLibrary } from "../store/testFixtures";
import { pwlDoc, pwlPoints } from "../test/longPwl";

// fileActions remembers the current file in its module: each test loads it (and the store it
// uses) afresh.
async function load() {
  vi.resetModules();
  const actions = await import("./fileActions");
  const dialog = await import("./unsavedDialog");
  // As in the app, where CloseDialog shows the question (it is not rendered here).
  dialog.registerUnsavedDialog();
  const store = await import("../store");
  store.setLibrary(fixtureLibrary()); // the fresh store has an empty library
  return {
    ...actions,
    ...dialog,
    ...store,
    state: () => store.useEditorStore.getState(),
    /** The question about unsaved changes shown to the user, if any. */
    question: () => {
      const pending = dialog.useUnsavedDialog.getState().pending;
      return pending ? dialog.unsavedQuestion(pending.action) : null;
    },
  };
}

/** A file handle of the File System Access API that keeps what is written to it. */
function fakeHandle(name: string, content = "") {
  const handle = {
    name,
    written: [] as string[],
    getFile: async () => new File([content], name),
    createWritable: async () => ({
      write: async (text: string) => void handle.written.push(text),
      close: async () => {},
    }),
  };
  return handle;
}

function stubPickers(save: ReturnType<typeof fakeHandle>, open?: ReturnType<typeof fakeHandle>) {
  const showSaveFilePicker = vi.fn(async () => save);
  const showOpenFilePicker = vi.fn(async () => (open ? [open] : []));
  vi.stubGlobal("showSaveFilePicker", showSaveFilePicker);
  vi.stubGlobal("showOpenFilePicker", showOpenFilePicker);
  return { showSaveFilePicker, showOpenFilePicker };
}

const abort = () => new DOMException("The user aborted a request.", "AbortError");

let alert: ReturnType<typeof vi.fn>;
beforeEach(() => {
  alert = vi.fn();
  vi.stubGlobal("alert", alert);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("saving with the system file dialogs", () => {
  it("asks where the first time, then writes to the same file", async () => {
    const f = await load();
    const handle = fakeHandle("circuit.psice");
    const { showSaveFilePicker } = stubPickers(handle);
    f.state().dropComponent("resistor", { x: 0, y: 0 });

    f.saveFile();
    await vi.waitFor(() => expect(f.isUnsaved(f.state())).toBe(false));
    expect(showSaveFilePicker).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedName: f.DEFAULT_FILE_NAME }),
    );
    expect(f.parseDoc(handle.written[0]!)).toEqual(f.state().doc);

    f.state().dropComponent("capacitor", { x: 4, y: 0 });
    f.saveFile();
    await vi.waitFor(() => expect(handle.written).toHaveLength(2));
    expect(showSaveFilePicker).toHaveBeenCalledOnce();
    expect(f.parseDoc(handle.written[1]!).components).toHaveLength(2);
  });

  it("saves again without changes, and asks where if the file cannot be written (#94)", async () => {
    const f = await load();
    const first = fakeHandle("circuit.psice");
    const { showSaveFilePicker } = stubPickers(first);
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    f.saveFile();
    await vi.waitFor(() => expect(f.isUnsaved(f.state())).toBe(false));

    // Nothing changed: written again all the same.
    f.saveFile();
    await vi.waitFor(() => expect(first.written).toHaveLength(2));

    // The file was deleted: writing to it fails, the dialog asks for another one.
    first.createWritable = async () => {
      throw new DOMException("gone", "NotFoundError");
    };
    const second = fakeHandle("nouveau.psice");
    showSaveFilePicker.mockResolvedValue(second);
    f.saveFile();
    await vi.waitFor(() => expect(second.written).toHaveLength(1));
    expect(showSaveFilePicker).toHaveBeenCalledTimes(2);
    expect(alert).not.toHaveBeenCalled();
  });

  it("saves as another file", async () => {
    const f = await load();
    const first = fakeHandle("a.psice");
    const { showSaveFilePicker } = stubPickers(first);
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    f.saveFile();
    await vi.waitFor(() => expect(first.written).toHaveLength(1));
    const second = fakeHandle("b.psice");
    showSaveFilePicker.mockResolvedValue(second);
    f.saveFileAs();
    await vi.waitFor(() => expect(second.written).toHaveLength(1));
    expect(first.written).toHaveLength(1);
  });

  it("exports the schematic as a PNG image", async () => {
    const f = await load();
    const views = await import("./viewCommands");
    const image = new Blob(["png"], { type: "image/png" });
    const exportImage = vi.fn(async () => image);
    views.registerViewCommands({ zoomIn() {}, zoomOut() {}, fit() {}, show() {}, exportImage });
    const handle = fakeHandle(f.IMAGE_FILE_NAMES.png);
    const written: unknown[] = [];
    handle.createWritable = async () => ({
      write: async (data: unknown) => void written.push(data),
      close: async () => {},
    });
    const { showSaveFilePicker } = stubPickers(handle);

    await f.exportImage();
    expect(alert).toHaveBeenCalledWith(expect.stringMatching(/vide/));
    expect(exportImage).not.toHaveBeenCalled();

    f.state().dropComponent("resistor", { x: 0, y: 0 });
    await f.exportImage();
    expect(exportImage).toHaveBeenLastCalledWith({ transparent: false });
    expect(showSaveFilePicker).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedName: "schema.png" }),
    );
    expect(written).toEqual([image]);

    await f.exportImage({ transparent: true });
    expect(exportImage).toHaveBeenLastCalledWith({ transparent: true });

    // SVG: its own name and file type.
    await f.exportImage({ transparent: false, format: "svg" });
    expect(exportImage).toHaveBeenLastCalledWith({ transparent: false, format: "svg" });
    expect(showSaveFilePicker).toHaveBeenLastCalledWith({
      suggestedName: "schema.svg",
      types: [{ description: "Image SVG", accept: { "image/svg+xml": [".svg"] } }],
    });
  });

  it("remembers the image format, PNG by default", async () => {
    const f = await load();
    window.localStorage.removeItem(f.EXPORT_FORMAT_KEY);
    expect(f.exportFormat()).toBe("png");
    f.setExportFormat("svg");
    expect(f.exportFormat()).toBe("svg");
    f.setExportFormat("png");
    expect(f.exportFormat()).toBe("png");
  });

  it("remembers the transparent background choice, white by default", async () => {
    const f = await load();
    window.localStorage.removeItem(f.TRANSPARENT_EXPORT_KEY);
    expect(f.exportTransparent()).toBe(false);
    f.setExportTransparent(true);
    expect(f.exportTransparent()).toBe(true);
    f.setExportTransparent(false);
    expect(f.exportTransparent()).toBe(false);
  });

  it("keeps the changes unsaved when the dialog is closed", async () => {
    const f = await load();
    const { showSaveFilePicker } = stubPickers(fakeHandle("x"));
    showSaveFilePicker.mockRejectedValue(abort());
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    f.saveFile();
    await vi.waitFor(() => expect(showSaveFilePicker).toHaveBeenCalled());
    await Promise.resolve();
    expect(f.isUnsaved(f.state())).toBe(true);
    expect(alert).not.toHaveBeenCalled();
  });

  it("tells whether the schematic was saved (#238)", async () => {
    const f = await load();
    const handle = fakeHandle("circuit.psice");
    const { showSaveFilePicker } = stubPickers(handle);
    f.state().dropComponent("resistor", { x: 0, y: 0 });

    // Dialog closed: not saved.
    showSaveFilePicker.mockRejectedValueOnce(abort());
    expect(await f.saveFile()).toBe(false);
    expect(f.isUnsaved(f.state())).toBe(true);

    // First save asks where, the next one writes to the same file.
    expect(await f.saveFile()).toBe(true);
    expect(f.isUnsaved(f.state())).toBe(false);
    expect(await f.saveFile()).toBe(true);
    expect(showSaveFilePicker).toHaveBeenCalledTimes(2);

    // The file cannot be written any more, nor the one picked instead: not saved, user told.
    handle.createWritable = async () => {
      throw new DOMException("read-only", "NoModificationAllowedError");
    };
    f.state().dropComponent("capacitor", { x: 4, y: 0 });
    expect(await f.saveFile()).toBe(false);
    expect(alert).toHaveBeenCalledOnce();
    expect(f.isUnsaved(f.state())).toBe(true);
  });

  it("waits for the save in progress instead of saving twice", async () => {
    const f = await load();
    const handle = fakeHandle("circuit.psice");
    const { showSaveFilePicker } = stubPickers(handle);
    let pick: (h: typeof handle) => void = () => {};
    showSaveFilePicker.mockImplementationOnce(() => new Promise((r) => (pick = r)));
    f.state().dropComponent("resistor", { x: 0, y: 0 });

    const first = f.saveFile();
    const second = f.saveFile();
    pick(handle);
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(showSaveFilePicker).toHaveBeenCalledOnce();
    expect(handle.written).toHaveLength(1);
  });

  it("saves a rescue copy in a new file, without marking the document saved", async () => {
    const f = await load();
    const handle = fakeHandle("schema-recupere.psice");
    const { showSaveFilePicker } = stubPickers(handle);
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    f.saveRescueCopy();
    await vi.waitFor(() => expect(handle.written).toHaveLength(1));
    expect(showSaveFilePicker).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedName: "schema-recupere.psice" }),
    );
    expect(f.isUnsaved(f.state())).toBe(true);
  });
});

describe("a schematic Psice could not open again (#766)", () => {
  it("saves and opens a PWL source of 900 points", async () => {
    const f = await load();
    const handle = fakeHandle("pwl.psice");
    stubPickers(handle);
    const doc = pwlDoc(pwlPoints(900));
    f.state().openDocument(doc, true);
    expect(await f.saveFile()).toBe(true);
    f.state().newDocument();

    await f.openDroppedFile(new File([handle.written[0]!], "pwl.psice"));
    expect(alert).not.toHaveBeenCalled();
    expect(f.state().doc).toEqual(doc);
  });

  it("is not saved, and the user is told what to fix", async () => {
    const f = await load();
    const handle = fakeHandle("circuit.psice");
    const { showSaveFilePicker } = stubPickers(handle);
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    expect(await f.saveFile()).toBe(true);

    const id = f.state().doc.components[0]!.id;
    f.state().setParam(id, "resistance", "1".repeat(f.MAX_PARAM_LENGTH + 1));
    expect(await f.saveFile()).toBe(false);
    expect(alert).toHaveBeenCalledExactlyOnceWith(
      "Schéma non enregistré : Psice ne pourrait pas le rouvrir (R1 : paramètre resistance trop long). Corrige ce point, puis enregistre de nouveau.",
    );
    // The file keeps its readable content, and the changes are still unsaved.
    expect(handle.written).toHaveLength(1);
    expect(showSaveFilePicker).toHaveBeenCalledOnce();
    expect(f.isUnsaved(f.state())).toBe(true);

    f.state().setParam(id, "resistance", "1k");
    expect(await f.saveFile()).toBe(true);
    expect(handle.written).toHaveLength(2);
  });
});

describe("opening with the system file dialogs", () => {
  it("opens a schematic file", async () => {
    const f = await load();
    const doc = fixtureDoc("divider_op");
    stubPickers(fakeHandle("x"), fakeHandle("diviseur.psice", f.serializeDoc(doc)));
    f.openFile();
    await vi.waitFor(() => expect(f.state().doc).toEqual(doc));
    expect(f.isUnsaved(f.state())).toBe(false);
  });

  it("tells why a file cannot be opened, and keeps the current schematic", async () => {
    const f = await load();
    stubPickers(fakeHandle("x"), fakeHandle("autre.json", '{"format": "other"}'));
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    f.state().markSaved(f.state().doc);
    f.openFile();
    await vi.waitFor(() => expect(alert).toHaveBeenCalled());
    expect(alert.mock.calls[0]![0]).toMatch(/pas un schéma Psice valide \(format inconnu\)/);
    expect(f.state().doc.components).toHaveLength(1);
  });

  it("picks the file first, then asks about unsaved changes, and keeps them on Annuler (#332)", async () => {
    const f = await load();
    const file = fakeHandle("pont.psice.json", f.serializeDoc(fixtureDoc("divider_op")));
    const { showOpenFilePicker } = stubPickers(fakeHandle("x"), file);
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    const before = f.state().doc;

    f.openFile();
    expect(showOpenFilePicker).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(f.question()).toMatchObject({ title: "Ouvrir un schéma" }));
    f.answerUnsavedQuestion(false);
    await Promise.resolve();
    expect(f.state().doc).toBe(before);
  });

  it("opens a file saved before as .psice.json, and proposes .psice to save it elsewhere", async () => {
    const f = await load();
    const old = fakeHandle("pont.psice.json", f.serializeDoc(fixtureDoc("divider_op")));
    const { showOpenFilePicker, showSaveFilePicker } = stubPickers(fakeHandle("pont.psice"), old);
    f.openFile();
    await vi.waitFor(() => expect(f.currentFileName()).toBe("pont.psice.json"));
    // Both formats are offered together, then each one alone (#590).
    expect(showOpenFilePicker).toHaveBeenCalledWith({
      types: [
        {
          description: "Tous les schémas",
          accept: { "application/octet-stream": [".psice", ".json", ".asc"] },
        },
        { description: "Schéma Psice", accept: { "application/json": [".psice", ".json"] } },
        { description: "Schéma LTspice", accept: { "application/octet-stream": [".asc"] } },
      ],
    });

    // Save writes back to the old file; Save as proposes the new extension.
    await f.saveFile();
    expect(old.written).toHaveLength(1);
    await f.saveFileAs();
    expect(showSaveFilePicker).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedName: "pont.psice" }),
    );
  });

  it("does not ask about a file it cannot open", async () => {
    const f = await load();
    stubPickers(fakeHandle("x"), fakeHandle("y.psice", "{}"));
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    f.openFile();
    await vi.waitFor(() => expect(alert).toHaveBeenCalled());
    expect(f.question()).toBeNull();
  });
});

describe("without the file dialogs (other browsers)", () => {
  it("downloads the file on save", async () => {
    const f = await load();
    // jsdom has no object URLs: add them for this test only.
    URL.createObjectURL = vi.fn(() => "blob:psice");
    URL.revokeObjectURL = vi.fn();
    onTestFinished(() => {
      delete (URL as { createObjectURL?: unknown }).createObjectURL;
      delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    f.state().dropComponent("resistor", { x: 0, y: 0 });

    const saved = f.saveFile();
    expect(click).toHaveBeenCalledOnce();
    expect(await saved).toBe(true);
    const link = click.mock.contexts[0] as HTMLAnchorElement;
    expect(link.download).toBe(f.DEFAULT_FILE_NAME);
    expect(f.isUnsaved(f.state())).toBe(false);
  });
});

describe("names of the schematic files (#414)", () => {
  it("gives the .psice extension, also to the files saved before as .psice.json", async () => {
    const f = await load();
    expect(f.schematicFileName("pont.psice.json")).toBe("pont.psice");
    expect(f.schematicFileName("pont.PSICE.JSON")).toBe("pont.psice");
    expect(f.schematicFileName("pont.json")).toBe("pont.psice");
    expect(f.schematicFileName("pont.psice")).toBe("pont.psice");
    expect(f.schematicFileName("pont")).toBe("pont.psice");
    expect(f.schematicFileName(".psice.json")).toBe("schema.psice");
  });

  it("knows a schematic by its extension, old or new", async () => {
    const f = await load();
    expect(f.droppedFileKind("pont.psice")).toBe("schematic");
    expect(f.droppedFileKind("Pont.PSICE")).toBe("schematic");
    expect(f.droppedFileKind("pont.psice.json")).toBe("schematic");
    expect(f.droppedFileKind("pont.asc")).toBe("ltspice");
    expect(f.droppedFileKind("pont.psice.txt")).toBe("other");
  });
});

describe("opening a file given to the desktop launcher (#414)", () => {
  it("opens it, and the first save asks where with its name", async () => {
    const f = await load();
    await f.openLaunchedFile("pont.psice", f.serializeDoc(fixtureDoc("divider_op")));
    expect(f.state().doc).toEqual(fixtureDoc("divider_op"));
    expect(f.isUnsaved(f.state())).toBe(false);
    expect(f.currentFileName()).toBe("pont.psice");

    const target = fakeHandle("pont.psice");
    const { showSaveFilePicker } = stubPickers(target);
    expect(await f.saveFile()).toBe(true);
    expect(showSaveFilePicker).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedName: "pont.psice" }),
    );
    expect(target.written).toHaveLength(1);
  });

  it("asks before dropping unsaved changes", async () => {
    const f = await load();
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    const before = f.state().doc;
    const opening = f.openLaunchedFile("pont.psice", f.serializeDoc(fixtureDoc("divider_op")));
    await vi.waitFor(() => expect(f.question()).toMatchObject({ title: "Ouvrir un schéma" }));
    f.answerUnsavedQuestion(false);
    await opening;
    expect(f.state().doc).toBe(before);
  });

  it("tells why a broken file cannot be opened", async () => {
    const f = await load();
    await f.openLaunchedFile("cassé.psice", "not json");
    expect(alert).toHaveBeenCalledOnce();
    expect(f.currentFileName()).toBeNull();
  });
});

describe("opening a dropped file (#277)", () => {
  it("opens a schematic, and saves back to its file when the drop gave its handle", async () => {
    const f = await load();
    const handle = fakeHandle("pont.psice.json");
    const file = new File([f.serializeDoc(fixtureDoc("divider_op"))], "pont.psice.json");
    await f.openDroppedFile(file, handle as unknown as FileSystemFileHandle);
    expect(f.state().doc.components.length).toBeGreaterThan(0);
    expect(f.isUnsaved(f.state())).toBe(false);
    const { showSaveFilePicker } = stubPickers(fakeHandle("other"));
    await f.saveFile();
    expect(handle.written).toHaveLength(1);
    expect(showSaveFilePicker).not.toHaveBeenCalled();
  });

  it("asks before dropping unsaved changes", async () => {
    const f = await load();
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    const before = f.state().doc;
    const content = f.serializeDoc(fixtureDoc("divider_op"));
    const opening = f.openDroppedFile(new File([content], "x.psice.json"));
    await vi.waitFor(() => expect(f.question()).toMatchObject({ title: "Ouvrir un schéma" }));
    f.answerUnsavedQuestion(false);
    await opening;
    expect(f.state().doc).toBe(before);
  });

  it("imports an LTspice schematic (#225)", async () => {
    const f = await load();
    const fetch = stubImport({ schematic: rcSchematic, analysis: rcAnalysis });
    await f.openDroppedFile(new File(["Version 4"], "filtre.ASC"));
    expect(fetch).toHaveBeenCalledWith("/api/import/asc", expect.anything());
    expect(f.state().doc.components).toHaveLength(rcSchematic.components.length);
  });

  it("refuses any other file, with a message", async () => {
    const f = await load();
    const before = f.state().doc;
    await f.openDroppedFile(new File(["x"], "photo.png"));
    expect(alert).toHaveBeenLastCalledWith(
      expect.stringMatching(/« photo\.png » n'est pas un schéma/),
    );
    expect(f.state().doc).toBe(before);
  });

  it("tells why a broken schematic cannot be opened", async () => {
    const f = await load();
    await f.openDroppedFile(new File(["not json"], "cassé.json"));
    expect(alert).toHaveBeenCalledOnce();
  });
});

/** Answers POST /api/import/asc with `result`, and keeps the requests. */
function stubImport(result: unknown, status = 200) {
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
    async () =>
      new Response(JSON.stringify(result), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

/** The bytes of `text` in UTF-16 LE, with the byte order mark or not. */
function utf16le(text: string, bom: boolean): Uint8Array<ArrayBuffer> {
  const start = bom ? 2 : 0;
  const bytes = new Uint8Array(start + text.length * 2);
  if (bom) bytes.set([0xff, 0xfe]);
  for (let i = 0; i < text.length; i++) {
    bytes[start + i * 2] = text.charCodeAt(i) & 0xff;
    bytes[start + i * 2 + 1] = text.charCodeAt(i) >> 8;
  }
  return bytes;
}

describe("reading an LTspice file (#225)", () => {
  const text = "Version 4\nSYMBOL res 16 0 R0\nSYMATTR Value 4,7kΩ é\n";

  it("reads UTF-16 LE with or without its byte order mark, and UTF-8", async () => {
    const f = await load();
    expect(await f.decodeAsc(new Blob([utf16le(text, true)]))).toBe(text);
    expect(await f.decodeAsc(new Blob([utf16le(text, false)]))).toBe(text);
    expect(await f.decodeAsc(new Blob([text]))).toBe(text);
  });

  it("reads Windows-1252 text that is not UTF-8", async () => {
    const f = await load();
    // "µF é" in Windows-1252: not valid UTF-8.
    expect(await f.decodeAsc(new Blob([new Uint8Array([0xb5, 0x46, 0x20, 0xe9])]))).toBe("µF é");
  });
});

describe("importing an LTspice schematic (#225)", () => {
  it("opens it with Open as a new unsaved schematic, with its analysis (#590)", async () => {
    const f = await load();
    const fetch = stubImport({ schematic: rcSchematic, analysis: rcAnalysis, warnings: [] });
    stubPickers(fakeHandle("unused"), fakeHandle("filtre.asc", "Version 4\n"));

    f.openFile();
    await vi.waitFor(() => expect(f.state().doc.components.length).toBeGreaterThan(0));
    const body = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
    expect(body).toEqual({ text: "Version 4\n", title: "filtre" });
    // The labels imported without a direction are on Automatique (#471).
    expect(f.state().doc).toEqual(autoImportedLabels(fixtureDoc("rc_tran")));
    expect(f.isUnsaved(f.state())).toBe(true);
    expect(f.state().analysis).toMatchObject({ kind: "tran", stopTime: "5m" });
    expect(alert).not.toHaveBeenCalled();

    // Saving asks where: the .asc file is never written over.
    const target = fakeHandle("filtre.psice");
    const { showSaveFilePicker } = stubPickers(target);
    await f.saveFile();
    expect(showSaveFilePicker).toHaveBeenCalledOnce();
    expect(target.written).toHaveLength(1);
  });

  it("lists what was left out or adapted", async () => {
    const f = await load();
    stubImport({
      schematic: rcSchematic,
      warnings: [
        { code: "IMPORT_SKIPPED", message: "U1 (LT1001) ignoré : composant hors bibliothèque." },
      ],
    });
    await f.openDroppedFile(new File(["Version 4"], "ampli.asc"));
    expect(alert).toHaveBeenCalledWith(
      "Schéma LTspice importé, avec ces remarques :\n" +
        "• U1 (LT1001) ignoré : composant hors bibliothèque.",
    );
    expect(f.state().doc.components.length).toBeGreaterThan(0);
  });

  it("keeps the current schematic when nothing could be imported", async () => {
    const f = await load();
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    f.state().markSaved(f.state().doc);
    const before = f.state().doc;
    stubImport({
      schematic: null,
      errors: [{ code: "IMPORT_UNREADABLE", message: "Ce n'est pas un fichier LTspice." }],
    });
    await f.openDroppedFile(new File(["x"], "faux.asc"));
    expect(alert).toHaveBeenCalledWith(
      "Ce fichier LTspice n'a pas pu être importé :\n• Ce n'est pas un fichier LTspice.",
    );
    expect(f.state().doc).toBe(before);
  });

  it("tells when the backend fails", async () => {
    const f = await load();
    stubImport({ detail: "Erreur interne" }, 500);
    await f.openDroppedFile(new File(["x"], "faux.asc"));
    expect(alert).toHaveBeenCalledWith("Impossible d'importer ce fichier LTspice : Erreur interne");
  });

  it("asks before dropping unsaved changes, once the schematic is imported", async () => {
    const f = await load();
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    const before = f.state().doc;
    stubImport({ schematic: rcSchematic });
    const importing = f.openDroppedFile(new File(["x"], "filtre.asc"));
    await vi.waitFor(() =>
      expect(f.question()).toMatchObject({
        title: "Ouvrir un schéma",
        save: "Enregistrer et ouvrir",
        discard: "Ouvrir sans enregistrer",
      }),
    );
    f.answerUnsavedQuestion(false);
    await importing;
    expect(f.state().doc).toBe(before);
  });
});

describe("unsaved changes before New, Open and Examples (#332)", () => {
  it("never uses the native confirmation", async () => {
    const f = await load();
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    void f.newFile();
    void f.openExample("rc_tran");
    expect(confirm).not.toHaveBeenCalled();
    f.answerUnsavedQuestion(false);
  });

  it("goes on without asking when everything is saved", async () => {
    const f = await load();
    await f.newFile();
    expect(f.question()).toBeNull();
  });

  it("New: Créer sans enregistrer gives up the changes, Annuler keeps them", async () => {
    const f = await load();
    f.state().dropComponent("resistor", { x: 0, y: 0 });

    const cancelled = f.newFile();
    expect(f.question()).toEqual({
      title: "Nouveau schéma",
      save: "Enregistrer et créer",
      discard: "Créer sans enregistrer",
    });
    f.answerUnsavedQuestion(false);
    await cancelled;
    expect(f.state().doc.components).toHaveLength(1);

    const discarded = f.newFile();
    f.answerUnsavedQuestion(true);
    await discarded;
    expect(f.state().doc.components).toEqual([]);
  });

  it("Examples: opens the example once the question is answered", async () => {
    const f = await load();
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    const opening = f.openExample("rc_tran");
    expect(f.question()).toMatchObject({ title: "Ouvrir un exemple" });
    f.answerUnsavedQuestion(true);
    await opening;
    expect(f.state().doc).toEqual(fixtureDoc("rc_tran"));
  });

  it("a second question while one is shown gets the same answer", async () => {
    const f = await load();
    f.state().dropComponent("resistor", { x: 0, y: 0 });
    const first = f.askBeforeDroppingChanges("new");
    const second = f.askBeforeDroppingChanges("close");
    expect(f.question()).toMatchObject({ title: "Nouveau schéma" });
    f.answerUnsavedQuestion(true);
    expect(await first).toBe(true);
    expect(await second).toBe(true);
  });
});

describe("adding a model file (#416)", () => {
  const NJM4565 = { value: "NJM4565", label: "NJM4565 (JRC, double ampli-op)" };

  /** The library after the file is installed: NJM4565 in the « Modèle » list of opamp_real. */
  function libraryWithModel() {
    const library = fixtureLibrary();
    const model = library
      .find((c) => c.type === "opamp_real")
      ?.params?.find((p) => p.name === "model");
    model?.options?.push(NJM4565);
    return library;
  }

  /** Answers POST /api/models with `result` (or `status`), then GET /api/library. */
  function stubModels(result: unknown, status = 200) {
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) =>
      url === "/api/library"
        ? Response.json(libraryWithModel())
        : new Response(JSON.stringify(result), {
            status,
            headers: { "Content-Type": "application/json" },
          }),
    );
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  const modelOptions = (f: Awaited<ReturnType<typeof load>>) =>
    f
      .getDef("opamp_real")
      .params.find((p) => p.name === "model")
      ?.options.map((o) => o.value);

  it("installs the chosen file and shows its models in the « Modèle » list", async () => {
    const f = await load();
    const fetch = stubModels({ type: "opamp_real", models: ["NJM4565"], errors: [] });
    const { showOpenFilePicker } = stubPickers(
      fakeHandle("unused"),
      fakeHandle("njm4565.json", '{"type": "opamp_real"}'),
    );
    const revision = f.useLibraryRevision.getState().revision;

    f.addModelFile();
    await vi.waitFor(() => expect(alert).toHaveBeenCalled());
    expect(showOpenFilePicker).toHaveBeenCalledWith({
      types: [
        { description: "Fichier de modèles Psice", accept: { "application/json": [".json"] } },
      ],
    });
    expect(fetch.mock.calls[0]![0]).toBe("/api/models");
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toEqual({
      text: '{"type": "opamp_real"}',
      file_name: "njm4565.json",
    });
    expect(modelOptions(f)).toContain("NJM4565");
    expect(f.useLibraryRevision.getState().revision).toBe(revision + 1);
    expect(alert).toHaveBeenCalledWith(
      "Modèle ajouté à la liste « Modèle » de « Ampli-op réel » :\n• NJM4565",
    );
  });

  it("counts the models of a file that adds several", async () => {
    const f = await load();
    stubModels({ type: "npn", models: ["BC547B", "BC547C"], errors: [] });
    stubPickers(fakeHandle("unused"), fakeHandle("bc547.json", "{}"));
    f.addModelFile();
    await vi.waitFor(() =>
      expect(alert).toHaveBeenCalledWith(
        "2 modèles ajoutés à la liste « Modèle » de « Transistor NPN » :\n• BC547B\n• BC547C",
      ),
    );
  });

  it("says why a file is refused, and keeps the library", async () => {
    const f = await load();
    const message = "Ce fichier de modèles est refusé, rien n'a été ajouté : type inconnu.";
    const fetch = stubModels({ models: [], errors: [{ code: "MODEL_FILE_INVALID", message }] });
    stubPickers(fakeHandle("unused"), fakeHandle("faux.json", "{}"));
    f.addModelFile();
    await vi.waitFor(() => expect(alert).toHaveBeenCalledWith(message));
    expect(fetch).toHaveBeenCalledOnce(); // the library is not fetched again
    expect(modelOptions(f)).not.toContain("NJM4565");
  });

  it("tells when the backend fails", async () => {
    const f = await load();
    stubModels({ detail: "Erreur interne" }, 500);
    stubPickers(fakeHandle("unused"), fakeHandle("njm4565.json", "{}"));
    f.addModelFile();
    await vi.waitFor(() =>
      expect(alert).toHaveBeenCalledWith(
        "Impossible d'ajouter ce fichier de modèles : Erreur interne",
      ),
    );
  });

  it("tells when the library cannot be fetched again", async () => {
    const f = await load();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "/api/library"
          ? new Response("", { status: 500 })
          : Response.json({ type: "opamp_real", models: ["NJM4565"], errors: [] }),
      ),
    );
    stubPickers(fakeHandle("unused"), fakeHandle("njm4565.json", "{}"));
    f.addModelFile();
    await vi.waitFor(() =>
      expect(alert).toHaveBeenCalledWith(expect.stringContaining("au prochain démarrage")),
    );
  });

  it("does nothing when the dialog is closed", async () => {
    const f = await load();
    const fetch = stubModels({});
    vi.stubGlobal(
      "showOpenFilePicker",
      vi.fn(async () => {
        throw abort();
      }),
    );
    vi.stubGlobal("showSaveFilePicker", vi.fn());
    f.addModelFile();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetch).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });

  it("uses a file input in the other browsers", async () => {
    const f = await load();
    stubModels({ type: "opamp_real", models: ["NJM4565"], errors: [] });
    const input = document.createElement("input");
    const click = vi.spyOn(input, "click").mockImplementation(() => {});
    vi.spyOn(document, "createElement").mockReturnValue(input);
    f.addModelFile();
    expect(input.accept).toBe(".json,application/json");
    expect(click).toHaveBeenCalledOnce();
    Object.defineProperty(input, "files", { value: [new File(["{}"], "njm4565.json")] });
    input.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(modelOptions(f)).toContain("NJM4565"));
  });
});
