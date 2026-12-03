import { Component, type ErrorInfo, type ReactNode } from "react";

import { COLORS, UI } from "../store";
import { ERROR_BUTTON } from "./errorButton";

type Props = {
  /** Saves a copy of the user's work: the store is still in memory after the error. */
  onRescue: () => void;
  /** Called once the error is caught, e.g. to keep the crash recovery copy. */
  onError?: () => void;
  /** Starts the application again; reloads the page by default. */
  onReload?: () => void;
  children: ReactNode;
};

type State = { error: Error | null };

/**
 * The last safety net around the whole application (#505): an error thrown while rendering
 * outside the panels (the layout, a dialog, the library gate…) shows a message with a way to save
 * the schematic and to start again, instead of a blank window. The panels have their own
 * `PanelErrorBoundary`, which keeps the rest of the window working.
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Erreur dans l'application :", error, info.componentStack);
    this.props.onError?.();
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const { onRescue, onReload = () => window.location.reload() } = this.props;
    return (
      <div
        role="alert"
        style={{
          boxSizing: "border-box",
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          background: COLORS.background,
          color: COLORS.text,
        }}
      >
        <div
          style={{
            maxWidth: 480,
            padding: 16,
            borderRadius: 6,
            background: UI.errorBackground,
            color: UI.errorStrong,
          }}
        >
          <p style={{ margin: "0 0 6px", fontWeight: 600 }}>Une erreur empêche d'afficher Psice.</p>
          <p style={{ margin: "0 0 6px", color: UI.error }}>{error.message}</p>
          <p style={{ margin: "0 0 12px", fontSize: 13 }}>
            Le schéma en cours est encore en mémoire : enregistrez-en une copie avant de recharger.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            <button type="button" style={ERROR_BUTTON} onClick={onRescue}>
              Enregistrer une copie du schéma
            </button>
            <button type="button" style={ERROR_BUTTON} onClick={onReload}>
              Recharger
            </button>
          </div>
        </div>
      </div>
    );
  }
}
