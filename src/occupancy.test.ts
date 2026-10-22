import { test, expect } from "bun:test";

import {
  occupancyOf,
  lastUsage,
  readOccupancy,
  lastCompaction,
  hasContentSince,
  windowShape,
  textLength,
  compactAckId,
  compactDecision,
  refusalText,
  renderReport,
  formatTokens,
  shouldRemind,
  reminderText,
  messageText,
  roleOf,
  blocksOf,
  tailClass,
  STUCK_REPEAT,
  REMINDER_MARKER,
} from "./occupancy";

test("occupancyOf sums input + cache.read + cache.write + output", () => {
  expect(occupancyOf({ input: 100, output: 5, cache: { read: 900, write: 0 } })).toBe(1005);
});

test("occupancyOf tolerates missing fields", () => {
  expect(occupancyOf({})).toBe(0);
  expect(occupancyOf({ input: 7 })).toBe(7);
});

test("lastUsage picks the newest message carrying token usage", () => {
  const messages = [
    { type: "assistant", tokens: { input: 1, output: 1 } },
    { type: "user" },
    { type: "assistant", tokens: { input: 9, output: 2 } },
  ];
  expect(lastUsage(messages)?.tokens.input).toBe(9);
});

test("lastUsage returns null when no message carries usage", () => {
  expect(lastUsage([{ type: "user" }, { type: "synthetic" }])).toBeNull();
});

test("readOccupancy reports used/input/cached and null limit without a budget", () => {
  const messages = [
    { type: "assistant", tokens: { input: 10, output: 4, cache: { read: 86, write: 0 } } },
  ];
  expect(readOccupancy(messages)).toEqual({
    used: 100,
    limit: null,
    percent: null,
    input: 10,
    cached: 86,
  });
});

test("readOccupancy computes limit and percent when a budget is given", () => {
  const messages = [{ type: "assistant", tokens: { input: 25, output: 25 } }];
  expect(readOccupancy(messages, 200)).toEqual({
    used: 50,
    limit: 200,
    percent: 25,
    input: 25,
    cached: undefined,
  });
});

test("readOccupancy treats a non-positive budget as no limit", () => {
  const messages = [{ type: "assistant", tokens: { input: 5, output: 5 } }];
  expect(readOccupancy(messages, 0)?.percent).toBeNull();
  expect(readOccupancy(messages, 0)?.limit).toBeNull();
});

test("readOccupancy is null without usage", () => {
  expect(readOccupancy([])).toBeNull();
});

test("lastCompaction finds a compaction row", () => {
  const messages = [
    { type: "compaction", status: "completed", reason: "manual", time: { created: 42 } },
    { type: "assistant", tokens: { input: 1, output: 1 } },
  ];
  expect(lastCompaction(messages)).toEqual({
    status: "completed",
    reason: "manual",
    createdAt: 42,
    summaryChars: 0,
    recentChars: 0,
  });
});

test("lastCompaction reports the checkpoint's declared summary/recent sizes", () => {
  const messages = [
    {
      type: "compaction",
      status: "completed",
      reason: "manual",
      time: { created: 1 },
      summary: "0123456789",
      recent: "abc",
    },
  ];
  expect(lastCompaction(messages)).toEqual({
    status: "completed",
    reason: "manual",
    createdAt: 1,
    summaryChars: 10,
    recentChars: 3,
  });
});

test("lastCompaction counts a non-string summary via its serialized form", () => {
  const messages = [{ type: "compaction", summary: { a: 1 } }];
  expect(lastCompaction(messages)?.summaryChars).toBe(7);
});

test("lastCompaction is null when absent", () => {
  expect(lastCompaction([{ type: "assistant" }])).toBeNull();
});

test("windowShape counts rows and content rows since the reset", () => {
  const shape = windowShape([
    { type: "compaction" },
    { type: "idle" },
    { type: "user" },
    { type: "assistant" },
    { type: "synthetic" },
  ]);
  expect(shape).toEqual({ rows: 5, contentRows: 3 });
});

test("windowShape is zero for an empty or bookkeeping-only window", () => {
  expect(windowShape([])).toEqual({ rows: 0, contentRows: 0 });
  expect(windowShape([{ type: "compaction" }, { type: "idle" }])).toEqual({
    rows: 2,
    contentRows: 0,
  });
});

test("textLength handles absent, string, and structured values", () => {
  expect(textLength(undefined)).toBe(0);
  expect(textLength(null)).toBe(0);
  expect(textLength("abcd")).toBe(4);
  expect(textLength([1, 2])).toBe(5);
});

test("compactAckId reads the verified {data: {...}} envelope", () => {
  expect(
    compactAckId({
      data: { id: "msg_1", sessionID: "ses_1", type: "compaction", delivery: "steer" },
    }),
  ).toBe("msg_1");
});

test("compactAckId accepts a bare inner object as a fallback", () => {
  expect(compactAckId({ id: "msg_2", type: "compaction" })).toBe("msg_2");
});

test("compactAckId refuses a wrong type — no false admission", () => {
  expect(compactAckId({ data: { id: "msg_3", type: "user" } })).toBeNull();
  expect(compactAckId({ data: { id: "msg_4", type: "synthetic" } })).toBeNull();
});

test("compactAckId refuses a missing or empty id", () => {
  expect(compactAckId({ data: { type: "compaction" } })).toBeNull();
  expect(compactAckId({ data: { id: "", type: "compaction" } })).toBeNull();
  expect(compactAckId({ data: { id: 7, type: "compaction" } })).toBeNull();
});

test("compactAckId tolerates null, undefined, and non-object responses", () => {
  expect(compactAckId(null)).toBeNull();
  expect(compactAckId(undefined)).toBeNull();
  expect(compactAckId("ok")).toBeNull();
  expect(compactAckId({})).toBeNull();
});

test("hasContentSince is true for any content row, false for bookkeeping only", () => {
  expect(hasContentSince([{ type: "assistant", tokens: { output: 3 } }])).toBe(true);
  expect(hasContentSince([{ type: "user" }])).toBe(true);
  expect(hasContentSince([{ type: "synthetic" }])).toBe(true);
  expect(hasContentSince([{ type: "shell" }])).toBe(true);
  // A tool-call-only assistant turn (output 0) followed by tool output is
  // still compactable — the regression this guard fixes.
  expect(
    hasContentSince([
      { type: "user" },
      { type: "assistant", tokens: { output: 0 } },
      { type: "synthetic" },
    ]),
  ).toBe(true);
  expect(hasContentSince([{ type: "compaction", status: "completed" }])).toBe(false);
  expect(hasContentSince([{ type: "compaction" }, { type: "idle" }])).toBe(false);
  expect(hasContentSince([])).toBe(false);
});

test("formatTokens abbreviates and handles undefined", () => {
  expect(formatTokens(undefined)).toBe("?");
  expect(formatTokens(999)).toBe("999");
  expect(formatTokens(1500)).toBe("1.5K");
  expect(formatTokens(2_500_000)).toBe("2.50M");
});

// ---- compactDecision (the write decision, pure) --------------------------

test("compactDecision admits a content-bearing window above the floor", () => {
  const messages = [
    { type: "compaction" },
    { type: "assistant", tokens: { input: 200_000, cache: { read: 500_000 } } },
  ];
  expect(compactDecision(messages, 100_000)).toEqual({ kind: "admit" });
});

test("compactDecision refuses an empty window on content grounds", () => {
  const decision = compactDecision([{ type: "compaction" }, { type: "idle" }], 0);
  expect(decision).toEqual({ kind: "refuse", reason: "no-content", used: 0, floor: 0 });
});

test("compactDecision refuses below the floor and reports the used value", () => {
  const messages = [{ type: "assistant", tokens: { input: 1000, cache: { read: 4000 } } }];
  expect(compactDecision(messages, 100_000)).toEqual({
    kind: "refuse",
    reason: "below-floor",
    used: 5000,
    floor: 100_000,
  });
});

test("compactDecision checks content before the floor", () => {
  // Empty window AND below a high floor: the content reason wins, because an
  // empty window has no occupancy at all and the order is fixed in the core.
  const decision = compactDecision([{ type: "compaction" }], 1_000_000);
  expect(decision.kind).toBe("refuse");
  expect(decision.kind === "refuse" && decision.reason).toBe("no-content");
});

test("compactDecision treats floor 0 as inert", () => {
  const messages = [{ type: "user" }]; // content, but no token usage at all
  expect(compactDecision(messages, 0)).toEqual({ kind: "admit" });
});

// ---- refusalText ---------------------------------------------------------

test("refusalText renders nothing for an admit decision", () => {
  expect(refusalText("context_compact", { kind: "admit" })).toBeNull();
});

test("refusalText phrases the no-content refusal", () => {
  const text = refusalText("context_compact", {
    kind: "refuse",
    reason: "no-content",
    used: 0,
    floor: 0,
  });
  expect(text).toContain("no content to summarize");
});

test("refusalText phrases the below-floor refusal with both numbers", () => {
  const text = refusalText("context_compact", {
    kind: "refuse",
    reason: "below-floor",
    used: 5000,
    floor: 100_000,
  });
  expect(text).toContain("5.0K");
  expect(text).toContain("100.0K");
});

// ---- renderReport (the report, pure) -------------------------------------

test("renderReport leads with window shape and demotes occupancy", () => {
  const lines = renderReport({
    messages: [
      { type: "compaction", status: "completed", reason: "manual", time: { created: 1 } },
      { type: "user" },
      { type: "assistant", tokens: { input: 100, cache: { read: 900 }, output: 10 } },
    ],
    occupancy: readOccupancy(
      [{ type: "assistant", tokens: { input: 100, cache: { read: 900 }, output: 10 } }],
      1000,
    ),
    compaction: lastCompaction([
      { type: "compaction", status: "completed", reason: "manual", time: { created: 1 } },
    ]),
    floor: 0,
  });
  expect(lines[0]).toBe("window shape: 2 content rows in 3 total since the last reset");
  expect(lines[1]).toContain("last checkpoint: completed (manual)");
  expect(lines[2]).toContain("occupancy (limit signal): 1.0K / 1.0K (101%)");
  expect(lines.at(-1)).toContain("compact when a unit of work closes");
});

test("renderReport says never-compacted and handles absent occupancy", () => {
  const lines = renderReport({
    messages: [{ type: "user" }],
    occupancy: null,
    compaction: null,
    floor: 0,
  });
  expect(lines.some((l) => l.includes("last checkpoint: none"))).toBe(true);
  expect(lines.some((l) => l.includes("occupancy: unavailable"))).toBe(true);
  expect(lines.some((l) => l === "compact floor: none (0)")).toBe(true);
});

test("renderReport prints the floor when one is configured", () => {
  const lines = renderReport({
    messages: [{ type: "user" }],
    occupancy: null,
    compaction: null,
    floor: 250_000,
  });
  expect(lines.some((l) => l === "compact floor: 250.0K occupancy tokens")).toBe(true);
});

test("renderReport flags an empty window as not compactable", () => {
  const lines = renderReport({
    messages: [{ type: "compaction" }, { type: "idle" }],
    occupancy: null,
    compaction: null,
    floor: 0,
  });
  expect(lines.some((l) => l.includes("none (nothing to summarize)"))).toBe(true);
});

// ---- push reminder ----

function rows(n: number, type = "assistant"): any[] {
  return Array.from({ length: n }, () => ({ type }));
}

test("shouldRemind is false for an empty or bookkeeping-only window", () => {
  expect(shouldRemind([])).toBe(false);
  expect(shouldRemind([{ type: "compaction" }, { type: "idle" }])).toBe(false);
});

test("shouldRemind is false below the row threshold", () => {
  expect(shouldRemind(rows(10))).toBe(false);
});

test("shouldRemind is true once the window is long enough", () => {
  expect(shouldRemind(rows(200))).toBe(true);
});

test("shouldRemind is false when its own reminder is already present", () => {
  // The shape that actually occurs: text lives in `content`, never in a `text`
  // field (verified against both `session.context` columns and the hook's
  // provider-facing messages). A string content and an array of text blocks are
  // both real forms and both must suppress.
  const asString: any[] = rows(200);
  asString.push({ type: "assistant", content: `${REMINDER_MARKER} already said this` });
  expect(shouldRemind(asString)).toBe(false);

  const asBlocks: any[] = rows(200);
  asBlocks.push({
    type: "assistant",
    content: [{ type: "text", text: `prefix ${REMINDER_MARKER} suffix` }],
  });
  expect(shouldRemind(asBlocks)).toBe(false);

  // A `text` field is NOT a shape we receive; the old check keyed on it and
  // therefore never suppressed (26 injections across 26 steps in the field).
  const wrongShape: any[] = rows(200);
  wrongShape.push({ type: "assistant", text: `${REMINDER_MARKER} unreachable` });
  expect(shouldRemind(wrongShape)).toBe(true);
});

test("messageText flattens both content shapes and ignores noise", () => {
  expect(messageText({ content: "plain" })).toBe("plain");
  expect(
    messageText({
      content: [{ type: "text", text: "a" }, { type: "tool" }, { type: "text", text: "b" }],
    }),
  ).toBe("ab");
  expect(messageText({ content: ["x", "y"] })).toBe("xy");
  expect(messageText({})).toBe("");
  expect(messageText(undefined)).toBe("");
  expect(messageText(null)).toBe("");
  expect(messageText({ content: 42 })).toBe("");
});

test("shouldRemind honours a custom threshold", () => {
  expect(shouldRemind(rows(200), 0, 500)).toBe(false);
  expect(shouldRemind(rows(200), 0, 50)).toBe(true);
});

test("reminderText names the row count, the tool, and the marker", () => {
  const text = reminderText(rows(200));
  expect(text).toContain(REMINDER_MARKER);
  expect(text).toContain("200 content rows");
  expect(text).toContain("context_compact");
  expect(text).toContain("context_report");
});

test("reminderText distinguishes a never-compacted window", () => {
  expect(reminderText(rows(200))).toContain("never checkpointed");
  const withCheckpoint = [{ type: "compaction", status: "completed" }, ...rows(200)];
  expect(reminderText(withCheckpoint)).toContain("since the last checkpoint");
});

// ---- the firing rubric ---------------------------------------------------

// The hook's provider-facing vocabulary: role + typed content blocks.
function assistantWith(blocks: any[]): any {
  return { role: "assistant", content: blocks };
}
function toolResult(name: string, type: "text" | "error" = "text"): any {
  return { role: "tool", content: [{ type: "tool-result", id: "c1", name, result: { type } }] };
}
function toolCall(name: string, input: any = {}): any {
  return { role: "assistant", content: [{ type: "tool-call", id: "c1", name, input }] };
}

test("roleOf reads either vocabulary", () => {
  expect(roleOf({ role: "assistant" })).toBe("assistant");
  expect(roleOf({ type: "user" })).toBe("user");
  expect(roleOf({})).toBeUndefined();
  expect(roleOf(undefined)).toBeUndefined();
});

test("blocksOf returns typed blocks and ignores strings and absent content", () => {
  expect(blocksOf({ content: [{ type: "text", text: "a" }] }).length).toBe(1);
  expect(blocksOf({ content: "a string" })).toEqual([]);
  expect(blocksOf({})).toEqual([]);
  expect(blocksOf(undefined)).toEqual([]);
});

test("tailClass detects a call awaiting its result (mid-derivation)", () => {
  const messages = [...rows(200), toolCall("shell", { command: "ls" })];
  expect(tailClass(messages)).toBe("awaiting-result");
});

test("tailClass does not call a finished call awaiting", () => {
  const messages = [...rows(200), toolCall("shell", { command: "ls" }), toolResult("shell")];
  expect(tailClass(messages)).not.toBe("awaiting-result");
});

test("tailClass detects a repeated identical call as stuck", () => {
  const same = () => toolCall("read", { path: "/x" });
  // Ends on a RESULT, not a pending call — otherwise awaiting-result wins by
  // precedence, which is correct and is covered by its own test. Three repeats
  // is STUCK_REPEAT.
  const messages = [
    ...rows(200),
    same(),
    toolResult("read"),
    same(),
    toolResult("read"),
    same(),
    toolResult("read"),
  ];
  expect(tailClass(messages)).toBe("stuck");
});

test("tailClass does not call varied calls stuck", () => {
  const messages = [
    ...rows(200),
    toolCall("read", { path: "/a" }),
    toolResult("read"),
    toolCall("read", { path: "/b" }),
    toolResult("read"),
    toolCall("read", { path: "/c" }),
  ];
  expect(tailClass(messages)).not.toBe("stuck");
});

test("tailClass detects a settled close as resolved", () => {
  const messages = [
    ...rows(200),
    toolCall("shell", { command: "bun test" }),
    toolResult("shell"),
    assistantWith([{ type: "text", text: "All tests pass." }]),
  ];
  expect(tailClass(messages)).toBe("resolved");
});

test("tailClass does not treat an errored result as a close", () => {
  const messages = [
    ...rows(200),
    toolCall("shell", { command: "bun test" }),
    toolResult("shell", "error"),
    assistantWith([{ type: "text", text: "That failed; retrying." }]),
  ];
  expect(tailClass(messages)).not.toBe("resolved");
});

test("tailClass leaves an ordinary tool-bearing tail continuing", () => {
  expect(tailClass(rows(200))).toBe("continuing");
});

// ---- parallel tool calls (the id-matching regression) ---------------------
//
// An assistant turn can emit SEVERAL calls; only some return. The final row is
// then a `tool` row, so a check that inspects only the last block calls this
// finished and the reminder fires mid-derivation. Measured on the live database:
// 6,386 of 34,471 assistant tool-calling rows (18.5%) carry 2+ calls, so this
// is the common shape, not an edge case. The helpers above hardcode a single id,
// which cannot express it — these do.

function multiCall(calls: Array<{ id: string; name: string; input?: any }>): any {
  return {
    role: "assistant",
    content: calls.map((call) => ({
      type: "tool-call",
      id: call.id,
      name: call.name,
      input: call.input ?? {},
    })),
  };
}
function resultFor(id: string, name: string, type: "text" | "error" = "text"): any {
  return { role: "tool", content: [{ type: "tool-result", id, name, result: { type } }] };
}

test("tailClass treats a partially-answered parallel batch as awaiting", () => {
  const messages = [
    ...rows(200),
    multiCall([
      { id: "a", name: "read", input: { p: 1 } },
      { id: "b", name: "grep", input: { q: "z" } },
    ]),
    resultFor("a", "read"),
  ];
  // The old single-block check returned "continuing" here and the reminder fired
  // while the model was still waiting on call b.
  expect(tailClass(messages)).toBe("awaiting-result");
  expect(shouldRemind(messages)).toBe(false);
});

test("tailClass treats a fully-answered parallel batch as settled", () => {
  const messages = [
    ...rows(200),
    multiCall([
      { id: "a", name: "read", input: { p: 1 } },
      { id: "b", name: "grep", input: { q: "z" } },
    ]),
    resultFor("a", "read"),
    resultFor("b", "grep"),
  ];
  expect(tailClass(messages)).not.toBe("awaiting-result");
});

test("tailClass sees a pending call that is NOT the batch's last", () => {
  // The mirror of the case above, and the one a single-call check misses: the
  // results arrive out of order, so `b` is answered while `a` is still pending.
  // Scanning only the newest call would call this finished and fire mid-derivation.
  const messages = [
    ...rows(200),
    multiCall([
      { id: "a", name: "read", input: { p: 1 } },
      { id: "b", name: "grep", input: { q: "z" } },
    ]),
    resultFor("b", "grep"),
  ];
  expect(tailClass(messages)).toBe("awaiting-result");
  expect(shouldRemind(messages)).toBe(false);
});

test("tailClass sees a pending call in a batch answered in reverse order", () => {
  // Three calls, answered newest-first: both remaining siblings are pending.
  const messages = [
    ...rows(200),
    multiCall([
      { id: "x", name: "read", input: { p: 1 } },
      { id: "y", name: "read", input: { p: 2 } },
      { id: "z", name: "read", input: { p: 3 } },
    ]),
    resultFor("z", "read"),
    resultFor("y", "read"),
  ];
  expect(tailClass(messages)).toBe("awaiting-result");
  expect(shouldRemind(messages)).toBe(false);
});

test("tailClass treats an unidentified call as pending, not finished", () => {
  // A call with no id cannot be matched to a result, so it is not evidence of a
  // completed step.
  const messages = [
    ...rows(200),
    { role: "assistant", content: [{ type: "tool-call", name: "read" }] },
  ];
  expect(tailClass(messages)).toBe("awaiting-result");
});

test("shouldRemind suppresses while the model awaits a result", () => {
  const messages = [...rows(200), toolCall("shell", { command: "ls" })];
  expect(shouldRemind(messages)).toBe(false);
});

test("shouldRemind suppresses a stuck loop", () => {
  const same = () => toolCall("read", { path: "/x" });
  const messages = [
    ...rows(200),
    same(),
    toolResult("read"),
    same(),
    toolResult("read"),
    same(),
    toolResult("read"),
  ];
  expect(shouldRemind(messages)).toBe(false);
});

test("shouldRemind fires on a resolved tail above the floor", () => {
  const messages = [
    ...rows(200),
    toolCall("shell", { command: "bun test" }),
    toolResult("shell"),
    assistantWith([{ type: "text", text: "Done." }]),
  ];
  expect(shouldRemind(messages)).toBe(true);
});

test("the row count is a floor, not the trigger: a resolved SHORT window stays quiet", () => {
  const messages = [
    { role: "user" },
    toolCall("shell", { command: "bun test" }),
    toolResult("shell"),
    assistantWith([{ type: "text", text: "Done." }]),
  ];
  expect(shouldRemind(messages)).toBe(false);
});

test("STUCK_REPEAT is the repeat count the classifier uses", () => {
  expect(STUCK_REPEAT).toBe(3);
});

// ---- the out-of-band ledger line -----------------------------------------

test("reminderText includes the completed-tool-call count when supplied", () => {
  const text = reminderText(rows(200), 0, { completedToolCalls: 412 });
  expect(text).toContain("412 completed tool calls");
  expect(text).toContain("counted from storage");
});

test("reminderText omits the ledger line when the count is unavailable", () => {
  expect(reminderText(rows(200), 0, { completedToolCalls: null })).not.toContain(
    "completed tool calls have run",
  );
  expect(reminderText(rows(200))).not.toContain("completed tool calls have run");
});

test("reminderText always states the ledger requirement for the checkpoint", () => {
  expect(reminderText(rows(200))).toContain("structured ledger");
  expect(reminderText(rows(200))).toContain("active voice");
});

test("renderReport prints the out-of-band work line when available", () => {
  const lines = renderReport({
    messages: [{ type: "user" }],
    occupancy: null,
    compaction: null,
    floor: 0,
    completedToolCalls: 77,
  });
  expect(lines.some((l) => l.includes("77 completed tool calls"))).toBe(true);
  expect(lines.some((l) => l.includes("out-of-band"))).toBe(true);
});

test("renderReport omits the work line when the count is unavailable", () => {
  const lines = renderReport({
    messages: [{ type: "user" }],
    occupancy: null,
    compaction: null,
    floor: 0,
    completedToolCalls: null,
  });
  expect(lines.some((l) => l.includes("completed tool calls"))).toBe(false);
});

// ---- the role vocabulary, through the whole pipeline ---------------------
//
// Regression: windowShape and hasContentSince were written before the hook's
// `role` vocabulary existed and filtered on `type` only. A hook-shaped row (which
// carries `role`, never `type`) therefore counted as ZERO content rows, so
// shouldRemind returned false on real windows even when the rubric said resolved.
// These tests use ONLY the hook shape, end to end, so the mismatch cannot hide.

test("windowShape counts hook-shaped rows that carry role, not type", () => {
  const hookRows = [
    { role: "compaction", content: [] },
    { role: "assistant", content: [{ type: "text", text: "a" }] },
    { role: "tool", content: [{ type: "tool-result", id: "c", name: "shell" }] },
    { role: "user", content: "hi" },
  ];
  expect(windowShape(hookRows)).toEqual({ rows: 4, contentRows: 3 });
});

test("hasContentSince sees hook-shaped content rows", () => {
  expect(hasContentSince([{ role: "assistant", content: [] }])).toBe(true);
  expect(hasContentSince([{ role: "compaction" }, { role: "idle" }])).toBe(false);
});

test("shouldRemind fires on a long HOOK-shaped window with a resolved tail", () => {
  const messages: any[] = [{ role: "compaction", content: [] }];
  for (let i = 0; i < 200; i++) {
    messages.push({ role: "assistant", content: [{ type: "text", text: "step" }] });
  }
  messages.push({
    role: "assistant",
    content: [{ type: "tool-call", id: "c1", name: "shell", input: { command: "bun test" } }],
  });
  messages.push({
    role: "tool",
    content: [{ type: "tool-result", id: "c1", name: "shell", result: { type: "text" } }],
  });
  messages.push({ role: "assistant", content: [{ type: "text", text: "All tests pass." }] });
  expect(tailClass(messages)).toBe("resolved");
  expect(shouldRemind(messages)).toBe(true);
});

test("shouldRemind suppresses a long HOOK-shaped window mid-derivation", () => {
  const messages: any[] = [];
  for (let i = 0; i < 200; i++) {
    messages.push({ role: "assistant", content: [{ type: "text", text: "step" }] });
  }
  messages.push({
    role: "assistant",
    content: [{ type: "tool-call", id: "c2", name: "read", input: { path: "/x" } }],
  });
  expect(tailClass(messages)).toBe("awaiting-result");
  expect(shouldRemind(messages)).toBe(false);
});
