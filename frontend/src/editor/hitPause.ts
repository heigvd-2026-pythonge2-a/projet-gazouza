import type Konva from "konva";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/** Time without a view change after which the layer finds what the pointer is over again, in ms. */
export const HIT_PAUSE_MS = 150;

/**
 * While the view zooms or moves, the layer stops drawing its hit canvas: the hidden copy of the
 * schematic Konva keeps to find what the pointer is over. On a large schematic that copy costs a
 * third of each frame, and nothing is clicked while the view moves (#500).
 *
 * It is drawn again once the view has rested for `HIT_PAUSE_MS` (with the next redraw), or at
 * once when a button is pressed over `container`, so a click right after a zoom finds its target.
 * `view` is what changes when the view moves (the viewport); its first value pauses nothing.
 */
export function useHitPauseWhileMoving(
  layerRef: RefObject<Konva.Layer | null>,
  containerRef: RefObject<HTMLElement | null>,
  view: unknown,
) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const firstView = useRef(view);

  // Before the frame that shows the new view is drawn.
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer || view === firstView.current) return;
    if (layer.listening()) layer.listening(false);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      // Changing it asks for a redraw of the layer, which draws the hit canvas again.
      layerRef.current?.listening(true);
    }, HIT_PAUSE_MS);
  }, [layerRef, view]);

  // A press goes through the hit canvas: bring it up to date first. Capture runs before Konva's
  // own handler, which sits on an element inside the container.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const resume = () => {
      if (timer.current === null) return;
      clearTimeout(timer.current);
      timer.current = null;
      const layer = layerRef.current;
      if (!layer) return;
      layer.listening(true);
      layer.drawHit();
    };
    container.addEventListener("pointerdown", resume, true);
    container.addEventListener("mousedown", resume, true);
    return () => {
      container.removeEventListener("pointerdown", resume, true);
      container.removeEventListener("mousedown", resume, true);
    };
  }, [containerRef, layerRef]);

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
}
