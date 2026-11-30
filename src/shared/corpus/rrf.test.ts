import { describe, expect, it } from "vitest";
import { rrf } from "./rrf.ts";

describe("rrf", () => {
  it("ranks an item found by both retrievers above items found by one", () => {
    // Worked by hand with k = 60: y = 1/62 + 1/61 = 0.0325225, x = 1/61 = 0.0163934,
    // w = 1/62 = 0.0161290, z = 1/63 = 0.0158730.
    const fused = rrf([
      ["x", "y", "z"],
      ["y", "w"],
    ]);

    expect(fused.map((item) => item.id)).toEqual(["y", "x", "w", "z"]);
    expect(fused[0]?.score).toBeCloseTo(0.0325225, 6);
    expect(fused[3]?.score).toBeCloseTo(0.015873, 6);
  });

  it("breaks equal scores by ascending id so every adapter returns the same order", () => {
    const fused = rrf([["q", "a"], ["p"]]);

    // p and q both score 1/61; a scores 1/62.
    expect(fused.map((item) => item.id)).toEqual(["p", "q", "a"]);
  });
});
