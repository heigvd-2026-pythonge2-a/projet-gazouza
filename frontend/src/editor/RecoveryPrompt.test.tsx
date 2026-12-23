import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isUnsaved, serializeDoc } from "../store";
import { fixtureDoc } from "../store/testFixtures";
import { dropComponent, editorState, resetEditorStore } from "../test/editorStore";
import { adoptFileName, currentFileName } from "./fileActions";
import {
  RECOVERY_DELAY_MS,
  RECOVERY_KEY,
  clearRecovery,
  endRecovery,
  readRecovery,
} from "./recovery";
import { RecoveryPrompt } from "./RecoveryPrompt";

const leaveCopy = (fileName: string | null) =>
  window.localStorage.setItem(
    RECOVERY_KEY,
    JSON.stringify({
      format: "psice-recovery",
      version: 1,
      fileName,
      savedAt: "2026-11-26T13:05:00.000Z",
      content: serializeDoc(fixtureDoc("divider_op")),
    }),
  );

const stored = () => window.localStorage.getItem(RECOVERY_KEY);

beforeEach(() => {
  resetEditorStore();
  clearRecovery();
  adoptFileName(null);
});
afterEach(endRecovery);

describe("RecoveryPrompt", () => {
  it("asks nothing when there is no copy", () => {
    render(<RecoveryPrompt />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("restores the copy found, marked as modified, with its file name", async () => {
    leaveCopy("pont.psice.json");
    const user = userEvent.setup();
    render(<RecoveryPrompt />);
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      /Un schéma non enregistré a été retrouvé \(« pont\.psice\.json »\).*Le restaurer \?/,
    );
    expect(screen.getByRole("button", { name: "Restaurer" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Restaurer" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(editorState().doc).toEqual(fixtureDoc("divider_op"));
    expect(isUnsaved(editorState())).toBe(true);
    expect(currentFileName()).toBe("pont.psice.json");
    // Still unsaved: the copy is kept for a next crash.
    expect(stored()).not.toBeNull();
  });

  it("drops the copy when ignored, and starts copying the new work", async () => {
    leaveCopy(null);
    const user = userEvent.setup();
    render(<RecoveryPrompt />);
    await user.click(screen.getByRole("button", { name: "Ignorer" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(stored()).toBeNull();
    expect(editorState().doc.components).toEqual([]);
    act(() => void dropComponent("resistor"));
    await new Promise((r) => setTimeout(r, RECOVERY_DELAY_MS + 100));
    expect(stored()).not.toBeNull();
  });

  it("keeps the copy found until the question is answered", () => {
    leaveCopy(null);
    render(<RecoveryPrompt />);
    const before = stored();
    act(() => editorState().newDocument());
    expect(stored()).toBe(before);
  });

  it("asks again at the next start after Escape, whatever is drawn meanwhile (#766)", async () => {
    leaveCopy("pont.psice");
    const before = stored();
    const user = userEvent.setup();
    const view = render(<RecoveryPrompt />);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(editorState().doc.components).toEqual([]);
    // The new work is copied, and the window closes normally: its copy goes, not the one put aside.
    act(() => void dropComponent("resistor"));
    await new Promise((r) => setTimeout(r, RECOVERY_DELAY_MS + 100));
    expect(stored()).not.toBeNull();
    endRecovery();
    expect(stored()).toBeNull();
    view.unmount();

    resetEditorStore();
    render(<RecoveryPrompt />);
    expect(screen.getByRole("alertdialog")).toHaveTextContent(/« pont\.psice »/);
    const [key] = Object.keys(window.localStorage).filter((k) => k.startsWith(`${RECOVERY_KEY}.`));
    expect(window.localStorage.getItem(key!)).toBe(before);
    await user.click(screen.getByRole("button", { name: "Restaurer" }));
    expect(editorState().doc).toEqual(fixtureDoc("divider_op"));
    expect(window.localStorage.getItem(key!)).toBeNull();
  });

  it("keeps asking when the copy cannot be put aside (#766)", async () => {
    leaveCopy(null);
    const before = stored();
    const user = userEvent.setup();
    render(<RecoveryPrompt />);
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await user.click(screen.getByRole("button", { name: "Plus tard" }));
    full.mockRestore();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(stored()).toBe(before);
  });

  it("asks nothing when the panel is shown again after an error, and keeps the last changes (#766)", async () => {
    const view = render(<RecoveryPrompt />);
    act(() => void dropComponent("resistor"));
    await new Promise((r) => setTimeout(r, RECOVERY_DELAY_MS + 100));
    // Not copied yet when the panel fails (PanelErrorBoundary), then « Réessayer ».
    act(() => void dropComponent("capacitor", { x: 6, y: 0 }));
    view.unmount();
    render(<RecoveryPrompt />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(editorState().doc.components).toHaveLength(2);
    // The copy is up to date again.
    expect(readRecovery()?.doc).toEqual(editorState().doc);
  });

  it("offers the secondary windows' copies after this one, keeping the rest once one is restored (#602)", async () => {
    const other = (id: string, fileName: string, savedAt: string) =>
      window.localStorage.setItem(
        `${RECOVERY_KEY}.${id}`,
        JSON.stringify({
          format: "psice-recovery",
          version: 1,
          fileName,
          savedAt,
          content: serializeDoc(fixtureDoc("rc_tran")),
        }),
      );
    leaveCopy("pont.psice");
    other("a", "filtre.psice", "2026-11-26T12:00:00.000Z");
    other("b", "ampli.psice", "2026-11-26T11:00:00.000Z");
    const user = userEvent.setup();
    render(<RecoveryPrompt />);

    expect(screen.getByRole("alertdialog")).toHaveTextContent(/« pont\.psice ».*retrouvés : 2/);
    await user.click(screen.getByRole("button", { name: "Ignorer" }));
    expect(stored()).toBeNull();

    expect(screen.getByRole("alertdialog")).toHaveTextContent(/« filtre\.psice ».*retrouvés : 1/);
    await user.click(screen.getByRole("button", { name: "Restaurer" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(editorState().doc).toEqual(fixtureDoc("rc_tran"));
    expect(currentFileName()).toBe("filtre.psice");
    // Now this window's copy; the one not answered waits for the next start.
    expect(window.localStorage.getItem(`${RECOVERY_KEY}.a`)).toBeNull();
    expect(stored()).not.toBeNull();
    expect(window.localStorage.getItem(`${RECOVERY_KEY}.b`)).not.toBeNull();
    window.localStorage.removeItem(`${RECOVERY_KEY}.b`);
  });
});

describe("a copy that Psice cannot open (#766)", () => {
  /** Content of a schematic with a component this version of Psice does not know. */
  const content = serializeDoc(fixtureDoc("divider_op")).replace('"resistor"', '"warp_drive"');
  const leaveUnreadable = (key = RECOVERY_KEY) => {
    const value = JSON.stringify({
      format: "psice-recovery",
      version: 1,
      fileName: "pont.psice",
      savedAt: "2026-11-26T13:05:00.000Z",
      content,
    });
    window.localStorage.setItem(key, value);
    return value;
  };
  const stubPicker = (pick: () => Promise<unknown>) => {
    vi.stubGlobal("showOpenFilePicker", vi.fn());
    vi.stubGlobal("showSaveFilePicker", vi.fn(pick));
  };
  const saveButton = () => screen.getByRole("button", { name: "Enregistrer la copie…" });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("tells the user, and keeps the copy as long as the question is shown", async () => {
    const before = leaveUnreadable();
    render(<RecoveryPrompt />);
    const dialog = screen.getByRole("alertdialog", { name: "Schéma retrouvé, mais illisible" });
    expect(dialog).toHaveTextContent(
      /« pont\.psice ».*ne peut pas l'ouvrir \(type de composant inconnu « warp_drive »\)/,
    );
    expect(saveButton()).toHaveFocus();
    // Past the delay of the copies: the empty schematic of this window has not replaced it.
    await new Promise((r) => setTimeout(r, RECOVERY_DELAY_MS + 100));
    expect(stored()).toBe(before);
  });

  it("saves the copy in a file, then removes it", async () => {
    leaveUnreadable();
    const written: unknown[] = [];
    stubPicker(async () => ({
      name: "schema-recupere.psice",
      createWritable: async () => ({
        write: async (x: unknown) => void written.push(x),
        close: async () => {},
      }),
    }));
    const user = userEvent.setup();
    render(<RecoveryPrompt />);
    await user.click(saveButton());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(written).toEqual([content]);
    expect(stored()).toBeNull();
    expect(editorState().doc.components).toEqual([]);
  });

  it("keeps the copy when the file dialog is closed or the file cannot be written", async () => {
    const before = leaveUnreadable();
    const alert = vi.fn();
    vi.stubGlobal("alert", alert);
    const user = userEvent.setup();
    render(<RecoveryPrompt />);

    stubPicker(() => Promise.reject(new DOMException("closed", "AbortError")));
    await user.click(saveButton());
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(stored()).toBe(before);
    expect(alert).not.toHaveBeenCalled();

    stubPicker(() => Promise.reject(new DOMException("full", "QuotaExceededError")));
    await user.click(saveButton());
    await waitFor(() => expect(alert).toHaveBeenCalledOnce());
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(stored()).toBe(before);
  });

  it("removes the copy only when the user says so, then asks about the next one", async () => {
    leaveUnreadable();
    window.localStorage.setItem(
      `${RECOVERY_KEY}.a`,
      JSON.stringify({
        format: "psice-recovery",
        version: 1,
        fileName: "filtre.psice",
        savedAt: "2026-11-26T12:00:00.000Z",
        content: serializeDoc(fixtureDoc("rc_tran")),
      }),
    );
    const user = userEvent.setup();
    render(<RecoveryPrompt />);
    await user.click(screen.getByRole("button", { name: "Supprimer la copie" }));
    expect(stored()).toBeNull();
    // The focus is on the button that loses nothing, not on the one just pressed.
    expect(screen.getByRole("alertdialog")).toHaveTextContent(/« filtre\.psice »/);
    expect(screen.getByRole("button", { name: "Restaurer" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Restaurer" }));
    expect(editorState().doc).toEqual(fixtureDoc("rc_tran"));
  });
});
