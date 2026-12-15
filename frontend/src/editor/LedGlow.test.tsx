import { act, render } from "@testing-library/react";
import Konva from "konva";
import { Stage } from "react-konva";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SimulationResult } from "../api/client";
import { installFakeCanvas } from "../test/canvas";
import { dropComponent, editorState, resetEditorStore } from "../test/editorStore";
import { setAnimationTime } from "./animationClock";
import { LedGlow } from "./LedGlow";
import { GRID } from "./theme";

installFakeCanvas();

beforeEach(() => {
  resetEditorStore();
  setAnimationTime(0, false);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderGlow(
  doc: ReturnType<typeof editorState>["doc"],
  result: SimulationResult,
  { animated, playing = true }: { animated: boolean; playing?: boolean },
) {
  const view = render(
    <Stage width={200} height={200}>
      <LedGlow doc={doc} result={result} animated={animated} playing={playing} />
    </Stage>,
  );
  const stage = Konva.stages.at(-1)!;
  return { ...view, stage };
}

describe("LedGlow", () => {
  it("renders nothing when the document has no LEDs", () => {
    dropComponent("resistor", { x: 0, y: 0 });
    const result: SimulationResult = { analysis: "op", traces: [] };
    const { stage } = renderGlow(editorState().doc, result, { animated: false });
    expect(stage.findOne(".led-glow")).toBeUndefined();
  });

  it("sets static opacity for .op without starting a Konva.Animation", () => {
    const startSpy = vi.spyOn(Konva.Animation.prototype, "start");
    const led = dropComponent("led", { x: 2, y: 3 });
    const result: SimulationResult = {
      analysis: "op",
      traces: [
        { name: "i(D1)", kind: "current", unit: "A", component_id: led.id, values: [20e-3] },
      ],
    };
    const { stage } = renderGlow(editorState().doc, result, { animated: false });
    const layer = stage.findOne<Konva.Layer>(".led-glow")!;
    expect(layer).toBeDefined();
    expect(layer.listening()).toBe(false);
    const group = layer.findOne<Konva.Group>("Group")!;
    expect(group.x()).toBe(2 * GRID);
    expect(group.y()).toBe(3 * GRID);
    expect(group.opacity()).toBe(1);
    expect(startSpy).not.toHaveBeenCalled();
  });

  it("starts Konva.Animation in .tran while playing, stops on pause and unmount, and restarts on resume", () => {
    const startSpy = vi.spyOn(Konva.Animation.prototype, "start");
    const stopSpy = vi.spyOn(Konva.Animation.prototype, "stop");
    const led = dropComponent("led", { x: 0, y: 0 });
    const result: SimulationResult = {
      analysis: "tran",
      axis: { name: "time", unit: "s", values: [0, 0.005] },
      traces: [
        {
          name: "i(D1)",
          kind: "current",
          unit: "A",
          component_id: led.id,
          values: [0, 20e-3],
        },
      ],
    };

    const { rerender, stage, unmount } = renderGlow(editorState().doc, result, {
      animated: true,
      playing: true,
    });
    expect(startSpy).toHaveBeenCalledTimes(1);
    const anim = startSpy.mock.instances[0] as Konva.Animation;
    const layer = stage.findOne<Konva.Layer>(".led-glow")!;
    const group = layer.findOne<Konva.Group>("Group")!;

    act(() => {
      setAnimationTime(0.005, false);
      anim.func({ timeDiff: 16, lastTime: 0, time: 16, frameRate: 60 });
    });
    expect(group.opacity()).toBe(1);

    const stopsBeforePause = stopSpy.mock.calls.length;
    rerender(
      <Stage width={200} height={200}>
        <LedGlow doc={editorState().doc} result={result} animated={true} playing={false} />
      </Stage>,
    );
    expect(stopSpy.mock.calls.length).toBeGreaterThan(stopsBeforePause);
    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(group.opacity()).toBe(1);

    rerender(
      <Stage width={200} height={200}>
        <LedGlow doc={editorState().doc} result={result} animated={true} playing={true} />
      </Stage>,
    );
    expect(startSpy).toHaveBeenCalledTimes(2);

    const stopsBeforeUnmount = stopSpy.mock.calls.length;
    unmount();
    expect(stopSpy.mock.calls.length).toBeGreaterThan(stopsBeforeUnmount);
  });
});
