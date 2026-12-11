import { useEffect, useId, useRef, useState, type CSSProperties } from "react";

import { useT } from "../i18n";
import { useEditorStore, useLibraryRevision } from "../store";
import {
  hitKey,
  hitParams,
  isComponentSearchShortcut,
  searchComponents,
  type ComponentHit,
} from "./componentHits";
import { SymbolIcon } from "./SymbolIcon";
import { COLORS, UI } from "./theme";

const panelStyle: CSSProperties = {
  position: "absolute",
  top: "calc(100% + 4px)",
  left: 0,
  zIndex: 20,
  display: "flex",
  flexDirection: "column",
  gap: 4,
  width: 340,
  padding: 6,
  background: UI.surface,
  border: `1px solid ${UI.border}`,
  borderRadius: 6,
  boxShadow: `0 4px 12px ${UI.shadow}`,
  fontSize: 13,
  color: COLORS.symbol,
};

const inputStyle: CSSProperties = {
  boxSizing: "border-box",
  width: "100%",
  padding: "5px 8px",
  border: `1px solid ${UI.inputBorder}`,
  borderRadius: 5,
  background: UI.surface,
  color: "inherit",
  font: "inherit",
};

const listStyle: CSSProperties = {
  listStyle: "none",
  margin: 0,
  padding: 0,
  maxHeight: 320,
  overflowY: "auto",
};

const optionStyle = (active: boolean): CSSProperties => ({
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "3px 6px",
  borderRadius: 4,
  background: active ? UI.activeBackground : "transparent",
  cursor: "pointer",
});

const noteStyle: CSSProperties = { margin: "2px 4px", fontSize: 12, color: UI.muted };

/** Main line and second line of a result: the model and its type, or the type and its group. */
function HitText({ hit }: { hit: ComponentHit }) {
  const main = hit.model ? hit.model.label : hit.def.label;
  const detail = hit.model ? hit.def.label : hit.category;
  return (
    <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
      <span style={{ fontWeight: 600 }}>{main}</span>
      <span
        style={{
          fontSize: 11,
          color: UI.muted,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {detail}
      </span>
    </span>
  );
}

/**
 * Component search (#655): a field and the components matching it, ideal types and real models
 * (LT1055, BC547…). Arrows move in the list, Enter or a click arms the place tool with the
 * chosen type and model, Escape closes. `onClose(chosen)` is called after a choice (true) or on
 * Escape (false).
 */
export function ComponentSearchPanel({ onClose }: { onClose: (chosen: boolean) => void }) {
  const t = useT();
  // Drawn again when a model file adds models to the library (#416).
  useLibraryRevision((s) => s.revision);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const id = useId();
  const hits = searchComponents(query);
  const current = Math.min(active, hits.length - 1);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Keep the active result in view while moving with the arrows.
  useEffect(() => {
    const row = listRef.current?.children[current] as HTMLElement | undefined;
    row?.scrollIntoView?.({ block: "nearest" });
  }, [current]);

  const choose = (hit: ComponentHit) => {
    useEditorStore.getState().startPlacing(hit.def.type, hitParams(hit));
    onClose(true);
  };

  const optionId = (i: number) => `${id}-option-${i}`;

  return (
    <div role="dialog" aria-label={t("editor.componentSearch.aria")} style={panelStyle}>
      <input
        ref={inputRef}
        type="search"
        role="combobox"
        value={query}
        placeholder={t("editor.componentSearch.placeholder")}
        aria-label={t("editor.componentSearch.aria")}
        aria-expanded={hits.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={hits.length > 0 ? optionId(current) : undefined}
        spellCheck={false}
        autoComplete="off"
        style={inputStyle}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          // The editor's shortcuts must not also see the keys typed here.
          e.stopPropagation();
          if (isComponentSearchShortcut(e.nativeEvent)) {
            // Ctrl+K again: a new search (the window's listener does not see this key).
            e.preventDefault();
            setQuery("");
            setActive(0);
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (hits.length === 0) return;
            const step = e.key === "ArrowDown" ? 1 : -1;
            setActive((current + step + hits.length) % hits.length);
          } else if (e.key === "Enter") {
            e.preventDefault();
            const hit = hits[current];
            if (hit) choose(hit);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose(false);
          }
        }}
      />
      {query.trim() === "" ? (
        <p style={noteStyle}>{t("editor.componentSearch.hint")}</p>
      ) : hits.length === 0 ? (
        <p role="status" style={noteStyle}>
          {t("editor.componentSearch.empty")}
        </p>
      ) : (
        <ul
          ref={listRef}
          id={`${id}-list`}
          role="listbox"
          aria-label={t("editor.componentSearch.results")}
          style={listStyle}
        >
          {hits.map((hit, i) => (
            <li
              key={hitKey(hit)}
              id={optionId(i)}
              role="option"
              aria-selected={i === current}
              style={optionStyle(i === current)}
              // Keep the focus in the field: a click chooses without blurring it first.
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => i !== current && setActive(i)}
              onClick={() => choose(hit)}
            >
              <SymbolIcon def={hit.def} size={24} />
              <HitText hit={hit} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
