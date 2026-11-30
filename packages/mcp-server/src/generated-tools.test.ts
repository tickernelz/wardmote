import { beforeEach, describe, expect, it, vi } from "vitest";
import { WardmoteApiClient } from "./client.js";
import { hasManagementAuthority, resolveToolsets } from "./config.js";
import { createGeneratedToolDefinitions, generatedToolSpecs } from "./generated-tools.js";
import { createToolDefinitions } from "./tools.js";
import { wardmoteToolCatalog } from "./catalog.js";
import { resolveManagementAuthority } from "./index.js";
import { CURATED_OPERATIONS } from "./tool-overrides.js";

function makeClient() {
  return new WardmoteApiClient({
    apiUrl: "http://localhost:3100/api",
    apiKey: "token-123",
    companyId: "11111111-1111-1111-1111-111111111111",
    agentId: "22222222-2222-2222-2222-222222222222",
    runId: "33333333-3333-3333-3333-333333333333",
    toolsets: ["core", "extended"],
    agentRole: null,
  });
}

function getTool(name: string) {
  const tool = createGeneratedToolDefinitions(makeClient(), ["core", "extended"], true).find(
    (candidate) => candidate.name === name,
  );
  if (!tool) throw new Error(`Missing generated tool ${name}`);
  return tool;
}

function mockJsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("generated Wardmote API tools", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("fills the company id from config when the route is company scoped", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse([{ id: "label-1" }]));
    vi.stubGlobal("fetch", fetchMock);

    await getTool("wardmoteListLabels").execute({});

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe(
      "http://localhost:3100/api/companies/11111111-1111-1111-1111-111111111111/labels",
    );
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
  });

  it("prefers an explicit company id over the configured default", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);

    await getTool("wardmoteListLabels").execute({
      companyId: "44444444-4444-4444-4444-444444444444",
    });

    const [url] = fetchMock.mock.calls[0] as [URL];
    expect(String(url)).toBe(
      "http://localhost:3100/api/companies/44444444-4444-4444-4444-444444444444/labels",
    );
  });

  it("sends path and query parameters in the right places", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);

    await getTool("wardmoteListIssueWorkProducts").execute({
      issueId: "PAP-1135",
      refreshPullRequests: "true",
    });

    const [url] = fetchMock.mock.calls[0] as [URL];
    expect(String(url)).toBe(
      "http://localhost:3100/api/issues/PAP-1135/work-products?refreshPullRequests=true",
    );
  });

  it("bounds an unfiltered run list and forwards the caller's own filters", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);
    const tool = getTool("wardmoteListHeartbeatRuns");
    await tool.execute({});
    const bounded = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(bounded.searchParams.get("limit")).toBe("50");
    expect(bounded.searchParams.get("summary")).toBe("true");

    await tool.execute({ agentId: "agent-9", limit: 5, summary: false });
    const filtered = new URL(String(fetchMock.mock.calls[1]![0]));
    expect(filtered.searchParams.get("agentId")).toBe("agent-9");
    expect(filtered.searchParams.get("limit")).toBe("5");
    expect(filtered.searchParams.get("summary")).toBe("false");
  });

  it("sends the instructions file path the route requires", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ content: "x" }));
    vi.stubGlobal("fetch", fetchMock);
    const tool = getTool("wardmoteGetAgentInstructionsBundleFile");
    await tool.execute({ agentId: "agent-1", path: "AGENTS.md" });
    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(url.pathname.endsWith("/agents/agent-1/instructions-bundle/file")).toBe(true);
    expect(url.searchParams.get("path")).toBe("AGENTS.md");
  });

  it("merges documented body properties into the request body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ id: "goal-1" }));
    vi.stubGlobal("fetch", fetchMock);

    await getTool("wardmoteUpdateGoal").execute({ goalId: "55555555-5555-5555-5555-555555555555", title: "Ship it" });

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe(
      "http://localhost:3100/api/goals/55555555-5555-5555-5555-555555555555",
    );
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ title: "Ship it" });
    expect((init.headers as Record<string, string>)["X-Wardmote-Run-Id"]).toBe(
      "33333333-3333-3333-3333-333333333333",
    );
  });

  it("sends the required body fields of a route the registry left undocumented", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ id: "child-1" }));
    vi.stubGlobal("fetch", fetchMock);

    await getTool("wardmoteCreateChildIssue").execute({
      issueId: "PAP-1135",
      title: "Child",
      status: "todo",
    });

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe("http://localhost:3100/api/issues/PAP-1135/children");
    expect(JSON.parse(String(init.body))).toEqual({ title: "Child", status: "todo" });
  });

  it("creates a child issue without a status and accepts the parent under the name create-issue uses", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => mockJsonResponse({ id: "child-2" }));
    vi.stubGlobal("fetch", fetchMock);

    const bare = await getTool("wardmoteCreateChildIssue").execute({ issueId: "PAP-1135", title: "Child" });
    const aliased = await getTool("wardmoteCreateChildIssue").execute({ parentId: "PAP-1135", title: "Child" });
    const both = await getTool("wardmoteCreateChildIssue").execute({ issueId: "PAP-1135", parentId: "PAP-9", title: "Child" });

    expect(bare.isError).toBeFalsy();
    expect(aliased.isError).toBeFalsy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls as Array<[URL, RequestInit]>) {
      expect(String(url)).toBe("http://localhost:3100/api/issues/PAP-1135/children");
      expect(JSON.parse(String(init.body))).toEqual({ title: "Child" });
    }
    expect(both.isError).toBe(true);
    expect(both.content[0]?.text).toContain('unknown argument "parentId"');
  });

  it("reports a failed request instead of throwing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(mockJsonResponse({ error: "nope" }, 403)));

    const response = await getTool("wardmoteListLabels").execute({});

    expect(response.content[0]?.text).toContain("403");
  });

  it("marks deletions destructive and reads read-only", () => {
    expect(getTool("wardmoteDeleteIssue").annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    });
    expect(getTool("wardmoteListLabels").annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    });
  });

  it("registers only the selected toolsets", () => {
    const core = createGeneratedToolDefinitions(makeClient(), ["core"]).map((tool) => tool.name);
    expect(core).toContain("wardmoteListLabels");
    expect(core).not.toContain("wardmoteDeleteIssue");
    expect(core.length).toBeLessThan(
      createGeneratedToolDefinitions(makeClient(), ["core", "extended"], true).length,
    );
  });

  it("hides board-authority tools unless the caller has management authority", () => {
    const withoutManagement = createGeneratedToolDefinitions(makeClient(), ["core", "extended"]);
    const withManagement = createGeneratedToolDefinitions(makeClient(), ["core", "extended"], true);
    const boardOnly = generatedToolSpecs().filter((spec) => spec.authority === "board");

    expect(boardOnly.length).toBeGreaterThan(0);
    expect(withManagement.length - withoutManagement.length).toBe(boardOnly.length);
    expect(withoutManagement.map((tool) => tool.name)).not.toContain(boardOnly[0].name);
    expect(
      boardOnly.every((spec) =>
        spec.authoritySource === "handler" || spec.authoritySource === "probe"
          ? spec.boardGuard !== null
          : spec.authoritySource === "registry",
      ),
    ).toBe(true);
  });

  it("treats only management roles as board authority", () => {
    expect(hasManagementAuthority("ceo")).toBe(true);
    expect(hasManagementAuthority("CEO")).toBe(true);
    expect(hasManagementAuthority("engineer")).toBe(false);
    expect(hasManagementAuthority(null)).toBe(false);
  });

  it("reads management authority from the server capabilities, not the role name", async () => {
    const client = makeClient();
    const config = {
      apiUrl: "http://localhost:3100/api",
      apiKey: "token-123",
      companyId: null,
      agentId: null,
      runId: null,
      toolsets: ["core"] as const,
      agentRole: "engineer",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        mockJsonResponse({ role: "engineer", authorityCapabilities: ["work:read", "company:agents"] }),
      ),
    );
    await expect(resolveManagementAuthority(client, { ...config, toolsets: ["core"] })).resolves.toBe(true);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(mockJsonResponse({ role: "engineer", authorityCapabilities: ["work:read"] })),
    );
    await expect(resolveManagementAuthority(client, { ...config, toolsets: ["core"] })).resolves.toBe(false);
  });

  it("defaults to the core toolset and honours explicit selection", () => {
    expect(resolveToolsets({}, [])).toEqual(["core"]);
    expect(resolveToolsets({ WARDMOTE_MCP_TOOLSETS: "core,extended" }, [])).toEqual([
      "core",
      "extended",
    ]);
    expect(resolveToolsets({ WARDMOTE_MCP_TOOLSETS: "core" }, ["--toolsets", "all"])).toEqual([
      "core",
      "extended",
    ]);
    expect(resolveToolsets({ WARDMOTE_MCP_TOOLSETS: "nonsense" }, [])).toEqual(["core"]);
  });

  it("never collides with a curated tool name or repeats a route", () => {
    const curated = createToolDefinitions(makeClient()).map((tool) => tool.name);
    const generated = generatedToolSpecs();
    const names = generated.map((spec) => spec.name);

    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((name) => curated.includes(name))).toEqual([]);
    expect(
      generated.filter((spec) => CURATED_OPERATIONS[spec.operationId] !== undefined),
    ).toEqual([]);
  });

  it("builds a usable input schema for every generated tool", () => {
    const tools = createGeneratedToolDefinitions(makeClient(), ["core", "extended"], true);
    expect(tools.length).toBe(generatedToolSpecs().length);
    for (const tool of tools) {
      expect(Object.keys(tool.schema.shape).length).toBeGreaterThanOrEqual(0);
    }
  });

  it("merges advanced fields into a narrowed generated body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ id: "project-1" }));
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("wardmoteUpdateProject");
    expect(Object.keys(tool.schema.shape)).toContain("advanced");
    expect(Object.keys(tool.schema.shape)).not.toContain("executionWorkspacePolicy");

    await tool.execute({
      projectId: "66666666-6666-6666-6666-666666666666",
      name: "Platform",
      advanced: { executionWorkspacePolicy: { mode: "shared" } },
    });

    const [, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      name: "Platform",
      executionWorkspacePolicy: { mode: "shared" },
    });
  });

  it("rejects an unknown top-level field on a generated tool but keeps advanced open", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ id: "project-1" }));
    vi.stubGlobal("fetch", fetchMock);
    const tool = getTool("wardmoteUpdateProject");

    const rejected = await tool.execute({
      projectId: "66666666-6666-6666-6666-666666666666",
      executionWorkspacePolicy: { mode: "shared" },
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0]!.text).toContain('unknown argument "executionWorkspacePolicy"');
    expect(fetchMock).not.toHaveBeenCalled();

    const accepted = await tool.execute({
      projectId: "66666666-6666-6666-6666-666666666666",
      advanced: { executionWorkspacePolicy: { mode: "shared" }, anyFutureField: 1 },
    });
    expect(accepted.isError).toBeFalsy();
  });

  it("lists core tools without JSON Schema validation metadata", () => {
    const { listing } = wardmoteToolCatalog(makeClient(), ["core"], false);
    const serialized = JSON.stringify(listing.tools);
    expect(serialized).not.toContain('"$schema":');
    expect(Buffer.byteLength(serialized)).toBeLessThan(50_000);
    const updateIssue = listing.tools.find((tool) => tool.name === "wardmoteUpdateIssue");
    expect(updateIssue?.inputSchema.required).toEqual(["issueId"]);
    const properties = updateIssue?.inputSchema.properties as Record<string, unknown>;
    expect(properties.issueId).toEqual({ type: "string" });
    expect(properties.advanced).toMatchObject({ type: "object" });
    expect(properties.executionPolicy).toBeUndefined();
  });
});
