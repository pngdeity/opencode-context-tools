// context-tools — agent-callable tools for the conversation's own context.
//
// Motivation: the TUI shows occupancy and DCP's RPC exposes compression state,
// but neither is reachable from inside a session's tool loop. This plugin adds
// the missing agent-facing read (`context_report`) and the matching write
// (`context_compact`), plus a rubric-gated `session.hook("context")` reminder.
//
// Env: CONTEXT_TOOLS_DISABLE=1 suppresses both tools and the push hook.

import {
  readOccupancy,
  lastUsage,
  lastCompaction,
  compactDecision,
  refusalText,
  renderReport,
  compactAckId,
  modelLimit,
  shouldRemind,
  reminderText,
} from "./occupancy";

import { Database } from "bun:sqlite";

export function defaultConfigPath(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  const base = xdg ? xdg : `${process.env.HOME ?? ""}/.config`;
  return `${base}/opencode/context.jsonc`;
}

export type Config = { compactFloor: number };

export function stripComments(text: string): string {
  return text
    .replace(/"(?:\\.|[^"\\])*"|\/\/.*$/gm, (match) => (match.startsWith('"') ? match : ""))
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/,(\s*[}\]])/g, "$1");
}

export function parseConfig(text: string): Config {
  const fallback: Config = { compactFloor: 0 };
  try {
    const raw = stripComments(text);
    const parsed = JSON.parse(raw) as Partial<Config>;
    const floor = Number(parsed?.compactFloor);
    return { compactFloor: Number.isFinite(floor) && floor > 0 ? floor : 0 };
  } catch {
    return fallback;
  }
}

async function loadConfig(pluginOptions?: unknown): Promise<Config> {
  let config: Config = { compactFloor: 0 };
  try {
    const configPath =
      pluginOptions &&
      typeof pluginOptions === "object" &&
      typeof (pluginOptions as Record<string, unknown>).configPath === "string"
        ? ((pluginOptions as Record<string, unknown>).configPath as string)
        : defaultConfigPath();
    const file = Bun.file(configPath);
    if (file.size) {
      config = parseConfig(await file.text());
    }
  } catch {
    // Fallback to default
  }
  if (pluginOptions && typeof pluginOptions === "object" && !Array.isArray(pluginOptions)) {
    const optFloor = Number((pluginOptions as Record<string, unknown>).compactFloor);
    if (Number.isFinite(optFloor) && optFloor >= 0) {
      config = { compactFloor: optFloor };
    }
  }
  return config;
}

function failure(tool: string, error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return `${tool}: unavailable — ${reason || "unknown error"}. No change was made.`;
}

async function contextMessages(ctx: any, sessionID: string): Promise<any[]> {
  const result = await ctx.session.context({ sessionID });
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.data)) return result.data;
  return [];
}

let db: any = null;
function sessionStore(): any {
  if (db) return db;
  try {
    const path = `${process.env.HOME}/.local/share/opencode/opencode.db`;
    db = new Database(path, { readonly: true });
  } catch {
    db = null;
  }
  return db;
}

function toolCallCount(sessionID: string): number | null {
  const store = sessionStore();
  if (!store) return null;
  try {
    const cutoff = store
      .query(
        "SELECT COALESCE(MAX(time_created), 0) AS t FROM session_message WHERE session_id = ?1 AND type = ?2",
      )
      .get(sessionID, "compaction");
    const row = store
      .query(
        "SELECT COUNT(*) AS n FROM session_message sm, " +
          "json_each(json_extract(sm.data, '$.content')) b " +
          "WHERE sm.session_id = ?1 AND sm.time_created > ?2 " +
          "AND json_extract(b.value, '$.type') = 'tool' " +
          "AND json_extract(b.value, '$.state.status') = 'completed'",
      )
      .get(sessionID, cutoff?.t ?? 0);
    return typeof row?.n === "number" ? row.n : null;
  } catch {
    return null;
  }
}

export function eventMessages(event: any): any[] {
  const messages = event?.messages;
  if (!Array.isArray(messages)) return [];
  return messages.map((message: any) => ({
    role: message?.role ?? message?.type,
    content: message?.content,
  }));
}

export function injectReminder(event: any, text: string): void {
  const messages = event?.messages;
  if (!Array.isArray(messages) || messages.length === 0) return;
  const last = messages[messages.length - 1];
  if (!last || (last.role !== "user" && last.role !== "assistant")) return;

  if (typeof last.content === "string") {
    last.content = `${last.content}\n\n${text}`;
    return;
  }
  if (Array.isArray(last.content)) {
    last.content.push({ type: "text", text });
    return;
  }
  last.content = text;
}

export default {
  id: "context-tools",
  setup: async (ctx: any) => {
    if (process.env.CONTEXT_TOOLS_DISABLE === "1" || ctx?.options?.disabled === true) return;

    if (!ctx?.tool?.transform) {
      console.warn("[context-tools] ctx.tool.transform unavailable — tools not registered");
      return;
    }

    const config = await loadConfig(ctx?.options);

    ctx.tool.transform((editor: any) => {
      editor.namespace?.({
        name: "context",
        description:
          "Inspect and act on this session's context window: occupancy, the " +
          "size of the last checkpoint, and how far the window has grown since " +
          "it.",
      });

      editor.add({
        name: "context_report",
        description:
          "Report this session's context window: occupancy (tokens used vs the " +
          "model's context limit), the size of the last compaction checkpoint, " +
          "and how many rows the window has accumulated since it. Read-only. " +
          "Occupancy tells you how close the limit is; the checkpoint and row " +
          "count tell you how much settled work the window is carrying.",
        options: { codemode: false },
        input: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        execute: async (_input: any, context: any) => {
          const sessionID = context?.sessionID;
          if (!sessionID) return { content: "context_report: no session id on the tool context." };

          let messages: any[];
          let limit: number | null;
          try {
            messages = await contextMessages(ctx, sessionID);
            limit = await modelLimit(ctx, lastUsage(messages)?.model);
          } catch (error) {
            return { content: failure("context_report", error) };
          }

          return {
            content: renderReport({
              messages,
              occupancy: readOccupancy(messages, limit),
              compaction: lastCompaction(messages),
              floor: config.compactFloor,
              completedToolCalls: toolCallCount(sessionID),
            }).join("\n"),
          };
        },
      });

      editor.add({
        name: "context_compact",
        description:
          "Compact this session's context now (native compaction, same as " +
          "`/compact`; the resulting summary lands at the next step boundary). " +
          "Call it when a unit of work has closed and the window is carrying " +
          "settled history — not merely because occupancy is high; the auto " +
          "threshold already covers that. Before you call it, make sure the " +
          "checkpoint will carry a structured tool-use ledger: the files you " +
          "wrote and edited, the decisions you made, and the threads you left " +
          "open, in the active voice naming who did what. Anything the " +
          "checkpoint drops is unrecoverable, and without the ledger you will " +
          "later be unable to tell your own writes from anyone else's. Refuses " +
          "when the active window holds no content to summarize, or when " +
          "occupancy is below the configured floor. Takes no arguments.",
        options: { codemode: false },
        input: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        execute: async (_input: any, context: any) => {
          const sessionID = context?.sessionID;
          if (!sessionID) return { content: "context_compact: no session id on the tool context." };

          let messages: any[];
          let limit: number | null;
          try {
            messages = await contextMessages(ctx, sessionID);
            limit = await modelLimit(ctx, lastUsage(messages)?.model);
          } catch (error) {
            return { content: failure("context_compact", error) };
          }

          const decision = compactDecision(messages, config.compactFloor, limit);
          const refusal = refusalText("context_compact", decision);
          if (refusal) return { content: refusal };

          let admitted: any;
          try {
            admitted = await ctx.session.compact({ sessionID });
          } catch (error) {
            return { content: failure("context_compact", error) };
          }

          const id = compactAckId(admitted);
          if (!id) {
            return {
              content:
                "context_compact: the server did not return a recognizable " +
                "compaction acknowledgment, so this call is reported as NOT " +
                "admitted. Do not retry blindly; check the session's context.",
            };
          }

          return {
            content:
              `context_compact: admitted (id ${id}). The compaction steers and runs ` +
              "at the next step boundary; its summary lands with reason 'manual'. " +
              "The window will restart from that checkpoint, so anything not " +
              "already captured in files or notes should be recorded first.",
          };
        },
      });
    });

    if (typeof ctx?.session?.hook === "function") {
      try {
        ctx.session.hook("context", async (event: any) => {
          try {
            const messages = eventMessages(event);
            if (!shouldRemind(messages, config.compactFloor)) return;
            const ledger = { completedToolCalls: toolCallCount(event?.sessionID) };
            injectReminder(event, reminderText(messages, config.compactFloor, ledger));
          } catch {
            // A hook that throws would break the model's request. Stay silent.
          }
        });
      } catch (error) {
        console.warn("[context-tools] session.hook unavailable — push disabled", error);
      }
    }
  },
};
