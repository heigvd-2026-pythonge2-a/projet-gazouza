// At startup, offers to restore the schematic left unsaved by a crash (#274, see recovery.ts), or to
// save its copy in a file when Psice cannot open it (#766).

import { useEffect, useState } from "react";

import { useNumberLocale, useT } from "../i18n";
import { useModalDialog } from "../layout";
import { useEditorStore } from "../store";
import { adoptFileName, saveUnreadableCopy } from "./fileActions";
import {
  discardCopy,
  getRecoveryKey,
  postponeCopy,
  readRecoveries,
  startRecovery,
  type RecoveredCopy,
  type UnreadableCopy,
} from "./recovery";
import { COLORS, UI } from "./theme";

const BUTTON = {
  padding: "5px 12px",
  border: `1px solid ${UI.inputBorder}`,
  borderRadius: 5,
  background: UI.surface,
  color: COLORS.text,
  font: "inherit",
  fontSize: 12,
  cursor: "pointer",
} as const;

const MAIN_BUTTON = {
  ...BUTTON,
  border: `1px solid ${COLORS.selected}`,
  background: COLORS.selected,
  color: UI.onAccent,
  fontWeight: 600,
} as const;

/**
 * Asks whether to restore the copies found at startup, one after the other, then keeps the copy of
 * the schematic up to date while the editor is shown. Restored, the schematic is marked as
 * modified. Once one is restored, the others (left by secondary windows, #602) are kept for the
 * next start: restoring them now would replace it. A copy that cannot be opened is only removed
 * once it is saved in a file, or if the user says so. « Plus tard », or Escape, keeps them all for
 * the next start.
 */
export function RecoveryPrompt() {
  const t = useT();
  const numLocale = useNumberLocale();
  // Read once: the library is loaded (the editor shows after it), so the copies can be parsed.
  const [queue, setQueue] = useState(readRecoveries);
  const found = queue[0] ?? null;
  /** The file dialog is open, or the file being written. */
  const [saving, setSaving] = useState(false);

  // The copies start once the question is answered, so the copy found is not replaced meanwhile.
  useEffect(() => (found ? undefined : startRecovery()), [found]);

  const later = () => {
    // Could not be put aside: the question stays, rather than losing the copy to the new work.
    if (found && postponeCopy(found)) setQueue([]);
  };
  // Another copy is another question: its main button takes the focus again.
  const dialog = useModalDialog(found?.key ?? null, later, saving);

  if (!found) return null;

  const restore = (copy: RecoveredCopy) => {
    // Never saved as it is: marked as modified (#274).
    useEditorStore.getState().openDocument(copy.doc, true);
    adoptFileName(copy.fileName);
    // Another window's copy: from now on, it is this window's copy (written by startRecovery).
    if (copy.key !== getRecoveryKey()) discardCopy(copy);
    setQueue([]);
  };
  const discard = () => {
    discardCopy(found);
    setQueue((q) => q.slice(1));
  };
  const save = async (copy: UnreadableCopy) => {
    setSaving(true);
    const saved = await saveUnreadableCopy(copy.content);
    setSaving(false);
    // Dialog closed, or file not written: the copy stays, and so does the question.
    if (saved) discard();
  };
  const others = queue.length - 1;
  const file = found.fileName ? t("editor.recovery.filePart", { name: found.fileName }) : "";
  const when = found.savedAt
    ? t("editor.recovery.when", {
        date: found.savedAt.toLocaleDateString(numLocale),
        time: found.savedAt.toLocaleTimeString(numLocale, { hour: "2-digit", minute: "2-digit" }),
      })
    : "";

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 50,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(0, 0, 0, 0.3)",
      }}
    >
      <div
        key={found.key}
        ref={dialog}
        role="alertdialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby="psice-recovery-title"
        aria-describedby="psice-recovery-message"
        style={{
          width: 420,
          maxWidth: "calc(100vw - 32px)",
          padding: "16px 18px",
          background: UI.surface,
          border: `1px solid ${UI.border}`,
          borderRadius: 8,
          boxShadow: `0 8px 24px ${UI.shadow}`,
          fontSize: 13,
          color: COLORS.text,
        }}
      >
        <h2 id="psice-recovery-title" style={{ margin: "0 0 8px", fontSize: 14, fontWeight: 600 }}>
          {t(found.doc ? "editor.recovery.title" : "editor.recovery.unreadableTitle")}
        </h2>
        <p id="psice-recovery-message" style={{ margin: "0 0 16px" }}>
          {found.doc
            ? t("editor.recovery.message", { file, when })
            : t("editor.recovery.unreadableMessage", { file, when, reason: found.reason })}
          {found.doc && others > 0 && <> {t("editor.recovery.others", { count: others })}</>}
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" style={BUTTON} disabled={saving} onClick={discard}>
            {t(found.doc ? "editor.recovery.ignore" : "editor.recovery.deleteCopy")}
          </button>
          <button type="button" style={BUTTON} disabled={saving} onClick={later}>
            {t("editor.recovery.later")}
          </button>
          <button
            type="button"
            style={MAIN_BUTTON}
            data-autofocus
            disabled={saving}
            onClick={() => (found.doc ? restore(found) : void save(found))}
          >
            {t(found.doc ? "editor.recovery.restore" : "editor.recovery.saveCopy")}
          </button>
        </div>
      </div>
    </div>
  );
}
