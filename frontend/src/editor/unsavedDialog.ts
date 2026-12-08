// The question asked before unsaved changes are dropped (#238, #332): by New, Open (which also
// imports LTspice schematics), Examples, a dropped file, and the desktop window about to close. CloseDialog.tsx
// shows it and answers it: cancel, go on without saving, or save then go on. When no CloseDialog
// is mounted, the browser's own confirmation asks instead.

import { create } from "zustand";

import { t } from "../i18n";
import { isUnsaved, useEditorStore } from "../store";

/** What is about to drop the schematic. */
export type UnsavedAction = "close" | "new" | "open" | "example";

/** The texts of the dialog for one action. */
export interface UnsavedQuestion {
  title: string;
  /** Main button: saves, then does the action once the file is written. */
  save: string;
  /** Does the action without saving. */
  discard: string;
}

/** Returns the translated dialog texts for `action`. */
export function unsavedQuestion(action: UnsavedAction): UnsavedQuestion {
  return {
    title: t(`editor.unsaved.${action}.title`),
    save: t(`editor.unsaved.${action}.save`),
    discard: t(`editor.unsaved.${action}.discard`),
  };
}

/** The question shown, and how to answer whoever asked it. */
interface PendingQuestion {
  action: UnsavedAction;
  promise: Promise<boolean>;
  resolve: (goOn: boolean) => void;
}

/** The question waiting for the user, if any (read by CloseDialog.tsx). */
export const useUnsavedDialog = create<{ pending: PendingQuestion | null }>()(() => ({
  pending: null,
}));

/** How many dialogs can show the question now (CloseDialog.tsx, mounted with the editor). */
let dialogs = 0;

/**
 * Records that a dialog shows the question from now on; the function returned undoes it. Without
 * one (the schematic panel crashed and shows its error instead), the question is asked with the
 * browser's own confirmation, so New and Open still work.
 */
export function registerUnsavedDialog(): () => void {
  dialogs++;
  let registered = true;
  return () => {
    if (registered) dialogs--;
    registered = false;
  };
}

/**
 * Asks what to do with unsaved changes before `action`. Resolves to true when the action may go
 * on: nothing unsaved, the "discard" button, or the schematic was saved. False: cancelled. A
 * second question while one is shown gets the same answer.
 */
export function askBeforeDroppingChanges(action: UnsavedAction): Promise<boolean> {
  if (!isUnsaved(useEditorStore.getState())) return Promise.resolve(true);
  if (dialogs === 0) return Promise.resolve(window.confirm(t("editor.unsaved.native")));
  const shown = useUnsavedDialog.getState().pending;
  if (shown) return shown.promise;
  let resolve: (goOn: boolean) => void = () => {};
  const promise = new Promise<boolean>((r) => (resolve = r));
  useUnsavedDialog.setState({ pending: { action, promise, resolve } });
  return promise;
}

/** Answers the question shown (true: the action goes on) and hides it. */
export function answerUnsavedQuestion(goOn: boolean) {
  const shown = useUnsavedDialog.getState().pending;
  if (!shown) return;
  useUnsavedDialog.setState({ pending: null });
  shown.resolve(goOn);
}
