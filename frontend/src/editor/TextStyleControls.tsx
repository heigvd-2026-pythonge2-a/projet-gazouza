import { useId, type CSSProperties } from "react";

import {
  textStyle,
  useEditorStore,
  type EditorText,
  type TextAlign,
  type TextColor,
  type TextSize,
} from "../store";
import { COLORS, UI } from "./theme";

const SIZES: { value: TextSize; label: string }[] = [
  { value: "small", label: "Petit" },
  { value: "normal", label: "Normal" },
  { value: "large", label: "Grand" },
  { value: "title", label: "Titre" },
];

const ALIGNS: { value: TextAlign; label: string }[] = [
  { value: "left", label: "Gauche" },
  { value: "center", label: "Centre" },
  { value: "right", label: "Droite" },
];

/** The colours of a free text: palette names, the theme picks each shade. */
const TEXT_COLORS: { value: TextColor; label: string; swatch: string }[] = [
  { value: "default", label: "Par défaut", swatch: COLORS.text },
  { value: "red", label: "Rouge", swatch: COLORS.textRed },
  { value: "blue", label: "Bleu", swatch: COLORS.textBlue },
  { value: "green", label: "Vert", swatch: COLORS.textGreen },
  { value: "gray", label: "Gris", swatch: COLORS.textGray },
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
 * Size, bold, italic, alignment, colour, frame and rotation of the selected free text (#375). Each click is
 * one step to undo; a text left at its defaults has no style fields in the file.
 */
export function TextStyleControls({ text }: { text: EditorText }) {
  const setTextStyle = useEditorStore((s) => s.setTextStyle);
  const sizeId = useId();
  const frameId = useId();
  const verticalId = useId();
  const style = textStyle(text);

  return (
    <>
      <label htmlFor={sizeId} style={labelStyle}>
        Taille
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
            {o.label}
          </option>
        ))}
      </select>

      <span style={labelStyle}>Style</span>
      <div role="group" aria-label="Style" style={{ display: "flex", gap: 6 }}>
        <button
          type="button"
          aria-pressed={style.bold}
          aria-label="Gras"
          title="Gras"
          style={{ ...buttonStyle(style.bold), fontWeight: 700 }}
          onClick={() => setTextStyle(text.id, { bold: !style.bold })}
        >
          G
        </button>
        <button
          type="button"
          aria-pressed={style.italic}
          aria-label="Italique"
          title="Italique"
          style={{ ...buttonStyle(style.italic), fontStyle: "italic" }}
          onClick={() => setTextStyle(text.id, { italic: !style.italic })}
        >
          I
        </button>
      </div>

      <span style={labelStyle}>Alignement</span>
      <div role="group" aria-label="Alignement" style={{ display: "flex", gap: 6 }}>
        {ALIGNS.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={style.align === o.value}
            style={buttonStyle(style.align === o.value)}
            onClick={() => setTextStyle(text.id, { align: o.value })}
          >
            {o.label}
          </button>
        ))}
      </div>

      <span style={labelStyle}>Couleur</span>
      <div role="group" aria-label="Couleur" style={{ display: "flex", gap: 8 }}>
        {TEXT_COLORS.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={style.color === o.value}
            aria-label={o.label}
            title={o.label}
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
        ))}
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
        Cadre autour du texte
      </label>

      <label
        htmlFor={verticalId}
        style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, margin: "4px 0" }}
      >
        <input
          id={verticalId}
          type="checkbox"
          checked={style.rotation === 90}
          onChange={(e) => setTextStyle(text.id, { rotation: e.target.checked ? 90 : 0 })}
        />
        Texte vertical (tourné de 90°)
      </label>
    </>
  );
}
