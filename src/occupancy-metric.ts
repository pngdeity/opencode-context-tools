// occupancy-metric — the context-window metric, stated once.
//
// occupancy = last input + cache.read + cache.write + output, taken from the
// newest message carrying token usage. Cache is included because the provider
// caches the whole prompt and bills it as a cache read; `input` alone is only
// the uncached delta. A session-summed figure is not occupancy — it is
// cumulative API traffic and will read in the millions.
//
// Why this module exists rather than living beside one of its readers: the TUI
// panel and the headless `context_report` ask the same question about two
// different message sources (`ctx.data.session.message.list` inside the TUI,
// `ctx.session.context` from a tool), and the metric had been written twice,
// character for character, with this paragraph stated twice above it. The
// remainder is the shared core; the two READERS stay where their own effect
// lives, because that is the part that genuinely differs.
//
// Pure: no Solid, no node builtins. A legal sibling module of the directory
// plugin entrypoint (see tui.tsx header), and importable from a plain tool.

export type Tokens = {
  input?: number;
  output?: number;
  cache?: { read?: number; write?: number };
};

export type Occupancy = {
  used: number;
  limit: number | null;
  percent: number | null;
  input: number | undefined;
  cached: number | undefined;
};

export function formatTokens(n?: number): string {
  if (n == null) return "?";
  if (n >= 1_000_000_000) return (n / 1_000_000_000).toFixed(1) + "B";
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return String(n);
}

export function occupancyOf(tokens: Tokens): number {
  return (
    (tokens.input ?? 0) +
    (tokens.cache?.read ?? 0) +
    (tokens.cache?.write ?? 0) +
    (tokens.output ?? 0)
  );
}

// The value both readers report: the metric plus the two components a caller
// renders beside it. `limit` is the caller's — the model registry is an effect,
// so it is resolved by the reader and passed in.
export function occupancyFrom(tokens: Tokens, limit: number | null): Occupancy {
  const used = occupancyOf(tokens);
  // A non-positive budget is no budget: a 0 limit would otherwise read as
  // 0% used of nothing and print a bar full of nothing.
  const budget = limit && limit > 0 ? limit : null;
  return {
    used,
    limit: budget,
    percent: budget ? Math.round((used / budget) * 100) : null,
    input: tokens.input,
    cached: tokens.cache?.read,
  };
}
