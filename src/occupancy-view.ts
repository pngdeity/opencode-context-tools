// occupancy — the context-window block and the occupancy meter.
//
// A tool the model must remember to call is not reached, and the same is true of
// a panel the user must know the value of: what matters is that occupancy is
// presented where the decision is made. This module owns that presentation, so
// the plugin that produces the metric is also the plugin that shows it. A TUI
// host (see tui.tsx) mounts these components; nothing here imports Solid, node
// builtins or the host's own panel stack.
//
// What the block measures, and what it deliberately does not:
//   - occupancy (measured): the newest message's input + cache.read +
//     cache.write + output, denominated by the model's context limit. This is the
//     *limit* signal — it says how close the window is to forcing a compaction.
//   - the meter is a 16-cell bar with the same threshold as the numeric readout:
//     ok below 80%, warn at or above it, bad at or past the limit.

import { formatTokens, occupancyFrom, type Occupancy } from "./occupancy-metric";
import { lastUsage, modelBudget, type OccupancyContext } from "./occupancy-read";
import type { Color, Palette } from "./occupancy-theme";

const BAR_WIDTH = 16;

// The value depends on which stylesheet the host uses, because color is resolved
// through the host's `p` palette rather than this module's own.
export type OccupancyView = {
  used: number;
  limit: number | null;
  percent: number | null;
  input: number;
  cached: number;
};

// The fields a renderer compares to decide whether to repaint. Exported so the
// host's poll can skip a publish when nothing changed.
export function sameOccupancy(a: Occupancy | null, b: Occupancy | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.used === b.used &&
    a.limit === b.limit &&
    a.percent === b.percent &&
    a.input === b.input &&
    a.cached === b.cached
  );
}

// The occupancy value for the routed session, or null when nothing carries
// usage. Kept beside the metric so a host's poll is a thin timer and publish.
export function readOccupancy(ctx: OccupancyContext): Occupancy | null {
  const route = ctx.ui.router.current();
  if (route?.type !== "session") return null;
  const usage = lastUsage(ctx, route.sessionID);
  if (!usage) return null;
  return occupancyFrom(usage.tokens, modelBudget(ctx, usage));
}

export function occupancyBar(used: number, limit: number | null): string {
  const filled = limit ? Math.min(BAR_WIDTH, Math.round((used / limit) * BAR_WIDTH)) : 0;
  return "▓".repeat(filled) + "░".repeat(BAR_WIDTH - filled);
}

export function occupancyColor(used: number, limit: number | null, p: Palette): Color {
  if (!limit) return p.muted;
  if (used >= limit) return p.bad;
  return used / limit >= 0.8 ? p.warn : p.ok;
}

// The footer's one-line readout: `ctx <used>/<limit> <percent>%`.
export function occupancySummary(value: Occupancy | null): string {
  if (!value) return "";
  const budget = value.limit ? `/${formatTokens(value.limit)}` : "";
  const percent = value.percent !== null ? ` ${value.percent}%` : "";
  return `ctx ${formatTokens(value.used)}${budget}${percent}`;
}

// A single styled line. Props rather than hooks so this module stays pure; the
// host supplies the reactive value and re-renders on its own signal.
export type OccupancyLine = {
  label: string;
  caption: string;
  bar: string;
  used: string;
  trailing: string;
  detail: string;
  headroom: string;
  headroomColor: Color;
};

export function occupancyLines(value: Occupancy | null, p: Palette): OccupancyLine {
  if (!value) {
    return {
      label: "Context",
      caption: "budget unknown",
      bar: occupancyBar(0, null),
      used: formatTokens(0),
      trailing: "",
      detail: "",
      headroom: "  headroom ?",
      headroomColor: p.muted,
    };
  }
  const placed = value.limit != null ? value.limit - value.used : undefined;
  const percent = value.percent !== null ? `  ${value.percent}%` : "";
  return {
    label: "Context",
    caption: value.limit != null ? `budget ${formatTokens(value.limit)}` : "budget unknown",
    bar: occupancyBar(value.used, value.limit),
    used: formatTokens(value.used),
    trailing: percent,
    detail: `  last call ${formatTokens(value.input)} in · ${formatTokens(value.cached)} cache`,
    headroom:
      placed === undefined
        ? "  headroom ?"
        : placed >= 0
          ? `  headroom ${formatTokens(placed)}`
          : `  over budget ${formatTokens(-placed)}`,
    headroomColor: placed !== undefined && placed < 0 ? p.bad : p.muted,
  };
}
