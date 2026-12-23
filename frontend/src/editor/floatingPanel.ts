// The panels opened by a button of the analysis settings: parameters (`.param`) and sweep (`.step`).
// They float over the canvas, so the line of the settings keeps its height (#339).

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { isModalShown, tabbableElements, useEscapeToClose } from "../layout";

/** Smallest space kept between a panel and the sides of the window, in pixels. */
const MARGIN = 8;

/**
 * State of such a panel. It opens under its button with the focus on its first field, and stays
 * inside the window. Escape closes it and gives the focus back to the button; a press outside, or Tab
 * out of it, closes it too. Give `button` and `panel` to the two elements, `tabIndex={-1}` to the panel.
 */
export function useFloatingPanel() {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const open = at !== null;

  useEffect(() => {
    const el = panel.current;
    if (!open || !el) return;
    // The panel itself while its fields are greyed out (a simulation is running).
    (tabbableElements(el)[0] ?? el).focus();
    const onOutside = (e: Event) => {
      const inside = (x: HTMLElement | null) => x?.contains(e.target as Node) ?? false;
      if (!inside(panel.current) && !inside(button.current) && !isModalShown()) setAt(null);
    };
    window.addEventListener("mousedown", onOutside, true);
    window.addEventListener("focusin", onOutside);
    return () => {
      window.removeEventListener("mousedown", onOutside, true);
      window.removeEventListener("focusin", onOutside);
    };
  }, [open]);

  useEscapeToClose(open, () => {
    setAt(null);
    button.current?.focus();
  });

  // After every render: the panel gets wider or narrower with what is chosen in it.
  useLayoutEffect(() => {
    const el = panel.current;
    if (!at || !el) return;
    // Measured from the left of the window: near its right side, the text would wrap to fit.
    el.style.left = `${MARGIN}px`;
    const { width } = el.getBoundingClientRect();
    const maxLeft = Math.max(MARGIN, window.innerWidth - width - MARGIN);
    el.style.left = `${Math.min(Math.max(MARGIN, at.left), maxLeft)}px`;
  });

  const toggle = () => {
    if (at) {
      setAt(null);
      return;
    }
    // Fixed under the button: the line of the settings would clip a panel inside it.
    const rect = button.current?.getBoundingClientRect();
    setAt({ left: rect?.left ?? 0, top: (rect?.bottom ?? 0) + 4 });
  };

  return { at, button, panel, toggle };
}
