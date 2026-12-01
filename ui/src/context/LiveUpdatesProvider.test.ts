// @vitest-environment node

const { getCommentMock } = vi.hoisted(() => ({
  getCommentMock: vi.fn(),
}));

vi.mock("../api/issues", () => ({
  issuesApi: {
    getComment: getCommentMock,
  },
}));

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryCache, QueryClient, QueryObserver } from "@tanstack/react-query";
import { __liveUpdatesTestUtils } from "./LiveUpdatesProvider";
import { queryKeys } from "../lib/queryKeys";

describe("LiveUpdatesProvider issue invalidation", () => {
  it.each([
    ["chat-1", "issue.comment_added", "agent", "agent-1", true],
    ["task-1", "issue.comment_added", "agent", "agent-1", false],
    ["chat-2", "issue.conversation_opened", "user", "user-1", true],
    ["chat-2", "issue.conversation_opened", "user", "user-2", false],
  ])("refreshes only the owner's chat list for relevant activity: %s %s %s %s", (entityId, action, actorType, actorId, refresh) => {
    const client = new QueryClient();
    const key = queryKeys.agentChats.list("company-1", "user-1");
    client.setQueryData(key, [{ id: "chat-1" }]);
    const invalidate = vi.spyOn(client, "invalidateQueries");
    __liveUpdatesTestUtils.invalidateActivityQueries(client, "company-1", {
      entityType: "issue", entityId, action, actorType, actorId,
    }, { userId: "user-1", agentId: null });
    if (refresh) expect(invalidate).toHaveBeenCalledWith({ queryKey: key });
    else expect(invalidate).not.toHaveBeenCalledWith({ queryKey: key });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.agentChats.list("company-1", "user-2") });
    client.clear();
  });

  it("refreshes the source task activity when a company skill is created", () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    __liveUpdatesTestUtils.invalidateActivityQueries(client, "company-1", {
      entityType: "company_skill", entityId: "skill-1", action: "company.skill_created",
      details: { sourceIssueId: "issue-1" },
    }, { userId: "user-1", agentId: null });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.issues.activity("issue-1") });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.companySkills.detail("company-1", "skill-1") });
    client.clear();
  });
  it.each(["issue.attachment_added", "issue.attachment_removed", "issue.work_product_created", "issue.work_product_updated"])("refreshes visible delivered files for %s", action => {
    const client = new QueryClient();
    client.setQueryData(queryKeys.issues.detail("issue-1"), { id: "issue-1", companyId: "company-1", identifier: "PAP-1" });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    __liveUpdatesTestUtils.invalidateActivityQueries(client, "company-1", {
      entityType: "issue", entityId: "issue-1", actorType: "agent", actorId: "agent-1", action,
    }, { userId: "user-1", agentId: null }, { pathname: "/PAP/issues/PAP-1", isForegrounded: true });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.issues.attachments("issue-1") });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.issues.workProducts("issue-1") });
    client.clear();
  });
  it("connects trusted local boards without admitting signed-out authenticated users", () => {
    const canConnect = __liveUpdatesTestUtils.canUseLiveSession;
    expect(canConnect("success", false, "local_trusted")).toBe(true);
    expect(canConnect("success", false, "authenticated")).toBe(false);
    expect(canConnect("success", false, undefined)).toBe(false);
    expect(canConnect("pending", false, "local_trusted")).toBe(false);
    expect(canConnect("success", true, "authenticated")).toBe(true);
  });
  it("uses the current person's canonical chat for live updates and refreshes reset boundaries", () => {
    const client = new QueryClient();
    client.setQueryData(queryKeys.auth.session, { user: { id: "user-1" } });
    client.setQueryData(queryKeys.companies.list("user-1"), { companies: [{ id: "company-1", issuePrefix: "PAP" }], unauthorized: false });
    client.setQueryData(queryKeys.agents.list("company-1"), [{ id: "agent-1", name: "Coder", urlKey: "coder" }]);
    const chat = { id: "chat-1", companyId: "company-1", identifier: "PAP-1", assigneeAgentId: "agent-1" };
    client.setQueryData(queryKeys.agentChats.detail("company-1", "user-1", "agent-1"), chat);
    client.setQueryData(queryKeys.agentChats.detail("company-1", "user-2", "agent-1"), { ...chat, id: "other-chat" });
    client.setQueryData(queryKeys.issues.detail("chat-1"), chat);
    expect(__liveUpdatesTestUtils.shouldSuppressRunStatusToastForVisibleIssue(client, "/PAP/chats/agent-1", { issueId: "chat-1", runId: "run-1" }, { isForegrounded: true })).toBe(true);
    expect(__liveUpdatesTestUtils.shouldSuppressRunStatusToastForVisibleIssue(client, "/PAP/chats/agent-1", { issueId: "other-chat", runId: "run-2" }, { isForegrounded: true })).toBe(false);
    const invalidate = vi.spyOn(client, "invalidateQueries");
    __liveUpdatesTestUtils.invalidateActivityQueries(client, "company-1", { entityType: "issue", entityId: "chat-1", action: "issue.conversation_session_started", actorType: "system" }, { userId: "user-1", agentId: null }, { pathname: "/PAP/chats/agent-1", isForegrounded: true });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.issues.comments("chat-1") });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["issues", "tree-control-state", "chat-1"] });
    invalidate.mockClear();
    __liveUpdatesTestUtils.invalidateVisibleIssueRunQueries(client, "/PAP/chats/agent-1", { agentId: "agent-1", runId: "run-1", status: "succeeded" }, { isForegrounded: true });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.issues.comments("chat-1") });
    client.clear();
  });
  it.each(["ai_connection.default_changed", "ai_connection.reconnected", "connection_grant.revoked"])(
    "refreshes company AI account previews after %s", (action) => {
      const invalidateQueries = vi.fn();
      __liveUpdatesTestUtils.invalidateActivityQueries(
        { invalidateQueries, getQueryCache: () => new QueryCache(), getQueryData: () => undefined } as never,
        "company-1", { entityType: "connection_grant", entityId: "grant-1", action },
        { userId: "owner", agentId: null },
      );
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["ai-connections", "company-1"] });
      expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: ["ai-connections"] });
    },
  );

  it("refreshes touched inbox queries and only the changed issue data for issue updates", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: () => undefined,
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "issue",
        entityId: "issue-1",
        action: "issue.updated",
        details: null,
      },
      { userId: null, agentId: null },
    );

    const touchedInboxKeys = [
      queryKeys.issues.listMineByMe("company-1"),
      queryKeys.issues.listTouchedByMe("company-1"),
      queryKeys.issues.listUnreadTouchedByMe("company-1"),
    ];
    const realClient = new QueryClient();
    for (const key of touchedInboxKeys) realClient.setQueryData(key, []);
    __liveUpdatesTestUtils.invalidateActivityQueries(
      realClient,
      "company-1",
      {
        entityType: "issue",
        entityId: "issue-1",
        action: "issue.updated",
        details: null,
      },
      { userId: null, agentId: null },
    );
    for (const key of touchedInboxKeys) {
      expect(realClient.getQueryState(key)?.isInvalidated).toBe(true);
    }
    realClient.clear();
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.detail("issue-1"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.activity("issue-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.issues.comments("issue-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.issues.runs("issue-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.issues.documents("issue-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.issues.attachments("issue-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.issues.approvals("issue-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.issues.liveRuns("issue-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.issues.activeRun("issue-1"),
    });
  });

  it("still refreshes comments when a comment activity event arrives", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: () => undefined,
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "issue",
        entityId: "issue-1",
        action: "issue.comment_added",
        details: null,
      },
      { userId: null, agentId: null },
    );

    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.comments("issue-1"),
    });
  });

  it("keeps heartbeat progress invalidation scoped away from hot list queries", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
    };

    __liveUpdatesTestUtils.invalidateHeartbeatProgressQueries(
      queryClient as never,
      "company-1",
      {
        agentId: "agent-1",
        runId: "run-1",
      },
    );

    expect(invalidations).toContainEqual({
      queryKey: queryKeys.agents.detail("agent-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.liveRuns("company-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.heartbeats("company-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.heartbeats("company-1", "agent-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.agents.list("company-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.dashboard("company-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.costs("company-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.sidebarBadges("company-1"),
    });
  });

  it("refreshes the selected run detail after lifecycle events", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
    };

    __liveUpdatesTestUtils.invalidateHeartbeatQueries(
      queryClient as never,
      "company-1",
      { runId: "run-1", agentId: "agent-1" },
    );

    expect(invalidations).toContainEqual({
      queryKey: queryKeys.runDetail("run-1"),
    });
  });

  it("applies heartbeat progress payloads directly to cached visible issue runs", () => {
    const cache = new Map<string, unknown>([
      [JSON.stringify(queryKeys.liveRuns("company-1")), [{ id: "run-1", currentStatusMessage: null }]],
      [JSON.stringify(queryKeys.issues.detail("DEMO-759")), {
        id: "issue-1",
        identifier: "DEMO-759",
        assigneeAgentId: "agent-1",
      }],
      [JSON.stringify(queryKeys.issues.detail("issue-1")), {
        id: "issue-1",
        identifier: "DEMO-759",
        assigneeAgentId: "agent-1",
      }],
      [JSON.stringify(queryKeys.issues.activeRun("DEMO-759")), {
        id: "run-1",
        currentStatusMessage: null,
      }],
      [JSON.stringify(queryKeys.issues.activeRun("issue-1")), {
        id: "run-1",
        currentStatusMessage: null,
      }],
      [JSON.stringify(queryKeys.issues.liveRuns("DEMO-759")), [{ id: "run-1", currentStatusMessage: null }]],
      [JSON.stringify(queryKeys.issues.liveRuns("issue-1")), [{ id: "run-1", currentStatusMessage: null }]],
      [JSON.stringify(queryKeys.issues.runs("DEMO-759")), [{ runId: "run-1" }]],
    ]);
    const queryClient = {
      getQueryCache: () => new QueryCache(),
      getQueryData: (key: unknown) => cache.get(JSON.stringify(key)),
      setQueryData: (key: unknown, updater: unknown) => {
        const cacheKey = JSON.stringify(key);
        const current = cache.get(cacheKey);
        cache.set(cacheKey, typeof updater === "function" ? updater(current) : updater);
      },
    };

    const changed = __liveUpdatesTestUtils.applyRunLiveStatusPatchToCaches(
      queryClient as never,
      "company-1",
      "/DEMO/issues/DEMO-759",
      {
        runId: "run-1",
        agentId: "agent-1",
        issueId: "issue-1",
        message: "Syncing workspace",
        updatedAt: "2026-04-06T12:00:05.000Z",
        currentToolName: "bash",
        lastAssistantSnippet: "Reading package.json",
        lastEventAt: "2026-04-06T12:00:08.000Z",
      },
      { isForegrounded: true },
    );

    expect(changed).toBe(true);
    expect(cache.get(JSON.stringify(queryKeys.liveRuns("company-1")))).toEqual([
      expect.objectContaining({
        id: "run-1",
        currentStatusMessage: "Syncing workspace",
        currentStatusUpdatedAt: "2026-04-06T12:00:05.000Z",
        currentToolName: "bash",
        lastAssistantSnippet: "Reading package.json",
        lastEventAt: "2026-04-06T12:00:08.000Z",
      }),
    ]);
    expect(cache.get(JSON.stringify(queryKeys.issues.activeRun("DEMO-759")))).toMatchObject({
      currentToolName: "bash",
      lastAssistantSnippet: "Reading package.json",
    });
    expect(cache.get(JSON.stringify(queryKeys.issues.liveRuns("issue-1")))).toEqual([
      expect.objectContaining({
        currentStatusMessage: "Syncing workspace",
        currentToolName: "bash",
      }),
    ]);
  });

  it("uses the heartbeat event timestamp for run event status patches", () => {
    expect(
      __liveUpdatesTestUtils.readRunLiveStatusPatchFromPayload(
        {
          runId: "run-1",
          agentId: "agent-1",
          issueId: "issue-1",
          message: "Tool started",
          currentToolName: "bash",
          lastAssistantSnippet: "Checking workspace",
        },
        "2026-04-06T12:00:09.000Z",
        "heartbeat.run.event",
      ),
    ).toEqual({
      runId: "run-1",
      agentId: "agent-1",
      issueId: "issue-1",
      message: "Tool started",
      updatedAt: "2026-04-06T12:00:09.000Z",
      currentToolName: "bash",
      lastAssistantSnippet: "Checking workspace",
      lastEventAt: "2026-04-06T12:00:09.000Z",
    });
  });

  it("does not clear run tool context from null heartbeat event fields", () => {
    const patch = __liveUpdatesTestUtils.readRunLiveStatusPatchFromPayload(
      {
        runId: "run-1",
        agentId: "agent-1",
        issueId: "issue-1",
        message: null,
        currentToolName: null,
        lastAssistantSnippet: null,
        lastEventAt: "2026-04-06T12:00:10.000Z",
      },
      "2026-04-06T12:00:09.000Z",
      "heartbeat.run.event",
    );

    expect(patch).toEqual({
      runId: "run-1",
      agentId: "agent-1",
      issueId: "issue-1",
      updatedAt: "2026-04-06T12:00:09.000Z",
      lastEventAt: "2026-04-06T12:00:10.000Z",
    });
    expect(patch).not.toHaveProperty("message");
    expect(patch).not.toHaveProperty("currentToolName");
    expect(patch).not.toHaveProperty("lastAssistantSnippet");
  });

  it("refreshes issue document caches when a document activity event arrives", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: () => undefined,
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "issue",
        entityId: "issue-1",
        action: "issue.document_updated",
        actorType: "agent",
        actorId: "agent-1",
        details: {
          identifier: "PAP-9403",
          key: "plan",
        },
      },
      { userId: "user-1", agentId: null },
      { pathname: "/PAP/issues/PAP-9403", isForegrounded: true },
    );

    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.detail("issue-1"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.documents("issue-1"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.document("issue-1", "plan"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.documentRevisions("issue-1", "plan"),
    });
    expect(invalidations).toContainEqual({
      queryKey: ["issues", "document-annotations", "issue-1", "plan"],
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.documents("PAP-9403"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.document("PAP-9403", "plan"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.documentRevisions("PAP-9403", "plan"),
    });
    expect(invalidations).toContainEqual({
      queryKey: ["issues", "document-annotations", "PAP-9403", "plan"],
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.issues.documents("issue-1"),
      refetchType: "none",
    });
  });

  it("refreshes all issue document caches when document activity omits a document key", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: () => undefined,
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "issue",
        entityId: "issue-1",
        action: "issue.document_deleted",
        actorType: "agent",
        actorId: "agent-1",
        details: null,
      },
      { userId: "user-1", agentId: null },
    );

    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.documents("issue-1"),
    });
    expect(invalidations).toContainEqual({
      queryKey: ["issues", "document", "issue-1"],
    });
    expect(invalidations).toContainEqual({
      queryKey: ["issues", "document-revisions", "issue-1"],
    });
    expect(invalidations).toContainEqual({
      queryKey: ["issues", "document-annotations", "issue-1"],
    });
  });

  it("refreshes document annotation caches when annotation activity arrives", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: () => undefined,
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "issue",
        entityId: "issue-1",
        action: "issue.document_annotation_comment_added",
        actorType: "user",
        actorId: "user-2",
        details: {
          identifier: "PAP-9403",
          documentKey: "plan",
          threadId: "thread-1",
          commentId: "comment-1",
        },
      },
      { userId: "user-1", agentId: null },
    );

    expect(invalidations).toContainEqual({
      queryKey: ["issues", "document-annotations", "issue-1", "plan"],
    });
    expect(invalidations).toContainEqual({
      queryKey: ["issues", "document-annotations", "PAP-9403", "plan"],
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.issues.documents("issue-1"),
    });
  });

  it("refreshes routine description annotation caches when routine annotation activity arrives", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: () => undefined,
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "routine",
        entityId: "routine-1",
        action: "routine.document_annotation_comment_added",
        actorType: "user",
        actorId: "user-2",
        details: {
          documentKey: "description",
          threadId: "thread-1",
          commentId: "comment-1",
        },
      },
      { userId: "user-1", agentId: null },
    );

    expect(invalidations).toContainEqual({
      queryKey: ["routines"],
    });
    expect(invalidations).toContainEqual({
      queryKey: ["routines", "document-annotations", "routine-1", "description"],
    });
  });

  it("refreshes case document annotation caches when case annotation activity arrives", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: () => undefined,
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "case",
        entityId: "case-1",
        action: "case.document_annotation_comment_added",
        actorType: "user",
        actorId: "user-2",
        details: {
          documentKey: "body",
          threadId: "thread-1",
          commentId: "comment-1",
        },
      },
      { userId: "user-1", agentId: null },
    );

    expect(invalidations).toContainEqual({
      queryKey: queryKeys.cases.list("company-1"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.cases.detail("case-1"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.cases.events("case-1"),
    });
    expect(invalidations).toContainEqual({
      queryKey: ["cases", "document-annotations", "case-1", "body"],
    });
  });

  it("keeps self-authored comment events from refetching the active issue tree", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: () => undefined,
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "issue",
        entityId: "issue-1",
        action: "issue.comment_added",
        actorType: "user",
        actorId: "user-1",
        details: null,
      },
      { userId: "user-1", agentId: null },
    );

    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.detail("issue-1"),
      refetchType: "none",
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.activity("issue-1"),
      refetchType: "none",
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.comments("issue-1"),
      refetchType: "none",
    });
  });

  it("treats self-authored comment-driven issue updates as stale-only refreshes", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: () => undefined,
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "issue",
        entityId: "issue-1",
        action: "issue.updated",
        actorType: "user",
        actorId: "user-1",
        details: { source: "comment" },
      },
      { userId: "user-1", agentId: null },
    );

    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.detail("issue-1"),
      refetchType: "none",
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.activity("issue-1"),
      refetchType: "none",
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.issues.comments("issue-1"),
      refetchType: "none",
    });
  });

  it("keeps visible issue detail stale-only for downstream agent updates", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: (key: unknown) => {
        if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.detail("PAP-759"))) {
          return {
            id: "issue-1",
            identifier: "PAP-759",
            assigneeAgentId: "agent-1",
          };
        }
        return undefined;
      },
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "issue",
        entityId: "issue-1",
        action: "issue.updated",
        actorType: "system",
        actorId: "heartbeat",
        details: {
          identifier: "PAP-759",
          source: "deferred_comment_wake",
        },
      },
      { userId: null, agentId: null },
      { pathname: "/PAP/issues/PAP-759", isForegrounded: true },
    );

    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.detail("issue-1"),
      refetchType: "none",
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.activity("issue-1"),
      refetchType: "none",
    });
  });

  it("still actively refetches visible issue detail for board-authored updates", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: (key: unknown) => {
        if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.detail("PAP-759"))) {
          return {
            id: "issue-1",
            identifier: "PAP-759",
            assigneeAgentId: "agent-1",
          };
        }
        return undefined;
      },
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "issue",
        entityId: "issue-1",
        action: "issue.updated",
        actorType: "user",
        actorId: "user-2",
        details: {
          identifier: "PAP-759",
          status: "in_progress",
        },
      },
      { userId: "user-1", agentId: null },
      { pathname: "/PAP/issues/PAP-759", isForegrounded: true },
    );

    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.detail("issue-1"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.activity("issue-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.issues.detail("issue-1"),
      refetchType: "none",
    });
  });

  it("actively refreshes interactions materialized by a visible native status decision", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: (key: unknown) => {
        if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.detail("PAP-759"))) {
          return {
            id: "issue-1",
            identifier: "PAP-759",
            assigneeAgentId: "agent-1",
          };
        }
        return undefined;
      },
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "issue",
        entityId: "issue-1",
        action: "issue.updated",
        actorType: "system",
        actorId: "native-status-committer",
        details: {
          identifier: "PAP-759",
          source: "native_status_decision",
          toStatus: "in_review",
          reasonCode: "external_verification_required",
          effectCount: 2,
        },
      },
      { userId: null, agentId: null },
      { pathname: "/PAP/issues/PAP-759", isForegrounded: true },
    );

    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.detail("issue-1"),
      refetchType: "none",
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.interactions("issue-1"),
    });
    expect(invalidations).not.toContainEqual({
      queryKey: queryKeys.issues.interactions("issue-1"),
      refetchType: "none",
    });
  });

  it("keeps visible issue comment updates stale-only instead of refetching", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: (key: unknown) => {
        if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.detail("PAP-759"))) {
          return {
            id: "issue-1",
            identifier: "PAP-759",
            assigneeAgentId: "agent-1",
          };
        }
        return undefined;
      },
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "issue",
        entityId: "issue-1",
        action: "issue.comment_added",
        actorType: "agent",
        actorId: "agent-1",
        details: {
          identifier: "PAP-759",
          commentId: "comment-1",
          bodySnippet: "New agent comment",
        },
      },
      { userId: null, agentId: null },
      { pathname: "/PAP/issues/PAP-759", isForegrounded: true },
    );

    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.detail("issue-1"),
      refetchType: "none",
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.activity("issue-1"),
      refetchType: "none",
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.comments("issue-1"),
      refetchType: "none",
    });
  });

  it("refreshes visible issue run queries when the displayed run changes status", () => {
    const invalidations: unknown[] = [];
    const cache = new Map<string, unknown>([
      [JSON.stringify(queryKeys.issues.detail("PAP-759")), {
        id: "issue-1",
        identifier: "PAP-759",
        assigneeAgentId: "agent-1",
        executionRunId: "run-1",
        executionAgentNameKey: "codexcoder",
        executionLockedAt: new Date("2026-04-08T21:00:00.000Z"),
      }],
      [JSON.stringify(queryKeys.issues.detail("issue-1")), {
        id: "issue-1",
        identifier: "PAP-759",
        assigneeAgentId: "agent-1",
        executionRunId: "run-1",
        executionAgentNameKey: "codexcoder",
        executionLockedAt: new Date("2026-04-08T21:00:00.000Z"),
      }],
      [JSON.stringify(queryKeys.issues.activeRun("PAP-759")), {
        id: "run-1",
      }],
      [JSON.stringify(queryKeys.issues.activeRun("issue-1")), {
        id: "run-1",
      }],
      [JSON.stringify(queryKeys.issues.liveRuns("PAP-759")), [{ id: "run-1" }]],
      [JSON.stringify(queryKeys.issues.liveRuns("issue-1")), [{ id: "run-1" }]],
      [JSON.stringify(queryKeys.issues.runs("PAP-759")), [{ runId: "run-1" }]],
      [JSON.stringify(queryKeys.issues.runs("issue-1")), [{ runId: "run-1" }]],
    ]);
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: (key: unknown) => {
        return cache.get(JSON.stringify(key));
      },
      setQueryData: (key: unknown, updater: unknown) => {
        const cacheKey = JSON.stringify(key);
        const current = cache.get(cacheKey);
        cache.set(cacheKey, typeof updater === "function" ? updater(current) : updater);
      },
    };

    const invalidated = __liveUpdatesTestUtils.invalidateVisibleIssueRunQueries(
      queryClient as never,
      "/PAP/issues/PAP-759",
      {
        runId: "run-1",
        agentId: "agent-1",
        status: "succeeded",
      },
      { isForegrounded: true },
    );

    expect(invalidated).toBe(true);
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.detail("PAP-759"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.activity("PAP-759"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.runs("PAP-759"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.liveRuns("PAP-759"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.activeRun("PAP-759"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.activeRun("issue-1"),
    });
    // A native finalizer can persist its selected response without a separate
    // comment_added event. Terminal refresh must pick up that canonical reply.
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.comments("PAP-759"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.issues.comments("issue-1"),
    });
    expect(cache.get(JSON.stringify(queryKeys.issues.activeRun("PAP-759")))).toBeNull();
    expect(cache.get(JSON.stringify(queryKeys.issues.liveRuns("PAP-759")))).toEqual([]);
    expect(cache.get(JSON.stringify(queryKeys.issues.detail("PAP-759")))).toMatchObject({
      executionRunId: null,
      executionAgentNameKey: null,
      executionLockedAt: null,
    });
    expect(cache.get(JSON.stringify(queryKeys.issues.activeRun("issue-1")))).toBeNull();
    expect(cache.get(JSON.stringify(queryKeys.issues.liveRuns("issue-1")))).toEqual([]);
    expect(cache.get(JSON.stringify(queryKeys.issues.detail("issue-1")))).toMatchObject({
      executionRunId: null,
      executionAgentNameKey: null,
      executionLockedAt: null,
    });
  });

  it.each(["running", "queued", undefined])(
    "does not refetch comments on nonterminal run progress: %s",
    (status) => {
      const invalidations: unknown[] = [];
      const queryClient = {
        invalidateQueries: (input: unknown) => invalidations.push(input),
        getQueryCache: () => new QueryCache(),
        getQueryData: (key: unknown) => {
          if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.detail("PAP-759"))) {
            return { id: "issue-1", identifier: "PAP-759", assigneeAgentId: "agent-1" };
          }
          if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.activeRun("PAP-759"))) {
            return { id: "run-1" };
          }
          return undefined;
        },
      };
      expect(__liveUpdatesTestUtils.invalidateVisibleIssueRunQueries(
        queryClient as never,
        "/PAP/issues/PAP-759",
        { runId: "run-1", agentId: "agent-1", status },
        { isForegrounded: true },
      )).toBe(true);
      for (const ref of ["PAP-759", "issue-1"]) {
        expect(invalidations).not.toContainEqual({ queryKey: queryKeys.issues.comments(ref) });
      }
    },
  );

  it("ignores run status events for other issues", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: (key: unknown) => {
        if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.detail("PAP-759"))) {
          return {
            id: "issue-1",
            identifier: "PAP-759",
            assigneeAgentId: "agent-1",
          };
        }
        if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.activeRun("PAP-759"))) {
          return {
            id: "run-1",
          };
        }
        if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.liveRuns("PAP-759"))) {
          return [{ id: "run-1" }];
        }
        if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.runs("PAP-759"))) {
          return [{ runId: "run-1" }];
        }
        return undefined;
      },
      setQueryData: vi.fn(),
    };

    const invalidated = __liveUpdatesTestUtils.invalidateVisibleIssueRunQueries(
      queryClient as never,
      "/PAP/issues/PAP-759",
      {
        runId: "run-2",
        agentId: "agent-2",
        status: "succeeded",
      },
      { isForegrounded: true },
    );

    expect(invalidated).toBe(false);
    expect(invalidations).toEqual([]);
  });
});

describe("LiveUpdatesProvider visible issue comment hydration", () => {
  const commentPayload = {
    entityType: "issue",
    entityId: "issue-1",
    action: "issue.comment_added",
    actorType: "user",
    actorId: "user-1",
    details: { identifier: "PAP-759", commentId: "comment-9", source: "chat:openwa" },
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    getCommentMock.mockReset();
  });

  function cachedIssueClient() {
    const queryClient = new QueryClient();
    queryClient.setQueryData(queryKeys.issues.detail("PAP-759"), { id: "issue-1", identifier: "PAP-759", assigneeAgentId: "agent-1" });
    return queryClient;
  }

  it("hydrates a new comment on a visible task whose window lost focus", async () => {
    vi.stubGlobal("document", { visibilityState: "visible", hasFocus: () => false });
    getCommentMock.mockResolvedValueOnce({ id: "comment-9", issueId: "issue-1", body: "Pesan dari WhatsApp", createdAt: "2026-11-16T01:00:00.000Z" });
    const queryClient = cachedIssueClient();

    expect(__liveUpdatesTestUtils.shouldDeferVisibleIssueCommentActivity(queryClient, "/PAP/issues/PAP-759", commentPayload)).toBe(true);
    await expect(__liveUpdatesTestUtils.hydrateVisibleIssueComment(queryClient, "/PAP/issues/PAP-759", commentPayload)).resolves.toBe(true);

    expect(queryClient.getQueryData(queryKeys.issues.comments("issue-1"))).toMatchObject({ pages: [[{ id: "comment-9", body: "Pesan dari WhatsApp" }]] });
  });

  it("hydrates and stays silent for the comment shape an authenticated socket delivers", async () => {
    vi.stubGlobal("document", { visibilityState: "visible", hasFocus: () => true });
    getCommentMock.mockResolvedValueOnce({ id: "comment-9", issueId: "issue-1", body: "Pesan dari WhatsApp", createdAt: "2026-11-16T01:00:00.000Z" });
    const queryClient = cachedIssueClient();
    const authenticatedPayload = {
      action: "issue.comment_added",
      entityType: "issue",
      entityId: "issue-1",
      actorType: "user",
      actorId: "user-2",
      details: { commentId: "comment-9", source: "chat:openwa" },
    };

    await expect(__liveUpdatesTestUtils.hydrateVisibleIssueComment(queryClient, "/PAP/issues/PAP-759", authenticatedPayload)).resolves.toBe(true);
    expect(queryClient.getQueryData(queryKeys.issues.comments("issue-1"))).toMatchObject({ pages: [[{ id: "comment-9" }]] });
    expect(__liveUpdatesTestUtils.buildActivityToast(queryClient, "company-1", authenticatedPayload, { userId: "user-1", agentId: null })).toBeNull();
  });

  it("refetches the open task's comments when an event cannot be hydrated", async () => {
    const queryClient = cachedIssueClient();
    const commentsQuery = vi.fn(async () => ({ pages: [[]], pageParams: [null] }));
    const observer = new QueryObserver(queryClient, { queryKey: queryKeys.issues.comments("issue-1"), queryFn: commentsQuery });
    const unsubscribe = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    const withoutCommentId = { action: "issue.comment_added", entityType: "issue", entityId: "issue-1", actorType: "agent", actorId: "agent-1" };

    expect(__liveUpdatesTestUtils.shouldDeferVisibleIssueCommentActivity(queryClient, "/PAP/issues/PAP-759", withoutCommentId, { isForegrounded: true })).toBe(false);
    __liveUpdatesTestUtils.invalidateActivityQueries(queryClient, "company-1", withoutCommentId, { userId: null, agentId: null }, { pathname: "/PAP/issues/PAP-759", isForegrounded: true });

    await vi.waitFor(() => expect(commentsQuery).toHaveBeenCalledTimes(2));
    unsubscribe();
  });

  it("leaves a hidden task to the refresh it runs when it becomes visible", () => {
    vi.stubGlobal("document", { visibilityState: "hidden", hasFocus: () => false });

    expect(__liveUpdatesTestUtils.shouldDeferVisibleIssueCommentActivity(cachedIssueClient(), "/PAP/issues/PAP-759", commentPayload)).toBe(false);
  });

  it("does not run a stale inactive comment query when the open task receives a comment", async () => {
    const queryClient = cachedIssueClient();
    const staleQuery = vi.fn(async () => ({ pages: [[]], pageParams: [null] }));
    await queryClient.prefetchQuery({ queryKey: queryKeys.issues.comments("PAP-759"), queryFn: staleQuery });
    staleQuery.mockClear();

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient,
      "company-1",
      commentPayload,
      { userId: null, agentId: null },
      { pathname: "/PAP/issues/PAP-759", isForegrounded: true },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(staleQuery).not.toHaveBeenCalled();
    expect(queryClient.getQueryState(queryKeys.issues.comments("PAP-759"))?.isInvalidated).toBe(true);
  });

  it("hydrates the new comment into the cache the task page observes by id", async () => {
    getCommentMock.mockResolvedValueOnce({
      id: "comment-2",
      companyId: "company-1",
      issueId: "issue-1",
      authorAgentId: "agent-1",
      authorUserId: null,
      body: "Second comment",
      createdAt: "2026-04-13T15:00:00.000Z",
      updatedAt: "2026-04-13T15:00:00.000Z",
    });

    const setCalls: Array<{ key: unknown; value: unknown }> = [];
    const queryClient = {
      getQueryCache: () => new QueryCache(),
      getQueryData: (key: unknown) => {
        if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.detail("PAP-759"))) {
          return {
            id: "issue-1",
            identifier: "PAP-759",
            assigneeAgentId: "agent-1",
          };
        }
        if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.comments("issue-1"))) {
          return {
            pages: [[{
              id: "comment-1",
              companyId: "company-1",
              issueId: "issue-1",
              authorAgentId: null,
              authorUserId: "user-1",
              body: "First comment",
              createdAt: "2026-04-13T14:00:00.000Z",
              updatedAt: "2026-04-13T14:00:00.000Z",
            }]],
            pageParams: [null],
          };
        }
        return undefined;
      },
      setQueryData: (key: unknown, updater: (value: unknown) => unknown) => {
        const current = queryClient.getQueryData(key);
        setCalls.push({ key, value: updater(current) });
      },
      invalidateQueries: vi.fn(),
    };

    await __liveUpdatesTestUtils.hydrateVisibleIssueComment(
      queryClient as never,
      "/PAP/issues/PAP-759",
      {
        entityType: "issue",
        entityId: "issue-1",
        action: "issue.comment_added",
        details: {
          identifier: "PAP-759",
          commentId: "comment-2",
        },
      },
      { isForegrounded: true },
    );

    expect(getCommentMock).toHaveBeenCalledWith("PAP-759", "comment-2");
    const byIdWrite = setCalls.find(
      (call) => JSON.stringify(call.key) === JSON.stringify(queryKeys.issues.comments("issue-1")),
    );
    expect(byIdWrite?.value).toEqual({
      pages: [[
        {
          id: "comment-2",
          companyId: "company-1",
          issueId: "issue-1",
          authorAgentId: "agent-1",
          authorUserId: null,
          body: "Second comment",
          createdAt: "2026-04-13T15:00:00.000Z",
          updatedAt: "2026-04-13T15:00:00.000Z",
        },
        {
          id: "comment-1",
          companyId: "company-1",
          issueId: "issue-1",
          authorAgentId: null,
          authorUserId: "user-1",
          body: "First comment",
          createdAt: "2026-04-13T14:00:00.000Z",
          updatedAt: "2026-04-13T14:00:00.000Z",
        },
      ]],
      pageParams: [null],
    });
  });
});

describe("LiveUpdatesProvider visible issue toast suppression", () => {
  it("suppresses activity toasts for the issue page currently in view", () => {
    const queryClient = {
      getQueryCache: () => new QueryCache(),
      getQueryData: (key: unknown) => {
        if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.detail("PAP-759"))) {
          return {
            id: "issue-1",
            identifier: "PAP-759",
            assigneeAgentId: "agent-1",
          };
        }
        return undefined;
      },
    };

    expect(
      __liveUpdatesTestUtils.shouldSuppressActivityToastForVisibleIssue(
        queryClient as never,
        "/PAP/issues/PAP-759",
        {
          entityType: "issue",
          entityId: "issue-1",
          details: { identifier: "PAP-759" },
        },
        { isForegrounded: true },
      ),
    ).toBe(true);

    expect(
      __liveUpdatesTestUtils.shouldSuppressActivityToastForVisibleIssue(
        queryClient as never,
        "/PAP/issues/PAP-759",
        {
          entityType: "issue",
          entityId: "issue-2",
          details: { identifier: "PAP-760" },
        },
        { isForegrounded: true },
      ),
    ).toBe(false);
  });

  it("suppresses run and agent status toasts for the assignee of the visible issue", () => {
    const queryClient = {
      getQueryCache: () => new QueryCache(),
      getQueryData: (key: unknown) => {
        if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.activeRun("PAP-759"))) return { id: "run-1" };
        if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.detail("PAP-759"))) {
          return {
            id: "issue-1",
            identifier: "PAP-759",
            assigneeAgentId: "agent-1",
          };
        }
        return undefined;
      },
    };

    expect(
      __liveUpdatesTestUtils.shouldSuppressRunStatusToastForVisibleIssue(
        queryClient as never,
        "/PAP/issues/PAP-759",
        {
          runId: "run-1",
          agentId: "agent-1",
        },
        { isForegrounded: true },
      ),
    ).toBe(true);

    expect(
      __liveUpdatesTestUtils.shouldSuppressAgentStatusToastForVisibleIssue(
        queryClient as never,
        "/PAP/issues/PAP-759",
        {
          agentId: "agent-1",
          status: "running",
        },
        { isForegrounded: true },
      ),
    ).toBe(true);
  });
});

describe("LiveUpdatesProvider run lifecycle toasts", () => {
  it("does not build start or success toasts for agent runs", () => {
    const queryClient = {
      getQueryCache: () => new QueryCache(),
      getQueryData: () => [],
    };

    expect(
      __liveUpdatesTestUtils.buildAgentStatusToast(
        {
          agentId: "agent-1",
          status: "running",
        },
        () => "CodexCoder",
        queryClient as never,
        "company-1",
      ),
    ).toBeNull();

    expect(
      __liveUpdatesTestUtils.buildRunStatusToast(
        {
          runId: "run-1",
          agentId: "agent-1",
          status: "succeeded",
        },
        () => "CodexCoder",
      ),
    ).toBeNull();
  });

  it.each(["cancelled", "failed"])("does not toast an intentional legacy interruption reported as %s", (status) => {
    expect(__liveUpdatesTestUtils.buildRunStatusToast({
      runId: "interrupted-run", agentId: "agent-1", status,
      errorCode: "operator_interrupted", error: "Interrupted to send queued messages",
    }, () => "Assistant")).toBeNull();
  });

  it("does not toast a failed run that Wardmote retries on its own", () => {
    expect(__liveUpdatesTestUtils.buildRunStatusToast({
      runId: "stream-run", agentId: "agent-1", status: "failed",
      errorCode: "omp_stream_interrupted", error: "Upstream response stream was interrupted",
      autoRetryExpected: true,
    }, () => "Yanto")).toBeNull();
  });

  it.each([false, undefined])("still toasts a failed run when no automatic retry is expected (%s)", (autoRetryExpected) => {
    expect(__liveUpdatesTestUtils.buildRunStatusToast({
      runId: "stream-run", agentId: "agent-1", status: "failed",
      errorCode: "omp_stream_interrupted", error: "Upstream response stream was interrupted",
      autoRetryExpected,
    }, () => "Yanto")).toMatchObject({ title: "Yanto run failed", tone: "error" });
  });

  describe("failed run whose automatic retry is withdrawn", () => {
    const companyId = "company-1";
    const failed = { runId: "stream-run", agentId: "agent-1", status: "failed", errorCode: "omp_stream_interrupted", error: "Upstream response stream was interrupted", finishedAt: "2026-12-01T10:00:00.000Z" };

    function deliver(pushToast: (toast: unknown) => string | null, gate: { cooldownHits: Map<string, number[]>; suppressUntil: number; observedRunOutcomes: Set<string> }, payload: Record<string, unknown>) {
      __liveUpdatesTestUtils.handleLiveEvent(
        new QueryClient(),
        companyId,
        "/PAP/dashboard",
        { id: 1, companyId, type: "heartbeat.run.status", createdAt: "2026-12-01T10:00:01.000Z", payload } as never,
        pushToast as never,
        gate,
        { userId: "user-1", agentId: null },
      );
    }

    const freshGate = () => ({ cooldownHits: new Map<string, number[]>(), suppressUntil: 0, observedRunOutcomes: new Set<string>() });

    it("toasts when the server withdraws the expected retry after announcing it", () => {
      const pushToast = vi.fn(() => "toast");
      const gate = freshGate();
      deliver(pushToast, gate, { ...failed, autoRetryExpected: true });
      expect(pushToast).not.toHaveBeenCalled();
      deliver(pushToast, gate, { ...failed, autoRetryExpected: false });
      expect(pushToast).toHaveBeenCalledTimes(1);
      expect(pushToast).toHaveBeenCalledWith(expect.objectContaining({ title: "Agent run failed", tone: "error" }));
    });

    it("stays silent while the expected retry stands", () => {
      const pushToast = vi.fn(() => "toast");
      const gate = freshGate();
      deliver(pushToast, gate, { ...failed, autoRetryExpected: true });
      deliver(pushToast, gate, { ...failed, autoRetryExpected: true });
      expect(pushToast).not.toHaveBeenCalled();
    });

    it("toasts a repeated withdrawal once", () => {
      const pushToast = vi.fn(() => "toast");
      const gate = freshGate();
      deliver(pushToast, gate, { ...failed, autoRetryExpected: true });
      deliver(pushToast, gate, { ...failed, autoRetryExpected: false });
      deliver(pushToast, gate, { ...failed, autoRetryExpected: false });
      expect(pushToast).toHaveBeenCalledTimes(1);
    });
  });

  it("still builds failure toasts for agent errors and failed runs", () => {
    const queryClient = {
      getQueryCache: () => new QueryCache(),
      getQueryData: () => [
        {
          id: "agent-1",
          title: "Software Engineer",
        },
      ],
    };

    expect(
      __liveUpdatesTestUtils.buildAgentStatusToast(
        {
          agentId: "agent-1",
          status: "error",
        },
        () => "CodexCoder",
        queryClient as never,
        "company-1",
      ),
    ).toMatchObject({
      title: "CodexCoder errored",
      body: "Software Engineer",
      tone: "error",
    });

    expect(
      __liveUpdatesTestUtils.buildRunStatusToast(
        {
          runId: "run-1",
          agentId: "agent-1",
          status: "failed",
          error: "boom",
        },
        () => "CodexCoder",
      ),
    ).toMatchObject({
      title: "CodexCoder run failed",
      body: "boom",
      tone: "error",
    });
  });

  it("turns an unlinked chat isolation precondition into one actionable warning without an agent UUID", () => {
    expect(
      __liveUpdatesTestUtils.buildRunStatusToast(
        {
          runId: "run-low-trust",
          agentId: "31f56712-3944-423e-b7c7-404bb8fbb993",
          status: "failed",
          error: "Low-trust execution requires isolated workspaces to be enabled.",
          errorCode: "low_trust_isolation_unavailable",
          contextSource: "chat:slack",
        },
        () => "Maya E2E",
      ),
    ).toEqual({
      title: "Maya E2E couldn't start this chat",
      body: "This external chat identity isn't linked, and isolated guest workspaces are disabled. Link the identity in Connectors or enable isolated workspaces, then start a new task.",
      tone: "warn",
      ttlMs: 10_000,
      action: { label: "Open chat connections", href: "/apps" },
      dedupeKey: "run-status:run-low-trust:failed",
    });

    expect(
      __liveUpdatesTestUtils.buildRunStatusToast(
        {
          runId: "run-low-trust-uncached",
          agentId: "31f56712-3944-423e-b7c7-404bb8fbb993",
          status: "failed",
          errorCode: "low_trust_isolation_unavailable",
          contextSource: "chat:slack",
        },
        () => null,
      )?.title,
    ).toBe("Agent couldn't start this chat");
  });

  it("keeps non-chat and genuine runtime failures on the ordinary error path", () => {
    expect(
      __liveUpdatesTestUtils.buildRunStatusToast(
        {
          runId: "run-low-trust-board",
          agentId: "agent-1",
          status: "failed",
          error: "Low-trust execution requires isolated workspaces to be enabled.",
          errorCode: "low_trust_isolation_unavailable",
          contextSource: "issue.assignment",
        },
        () => "CodexCoder",
      ),
    ).toMatchObject({
      title: "CodexCoder run failed",
      tone: "error",
      action: { label: "View run" },
    });

    expect(
      __liveUpdatesTestUtils.buildRunStatusToast(
        {
          runId: "run-adapter-failure",
          agentId: "agent-1",
          status: "failed",
          error: "Adapter process exited",
          errorCode: "adapter_failed",
          contextSource: "chat:slack",
        },
        () => "CodexCoder",
      ),
    ).toMatchObject({
      title: "CodexCoder run failed",
      body: "Adapter process exited",
      tone: "error",
      action: { label: "View run" },
    });
  });
});

describe("applyRunLifecycleToCompanyLiveRuns", () => {
  function makeClient(initial: Array<{ id: string; status: string }>) {
    const initialDetail = initial.find((run) => run.id === "run-1");
    const cache = new Map<string, unknown>([
      [JSON.stringify(queryKeys.liveRuns("company-1")), initial],
      [JSON.stringify(queryKeys.runDetail("run-1")), initialDetail],
    ]);
    const client = {
      getQueryCache: () => new QueryCache(),
      getQueryData: (key: unknown) => cache.get(JSON.stringify(key)),
      setQueryData: (key: unknown, updater: unknown) => {
        const cacheKey = JSON.stringify(key);
        const current = cache.get(cacheKey);
        cache.set(cacheKey, typeof updater === "function" ? updater(current) : updater);
      },
    };
    const read = () => cache.get(JSON.stringify(queryKeys.liveRuns("company-1")));
    const readDetail = () => cache.get(JSON.stringify(queryKeys.runDetail("run-1")));
    return { client, read, readDetail };
  }

  it("removes a run on a terminal status (patched, no refetch needed)", () => {
    const { client, read, readDetail } = makeClient([{ id: "run-1", status: "running" }, { id: "run-2", status: "running" }]);
    const patched = __liveUpdatesTestUtils.applyRunLifecycleToCompanyLiveRuns(
      client as never,
      "company-1",
      {
        runId: "run-1",
        status: "succeeded",
        finishedAt: "2026-07-24T10:00:00.000Z",
        error: null,
        errorCode: null,
      },
    );
    expect(patched).toBe(true);
    expect(read()).toEqual([{ id: "run-2", status: "running" }]);
    expect(readDetail()).toEqual(expect.objectContaining({
      status: "succeeded",
      finishedAt: "2026-07-24T10:00:00.000Z",
      error: null,
      errorCode: null,
    }));
  });

  it("patches status in place for a run already in the list", () => {
    const { client, read } = makeClient([{ id: "run-1", status: "queued" }]);
    const patched = __liveUpdatesTestUtils.applyRunLifecycleToCompanyLiveRuns(
      client as never,
      "company-1",
      { runId: "run-1", status: "running" },
    );
    expect(patched).toBe(true);
    expect(read()).toEqual([{ id: "run-1", status: "running" }]);
  });

  it("patches the selected run detail when a queued run starts", () => {
    const { client, readDetail } = makeClient([{ id: "run-1", status: "queued" }]);

    __liveUpdatesTestUtils.applyRunLifecycleToCompanyLiveRuns(
      client as never,
      "company-1",
      {
        runId: "run-1",
        status: "running",
        startedAt: "2026-07-24T09:59:00.000Z",
        error: null,
        errorCode: null,
      },
    );

    expect(readDetail()).toEqual(expect.objectContaining({
      id: "run-1",
      status: "running",
      startedAt: "2026-07-24T09:59:00.000Z",
      error: null,
      errorCode: null,
    }));
  });

  it("reports not-patched for a genuinely new run so the caller refetches", () => {
    const { client, read } = makeClient([{ id: "run-1", status: "running" }]);
    const patched = __liveUpdatesTestUtils.applyRunLifecycleToCompanyLiveRuns(
      client as never,
      "company-1",
      { runId: "run-new", status: "running" },
    );
    expect(patched).toBe(false);
    expect(read()).toEqual([{ id: "run-1", status: "running" }]); // unchanged
  });
});

describe("LiveUpdatesProvider summary slot invalidation", () => {
  it("invalidates the slot and revisions queries on summary_slot.write", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: () => undefined,
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "summary_slot",
        entityId: "slot-1",
        action: "summary_slot.write",
        details: {
          scopeKind: "project",
          scopeId: "project-1",
          slotKey: "header",
          revisionId: "rev-2",
        },
      },
      { userId: null, agentId: null },
    );

    expect(invalidations).toContainEqual({
      queryKey: queryKeys.summarySlots.detail("company-1", "project", "header", "project-1"),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.summarySlots.revisions("company-1", "project", "header", "project-1"),
    });
  });

  it("maps a null scopeId to a company-scoped slot key", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: () => undefined,
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "summary_slot",
        entityId: "slot-1",
        action: "summary_slot.write",
        details: { scopeKind: "company", scopeId: null, slotKey: "header" },
      },
      { userId: null, agentId: null },
    );

    expect(invalidations).toContainEqual({
      queryKey: queryKeys.summarySlots.detail("company-1", "company", "header", null),
    });
    expect(invalidations).toContainEqual({
      queryKey: queryKeys.summarySlots.revisions("company-1", "company", "header", null),
    });
  });

  it("skips slot invalidation when scope details are missing", () => {
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => {
        invalidations.push(input);
      },
      getQueryCache: () => new QueryCache(),
      getQueryData: () => undefined,
    };

    __liveUpdatesTestUtils.invalidateActivityQueries(
      queryClient as never,
      "company-1",
      {
        entityType: "summary_slot",
        entityId: "slot-1",
        action: "summary_slot.write",
        details: null,
      },
      { userId: null, agentId: null },
    );

    expect(
      invalidations.some(
        (entry) =>
          Array.isArray((entry as { queryKey?: unknown[] }).queryKey) &&
          (entry as { queryKey: unknown[] }).queryKey[0] === "summary-slots",
      ),
    ).toBe(false);
  });
});

describe("dispatchLiveEventToSubscribers", () => {
  const baseEvent = {
    id: 1,
    companyId: "company-1",
    type: "heartbeat.run.progress" as const,
    createdAt: "2026-07-15T00:00:00.000Z",
    payload: { issueId: "issue-1" },
  };

  it("delivers events for the active company to every subscriber", () => {
    const received: unknown[] = [];
    const subscribers = new Set<(event: never) => void>([
      (event) => received.push(["a", event]),
      (event) => received.push(["b", event]),
    ]);

    __liveUpdatesTestUtils.dispatchLiveEventToSubscribers(
      subscribers as never,
      "company-1",
      baseEvent as never,
    );

    expect(received).toHaveLength(2);
  });

  it("drops events for other companies", () => {
    const received: unknown[] = [];
    const subscribers = new Set<(event: never) => void>([() => received.push("hit")]);

    __liveUpdatesTestUtils.dispatchLiveEventToSubscribers(
      subscribers as never,
      "company-2",
      baseEvent as never,
    );

    expect(received).toHaveLength(0);
  });

  it("isolates a throwing subscriber from the rest", () => {
    const received: string[] = [];
    const subscribers = new Set<(event: never) => void>([
      () => {
        throw new Error("boom");
      },
      () => received.push("still-called"),
    ]);

    expect(() =>
      __liveUpdatesTestUtils.dispatchLiveEventToSubscribers(
        subscribers as never,
        "company-1",
        baseEvent as never,
      ),
    ).not.toThrow();
    expect(received).toEqual(["still-called"]);
  });
});

describe("task subtree notification context", () => {
  const root = { id: "root", companyId: "company", identifier: "PAP-204", assigneeAgentId: "parent-agent" };
  const descendants = [{ id: "child", identifier: "PAP-205", assigneeAgentId: "child-agent", executionRunId: "child-run" }];
  const queryClient = {
    getQueryCache: () => new QueryCache(),
    getQueryData: (key: unknown) => {
      if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.detail("PAP-204"))) return root;
      if (JSON.stringify(key) === JSON.stringify(queryKeys.issues.listByDescendantRoot("company", "root"))) return descendants;
    },
  };
  it("suppresses descendant cancellation and activity on the visible subtree", () => {
    expect(__liveUpdatesTestUtils.shouldSuppressRunStatusToastForVisibleIssue(queryClient as never, "/PAP/issues/PAP-204", { runId: "child-run", agentId: "child-agent", status: "cancelled" }, { isForegrounded: true })).toBe(true);
    expect(__liveUpdatesTestUtils.shouldSuppressActivityToastForVisibleIssue(queryClient as never, "/PAP/issues/PAP-204", { entityType: "issue", entityId: "child" }, { isForegrounded: true })).toBe(true);
  });
  it("uses the event task when a terminal run has already left the cache", () => {
    expect(__liveUpdatesTestUtils.shouldSuppressRunStatusToastForVisibleIssue(queryClient as never, "/PAP/issues/PAP-204", { issueId: "root", runId: "finished-run" }, { isForegrounded: true })).toBe(true);
    expect(__liveUpdatesTestUtils.shouldSuppressRunStatusToastForVisibleIssue(queryClient as never, "/PAP/issues/PAP-204", { issueId: "unrelated", runId: "child-run", agentId: "child-agent" }, { isForegrounded: true })).toBe(false);
  });
  it("retains notifications for unrelated tasks and background pages", () => {
    for (const [agentId, foregrounded] of [["other-agent", true], ["child-agent", true], ["child-agent", false]] as const) {
      expect(__liveUpdatesTestUtils.shouldSuppressRunStatusToastForVisibleIssue(queryClient as never, "/PAP/issues/PAP-204", { agentId, runId: "another-run", status: "cancelled" }, { isForegrounded: foregrounded })).toBe(false);
    }
  });
  it("suppresses the run shown on its own run detail page", () => {
    expect(__liveUpdatesTestUtils.shouldSuppressRunStatusToastForVisibleIssue(queryClient as never, "/PAP/agents/alex/runs/child-run", { runId: "child-run" }, { isForegrounded: true })).toBe(true);
  });
});

describe("activity toast attribution", () => {
  const build = __liveUpdatesTestUtils.buildActivityToast;
  const payload = { action: "issue.created", entityType: "issue", entityId: "task-1", actorType: "user", actorId: "user-1", actorName: "Alex Example", actorImage: "/alex.png" };
  it.each(["issue.created", "issue.updated", "issue.comment_added"])("hides the viewer's own %s", (action) => {
    expect(build(new QueryClient(), "company", { ...payload, action }, { userId: "user-1", agentId: null })).toBeNull();
  });
  it("hides an agent's own action", () => {
    expect(build(new QueryClient(), "company", { ...payload, actorType: "agent", actorId: "agent-1" }, { userId: null, agentId: "agent-1" })).toBeNull();
  });
  it("uses the real name and photo with an empty directory cache", () => {
    const toast = build(new QueryClient(), "company", payload, { userId: "other-user", agentId: null });
    expect(toast?.title).toBe("Alex Example created Task task-1");
    expect(toast?.actor).toMatchObject({ type: "user", name: "Alex Example", image: "/alex.png" });
  });
  it("uses the agent's custom avatar with an empty agent cache", () => {
    const appearance = { schemaVersion: 1, characterVersion: "cap-v1", paletteId: "bubblegum-sky", customAvatarAssetId: "11111111-1111-4111-8111-111111111111" };
    const toast = build(new QueryClient(), "company", { ...payload, actorType: "agent", actorId: "agent-1", actorName: "Coder", actorAppearance: appearance }, { userId: "user-1", agentId: null });
    expect(toast?.title).toBe("Coder created Task task-1");
    expect(toast?.actor?.appearance).toEqual(appearance);
  });
  it("keeps system activity distinct from people", () => {
    const toast = build(new QueryClient(), "company", { ...payload, actorType: "system", actorName: undefined }, { userId: "user-1", agentId: null });
    expect(toast?.title).toBe("System created Task task-1");
    expect(toast?.actor).toBeUndefined();
  });
});


describe("run log cache patch throttling", () => {
  const companyId = "company-1";
  const issueId = "issue-1";
  const runId = "run-1";
  const pathname = "/PAP/issues/PAP-1";
  const T = (seconds: string) => `2026-01-01T00:00:0${seconds}.000Z`;

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function seedClient() {
    const client = new QueryClient();
    const run = {
      id: runId,
      issueId,
      agentId: "agent-1",
      lastEventAt: T("0"),
      currentStatusMessage: "start",
    };
    client.setQueryData(queryKeys.issues.detail(issueId), {
      id: issueId,
      companyId,
      identifier: "PAP-1",
    });
    client.setQueryData(queryKeys.liveRuns(companyId), [run]);
    client.setQueryData(queryKeys.issues.liveRuns(issueId), [run]);
    return client;
  }

  function makeDispatch(client: QueryClient) {
    const throttle = __liveUpdatesTestUtils.createRunLogPatchThrottle();
    return (event: unknown) =>
      __liveUpdatesTestUtils.handleLiveEvent(
        client,
        companyId,
        pathname,
        event as never,
        () => null,
        {
          cooldownHits: new Map(),
          suppressUntil: 0,
          observedRunOutcomes: new Set<string>(),
        },
        { userId: null, agentId: null },
        throttle,
      );
  }

  const logEvent = (ts: string) => ({
    id: 1,
    companyId,
    type: "heartbeat.run.log",
    createdAt: ts,
    payload: { runId, issueId, ts },
  });

  const liveRun = (client: QueryClient) =>
    client.getQueryData<
      Array<{ lastEventAt?: string; currentStatusMessage?: string | null }>
    >(queryKeys.issues.liveRuns(issueId))?.[0];

  it("shows the first log chunk at once, then only the newest one per second", () => {
    const client = seedClient();
    const dispatch = makeDispatch(client);

    dispatch(logEvent(T("1")));
    expect(liveRun(client)?.lastEventAt).toBe(T("1"));

    dispatch(logEvent(T("2")));
    dispatch(logEvent(T("3")));
    expect(liveRun(client)?.lastEventAt).toBe(T("1"));

    vi.advanceTimersByTime(1000);
    expect(liveRun(client)?.lastEventAt).toBe(T("3"));

    vi.advanceTimersByTime(5000);
    expect(liveRun(client)?.lastEventAt).toBe(T("3"));
    client.clear();
  });

  it("never delays a progress update queued behind log chunks", () => {
    const client = seedClient();
    const dispatch = makeDispatch(client);

    dispatch(logEvent(T("1")));
    dispatch(logEvent(T("2")));
    dispatch({
      id: 9,
      companyId,
      type: "heartbeat.run.progress",
      createdAt: T("2"),
      payload: {
        runId,
        issueId,
        agentId: "agent-1",
        status: "running",
        message: "writing the patch",
        updatedAt: T("2"),
        lastEventAt: T("2"),
      },
    });

    expect(liveRun(client)?.currentStatusMessage).toBe("writing the patch");
    expect(liveRun(client)?.lastEventAt).toBe(T("2"));
    client.clear();
  });

  it("keeps the last log timestamp after the stream stops", () => {
    const client = seedClient();
    const dispatch = makeDispatch(client);

    for (let i = 1; i <= 9; i += 1) dispatch(logEvent(T(String(i))));
    vi.advanceTimersByTime(3000);

    expect(liveRun(client)?.lastEventAt).toBe(T("9"));
    client.clear();
  });
});

describe("LiveUpdatesProvider issue list live updates", () => {
  const tasksKey = [...queryKeys.issues.list("company-1"), "compact", "infinite", 100];
  const inboxKey = [...queryKeys.issues.listMineByMe("company-1"), "compact", 500];
  const descendantsKey = queryKeys.issues.listByDescendantRoot("company-1", "root");
  const row = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    companyId: "company-1",
    title: `Task ${id}`,
    status: "todo",
    priority: "medium",
    updatedAt: "2026-10-01T00:00:00.000Z",
    lastActivityAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  });

  function seededClient() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    client.setQueryData(tasksKey, {
      pages: [[row("a"), row("issue-1")], [row("c")]],
      pageParams: [0, 2],
    });
    client.setQueryData(inboxKey, Array.from({ length: 150 }, (_, index) => row(index === 7 ? "issue-1" : `inbox-${index}`)));
    client.setQueryData(descendantsKey, [row("issue-1"), row("child")]);
    return client;
  }

  function observe(client: QueryClient, key: readonly unknown[]) {
    const fetches: unknown[] = [];
    const observer = client.getQueryCache().find({ queryKey: key, exact: true })!;
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "fetch" && event.query === observer) fetches.push(event.query.queryKey);
    });
    return { fetches, unsubscribe };
  }

  it("patches the changed issue in cached lists and defers refetching large lists", async () => {
    const client = seededClient();
    const fetchIssues = vi.fn(async () => [] as unknown[]);
    for (const key of [tasksKey, inboxKey, descendantsKey]) {
      client.getQueryCache().build(client, { queryKey: key, queryFn: fetchIssues });
    }
    const unobserved = [tasksKey, inboxKey, descendantsKey].map((key) => observe(client, key));

    __liveUpdatesTestUtils.invalidateActivityQueries(
      client,
      "company-1",
      {
        entityType: "issue",
        entityId: "issue-1",
        action: "issue.updated",
        details: {
          changes: {
            status: { from: "todo", to: "in_progress" },
            description: { from: "a", to: "b", updated: true },
          },
        },
      },
      { userId: null, agentId: null },
      { occurredAt: "2026-10-08T10:00:00.000Z" },
    );

    const tasks = client.getQueryData<{ pages: Array<Array<Record<string, unknown>>> }>(tasksKey)!;
    expect(tasks.pages[0]![1]).toMatchObject({ id: "issue-1", status: "in_progress", lastActivityAt: "2026-10-08T10:00:00.000Z" });
    expect(tasks.pages[0]![1]).not.toHaveProperty("description");
    expect(tasks.pages[1]![0]).toBe(client.getQueryData<{ pages: unknown[][] }>(tasksKey)!.pages[1]![0]);
    expect(client.getQueryData<Array<Record<string, unknown>>>(inboxKey)![7]).toMatchObject({ status: "in_progress" });
    expect(client.getQueryState(tasksKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(inboxKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(descendantsKey)?.isInvalidated).toBe(true);
    await Promise.resolve();
    expect(unobserved.map(({ fetches }) => fetches.length)).toEqual([0, 0, 0]);
    for (const { unsubscribe } of unobserved) unsubscribe();
    client.clear();
  });

  it("refetches only small active lists immediately and leaves large active lists to the periodic refresh", async () => {
    const client = seededClient();
    const fetched: string[] = [];
    const unsubscribers = [tasksKey, inboxKey, descendantsKey].map((key) =>
      new QueryObserver(client, {
        queryKey: key,
        staleTime: Infinity,
        queryFn: async () => {
          fetched.push(JSON.stringify(key));
          return client.getQueryData(key);
        },
      }).subscribe(() => undefined),
    );

    __liveUpdatesTestUtils.invalidateActivityQueries(
      client,
      "company-1",
      { entityType: "issue", entityId: "issue-1", action: "issue.comment_added", details: null },
      { userId: null, agentId: null },
      { occurredAt: "2026-10-08T10:00:00.000Z" },
    );
    await vi.waitFor(() => expect(fetched).toContain(JSON.stringify(descendantsKey)));
    expect(fetched).not.toContain(JSON.stringify(tasksKey));
    expect(fetched).not.toContain(JSON.stringify(inboxKey));

    await __liveUpdatesTestUtils.refreshInvalidatedLiveLists(client, "company-1");
    expect(fetched).toContain(JSON.stringify(tasksKey));
    expect(fetched).toContain(JSON.stringify(inboxKey));
    const fetchCount = fetched.length;
    await __liveUpdatesTestUtils.refreshInvalidatedLiveLists(client, "company-1");
    expect(fetched).toHaveLength(fetchCount);

    for (const unsubscribe of unsubscribers) unsubscribe();
    client.clear();
  });

  it("marks run lists stale only on terminal run status", () => {
    const invalidations: Array<Record<string, unknown>> = [];
    const queryClient = { invalidateQueries: (input: Record<string, unknown>) => invalidations.push(input) };
    __liveUpdatesTestUtils.invalidateHeartbeatQueries(queryClient as never, "company-1", { runId: "run-1", status: "running" });
    expect(invalidations).not.toContainEqual({ queryKey: queryKeys.heartbeats("company-1") });
    expect(invalidations).not.toContainEqual({ queryKey: queryKeys.heartbeats("company-1"), refetchType: "none" });
    __liveUpdatesTestUtils.invalidateHeartbeatQueries(queryClient as never, "company-1", { runId: "run-1", status: "failed" });
    expect(invalidations).toContainEqual({ queryKey: queryKeys.heartbeats("company-1"), refetchType: "none" });
    expect(invalidations).not.toContainEqual({ queryKey: queryKeys.heartbeats("company-1") });
  });
});


describe("LiveUpdatesProvider queued comment refresh", () => {
  it.each(["issue.queued_comment_steered", "issue.queued_comments_interrupted", "issue.comment_added"])(
    "refreshes the queued-comment queue on %s instead of relying on a 1 s poll",
    (action) => {
      const invalidations: unknown[] = [];
      const queryClient = {
        invalidateQueries: (input: unknown) => invalidations.push(input),
        getQueryCache: () => new QueryCache(),
        getQueryData: () => undefined,
      };
      __liveUpdatesTestUtils.invalidateActivityQueries(
        queryClient as never,
        "company-1",
        { entityType: "issue", entityId: "issue-1", action, details: null },
        { userId: null, agentId: null },
      );
      expect(invalidations).toContainEqual({ queryKey: queryKeys.issues.queuedComments("issue-1") });
    },
  );

  it("refreshes the visible queue on run lifecycle events but not on progress events", () => {
    const cache = new Map<string, unknown>([
      [JSON.stringify(queryKeys.issues.detail("PAP-1")), { id: "issue-1", identifier: "PAP-1", assigneeAgentId: "agent-1", executionRunId: "run-1" }],
      [JSON.stringify(queryKeys.issues.detail("issue-1")), { id: "issue-1", identifier: "PAP-1", assigneeAgentId: "agent-1", executionRunId: "run-1" }],
    ]);
    const invalidations: unknown[] = [];
    const queryClient = {
      invalidateQueries: (input: unknown) => invalidations.push(input),
      getQueryCache: () => new QueryCache(),
      getQueryData: (key: unknown) => cache.get(JSON.stringify(key)),
      setQueryData: () => undefined,
    };
    __liveUpdatesTestUtils.invalidateVisibleIssueRunQueries(
      queryClient as never,
      "/PAP/issues/PAP-1",
      { runId: "run-1", agentId: "agent-1" },
      { isForegrounded: true },
    );
    expect(invalidations).not.toContainEqual({ queryKey: queryKeys.issues.queuedComments("PAP-1") });
    __liveUpdatesTestUtils.invalidateVisibleIssueRunQueries(
      queryClient as never,
      "/PAP/issues/PAP-1",
      { runId: "run-1", agentId: "agent-1", status: "running" },
      { isForegrounded: true, runLifecycleEvent: true },
    );
    expect(invalidations).toContainEqual({ queryKey: queryKeys.issues.queuedComments("PAP-1") });
  });
});


describe("LiveUpdatesProvider Decisions badge invalidation", () => {
  const companyId = "company-1";
  const badgeKey = queryKeys.attentionCount(companyId);
  const pageKey = [...queryKeys.attention(companyId), "with-dismissed", null, null];
  const expiredKey = queryKeys.decisions.list(companyId, "expired");

  function feed(items: Array<Record<string, unknown>> = []) {
    return { companyId, generatedAt: "2026-10-09T00:00:00.000Z", totalCount: items.length, deskBadgeCount: 2, nextCursor: null, items };
  }

  function badge(input: { failedRuns?: number; errorAgentIds?: string[] } = {}) {
    return {
      count: 2,
      updatedAt: "2026-10-09T00:00:00.000Z",
      countsBySourceKind: { failed_run: input.failedRuns ?? 0, agent_error_alert: input.errorAgentIds?.length ?? 0 },
      errorAgentIds: input.errorAgentIds ?? [],
    };
  }

  function seed(items: Array<Record<string, unknown>> = []) {
    const client = new QueryClient();
    client.setQueryData(badgeKey, badge());
    client.setQueryData(pageKey, feed(items));
    client.setQueryData(expiredKey, []);
    return client;
  }

  function seedBadgeOnly(input: { failedRuns?: number; errorAgentIds?: string[] }) {
    const client = new QueryClient();
    client.setQueryData(badgeKey, badge(input));
    return client;
  }

  function dispatch(client: QueryClient, type: string, payload: Record<string, unknown>) {
    __liveUpdatesTestUtils.handleLiveEvent(
      client,
      companyId,
      "/PAP/dashboard",
      { id: 1, companyId, type, createdAt: "2026-10-09T00:00:01.000Z", payload } as never,
      () => null,
      { cooldownHits: new Map(), suppressUntil: 0, observedRunOutcomes: new Set<string>() },
      { userId: "user-1", agentId: null },
    );
  }

  const stale = (client: QueryClient, key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated === true;

  it.each([
    ["agent-created interaction", { entityType: "issue", entityId: "issue-1", action: "issue.thread_interaction_created", actorType: "agent", actorId: "agent-1" }],
    ["answered interaction", { entityType: "issue", entityId: "issue-1", action: "issue.thread_interaction_answered", actorType: "user", actorId: "user-2" }],
    ["expired interaction", { entityType: "issue", entityId: "issue-1", action: "issue.thread_interaction_expired", actorType: "system", actorId: "sweeper" }],
    ["unblocked issue", { entityType: "issue", entityId: "issue-1", action: "issue.updated", details: { status: "todo" } }],
    ["resolved blockers", { entityType: "issue", entityId: "issue-1", action: "issue.blockers_updated" }],
    ["recovery action resolved", { entityType: "issue", entityId: "issue-1", action: "issue.recovery_action_resolved" }],
    ["approved approval", { entityType: "approval", entityId: "approval-1", action: "approval.approved" }],
    ["new approval", { entityType: "approval", entityId: "approval-1", action: "approval.created" }],
    ["created decision", { entityType: "decision", entityId: "decision-1", action: "decision.created" }],
    ["expired decision", { entityType: "decision", entityId: "decision-1", action: "decision.expired" }],
    ["join request", { entityType: "join_request", entityId: "join-1", action: "join_request.created" }],
    ["budget incident", { entityType: "budget_incident", entityId: "incident-1", action: "budget.hard_threshold_crossed" }],
    ["triage change", { entityType: "attention_source", entityId: "approval:approval-1", action: "decision_triage.updated" }],
    ["dismissal from another tab", { entityType: "company", entityId: companyId, action: "inbox.dismissed" }],
  ])("refreshes the sidebar badge and the Decisions list after %s", (_label, payload) => {
    const client = seed();
    dispatch(client, "activity.logged", payload);
    expect(stale(client, badgeKey)).toBe(true);
    expect(stale(client, pageKey)).toBe(true);
    client.clear();
  });

  it("updates a mounted badge count without a reload when an agent resolves the decision", async () => {
    const client = new QueryClient();
    const counts = [2, 1];
    const queryFn = vi.fn(async () => ({ ...badge(), count: counts.shift() ?? 1 }));
    const observer = new QueryObserver(client, { queryKey: badgeKey, queryFn, staleTime: Infinity });
    const unsubscribe = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().data?.count).toBe(2));

    dispatch(client, "activity.logged", { entityType: "issue", entityId: "issue-1", action: "issue.thread_interaction_cancelled", actorType: "agent", actorId: "agent-1" });

    await vi.waitFor(() => expect(observer.getCurrentResult().data?.count).toBe(1));
    expect(queryFn).toHaveBeenCalledTimes(2);
    unsubscribe();
    client.clear();
  });

  it("refreshes the decision history curtains when a decision expires on the server timer", () => {
    const client = seed();
    dispatch(client, "activity.logged", { entityType: "decision", entityId: "decision-1", action: "decision.expired", actorType: "system", actorId: "decision-expiry-sweeper" });
    expect(stale(client, expiredKey)).toBe(true);
    client.clear();
  });

  it("leaves the badge alone for activity that cannot change a decision", () => {
    const client = seed();
    dispatch(client, "activity.logged", { entityType: "issue", entityId: "issue-1", action: "issue.comment_added" });
    dispatch(client, "activity.logged", { entityType: "issue", entityId: "issue-1", action: "issue.updated", details: { title: "Renamed" } });
    expect(stale(client, badgeKey)).toBe(false);
    client.clear();
  });

  it("refreshes the badge when an agent enters or leaves error status", () => {
    const entering = seed();
    dispatch(entering, "agent.status", { agentId: "agent-1", status: "error" });
    expect(stale(entering, badgeKey)).toBe(true);
    entering.clear();

    const leaving = seed([{ sourceKind: "agent_error_alert", subject: { kind: "agent", id: "agent-1" } }]);
    dispatch(leaving, "agent.status", { agentId: "agent-1", status: "idle" });
    expect(stale(leaving, badgeKey)).toBe(true);
    leaving.clear();

    const unrelated = seed();
    dispatch(unrelated, "agent.status", { agentId: "agent-2", status: "running" });
    expect(stale(unrelated, badgeKey)).toBe(false);
    unrelated.clear();
  });

  it("refreshes a badge-only cache when the errored agent behind it recovers", () => {
    const recovering = seedBadgeOnly({ errorAgentIds: ["agent-1"] });
    dispatch(recovering, "agent.status", { agentId: "agent-1", status: "idle" });
    expect(stale(recovering, badgeKey)).toBe(true);
    recovering.clear();

    const other = seedBadgeOnly({ errorAgentIds: ["agent-1"] });
    dispatch(other, "agent.status", { agentId: "agent-2", status: "idle" });
    expect(stale(other, badgeKey)).toBe(false);
    other.clear();
  });

  it("refreshes a badge-only cache when a newer run supersedes a failed run", () => {
    const superseding = seedBadgeOnly({ failedRuns: 1 });
    dispatch(superseding, "heartbeat.run.queued", { runId: "run-2", agentId: "agent-1", status: "queued" });
    expect(stale(superseding, badgeKey)).toBe(true);
    superseding.clear();

    const clean = seedBadgeOnly({ failedRuns: 0 });
    dispatch(clean, "heartbeat.run.queued", { runId: "run-3", agentId: "agent-1", status: "queued" });
    expect(stale(clean, badgeKey)).toBe(false);
    clean.clear();
  });

  it("refreshes the badge when a run fails or a newer run supersedes a failed-run card", () => {
    const failing = seed();
    dispatch(failing, "heartbeat.run.status", { runId: "run-1", agentId: "agent-1", status: "failed" });
    expect(stale(failing, badgeKey)).toBe(true);
    failing.clear();

    const superseding = seed([{ sourceKind: "failed_run", subject: { kind: "run", id: "run-1" } }]);
    dispatch(superseding, "heartbeat.run.queued", { runId: "run-2", agentId: "agent-1", status: "queued" });
    expect(stale(superseding, badgeKey)).toBe(true);
    superseding.clear();

    const routine = seed();
    dispatch(routine, "heartbeat.run.status", { runId: "run-3", agentId: "agent-1", status: "succeeded" });
    expect(stale(routine, badgeKey)).toBe(false);
    routine.clear();
  });
});
