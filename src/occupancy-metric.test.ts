// The occupancy metric, stated once and tested once: `context/occupancy-metric`
// is imported by both readers (the TUI panel and the headless tools), so this
// file is the only place the formula is pinned. The two READERS are tested
// through their own modules (`context/occupancy.test.ts`, and the panel's
// rendering through tui.tsx).

import { describe, expect, test } from "bun:test";
import { formatTokens, occupancyFrom, occupancyOf } from "./occupancy-metric";

describe("occupancyOf", () => {
  test("sums input + cache.read + cache.write + output", () => {
    expect(occupancyOf({ input: 100, output: 5, cache: { read: 900, write: 0 } })).toBe(1005);
  });

  test("tolerates missing fields, including no cache object at all", () => {
    expect(occupancyOf({})).toBe(0);
    expect(occupancyOf({ input: 7 })).toBe(7);
    expect(occupancyOf({ output: 7, cache: {} })).toBe(7);
  });
});

describe("formatTokens", () => {
  test("abbreviates at each magnitude and marks an unknown as ?", () => {
    expect(formatTokens(undefined)).toBe("?");
    expect(formatTokens(999)).toBe("999");
    expect(formatTokens(1500)).toBe("1.5K");
    expect(formatTokens(2_500_000)).toBe("2.50M");
    expect(formatTokens(3_000_000_000)).toBe("3.0B");
  });
});

describe("occupancyFrom", () => {
  test("reports used, the components, and null limit without a budget", () => {
    expect(occupancyFrom({ input: 10, output: 5, cache: { read: 40 } }, null)).toEqual({
      used: 55,
      limit: null,
      percent: null,
      input: 10,
      cached: 40,
    });
  });

  test("computes limit and percent when a budget is given", () => {
    expect(occupancyFrom({ input: 100 }, 200)).toMatchObject({
      used: 100,
      limit: 200,
      percent: 50,
    });
  });

  test("a non-positive budget is no budget, not a 0% bar", () => {
    // The regression a second copy reintroduced: dividing by 0 is Infinity, and
    // a 0 limit rendered as 0% of nothing.
    expect(occupancyFrom({ input: 100 }, 0)).toMatchObject({ limit: null, percent: null });
    expect(occupancyFrom({ input: 100 }, -5)).toMatchObject({ limit: null, percent: null });
  });
});
