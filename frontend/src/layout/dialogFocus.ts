// Keyboard focus of what opens over the app (#766): the windows that block it (`aria-modal`) and the
// small panels that do not. The focus goes into them, Escape closes them without reaching the
// editor (it would clear the selection), and the focus comes back where it was.

import { useEffect, useRef } from "react";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/** What Tab stops at in `container`, in order: one radio button per group, as browsers do. */
export function tabbableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  const seenRadioGroups = new Set<string>();
  return candidates.filter((el) => {
    if (el.tabIndex < 0) return false;
    if (el instanceof HTMLInputElement && el.type === "radio" && el.name) {
      if (el.checked) return true;
      const hasChecked = candidates.some(
        (other) =>
          other instanceof HTMLInputElement &&
          other.type === "radio" &&
          other.name === el.name &&
          other.checked,
      );
      if (hasChecked || seenRadioGroups.has(el.name)) return false;
      seenRadioGroups.add(el.name);
    }
    return true;
  });
}

/** On Tab or Shift+Tab: goes from the last element of `dialog` to the first one, and back. */
export function keepTabInside(
  e: Pick<KeyboardEvent, "shiftKey" | "preventDefault">,
  dialog: HTMLElement,
) {
  const items = tabbableElements(dialog);
  const active = document.activeElement;
  // The window itself holds the focus when nothing in it was chosen: before its first element.
  const outside = !active || active === dialog || !dialog.contains(active);
  const last = items.at(-1);
  if (!last) {
    // Every button is greyed out (a file is being written): the focus must not leave either.
    e.preventDefault();
  } else if (
    e.shiftKey ? outside || active === items[0] : !dialog.contains(active) || active === last
  ) {
    e.preventDefault();
    (e.shiftKey ? last : items[0]!).focus();
  }
}

/** The modal windows shown, the last one on top: only that one gets the keys. */
const modals: HTMLElement[] = [];

/** True while one of the windows of `useModalDialog` is shown. */
export const isModalShown = () => modals.length > 0;

/** How many panels of `useEscapeToClose` are open. */
let openPanels = 0;

/**
 * True while Escape closes a window or a panel. For the other listeners of the whole window that run
 * at the same step (capture): stopping the event does not keep it from them.
 */
export const isEscapeTaken = () => isModalShown() || openPanels > 0;

/**
 * Keyboard of a window that blocks the app: the element marked `data-autofocus` gets the focus (the
 * window itself without one: give it `tabIndex={-1}`), Tab stays inside, the editor sees no key, and
 * closing the window gives the focus back.
 *
 * `shown` is null while the window is closed; another value is another question, whose main button
 * takes the focus again. While `busy` (its buttons are greyed out), Escape does nothing.
 */
export function useModalDialog(shown: string | null, onEscape: () => void, busy = false) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (shown === null || !dialog) return;
    const before = document.activeElement;
    modals.push(dialog);
    return () => {
      modals.splice(modals.indexOf(dialog), 1);
      if (before instanceof HTMLElement) before.focus();
    };
  }, [shown]);

  // Also once it is no longer busy: a greyed out button loses the focus.
  useEffect(() => {
    const dialog = ref.current;
    if (shown === null || busy || !dialog || dialog.contains(document.activeElement)) return;
    (dialog.querySelector<HTMLElement>("[data-autofocus]") ?? dialog).focus();
  }, [shown, busy]);

  useEffect(() => {
    if (shown === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const dialog = ref.current;
      if (!dialog || modals.at(-1) !== dialog) return;
      // Keep the editor's shortcuts (Delete, Ctrl+Z…) off. Enter and Space still press the buttons:
      // those are default actions.
      e.stopPropagation();
      if (e.key === "Tab") keepTabInside(e, dialog);
      if (e.key !== "Escape" || busy) return;
      e.preventDefault();
      onEscape();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [shown, busy, onEscape]);

  return ref;
}

/**
 * While `open`, Escape calls `onClose` wherever the focus is, and nothing else: the editor does not
 * see it, and the full screen leaves it (`isEscapeTaken`). For a panel that does not block the app.
 */
export function useEscapeToClose(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    openPanels++;
    return () => {
      openPanels--;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || isModalShown()) return;
      e.stopPropagation();
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);
}
