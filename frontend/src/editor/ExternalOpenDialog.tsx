// Asks whether a file launched from the OS should open in this window or a new window (#589),
// and installs `window.psicePromptExternalOpen` for the single-instance desktop launcher.

import { useEffect } from "react";
import { createPortal } from "react-dom";

import { useT } from "../i18n";
import { clearExternalOpen, promptExternalOpen, useExternalOpenDialog } from "./externalOpen";
import { openLaunchedFile } from "./fileActions";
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
 * Prompts the user when the single-instance launcher forwards an external `.psice` file, and
 * registers `window.psicePromptExternalOpen` while the editor is mounted.
 */
export function ExternalOpenDialog() {
  const pending = useExternalOpenDialog((s) => s.pending);
  const open = pending !== null;
  const t = useT();

  useEffect(() => {
    window.psicePromptExternalOpen = promptExternalOpen;
    return () => {
      delete window.psicePromptExternalOpen;
      clearExternalOpen();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // Keep the editor's shortcuts off while the dialog is shown.
      e.stopPropagation();
      if (e.key === "Escape") clearExternalOpen();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  if (!pending) return null;

  const openInNewWindowFn = window.pywebview?.api?.open_file_in_new_window;
  const canOpenInNewWindow = typeof openInNewWindowFn === "function";

  const openHere = () => {
    const { name, text } = pending;
    clearExternalOpen();
    void openLaunchedFile(name, text);
  };

  const openInNewWindow = () => {
    if (typeof openInNewWindowFn === "function") {
      void Promise.resolve(openInNewWindowFn(pending.path)).catch(() => {});
    }
    clearExternalOpen();
  };

  return createPortal(
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 50,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(0, 0, 0, 0.3)",
        fontFamily: '"Segoe UI", system-ui, sans-serif',
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="psice-external-open-title"
        aria-describedby="psice-external-open-message"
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
        <h2
          id="psice-external-open-title"
          style={{ margin: "0 0 8px", fontSize: 14, fontWeight: 600 }}
        >
          {t("editor.externalOpen.title")}
        </h2>
        <p id="psice-external-open-message" style={{ margin: "0 0 16px" }}>
          {t("editor.externalOpen.body", { file: pending.name })}
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" style={BUTTON} onClick={clearExternalOpen}>
            {t("editor.externalOpen.cancel")}
          </button>
          {canOpenInNewWindow && (
            <button type="button" style={BUTTON} onClick={openInNewWindow}>
              {t("editor.externalOpen.newWindow")}
            </button>
          )}
          <button type="button" style={MAIN_BUTTON} autoFocus onClick={openHere}>
            {t("editor.externalOpen.openHere")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
