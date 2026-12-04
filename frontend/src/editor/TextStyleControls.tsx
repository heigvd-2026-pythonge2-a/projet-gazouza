import { useId, type CSSProperties } from "react";

import { useT, type MessageKey } from "../i18n";
import {
  textAlignAsShown,
  textStyle,
  useEditorStore,
  type EditorText,
  type TextAlign,
  type TextColor,
  type TextSize,
} from "../store";
import { COLORS, UI } from "./theme";

const SIZES: { value: TextSize; labelKey: MessageKey }[] = [
  { value: "small", labelKey: "editor.textStyle.size.small" },
  { value: "normal", labelKey: "editor.textStyle.size.normal" },
  { value: "large", labelKey: "editor.textStyle.size.large" },
  { value: "title", labelKey: "editor.textStyle.size.title" },
];

const ALIGNS: { value: TextAlign; labelKey: MessageKey }[] = [
  { value: "left", labelKey: "editor.textStyle.align.left" },
  { value: "center", labelKey: "editor.textStyle.align.center" },
  { value: "right", labelKey: "editor.textStyle.align.right" },
];

/** The colours of a free text: palette names, the theme picks each shade. */
const TEXT_COLORS: { value: TextColor; labelKey: MessageKey; swatch: string }[] = [
  { value: "default", labelKey: "editor.textStyle.color.default", swatch: COLORS.text },
  { value: "red", labelKey: "editor.textStyle.color.red", swatch: COLORS.textRed },
  { value: "blue", labelKey: "editor.textStyle.color.blue", swatch: COLORS.textBlue },
  { value: "green", labelKey: "editor.textStyle.color.green", swatch: COLORS.textGreen },
  { value: "gray", labelKey: "editor.textStyle.color.gray", swatch: COLORS.textGray },
];

const labelStyle: CSSProperties = {
  display: "block",
  fontSize: 12,
  color: UI.label,
  margin: "10px 0 3px",
};

const buttonStyle = (pressed: boolean): CSSProperties => ({
  padding: "3px 9px",
  fontSize: 12,
  cursor: "pointer",
  color: "inherit",
  border: `1px solid ${pressed ? UI.activeBorder : UI.inputBorder}`,
  background: pressed ? UI.activeBackground : UI.surface,
  borderRadius: 4,
});

/**
 * Size, bold, italic, alignment, colour and frame of the selected free text (#375). Each click is
 * one step to undo; a text left at its defaults has no style fields in the file. The text turns
 * and flips like a component (R, M, #517), not from here. The alignment is the one seen on the
 * canvas, which a turned or flipped text keeps reversed in its `align` field.
 */
export function TextStyleControls({ text }: { text: EditorText }) {
  const t = useT();
  const setTextStyle = useEditorStore((s) => s.setTextStyle);
  const sizeId = useId();
  const frameId = useId();
  const style = textStyle(text);
  const shownAlign = textAlignAsShown(text, style.align);

  return (
    <>
      <label htmlFor={sizeId} style={labelStyle}>
        {t("editor.textStyle.size")}
      </label>
      <select
        id={sizeId}
        value={style.size}
        onChange={(e) => setTextStyle(text.id, { size: e.target.value as TextSize })}
        style={{
          padding: "4px 6px",
          color: "inherit",
          font: "inherit",
          background: UI.surface,
          border: `1px solid ${UI.inputBorder}`,
          borderRadius: 4,
        }}
      >
        {SIZES.map((o) => (
          <option key={o.value} value={o.value}>
            {t(o.labelKey)}
          </option>
        ))}
      </select>

      <span style={labelStyle}>{t("editor.textStyle.style")}</span>
      <div
        role="group"
        aria-label={t("editor.textStyle.style")}
        style={{ display: "flex", gap: 6 }}
      >
        <button
          type="button"
          aria-pressed={style.bold}
          aria-label={t("editor.textStyle.bold")}
          title={t("editor.textStyle.bold")}
          style={{ ...buttonStyle(style.bold), fontWeight: 700 }}
          onClick={() => setTextStyle(text.id, { bold: !style.bold })}
        >
          {t("editor.textStyle.boldSymbol")}
        </button>
        <button
          type="button"
          aria-pressed={style.italic}
          aria-label={t("editor.textStyle.italic")}
          title={t("editor.textStyle.italic")}
          style={{ ...buttonStyle(style.italic), fontStyle: "italic" }}
          onClick={() => setTextStyle(text.id, { italic: !style.italic })}
        >
          {t("editor.textStyle.italicSymbol")}
        </button>
      </div>

      <span style={labelStyle}>{t("editor.textStyle.align")}</span>
      <div
        role="group"
        aria-label={t("editor.textStyle.align")}
        style={{ display: "flex", gap: 6 }}
      >
        {ALIGNS.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={shownAlign === o.value}
            style={buttonStyle(shownAlign === o.value)}
            onClick={() => setTextStyle(text.id, { align: textAlignAsShown(text, o.value) })}
          >
            {t(o.labelKey)}
          </button>
        ))}
      </div>

      <span style={labelStyle}>{t("editor.textStyle.color")}</span>
      <div
        role="group"
        aria-label={t("editor.textStyle.color")}
        style={{ display: "flex", gap: 8 }}
      >
        {TEXT_COLORS.map((o) => {
          const label = t(o.labelKey);
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={style.color === o.value}
              aria-label={label}
              title={label}
              style={{
                width: 22,
                height: 22,
                padding: 0,
                cursor: "pointer",
                borderRadius: "50%",
                background: o.swatch,
                border: `2px solid ${style.color === o.value ? UI.activeBorder : UI.inputBorder}`,
                outlineOffset: 2,
              }}
              onClick={() => setTextStyle(text.id, { color: o.value })}
            />
          );
        })}
      </div>

      <label
        htmlFor={frameId}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          fontSize: 13,
          margin: "12px 0 4px",
        }}
      >
        <input
          id={frameId}
          type="checkbox"
          checked={style.frame}
          onChange={(e) => setTextStyle(text.id, { frame: e.target.checked })}
        />
        {t("editor.textStyle.frame")}
      </label>
    </>
  );
}
