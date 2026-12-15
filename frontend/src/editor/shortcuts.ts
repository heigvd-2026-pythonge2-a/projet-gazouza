// Every mouse gesture and keyboard shortcut of the editor, shown in the shortcuts panel of the
// status bar. Keep in sync with the handlers: keys in `keyboard.ts`, mouse in `Editor.tsx`.

import { t } from "../i18n";

export interface Shortcut {
  keys: string;
  action: string;
}

export interface ShortcutGroup {
  title: string;
  items: Shortcut[];
}

export function shortcutGroups(): ShortcutGroup[] {
  return [
    {
      title: t("editor.shortcuts.group.file"),
      items: [
        { keys: "Ctrl+N", action: t("editor.shortcuts.file.new") },
        { keys: "Ctrl+O", action: t("editor.shortcuts.file.open") },
        { keys: "Ctrl+S", action: t("editor.shortcuts.file.save") },
        {
          keys: t("editor.shortcuts.file.saveAs.keys"),
          action: t("editor.shortcuts.file.saveAs"),
        },
        { keys: "Ctrl+,", action: t("editor.shortcuts.file.settings") },
      ],
    },
    {
      title: t("editor.shortcuts.group.selection"),
      items: [
        {
          keys: t("editor.shortcuts.selection.click.keys"),
          action: t("editor.shortcuts.selection.click"),
        },
        {
          keys: t("editor.shortcuts.selection.shiftClick.keys"),
          action: t("editor.shortcuts.selection.shiftClick"),
        },
        {
          keys: t("editor.shortcuts.selection.boxInside.keys"),
          action: t("editor.shortcuts.selection.boxInside"),
        },
        {
          keys: t("editor.shortcuts.selection.boxTouch.keys"),
          action: t("editor.shortcuts.selection.boxTouch"),
        },
        {
          keys: t("editor.shortcuts.selection.shiftBox.keys"),
          action: t("editor.shortcuts.selection.shiftBox"),
        },
        { keys: "Ctrl+A", action: t("editor.shortcuts.selection.all") },
        {
          keys: t("editor.shortcuts.selection.clear.keys"),
          action: t("editor.shortcuts.selection.clear"),
        },
      ],
    },
    {
      title: t("editor.shortcuts.group.edit"),
      items: [
        {
          keys: t("editor.shortcuts.edit.drag.keys"),
          action: t("editor.shortcuts.edit.drag"),
        },
        {
          keys: t("editor.shortcuts.edit.ctrlDrag.keys"),
          action: t("editor.shortcuts.edit.ctrlDrag"),
        },
        {
          keys: t("editor.shortcuts.edit.arrows.keys"),
          action: t("editor.shortcuts.edit.arrows"),
        },
        { keys: "R", action: t("editor.shortcuts.edit.rotate") },
        {
          keys: t("editor.shortcuts.edit.rotate45.keys"),
          action: t("editor.shortcuts.edit.rotate45"),
        },
        { keys: "M", action: t("editor.shortcuts.edit.mirror") },
        {
          keys: t("editor.shortcuts.edit.dragCaption.keys"),
          action: t("editor.shortcuts.edit.dragCaption"),
        },
        { keys: "O", action: t("editor.shortcuts.edit.resetCaptions") },
        {
          keys: t("editor.shortcuts.edit.delete.keys"),
          action: t("editor.shortcuts.edit.delete"),
        },
        { keys: "Ctrl+C / Ctrl+V", action: t("editor.shortcuts.edit.copyPaste") },
        { keys: "Ctrl+D", action: t("editor.shortcuts.edit.duplicate") },
        {
          keys: t("editor.shortcuts.edit.placeCopy.keys"),
          action: t("editor.shortcuts.edit.placeCopy"),
        },
        {
          keys: t("editor.shortcuts.edit.undoRedo.keys"),
          action: t("editor.shortcuts.edit.undoRedo"),
        },
        {
          keys: t("editor.shortcuts.edit.dblClick.keys"),
          action: t("editor.shortcuts.edit.dblClick"),
        },
        {
          keys: t("editor.shortcuts.edit.rightClick.keys"),
          action: t("editor.shortcuts.edit.rightClick"),
        },
      ],
    },
    {
      title: t("editor.shortcuts.group.components"),
      items: [
        {
          keys: t("editor.shortcuts.components.digits.keys"),
          action: t("editor.shortcuts.components.digits"),
        },
        { keys: "Ctrl+K", action: t("editor.shortcuts.components.searchAll") },
        { keys: "Ctrl+F", action: t("editor.shortcuts.components.search") },
        {
          keys: t("editor.shortcuts.components.searchEnter.keys"),
          action: t("editor.shortcuts.components.searchEnter"),
        },
        {
          keys: t("editor.shortcuts.components.searchEsc.keys"),
          action: t("editor.shortcuts.components.searchEsc"),
        },
        {
          keys: t("editor.shortcuts.components.place.keys"),
          action: t("editor.shortcuts.components.place"),
        },
        {
          keys: t("editor.shortcuts.components.stop.keys"),
          action: t("editor.shortcuts.components.stop"),
        },
      ],
    },
    {
      title: t("editor.shortcuts.group.wires"),
      items: [
        {
          keys: t("editor.shortcuts.wires.start.keys"),
          action: t("editor.shortcuts.wires.start"),
        },
        {
          keys: t("editor.shortcuts.wires.click.keys"),
          action: t("editor.shortcuts.wires.click"),
        },
        {
          keys: t("editor.shortcuts.wires.dblClick.keys"),
          action: t("editor.shortcuts.wires.dblClick"),
        },
        {
          keys: t("editor.shortcuts.wires.esc.keys"),
          action: t("editor.shortcuts.wires.esc"),
        },
        {
          keys: t("editor.shortcuts.wires.selectPart.keys"),
          action: t("editor.shortcuts.wires.selectPart"),
        },
        {
          keys: t("editor.shortcuts.wires.selectAll.keys"),
          action: t("editor.shortcuts.wires.selectAll"),
        },
        {
          keys: t("editor.shortcuts.wires.deletePart.keys"),
          action: t("editor.shortcuts.wires.deletePart"),
        },
      ],
    },
    {
      title: t("editor.shortcuts.group.freeText"),
      items: [
        {
          keys: t("editor.shortcuts.freeText.place.keys"),
          action: t("editor.shortcuts.freeText.place"),
        },
        {
          keys: t("editor.shortcuts.freeText.edit.keys"),
          action: t("editor.shortcuts.freeText.edit"),
        },
        {
          keys: t("editor.shortcuts.freeText.confirm.keys"),
          action: t("editor.shortcuts.freeText.confirm"),
        },
      ],
    },
    {
      title: t("editor.shortcuts.group.probe"),
      items: [
        { keys: "P", action: t("editor.shortcuts.probe.start") },
        {
          keys: t("editor.shortcuts.probe.wire.keys"),
          action: t("editor.shortcuts.probe.wire"),
        },
        {
          keys: t("editor.shortcuts.probe.comp.keys"),
          action: t("editor.shortcuts.probe.comp"),
        },
        {
          keys: t("editor.shortcuts.probe.power.keys"),
          action: t("editor.shortcuts.probe.power"),
        },
        {
          keys: t("editor.shortcuts.probe.remove.keys"),
          action: t("editor.shortcuts.probe.remove"),
        },
        {
          keys: t("editor.shortcuts.probe.diff.keys"),
          action: t("editor.shortcuts.probe.diff"),
        },
        {
          keys: t("editor.shortcuts.probe.stop.keys"),
          action: t("editor.shortcuts.probe.stop"),
        },
      ],
    },
    {
      title: t("editor.shortcuts.group.view"),
      items: [
        {
          keys: t("editor.shortcuts.view.zoom.keys"),
          action: t("editor.shortcuts.view.zoom"),
        },
        { keys: "F", action: t("editor.shortcuts.view.fit") },
        {
          keys: t("editor.shortcuts.view.pan.keys"),
          action: t("editor.shortcuts.view.pan"),
        },
      ],
    },
    {
      title: t("editor.shortcuts.group.help"),
      items: [
        { keys: "?", action: t("editor.shortcuts.help.toggle") },
        {
          keys: t("editor.shortcuts.help.team.keys"),
          action: t("editor.shortcuts.help.team"),
        },
      ],
    },
  ];
}
