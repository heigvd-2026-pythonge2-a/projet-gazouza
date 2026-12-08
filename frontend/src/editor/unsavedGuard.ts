// Warns before the window closes with unsaved changes (New and Open already ask, see
// fileActions.ts).
//
// In a browser, `beforeunload` shows the browser's own confirmation. The pywebview window does not
// always honour it, so the launcher can also ask `window.psiceHasUnsavedChanges()` from its
// `closing` event and show its own confirmation, or call `window.psiceRequestClose()` to show the
// editor's dialog, which can also save before closing (CloseDialog.tsx).

import { useEffect } from "react";

import { isUnsaved, useEditorStore } from "../store";

export interface FileAssociationStatus {
  supported: boolean;
  status: "this_copy" | "other_copy" | "none";
  registered_path: string | null;
  current_path: string | null;
  auto_register: boolean;
}

declare global {
  interface Window {
    /** True if the schematic has changes that were not saved (read by the desktop launcher). */
    psiceHasUnsavedChanges?: () => boolean;
    /**
     * Asks the user what to do with unsaved changes before the window closes (CloseDialog.tsx,
     * #238). Resolves to true when the window may close: nothing to save, "Fermer sans
     * enregistrer", or the schematic was saved. False: the user cancelled, or the save did not
     * happen. Called by the desktop launcher.
     */
    psiceRequestClose?: () => Promise<boolean>;
    /**
     * Opens the schematic file `name` whose content is `text` (#414), like a dropped file: asks
     * first if there are unsaved changes. Called by the desktop launcher with the file given on
     * its command line (double click on a `.psice` file). Resolves once the file is open, or
     * refused (the user was told why) or the user cancelled.
     */
    psiceOpenFile?: (name: string, text: string) => Promise<void>;
    /**
     * Prompts the user to choose between opening an external `.psice` file in the current window
     * or in a new window (ExternalOpenDialog.tsx, #589). Called by the single-instance launcher.
     */
    psicePromptExternalOpen?: (name: string, text: string, path: string) => void;
    /** Desktop launcher bridge exposed by pywebview. */
    pywebview?: {
      api?: {
        get_file_association_status?: () => Promise<FileAssociationStatus>;
        set_auto_associate_psice?: (enabled: boolean) => Promise<FileAssociationStatus>;
        register_file_association?: () => Promise<FileAssociationStatus & { ok?: boolean }>;
        unregister_file_association?: () => Promise<FileAssociationStatus & { ok?: boolean }>;
        open_file_in_new_window?: (path: string) => Promise<boolean>;
      };
    };
  }
}

const hasUnsavedChanges = () => isUnsaved(useEditorStore.getState());

/** Installs the warning while the editor is shown. */
export function useUnsavedChangesGuard() {
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!hasUnsavedChanges()) return;
      // Both are needed for the confirmation to show in every browser.
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.psiceHasUnsavedChanges = hasUnsavedChanges;
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      delete window.psiceHasUnsavedChanges;
    };
  }, []);
}
