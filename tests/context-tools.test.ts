import { afterEach, describe, expect, test } from "bun:test";
import contextTools, { eventMessages, injectReminder, parseConfig } from "../src/index";

describe("parseConfig", () => {
  test("parses JSONC compactFloor", () => {
    expect(parseConfig('// comment\n{"compactFloor": 250000,}')).toEqual({
      compactFloor: 250000,
    });
  });

  test("falls back to 0 on invalid or negative values", () => {
    expect(parseConfig('{"compactFloor": -10}')).toEqual({ compactFloor: 0 });
    expect(parseConfig("not json")).toEqual({ compactFloor: 0 });
  });
});

describe("eventMessages and injectReminder", () => {
  test("normalizes event.messages", () => {
    expect(
      eventMessages({
        messages: [
          { role: "user", content: "hello" },
          { type: "assistant", content: [{ type: "text", text: "world" }] },
        ],
      }),
    ).toEqual([
      { role: "user", content: "hello" },
      { role: "assistant", content: [{ type: "text", text: "world" }] },
    ]);
  });

  test("appends reminder to string and array content", () => {
    const ev1 = { messages: [{ role: "user", content: "hi" }] };
    injectReminder(ev1, "[context-tools] reminder");
    expect(ev1.messages[0].content).toBe("hi\n\n[context-tools] reminder");

    const ev2 = { messages: [{ role: "assistant", content: [{ type: "text", text: "a" }] }] };
    injectReminder(ev2, "b");
    expect(ev2.messages[0].content).toEqual([
      { type: "text", text: "a" },
      { type: "text", text: "b" },
    ]);
  });
});

describe("setup gate", () => {
  const orig = process.env.CONTEXT_TOOLS_DISABLE;

  afterEach(() => {
    if (orig === undefined) delete process.env.CONTEXT_TOOLS_DISABLE;
    else process.env.CONTEXT_TOOLS_DISABLE = orig;
  });

  test("CONTEXT_TOOLS_DISABLE=1 skips registration", async () => {
    process.env.CONTEXT_TOOLS_DISABLE = "1";
    const added: string[] = [];
    await contextTools.setup({
      tool: { transform: (fn: any) => fn({ add: (s: any) => added.push(s.name) }) },
    });
    expect(added).toEqual([]);
  });

  test("registers context_report and context_compact when enabled", async () => {
    delete process.env.CONTEXT_TOOLS_DISABLE;
    const added: string[] = [];
    await contextTools.setup({
      tool: {
        transform: (fn: any) => fn({ namespace: () => {}, add: (s: any) => added.push(s.name) }),
      },
    });
    expect(added.sort()).toEqual(["context_compact", "context_report"]);
  });

  test("every registered tool invokes without a ReferenceError", async () => {
    delete process.env.CONTEXT_TOOLS_DISABLE;
    const added: any[] = [];
    await contextTools.setup({
      tool: {
        transform: (fn: any) => fn({ namespace: () => {}, add: (s: any) => added.push(s) }),
      },
      session: { context: async () => [] },
    });

    for (const tool of added) {
      const result = await tool.execute({}, { sessionID: "ses_unused" });
      expect(String(result?.content)).not.toContain("is not defined");
    }
  });

  test("every registered tool survives a real context path", async () => {
    delete process.env.CONTEXT_TOOLS_DISABLE;
    const added: any[] = [];
    const messages = [
      { type: "user", content: "hello" },
      { type: "assistant", content: "hi", tokens: { input: 900, cached: 0 }, model: {} },
    ];
    let compacts = 0;
    await contextTools.setup({
      tool: {
        transform: (fn: any) => fn({ namespace: () => {}, add: (s: any) => added.push(s) }),
      },
      session: {
        context: async () => messages,
        compact: async () => {
          compacts += 1;
          return {};
        },
      },
      model: { list: async () => [] },
    } as any);

    for (const tool of added) {
      const result = await tool.execute({}, { sessionID: "ses_unused" });
      expect(String(result?.content)).not.toContain("is not defined");
      expect(String(result?.content)).not.toContain("failed");
    }
    expect(compacts).toBeLessThanOrEqual(1);
  });

  test("every registered tool survives a context with no compact or model", async () => {
    delete process.env.CONTEXT_TOOLS_DISABLE;
    const added: any[] = [];
    const messages = [
      { type: "user", content: "hello" },
      { type: "assistant", content: "hi", tokens: { input: 900, cached: 0 }, model: {} },
    ];
    await contextTools.setup({
      tool: {
        transform: (fn: any) => fn({ namespace: () => {}, add: (s: any) => added.push(s) }),
      },
      session: { context: async () => messages },
    } as any);

    for (const tool of added) {
      const result = await tool.execute({}, { sessionID: "ses_unused" });
      expect(String(result?.content)).not.toContain("is not defined");
    }
  });
});
