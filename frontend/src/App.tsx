import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

import { PlotPanel, isSteppedResult } from "./plot";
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
  fitInspectorFraction,
  fitResultsFraction,
  foldOnRelease,
  inspectorHeight,
  isEscapeTaken,
  isSettingsShortcut,
  loadLayout,
  resultsHeight,
  saveLayout,
  useElementSize,
  type Layout,
} from "./layout";
import { useT } from "./i18n";
import { COLORS, UI, useEditorStore, usePreferencesStore } from "./store";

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

/** Space above and under the results, counted in the height they need (#587). */
const RESULTS_PADDING = 8;

/**
 * How long, from its first measure after a simulation, the results panel follows the height of
 * its content (#587): the curves draw a moment later. Dragging the splitter stops it at once.
 */
const FIT_RESULTS_MS = 1500;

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

  const [draggingSplitter, setDraggingSplitter] = useState(false);

  useEffect(() => {
    if (!draggingSplitter) saveLayout(layout);
  }, [layout, draggingSplitter]);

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
  const t = useT();
  const [settingsOpen, setSettingsOpen] = useState(false);

  // At the end of each simulation, the results panel takes the height its content needs (#587).
  const resultsContentRef = useRef<HTMLDivElement>(null);
  const [fitRequest, setFitRequest] = useState(0);
  /** The last fit request already used: each one fits the panel once, at most. */
  const fitUsedRef = useRef(0);
  const stopFitRef = useRef(() => {});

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

  // Fits the results panel to its content (#587). Hiding the results or moving them ends the
  // fit for good: the request is used, so showing them again keeps the size they had.
  useEffect(() => {
    if (fitRequest === fitUsedRef.current) return;
    fitUsedRef.current = fitRequest;
    const content = resultsContentRef.current;
    // Hidden at the end of the simulation (schematic full screen): their size stays.
    if (!resultsShown || !content) return;
    let timer: number | undefined;
    const stop = () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
    const fit = () => {
      const height = content.getBoundingClientRect().height;
      if (height <= 0) return; // Not laid out yet: measured again once it is.
      // The time starts at the first measure, not at the end of the simulation: a window
      // in the background draws nothing until it comes back.
      timer ??= window.setTimeout(stop, FIT_RESULTS_MS);
      const needed = Math.ceil(height) + 2 * RESULTS_PADDING;
      setLayout((l) => {
        if (l.resultsPosition === "bottom") {
          const fraction = fitResultsFraction(needed, centerRef.current?.clientHeight ?? 0);
          return fraction === null || fraction === l.resultsFraction
            ? l
            : { ...l, resultsFraction: fraction };
        }
        // On the right, the results share the column with the properties, if shown.
        if (!l.inspectorVisible) return l;
        const fraction = fitInspectorFraction(needed, sideRef.current?.clientHeight ?? 0);
        return fraction === null || fraction === l.inspectorFraction
          ? l
          : { ...l, inspectorFraction: fraction };
      });
    };
    const observer = new ResizeObserver(fit);
    observer.observe(content);
    stopFitRef.current = stop;
    return stop;
  }, [fitRequest, resultsShown, right, centerRef, sideRef]);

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
      // Already used to close something, or about to be: listeners run in the order they were added.
      if (e.defaultPrevented || isEscapeTaken()) return;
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
        if (ended) setFitRequest((n) => n + 1);
        // Results in full screen would hide the new schematic behind an empty panel (#766).
        if (fresh) setMaximized((m) => (m === "results" ? null : m));
      }),
    [],
  );

  const simulating = useEditorStore((s) => s.simulating);
  const simError = useEditorStore((s) => s.simulationError);
  const simResult = useEditorStore((s) => s.simulation?.result ?? null);
  const showPlot =
    !simulating &&
    !simError &&
    simResult !== null &&
    (simResult.errors ?? []).length === 0 &&
    (simResult.analysis !== "op" || isSteppedResult(simResult));

  /** Results panel: a slot for the plot module (src/plot). */
  const resultsPanel = (style: CSSProperties) => (
    <section
      aria-label={t("app.panel.results")}
      style={{
        ...style,
        boxSizing: "border-box",
        padding: `${RESULTS_PADDING}px 10px`,
        overflow: "auto",
      }}
    >
      {/* Its natural height is what the results need (#587). */}
      <div ref={resultsContentRef}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <b>{t("app.panel.results")}</b>
          <div style={{ display: "flex", gap: 4 }}>
            <MaximizeButton
              panel={t("app.panelName.results")}
              maximized={maximized === "results"}
              onClick={() => toggle("results")}
            />
            <CloseButton
              label={t("app.results.close")}
              onClick={() => {
                setFullScreen(null);
                update({ resultsVisible: false });
              }}
            />
          </div>
        </div>
        <PanelErrorBoundary panel={t("app.panelName.results")}>
          <div style={{ display: showPlot ? "block" : "none" }}>
            <PlotPanel />
          </div>
          {!showPlot && <SimulationReport />}
        </PanelErrorBoundary>
      </div>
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
        <div role="toolbar" aria-label={t("app.toolbar.tools")} style={ROW}>
          <PanelErrorBoundary panel={t("app.panelName.toolbar")} onRescue={saveRescueCopy} compact>
            <EditorToolbar
              settingsOpen={settingsOpen}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          </PanelErrorBoundary>
          <button
            type="button"
            aria-pressed={layout.resultsVisible}
            title={layout.resultsVisible ? t("app.results.hideTitle") : t("app.results.showTitle")}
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
            {t("app.panel.results")}
          </button>
          <button
            type="button"
            aria-pressed={layout.inspectorVisible}
            title={
              layout.inspectorVisible
                ? t("app.properties.hideTitle")
                : t("app.properties.showTitle")
            }
            style={{ ...TOOL_BUTTON, ...(layout.inspectorVisible ? PRESSED : {}) }}
            onClick={() => update({ inspectorVisible: !layout.inspectorVisible })}
          >
            {t("app.panel.properties")}
          </button>
          <button
            type="button"
            title={
              right ? t("app.resultsPosition.toBottomTitle") : t("app.resultsPosition.toRightTitle")
            }
            style={TOOL_BUTTON}
            onClick={() => update({ resultsPosition: right ? "bottom" : "right" })}
          >
            {t("app.resultsPosition.button", {
              position: right ? t("app.resultsPosition.right") : t("app.resultsPosition.bottom"),
            })}
          </button>
          <button
            type="button"
            title={t("app.resetLayout.title")}
            style={TOOL_BUTTON}
            onClick={resetLayout}
          >
            {t("app.resetLayout.label")}
          </button>
        </div>
        {/* Line 2: everything about the simulation. */}
        <div
          role="toolbar"
          aria-label={t("app.toolbar.simulation")}
          style={{ ...ROW, paddingTop: 0 }}
        >
          <PanelErrorBoundary panel={t("app.panelName.simulation")} compact>
            <SimulationControls />
          </PanelErrorBoundary>
          <AnimateButton style={TOOL_BUTTON} />
        </div>
      </div>

      <div ref={rowRef} style={{ display: "flex", flex: 1, minHeight: 0 }}>
        <div style={{ display: shown(showSchematic), width: paletteWidth, flex: "none" }}>
          <PanelErrorBoundary panel={t("app.panelName.palette")}>
            <Palette />
          </PanelErrorBoundary>
        </div>
        {showSchematic && (
          <Splitter
            orientation="vertical"
            label={t("app.splitter.palette")}
            value={paletteWidth}
            direction={1}
            onChange={(w) => update({ paletteWidth: clampPaletteWidth(w) })}
            onReset={() => update({ paletteWidth: DEFAULT_LAYOUT.paletteWidth })}
            onDragChange={setDraggingSplitter}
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
            <PanelErrorBoundary panel={t("app.panelName.schematic")} onRescue={saveRescueCopy}>
              <SchematicCanvas />
            </PanelErrorBoundary>
            <div style={{ position: "absolute", top: 8, right: 8 }}>
              <MaximizeButton
                panel={t("app.panelName.schematic")}
                maximized={maximized === "schematic"}
                onClick={() => toggle("schematic")}
              />
            </div>
          </div>
          {!right && normal && !resultsShown && (
            <PanelHandle
              panel={t("app.panel.results")}
              opens="up"
              onOpen={() => update({ resultsVisible: true })}
            />
          )}
          {!right && normal && resultsShown && (
            <Splitter
              orientation="horizontal"
              label={t("app.splitter.results")}
              value={results}
              direction={-1}
              onChange={(h) => {
                stopFitRef.current();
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
              onDragChange={setDraggingSplitter}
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
            label={t("app.splitter.side")}
            value={sideWidth}
            direction={-1}
            onChange={(w) => {
              setFolding(foldOnRelease(w, SIDE_WIDTH.min) ? "side" : null);
              update({ sideWidth: clampSideWidth(w, row.width, paletteWidth) });
            }}
            onReset={() => update({ sideWidth: DEFAULT_LAYOUT.sideWidth })}
            onRelease={(w, start) => {
              setFolding(null);
              // Folded: the whole side column, back at its size from before the drag. The results
              // under the schematic are not in it (#766).
              if (foldOnRelease(w, SIDE_WIDTH.min)) {
                update({
                  sideWidth: start,
                  inspectorVisible: false,
                  ...(right ? { resultsVisible: false } : {}),
                });
              }
            }}
            onDragChange={setDraggingSplitter}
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
              panel={t("app.panel.results")}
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
              label={t("app.splitter.properties")}
              value={inspector}
              direction={-1}
              onChange={(h) => {
                stopFitRef.current();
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
              onDragChange={setDraggingSplitter}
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
            <PanelErrorBoundary panel={t("app.panelName.properties")} onRescue={saveRescueCopy}>
              <Inspector />
            </PanelErrorBoundary>
            <div style={{ position: "absolute", top: 6, right: 8 }}>
              <CloseButton
                label={t("app.properties.close")}
                onClick={() => update({ inspectorVisible: false })}
              />
            </div>
          </div>
          {right && normal && !inspectorShown && (
            <PanelHandle
              panel={t("app.panel.properties")}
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
                panel={t("app.panel.results")}
                opens="left"
                onOpen={() => update({ resultsVisible: true })}
              />
            )}
            <PanelHandle
              panel={t("app.panel.properties")}
              opens="left"
              onOpen={() => update({ inspectorVisible: true })}
            />
          </div>
        )}
      </div>

      <PanelErrorBoundary panel={t("app.panelName.statusBar")} compact>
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
