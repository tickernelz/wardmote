import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { agents, heartbeatRuns, issueComments, type Db } from "@tickernelz/wardmote-db";
import {
  agentTodoCurrentTask,
  ISSUE_LIVE_PROGRESS_MAX_ACTIVITY,
  ISSUE_LIVE_PROGRESS_MAX_TODO_TASKS,
  ISSUE_LIVE_PROGRESS_TODO_CONTENT_CHARS,
  ISSUE_LIVE_PROGRESS_TODO_PHASE_CHARS,
  ISSUE_LIVE_PROGRESS_TOOL_NAME_CHARS,
  type IssueLiveProgress,
  type IssueLiveProgressActivityKind,
} from "@tickernelz/wardmote-shared";
import { HttpError } from "../errors.js";
import { getLatestAgentTodoSnapshot } from "./heartbeat-run-events.js";
import { getRunLogStore, type RunLogStore } from "./run-log-store.js";

export const ISSUE_LIVE_PROGRESS_TAIL_WINDOWS_BYTES = [32 * 1024, 256 * 1024] as const;
const MIN_ACTIVITY_BEFORE_STOP = 8;
const CHUNK_HEAD_CHARS = 400;
const LINE_TAIL_CHARS = 120;

const LINE_HEAD =
  /^\{"ts":"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)"(?:,"attemptId":"[^"]*")?,"stream":"(stdout|stderr|system)","chunk":"/;
const EVENT_TYPE = /^\{\\"type\\":\\"([a-z_]{1,40})\\"/;
const TOOL_NAME = new RegExp(
  String.raw`^\{\\"type\\":\\"tool_execution_[a-z]+\\",\\"toolCallId\\":\\"[A-Za-z0-9_.:-]{1,128}\\",\\"toolName\\":\\"([A-Za-z0-9_.:-]{1,${ISSUE_LIVE_PROGRESS_TOOL_NAME_CHARS}})\\"`,
);
const ASSISTANT_ROLE = /\\"role\\":\\"assistant\\"/;
const TOOL_ERROR_FLAG = /\\"isError\\":true\}/;

const EVENT_KINDS: Readonly<Record<string, IssueLiveProgressActivityKind>> = {
  agent_start: "agent_start",
  agent_end: "agent_end",
  turn_start: "turn_start",
  turn_end: "turn_end",
  message_update: "assistant_output",
  tool_execution_start: "tool_start",
  tool_execution_update: "tool_update",
  tool_execution_end: "tool_end",
};

export type RunLogActivityEntry = {
  ts: string;
  kind: IssueLiveProgressActivityKind;
  toolName?: string;
};

export type RunLogActivitySummary = {
  entries: RunLogActivityEntry[];
  lastLogAt: Date | null;
};

function classifyLine(line: string): RunLogActivityEntry | null {
  const head = LINE_HEAD.exec(line);
  if (!head) return null;
  const ts = head[1]!;
  const stream = head[2]!;
  if (stream === "stderr") return { ts, kind: "stderr" };
  const chunk = line.slice(head[0].length, head[0].length + CHUNK_HEAD_CHARS);
  const type = EVENT_TYPE.exec(chunk)?.[1];
  if (!type) return { ts, kind: "log" };
  if (type === "message_start") return null;
  if (type === "message_end") return ASSISTANT_ROLE.test(chunk) ? { ts, kind: "assistant_message" } : null;
  const kind = EVENT_KINDS[type];
  if (!kind) return { ts, kind: "event" };
  if (!type.startsWith("tool_execution_")) return { ts, kind };
  const toolName = TOOL_NAME.exec(chunk)?.[1];
  const failed = type === "tool_execution_end" && TOOL_ERROR_FLAG.test(line.slice(-LINE_TAIL_CHARS));
  return { ts, kind: failed ? "tool_error" : kind, ...(toolName ? { toolName } : {}) };
}

export function summarizeRunLogTail(content: string): RunLogActivitySummary {
  const lines = content.split("\n");
  if (lines.length > 0 && !content.endsWith("\n")) lines.pop();
  const entries: RunLogActivityEntry[] = [];
  let lastLogAt: Date | null = null;
  for (const line of lines) {
    if (line.length === 0) continue;
    const entry = classifyLine(line);
    if (!entry) continue;
    lastLogAt = new Date(entry.ts);
    const previous = entries[entries.length - 1];
    if (previous && previous.kind === entry.kind && previous.toolName === entry.toolName) {
      previous.ts = entry.ts;
    } else {
      entries.push(entry);
    }
  }
  return { entries: entries.slice(-ISSUE_LIVE_PROGRESS_MAX_ACTIVITY), lastLogAt };
}

export async function readRunLogActivity(
  store: RunLogStore,
  run: { logStore: string | null; logRef: string | null },
): Promise<RunLogActivitySummary> {
  const empty: RunLogActivitySummary = { entries: [], lastLogAt: null };
  if (run.logStore !== "local_file" || !run.logRef) return empty;
  const handle = { store: run.logStore, logRef: run.logRef } as const;
  let summary = empty;
  for (const limitBytes of ISSUE_LIVE_PROGRESS_TAIL_WINDOWS_BYTES) {
    let tail;
    try {
      tail = await store.readTail(handle, { limitBytes });
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return empty;
      throw err;
    }
    summary = summarizeRunLogTail(tail.content);
    if (summary.entries.length >= MIN_ACTIVITY_BEFORE_STOP || tail.startOffset === 0) break;
  }
  return summary;
}

function clip(value: string, max: number) {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function secondsBetween(later: Date, earlier: Date) {
  return Math.max(0, Math.floor((later.getTime() - earlier.getTime()) / 1000));
}

const OPEN_TODO_ORDER = ["in_progress", "blocked", "pending"] as const;

function buildTodoSection(
  snapshot: NonNullable<Awaited<ReturnType<typeof getLatestAgentTodoSnapshot>>>,
): NonNullable<IssueLiveProgress["todo"]> {
  const open: NonNullable<IssueLiveProgress["todo"]>["open"] = [];
  for (const status of OPEN_TODO_ORDER) {
    for (const phase of snapshot.phases) {
      for (const task of phase.tasks) {
        if (task.status !== status || open.length >= ISSUE_LIVE_PROGRESS_MAX_TODO_TASKS) continue;
        open.push({
          phase: clip(phase.name, ISSUE_LIVE_PROGRESS_TODO_PHASE_CHARS),
          content: clip(task.content, ISSUE_LIVE_PROGRESS_TODO_CONTENT_CHARS),
          status,
        });
      }
    }
  }
  const current = agentTodoCurrentTask(snapshot);
  return {
    updatedAt: snapshot.createdAt,
    runStatus: snapshot.runStatus,
    counts: snapshot.counts,
    current: current === null ? null : clip(current, ISSUE_LIVE_PROGRESS_TODO_CONTENT_CHARS),
    open,
  };
}

export type IssueLiveProgressSubject = {
  id: string;
  companyId: string;
  identifier: string | null;
  status: string;
  assigneeAgentId: string | null;
  assigneeUserId: string | null;
};

export async function buildIssueLiveProgress(
  db: Db,
  issue: IssueLiveProgressSubject,
  options: { now?: Date; logStore?: RunLogStore } = {},
): Promise<IssueLiveProgress> {
  const now = options.now ?? new Date();
  const logStore = options.logStore ?? getRunLogStore();

  const [runRow, todoSnapshot, commentRow, assigneeRow] = await Promise.all([
    db
      .select({
        runId: heartbeatRuns.id,
        agentId: heartbeatRuns.agentId,
        agentName: agents.name,
        status: heartbeatRuns.status,
        startedAt: heartbeatRuns.startedAt,
        lastOutputAt: heartbeatRuns.lastOutputAt,
        logStore: heartbeatRuns.logStore,
        logRef: heartbeatRuns.logRef,
      })
      .from(heartbeatRuns)
      .leftJoin(agents, eq(agents.id, heartbeatRuns.agentId))
      .where(and(
        eq(heartbeatRuns.companyId, issue.companyId),
        eq(heartbeatRuns.issueId, issue.id),
        inArray(heartbeatRuns.status, ["queued", "running"]),
      ))
      .orderBy(sql`case when ${heartbeatRuns.status} = 'running' then 0 else 1 end`, desc(heartbeatRuns.createdAt))
      .limit(1)
      .then((rows) => rows[0] ?? null),
    getLatestAgentTodoSnapshot(db, { companyId: issue.companyId, issueId: issue.id }),
    db
      .select({
        id: issueComments.id,
        authorType: issueComments.authorType,
        authorAgentId: issueComments.authorAgentId,
        authorUserId: issueComments.authorUserId,
        createdAt: issueComments.createdAt,
      })
      .from(issueComments)
      .where(and(
        eq(issueComments.companyId, issue.companyId),
        eq(issueComments.issueId, issue.id),
        isNull(issueComments.deletedAt),
      ))
      .orderBy(desc(issueComments.createdAt))
      .limit(1)
      .then((rows) => rows[0] ?? null),
    issue.assigneeAgentId
      ? db
          .select({ name: agents.name })
          .from(agents)
          .where(and(eq(agents.id, issue.assigneeAgentId), eq(agents.companyId, issue.companyId)))
          .then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
  ]);

  const activity = runRow
    ? await readRunLogActivity(logStore, runRow)
    : { entries: [], lastLogAt: null };

  const lastOutputAt = runRow?.lastOutputAt ?? null;
  const lastLogAt = activity.lastLogAt;
  const freshest = [runRow?.startedAt ?? null, lastOutputAt, lastLogAt]
    .filter((value): value is Date => value instanceof Date)
    .reduce<Date | null>((latest, value) => (latest === null || value > latest ? value : latest), null);

  const assignee: IssueLiveProgress["issue"]["assignee"] = issue.assigneeAgentId
    ? { type: "agent", id: issue.assigneeAgentId, name: assigneeRow?.name ?? null }
    : issue.assigneeUserId
      ? { type: "user", id: issue.assigneeUserId, name: null }
      : null;

  return {
    generatedAt: now.toISOString(),
    issue: { id: issue.id, identifier: issue.identifier, status: issue.status, assignee },
    activeRun: runRow
      ? {
          runId: runRow.runId,
          agentId: runRow.agentId,
          agentName: runRow.agentName ?? null,
          status: runRow.status,
          startedAt: runRow.startedAt?.toISOString() ?? null,
          lastOutputAt: lastOutputAt?.toISOString() ?? null,
          idleSeconds: freshest ? secondsBetween(now, freshest) : null,
        }
      : null,
    todo: todoSnapshot ? buildTodoSection(todoSnapshot) : null,
    recentActivity: activity.entries,
    lastComment: commentRow
      ? {
          id: commentRow.id,
          authorType: commentRow.authorType ?? (commentRow.authorAgentId ? "agent" : commentRow.authorUserId ? "user" : "system"),
          createdAt: commentRow.createdAt.toISOString(),
          ageSeconds: secondsBetween(now, commentRow.createdAt),
        }
      : null,
    logLagSeconds: lastOutputAt && lastLogAt ? secondsBetween(lastOutputAt, lastLogAt) : null,
  };
}
