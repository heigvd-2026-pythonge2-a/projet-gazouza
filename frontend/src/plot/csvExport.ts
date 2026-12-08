// Save CSV and image plot exports using File System Access API (WebView2 / Chromium) or Blob download.

import { t } from "../i18n";

export interface PlotPickerType {
  description: string;
  accept: Record<string, string[]>;
}

interface SavePickerWindow {
  showSaveFilePicker(options: {
    suggestedName?: string;
    types: PlotPickerType[];
  }): Promise<FileSystemFileHandle>;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (typeof error === "object" &&
      error !== null &&
      "name" in error &&
      (error as { name?: unknown }).name === "AbortError")
  );
}

/**
 * Save a `Blob` via the File System Access API when available, falling back to a
 * standard browser download if the picker is unavailable or fails (unless cancelled).
 */
export async function savePlotBlob(
  filename: string,
  content: Blob,
  types: PlotPickerType[],
): Promise<void> {
  if (typeof window !== "undefined" && "showSaveFilePicker" in window) {
    try {
      const api = window as unknown as SavePickerWindow;
      const handle = await api.showSaveFilePicker({ types, suggestedName: filename });
      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
      return;
    } catch (error: unknown) {
      if (isAbortError(error)) return;
      // Fall back to standard browser download if the picker fails.
    }
  }

  const url = URL.createObjectURL(content);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Trigger saving/downloading `content` as a UTF-8 CSV file (with UTF-8 BOM for spreadsheet tools).
 */
export async function saveCsvFile(content: string | null, suggestedName: string): Promise<void> {
  if (!content) return;
  // Prepend UTF-8 BOM so Excel / Calc on Windows open accented French headers cleanly.
  const blob = new Blob([`\uFEFF${content}`], { type: "text/csv;charset=utf-8" });
  await savePlotBlob(suggestedName, blob, [
    { description: t("plot.csv.picker"), accept: { "text/csv": [".csv"] } },
  ]);
}
