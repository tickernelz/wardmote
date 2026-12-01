import { describe, expect, it } from "vitest";
import {
  ISSUE_LIVE_PROGRESS_MAX_ACTIVITY,
  ISSUE_LIVE_PROGRESS_MAX_TODO_TASKS,
  ISSUE_LIVE_PROGRESS_TODO_CONTENT_CHARS,
  ISSUE_LIVE_PROGRESS_TODO_PHASE_CHARS,
  ISSUE_LIVE_PROGRESS_TOOL_NAME_CHARS,
  issueLiveProgressSchema,
} from "@tickernelz/wardmote-shared";
import { summarizeRunLogTail } from "./issue-live-progress.js";

function line(ts: string, event: Record<string, unknown> | string, stream = "stdout") {
  return `${JSON.stringify({ ts, stream, chunk: typeof event === "string" ? event : JSON.stringify(event) })}\n`;
}

function at(second: number) {
  return new Date(Date.UTC(2026, 11, 1, 3, 0, second)).toISOString();
}

describe("summarizeRunLogTail", () => {
  it("ignores a trailing line that is still being written", () => {
    const complete = line(at(1), { type: "turn_start" });
    const partial = line(at(2), { type: "agent_end" }).slice(0, 40);

    const summary = summarizeRunLogTail(complete + partial);

    expect(summary.entries).toEqual([{ ts: at(1), kind: "turn_start" }]);
    expect(summary.lastLogAt?.toISOString()).toBe(at(1));
  });

  it("collapses consecutive identical events into the newest timestamp", () => {
    const content =
      line(at(1), { type: "message_update" }) +
      line(at(2), { type: "message_update" }) +
      line(at(3), { type: "tool_execution_start", toolCallId: "call_1", toolName: "bash", args: {} }) +
      line(at(4), { type: "tool_execution_update", toolCallId: "call_1", toolName: "bash", args: {} }) +
      line(at(5), { type: "tool_execution_update", toolCallId: "call_1", toolName: "bash", args: {} }) +
      line(at(6), { type: "tool_execution_start", toolCallId: "call_2", toolName: "read", args: {} });

    expect(summarizeRunLogTail(content).entries).toEqual([
      { ts: at(2), kind: "assistant_output" },
      { ts: at(3), kind: "tool_start", toolName: "bash" },
      { ts: at(5), kind: "tool_update", toolName: "bash" },
      { ts: at(6), kind: "tool_start", toolName: "read" },
    ]);
  });

  it("keeps only the newest entries", () => {
    const total = ISSUE_LIVE_PROGRESS_MAX_ACTIVITY + 15;
    const content = Array.from({ length: total }, (_, index) =>
      line(at(index), { type: "tool_execution_start", toolCallId: `call_${index}`, toolName: `tool_${index}`, args: {} }),
    ).join("");

    const entries = summarizeRunLogTail(content).entries;

    expect(entries).toHaveLength(ISSUE_LIVE_PROGRESS_MAX_ACTIVITY);
    expect(entries[0]!.toolName).toBe("tool_15");
    expect(entries.at(-1)!.toolName).toBe(`tool_${total - 1}`);
  });

  it("skips lines that are not run log records and message starts", () => {
    const content =
      "not json at all\n" +
      "\u0000\u0000\u0000\n" +
      line(at(1), { type: "message_start", message: { role: "assistant" } }) +
      line(at(2), { type: "message_end", message: { role: "user" } }) +
      line(at(3), { type: "message_end", message: { role: "assistant" } }) +
      line(at(4), { type: "brand_new_event" });

    expect(summarizeRunLogTail(content).entries).toEqual([
      { ts: at(3), kind: "assistant_message" },
      { ts: at(4), kind: "event" },
    ]);
  });

  it("returns nothing for an empty window", () => {
    expect(summarizeRunLogTail("")).toEqual({ entries: [], lastLogAt: null });
  });
});

describe("issue live progress response budget", () => {
  it("stays under 4 KB when every field is at its cap", () => {
    const id = "123e4567-e89b-42d3-a456-426614174000";
    const stamp = "2026-12-01T03:21:43.916Z";
    const name = "n".repeat(40);
    const payload = {
      generatedAt: stamp,
      issue: { id, identifier: "ZHA-12345", status: "in_progress", assignee: { type: "agent" as const, id, name } },
      activeRun: { runId: id, agentId: id, agentName: name, status: "running", startedAt: stamp, lastOutputAt: stamp, idleSeconds: 99999 },
      todo: {
        updatedAt: stamp,
        runStatus: "running",
        counts: { total: 100, completed: 100, inProgress: 100, pending: 100, blocked: 100, dropped: 100 },
        current: "c".repeat(ISSUE_LIVE_PROGRESS_TODO_CONTENT_CHARS),
        open: Array.from({ length: ISSUE_LIVE_PROGRESS_MAX_TODO_TASKS }, () => ({
          phase: "p".repeat(ISSUE_LIVE_PROGRESS_TODO_PHASE_CHARS),
          content: "t".repeat(ISSUE_LIVE_PROGRESS_TODO_CONTENT_CHARS),
          status: "in_progress" as const,
        })),
      },
      recentActivity: Array.from({ length: ISSUE_LIVE_PROGRESS_MAX_ACTIVITY }, () => ({
        ts: stamp,
        kind: "tool_update" as const,
        toolName: "x".repeat(ISSUE_LIVE_PROGRESS_TOOL_NAME_CHARS),
      })),
      lastComment: { id, authorType: "agent" as const, createdAt: stamp, ageSeconds: 9999999 },
      logLagSeconds: 99999,
    };

    const parsed = issueLiveProgressSchema.parse(payload);

    expect(Buffer.byteLength(JSON.stringify(parsed), "utf8")).toBeLessThan(4096);
  });
});
