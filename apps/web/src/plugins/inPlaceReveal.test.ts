import { describe, expect, it } from "vite-plus/test";

import { isInPlaceReveal, markInPlaceReveal } from "./inPlaceReveal";

describe("in-place reveal", () => {
  it("is on for the marked thread", () => {
    markInPlaceReveal("env-1:thread-1", 1_000);
    expect(isInPlaceReveal("env-1:thread-1", 1_500)).toBe(true);
  });

  it("is off for another thread", () => {
    markInPlaceReveal("env-1:thread-1", 1_000);
    expect(isInPlaceReveal("env-1:thread-2", 1_500)).toBe(false);
    expect(isInPlaceReveal(null, 1_500)).toBe(false);
  });

  it("expires so a later navigation to the same thread reveals it again", () => {
    markInPlaceReveal("env-1:thread-1", 1_000);
    expect(isInPlaceReveal("env-1:thread-1", 10_000)).toBe(false);
  });
});
