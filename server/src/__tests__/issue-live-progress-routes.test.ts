import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  agents,
  companies,
  createDb,
  heartbeatRunEvents,
  heartbeatRuns,
  issueComments,
  issues,
} from "@tickernelz/wardmote-db";
import {
  AGENT_TODO_EVENT_TYPE,
  ISSUE_LIVE_PROGRESS_MAX_ACTIVITY,
  ISSUE_LIVE_PROGRESS_MAX_TODO_TASKS,
  ISSUE_LIVE_PROGRESS_TODO_CONTENT_CHARS,
  ISSUE_LIVE_PROGRESS_TODO_PHASE_CHARS,
  issueLiveProgressSchema,
  type AgentTodoPayload,
} from "@tickernelz/wardmote-shared";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";
import { errorHandler } from "../middleware/index.js";
import { issueLiveProgressRoutes } from "../routes/issue-live-progress.js";
import { createDurableRunLogStore, type RunLogStore } from "../services/run-log-store.js";

const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

const RESPONSE_BUDGET_BYTES = 4096;
const ARGS_LEAK = "ARGS-LEAK-7f3a";
const RESULT_LEAK = "RESULT-LEAK-91bc";
const ASSISTANT_LEAK = "ASSISTANT-LEAK-c2d4";
const COMMENT_LEAK = "COMMENT-LEAK-5e60";
const TODO_BLOCKER_LEAK = "BLOCKER-LEAK-3b19";

type LogEvent = Record<string, unknown>;

function toolStart(name: string, call: number): LogEvent {
  return { type: "tool_execution_start", toolCallId: `call_${call}`, toolName: name, args: { code: `run ${ARGS_LEAK}`, cmd: "x".repeat(400) } };
}

function toolUpdate(name: string, call: number): LogEvent {
  return { type: "tool_execution_update", toolCallId: `call_${call}`, toolName: name, args: { code: ARGS_LEAK }, partialResult: { content: [{ type: "text", text: `${RESULT_LEAK} ${"p".repeat(3000)}` }] } };
}

function toolEnd(name: string, call: number, isError = false): LogEvent {
  return { type: "tool_execution_end", toolCallId: `call_${call}`, toolName: name, result: { content: [{ type: "text", text: `${RESULT_LEAK} ${"r".repeat(6000)}` }] }, isError };
}

function textDelta(): LogEvent {
  return { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: `thinking about ${ASSISTANT_LEAK}` }, messageId: "msg-3" };
}

function messageEnd(role: string): LogEvent {
  return { type: "message_end", messageId: "msg-4", message: { role, content: [{ type: "text", text: `${ASSISTANT_LEAK} said` }] } };
}

function todoPayload(): AgentTodoPayload {
  const long = "Long pending task that must be clipped because it is far longer than the response budget allows ".repeat(3);
  return {
    version: 1,
    source: "omp",
    op: "update",
    phases: [
      {
        name: "Investigate the whole thing carefully",
        tasks: [
          { content: "Read the issue", status: "completed" },
          { content: "Reproduce the failure", status: "completed" },
          { content: "Write the failing test first", status: "in_progress" },
          { content: "Wait for review", status: "blocked", blocker: TODO_BLOCKER_LEAK },
        ],
      },
      {
        name: "Build",
        tasks: Array.from({ length: 8 }, (_, index) => ({ content: `${long}${index}`, status: "pending" as const })),
      },
    ],
    counts: { total: 12, completed: 2, inProgress: 1, pending: 8, blocked: 1, dropped: 0 },
  };
}

describeEmbeddedPostgres("GET /issues/:issueId/live-progress", { concurrent: false }, () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let logDir = "";
  let store!: RunLogStore;
  const previousPrivacyMode = process.env.WARDMOTE_ISSUE_PRIVACY_MODE;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("wardmote-issue-live-progress-routes-");
    db = createDb(tempDb.connectionString);
    process.env.WARDMOTE_ISSUE_PRIVACY_MODE = "enforce";
  }, 120_000);

  beforeEach(async () => {
    logDir = await fs.mkdtemp(path.join(os.tmpdir(), "issue-live-progress-logs-"));
    store = createDurableRunLogStore({ basePath: logDir });
  });

  afterEach(async () => {
    await fs.rm(logDir, { recursive: true, force: true });
    await db.delete(issueComments);
    await db.delete(heartbeatRunEvents);
    await db.delete(heartbeatRuns);
    await db.delete(issues);
    await db.delete(agents);
    await db.delete(companies);
  });

  afterAll(async () => {
    if (previousPrivacyMode === undefined) delete process.env.WARDMOTE_ISSUE_PRIVACY_MODE;
    else process.env.WARDMOTE_ISSUE_PRIVACY_MODE = previousPrivacyMode;
    await tempDb?.cleanup();
  });

  async function seedCompany(prefix: string) {
    const companyId = randomUUID();
    const agentId = randomUUID();
    const otherAgentId = randomUUID();
    await db.insert(companies).values({
      id: companyId,
      name: `Live ${prefix}`,
      issuePrefix: prefix,
      requireBoardApprovalForNewAgents: false,
    });
    await db.insert(agents).values([agentId, otherAgentId].map((id, index) => ({
      id,
      companyId,
      name: index === 0 ? "Owner Agent" : "Other Agent",
      role: "engineer",
      adapterType: "omp_local",
      adapterConfig: {},
      runtimeConfig: {},
      permissions: {},
    })));
    return { companyId, agentId, otherAgentId };
  }

  async function seedIssue(companyId: string, agentId: string, identifier: string, extra: Partial<typeof issues.$inferInsert> = {}) {
    const issueId = randomUUID();
    await db.insert(issues).values({
      id: issueId,
      companyId,
      identifier,
      title: `Issue ${identifier}`,
      status: "in_progress",
      assigneeAgentId: agentId,
      ...extra,
    });
    return issueId;
  }

  async function seedRun(
    companyId: string,
    agentId: string,
    issueId: string,
    status: string,
    extra: Partial<typeof heartbeatRuns.$inferInsert> = {},
  ) {
    const runId = randomUUID();
    await db.insert(heartbeatRuns).values({
      id: runId,
      companyId,
      agentId,
      scopeKind: "issue",
      issueId,
      invocationSource: "assignment",
      status,
      ...extra,
    });
    return runId;
  }

  async function writeRunLog(companyId: string, agentId: string, runId: string, events: Array<{ event: LogEvent | string; ts: Date; stream?: "stdout" | "stderr" }>) {
    const handle = await store.begin({ companyId, agentId, runId });
    for (const [index, entry] of events.entries()) {
      await store.append(handle, {
        stream: entry.stream ?? "stdout",
        chunk: typeof entry.event === "string" ? entry.event : JSON.stringify(entry.event),
        ts: entry.ts.toISOString(),
        seq: index + 1,
      });
    }
    await db.update(heartbeatRuns).set({ logStore: handle.store, logRef: handle.logRef }).where(eq(heartbeatRuns.id, runId));
    return handle;
  }

  function bigRunEvents(lastTs: Date) {
    const events: LogEvent[] = [];
    let call = 0;
    for (let cycle = 0; cycle < 40; cycle += 1) {
      call += 1;
      events.push(textDelta(), textDelta(), toolStart("fabric_exec", call), toolUpdate("fabric_exec", call), toolEnd("fabric_exec", call), messageEnd("assistant"));
    }
    events.push(
      toolStart("wardmoteListIssues", 900),
      toolEnd("wardmoteListIssues", 900),
      toolStart("bash", 901),
      toolUpdate("bash", 901),
      toolEnd("bash", 901, true),
      textDelta(),
      textDelta(),
    );
    return events.map((event, index) => ({ event, ts: new Date(lastTs.getTime() - (events.length - 1 - index) * 1000) }));
  }

  function createAgentApp(companyId: string, agentId: string) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.actor = { type: "agent", agentId, companyId, source: "agent_key" };
      next();
    });
    app.use("/api", issueLiveProgressRoutes(db, { logStore: store }));
    app.use(errorHandler);
    return app;
  }

  function createBoardApp(userId: string, companyIds: string[]) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.actor = { type: "board", userId, source: "session", companyIds, isInstanceAdmin: false };
      next();
    });
    app.use("/api", issueLiveProgressRoutes(db, { logStore: store }));
    app.use(errorHandler);
    return app;
  }

  it("summarizes a live run from a 300 KB log in under the response budget without leaking tool or assistant content", async () => {
    const { companyId, agentId, otherAgentId } = await seedCompany("LPA");
    const issueId = await seedIssue(companyId, agentId, "LPA-1");
    const now = Date.now();
    const runId = await seedRun(companyId, agentId, issueId, "running", {
      startedAt: new Date(now - 3_600_000),
      lastOutputAt: new Date(now - 20_000),
    });
    const handle = await writeRunLog(companyId, agentId, runId, bigRunEvents(new Date(now - 50_000)));
    const logBytes = (await fs.stat(path.join(logDir, handle.logRef))).size;
    expect(logBytes).toBeGreaterThan(300_000);
    await db.insert(heartbeatRunEvents).values({ companyId, runId, agentId, seq: 1, eventType: AGENT_TODO_EVENT_TYPE, stream: "system", level: "info", message: "todo", payload: todoPayload() });
    const commentId = randomUUID();
    await db.insert(issueComments).values({ id: commentId, companyId, issueId, authorAgentId: agentId, authorType: "agent", body: COMMENT_LEAK, createdAt: new Date(now - 120_000) });

    const response = await request(createAgentApp(companyId, otherAgentId)).get(`/api/issues/${issueId}/live-progress`);

    expect(response.status).toBe(200);
    const raw = JSON.stringify(response.body);
    expect(Buffer.byteLength(raw, "utf8")).toBeLessThan(RESPONSE_BUDGET_BYTES);
    for (const leak of [ARGS_LEAK, RESULT_LEAK, ASSISTANT_LEAK, COMMENT_LEAK, TODO_BLOCKER_LEAK, "xxxxxxxx", "rrrrrrrr", "pppppppp"]) {
      expect(raw).not.toContain(leak);
    }
    const body = issueLiveProgressSchema.parse(response.body);

    expect(body.issue).toEqual({ id: issueId, identifier: "LPA-1", status: "in_progress", assignee: { type: "agent", id: agentId, name: "Owner Agent" } });
    expect(body.activeRun).toMatchObject({ runId, agentId, agentName: "Owner Agent", status: "running" });
    expect(body.activeRun!.idleSeconds).toBeGreaterThanOrEqual(20);
    expect(body.activeRun!.idleSeconds).toBeLessThan(40);
    expect(body.logLagSeconds).toBe(30);
    expect(body.recentActivity.length).toBeLessThanOrEqual(ISSUE_LIVE_PROGRESS_MAX_ACTIVITY);
    expect(body.recentActivity.slice(-6).map((entry) => [entry.kind, entry.toolName])).toEqual([
      ["tool_start", "wardmoteListIssues"],
      ["tool_end", "wardmoteListIssues"],
      ["tool_start", "bash"],
      ["tool_update", "bash"],
      ["tool_error", "bash"],
      ["assistant_output", undefined],
    ]);
    expect(body.recentActivity.at(-1)!.ts).toBe(new Date(now - 50_000).toISOString());
    expect(body.todo).toMatchObject({ runStatus: "running", current: "Write the failing test first", counts: { total: 12, inProgress: 1, blocked: 1, pending: 8 } });
    expect(body.todo!.open.map((task) => task.status)).toEqual(["in_progress", "blocked", "pending", "pending", "pending"]);
    expect(body.todo!.open).toHaveLength(ISSUE_LIVE_PROGRESS_MAX_TODO_TASKS);
    expect(body.todo!.open.every((task) => task.content.length <= ISSUE_LIVE_PROGRESS_TODO_CONTENT_CHARS && task.phase.length <= ISSUE_LIVE_PROGRESS_TODO_PHASE_CHARS)).toBe(true);
    expect(body.lastComment).toEqual({ id: commentId, authorType: "agent", createdAt: new Date(now - 120_000).toISOString(), ageSeconds: expect.any(Number) });
    expect(body.lastComment!.ageSeconds).toBeGreaterThanOrEqual(120);
  });

  it("reads the log from the tail instead of the whole file", async () => {
    const { companyId, agentId } = await seedCompany("LPB");
    const issueId = await seedIssue(companyId, agentId, "LPB-1");
    const now = Date.now();
    const runId = await seedRun(companyId, agentId, issueId, "running", { startedAt: new Date(now - 60_000), lastOutputAt: new Date(now - 5_000) });
    await writeRunLog(companyId, agentId, runId, bigRunEvents(new Date(now - 5_000)));
    const windows: number[] = [];
    const spied: RunLogStore = {
      ...store,
      readTail: async (handle, options) => {
        windows.push(options.limitBytes);
        return store.readTail(handle, options);
      },
      read: async () => {
        throw new Error("full-file read must not be used");
      },
    };
    const app = express();
    app.use((req, _res, next) => {
      req.actor = { type: "agent", agentId, companyId, source: "agent_key" };
      next();
    });
    app.use("/api", issueLiveProgressRoutes(db, { logStore: spied }));
    app.use(errorHandler);

    const response = await request(app).get("/api/issues/LPB-1/live-progress");

    expect(response.status).toBe(200);
    expect(windows.length).toBeGreaterThan(0);
    expect(Math.max(...windows)).toBeLessThanOrEqual(256 * 1024);
    expect(response.body.recentActivity.length).toBeGreaterThan(0);
  });

  it("returns a null activeRun without an error when the issue has no queued or running run", async () => {
    const { companyId, agentId } = await seedCompany("LPC");
    const issueId = await seedIssue(companyId, agentId, "LPC-1", { assigneeAgentId: null, assigneeUserId: "user-1" });
    await seedRun(companyId, agentId, issueId, "succeeded");

    const response = await request(createAgentApp(companyId, agentId)).get(`/api/issues/${issueId}/live-progress`);

    expect(response.status).toBe(200);
    const body = issueLiveProgressSchema.parse(response.body);
    expect(body.activeRun).toBeNull();
    expect(body.recentActivity).toEqual([]);
    expect(body.logLagSeconds).toBeNull();
    expect(body.todo).toBeNull();
    expect(body.lastComment).toBeNull();
    expect(body.issue.assignee).toEqual({ type: "user", id: "user-1", name: null });
  });

  it("returns the run without an error when it has no log or its log file is gone", async () => {
    const { companyId, agentId } = await seedCompany("LPD");
    const noLogIssue = await seedIssue(companyId, agentId, "LPD-1");
    const goneLogIssue = await seedIssue(companyId, agentId, "LPD-2");
    const now = Date.now();
    await seedRun(companyId, agentId, noLogIssue, "queued");
    await seedRun(companyId, agentId, goneLogIssue, "running", {
      startedAt: new Date(now - 30_000),
      lastOutputAt: new Date(now - 10_000),
      logStore: "local_file",
      logRef: `${companyId}/${agentId}/missing.ndjson`,
    });
    const app = createAgentApp(companyId, agentId);

    const queued = await request(app).get(`/api/issues/${noLogIssue}/live-progress`);
    expect(queued.status).toBe(200);
    expect(queued.body.activeRun).toMatchObject({ status: "queued", startedAt: null, lastOutputAt: null, idleSeconds: null });
    expect(queued.body.recentActivity).toEqual([]);
    expect(queued.body.logLagSeconds).toBeNull();

    const gone = await request(app).get(`/api/issues/${goneLogIssue}/live-progress`);
    expect(gone.status).toBe(200);
    expect(gone.body.activeRun).toMatchObject({ status: "running" });
    expect(gone.body.recentActivity).toEqual([]);
    expect(gone.body.logLagSeconds).toBeNull();
  });

  it("prefers the running run over a newer queued run", async () => {
    const { companyId, agentId } = await seedCompany("LPE");
    const issueId = await seedIssue(companyId, agentId, "LPE-1");
    const runningId = await seedRun(companyId, agentId, issueId, "running", { startedAt: new Date(Date.now() - 1000), createdAt: new Date(Date.now() - 60_000) });
    await seedRun(companyId, agentId, issueId, "queued", { createdAt: new Date() });

    const response = await request(createAgentApp(companyId, agentId)).get(`/api/issues/${issueId}/live-progress`);

    expect(response.body.activeRun.runId).toBe(runningId);
  });

  it("does not turn hostile tool names or truncated lines into content", async () => {
    const { companyId, agentId } = await seedCompany("LPF");
    const issueId = await seedIssue(companyId, agentId, "LPF-1");
    const now = Date.now();
    const runId = await seedRun(companyId, agentId, issueId, "running", { startedAt: new Date(now - 60_000), lastOutputAt: new Date(now - 1_000) });
    const hostile = { type: "tool_execution_start", toolCallId: "call_1", toolName: `bash\",\"args\":\"${ARGS_LEAK}`, args: {} };
    const injected = { type: "message_update", assistantMessageEvent: { delta: `\"toolName\":\"${ASSISTANT_LEAK}\"` } };
    const longName = { type: "tool_execution_start", toolCallId: "call_2", toolName: "a".repeat(80), args: {} };
    await writeRunLog(companyId, agentId, runId, [
      { event: hostile, ts: new Date(now - 5000) },
      { event: injected, ts: new Date(now - 4000) },
      { event: longName, ts: new Date(now - 3000) },
      { event: `plain text ${ARGS_LEAK}`, ts: new Date(now - 2000) },
      { event: `stderr text ${RESULT_LEAK}`, ts: new Date(now - 1000), stream: "stderr" },
    ]);

    const response = await request(createAgentApp(companyId, agentId)).get(`/api/issues/${issueId}/live-progress`);

    expect(response.status).toBe(200);
    const raw = JSON.stringify(response.body);
    for (const leak of [ARGS_LEAK, RESULT_LEAK, ASSISTANT_LEAK]) expect(raw).not.toContain(leak);
    expect(response.body.recentActivity.map((entry: { kind: string; toolName?: string }) => [entry.kind, entry.toolName])).toEqual([
      ["tool_start", undefined],
      ["assistant_output", undefined],
      ["tool_start", undefined],
      ["log", undefined],
      ["stderr", undefined],
    ]);
  });

  it("resolves the issue by identifier", async () => {
    const { companyId, agentId } = await seedCompany("LPG");
    const issueId = await seedIssue(companyId, agentId, "LPG-7");

    const response = await request(createAgentApp(companyId, agentId)).get("/api/issues/LPG-7/live-progress");

    expect(response.status).toBe(200);
    expect(response.body.issue.id).toBe(issueId);
  });

  it("answers another company, an unreadable private issue and a missing issue with the same 404", async () => {
    const home = await seedCompany("LPH");
    const foreign = await seedCompany("LPI");
    const now = Date.now();

    const foreignIssueId = await seedIssue(foreign.companyId, foreign.agentId, "LPI-1");
    const foreignRunId = await seedRun(foreign.companyId, foreign.agentId, foreignIssueId, "running", { startedAt: new Date(now - 5000), lastOutputAt: new Date(now - 1000) });
    await writeRunLog(foreign.companyId, foreign.agentId, foreignRunId, [{ event: toolStart("foreign_tool", 1), ts: new Date(now - 1000) }]);

    const privateIssueId = await seedIssue(home.companyId, home.agentId, "LPH-1", { visibility: "private" });
    await db.update(issues).set({ privacyRootIssueId: privateIssueId }).where(eq(issues.id, privateIssueId));
    const privateRunId = await seedRun(home.companyId, home.agentId, privateIssueId, "running", { startedAt: new Date(now - 5000), lastOutputAt: new Date(now - 1000) });
    await writeRunLog(home.companyId, home.agentId, privateRunId, [{ event: toolStart("private_tool", 1), ts: new Date(now - 1000) }]);

    const missing = await request(createAgentApp(home.companyId, home.otherAgentId)).get(`/api/issues/${randomUUID()}/live-progress`);
    expect(missing.status).toBe(404);

    const crossCompanyAgent = await request(createAgentApp(home.companyId, home.agentId)).get(`/api/issues/${foreignIssueId}/live-progress`);
    expect(crossCompanyAgent.status).toBe(404);
    expect(crossCompanyAgent.body).toEqual(missing.body);

    const crossCompanyBoard = await request(createBoardApp("user-outside", [home.companyId])).get(`/api/issues/${foreignIssueId}/live-progress`);
    expect(crossCompanyBoard.status).toBe(404);
    expect(crossCompanyBoard.body).toEqual(missing.body);

    const outsider = await request(createAgentApp(home.companyId, home.otherAgentId)).get(`/api/issues/${privateIssueId}/live-progress`);
    expect(outsider.status).toBe(404);
    expect(outsider.body).toEqual(missing.body);
    expect(JSON.stringify([crossCompanyAgent.body, crossCompanyBoard.body, outsider.body])).not.toMatch(/foreign_tool|private_tool/);

    const owner = await request(createAgentApp(home.companyId, home.agentId)).get(`/api/issues/${privateIssueId}/live-progress`);
    expect(owner.status).toBe(200);
    expect(owner.body.recentActivity.map((entry: { toolName?: string }) => entry.toolName)).toEqual(["private_tool"]);
  });

  it.each(["task_bridge", "skill_test"] as const)("denies %s keys because run telemetry is company-wide", async (kind) => {
    const { companyId, agentId } = await seedCompany("LPK");
    const issueId = await seedIssue(companyId, agentId, "LPK-1");
    const now = Date.now();
    const runId = await seedRun(companyId, agentId, issueId, "running", { startedAt: new Date(now - 5000), lastOutputAt: new Date(now - 1000) });
    await writeRunLog(companyId, agentId, runId, [{ event: toolStart("restricted_tool", 1), ts: new Date(now - 1000) }]);
    const app = express();
    app.use((req, _res, next) => {
      req.actor = {
        type: "agent",
        agentId,
        companyId,
        source: "agent_key",
        keyId: randomUUID(),
        keyScope: kind === "task_bridge" ? { kind, parentIssueId: issueId } : { kind, issueId },
      };
      next();
    });
    app.use("/api", issueLiveProgressRoutes(db, { logStore: store }));
    app.use(errorHandler);

    const response = await request(app).get(`/api/issues/${issueId}/live-progress`);

    expect(response.status).toBe(403);
    expect(response.body.error).toContain("Run telemetry");
    expect(JSON.stringify(response.body)).not.toContain("restricted_tool");
  });

  it("rejects a caller that is not authenticated for the company", async () => {
    const { companyId, agentId } = await seedCompany("LPJ");
    const issueId = await seedIssue(companyId, agentId, "LPJ-1");
    const app = express();
    app.use((req, _res, next) => {
      req.actor = { type: "none", source: "none" };
      next();
    });
    app.use("/api", issueLiveProgressRoutes(db, { logStore: store }));
    app.use(errorHandler);

    const response = await request(app).get(`/api/issues/${issueId}/live-progress`);

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "Issue not found" });
  });
});
