import { Component, type ErrorInfo, type ReactNode } from "react";

import { useT } from "../i18n";
import { UI } from "../store";
import { ERROR_BUTTON } from "./errorButton";

type Props = {
  /** Panel name in the message, e.g. "le schéma". */
  panel: string;
  /** Saves a copy of the user's work; offered with the error so nothing is lost. */
  onRescue?: () => void;
  /** A one-line message, for a toolbar or a status bar (else it fills the panel). */
  compact?: boolean;
  children: ReactNode;
};

type State = { error: Error | null };

function PanelErrorView({
  error,
  panel,
  onRescue,
  compact,
  onRetry,
}: {
  error: Error;
  panel: string;
  onRescue?: () => void;
  compact: boolean;
  onRetry: () => void;
}) {
  const t = useT();
  const buttons = (
    <>
      <button type="button" style={ERROR_BUTTON} onClick={onRetry}>
        {t("layout.error.retry")}
      </button>
      {onRescue && (
        <button type="button" style={ERROR_BUTTON} onClick={onRescue}>
          {t("layout.error.rescue")}
        </button>
      )}
    </>
  );
  const box = {
    boxSizing: "border-box",
    background: UI.errorBackground,
    color: UI.errorStrong,
    fontSize: 12,
  } as const;
  if (compact) {
    // A toolbar or a status bar: one line, so the panels around keep their room.
    return (
      <div
        role="alert"
        title={error.message}
        style={{ ...box, display: "flex", alignItems: "center", gap: 8, padding: "2px 8px" }}
      >
        <span style={{ fontWeight: 600 }}>{t("layout.error.panel", { panel })}</span>
        {buttons}
      </div>
    );
  }
  return (
    <div
      role="alert"
      style={{ ...box, width: "100%", height: "100%", padding: 12, overflow: "auto" }}
    >
      <p style={{ margin: "0 0 4px", fontWeight: 600 }}>{t("layout.error.panel", { panel })}</p>
      <p style={{ margin: "0 0 10px", color: UI.error }}>{error.message}</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{buttons}</div>
    </div>
  );
}

/**
 * Catches an error thrown while rendering a panel: the panel shows a message instead of the whole
 * window going blank, and the other panels keep working.
 */
export class PanelErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`Erreur dans ${this.props.panel} :`, error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const { panel, onRescue, compact = false } = this.props;
    return (
      <PanelErrorView
        error={error}
        panel={panel}
        onRescue={onRescue}
        compact={compact}
        onRetry={() => this.setState({ error: null })}
      />
    );
  }
}
