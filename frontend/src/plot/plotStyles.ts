import type { CSSProperties } from "react";

import { COLORS, UI } from "../store";

export const PLOT_TABLE_CELL: CSSProperties = {
  padding: "3px 8px",
  borderBottom: `1px solid ${UI.border}`,
  textAlign: "right",
  fontVariantNumeric: "tabular-nums",
  whiteSpace: "nowrap",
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
