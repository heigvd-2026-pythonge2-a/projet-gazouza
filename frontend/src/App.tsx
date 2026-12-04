import { useCallback, useEffect, useState, type CSSProperties } from "react";

import { PlotPanel } from "./plot";
import {
  AnimateButton,
  EditorToolbar,
  Inspector,
  Palette,
  SHOW_INSPECTOR_EVENT,
  SchematicCanvas,
  SimulationControls,
  SimulationReport,
  StatusBar,
  saveRescueCopy,
} from "./editor";
import {
  DEFAULT_LAYOUT,
  MIN_INSPECTOR_HEIGHT,
  MIN_RESULTS_HEIGHT,
  MaximizeButton,
  PanelHandle,
  SIDE_WIDTH,
  SPLITTER_SIZE,
  PanelErrorBoundary,
  SettingsDialog,
  Splitter,
  clampPaletteWidth,
  clampSideWidth,
  foldOnRelease,
  inspectorHeight,
  isSettingsShortcut,
  loadLayout,
  resultsHeight,
  saveLayout,
  useElementSize,
  type Layout,
} from "./layout";
import { COLORS, UI, freshSimulation, useEditorStore, usePreferencesStore } from "./store";

/** Panel shown in full screen; the schematic keeps the palette beside it to stay editable. */
type Maximized = "schematic" | "results" | null;

/** What folds away if the splitter being dragged is released now (#198): shown faded. */
type Folding = "side" | "inspector" | "results" | null;

/** Look of a panel that will fold away when the splitter is released. */
const FOLDING: CSSProperties = { opacity: 0.35, transition: "opacity 0.1s" };

const BORDER = `1px solid ${UI.border}`;

/** One line of the toolbar: a narrow window wraps its groups instead of hiding buttons. */
const ROW: CSSProperties = {
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  gap: 6,
  padding: "6px 10px",
};

const TOOL_BUTTON: CSSProperties = {
  padding: "4px 10px",
  border: BORDER,
  borderRadius: 5,
  background: UI.surface,
  color: COLORS.text,
  font: "inherit",
  fontSize: 12,
  cursor: "pointer",
};

/** How long the full screen waits, once the properties panel lost the focus, to come back (#95). */
const FULL_SCREEN_RETURN_MS = 3000;

// App shell, layout "C" chosen in issue #3: palette | schematic | results above the inspector.
// The results can also go under the schematic; the layout is remembered between launches. The
// results only show once there is something to show (#96), the properties can be closed (#164).
export default function App() {
  // The results start hidden, even if they were shown when the app was closed (#96).
  const [layout, setLayout] = useState<Layout>(() => ({ ...loadLayout(), resultsVisible: false }));
  const [rowRef, row] = useElementSize<HTMLDivElement>();
  const [centerRef, center] = useElementSize<HTMLDivElement>();
  const [sideRef, side] = useElementSize<HTMLDivElement>();
  const right = layout.resultsPosition === "right";

  useEffect(() => saveLayout(layout), [layout]);

  // Stored sizes are what the user asked for; clamp them to what fits the window right now.
  const paletteWidth = clampPaletteWidth(layout.paletteWidth);
  const sideWidth = clampSideWidth(layout.sideWidth, row.width, paletteWidth);
  const inspector = inspectorHeight(layout.inspectorFraction, side.height);
  const results = resultsHeight(layout.resultsFraction, center.height);
  const update = (patch: Partial<Layout>) => setLayout((l) => ({ ...l, ...patch }));
  const [folding, setFolding] = useState<Folding>(null);
  const fade = (panel: Exclude<Folding, null>) => (folding === panel ? FOLDING : {});
  /** Largest inspector height when the results are above it: theirs would go under the minimum. */
  const maxInspector = side.height - MIN_RESULTS_HEIGHT - SPLITTER_SIZE;

  const [maximized, setMaximized] = useState<Maximized>(null);
  /**
   * The schematic left full screen only to show the properties (#95): it comes back once the
   * user is done with them (the focus left the panel a while ago, or Escape there), unless they
   * left full screen themselves meanwhile.
   */
  const [returnPending, setReturnPending] = useState(false);
  const [focusInInspector, setFocusInInspector] = useState(false);
  /** Counts the requests for the properties: each one gives the user time again. */
  const [inspectorRequests, setInspectorRequests] = useState(0);
  /** The user changes the full screen themselves: no automatic return any more. */
  const setFullScreen = (m: Maximized) => {
    setReturnPending(false);
    setMaximized(m);
  };
  const toggle = (panel: Exclude<Maximized, null>) =>
    setFullScreen(maximized === panel ? null : panel);
  const returnToFullScreen = () => setFullScreen("schematic");
  const [settingsOpen, setSettingsOpen] = useState(false);

  const resetLayout = useCallback(() => {
    setLayout(DEFAULT_LAYOUT);
    setReturnPending(false);
    setMaximized(null);
    usePreferencesStore.getState().resetPaletteGroups();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isSettingsShortcut(e)) return;
      e.preventDefault();
      setSettingsOpen((open) => !open);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!returnPending || focusInInspector) return;
    const timer = window.setTimeout(() => {
      setReturnPending(false);
      setMaximized("schematic");
    }, FULL_SCREEN_RETURN_MS);
    return () => window.clearTimeout(timer);
  }, [returnPending, focusInInspector, inspectorRequests]);

  // Hidden panels stay mounted (display: none) so they keep their state (zoom, selection, curves).
  // Exception: moving the results between right and bottom remounts them.
  const shown = (visible: boolean) => (visible ? "flex" : "none");
  const normal = maximized === null;
  const showSchematic = maximized !== "results";
  const resultsShown = maximized === "results" || (normal && layout.resultsVisible);
  const inspectorShown = normal && layout.inspectorVisible;
  const sideShown = right ? resultsShown || inspectorShown : inspectorShown;

  // The editor asks for the properties panel (double-click on a component, "Propriétés…"): show
  // it, leaving full screen for as long as the user edits there.
  useEffect(() => {
    const onShowInspector = () => {
      if (maximized === "schematic") setReturnPending(true);
      setMaximized(null);
      setInspectorRequests((n) => n + 1);
      setLayout((l) => (l.inspectorVisible ? l : { ...l, inspectorVisible: true }));
    };
    window.addEventListener(SHOW_INSPECTOR_EVENT, onShowInspector);
    return () => window.removeEventListener(SHOW_INSPECTOR_EVENT, onShowInspector);
  }, [maximized]);

  // Escape leaves full screen, unless a dialog or editor tool handles it first.
  useEffect(() => {
    if (normal || settingsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (
        (e.target as HTMLElement | null)?.closest(
          'input, textarea, select, [role="dialog"], [role="alertdialog"]',
        )
      ) {
        return;
      }
      if (useEditorStore.getState().tool.kind !== "select") return;
      // Capture phase + stop: the editor must not also see it (it would clear the selection).
      e.stopPropagation();
      setMaximized(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [normal, settingsOpen]);

  // The results show at the end of every simulation, even if they were hidden by hand, and hide
  // again for a new or opened schematic (#96).
  useEffect(
    () =>
      useEditorStore.subscribe((s, prev) => {
        const ended =
          (s.simulation !== null && s.simulation !== prev.simulation) ||
          (s.simulationError !== null && s.simulationError !== prev.simulationError);
        const fresh =
          s.doc !== prev.doc &&
          s.history.past.length === 0 &&
          s.history.future.length === 0 &&
          s.simulation === null;
        if (ended || fresh) {
          setLayout((l) => (l.resultsVisible === ended ? l : { ...l, resultsVisible: ended }));
        }
      }),
    [],
  );

  const simulating = useEditorStore((s) => s.simulating);
  const simError = useEditorStore((s) => s.simulationError);
  const simResult = useEditorStore(freshSimulation);
  const showPlot =
    !simulating &&
    !simError &&
    simResult !== null &&
    (simResult.errors ?? []).length === 0 &&
    simResult.analysis !== "op";

  /** Results panel: a slot for the plot module (src/plot). */
  const resultsPanel = (style: CSSProperties) => (
    <section
      aria-label="Résultats"
      style={{ ...style, boxSizing: "border-box", padding: "8px 10px", overflow: "auto" }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <b>Résultats</b>
        <div style={{ display: "flex", gap: 4 }}>
          <MaximizeButton
            panel="les résultats"
            maximized={maximized === "results"}
            onClick={() => toggle("results")}
          />
          <CloseButton
            label="Masquer les résultats"
            onClick={() => {
              setFullScreen(null);
              update({ resultsVisible: false });
            }}
          />
        </div>
      </div>
      <PanelErrorBoundary panel="les résultats">
        {showPlot ? <PlotPanel /> : <SimulationReport />}
      </PanelErrorBoundary>
    </section>
  );

  return (
    <main
      style={{
        position: "fixed",
        inset: 0,
        display: "flex",
        flexDirection: "column",
        fontFamily: '"Segoe UI", system-ui, sans-serif',
        fontSize: 13,
        color: COLORS.symbol,
        background: UI.surface,
      }}
    >
      {/* No header bar (#209): the window title names the app. An unreachable backend is
          reported by LibraryGate at startup, then by each simulation that fails. */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          flex: "none",
          borderBottom: BORDER,
        }}
      >
        {/* Line 1: the editing tools, then the panels (properties, results, layout). */}
        <div role="toolbar" aria-label="Outils" style={ROW}>
          <PanelErrorBoundary panel="la barre d'outils" onRescue={saveRescueCopy} compact>
            <EditorToolbar />
          </PanelErrorBoundary>
          <button
            type="button"
            aria-pressed={layout.resultsVisible}
            title={
              layout.resultsVisible
                ? "Masquer le panneau des résultats"
                : "Afficher le panneau des résultats"
            }
            style={{
              ...TOOL_BUTTON,
              marginLeft: "auto",
              ...(layout.resultsVisible ? PRESSED : {}),
            }}
            onClick={() => {
              if (maximized === "results") setFullScreen(null);
              update({ resultsVisible: !layout.resultsVisible });
            }}
          >
            Résultats
          </button>
          <button
            type="button"
            aria-pressed={layout.inspectorVisible}
            title={
              layout.inspectorVisible
                ? "Masquer le panneau des propriétés"
                : "Afficher le panneau des propriétés"
            }
            style={{ ...TOOL_BUTTON, ...(layout.inspectorVisible ? PRESSED : {}) }}
            onClick={() => update({ inspectorVisible: !layout.inspectorVisible })}
          >
            Propriétés
          </button>
          <button
            type="button"
            title={right ? "Placer les résultats sous le schéma" : "Placer les résultats à droite"}
            style={TOOL_BUTTON}
            onClick={() => update({ resultsPosition: right ? "bottom" : "right" })}
          >
            Résultats : {right ? "à droite" : "en bas"}
          </button>
          <button
            type="button"
            title="Revenir à la disposition et aux tailles par défaut"
            style={TOOL_BUTTON}
            onClick={resetLayout}
          >
            Réinitialiser la disposition
          </button>
          <button
            type="button"
            title="Paramètres (Ctrl+,)"
            aria-keyshortcuts="Control+,"
            aria-haspopup="dialog"
            aria-expanded={settingsOpen}
            style={{
              ...TOOL_BUTTON,
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              ...(settingsOpen ? PRESSED : {}),
            }}
            onClick={() => setSettingsOpen(true)}
          >
            <svg
              width={14}
              height={14}
              viewBox="0 0 16 16"
              aria-hidden="true"
              style={{ display: "block" }}
            >
              <path
                d="M8 5.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5z M6.7 1.8l-.4 1.5a4.8 4.8 0 0 0-1.3.7L3.5 3.4L2.2 4.7l.6 1.5a4.8 4.8 0 0 0-.7 1.3L.6 7.9v1.8l1.5.4c.1.5.3.9.6 1.3l-.6 1.5l1.3 1.3l1.5-.6c.4.3.8.5 1.3.6l.4 1.5h1.8l.4-1.5c.5-.1.9-.3 1.3-.6l1.5.6l1.3-1.3l-.6-1.5c.3-.4.5-.8.6-1.3l1.5-.4V7.9l-1.5-.4a4.8 4.8 0 0 0-.6-1.3l.6-1.5L12.5 3.4L11 4a4.8 4.8 0 0 0-1.3-.7L9.3 1.8z"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.3}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            Paramètres
          </button>
        </div>
        {/* Line 2: everything about the simulation. */}
        <div role="toolbar" aria-label="Simulation" style={{ ...ROW, paddingTop: 0 }}>
          <PanelErrorBoundary panel="la simulation" compact>
            <SimulationControls />
          </PanelErrorBoundary>
          <AnimateButton style={TOOL_BUTTON} />
        </div>
      </div>

      <div ref={rowRef} style={{ display: "flex", flex: 1, minHeight: 0 }}>
        <div style={{ display: shown(showSchematic), width: paletteWidth, flex: "none" }}>
          <PanelErrorBoundary panel="la palette">
            <Palette />
          </PanelErrorBoundary>
        </div>
        {showSchematic && (
          <Splitter
            orientation="vertical"
            label="Redimensionner la palette"
            value={paletteWidth}
            direction={1}
            onChange={(w) => update({ paletteWidth: clampPaletteWidth(w) })}
            onReset={() => update({ paletteWidth: DEFAULT_LAYOUT.paletteWidth })}
          />
        )}
        {/* Centre column. The schematic stays its first child, so it is never remounted. */}
        <div
          ref={centerRef}
          style={{
            display: shown(showSchematic || !right),
            flexDirection: "column",
            flex: 1,
            minWidth: 0,
          }}
        >
          <div
            style={{ display: shown(showSchematic), flex: 1, minHeight: 0, position: "relative" }}
          >
            <PanelErrorBoundary panel="le schéma" onRescue={saveRescueCopy}>
              <SchematicCanvas />
            </PanelErrorBoundary>
            <div style={{ position: "absolute", top: 8, right: 8 }}>
              <MaximizeButton
                panel="le schéma"
                maximized={maximized === "schematic"}
                onClick={() => toggle("schematic")}
              />
            </div>
          </div>
          {!right && normal && !resultsShown && (
            <PanelHandle
              panel="Résultats"
              opens="up"
              onOpen={() => update({ resultsVisible: true })}
            />
          )}
          {!right && normal && resultsShown && (
            <Splitter
              orientation="horizontal"
              label="Redimensionner les résultats"
              value={results}
              direction={-1}
              onChange={(h) => {
                if (center.height <= 0) return;
                setFolding(foldOnRelease(h, MIN_RESULTS_HEIGHT) ? "results" : null);
                const clamped = resultsHeight(h / center.height, center.height);
                update({ resultsFraction: clamped / center.height });
              }}
              onReset={() => update({ resultsFraction: DEFAULT_LAYOUT.resultsFraction })}
              onRelease={(h, start) => {
                setFolding(null);
                if (center.height > 0 && foldOnRelease(h, MIN_RESULTS_HEIGHT)) {
                  update({ resultsVisible: false, resultsFraction: start / center.height });
                }
              }}
            />
          )}
          {!right &&
            resultsPanel({
              ...fade("results"),
              display: resultsShown ? "block" : "none",
              ...(normal ? { height: results, flex: "none" } : { flex: 1, minHeight: 0 }),
            })}
        </div>
        {normal && sideShown && (
          <Splitter
            orientation="vertical"
            label="Redimensionner le panneau de droite"
            value={sideWidth}
            direction={-1}
            onChange={(w) => {
              setFolding(foldOnRelease(w, SIDE_WIDTH.min) ? "side" : null);
              update({ sideWidth: clampSideWidth(w, row.width, paletteWidth) });
            }}
            onReset={() => update({ sideWidth: DEFAULT_LAYOUT.sideWidth })}
            onRelease={(w, start) => {
              setFolding(null);
              // Folded: the whole side column, back at its size from before the drag.
              if (foldOnRelease(w, SIDE_WIDTH.min)) {
                update({ sideWidth: start, inspectorVisible: false, resultsVisible: false });
              }
            }}
          />
        )}
        {/* Side column. The inspector stays its last child, so it is never remounted. */}
        <div
          ref={sideRef}
          style={{
            ...fade("side"),
            display: shown(sideShown),
            flexDirection: "column",
            ...(maximized === "results"
              ? { flex: 1, minWidth: 0 }
              : { width: sideWidth, flex: "none" }),
          }}
        >
          {right && normal && !resultsShown && (
            <PanelHandle
              panel="Résultats"
              opens="down"
              onOpen={() => update({ resultsVisible: true })}
            />
          )}
          {right &&
            resultsPanel({
              ...fade("results"),
              display: resultsShown ? "block" : "none",
              flex: 1,
              minHeight: 0,
            })}
          {right && resultsShown && inspectorShown && (
            <Splitter
              orientation="horizontal"
              label="Redimensionner les propriétés"
              value={inspector}
              direction={-1}
              onChange={(h) => {
                if (side.height <= 0) return;
                const fold = foldOnRelease(h, MIN_INSPECTOR_HEIGHT, maxInspector);
                setFolding(fold === "panel" ? "inspector" : fold === "other" ? "results" : null);
                const clamped = inspectorHeight(h / side.height, side.height);
                update({ inspectorFraction: clamped / side.height });
              }}
              onReset={() => update({ inspectorFraction: DEFAULT_LAYOUT.inspectorFraction })}
              onRelease={(h, start) => {
                setFolding(null);
                if (side.height <= 0) return;
                const fold = foldOnRelease(h, MIN_INSPECTOR_HEIGHT, maxInspector);
                if (fold === null) return;
                update({
                  inspectorFraction: start / side.height,
                  ...(fold === "panel" ? { inspectorVisible: false } : { resultsVisible: false }),
                });
              }}
            />
          )}
          <div
            // While full screen waits (#95): back to it once the focus has left for a while, or
            // at once with Escape (after the field has used it to take back the typing).
            onFocus={() => setFocusInInspector(true)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setFocusInInspector(false);
              }
            }}
            onKeyDownCapture={(e) => {
              if (e.key === "Escape" && returnPending) window.setTimeout(returnToFullScreen);
            }}
            style={{
              ...fade("inspector"),
              display: shown(inspectorShown),
              position: "relative",
              ...(right && resultsShown
                ? { height: inspector, flex: "none" }
                : { flex: 1, minHeight: 0 }),
            }}
          >
            <PanelErrorBoundary panel="les propriétés" onRescue={saveRescueCopy}>
              <Inspector />
            </PanelErrorBoundary>
            <div style={{ position: "absolute", top: 6, right: 8 }}>
              <CloseButton
                label="Masquer les propriétés"
                onClick={() => update({ inspectorVisible: false })}
              />
            </div>
          </div>
          {right && normal && !inspectorShown && (
            <PanelHandle
              panel="Propriétés"
              opens="up"
              onOpen={() => update({ inspectorVisible: true })}
            />
          )}
        </div>
        {/* Everything on the right is hidden: handles at the window edge to bring it back. */}
        {normal && !sideShown && (
          <div style={{ display: "flex", flexDirection: "column", flex: "none" }}>
            {right && (
              <PanelHandle
                panel="Résultats"
                opens="left"
                onOpen={() => update({ resultsVisible: true })}
              />
            )}
            <PanelHandle
              panel="Propriétés"
              opens="left"
              onOpen={() => update({ inspectorVisible: true })}
            />
          </div>
        )}
      </div>

      <PanelErrorBoundary panel="la barre d'état" compact>
        <StatusBar />
      </PanelErrorBoundary>
      {settingsOpen && (
        <SettingsDialog
          resultsPosition={layout.resultsPosition}
          onResultsPositionChange={(resultsPosition) => update({ resultsPosition })}
          onResetLayout={resetLayout}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </main>
  );
}

/** A pressed toolbar button: the whole `border`, as `TOOL_BUTTON` sets it (#503). */
const PRESSED: CSSProperties = {
  background: UI.activeBackground,
  color: COLORS.selected,
  border: `1px solid ${UI.activeBorder}`,
};

/** Small × button in a panel's corner, to hide the panel. */
function CloseButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      style={{
        display: "grid",
        placeItems: "center",
        width: 24,
        height: 24,
        padding: 0,
        border: BORDER,
        borderRadius: 5,
        background: UI.surface,
        color: UI.label,
        cursor: "pointer",
        fontSize: 16,
        lineHeight: 1,
      }}
    >
      ×
    </button>
  );
}
