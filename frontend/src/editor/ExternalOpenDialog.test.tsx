import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ExternalOpenDialog } from "./ExternalOpenDialog";
import { clearExternalOpen } from "./externalOpen";
import { openLaunchedFile } from "./fileActions";

vi.mock("./fileActions", () => ({ openLaunchedFile: vi.fn() }));

const mockedOpenLaunchedFile = vi.mocked(openLaunchedFile);

beforeEach(() => {
  mockedOpenLaunchedFile.mockReset();
  clearExternalOpen();
});

afterEach(() => {
  delete window.pywebview;
  clearExternalOpen();
  vi.restoreAllMocks();
});

function triggerExternalOpen(name: string, text: string, path: string) {
  act(() => {
    window.psicePromptExternalOpen?.(name, text, path);
  });
}

describe("ExternalOpenDialog (#589)", () => {
  it("opens when window.psicePromptExternalOpen is called and displays the filename", () => {
    const view = render(<ExternalOpenDialog />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    triggerExternalOpen(
      "rc_filter.psice",
      '{"format":"psice-schematic"}',
      "C:\\tmp\\rc_filter.psice",
    );

    const dialog = screen.getByRole("dialog", { name: "Ouvrir le fichier" });
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveTextContent("rc_filter.psice");

    view.unmount();
    expect(window.psicePromptExternalOpen).toBeUndefined();
  });

  it("opens in the current window via openLaunchedFile and closes when clicking Ouvrir ici", async () => {
    const user = userEvent.setup();
    render(<ExternalOpenDialog />);
    triggerExternalOpen("pont.psice", '{"doc":1}', "C:\\tmp\\pont.psice");

    await user.click(screen.getByRole("button", { name: "Ouvrir ici" }));

    expect(mockedOpenLaunchedFile).toHaveBeenCalledOnce();
    expect(mockedOpenLaunchedFile).toHaveBeenCalledWith("pont.psice", '{"doc":1}');
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens in a new window when Nouvelle fenêtre is clicked and hides the button when unavailable", async () => {
    const user = userEvent.setup();
    const openNewWindow = vi.fn().mockResolvedValue(true);
    window.pywebview = { api: { open_file_in_new_window: openNewWindow } };

    const view = render(<ExternalOpenDialog />);
    triggerExternalOpen("ampli.psice", '{"doc":2}', "D:\\circuits\\ampli.psice");

    await user.click(screen.getByRole("button", { name: "Nouvelle fenêtre" }));

    expect(openNewWindow).toHaveBeenCalledOnce();
    expect(openNewWindow).toHaveBeenCalledWith("D:\\circuits\\ampli.psice");
    expect(mockedOpenLaunchedFile).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    view.unmount();

    delete window.pywebview;
    render(<ExternalOpenDialog />);
    triggerExternalOpen("ampli.psice", '{"doc":2}', "D:\\circuits\\ampli.psice");

    expect(screen.queryByRole("button", { name: "Nouvelle fenêtre" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ouvrir ici" })).toBeInTheDocument();
  });

  it("closes without opening when clicking Annuler or pressing Escape", async () => {
    const user = userEvent.setup();
    const openNewWindow = vi.fn().mockResolvedValue(true);
    window.pywebview = { api: { open_file_in_new_window: openNewWindow } };

    render(<ExternalOpenDialog />);

    triggerExternalOpen("a.psice", "{}", "C:\\a.psice");
    await user.click(screen.getByRole("button", { name: "Annuler" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockedOpenLaunchedFile).not.toHaveBeenCalled();
    expect(openNewWindow).not.toHaveBeenCalled();

    triggerExternalOpen("b.psice", "{}", "C:\\b.psice");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockedOpenLaunchedFile).not.toHaveBeenCalled();
    expect(openNewWindow).not.toHaveBeenCalled();
  });
});
