/** True for Ctrl+, (Cmd+, on a Mac), the shortcut that opens or closes Settings. */
export const isSettingsShortcut = (e: KeyboardEvent) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === ",";
