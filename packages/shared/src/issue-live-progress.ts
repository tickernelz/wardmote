import { z } from "zod";
import { agentTodoCountsSchema } from "./agent-todo.js";

export const ISSUE_LIVE_PROGRESS_ACTIVITY_KINDS = [
  "agent_start",
  "agent_end",
  "turn_start",
  "turn_end",
  "assistant_output",
  "assistant_message",
  "tool_start",
  "tool_update",
  "tool_end",
  "tool_error",
  "stderr",
  "log",
  "event",
] as const;

export const ISSUE_LIVE_PROGRESS_MAX_ACTIVITY = 20;
export const ISSUE_LIVE_PROGRESS_MAX_TODO_TASKS = 5;
export const ISSUE_LIVE_PROGRESS_TODO_CONTENT_CHARS = 64;
export const ISSUE_LIVE_PROGRESS_TODO_PHASE_CHARS = 20;
export const ISSUE_LIVE_PROGRESS_TOOL_NAME_CHARS = 40;

export const issueLiveProgressActivityKindSchema = z.enum(ISSUE_LIVE_PROGRESS_ACTIVITY_KINDS);
export type IssueLiveProgressActivityKind = z.infer<typeof issueLiveProgressActivityKindSchema>;

export const issueLiveProgressSchema = z.strictObject({
  generatedAt: z.string(),
  issue: z.strictObject({
    id: z.string(),
    identifier: z.string().nullable(),
    status: z.string(),
    assignee: z
      .strictObject({
        type: z.enum(["agent", "user"]),
        id: z.string(),
        name: z.string().nullable(),
      })
      .nullable(),
  }),
  activeRun: z
    .strictObject({
      runId: z.string(),
      agentId: z.string(),
      agentName: z.string().nullable(),
      status: z.string(),
      startedAt: z.string().nullable(),
      lastOutputAt: z.string().nullable(),
      idleSeconds: z.number().int().nonnegative().nullable(),
    })
    .nullable(),
  todo: z
    .strictObject({
      updatedAt: z.string(),
      runStatus: z.string(),
      counts: agentTodoCountsSchema,
      current: z.string().max(ISSUE_LIVE_PROGRESS_TODO_CONTENT_CHARS).nullable(),
      open: z
        .array(
          z.strictObject({
            phase: z.string().max(ISSUE_LIVE_PROGRESS_TODO_PHASE_CHARS),
            content: z.string().max(ISSUE_LIVE_PROGRESS_TODO_CONTENT_CHARS),
            status: z.enum(["in_progress", "blocked", "pending"]),
          }),
        )
        .max(ISSUE_LIVE_PROGRESS_MAX_TODO_TASKS),
    })
    .nullable(),
  recentActivity: z
    .array(
      z.strictObject({
        ts: z.string(),
        kind: issueLiveProgressActivityKindSchema,
        toolName: z.string().max(ISSUE_LIVE_PROGRESS_TOOL_NAME_CHARS).optional(),
      }),
    )
    .max(ISSUE_LIVE_PROGRESS_MAX_ACTIVITY),
  lastComment: z
    .strictObject({
      id: z.string(),
      authorType: z.enum(["agent", "user", "system"]),
      createdAt: z.string(),
      ageSeconds: z.number().int().nonnegative(),
    })
    .nullable(),
  logLagSeconds: z.number().int().nonnegative().nullable(),
});

export type IssueLiveProgress = z.infer<typeof issueLiveProgressSchema>;
