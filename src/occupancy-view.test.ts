import { test, expect } from "bun:test";

import { occupancySummary, occupancyLines, sameOccupancy } from "./occupancy-view";
import { occupancyFrom } from "./occupancy-metric";
import { palette } from "./occupancy-theme";
import type { Occupancy } from "./occupancy-metric";

const p = palette(undefined);
const value: Occupancy = {
  used: 50_000,
  limit: 200_000,
  percent: 25,
  input: 30_000,
  cached: 20_000,
};

test("occupancySummary is empty without a value", () => {
  expect(occupancySummary(null)).toBe("");
});

test("occupancySummary prints used, budget and percent", () => {
  expect(occupancySummary(value)).toBe("ctx 50.0K/200.0K 25%");
});

test("occupancySummary omits the budget when the limit is unknown", () => {
  expect(occupancySummary({ ...value, limit: null, percent: null })).toBe("ctx 50.0K");
});

test("occupancyLines reports headroom below the limit", () => {
  const lines = occupancyLines(value, p);
  expect(lines.caption).toBe("budget 200.0K");
  expect(lines.headroom).toBe("  headroom 150.0K");
  expect(lines.trailing).toBe("  25%");
  expect(lines.headroomColor).toBe(p.muted);
});

test("occupancyLines reports over budget past the limit, in the bad role", () => {
  const lines = occupancyLines({ ...value, used: 250_000, percent: 125 }, p);
  expect(lines.headroom).toBe("  over budget 50.0K");
  expect(lines.headroomColor).toBe(p.bad);
});

test("occupancyLines degrades to unknown budget without a limit", () => {
  const lines = occupancyLines({ ...value, limit: null, percent: null }, p);
  expect(lines.caption).toBe("budget unknown");
  expect(lines.headroom).toBe("  headroom ?");
});

test("occupancyLines has an empty state for no session", () => {
  const lines = occupancyLines(null, p);
  expect(lines.caption).toBe("budget unknown");
  expect(lines.used).toBe("0");
});

test("sameOccupancy compares the published fields", () => {
  expect(sameOccupancy(value, { ...value })).toBe(true);
  expect(sameOccupancy(value, { ...value, used: 1 })).toBe(false);
  expect(sameOccupancy(null, value)).toBe(false);
  expect(sameOccupancy(null, null)).toBe(true);
});

test("occupancyFrom feeds the view's headroom arithmetic", () => {
  const rounded = occupancyFrom({ input: 100_000, output: 0, cache: { read: 50_000 } }, 200_000);
  expect(occupancyLines(rounded, p).headroom).toBe("  headroom 50.0K");
});
