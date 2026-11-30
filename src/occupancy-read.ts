// occupancy-read — reading the context-window usage off the TUI context.
//
// `occupancy-metric` is the quantity (shared with the headless tools, since it is
// the same measurement over a different message source). This module is the part
// that genuinely differs: token usage comes from `ctx.data.session.message.list`
// for the routed session (`ctx.ui.router`), which does not exist outside the TUI.
//
// Pure: no Solid, no node builtins, so this is a legal sibling module of the TUI
// entrypoint, which is the only file whose bare imports resolve at runtime.

export type Tokens = {
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
};

export type Usage = {
  tokens: Tokens;
  model?: { id?: string; providerID?: string; variant?: string };
};

export type Location = string | { directory?: string } | undefined;

export type ModelEntry = {
  providerID?: string;
  id?: string;
  limit?: { context?: number };
};

export type MessageEntry = {
  tokens?: Tokens;
  model?: { id?: string; providerID?: string; variant?: string };
};

// The runtime TUI context shape. Only the members an occupancy read uses are
// declared; `location` stays `unknown` because that is what the runtime hands
// over and no cast here makes a claim about it.
export type OccupancyContext = {
  readonly location?: unknown;
  readonly data: {
    location: {
      default: () => Location | undefined;
      model: { list: (location: Location | undefined) => ReadonlyArray<ModelEntry> | undefined };
    };
    session: {
      message: { list: (sessionID: string) => ReadonlyArray<MessageEntry> | undefined };
    };
  };
  readonly ui: {
    router: { current: () => { type?: string; sessionID?: string } | undefined };
  };
};

// The runtime location, narrowed once for every consumer. `ctx.location` is typed
// `unknown`, and this is the single place that turns it into a `Location`.
export function resolveLocation(ctx: OccupancyContext): Location {
  return (ctx.location ?? ctx.data.location.default()) as Location;
}

// The directory the session is in, as a string, or undefined when unknown. Both
// arms of `Location` are spelled here and nowhere else.
export function currentDirectory(ctx: OccupancyContext): string | undefined {
  const location = resolveLocation(ctx);
  if (typeof location === "string") return location;
  return location?.directory;
}

export function lastUsage(ctx: OccupancyContext, sessionID: string | undefined): Usage | null {
  if (!sessionID) return null;
  const messages = ctx.data.session.message.list(sessionID) ?? [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.tokens?.input !== undefined) {
      return { tokens: message.tokens, model: message.model };
    }
  }
  return null;
}

export function modelBudget(ctx: OccupancyContext, usage: Usage | null): number | null {
  const providerID = usage?.model?.providerID;
  const id = usage?.model?.id;
  if (!providerID || !id) return null;
  try {
    const models = ctx.data.location.model.list(resolveLocation(ctx)) ?? [];
    const match = models.find((m) => m.providerID === providerID && m.id === id);
    return match?.limit?.context ?? null;
  } catch {
    return null;
  }
}
