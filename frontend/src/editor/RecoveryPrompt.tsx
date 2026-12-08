// At startup, offers to restore the schematic left unsaved by a crash (#274, see recovery.ts).

import { useEffect, useState } from "react";

import { useNumberLocale, useT } from "../i18n";
import { useEditorStore } from "../store";
import { adoptFileName } from "./fileActions";
import { discardCopy, getRecoveryKey, readRecoveries, startRecovery } from "./recovery";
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
 * next start: restoring them now would replace it.
 */
export function RecoveryPrompt() {
  const t = useT();
  const numLocale = useNumberLocale();
  // Read once: the library is loaded (the editor shows after it), so the copies can be parsed.
  const [queue, setQueue] = useState(readRecoveries);
  const found = queue[0] ?? null;

  // The copies start once the question is answered, so the copy found is not replaced meanwhile.
  useEffect(() => (found ? undefined : startRecovery()), [found]);

  useEffect(() => {
    if (!found) return;
    // Keep the editor's shortcuts off while the question is shown. Tab, Enter and Space still
    // move between and press the buttons.
    const onKeyDown = (e: KeyboardEvent) => e.stopPropagation();
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [found]);

  if (!found) return null;

  const restore = () => {
    // Never saved as it is: marked as modified (#274).
    useEditorStore.getState().openDocument(found.doc, true);
    adoptFileName(found.fileName);
    // Another window's copy: from now on, it is this window's copy (written by startRecovery).
    if (found.key !== getRecoveryKey()) discardCopy(found);
    setQueue([]);
  };
  const ignore = () => {
    discardCopy(found);
    setQueue((q) => q.slice(1));
  };
  const others = queue.length - 1;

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
        role="alertdialog"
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
          {t("editor.recovery.title")}
        </h2>
        <p id="psice-recovery-message" style={{ margin: "0 0 16px" }}>
          {t("editor.recovery.message", {
            file: found.fileName ? t("editor.recovery.filePart", { name: found.fileName }) : "",
            when: found.savedAt
              ? t("editor.recovery.when", {
                  date: found.savedAt.toLocaleDateString(numLocale),
                  time: found.savedAt.toLocaleTimeString(numLocale, {
                    hour: "2-digit",
                    minute: "2-digit",
                  }),
                })
              : "",
          })}
          {others > 0 && <> {t("editor.recovery.others", { count: others })}</>}
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" style={BUTTON} onClick={ignore}>
            {t("editor.recovery.ignore")}
          </button>
          <button type="button" style={MAIN_BUTTON} autoFocus onClick={restore}>
            {t("editor.recovery.restore")}
          </button>
        </div>
      </div>
    </div>
  );
}
