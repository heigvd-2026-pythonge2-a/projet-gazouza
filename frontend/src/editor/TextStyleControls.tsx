import { useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";

import { useNumberLocale, useT, type MessageKey } from "../i18n";
import {
  isVerticalText,
  TEXT_SIZE_MAX,
  TEXT_SIZE_MIN,
  textAlignAsShown,
  textFontSize,
  textSizeOf,
  textStyle,
  useEditorStore,
  type EditorText,
  type TextAlign,
  type TextColor,
  type TextDirection,
  type TextSizeName,
} from "../store";
import { COLORS, UI } from "./theme";

const SIZES: { value: TextSizeName; labelKey: MessageKey }[] = [
  { value: "small", labelKey: "editor.textStyle.size.small" },
  { value: "normal", labelKey: "editor.textStyle.size.normal" },
  { value: "large", labelKey: "editor.textStyle.size.large" },
  { value: "title", labelKey: "editor.textStyle.size.title" },
];

/** Value of the size menu while the height was typed: it is none of the named sizes. */
const CUSTOM = "custom";

const DIRECTIONS: { value: TextDirection; labelKey: MessageKey }[] = [
  { value: "up", labelKey: "editor.textStyle.direction.up" },
  { value: "down", labelKey: "editor.textStyle.direction.down" },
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

const fieldStyle: CSSProperties = {
  padding: "4px 6px",
  color: "inherit",
  font: "inherit",
  background: UI.surface,
  border: `1px solid ${UI.inputBorder}`,
  borderRadius: 4,
};

/**
 * Size of a free text (#591): one of the named sizes, or any height of the letters. The height
 * follows the size chosen in the menu; each value typed that can be used is shown at once on the
 * schematic. Enter keeps it, Escape takes it back, as in the fields of a component.
 */
function SizeControls({ text }: { text: EditorText }) {
  const t = useT();
  const locale = useNumberLocale();
  const setTextStyle = useEditorStore((s) => s.setTextStyle);
  const id = useId();
  const { size } = textStyle(text);
  /** What is typed, while the field has the focus: "0." is on the way to a height, not one yet. */
  const [typed, setTyped] = useState<string | null>(null);
  /** True once the text was changed since the field got the focus. */
  const edited = useRef(false);
  const invalid = typed !== null && textSizeOf(Number.parseFloat(typed)) === null;
  const limit = (n: number) => n.toLocaleString(locale);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" && e.key !== "Escape") return;
    e.preventDefault();
    // Escape must not also reach the app (it would leave full screen or clear the selection).
    e.stopPropagation();
    if (e.key === "Escape" && edited.current) useEditorStore.getState().undo();
    e.currentTarget.blur();
  };

  return (
    <>
      <label htmlFor={id} style={labelStyle}>
        {t("editor.textStyle.size")}
      </label>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <select
          id={id}
          value={typeof size === "number" ? CUSTOM : size}
          onChange={(e) => setTextStyle(text.id, { size: e.target.value as TextSizeName })}
          style={fieldStyle}
        >
          {SIZES.map((o) => (
            <option key={o.value} value={o.value}>
              {t(o.labelKey)}
            </option>
          ))}
          {typeof size === "number" && (
            <option value={CUSTOM} disabled>
              {t("editor.textStyle.size.custom")}
            </option>
          )}
        </select>
        <input
          type="number"
          aria-label={t("editor.textStyle.height")}
          title={t("editor.textStyle.height")}
          min={TEXT_SIZE_MIN}
          max={TEXT_SIZE_MAX}
          step={0.05}
          value={typed ?? String(textFontSize(size))}
          onFocus={() => {
            edited.current = false;
            // The heights typed from now on are one undo step of their own, for Escape.
            useEditorStore.getState().sealHistory();
          }}
          onChange={(e) => {
            setTyped(e.target.value);
            const next = textSizeOf(e.target.valueAsNumber);
            if (next === null || next === size) return;
            edited.current = true;
            setTextStyle(text.id, { size: next }, { merge: true });
          }}
          onBlur={() => setTyped(null)}
          onKeyDown={onKeyDown}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? `${id}-problem` : undefined}
          style={{
            ...fieldStyle,
            width: 64,
            borderColor: invalid ? UI.error : UI.inputBorder,
          }}
        />
        <span aria-hidden="true" style={{ fontSize: 12, color: UI.muted }}>
          {t("editor.textStyle.heightUnit")}
        </span>
      </div>
      {invalid && (
        <p id={`${id}-problem`} style={{ margin: "3px 0 0", fontSize: 12, color: UI.error }}>
          {t("editor.textStyle.heightRange", {
            min: limit(TEXT_SIZE_MIN),
            max: limit(TEXT_SIZE_MAX),
          })}
        </p>
      )}
    </>
  );
}

/**
 * Size, bold, italic, alignment, reading direction (of a vertical text, #591), colour and frame of
 * the selected free text (#375). Each click is one step to undo; a text left at its defaults has no
 * style fields in the file. The text turns and flips like a component (R, M, #517), not from here.
 * The alignment is the one seen on the canvas, which a turned or flipped text keeps reversed in its
 * `align` field.
 */
export function TextStyleControls({ text }: { text: EditorText }) {
  const t = useT();
  const setTextStyle = useEditorStore((s) => s.setTextStyle);
  const frameId = useId();
  const style = textStyle(text);
  const shownAlign = textAlignAsShown(text, style.align);

  return (
    <>
      <SizeControls text={text} />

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

      {isVerticalText(text) && (
        <>
          <span style={labelStyle}>{t("editor.textStyle.direction")}</span>
          <div
            role="group"
            aria-label={t("editor.textStyle.direction")}
            style={{ display: "flex", flexWrap: "wrap", gap: 6 }}
          >
            {DIRECTIONS.map((o) => (
              <button
                key={o.value}
                type="button"
                aria-pressed={style.vertical === o.value}
                style={buttonStyle(style.vertical === o.value)}
                onClick={() => setTextStyle(text.id, { vertical: o.value })}
              >
                {t(o.labelKey)}
              </button>
            ))}
          </div>
        </>
      )}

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
