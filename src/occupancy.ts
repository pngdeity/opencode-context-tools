// context/occupancy — the headless tools' reader of the occupancy metric, and
// everything derived from it (`context_report` / `context_compact`).
//
// The metric itself is `occupancy-metric`: `occupancyOf`, `formatTokens` and the
// value they build are the same quantity the TUI panel shows, so they live in
// one module both readers import. What lives here is the part that differs —
// messages come from `ctx.session.context({sessionID})`, the source the server
// itself uses, and the session id is handed in by the calling tool — plus the
// decisions and renderings built on top of it.
//
// Pure: no Solid, no node builtins. The only input is a message array.

import { formatTokens, occupancyFrom, type Occupancy, type Tokens } from "./occupancy-metric";

export { formatTokens, occupancyOf, type Occupancy, type Tokens } from "./occupancy-metric";

export type Message = {
  type?: string;
  // The hook's provider-facing vocabulary: it carries `role`, not `type`. Both
  // name the same axis (who authored the row), so anything classifying a row
  // must accept either — see roleOf() below.
  role?: string;
  time?: { created?: number };
  tokens?: Tokens;
  model?: { id?: string; providerID?: string };
  status?: string;
  reason?: string;
  summary?: unknown;
  recent?: unknown;
  // Text payload. Both shapes this module is handed carry their text here, not
  // in a `text` field: `session.context` rows and the hook's provider-facing
  // `event.messages` both use `content`, either a string or an array of blocks
  // (`{type:"text", text}`). A `text` field exists on neither, so anything that
  // searches for text must go through messageText() below.
  content?: unknown;
};

// A content block, in the hook's provider-facing form (probe-verified): a
// `text` block, a `tool-call` block carrying `{id, name, input}`, or a
// `tool-result` block carrying `{id, name, result}`. `session.context` rows use
// a different envelope (`content[].state`), which the rubric never sees — the
// rubric reads the pre-send hook event only.
export type Block = {
  type?: string;
  name?: string;
  id?: string;
  input?: unknown;
  result?: { type?: string; value?: unknown };
};

// The authoring role of a row, whichever vocabulary it arrived in. `session.context`
// rows carry `type`; hook events carry `role`. Both mean the same thing here.
export function roleOf(message: Message | undefined | null): string | undefined {
  return message?.role ?? message?.type;
}

// The content blocks of a row, or [] when `content` is a bare string or absent.
export function blocksOf(message: Message | undefined | null): Block[] {
  const content = (message as { content?: unknown } | undefined | null)?.content;
  if (!Array.isArray(content)) return [];
  return content.filter((block): block is Block => !!block && typeof block === "object");
}

export type CompactionState = {
  status: string;
  reason: string | undefined;
  createdAt: number | undefined;
  // The checkpoint's own recorded size. These are the compaction row's stored
  // `summary` / `recent` string lengths — what the checkpoint set aside, NOT a
  // measurement of the billed window. (DCP may further rewrite the outgoing
  // request, and this row is not re-measured after that.) Report them as the
  // checkpoint's declared size, never as occupancy.
  summaryChars: number;
  recentChars: number;
};

// How far the window has grown past its last reset. `session.context` returns
// only rows after the last compaction, so this is a growth indicator that needs
// no token arithmetic: more rows means more context since the last reset.
export type WindowShape = {
  rows: number;
  contentRows: number;
};

export function windowShape(messages: Message[]): WindowShape {
  let contentRows = 0;
  for (const message of messages) {
    const role = roleOf(message);
    if (role && !NON_CONTENT.has(role)) contentRows++;
  }
  return { rows: messages.length, contentRows };
}

// The newest message carrying token usage. `session.context` returns only
// messages AFTER the last compaction, so this is the current window's tail.
export function lastUsage(
  messages: Message[],
): { tokens: Tokens; model?: Message["model"] } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.tokens?.input !== undefined) {
      return { tokens: message.tokens, model: message.model };
    }
  }
  return null;
}

export function readOccupancy(messages: Message[], limit?: number | null): Occupancy | null {
  const usage = lastUsage(messages);
  if (!usage) return null;
  return occupancyFrom(usage.tokens, limit ?? null);
}

// Resolve the model's context limit headless. `ctx.model.list()` is the
// server-side model registry (same data the TUI reached through
// `ctx.data.location.model.list`); it carries `limit.context` per model. Never
// throws: an unavailable registry or an unmatched model yields null, and the
// report simply omits the ratio.
export async function modelLimit(
  ctx: any,
  model: Message["model"] | undefined,
): Promise<number | null> {
  const providerID = model?.providerID;
  const id = model?.id;
  if (!providerID || !id) return null;
  try {
    const result = await ctx.model.list({});
    const records = Array.isArray(result) ? result : (result?.data ?? []);
    const match = records.find((m: any) => m?.providerID === providerID && m?.modelID === id);
    return match?.limit?.context ?? null;
  } catch {
    return null;
  }
}

// The newest compaction message in the list, or null when none is present.
// `session.context` excludes everything before the last compaction, so a
// compaction entry appears here only while it is the newest boundary; the
// report treats its absence as "no compaction yet".
export function lastCompaction(messages: Message[]): CompactionState | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.type === "compaction") {
      return {
        status: message.status ?? "unknown",
        reason: message.reason,
        createdAt: message.time?.created,
        summaryChars: textLength(message.summary),
        recentChars: textLength(message.recent),
      };
    }
  }
  return null;
}

// Length of a field that may be a string or a structured value. The compaction
// row's `summary` and `recent` are strings in the observed shape, but the exact
// envelope is not contractual, so count characters for anything textual and
// fall back to the serialized form. Returns 0 for absent fields.
export function textLength(value: unknown): number {
  if (value == null) return 0;
  if (typeof value === "string") return value.length;
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

// Whether the active window holds anything worth summarizing. `session.context`
// already drops everything before the last compaction, so any content row in
// the list means the window has grown since the last compaction. The window
// grows from tool results and user turns as much as from assistant text, so a
// guard keyed only on assistant output (`tokens.output > 0`) would refuse a
// window that is manifestly full — e.g. a turn whose assistant row is a tool
// call with output 0 followed by thousands of tokens of tool output. The rows
// that carry no summarizable content are the bookkeeping ones: a completed
// compaction (the boundary itself) and idle markers.
const NON_CONTENT = new Set(["compaction", "idle"]);

export function hasContentSince(messages: Message[]): boolean {
  return messages.some((message) => {
    const role = roleOf(message);
    return !!role && !NON_CONTENT.has(role);
  });
}

// The id of an admitted compaction, read from the server's success envelope.
// The verified shape is `{data: Session.Inbox.Compaction}` where the inner
// object carries `{id, type: "compaction", delivery}`; a bare inner object is
// also accepted in case the envelope is ever unwrapped. Returns null when the
// shape is unrecognizable, so the caller reports "not admitted" rather than
// claiming success on a response it cannot read — a false "admitted" would have
// the model act on a compaction that never happened.
export function compactAckId(response: unknown): string | null {
  const envelope = (response as { data?: unknown })?.data ?? response;
  const record = envelope as { type?: unknown; id?: unknown } | null | undefined;
  if (record?.type !== "compaction") return null;
  return typeof record.id === "string" && record.id ? record.id : null;
}

// ---- The write decision, as a pure value -------------------------------
//
// Whether the compact request should be sent is a decision, and a decision is
// the functional core's business: it is computed from the window alone, with no
// I/O and no formatting. The shell performs it (call `session.compact`) or
// renders the refusal, which is what keeps the shell free of domain branching.
//
// Order matters and is fixed here: the content guard runs before the floor, so a
// window with nothing to summarize is refused on those grounds even when it is
// also below the floor. Both refusals are pre-conditions on a request that would
// otherwise be irreversible.

export type CompactRefusalReason = "no-content" | "below-floor";

export type CompactDecision =
  | { kind: "refuse"; reason: CompactRefusalReason; used: number; floor: number }
  | { kind: "admit" };

export function compactDecision(
  messages: Message[],
  floor: number,
  limit?: number | null,
): CompactDecision {
  if (!hasContentSince(messages)) {
    return { kind: "refuse", reason: "no-content", used: 0, floor };
  }
  const used = readOccupancy(messages, limit)?.used ?? 0;
  if (floor > 0 && used < floor) {
    return { kind: "refuse", reason: "below-floor", used, floor };
  }
  return { kind: "admit" };
}

// The sentence a refusal becomes. Pure: the shell only relays it.
export function refusalText(tool: string, decision: CompactDecision): string | null {
  if (decision.kind !== "refuse") return null;
  if (decision.reason === "no-content") {
    return `${tool}: refused — the active window holds no content to summarize since the last checkpoint.`;
  }
  return (
    `${tool}: refused — occupancy ${formatTokens(decision.used)} is below ` +
    `the configured floor of ${formatTokens(decision.floor)}.`
  );
}

// ---- The report, as a pure rendering -----------------------------------
//
// The report is a view of already-computed values, so it is a pure function of
// those values: no `ctx`, no fetch, no clock. That makes every line snapshot-
// testable in isolation, which is the reason the rendering lives here rather
// than inside the tool's `execute`.

export type ReportInput = {
  messages: Message[];
  occupancy: Occupancy | null;
  compaction: CompactionState | null;
  floor: number;
  // The one out-of-band fact in the report: what the session store records this
  // session has actually done since its last reset. The window cannot supply it
  // (compaction drops that record); storage never forgets. `null` when
  // unavailable, in which case the line is omitted rather than guessed.
  completedToolCalls?: number | null;
};

export function renderReport(input: ReportInput): string[] {
  const { messages, occupancy, compaction, floor, completedToolCalls } = input;
  const shape = windowShape(messages);
  const lines: string[] = [];

  // The decisive signal leads. The keeb case study showed every manual
  // compaction fired at 28-37% occupancy because the model was reading "how long
  // has this session run", not "how full is the window" — so rows-since-reset
  // comes first and occupancy is demoted to the limit check it actually is.
  lines.push(
    `window shape: ${shape.contentRows} content rows in ${shape.rows} total since the last reset`,
  );
  if (completedToolCalls != null) {
    lines.push(
      `work since the last reset: ${completedToolCalls} completed tool calls ` +
        `(out-of-band: the session store, not the window — the window cannot ` +
        `see this after a checkpoint)`,
    );
  }
  lines.push(
    compaction
      ? `last checkpoint: ${compaction.status}${compaction.reason ? ` (${compaction.reason})` : ""}` +
          ` — set aside ${formatTokens(Math.round(compaction.summaryChars / 4))} summary` +
          ` + ${formatTokens(Math.round(compaction.recentChars / 4))} recent tail`
      : "last checkpoint: none (window has never been compacted)",
  );
  if (occupancy) {
    const ratio =
      occupancy.limit && occupancy.percent != null
        ? ` / ${formatTokens(occupancy.limit)} (${occupancy.percent}%)`
        : "";
    lines.push(`occupancy (limit signal): ${formatTokens(occupancy.used)}${ratio} tokens`);
    lines.push(
      `  input ${formatTokens(occupancy.input)} + cache.read ${formatTokens(occupancy.cached)} + output`,
    );
  } else {
    lines.push("occupancy: unavailable (no message carrying token usage yet)");
  }
  lines.push(
    hasContentSince(messages)
      ? "window content since last checkpoint: present (compactable)"
      : "window content since last checkpoint: none (nothing to summarize)",
  );
  lines.push(
    floor > 0
      ? `compact floor: ${formatTokens(floor)} occupancy tokens`
      : "compact floor: none (0)",
  );
  lines.push(
    "compact when a unit of work closes — the row count above is the " +
      "corroborating signal, not occupancy. Occupancy is the limit signal; " +
      "the checkpoint is what resets it.",
  );
  return lines;
}

// ---- Push reminder (the injection half) ----
//
// A pull-only tool is not reached: measured across the whole database, DCP's
// pushed `compress` was called 1,228 times while the pull-only `context_compact`
// was called 0. The trigger, not the description, is what was missing. These two
// functions decide when the plugin should inject a reminder into context and
// what it should say. Same split as the rest of this file: pure decisions here,
// the injection itself in the shell.

// Fire only when the window has accumulated a meaningful amount of NEW work
// since the last reset. The threshold is deliberately expressed as rows, not
// tokens: the keeb case study showed every manual compaction firing at 28-37%
// occupancy while the row count ran to the thousands, so occupancy is the wrong
// denominator for "is this session long".
export const REMINDER_ROW_THRESHOLD = 150;

// The full text of a message, whichever shape it arrived in. `content` may be a
// plain string or an array of blocks; blocks carry their text in `.text`. Both
// forms occur in practice (a hook injection appends a block to an array; a
// stored row may be either), so this flattens both. Returns "" when the message
// carries no textual content — never throws.
export function messageText(message: Message | undefined | null): string {
  const content = (message as { content?: unknown } | undefined | null)?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let text = "";
  for (const block of content) {
    if (typeof block === "string") {
      text += block;
      continue;
    }
    if (block && typeof (block as { text?: unknown }).text === "string") {
      text += String((block as { text?: unknown }).text);
    }
  }
  return text;
}

// ---- The firing rubric (which moment is a good one) --------------------
//
// A row-count gate fires whenever the window is long, which says nothing about
// whether NOW is a good moment. The rubric classifies the tail instead, so the
// reminder lands when a unit of work has settled and stays quiet when the model
// is mid-derivation or looping. Derived from 2606.23525's rubric (fire when a
// sub-task resolved or the trajectory is converging; suppress mid-derivation or
// stuck), expressed as predicates over the hook's block vocabulary.

export type TailClass = "awaiting-result" | "stuck" | "resolved" | "continuing";

// Classes that must not be reminded at. Kept as a lookup so the policy is one
// place, and so adding a class cannot silently become fireable.
const SUPPRESSING = new Set<TailClass>(["awaiting-result", "stuck"]);

export const STUCK_REPEAT = 3;

// How many trailing tool calls to inspect when looking for a repeat loop.
function trailingToolCalls(messages: Message[], limit: number): Block[] {
  const calls: Block[] = [];
  for (let i = messages.length - 1; i >= 0 && calls.length < limit; i--) {
    const blocks = blocksOf(messages[i]);
    for (let j = blocks.length - 1; j >= 0 && calls.length < limit; j--) {
      if (blocks[j].type === "tool-call") calls.unshift(blocks[j]);
    }
  }
  return calls;
}

// A stable key for "the same call again": the tool name plus its arguments.
function callKey(block: Block): string {
  let input: string;
  try {
    input = JSON.stringify(block.input) ?? "";
  } catch {
    input = "";
  }
  return `${block.name ?? ""}\u0000${input}`;
}

// Classify the tail of the window. The classes are ordered by precedence:
// an unfinished call is the clearest "do not interrupt", a repeat loop is next,
// then a settled close, else neither.
export function tailClass(messages: Message[]): TailClass {
  const last = messages[messages.length - 1];
  const lastRole = roleOf(last);
  const lastBlocks = blocksOf(last);

  // Mid-derivation: an assistant turn in the newest block-bearing row issued a
  // tool call that has no matching result yet. Checking only the final block
  // misses parallel calls — an assistant row can emit several calls and only
  // some return, in which case the final row is a `tool` row and the model is
  // still waiting on its siblings (18.5% of assistant tool-calling rows here
  // carry 2+ calls, so this is the common case, not an edge case).
  if (hasPendingCall(messages)) {
    return "awaiting-result";
  }

  // Stuck: the last few tool calls are the same call repeated. Reminding a loop
  // adds noise to a trajectory that is not making progress.
  const calls = trailingToolCalls(messages, STUCK_REPEAT);
  if (calls.length >= STUCK_REPEAT) {
    const keys = calls.map(callKey);
    if (keys.every((key) => key === keys[0])) return "stuck";
  }

  // Resolved: the tail carries a settled close — the model spoke in text after
  // a tool result, i.e. it drew a conclusion rather than dispatching more work.
  // An error result is NOT a close: a failure is a reason to keep working.
  const lastBlock = lastBlocks[lastBlocks.length - 1];
  if (lastRole === "assistant" && lastBlock?.type === "text") {
    const priorResult = hasTrailingToolResult(messages);
    if (priorResult) return "resolved";
  }

  return "continuing";
}

// Whether the newest block-bearing row issued a tool call that no result has
// answered. Results are collected across the whole window first (a result can
// follow its call anywhere), then the newest row's calls are checked against
// that set. A call with no id is treated as pending — an unanswerable call is
// not evidence of a finished step.
function hasPendingCall(messages: Message[]): boolean {
  const resolved = new Set<string>();
  for (const message of messages) {
    for (const block of blocksOf(message)) {
      if (block.type === "tool-result" && block.id) resolved.add(block.id);
    }
  }
  // Walk back to the newest row that ISSUES a call, not merely the newest row
  // that carries blocks. In a partially-answered batch the newest block-bearing
  // row is the `tool` row holding the results that did return, so stopping there
  // would skip the assistant row above it and miss the siblings still pending.
  // Every call in that row is checked, not just the last: a batch can return in
  // any order, so the pending sibling may be any of them.
  for (let i = messages.length - 1; i >= 0; i--) {
    let issued = false;
    for (const block of blocksOf(messages[i])) {
      if (block.type !== "tool-call") continue;
      issued = true;
      if (!block.id || !resolved.has(block.id)) return true;
    }
    if (issued) return false;
  }
  return false;
}

// Whether any tool result appears in the recent tail, ignoring the final text
// block that may have followed it.
function hasTrailingToolResult(messages: Message[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const blocks = blocksOf(messages[i]);
    for (const block of blocks) {
      if (block.type === "tool-result") {
        // An errored result means the work did not close.
        return block.result?.type !== "error";
      }
    }
  }
  return false;
}

// Should a reminder be pushed for this window? Kept deliberately conservative —
// the reminder rides along on an existing message, but firing it constantly
// would recreate the very noise the design exists to avoid. Conditions, in
// order:
//   - there must be real content to compact (the same guard the tool uses);
//   - the reminder must not already be present (idempotence across steps, since
//     the hook sees a growing message list on every request);
//   - the RUBRIC must not suppress (mid-derivation or stuck — see tailClass);
//   - the window must have grown past the row threshold, which is a FLOOR under
//     the rubric rather than the trigger.
// The rubric is what the research calls for (SelfCompact: exposing the tool
// alone fires "at unhelpful moments or not at all"; the rubric is what makes
// firing well-timed). The row count alone was the content-agnostic threshold it
// criticises, so it is demoted to a floor: a short window is never reminded
// about, but a long one is only reminded about when the tail has settled.
export function shouldRemind(
  messages: Message[],
  floor = 0,
  threshold = REMINDER_ROW_THRESHOLD,
): boolean {
  if (!hasContentSince(messages)) return false;
  if (messages.some((message) => messageText(message).includes(REMINDER_MARKER))) {
    return false;
  }
  if (SUPPRESSING.has(tailClass(messages))) return false;
  const shape = windowShape(messages);
  if (shape.contentRows < threshold) return false;
  return true;
}

// The marker lets shouldRemind recognise its own prior injection. Without it the
// reminder would be appended again on every step, since the hook receives the
// whole conversation each time.
export const REMINDER_MARKER = "[context-tools]";

// The ledger the reminder carries when the shell can supply it: a count read
// from storage rather than from the window, so the number is an observation of
// what this session actually did, not a model estimate of it. `null` means the
// count was unavailable and is simply omitted.
export type ToolLedger = {
  completedToolCalls: number | null;
};

export function reminderText(messages: Message[], floor = 0, ledger?: ToolLedger): string {
  const shape = windowShape(messages);
  const compaction = lastCompaction(messages);
  const since = compaction ? "since the last checkpoint" : "and never checkpointed";
  const ledgerLine =
    ledger && ledger.completedToolCalls != null
      ? ` ${ledger.completedToolCalls} completed tool calls have run since the ` +
        `last reset (counted from storage, not from this window).`
      : "";
  return (
    `${REMINDER_MARKER} This window holds ${shape.contentRows} content rows in ` +
    `${shape.rows} total ${since}.${ledgerLine} If a unit of work has closed, ` +
    `call context_compact now to reset the baseline; when you do, make the ` +
    `summary carry a structured ledger — files written and edited, decisions ` +
    `made, threads left open — in the active voice, naming who did what. ` +
    `Anything the checkpoint drops is unrecoverable. If work is still in ` +
    `flight, ignore this. Occupancy is not the trigger and the auto threshold ` +
    `already covers the limit case — use context_report if you want the full ` +
    `picture.`
  );
}
