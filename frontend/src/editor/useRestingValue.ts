import { useEffect, useState } from "react";

/** How long the pointer rests on a component, wire or pin before its hidden values appear. */
export const HOVER_VALUES_DELAY = 150;

/**
 * `value` once it has stayed the same for `delay` ms; null as soon as it changes or is null.
 * Crossing the schematic with the pointer then brings nothing up, only resting on an item does
 * (#378).
 */
export function useRestingValue<T>(value: T | null, delay: number): T | null {
  // Compared by content: a hovered item is a new object at each event.
  const key = JSON.stringify(value);
  const [resting, setResting] = useState<{ key: string; value: T } | null>(null);
  useEffect(() => {
    if (value === null) return;
    const timer = setTimeout(() => setResting({ key, value }), delay);
    return () => clearTimeout(timer);
    // `value` is read through its content (`key`), not its identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, delay]);
  return value !== null && resting?.key === key ? resting.value : null;
}
