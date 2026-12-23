import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isModalShown, useEscapeToClose, useModalDialog } from "./dialogFocus";

/** Stands for the editor: listens to the keys of the whole window. */
const editorKeys = vi.fn();
beforeEach(() => window.addEventListener("keydown", editorKeys));
afterEach(() => {
  window.removeEventListener("keydown", editorKeys);
  editorKeys.mockReset();
});

const button = (name: string) => screen.getByRole("button", { name });

function Dialog(props: {
  name: string;
  shown: string | null;
  busy?: boolean;
  main?: boolean;
  onEscape: () => void;
}) {
  const { name, shown, busy = false, main = true, onEscape } = props;
  const ref = useModalDialog(shown, onEscape, busy);
  if (shown === null) return null;
  return (
    <div key={shown} ref={ref} role="dialog" aria-label={name} tabIndex={-1}>
      <button disabled={busy}>{name} first</button>
      <button disabled={busy} data-autofocus={main || undefined}>
        {name} main
      </button>
    </div>
  );
}

function App({ main }: { main?: boolean }) {
  const [shown, setShown] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [second, setSecond] = useState<string | null>(null);
  const close = useCallback(() => setShown(null), []);
  const closeSecond = useCallback(() => setSecond(null), []);
  return (
    <>
      <button onClick={() => setShown("a")}>Open</button>
      <button onClick={() => setShown("b")}>Next question</button>
      <button onClick={() => setBusy((b) => !b)}>Busy</button>
      <button onClick={() => setSecond("c")}>Open second</button>
      <Dialog name="One" shown={shown} busy={busy} main={main} onEscape={close} />
      <Dialog name="Two" shown={second} onEscape={closeSecond} />
    </>
  );
}

describe("useModalDialog (#766)", () => {
  it("gives the focus to the main button, then back to what had it", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(button("Open"));
    expect(button("One main")).toHaveFocus();
    expect(isModalShown()).toBe(true);
    await user.keyboard("{Delete}{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button("Open")).toHaveFocus();
    expect(isModalShown()).toBe(false);
    expect(editorKeys).not.toHaveBeenCalled();
    // The keys go to the editor again.
    await user.keyboard("r");
    expect(editorKeys).toHaveBeenCalledOnce();
  });

  it("keeps Tab inside, in both directions", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(button("Open"));
    await user.tab();
    expect(button("One first")).toHaveFocus();
    await user.tab({ shift: true });
    expect(button("One main")).toHaveFocus();
    await user.tab({ shift: true });
    expect(button("One first")).toHaveFocus();
    // From outside too, after a click beside the window.
    act(() => (document.activeElement as HTMLElement).blur());
    await user.tab();
    expect(button("One first")).toHaveFocus();
  });

  it("holds the focus itself when it has no main button", async () => {
    const user = userEvent.setup();
    render(<App main={false} />);
    await user.click(button("Open"));
    expect(screen.getByRole("dialog")).toHaveFocus();
    await user.tab({ shift: true });
    expect(button("One main")).toHaveFocus();
  });

  it("gives the focus to the main button of another question", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(button("Open"));
    await user.tab();
    act(() => button("Next question").click());
    expect(button("One main")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(button("Open")).toHaveFocus();
  });

  it("cannot be left nor closed while its buttons are greyed out, and takes the focus back after", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(button("Open"));
    act(() => button("Busy").click());
    act(() => (document.activeElement as HTMLElement).blur());
    await user.tab();
    expect(document.body).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    act(() => button("Busy").click());
    expect(button("One main")).toHaveFocus();
  });

  it("gives the keys to the window on top only", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(button("Open"));
    act(() => button("Open second").click());
    expect(button("Two main")).toHaveFocus();
    await user.tab();
    expect(button("Two first")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Two" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "One" })).toBeInTheDocument();
    expect(button("One main")).toHaveFocus();
  });
});

describe("useEscapeToClose (#766)", () => {
  function Panel({ open, onClose }: { open: boolean; onClose: () => void }) {
    useEscapeToClose(open, onClose);
    return null;
  }

  it("closes from anywhere without the editor seeing Escape, only while open", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const view = render(<Panel open onClose={onClose} />);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
    expect(editorKeys).not.toHaveBeenCalled();
    await user.keyboard("r");
    expect(editorKeys).toHaveBeenCalledOnce();

    view.rerender(<Panel open={false} onClose={onClose} />);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
    expect(editorKeys).toHaveBeenCalledTimes(2);
  });

  it("leaves Escape to a window shown over the panel", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <>
        <Panel open onClose={onClose} />
        <App />
      </>,
    );
    await user.click(button("Open"));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});
