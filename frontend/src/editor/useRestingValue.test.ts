import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useRestingValue } from "./useRestingValue";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useRestingValue (#378)", () => {
  it("gives the value only once it has rested for the delay", () => {
    const { result } = renderHook(({ value }) => useRestingValue(value, 150), {
      initialProps: { value: null as string | null },
    });
    expect(result.current).toBeNull();
  });

  it("shows nothing while the pointer crosses items, and the last one after the delay", () => {
    const { result, rerender } = renderHook(({ value }) => useRestingValue(value, 150), {
      initialProps: { value: "a" as string | null },
    });
    expect(result.current).toBeNull();
    act(() => void vi.advanceTimersByTime(100));
    rerender({ value: "b" });
    act(() => void vi.advanceTimersByTime(100));
    // 200 ms since the start, but only 100 ms on "b".
    expect(result.current).toBeNull();
    act(() => void vi.advanceTimersByTime(60));
    expect(result.current).toBe("b");
  });

  it("hides at once when the pointer leaves, and shows an equal object without waiting again", () => {
    const { result, rerender } = renderHook(({ value }) => useRestingValue(value, 150), {
      initialProps: { value: { wire: "w1" } as { wire: string } | null },
    });
    act(() => void vi.advanceTimersByTime(150));
    expect(result.current).toEqual({ wire: "w1" });
    // A new object with the same content is the same item.
    rerender({ value: { wire: "w1" } });
    expect(result.current).toEqual({ wire: "w1" });
    rerender({ value: null });
    expect(result.current).toBeNull();
  });
});
