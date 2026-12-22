import { render } from "@testing-library/react";
import Konva from "konva";
import { Stage } from "react-konva";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PALETTES } from "../store";
import { fixtureDoc, fixtureResult } from "../store/testFixtures";
import { installFakeCanvas } from "../test/canvas";
import { resetEditorStore } from "../test/editorStore";
import { CurrentLayer } from "./CurrentLayer";
import { CanvasColorsContext } from "./theme";

installFakeCanvas();

beforeEach(() => {
  resetEditorStore();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderCurrentLayer(
  fixture: "divider_op" | "rc_tran",
  settings: { on: boolean; electrons: boolean; playing: boolean; speed: number },
) {
  const doc = fixtureDoc(fixture);
  const result = fixtureResult(fixture);
  const view = render(
    <Stage width={400} height={400}>
      <CanvasColorsContext value={PALETTES.light}>
        <CurrentLayer doc={doc} result={result} settings={settings} />
      </CanvasColorsContext>
    </Stage>,
  );
  const stage = Konva.stages.at(-1)!;
  return { ...view, doc, result, stage };
}

describe("CurrentLayer", () => {
  it("runs Konva.Animation for .op even when playing is false and draws dots on the canvas", () => {
    const startSpy = vi.spyOn(Konva.Animation.prototype, "start");
    const stopSpy = vi.spyOn(Konva.Animation.prototype, "stop");
    const { stage, unmount } = renderCurrentLayer("divider_op", {
      on: true,
      electrons: false,
      playing: false,
      speed: 1,
    });
    expect(startSpy).toHaveBeenCalledTimes(1);

    const anim = startSpy.mock.instances[0] as Konva.Animation;
    anim.func({ timeDiff: 16, lastTime: 0, time: 16, frameRate: 60 });

    const shape = stage.findOne<Konva.Shape>("Shape")!;
    const arcCalls: number[] = [];
    const ctx = {
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      arc: (...args: number[]) => arcCalls.push(args[0]!),
      setAttr: vi.fn(),
      fill: vi.fn(),
    } as unknown as Konva.Context;
    shape.sceneFunc()(ctx, shape);
    expect(arcCalls.length).toBeGreaterThan(0);

    unmount();
    expect(stopSpy).toHaveBeenCalled();
  });

  it("stops Konva.Animation when .tran playback is paused while preserving dots", () => {
    const startSpy = vi.spyOn(Konva.Animation.prototype, "start");
    const stopSpy = vi.spyOn(Konva.Animation.prototype, "stop");
    const { doc, result, stage, rerender, unmount } = renderCurrentLayer("rc_tran", {
      on: true,
      electrons: false,
      playing: true,
      speed: 1,
    });
    expect(startSpy).toHaveBeenCalledTimes(1);

    const anim = startSpy.mock.instances[0] as Konva.Animation;
    anim.func({ timeDiff: 20, lastTime: 0, time: 20, frameRate: 50 });

    const stopsBeforePause = stopSpy.mock.calls.length;
    rerender(
      <Stage width={400} height={400}>
        <CanvasColorsContext value={PALETTES.light}>
          <CurrentLayer
            doc={doc}
            result={result}
            settings={{ on: true, electrons: false, playing: false, speed: 1 }}
          />
        </CanvasColorsContext>
      </Stage>,
    );
    expect(stopSpy.mock.calls.length).toBeGreaterThan(stopsBeforePause);
    expect(startSpy).toHaveBeenCalledTimes(1);

    const shape = stage.findOne<Konva.Shape>("Shape")!;
    const arc = vi.fn();
    shape.sceneFunc()(
      {
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        arc,
        setAttr: vi.fn(),
        fill: vi.fn(),
      } as unknown as Konva.Context,
      shape,
    );
    expect(arc).toHaveBeenCalled();

    rerender(
      <Stage width={400} height={400}>
        <CanvasColorsContext value={PALETTES.light}>
          <CurrentLayer
            doc={doc}
            result={result}
            settings={{ on: true, electrons: false, playing: true, speed: 1 }}
          />
        </CanvasColorsContext>
      </Stage>,
    );
    expect(startSpy).toHaveBeenCalledTimes(2);
    unmount();
  });

  it.each(["divider_op", "rc_tran"] as const)(
    "stops the animation of %s while the schematic is hidden (#766)",
    (fixture) => {
      const startSpy = vi.spyOn(Konva.Animation.prototype, "start");
      const settings = { on: true, electrons: false, playing: true, speed: 1 };
      const { doc, result, rerender } = renderCurrentLayer(fixture, settings);
      expect(startSpy).toHaveBeenCalledTimes(1);
      const anim = startSpy.mock.instances[0] as Konva.Animation;
      const show = (visible: boolean) =>
        rerender(
          <Stage width={400} height={400}>
            <CanvasColorsContext value={PALETTES.light}>
              <CurrentLayer doc={doc} result={result} settings={settings} visible={visible} />
            </CanvasColorsContext>
          </Stage>,
        );
      show(false);
      expect(anim.isRunning()).toBe(false);
      expect(startSpy).toHaveBeenCalledTimes(1);
      show(true);
      expect(startSpy).toHaveBeenCalledTimes(2);
    },
  );

  it("does not start Konva.Animation if mounted already paused in .tran", () => {
    const startSpy = vi.spyOn(Konva.Animation.prototype, "start");
    renderCurrentLayer("rc_tran", {
      on: true,
      electrons: true,
      playing: false,
      speed: 1,
    });
    expect(startSpy).not.toHaveBeenCalled();
  });
});
