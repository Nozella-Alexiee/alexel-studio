import { afterEach, describe, expect, it, vi } from "vitest";
import { afterFirstPaint } from "./idle";

afterEach(() => {
  vi.useRealTimers();
});

describe("afterFirstPaint", () => {
  it("runs callback asynchronously and supports cancellation", () => {
    vi.useFakeTimers();
    const ran = vi.fn();
    const skipped = vi.fn();

    afterFirstPaint(ran, 500);
    const cancel = afterFirstPaint(skipped, 500);
    cancel();

    vi.advanceTimersByTime(100);
    expect(ran).toHaveBeenCalledTimes(1);
    expect(skipped).not.toHaveBeenCalled();
  });
});
