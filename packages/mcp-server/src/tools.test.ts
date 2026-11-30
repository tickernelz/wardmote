import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createWardmoteMcpServer } from "./index.js";
import { WardmoteApiClient } from "./client.js";
import { createToolDefinitions } from "./tools.js";

function makeClient() {
  return new WardmoteApiClient({
    apiUrl: "http://localhost:3100/api",
    apiKey: "token-123",
    companyId: "11111111-1111-1111-1111-111111111111",
    agentId: "22222222-2222-2222-2222-222222222222",
    runId: "33333333-3333-3333-3333-333333333333",
    toolsets: ["core"],
    agentRole: null,
  });
}

function getTool(name: string) {
  const tool = createToolDefinitions(makeClient()).find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`Missing tool ${name}`);
  return tool;
}

function mockJsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function connectedClient() {
  const { server } = createWardmoteMcpServer({
    apiUrl: "http://localhost:3100/api",
    apiKey: "token-123",
    companyId: "11111111-1111-1111-1111-111111111111",
    agentId: "22222222-2222-2222-2222-222222222222",
    runId: "33333333-3333-3333-3333-333333333333",
    toolsets: ["core"],
    agentRole: null,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

describe("wardmote MCP tools", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("adds auth headers and run id to mutating requests", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({ ok: true }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteUpdateIssue");
    await tool.execute({
      issueId: "PAP-1135",
      status: "done",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe("http://localhost:3100/api/issues/PAP-1135");
    expect(init.method).toBe("PATCH");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer token-123");
    expect((init.headers as Record<string, string>)["X-Wardmote-Run-Id"]).toBe(
      "33333333-3333-3333-3333-333333333333",
    );
  });

  it("lists the company skill library with the default company id", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse([{ key: "tickernelz/bundled/product/wireframe", name: "wireframe" }]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteListSkills");
    const response = await tool.execute({});

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(String(url)).toBe(
      "http://localhost:3100/api/companies/11111111-1111-1111-1111-111111111111/skills",
    );
    expect(response.content[0]?.text).toContain("wireframe");
  });

  it("uses default company id for company-scoped list tools", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse([{ id: "issue-1" }]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteListIssues");
    const response = await tool.execute({});

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(String(url)).toBe(
      "http://localhost:3100/api/companies/11111111-1111-1111-1111-111111111111/issues?limit=25",
    );
    expect(response.content[0]?.text).toContain("issue-1");
  });

  it("asks for the compact agent list by default and the full shape on request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse([{ id: "agent-1" }]));
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteListAgents");
    await tool.execute({});
    expect(String((fetchMock.mock.calls[0] as [string])[0])).toBe(
      "http://localhost:3100/api/companies/11111111-1111-1111-1111-111111111111/agents?view=compact",
    );

    await tool.execute({ view: "full" });
    expect(String((fetchMock.mock.calls[1] as [string])[0])).toBe(
      "http://localhost:3100/api/companies/11111111-1111-1111-1111-111111111111/agents",
    );
  });

  it("leaves the heavy fields out of compact list rows and keeps them in full", async () => {
    const agent = { id: "agent-1", name: "Raka", adapterConfig: { model: "opus" } };
    const project = { id: "project-1", primaryWorkspace: { id: "ws-1" }, workspaces: [{ id: "ws-1", isPrimary: true }] };
    const issue = { id: "issue-1", title: "Ship", description: "long body" };
    const fetchMock = vi.fn((url: string | URL) => {
      const path = String(url);
      return Promise.resolve(
        mockJsonResponse(path.includes("/agents") ? [agent] : path.includes("/projects") ? [project] : [issue]),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const rows = async (name: string, input: Record<string, unknown>) =>
      JSON.parse((await getTool(name).execute(input)).content[0]!.text) as Array<Record<string, unknown>>;

    expect((await rows("wardmoteListAgents", {}))[0]).not.toHaveProperty("adapterConfig");
    expect((await rows("wardmoteListAgents", { view: "full" }))[0]).toHaveProperty("adapterConfig");
    expect((await rows("wardmoteListProjects", {}))[0]).not.toHaveProperty("primaryWorkspace");
    expect((await rows("wardmoteListProjects", {}))[0]!.workspaces).toEqual([{ id: "ws-1", isPrimary: true }]);
    expect((await rows("wardmoteListProjects", { view: "full" }))[0]).toHaveProperty("primaryWorkspace");
    expect((await rows("wardmoteListIssues", { view: "compact" }))[0]).not.toHaveProperty("description");
    expect((await rows("wardmoteListIssues", {}))[0]).toHaveProperty("description", "long body");
  });

  it("forwards the list filters the route supports", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse([{ id: "issue-1" }]));
    vi.stubGlobal("fetch", fetchMock);

    await getTool("wardmoteListIssues").execute({
      limit: 1,
      offset: 20,
      view: "compact",
      updatedSince: "2026-01-01T00:00:00.000Z",
      sortField: "updated",
      sortDir: "desc",
      includeConversations: true,
    });

    const [url] = fetchMock.mock.calls[0] as [string];
    const params = new URL(String(url)).searchParams;
    expect(Object.fromEntries(params)).toEqual({
      limit: "1",
      offset: "20",
      view: "compact",
      updatedSince: "2026-01-01T00:00:00.000Z",
      sortField: "updated",
      sortDir: "desc",
      includeConversations: "true",
    });
  });

  it("lists the children of an issue by parentId", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);

    const response = await getTool("wardmoteListIssues").execute({ parentId: "ZHA-8203", descendantOf: "ZHA-8000", limit: 50 });

    expect(response.isError).toBeFalsy();
    const params = new URL(String(fetchMock.mock.calls[0]![0])).searchParams;
    expect(Object.fromEntries(params)).toEqual({ parentId: "ZHA-8203", descendantOf: "ZHA-8000", limit: "50" });
  });

  it("rejects a misspelled argument instead of dropping it and suggests the real one", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);

    const result = await getTool("wardmoteListIssues").execute({ stauts: "done", limit: 3 });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('unknown argument "stauts"; did you mean "status"?');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an issue status the route does not know and accepts a valid list", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);
    const tool = getTool("wardmoteListIssues");

    const rejected = await tool.execute({ status: "finished" });
    expect(rejected.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();

    const accepted = await tool.execute({ status: "todo,in_progress" });
    expect(accepted.isError).toBeFalsy();
    expect(new URL(String(fetchMock.mock.calls[0]![0])).searchParams.get("status")).toBe("todo,in_progress");
  });

  it("still accepts the steering delivery argument on add comment", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ id: "comment-1", deliveredAs: "steered" }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await getTool("wardmoteAddComment").execute({ issueId: "PAP-1", body: "go", deliver: "steer" });

    expect(result.isError).toBeFalsy();
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toMatchObject({ deliver: "steer" });
  });

  it("uses default agent id for checkout requests", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({ id: "PAP-1135", status: "in_progress" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteCheckoutIssue");
    await tool.execute({
      issueId: "PAP-1135",
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      agentId: "22222222-2222-2222-2222-222222222222",
      expectedStatuses: ["todo", "backlog", "blocked"],
    });
  });

  it("allows create issue requests to omit status so the API applies assignee defaults", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({ id: "issue-1", status: "todo" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteCreateIssue");
    await tool.execute({
      title: "Assigned follow-up",
      assigneeAgentId: "22222222-2222-2222-2222-222222222222",
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe(
      "http://localhost:3100/api/companies/11111111-1111-1111-1111-111111111111/issues",
    );
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      title: "Assigned follow-up",
      workMode: "standard",
      priority: "medium",
      assigneeAgentId: "22222222-2222-2222-2222-222222222222",
      requestDepth: 0,
      allowDuplicate: false,
    });
  });

  it("defaults issue document format to markdown", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({ key: "plan", latestRevisionNumber: 2 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteUpsertIssueDocument");
    await tool.execute({
      issueId: "PAP-1135",
      key: "plan",
      body: "# Updated",
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      format: "markdown",
      body: "# Updated",
    });
  });

  it("controls issue workspace services through the current execution workspace", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(mockJsonResponse({
        currentExecutionWorkspace: {
          id: "44444444-4444-4444-8444-444444444444",
          runtimeServices: [],
        },
      }))
      .mockResolvedValueOnce(mockJsonResponse({
        operation: { id: "operation-1" },
        workspace: {
          id: "44444444-4444-4444-8444-444444444444",
          runtimeServices: [
            {
              id: "55555555-5555-4555-8555-555555555555",
              serviceName: "web",
              status: "running",
              url: "http://127.0.0.1:5173",
            },
          ],
        },
      }));
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteControlIssueWorkspaceServices");
    await tool.execute({
      issueId: "PAP-1135",
      action: "restart",
      workspaceCommandId: "web",
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [lookupUrl, lookupInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(lookupUrl)).toBe("http://localhost:3100/api/issues/PAP-1135/heartbeat-context");
    expect(lookupInit.method).toBe("GET");

    const [controlUrl, controlInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(String(controlUrl)).toBe(
      "http://localhost:3100/api/execution-workspaces/44444444-4444-4444-8444-444444444444/runtime-services/restart",
    );
    expect(controlInit.method).toBe("POST");
    expect(JSON.parse(String(controlInit.body))).toEqual({
      workspaceCommandId: "web",
    });
  });

  it("waits for an issue workspace runtime service URL", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(mockJsonResponse({
        currentExecutionWorkspace: {
          id: "44444444-4444-4444-8444-444444444444",
          runtimeServices: [
            {
              id: "55555555-5555-4555-8555-555555555555",
              serviceName: "web",
              status: "running",
              healthStatus: "healthy",
              url: "http://127.0.0.1:5173",
            },
          ],
        },
      }));
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteWaitForIssueWorkspaceService");
    const response = await tool.execute({
      issueId: "PAP-1135",
      serviceName: "web",
      timeoutSeconds: 1,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.content[0]?.text).toContain("http://127.0.0.1:5173");
  });

  it("creates suggest_tasks interactions with the expected issue-scoped payload", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({ id: "interaction-1", kind: "suggest_tasks" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteSuggestTasks");
    await tool.execute({
      issueId: "PAP-1135",
      idempotencyKey: "run-1:suggest",
      payload: {
        version: 1,
        tasks: [{ clientKey: "task-1", title: "One" }],
      },
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe("http://localhost:3100/api/issues/PAP-1135/interactions");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      kind: "suggest_tasks",
      continuationPolicy: "wake_assignee",
      idempotencyKey: "run-1:suggest",
      payload: {
        version: 1,
        tasks: [{ clientKey: "task-1", title: "One" }],
      },
    });
  });

  it("creates request_confirmation interactions with plan target payloads", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({ id: "interaction-1", kind: "request_confirmation" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteRequestConfirmation");
    await tool.execute({
      issueId: "PAP-1135",
      idempotencyKey: "confirmation:PAP-1135:plan:33333333-3333-4333-8333-333333333333",
      title: "Plan approval",
      payload: {
        version: 1,
        prompt: "Accept this plan?",
        acceptLabel: "Accept plan",
        allowDeclineReason: true,
        rejectLabel: "Request changes",
        rejectRequiresReason: true,
        supersedeOnUserComment: true,
        destructive: false,
        target: {
          type: "issue_document",
          key: "plan",
          revisionId: "33333333-3333-4333-8333-333333333333",
          revisionNumber: 3,
        },
      },
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe("http://localhost:3100/api/issues/PAP-1135/interactions");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      kind: "request_confirmation",
      continuationPolicy: "none",
      idempotencyKey: "confirmation:PAP-1135:plan:33333333-3333-4333-8333-333333333333",
      title: "Plan approval",
      payload: {
        version: 1,
        prompt: "Accept this plan?",
        acceptLabel: "Accept plan",
        allowDeclineReason: true,
        rejectLabel: "Request changes",
        rejectRequiresReason: true,
        supersedeOnUserComment: true,
        destructive: false,
        target: {
          type: "issue_document",
          key: "plan",
          revisionId: "33333333-3333-4333-8333-333333333333",
          revisionNumber: 3,
        },
      },
    });
  });

  it("creates request_checkbox_confirmation interactions with checkbox payloads", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({ id: "interaction-1", kind: "request_checkbox_confirmation" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteRequestCheckboxConfirmation");
    await tool.execute({
      issueId: "PAP-1135",
      idempotencyKey: "confirmation:PAP-1135:files",
      title: "Choose files",
      payload: {
        version: 1,
        prompt: "Which files should be included?",
        detailsMarkdown: "Pick the files to attach.",
        options: [
          { id: "file-a", label: "File A", description: "Primary draft" },
          { id: "file-b", label: "File B" },
        ],
        defaultSelectedOptionIds: ["file-a"],
        minSelected: 1,
        maxSelected: 2,
        acceptLabel: "Use selected files",
        rejectLabel: "Do not attach files",
        rejectRequiresReason: true,
        allowDeclineReason: false,
      },
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe("http://localhost:3100/api/issues/PAP-1135/interactions");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      kind: "request_checkbox_confirmation",
      continuationPolicy: "wake_assignee",
      idempotencyKey: "confirmation:PAP-1135:files",
      title: "Choose files",
      payload: {
        version: 1,
        prompt: "Which files should be included?",
        detailsMarkdown: "Pick the files to attach.",
        options: [
          { id: "file-a", label: "File A", description: "Primary draft" },
          { id: "file-b", label: "File B" },
        ],
        defaultSelectedOptionIds: ["file-a"],
        minSelected: 1,
        maxSelected: 2,
        acceptLabel: "Use selected files",
        rejectLabel: "Do not attach files",
        rejectRequiresReason: true,
        allowDeclineReason: false,
      },
    });
  });

  it("creates approvals with the expected company-scoped payload", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({ id: "approval-1" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteCreateApproval");
    await tool.execute({
      type: "hire_agent",
      payload: { branch: "pap-1167" },
      issueIds: ["44444444-4444-4444-4444-444444444444"],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe(
      "http://localhost:3100/api/companies/11111111-1111-1111-1111-111111111111/approvals",
    );
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      type: "hire_agent",
      payload: { branch: "pap-1167" },
      issueIds: ["44444444-4444-4444-4444-444444444444"],
    });
  });

  it("rejects invalid generic request paths", async () => {
    vi.stubGlobal("fetch", vi.fn());

    const tool = getTool("wardmoteApiRequest");
    const response = await tool.execute({
      method: "GET",
      path: "issues",
    });

    expect(response.content[0]?.text).toContain("path must start with /");
  });

  it("rejects generic request paths that escape /api", async () => {
    vi.stubGlobal("fetch", vi.fn());

    const tool = getTool("wardmoteApiRequest");
    const response = await tool.execute({
      method: "GET",
      path: "/../../secret",
    });

    expect(response.content[0]?.text).toContain("must not contain '..'");
  });

  it("sends a generic request body given as jsonBody string, jsonBody object, or body alias", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => mockJsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const tool = getTool("wardmoteApiRequest");

    const responses = [
      await tool.execute({ method: "POST", path: "/issues/PAP-1/comments", jsonBody: '{"body":"a"}' }),
      await tool.execute({ method: "POST", path: "/issues/PAP-1/comments", jsonBody: { body: "b" } }),
      await tool.execute({ method: "POST", path: "/issues/PAP-1/comments", body: '{"body":"c"}' }),
      await tool.execute({ method: "POST", path: "/issues/PAP-1/comments", body: { body: "d" } }),
    ];

    expect(responses.map((response) => response.isError ?? false)).toEqual([false, false, false, false]);
    expect(fetchMock.mock.calls.map((call) => JSON.parse(String((call[1] as RequestInit).body)))).toEqual([
      { body: "a" },
      { body: "b" },
      { body: "c" },
      { body: "d" },
    ]);
  });

  it("rejects a generic request that sets both jsonBody and body", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await getTool("wardmoteApiRequest").execute({
      method: "POST",
      path: "/issues/PAP-1/comments",
      jsonBody: { body: "a" },
      body: { body: "b" },
    });

    expect(response.isError).toBe(true);
    expect(response.content[0]?.text).toContain("jsonBody");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts an object jsonBody over the MCP protocol", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const client = await connectedClient();

    const result = await client.callTool({
      name: "wardmoteApiRequest",
      arguments: { method: "POST", path: "/issues/PAP-1/comments", jsonBody: { body: "x" } },
    });

    expect(result.isError).toBeFalsy();
    expect(JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body))).toEqual({ body: "x" });
    await client.close();
  });

  it("accepts a generic request path written with the /api prefix", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ id: "agent-1" }));
    vi.stubGlobal("fetch", fetchMock);
    const tool = getTool("wardmoteApiRequest");

    await tool.execute({ method: "GET", path: "/api/agents/me" });
    await tool.execute({ method: "GET", path: "/agents/me" });
    await tool.execute({ method: "GET", path: "/apiary/items" });
    await tool.execute({ method: "GET", path: "/api?view=compact" });

    expect(String(fetchMock.mock.calls[0]![0])).toBe("http://localhost:3100/api/agents/me");
    expect(String(fetchMock.mock.calls[1]![0])).toBe("http://localhost:3100/api/agents/me");
    expect(String(fetchMock.mock.calls[2]![0])).toBe("http://localhost:3100/api/apiary/items");
    expect(String(fetchMock.mock.calls[3]![0])).toBe("http://localhost:3100/api/?view=compact");
  });

  it("rejects a mistyped argument over the MCP protocol instead of dropping it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);
    const client = await connectedClient();

    const typo = await client.callTool({ name: "wardmoteListIssues", arguments: { stauts: "done", limit: 3 } });
    expect(typo.isError).toBe(true);
    expect(JSON.stringify(typo.content)).toContain("stauts");
    expect(fetchMock).not.toHaveBeenCalled();

    const valid = await client.callTool({ name: "wardmoteListIssues", arguments: { status: "done", limit: 3 } });
    expect(valid.isError).toBeFalsy();
    expect(String(fetchMock.mock.calls[0]![0])).toContain("status=done");
    await client.close();
  });

  it("sends curated fields and advanced fields in one issue update body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteUpdateIssue");
    await tool.execute({
      issueId: "PAP-1135",
      status: "done",
      advanced: { executionPolicy: { monitor: { nextCheckAt: "2026-01-01T00:00:00.000Z" } } },
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      status: "done",
      executionPolicy: { monitor: { nextCheckAt: "2026-01-01T00:00:00.000Z" } },
    });
  });

  it("accepts issue body fields given at the top level as if they were in advanced", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const monitor = { monitor: { nextCheckAt: "2026-01-01T00:00:00.000Z" } };

    await getTool("wardmoteUpdateIssue").execute({
      issueId: "PAP-1135",
      status: "blocked",
      executionPolicy: monitor,
      unblockDescriptor: { owner: { agentId: "22222222-2222-2222-2222-222222222222" }, action: "review" },
      advanced: { executionPolicy: { monitor: { nextCheckAt: "2027-01-01T00:00:00.000Z" } } },
    });
    await getTool("wardmoteCreateIssue").execute({ title: "Follow-up", projectWorkspaceId: "55555555-5555-4555-8555-555555555555" });

    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)));
    expect(bodies[0]).toEqual({
      status: "blocked",
      executionPolicy: { monitor: { nextCheckAt: "2027-01-01T00:00:00.000Z" } },
      unblockDescriptor: { owner: { agentId: "22222222-2222-2222-2222-222222222222" }, action: "review" },
    });
    expect(bodies[1]).toMatchObject({ title: "Follow-up", projectWorkspaceId: "55555555-5555-4555-8555-555555555555" });
  });

  it("still rejects an issue argument that is in no body schema", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await getTool("wardmoteUpdateIssue").execute({ issueId: "PAP-1135", statuss: "done" });

    expect(response.isError).toBe(true);
    expect(response.content[0]?.text).toContain('unknown argument "statuss"');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("points a top-level monitor argument at advanced.executionPolicy.monitor.nextCheckAt", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await getTool("wardmoteUpdateIssue").execute({
      issueId: "PAP-1135",
      monitorNextCheckAt: "2026-01-01T00:00:00.000Z",
    });

    expect(response.isError).toBe(true);
    expect(response.content[0]?.text).toContain("advanced.executionPolicy.monitor.nextCheckAt");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still enforces the required issue id on an update", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteUpdateIssue");
    const response = await tool.execute({ status: "done" });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(response.content[0]?.text).toContain("issueId");
  });

  it("refuses an agent confirmation card that does not say whether it is destructive", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ id: "interaction-1" }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await getTool("wardmoteRequestConfirmation").execute({
      issueId: "PAP-1135",
      payload: { version: 1, prompt: "Ship it?" },
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(response.content[0]?.text).toContain("destructive");
  });

  it("sends the resolver audience with an interaction", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ id: "interaction-1" }));
    vi.stubGlobal("fetch", fetchMock);

    await getTool("wardmoteRequestConfirmation").execute({
      issueId: "PAP-1135",
      resolverPolicy: "human_only",
      addresseeAgentId: "44444444-4444-4444-4444-444444444444",
      payload: { version: 1, prompt: "Ship it?", destructive: false },
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({
      kind: "request_confirmation",
      resolverPolicy: "human_only",
      addresseeAgentId: "44444444-4444-4444-4444-444444444444",
    });
  });
});
