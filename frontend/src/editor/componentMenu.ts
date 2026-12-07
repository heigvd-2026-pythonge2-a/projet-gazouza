// Actions of the menu opened by a right click on a component or a free text.

import { t } from "../i18n";
import { useEditorStore } from "../store";
import type { MenuItem } from "./ContextMenu";
import { focusInspector } from "./inspectorFocus";

/**
 * Items of the component menu; they apply to the selection, of `selectionSize` items. With only
 * free texts selected, Maj+R turns them the other way (#517): a text does not turn by 45°.
 */
export function componentMenu(selectionSize: number, onlyTexts = false): MenuItem[] {
  const s = () => useEditorStore.getState();
  return [
    {
      label: t("editor.contextMenu.rotate"),
      shortcut: "R",
      keys: ["r"],
      onSelect: () => s().rotate(),
    },
    {
      label: onlyTexts ? t("editor.contextMenu.rotateOtherWay") : t("editor.contextMenu.rotate45"),
      shortcut: t("editor.contextMenu.shortcut.shiftR"),
      keys: ["R"],
      onSelect: () => s().rotate(45),
    },
    {
      label: t("editor.contextMenu.mirror"),
      shortcut: "M",
      keys: ["m", "M"],
      onSelect: () => s().mirror(),
    },
    {
      label: t("editor.contextMenu.resetCaptions"),
      shortcut: "O",
      keys: ["o", "O"],
      onSelect: () => s().resetCaptions(),
    },
    {
      label: t("editor.contextMenu.duplicate"),
      shortcut: "Ctrl+D",
      keys: ["d", "D"],
      onSelect: () => s().duplicate(),
    },
    {
      label: t("editor.contextMenu.copy"),
      shortcut: "Ctrl+C",
      keys: ["c", "C"],
      onSelect: () => s().copy(),
    },
    {
      label: t("editor.contextMenu.delete"),
      shortcut: t("editor.contextMenu.shortcut.delete"),
      keys: ["Delete", "Backspace"],
      onSelect: () => s().deleteSelection(),
    },
    {
      label: t("editor.contextMenu.properties"),
      // The properties panel only shows the fields of a single component.
      disabled: selectionSize !== 1,
      // After the menu has closed and given the focus back to where it was.
      onSelect: () => setTimeout(() => focusInspector()),
    },
  ];
}
