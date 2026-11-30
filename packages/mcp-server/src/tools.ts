import { z } from "zod";
import {
  CONNECTION_REQUEST_TOOL_DESCRIPTION,
  CONNECTIONS_SEARCH_TOOL_DESCRIPTION,
} from "@tickernelz/wardmote-shared/connection-intent-guidance";
import { createApprovalSchema } from "@tickernelz/wardmote-shared/validators/approval";
import {
  connectionRequestInputSchema,
  connectionsSearchInputSchema,
} from "@tickernelz/wardmote-shared/validators/connection-intent";
import { ISSUE_STATUSES } from "@tickernelz/wardmote-shared/constants";
import {
  addIssueCommentSchema,
  askUserQuestionsPayloadSchema,
  checkoutIssueSchema,
  createIssueInputSchema,
  issueThreadInteractionContinuationPolicySchema,
  issueThreadInteractionResolverPolicySchema,
  linkIssueApprovalSchema,
  requestCheckboxConfirmationPayloadSchema,
  requestConfirmationPayloadSchema,
  suggestTasksPayloadSchema,
  updateIssueSchema,
  upsertIssueDocumentSchema,
} from "@tickernelz/wardmote-shared/validators/issue";
import { WardmoteApiClient } from "./client.js";
import { assertKnownArguments, formatErrorResponse, formatTextResponse, routeAdvancedArguments } from "./format.js";

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  schema: z.ZodObject;
  annotations?: ToolAnnotations;
  execute: (input: Record<string, unknown>) => Promise<{
    content: Array<{ type: "text"; text: string }>;
    isError?: boolean;
    _meta?: Record<string, unknown>;
  }>;
}

function makeTool<TSchema extends z.ZodRawShape>(
  name: string,
  description: string,
  schema: z.ZodObject<TSchema>,
  execute: (input: z.infer<typeof schema>) => Promise<unknown>,
  annotations?: ToolAnnotations,
  advancedKeys: readonly string[] = [],
): ToolDefinition {
  return {
    name,
    description,
    schema,
    ...(annotations ? { annotations } : {}),
    execute: async (rawInput) => {
      try {
        const shapeKeys = Object.keys(schema.shape);
        const input = routeAdvancedArguments(rawInput, shapeKeys, advancedKeys);
        assertKnownArguments(input, shapeKeys);
        const parsed = schema.parse(input);
        return formatTextResponse(await execute(parsed));
      } catch (error) {
        return formatErrorResponse(error);
      }
    },
  };
}

function parseOptionalJson(raw: string | undefined | null): unknown {
  if (!raw || raw.trim().length === 0) return undefined;
  return JSON.parse(raw);
}

function omitFields(rows: unknown, fields: readonly string[]): unknown {
  if (!Array.isArray(rows)) return rows;
  return rows.map((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return row;
    return Object.fromEntries(Object.entries(row).filter(([key]) => !fields.includes(key)));
  });
}

export interface RuntimeConnectionTools {
  search(input: { query: string }): Promise<unknown>;
  request(input: { service: string }): Promise<unknown>;
}

async function callRuntimeConnectionTool(
  endpointEnv: "WARDMOTE_RUNTIME_TOOLS_CONNECTIONS_SEARCH_URL" | "WARDMOTE_RUNTIME_TOOLS_CONNECTION_REQUEST_URL",
  body: unknown,
) {
  const endpoint = process.env[endpointEnv]?.trim();
  const token = process.env.WARDMOTE_RUNTIME_TOOLS_TOKEN?.trim();
  if (!endpoint || !token) {
    throw new Error("Connection intent tools are available only inside an active Wardmote heartbeat run");
  }
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const parsed = text ? JSON.parse(text) as unknown : null;
  if (!response.ok) {
    const message = parsed && typeof parsed === "object" && "error" in parsed
      ? String((parsed as { error: unknown }).error)
      : `Runtime connection tool failed with ${response.status}`;
    throw new Error(message);
  }
  return parsed;
}

const envRuntimeConnectionTools: RuntimeConnectionTools = {
  search: (input) => callRuntimeConnectionTool("WARDMOTE_RUNTIME_TOOLS_CONNECTIONS_SEARCH_URL", input),
  request: (input) => callRuntimeConnectionTool("WARDMOTE_RUNTIME_TOOLS_CONNECTION_REQUEST_URL", input),
};

const companyIdOptional = z.string().guid().optional().nullable();
const agentIdOptional = z.string().guid().optional().nullable();
const issueIdSchema = z.string().min(1);
const projectIdSchema = z.string().min(1);
const goalIdSchema = z.string().guid();
const approvalIdSchema = z.string().guid();
const documentKeySchema = z.string().trim().min(1).max(64);

const listIssuesSchema = z.object({
  companyId: companyIdOptional,
  status: z
    .string()
    .refine(
      (value) => value.split(",").every((entry) => (ISSUE_STATUSES as readonly string[]).includes(entry.trim())),
      { message: `each comma-separated status must be one of ${ISSUE_STATUSES.join(", ")}` },
    )
    .optional(),
  projectId: z.string().guid().optional(),
  assigneeAgentId: z.string().guid().optional(),
  participantAgentId: z.string().guid().optional(),
  assigneeUserId: z.string().optional(),
  touchedByUserId: z.string().optional(),
  inboxArchivedByUserId: z.string().optional(),
  unreadForUserId: z.string().optional(),
  labelId: z.string().guid().optional(),
  executionWorkspaceId: z.string().guid().optional(),
  originKind: z.string().optional(),
  originId: z.string().optional(),
  includeRoutineExecutions: z.boolean().optional(),
  includeLiveDescendantSummary: z.boolean().optional(),
  includeConversations: z.boolean().optional(),
  parentId: issueIdSchema.optional().describe("Direct children of this issue (id or identifier)"),
  descendantOf: issueIdSchema.optional(),
  createdFromIssueId: issueIdSchema.optional(),
  q: z.string().optional(),
  limit: z.number().int().positive().default(25).describe(
    "Maximum issues to return; defaults to 25 to keep the response small, any positive number is accepted. A page with exactly limit rows may have more: pass offset = offset + limit.",
  ),
  offset: z.number().int().nonnegative().optional(),
  view: z.enum(["compact"]).optional().describe(
    "Use compact for the smaller board row contract.",
  ),
  updatedSince: z.string().optional().describe(
    "ISO 8601 timestamp; returns only issues updated strictly after it.",
  ),
  sortField: z.enum(["updated", "id"]).optional(),
  sortDir: z.enum(["asc", "desc"]).optional(),
});

const listCommentsSchema = z.object({
  issueId: issueIdSchema,
  after: z.string().guid().optional(),
  order: z.enum(["asc", "desc"]).optional(),
  limit: z.number().int().positive().optional(),
});

const upsertDocumentToolSchema = z.object({
  issueId: issueIdSchema,
  key: documentKeySchema,
  title: z.string().trim().max(200).nullable().optional(),
  format: z.enum(["markdown"]).default("markdown"),
  body: z.string().max(524288),
  changeSummary: z.string().trim().max(500).nullable().optional(),
  baseRevisionId: z.string().guid().nullable().optional(),
});

function advancedFields(route: string) {
  return z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      `any other field accepted by ${route}; see wardmoteApiRequest for the full schema`,
    );
}

const createIssueToolSchema = z
  .object({
    companyId: companyIdOptional,
    advanced: advancedFields("POST /companies/{companyId}/issues"),
  })
  .merge(
    createIssueInputSchema.pick({
      title: true,
      description: true,
      status: true,
      priority: true,
      workMode: true,
      harnessKind: true,
      reviewPolicy: true,
      projectId: true,
      goalId: true,
      parentId: true,
      inheritExecutionWorkspaceFromIssueId: true,
      assigneeAgentId: true,
      assigneeUserId: true,
      labelIds: true,
      blockedByIssueIds: true,
      billingCode: true,
      requestDepth: true,
      initialPlan: true,
      idempotencyKey: true,
      allowDuplicate: true,
    }),
  );

const updateIssueToolSchema = z
  .object({
    issueId: issueIdSchema,
    advanced: advancedFields("PATCH /issues/{id}"),
  })
  .merge(
    updateIssueSchema.pick({
      title: true,
      description: true,
      status: true,
      priority: true,
      workMode: true,
      reviewPolicy: true,
      projectId: true,
      goalId: true,
      parentId: true,
      assigneeAgentId: true,
      assigneeUserId: true,
      onBehalfOfUserId: true,
      labelIds: true,
      blockedByIssueIds: true,
      billingCode: true,
      requestDepth: true,
      comment: true,
      commentClientRequestId: true,
      commentDeliver: true,
      attachmentIds: true,
      reviewInteractionId: true,
      reopen: true,
      resume: true,
      interrupt: true,
    }),
  ).extend({ blockedReason: z.object({ reason: z.string(), suggestion: z.string(), actions: z.array(z.unknown()).optional(), questions: z.array(z.unknown()).optional() }).optional() });

const createIssueAdvancedKeys = Object.keys(createIssueInputSchema.shape);
const updateIssueAdvancedKeys = Object.keys(updateIssueSchema.shape);

const checkoutIssueToolSchema = z.object({
  issueId: issueIdSchema,
  agentId: agentIdOptional,
  expectedStatuses: checkoutIssueSchema.shape.expectedStatuses.optional(),
});

const addCommentToolSchema = z.object({
  issueId: issueIdSchema,
}).merge(addIssueCommentSchema);

const interactionToolFields = {
  issueId: issueIdSchema,
  idempotencyKey: z.string().trim().max(255).nullable().optional(),
  sourceCommentId: z.string().guid().nullable().optional(),
  sourceRunId: z.string().guid().nullable().optional(),
  title: z.string().trim().max(240).nullable().optional(),
  summary: z.string().trim().max(1000).nullable().optional(),
  resolverPolicy: issueThreadInteractionResolverPolicySchema.optional(),
  addresseeAgentId: z.string().guid().nullable().optional(),
  addresseeUserId: z.string().trim().min(1).nullable().optional(),
};

const createSuggestTasksToolSchema = z.object({
  ...interactionToolFields,
  continuationPolicy: issueThreadInteractionContinuationPolicySchema.optional().default("wake_assignee"),
  payload: suggestTasksPayloadSchema,
});

const createAskUserQuestionsToolSchema = z.object({
  ...interactionToolFields,
  continuationPolicy: issueThreadInteractionContinuationPolicySchema.optional().default("wake_assignee"),
  payload: askUserQuestionsPayloadSchema,
});

const createRequestConfirmationToolSchema = z.object({
  ...interactionToolFields,
  continuationPolicy: issueThreadInteractionContinuationPolicySchema.optional().default("none"),
  payload: requestConfirmationPayloadSchema.extend({ destructive: z.boolean().describe("Required. false for a routine step a live autonomy window may accept for its owner; true for force-push, history rewrite, data loss, or secrets, which always waits for a person.") }),
});

const createRequestCheckboxConfirmationToolSchema = z.object({
  ...interactionToolFields,
  continuationPolicy: issueThreadInteractionContinuationPolicySchema.optional().default("wake_assignee"),
  payload: requestCheckboxConfirmationPayloadSchema,
});

const approvalDecisionSchema = z.object({
  approvalId: approvalIdSchema,
  action: z.enum(["approve", "reject", "requestRevision", "resubmit"]),
  decisionNote: z.string().optional(),
  payloadJson: z.string().optional(),
});

const createApprovalToolSchema = z.object({
  companyId: companyIdOptional,
}).merge(createApprovalSchema);

const apiRequestBodySchema = z.union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())]);

const apiRequestSchema = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string().min(1),
  jsonBody: apiRequestBodySchema.optional(),
  body: apiRequestBodySchema.optional(),
});

const workspaceRuntimeControlTargetSchema = z.object({
  workspaceCommandId: z.string().min(1).optional().nullable(),
  runtimeServiceId: z.string().guid().optional().nullable(),
  serviceIndex: z.number().int().nonnegative().optional().nullable(),
});

const issueWorkspaceRuntimeControlSchema = z.object({
  issueId: issueIdSchema,
  action: z.enum(["start", "stop", "restart"]),
}).merge(workspaceRuntimeControlTargetSchema);

const waitForIssueWorkspaceServiceSchema = z.object({
  issueId: issueIdSchema,
  runtimeServiceId: z.string().guid().optional().nullable(),
  serviceName: z.string().min(1).optional().nullable(),
  timeoutSeconds: z.number().int().positive().max(300).optional(),
});

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readCurrentExecutionWorkspace(context: unknown): Record<string, unknown> | null {
  if (!context || typeof context !== "object") return null;
  const workspace = (context as { currentExecutionWorkspace?: unknown }).currentExecutionWorkspace;
  return workspace && typeof workspace === "object" ? workspace as Record<string, unknown> : null;
}

function readWorkspaceRuntimeServices(workspace: Record<string, unknown> | null): Array<Record<string, unknown>> {
  const raw = workspace?.runtimeServices;
  return Array.isArray(raw)
    ? raw.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
    : [];
}

function selectRuntimeService(
  services: Array<Record<string, unknown>>,
  input: { runtimeServiceId?: string | null; serviceName?: string | null },
) {
  if (input.runtimeServiceId) {
    return services.find((service) => service.id === input.runtimeServiceId) ?? null;
  }
  if (input.serviceName) {
    return services.find((service) => service.serviceName === input.serviceName) ?? null;
  }
  return services.find((service) => service.status === "running" || service.status === "starting")
    ?? services[0]
    ?? null;
}

async function getIssueWorkspaceRuntime(client: WardmoteApiClient, issueId: string) {
  const context = await client.requestJson("GET", `/issues/${encodeURIComponent(issueId)}/heartbeat-context`);
  const workspace = readCurrentExecutionWorkspace(context);
  return {
    context,
    workspace,
    runtimeServices: readWorkspaceRuntimeServices(workspace),
  };
}

const READ_ONLY_CURATED_TOOLS: Record<string, true> = {
  wardmoteMe: true,
  wardmoteInboxLite: true,
  wardmoteListAgents: true,
  wardmoteListSkills: true,
  wardmoteGetAgent: true,
  wardmoteListIssues: true,
  wardmoteGetIssue: true,
  wardmoteGetHeartbeatContext: true,
  wardmoteListComments: true,
  wardmoteGetComment: true,
  wardmoteListIssueApprovals: true,
  wardmoteListDocuments: true,
  wardmoteGetDocument: true,
  wardmoteListDocumentRevisions: true,
  wardmoteListProjects: true,
  wardmoteGetProject: true,
  wardmoteGetIssueWorkspaceRuntime: true,
  wardmoteWaitForIssueWorkspaceService: true,
  wardmoteListGoals: true,
  wardmoteGetGoal: true,
  wardmoteListApprovals: true,
  wardmoteGetApproval: true,
  wardmoteGetApprovalIssues: true,
  wardmoteListApprovalComments: true,
};

export function createToolDefinitions(
  client: WardmoteApiClient,
  runtimeConnections: RuntimeConnectionTools = envRuntimeConnectionTools,
): ToolDefinition[] {
  const tools: ToolDefinition[] = [
    makeTool(
      "connections_search",
      CONNECTIONS_SEARCH_TOOL_DESCRIPTION,
      connectionsSearchInputSchema,
      async (input) => runtimeConnections.search(input),
    ),
    makeTool(
      "connection_request",
      CONNECTION_REQUEST_TOOL_DESCRIPTION,
      connectionRequestInputSchema,
      async (input) => runtimeConnections.request(input),
    ),
    makeTool(
      "wardmoteMe",
      "Get the current authenticated Wardmote actor details",
      z.object({}),
      async () => client.requestJson("GET", "/agents/me"),
    ),
    makeTool(
      "wardmoteInboxLite",
      "Get the current authenticated agent inbox-lite assignment list",
      z.object({}),
      async () => client.requestJson("GET", "/agents/me/inbox-lite"),
    ),
    makeTool(
      "wardmoteListAgents",
      "List agents in a company. Defaults to the compact row shape, which omits orgChainHealth, appearance, avatarUrl and adapterConfig; pass view `full` for the complete shape, or read one agent with wardmoteGetAgent.",
      z.object({ companyId: companyIdOptional, view: z.enum(["compact", "full"]).optional().describe("compact drops orgChainHealth, appearance, avatarUrl and adapterConfig; full keeps them") }),
      async ({ companyId, view }) => {
        const path = `/companies/${client.resolveCompanyId(companyId)}/agents`;
        if (view === "full") return client.requestJson("GET", path);
        return omitFields(await client.requestJson("GET", `${path}?view=compact`), ["adapterConfig"]);
      },
    ),
    makeTool(
      "wardmoteListSkills",
      "List the company skill library (all installed skills, independent of which agents have them enabled)",
      z.object({ companyId: companyIdOptional }),
      async ({ companyId }) => client.requestJson("GET", `/companies/${client.resolveCompanyId(companyId)}/skills`),
    ),
    makeTool(
      "wardmoteGetAgent",
      "Get a single agent by id",
      z.object({ agentId: z.string().min(1), companyId: companyIdOptional }),
      async ({ agentId, companyId }) => {
        const qs = companyId ? `?companyId=${encodeURIComponent(companyId)}` : "";
        return client.requestJson("GET", `/agents/${encodeURIComponent(agentId)}${qs}`);
      },
    ),
    makeTool(
      "wardmoteListIssues",
      "List issues for a company with optional filters; returns at most `limit` issues (default 25) and supports `view=compact` for smaller rows without descriptions",
      listIssuesSchema,
      async (input) => {
        const companyId = client.resolveCompanyId(input.companyId);
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(input)) {
          if (key === "companyId" || value === undefined || value === null) continue;
          params.set(key, String(value));
        }
        const qs = params.toString();
        const issues = await client.requestJson("GET", `/companies/${companyId}/issues${qs ? `?${qs}` : ""}`);
        return input.view === "compact" ? omitFields(issues, ["description"]) : issues;
      },
    ),
    makeTool(
      "wardmoteGetIssue",
      "Get a single issue by UUID or identifier",
      z.object({ issueId: issueIdSchema }),
      async ({ issueId }) => client.requestJson("GET", `/issues/${encodeURIComponent(issueId)}`),
    ),
    makeTool(
      "wardmoteGetHeartbeatContext",
      "Get compact heartbeat context for an issue",
      z.object({ issueId: issueIdSchema, wakeCommentId: z.string().guid().optional() }),
      async ({ issueId, wakeCommentId }) => {
        const qs = wakeCommentId ? `?wakeCommentId=${encodeURIComponent(wakeCommentId)}` : "";
        return client.requestJson("GET", `/issues/${encodeURIComponent(issueId)}/heartbeat-context${qs}`);
      },
    ),
    makeTool(
      "wardmoteListComments",
      "List issue comments with incremental options",
      listCommentsSchema,
      async ({ issueId, after, order, limit }) => {
        const params = new URLSearchParams();
        if (after) params.set("after", after);
        if (order) params.set("order", order);
        if (limit) params.set("limit", String(limit));
        const qs = params.toString();
        return client.requestJson("GET", `/issues/${encodeURIComponent(issueId)}/comments${qs ? `?${qs}` : ""}`);
      },
    ),
    makeTool(
      "wardmoteGetComment",
      "Get a specific issue comment by id",
      z.object({ issueId: issueIdSchema, commentId: z.string().guid() }),
      async ({ issueId, commentId }) =>
        client.requestJson("GET", `/issues/${encodeURIComponent(issueId)}/comments/${encodeURIComponent(commentId)}`),
    ),
    makeTool(
      "wardmoteListIssueApprovals",
      "List approvals linked to an issue",
      z.object({ issueId: issueIdSchema }),
      async ({ issueId }) => client.requestJson("GET", `/issues/${encodeURIComponent(issueId)}/approvals`),
    ),
    makeTool(
      "wardmoteListDocuments",
      "List issue documents",
      z.object({ issueId: issueIdSchema }),
      async ({ issueId }) => client.requestJson("GET", `/issues/${encodeURIComponent(issueId)}/documents`),
    ),
    makeTool(
      "wardmoteGetDocument",
      "Get one issue document by key",
      z.object({ issueId: issueIdSchema, key: documentKeySchema }),
      async ({ issueId, key }) =>
        client.requestJson("GET", `/issues/${encodeURIComponent(issueId)}/documents/${encodeURIComponent(key)}`),
    ),
    makeTool(
      "wardmoteListDocumentRevisions",
      "List revisions for an issue document",
      z.object({ issueId: issueIdSchema, key: documentKeySchema }),
      async ({ issueId, key }) =>
        client.requestJson(
          "GET",
          `/issues/${encodeURIComponent(issueId)}/documents/${encodeURIComponent(key)}/revisions`,
        ),
    ),
    makeTool(
      "wardmoteListProjects",
      "List projects in a company. Defaults to the compact shape, which omits primaryWorkspace because the same workspace is in workspaces with isPrimary; pass view `full` for the complete shape.",
      z.object({ companyId: companyIdOptional, view: z.enum(["compact", "full"]).optional() }),
      async ({ companyId, view }) => {
        const projects = await client.requestJson("GET", `/companies/${client.resolveCompanyId(companyId)}/projects`);
        return view === "full" ? projects : omitFields(projects, ["primaryWorkspace"]);
      },
    ),
    makeTool(
      "wardmoteGetProject",
      "Get a project by id or company-scoped short reference",
      z.object({ projectId: projectIdSchema, companyId: companyIdOptional }),
      async ({ projectId, companyId }) => {
        const qs = companyId ? `?companyId=${encodeURIComponent(companyId)}` : "";
        return client.requestJson("GET", `/projects/${encodeURIComponent(projectId)}${qs}`);
      },
    ),
    makeTool(
      "wardmoteGetIssueWorkspaceRuntime",
      "Get the current execution workspace and runtime services for an issue, including service URLs",
      z.object({ issueId: issueIdSchema }),
      async ({ issueId }) => getIssueWorkspaceRuntime(client, issueId),
    ),
    makeTool(
      "wardmoteControlIssueWorkspaceServices",
      "Start, stop, or restart the current issue execution workspace runtime services",
      issueWorkspaceRuntimeControlSchema,
      async ({ issueId, action, ...target }) => {
        const runtime = await getIssueWorkspaceRuntime(client, issueId);
        const workspaceId = typeof runtime.workspace?.id === "string" ? runtime.workspace.id : null;
        if (!workspaceId) {
          throw new Error("Issue has no current execution workspace");
        }
        return client.requestJson(
          "POST",
          `/execution-workspaces/${encodeURIComponent(workspaceId)}/runtime-services/${action}`,
          { body: target },
        );
      },
      { destructiveHint: true },
    ),
    makeTool(
      "wardmoteWaitForIssueWorkspaceService",
      "Wait until an issue execution workspace runtime service is running and has a URL when one is exposed",
      waitForIssueWorkspaceServiceSchema,
      async ({ issueId, runtimeServiceId, serviceName, timeoutSeconds }) => {
        const deadline = Date.now() + (timeoutSeconds ?? 60) * 1000;
        let latest: Awaited<ReturnType<typeof getIssueWorkspaceRuntime>> | null = null;
        while (Date.now() <= deadline) {
          latest = await getIssueWorkspaceRuntime(client, issueId);
          const service = selectRuntimeService(latest.runtimeServices, { runtimeServiceId, serviceName });
          if (service?.status === "running" && service.healthStatus !== "unhealthy") {
            return {
              workspace: latest.workspace,
              service,
            };
          }
          await sleep(1000);
        }

        return {
          timedOut: true,
          latestWorkspace: latest?.workspace ?? null,
          latestRuntimeServices: latest?.runtimeServices ?? [],
        };
      },
    ),
    makeTool(
      "wardmoteListGoals",
      "List goals in a company",
      z.object({ companyId: companyIdOptional }),
      async ({ companyId }) => client.requestJson("GET", `/companies/${client.resolveCompanyId(companyId)}/goals`),
    ),
    makeTool(
      "wardmoteGetGoal",
      "Get a goal by id",
      z.object({ goalId: goalIdSchema }),
      async ({ goalId }) => client.requestJson("GET", `/goals/${encodeURIComponent(goalId)}`),
    ),
    makeTool(
      "wardmoteListApprovals",
      "List approvals in a company",
      z.object({ companyId: companyIdOptional, status: z.string().optional() }),
      async ({ companyId, status }) => {
        const qs = status ? `?status=${encodeURIComponent(status)}` : "";
        return client.requestJson("GET", `/companies/${client.resolveCompanyId(companyId)}/approvals${qs}`);
      },
    ),
    makeTool(
      "wardmoteCreateApproval",
      "Create a board approval request, optionally linked to one or more issues",
      createApprovalToolSchema,
      async ({ companyId, ...body }) =>
        client.requestJson("POST", `/companies/${client.resolveCompanyId(companyId)}/approvals`, {
          body,
        }),
    ),
    makeTool(
      "wardmoteGetApproval",
      "Get an approval by id",
      z.object({ approvalId: approvalIdSchema }),
      async ({ approvalId }) => client.requestJson("GET", `/approvals/${encodeURIComponent(approvalId)}`),
    ),
    makeTool(
      "wardmoteGetApprovalIssues",
      "List issues linked to an approval",
      z.object({ approvalId: approvalIdSchema }),
      async ({ approvalId }) => client.requestJson("GET", `/approvals/${encodeURIComponent(approvalId)}/issues`),
    ),
    makeTool(
      "wardmoteListApprovalComments",
      "List comments for an approval",
      z.object({ approvalId: approvalIdSchema }),
      async ({ approvalId }) => client.requestJson("GET", `/approvals/${encodeURIComponent(approvalId)}/comments`),
    ),
    makeTool(
      "wardmoteCreateIssue",
      "Create a new issue. An issue created because of the task you are working on (follow-up, deploy, fix, review) must set parentId to that task, or use wardmoteCreateChildIssue; omit parentId only for independent work, a conversation handoff, or a deliberate non-child follow-up that sets inheritExecutionWorkspaceFromIssueId. If an agent run working on an issue creates one without parentId or inheritExecutionWorkspaceFromIssueId, the issue is still created and the response carries warnings[] with code parent_missing and suggestedParentIssueId; set parentId with wardmoteUpdateIssue when the new issue belongs to that work.",
      createIssueToolSchema,
      async ({ companyId, advanced, ...body }) =>
        client.requestJson("POST", `/companies/${client.resolveCompanyId(companyId)}/issues`, {
          body: { ...body, ...advanced },
        }),
      undefined,
      createIssueAdvancedKeys,
    ),
    makeTool(
      "wardmoteUpdateIssue",
      "Patch an issue, optionally including a comment; include resume=true when intentionally requesting follow-up on resumable closed work. Agents cannot hand their own task to a reviewer: executionPolicy.stages in advanced is board-controlled, a handoff started by agent-authored stages is rejected with 422 agent_review_handoff_requires_subtask, and changing assigneeAgentId or assigneeUserId on the task you are assigned is rejected with 422 agent_reassign_requires_subtask (returning the issue to its creator user is still allowed). To get your work reviewed, create a review subtask with wardmoteCreateChildIssue on your issue with reviewOfParent: true, assigned to the reviewer, with a self-contained description (reviewOfParent adds it to blockedByIssueIds on your issue and is allowed even when the reviewer created an open ancestor), then set status to in_review: you stay the assignee and the issue_blockers_resolved wake brings you the verdict. Schedule a timed re-check (the issue monitor) with advanced.executionPolicy.monitor.nextCheckAt; executionPolicy replaces the stored policy as a whole.",
      updateIssueToolSchema,
      async ({ issueId, advanced, ...body }) =>
        client.requestJson("PATCH", `/issues/${encodeURIComponent(issueId)}`, {
          body: { ...body, ...advanced },
        }),
      undefined,
      updateIssueAdvancedKeys,
    ),
    makeTool(
      "wardmoteCheckoutIssue",
      "Checkout an issue for an agent",
      checkoutIssueToolSchema,
      async ({ issueId, agentId, expectedStatuses }) =>
        client.requestJson("POST", `/issues/${encodeURIComponent(issueId)}/checkout`, {
          body: {
            agentId: client.resolveAgentId(agentId),
            expectedStatuses: expectedStatuses ?? ["todo", "backlog", "blocked"],
          },
        }),
    ),
    makeTool(
      "wardmoteReleaseIssue",
      "Release an issue checkout",
      z.object({ issueId: issueIdSchema }),
      async ({ issueId }) => client.requestJson("POST", `/issues/${encodeURIComponent(issueId)}/release`, { body: {} }),
    ),
    makeTool(
      "wardmoteAddComment",
      "Add a comment to an issue; include resume=true when intentionally requesting follow-up on resumable closed work. A message you post on another agent's task steers into that agent's running turn by default, so it is read immediately instead of after the turn; set deliver to queue when it must wait for the current turn to finish, or to steer to override an instance default of queue. Comments on your own assigned task always wait for your next turn. The response reports the disposition, with deliveredAs as queued or steered, and steeringUnavailable naming why whenever deliveredAs is queued: not_requested when no steer was needed (queue was asked for, or the default steer found no running turn), identity_mismatch when the message answers to a different user than the running turn does, board_only when the author cannot steer that run at all, and otherwise no_active_run, legacy_protocol, conversation_order or steering_failed.",
      addCommentToolSchema,
      async ({ issueId, ...body }) =>
        client.requestJson("POST", `/issues/${encodeURIComponent(issueId)}/comments`, { body }),
    ),
    makeTool(
      "wardmoteSuggestTasks",
      "Create a suggest_tasks interaction on an issue",
      createSuggestTasksToolSchema,
      async ({ issueId, ...body }) =>
        client.requestJson("POST", `/issues/${encodeURIComponent(issueId)}/interactions`, {
          body: {
            kind: "suggest_tasks",
            ...body,
          },
        }),
    ),
    makeTool(
      "wardmoteAskUserQuestions",
      "Create an ask_user_questions interaction on an issue. It stays pending when the user posts an ordinary comment; set payload.supersedeOnUserComment to true only when a new comment should replace it.",
      createAskUserQuestionsToolSchema,
      async ({ issueId, ...body }) =>
        client.requestJson("POST", `/issues/${encodeURIComponent(issueId)}/interactions`, {
          body: {
            kind: "ask_user_questions",
            ...body,
          },
        }),
    ),
    makeTool(
      "wardmoteRequestConfirmation",
      "Create a request_confirmation interaction on an issue. It stays pending when the user posts an ordinary comment; set payload.supersedeOnUserComment to true only when a new comment should replace it.",
      createRequestConfirmationToolSchema,
      async ({ issueId, ...body }) =>
        client.requestJson("POST", `/issues/${encodeURIComponent(issueId)}/interactions`, {
          body: {
            kind: "request_confirmation",
            ...body,
          },
        }),
    ),
    makeTool(
      "wardmoteRequestCheckboxConfirmation",
      "Create a request_checkbox_confirmation interaction on an issue. It stays pending when the user posts an ordinary comment; set payload.supersedeOnUserComment to true only when a new comment should replace it.",
      createRequestCheckboxConfirmationToolSchema,
      async ({ issueId, ...body }) =>
        client.requestJson("POST", `/issues/${encodeURIComponent(issueId)}/interactions`, {
          body: {
            kind: "request_checkbox_confirmation",
            ...body,
          },
        }),
    ),
    makeTool(
      "wardmoteUpsertIssueDocument",
      "Create or update an issue document",
      upsertDocumentToolSchema,
      async ({ issueId, key, ...body }) =>
        client.requestJson(
          "PUT",
          `/issues/${encodeURIComponent(issueId)}/documents/${encodeURIComponent(key)}`,
          { body },
        ),
    ),
    makeTool(
      "wardmoteRestoreIssueDocumentRevision",
      "Restore a prior revision of an issue document",
      z.object({
        issueId: issueIdSchema,
        key: documentKeySchema,
        revisionId: z.string().guid(),
      }),
      async ({ issueId, key, revisionId }) =>
        client.requestJson(
          "POST",
          `/issues/${encodeURIComponent(issueId)}/documents/${encodeURIComponent(key)}/revisions/${encodeURIComponent(revisionId)}/restore`,
          { body: {} },
        ),
    ),
    makeTool(
      "wardmoteLinkIssueApproval",
      "Link an approval to an issue",
      z.object({ issueId: issueIdSchema }).merge(linkIssueApprovalSchema),
      async ({ issueId, approvalId }) =>
        client.requestJson("POST", `/issues/${encodeURIComponent(issueId)}/approvals`, {
          body: { approvalId },
        }),
    ),
    makeTool(
      "wardmoteUnlinkIssueApproval",
      "Unlink an approval from an issue. The approval itself is kept; only the link is removed.",
      z.object({ issueId: issueIdSchema, approvalId: approvalIdSchema }),
      async ({ issueId, approvalId }) =>
        client.requestJson(
          "DELETE",
          `/issues/${encodeURIComponent(issueId)}/approvals/${encodeURIComponent(approvalId)}`,
        ),
      { destructiveHint: true, idempotentHint: true },
    ),
    makeTool(
      "wardmoteApprovalDecision",
      "Approve, reject, request revision, or resubmit an approval. Agents may only use resubmit; approve, reject, and requestRevision require a board actor and return 403 for an agent key.",
      approvalDecisionSchema,
      async ({ approvalId, action, decisionNote, payloadJson }) => {
        const path =
          action === "approve"
            ? `/approvals/${encodeURIComponent(approvalId)}/approve`
            : action === "reject"
              ? `/approvals/${encodeURIComponent(approvalId)}/reject`
              : action === "requestRevision"
                ? `/approvals/${encodeURIComponent(approvalId)}/request-revision`
                : `/approvals/${encodeURIComponent(approvalId)}/resubmit`;

        const body =
          action === "resubmit"
            ? { payload: parseOptionalJson(payloadJson) ?? {} }
            : { decisionNote };

        return client.requestJson("POST", path, { body });
      },
      { destructiveHint: true },
    ),
    makeTool(
      "wardmoteAddApprovalComment",
      "Add a comment to an approval",
      z.object({ approvalId: approvalIdSchema, body: z.string().min(1) }),
      async ({ approvalId, body }) =>
        client.requestJson("POST", `/approvals/${encodeURIComponent(approvalId)}/comments`, {
          body: { body },
        }),
    ),
    makeTool(
      "wardmoteApiRequest",
      "Make a JSON request to an existing Wardmote /api endpoint for unsupported operations. Send the request body as jsonBody, a JSON object such as {body: 'Done'} for POST /issues/PAP-1/comments, or the same object as a JSON string; body is accepted as an alias of jsonBody.",
      apiRequestSchema,
      async ({ method, path, jsonBody, body }) => {
        if (!path.startsWith("/") || path.includes("..")) {
          throw new Error("path must start with / and be relative to /api, and must not contain '..'");
        }
        if (jsonBody !== undefined && body !== undefined) {
          throw new Error("pass the request body once, as jsonBody");
        }
        const payload = jsonBody ?? body;
        const stripped = /^\/api(?=\/|\?|$)/.test(path) ? path.slice(4) : path;
        const relative = stripped.startsWith("/") ? stripped : `/${stripped}`;
        return client.requestJson(method, relative, {
          body: typeof payload === "string" ? parseOptionalJson(payload) : payload,
        });
      },
    ),
  ];
  return tools.map((tool) =>
    READ_ONLY_CURATED_TOOLS[tool.name]
      ? { ...tool, annotations: { readOnlyHint: true, idempotentHint: true, ...tool.annotations } }
      : tool,
  );
}
