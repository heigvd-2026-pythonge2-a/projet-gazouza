// Getting an unsaved schematic back after a crash (#274).
//
// While the schematic has unsaved changes, a copy of it (the content of a .psice file, and
// the name of its file if any) is kept in the localStorage of the window, a moment after each
// change. It goes once the schematic is saved, replaced by another one or the window closes
// normally: a copy found at startup means the app did not close properly, and the user is asked
// whether to restore it (RecoveryPrompt.tsx). A copy that cannot be read is not removed either: the
// user is told, and may save it in a file (#766).
//
// Each secondary window of the desktop app (#589) keeps its copy under its own key, named after
// the random id the launcher gives it. That id is never reused, so the primary window picks up the
// copies left by secondary windows when the app starts (#602).

import { t } from "../i18n";
import {
  FileFormatError,
  isUnsaved,
  parseDoc,
  serializeDoc,
  useEditorStore,
  type EditorDoc,
} from "../store";
import { currentFileName } from "./fileActions";

/** localStorage key of the copy; the version in the stored value tells its shape. */
export const RECOVERY_KEY = "psice.recovery";

/**
 * Returns the localStorage recovery key for the current window (#589): secondary windows carry a
 * `?window=<id>` query parameter so their autosave does not collide with the primary window.
 */
export function getRecoveryKey(): string {
  const windowId = new URLSearchParams(window.location.search).get("window");
  return windowId ? `${RECOVERY_KEY}.${windowId}` : RECOVERY_KEY;
}

/**
 * Delay between the last change and the copy: one copy for a burst of changes (typing a value,
 * arrow keys held down), never one per mouse move (a drag changes the schematic once, at the end).
 */
export const RECOVERY_DELAY_MS = 1000;

const FORMAT = "psice-recovery";
const VERSION = 1;

/** What is stored. */
interface StoredCopy {
  format: typeof FORMAT;
  version: typeof VERSION;
  /** Name of the schematic's file, null if it was never saved. */
  fileName: string | null;
  /** When the copy was written (ISO 8601). */
  savedAt: string;
  /** The schematic, as in a .psice file. */
  content: string;
}

interface CopyInfo {
  /** localStorage key the copy was read from. */
  key: string;
  fileName: string | null;
  savedAt: Date | null;
}

/** A copy found at startup that can be restored. */
export interface RecoveredCopy extends CopyInfo {
  doc: EditorDoc;
}

/** A copy found at startup that Psice cannot open (#766). */
export interface UnreadableCopy extends CopyInfo {
  doc: null;
  /** The schematic as in a .psice file, or all that was stored if even that cannot be found. */
  content: string;
  /** Why it cannot be opened, shown to the user. */
  reason: string;
}

export type FoundCopy = RecoveredCopy | UnreadableCopy;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Removes the copy, if any. */
export function clearRecovery() {
  try {
    storage()?.removeItem(getRecoveryKey());
  } catch {
    // Storage blocked: there is no copy to remove either.
  }
}

/** The stored value as a copy, or null if it is not one that this version of Psice writes. */
function parseStored(text: string): (Partial<StoredCopy> & Pick<StoredCopy, "content">) | null {
  try {
    const stored = JSON.parse(text) as Partial<StoredCopy> | null;
    if (stored?.format !== FORMAT || stored.version !== VERSION) return null;
    return typeof stored.content === "string" ? { ...stored, content: stored.content } : null;
  } catch {
    return null;
  }
}

/** Reads the copy stored under `key`, null if there is none. It is never removed here (#766). */
function readCopy(key: string): FoundCopy | null {
  let text: string | null;
  try {
    text = storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
  // An empty value holds no work: nothing to offer.
  if (!text) return null;
  const stored = parseStored(text);
  if (!stored) {
    const reason = t("editor.recovery.unknownFormat");
    return { key, doc: null, fileName: null, savedAt: null, content: text, reason };
  }
  const savedAt = typeof stored.savedAt === "string" ? new Date(stored.savedAt) : null;
  const info: CopyInfo = {
    key,
    fileName: typeof stored.fileName === "string" ? stored.fileName : null,
    savedAt: savedAt && !Number.isNaN(savedAt.getTime()) ? savedAt : null,
  };
  try {
    return { ...info, doc: parseDoc(stored.content) };
  } catch (error: unknown) {
    const reason =
      error instanceof FileFormatError ? error.detail : t("editor.recovery.unknownFormat");
    return { ...info, doc: null, content: stored.content, reason };
  }
}

/**
 * The copy left by a session of this window that did not close properly, or null. One that cannot
 * be read (an older format, broken JSON, a component the library does not know) comes without its
 * `doc`. Needs the component library (read by `parseDoc`).
 */
export function readRecovery(): FoundCopy | null {
  return readCopy(getRecoveryKey());
}

/** True if this page was reloaded rather than opened (the other windows may still be open). */
function isReload(): boolean {
  try {
    const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    return entry?.type === "reload";
  } catch {
    return false;
  }
}

/** Keys of the copies left by secondary windows (`psice.recovery.<id>`). */
function secondaryKeys(): string[] {
  const store = storage();
  if (!store) return [];
  const keys: string[] = [];
  try {
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(`${RECOVERY_KEY}.`)) keys.push(key);
    }
  } catch {
    return [];
  }
  return keys;
}

/**
 * All the copies to offer at startup: this window's copy first, then, in the primary window of a
 * fresh start, the copies left by secondary windows (#602), the most recent first. A fresh start
 * of the primary window means no secondary window is open (the launcher opens them later), so
 * every one of their copies was left by a crash. Not on a reload: secondary windows may be open.
 *
 * None once this window keeps its own copy: the schematic panel failed and is shown again (« Retry »
 * of its error message). The schematic is still there, and its copy may be older: restoring it
 * would lose the last changes (#766).
 */
export function readRecoveries(): FoundCopy[] {
  if (copying) return [];
  const own = readRecovery();
  const copies = own ? [own] : [];
  if (getRecoveryKey() !== RECOVERY_KEY || isReload()) return copies;
  const others = secondaryKeys()
    .map(readCopy)
    .filter((copy) => copy !== null)
    .sort((a, b) => (b.savedAt?.getTime() ?? 0) - (a.savedAt?.getTime() ?? 0));
  return [...copies, ...others];
}

/**
 * Removes a copy found at startup (ignored, saved in a file, or restored into another window's
 * copy).
 */
export function discardCopy(copy: FoundCopy) {
  try {
    storage()?.removeItem(copy.key);
  } catch {
    // Storage blocked: there is no copy to remove either.
  }
}

/**
 * The user answers later: the copy stays for the next start. This window's one moves to another key,
 * read as the copy of a secondary window, since the copies of the new work take its place. False
 * when it cannot be written (storage full or blocked): the copy is still where it was.
 */
export function postponeCopy(copy: FoundCopy): boolean {
  if (copy.key !== getRecoveryKey()) return true;
  try {
    const store = storage();
    const text = store?.getItem(copy.key);
    if (!store || !text) return false;
    store.setItem(`${RECOVERY_KEY}.later-${Date.now()}`, text);
    store.removeItem(copy.key);
    return true;
  } catch {
    return false;
  }
}

/** Keeps the copy in step with the schematic now: written if it has unsaved changes, else gone. */
function syncRecovery() {
  const state = useEditorStore.getState();
  if (!isUnsaved(state)) {
    clearRecovery();
    return;
  }
  const copy: StoredCopy = {
    format: FORMAT,
    version: VERSION,
    fileName: currentFileName(),
    savedAt: new Date().toISOString(),
    content: serializeDoc(state.doc),
  };
  try {
    storage()?.setItem(getRecoveryKey(), JSON.stringify(copy));
  } catch {
    // Storage full or blocked: no copy, the app works as before.
  }
}

/** Stops the copies started by `startRecovery`, if they run. */
let stopRecovery: (() => void) | null = null;

/**
 * Copies were started, and the window has not closed normally since: the copies found at startup
 * are answered (see `readRecoveries`, `keepRecoveryCopy`).
 */
let copying = false;

/**
 * Starts keeping the copy, until the returned function is called. Once the user has answered
 * about a copy found at startup, not before: that copy must not be replaced meanwhile.
 */
export function startRecovery(): () => void {
  stopRecovery?.();
  copying = true;
  let timer: number | undefined;
  const schedule = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(syncRecovery, RECOVERY_DELAY_MS);
  };
  const unsubscribe = useEditorStore.subscribe((s, prev) => {
    if (s.doc === prev.doc && s.savedDoc === prev.savedDoc) return;
    // Saved, opened, new: the copy goes at once. Changed: copied once the changes pause.
    if (isUnsaved(s)) {
      schedule();
    } else {
      window.clearTimeout(timer);
      clearRecovery();
    }
  });
  // A normal close: nothing to recover next time.
  const onPageHide = () => endRecovery();
  window.addEventListener("pagehide", onPageHide);
  syncRecovery();

  const stop = () => {
    window.clearTimeout(timer);
    unsubscribe();
    window.removeEventListener("pagehide", onPageHide);
    if (stopRecovery === stop) stopRecovery = null;
  };
  stopRecovery = stop;
  return stop;
}

/**
 * The window closes normally (pagehide, or the close dialog let it go, CloseDialog.tsx): stop the
 * copies and remove the last one, so the next start does not offer it. A copy found at startup and
 * not answered yet is kept: the next start asks again (#766).
 */
export function endRecovery() {
  stopRecovery?.();
  if (copying) clearRecovery();
  copying = false;
}

/**
 * The interface crashed (#505): writes the copy now, with the last changes the delay had not
 * copied yet, and stops the copies, so that neither reloading nor closing the window removes it.
 * The next start offers it. Does nothing before the copies start (a copy found at startup and
 * not answered yet is kept as it is) or after a normal close.
 */
export function keepRecoveryCopy() {
  if (!copying) return;
  stopRecovery?.();
  syncRecovery();
}
