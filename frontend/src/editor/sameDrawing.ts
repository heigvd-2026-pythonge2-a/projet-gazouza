// Comparisons by value of what a component is drawn with: the texts and the free pins are worked
// out again for each new document, as new objects, though most of them do not change (#500).

import type { Caption } from "../store";

/** Whether two sets of pin names hold the same names. */
export const samePins = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a === b || (a.size === b.size && [...a].every((pin) => b.has(pin)));

/** Whether two lists of texts of a component are drawn the same. */
export const sameCaptions = (a: Caption[] | undefined, b: Caption[] | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i];
      return (
        y !== undefined &&
        x.kind === y.kind &&
        x.text === y.text &&
        x.centre.x === y.centre.x &&
        x.centre.y === y.centre.y &&
        x.manual === y.manual &&
        x.overlapping === y.overlapping
      );
    }));
