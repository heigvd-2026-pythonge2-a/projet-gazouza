import type { CSSProperties } from "react";

import { COLORS, UI } from "../store";

export const PLOT_TABLE: CSSProperties = {
  width: "100%",
  tableLayout: "fixed",
  borderCollapse: "collapse",
  fontSize: 12,
  background: UI.panel,
  border: `1px solid ${UI.border}`,
  borderRadius: 6,
};

export const PLOT_TABLE_CELL: CSSProperties = {
  padding: "3px 8px",
  borderBottom: `1px solid ${UI.border}`,
  textAlign: "right",
  fontVariantNumeric: "tabular-nums",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};

export const PLOT_TABLE_LABEL_CELL: CSSProperties = {
  ...PLOT_TABLE_CELL,
  textAlign: "left",
};

export const PLOT_BTN: CSSProperties = {
  fontFamily: "inherit",
  fontWeight: 400,
  fontSize: 12,
  height: 24,
  padding: "0 8px",
  borderWidth: 1,
  borderStyle: "solid",
  borderColor: UI.border,
  borderRadius: 4,
  background: UI.surface,
  color: COLORS.text,
  cursor: "pointer",
};

export const PLOT_ACTIVE_BTN: CSSProperties = {
  ...PLOT_BTN,
  borderColor: COLORS.selected,
  background: UI.activeBackground,
  color: COLORS.selected,
  fontWeight: 600,
};

export const PLOT_INPUT: CSSProperties = {
  fontFamily: "inherit",
  fontSize: 12,
  height: 24,
  padding: "0 6px",
  borderWidth: 1,
  borderStyle: "solid",
  borderColor: UI.inputBorder,
  borderRadius: 4,
  background: UI.surface,
  color: COLORS.text,
};
