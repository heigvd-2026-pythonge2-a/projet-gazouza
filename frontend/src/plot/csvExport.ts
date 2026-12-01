// Save CSV waveform exports using File System Access API (WebView2 / Chromium) or Blob download.

interface CsvSavePicker {
  showSaveFilePicker(options: {
    suggestedName?: string;
    types: Array<{ description: string; accept: Record<string, string[]> }>;
  }): Promise<FileSystemFileHandle>;
}

const isAbortError = (err: unknown): boolean =>
  err instanceof DOMException && err.name === "AbortError";

/**
 * Trigger saving/downloading `content` as a UTF-8 CSV file (with UTF-8 BOM for spreadsheet tools).
 */
export async function saveCsvFile(content: string | null, suggestedName: string): Promise<void> {
  if (!content) return;
  // Prepend UTF-8 BOM so Excel / Calc on Windows open accented French headers cleanly.
  const blob = new Blob([`\uFEFF${content}`], { type: "text/csv;charset=utf-8" });

  if ("showSaveFilePicker" in window) {
    try {
      const api = window as unknown as CsvSavePicker;
      const handle = await api.showSaveFilePicker({
        suggestedName,
        types: [{ description: "Fichier CSV", accept: { "text/csv": [".csv"] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return;
    } catch (error: unknown) {
      if (isAbortError(error)) return;
      // Fall back to standard browser download if the picker fails.
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = suggestedName;
  a.click();
  URL.revokeObjectURL(url);
}
