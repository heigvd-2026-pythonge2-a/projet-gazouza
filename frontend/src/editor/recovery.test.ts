import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { emptyDoc, isUnsaved, serializeDoc } from "../store";
import { fixtureDoc } from "../store/testFixtures";
import { dropComponent, editorState, resetEditorStore } from "../test/editorStore";
import { adoptFileName } from "./fileActions";
import {
  RECOVERY_DELAY_MS,
  RECOVERY_KEY,
  clearRecovery,
  discardCopy,
  endRecovery,
  getRecoveryKey,
  keepRecoveryCopy,
  readRecoveries,
  readRecovery,
  startRecovery,
} from "./recovery";

const stored = () => window.localStorage.getItem(RECOVERY_KEY);

/** A copy as `startRecovery` writes it. */
const copy = (content: string, fileName: string | null = "pont.psice.json") =>
  JSON.stringify({
    format: "psice-recovery",
    version: 1,
    fileName,
    savedAt: "2026-11-26T13:05:00.000Z",
    content,
  });

beforeEach(() => {
  resetEditorStore();
  clearRecovery();
  adoptFileName(null);
  vi.useFakeTimers();
});
afterEach(() => {
  endRecovery();
  vi.useRealTimers();
});

describe("startRecovery", () => {
  it("copies the schematic once the changes pause, not at every change", () => {
    startRecovery();
    dropComponent("resistor");
    vi.advanceTimersByTime(RECOVERY_DELAY_MS / 2);
    dropComponent("capacitor", { x: 4, y: 0 });
    vi.advanceTimersByTime(RECOVERY_DELAY_MS / 2);
    expect(stored()).toBeNull();
    vi.advanceTimersByTime(RECOVERY_DELAY_MS);
    expect(readRecovery()?.doc).toEqual(editorState().doc);
  });

  it("keeps the name of the schematic's file", () => {
    adoptFileName("filtre.psice.json");
    startRecovery();
    dropComponent("resistor");
    vi.runAllTimers();
    expect(readRecovery()?.fileName).toBe("filtre.psice.json");
  });

  it("removes the copy at once when the schematic is saved, opened or new", () => {
    startRecovery();
    dropComponent("resistor");
    vi.runAllTimers();
    expect(stored()).not.toBeNull();
    editorState().markSaved(editorState().doc);
    expect(stored()).toBeNull();

    dropComponent("capacitor", { x: 4, y: 0 });
    vi.runAllTimers();
    editorState().openDocument(fixtureDoc("divider_op"));
    expect(stored()).toBeNull();

    dropComponent("capacitor", { x: 8, y: 0 });
    vi.runAllTimers();
    editorState().newDocument();
    expect(stored()).toBeNull();
  });

  it("removes the copy when the window closes normally, and copies nothing after", () => {
    startRecovery();
    dropComponent("resistor");
    vi.runAllTimers();
    window.dispatchEvent(new Event("pagehide"));
    expect(stored()).toBeNull();
    dropComponent("capacitor", { x: 4, y: 0 });
    vi.runAllTimers();
    expect(stored()).toBeNull();
  });

  it("copies nothing once stopped", () => {
    const stop = startRecovery();
    stop();
    dropComponent("resistor");
    vi.runAllTimers();
    expect(stored()).toBeNull();
  });
});

describe("readRecovery", () => {
  it("gives the schematic back as it was, with its file and date", () => {
    const doc = fixtureDoc("divider_op");
    window.localStorage.setItem(RECOVERY_KEY, copy(serializeDoc(doc)));
    expect(readRecovery()).toEqual({
      key: RECOVERY_KEY,
      doc,
      fileName: "pont.psice.json",
      savedAt: new Date("2026-11-26T13:05:00.000Z"),
    });
  });

  it("ignores and removes a copy it cannot read", () => {
    const unknownPart = {
      ...emptyDoc(),
      components: [
        {
          id: "X1",
          type: "warp_drive",
          position: { x: 0, y: 0 },
          rotation: 0 as const,
          mirror: false,
          params: {},
        },
      ],
    };
    for (const bad of [
      "{not json",
      "null",
      JSON.stringify({ format: "psice-recovery", version: 99, content: "" }),
      copy(JSON.stringify({ format: "psice-schematic", version: 0 })),
      copy(serializeDoc(unknownPart)),
    ]) {
      window.localStorage.setItem(RECOVERY_KEY, bad);
      expect(readRecovery()).toBeNull();
      expect(stored()).toBeNull();
    }
  });

  it("finds nothing when there is no copy", () => {
    expect(readRecovery()).toBeNull();
  });
});

describe("restoring the copy", () => {
  it("opens the copy marked as modified, with nothing to undo", () => {
    const doc = fixtureDoc("divider_op");
    editorState().openDocument(doc, true);
    expect(editorState().doc).toEqual(doc);
    expect(isUnsaved(editorState())).toBe(true);
    expect(editorState().history.past).toHaveLength(0);
  });
});

describe("keepRecoveryCopy (#505)", () => {
  it("writes the last changes at once and keeps the copy through a reload", () => {
    const stop = startRecovery();
    dropComponent("resistor");
    // The interface crashes before the delay: the app unmounts (its effects stop the copies).
    stop();
    keepRecoveryCopy();
    expect(readRecovery()?.doc).toEqual(editorState().doc);
    window.dispatchEvent(new Event("pagehide"));
    expect(readRecovery()?.doc).toEqual(editorState().doc);
  });

  it("leaves alone a copy found at startup, before the copies start", () => {
    window.localStorage.setItem(RECOVERY_KEY, copy(serializeDoc(fixtureDoc("divider_op"))));
    keepRecoveryCopy();
    expect(readRecovery()?.doc).toEqual(fixtureDoc("divider_op"));
  });

  it("does nothing after a normal close", () => {
    startRecovery();
    dropComponent("resistor");
    endRecovery();
    keepRecoveryCopy();
    expect(stored()).toBeNull();
  });
});

describe("getRecoveryKey and secondary window isolation (#589)", () => {
  const initialLocation = window.location.pathname + window.location.search + window.location.hash;

  afterEach(() => {
    window.history.replaceState(null, "", initialLocation);
    window.localStorage.clear();
  });

  it("returns psice.recovery without ?window= and psice.recovery.<id> with ?window=<id>", () => {
    window.history.replaceState(null, "", "/");
    expect(getRecoveryKey()).toBe(RECOVERY_KEY);

    window.history.replaceState(null, "", "/?foo=bar");
    expect(getRecoveryKey()).toBe(RECOVERY_KEY);

    window.history.replaceState(null, "", "/?window=abc123");
    expect(getRecoveryKey()).toBe(`${RECOVERY_KEY}.abc123`);
  });

  it("does not overwrite or delete psice.recovery from a secondary window", () => {
    const primaryPayload = copy(serializeDoc(fixtureDoc("divider_op")), "primary.psice");
    window.localStorage.setItem(RECOVERY_KEY, primaryPayload);

    window.history.replaceState(null, "", "/?window=abc123");

    // syncRecovery writes under psice.recovery.abc123, leaving psice.recovery intact.
    startRecovery();
    dropComponent("resistor");
    vi.runAllTimers();

    expect(window.localStorage.getItem(`${RECOVERY_KEY}.abc123`)).not.toBeNull();
    expect(window.localStorage.getItem(RECOVERY_KEY)).toBe(primaryPayload);

    // readRecovery reads the secondary key, not psice.recovery.
    expect(readRecovery()?.doc).toEqual(editorState().doc);
    expect(readRecovery()?.fileName).not.toBe("primary.psice");

    // clearRecovery deletes only psice.recovery.abc123.
    clearRecovery();
    expect(window.localStorage.getItem(`${RECOVERY_KEY}.abc123`)).toBeNull();
    expect(readRecovery()).toBeNull();
    expect(window.localStorage.getItem(RECOVERY_KEY)).toBe(primaryPayload);

    // Corrupt secondary data removes only the secondary key, never psice.recovery.
    window.localStorage.setItem(`${RECOVERY_KEY}.abc123`, "{corrupt");
    expect(readRecovery()).toBeNull();
    expect(window.localStorage.getItem(`${RECOVERY_KEY}.abc123`)).toBeNull();
    expect(window.localStorage.getItem(RECOVERY_KEY)).toBe(primaryPayload);
  });
});

describe("readRecoveries: copies left by secondary windows (#602)", () => {
  const initialLocation = window.location.pathname + window.location.search + window.location.hash;
  const at = (doc: string, savedAt: string, fileName: string | null) =>
    JSON.stringify({ format: "psice-recovery", version: 1, fileName, savedAt, content: doc });

  afterEach(() => {
    window.history.replaceState(null, "", initialLocation);
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it("offers the primary copy first, then the secondary ones, most recent first", () => {
    window.history.replaceState(null, "", "/");
    const rc = serializeDoc(fixtureDoc("rc_tran"));
    window.localStorage.setItem(`${RECOVERY_KEY}.old`, at(rc, "2026-11-26T10:00:00.000Z", "a"));
    window.localStorage.setItem(`${RECOVERY_KEY}.new`, at(rc, "2026-11-26T12:00:00.000Z", "b"));
    window.localStorage.setItem(`${RECOVERY_KEY}.bad`, "{corrupt");
    window.localStorage.setItem(RECOVERY_KEY, copy(serializeDoc(fixtureDoc("divider_op"))));
    window.localStorage.setItem("psice.theme", "dark");

    const found = readRecoveries();
    expect(found.map((c) => c.key)).toEqual([
      RECOVERY_KEY,
      `${RECOVERY_KEY}.new`,
      `${RECOVERY_KEY}.old`,
    ]);
    expect(found[1]?.doc).toEqual(fixtureDoc("rc_tran"));
    expect(found[1]?.fileName).toBe("b");
    // An unreadable copy is removed, other keys are left alone.
    expect(window.localStorage.getItem(`${RECOVERY_KEY}.bad`)).toBeNull();
    expect(window.localStorage.getItem("psice.theme")).toBe("dark");

    discardCopy(found[2]!);
    expect(window.localStorage.getItem(`${RECOVERY_KEY}.old`)).toBeNull();
    expect(window.localStorage.getItem(`${RECOVERY_KEY}.new`)).not.toBeNull();
  });

  it("leaves the other windows' copies alone in a secondary window or on a reload", () => {
    const rc = serializeDoc(fixtureDoc("rc_tran"));
    window.localStorage.setItem(`${RECOVERY_KEY}.other`, at(rc, "2026-11-26T12:00:00.000Z", null));

    window.history.replaceState(null, "", "/?window=mine");
    expect(readRecoveries()).toEqual([]);

    window.history.replaceState(null, "", "/");
    // jsdom has no navigation entries: pretend the page was reloaded.
    Object.defineProperty(performance, "getEntriesByType", {
      configurable: true,
      value: () => [{ type: "reload" }],
    });
    try {
      expect(readRecoveries()).toEqual([]);
    } finally {
      delete (performance as { getEntriesByType?: unknown }).getEntriesByType;
    }
    expect(window.localStorage.getItem(`${RECOVERY_KEY}.other`)).not.toBeNull();
  });
});
