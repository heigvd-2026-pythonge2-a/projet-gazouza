// Holds a pending external file open request sent by the single-instance launcher (#589) so
// ExternalOpenDialog.tsx can ask whether to open it here or in a new window.

import { create } from "zustand";

/** Pending file open request from another launcher instance. */
export interface ExternalOpenRequest {
  name: string;
  text: string;
  path: string;
}

/** Pending external open request shown by ExternalOpenDialog.tsx, if any. */
export const useExternalOpenDialog = create<{ pending: ExternalOpenRequest | null }>()(() => ({
  pending: null,
}));

/** Opens the prompt asking how to handle an externally launched `.psice` file. */
export function promptExternalOpen(name: string, text: string, path: string) {
  useExternalOpenDialog.setState({ pending: { name, text, path } });
}

/** Closes the external open prompt without opening the file. */
export function clearExternalOpen() {
  useExternalOpenDialog.setState({ pending: null });
}
