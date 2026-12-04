import { COLORS, UI } from "../store";

/** A button in an error message (also used by `AppErrorBoundary`). */
export const ERROR_BUTTON = {
  padding: "4px 10px",
  border: `1px solid ${UI.inputBorder}`,
  borderRadius: 5,
  background: UI.surface,
  color: COLORS.text,
  font: "inherit",
  fontSize: 12,
  cursor: "pointer",
} as const;
