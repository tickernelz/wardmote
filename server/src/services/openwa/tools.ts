import { createHash } from "node:crypto";
import { and, desc, eq, inArray, lte, or, sql } from "drizzle-orm";
import {
  agents,
  assets,
  chatActions,
  chatConversations,
  chatDeliveries,
  chatEndpointResources,
  chatEndpoints,
  chatExternalPrincipals,
  chatOpenwaLinkedSessions,
  chatOutboundMessages,
  chatOwnerApprovalRequests,
  heartbeatRuns,
  issueAttachments,
  issues,
  type Db,
} from "@tickernelz/wardmote-db";
import {
  OPENWA_TOOL_RESULT_DEFAULT_BYTES,
  OPENWA_TOOL_RESULT_MIN_BYTES,
  maskOpenwaPhoneNumber,
  openwaChatSettingsSchema,
  openwaEndpointPolicySchema,
  openwaTool,
  type OpenwaEndpointPolicy,
  type OpenwaGrantCategory,
  type OpenwaSendKind,
  type OpenwaTriggerClass,
} from "@tickernelz/wardmote-shared";
import { DEFAULT_ATTACHMENT_CONTENT_TYPE, attachmentExtensionForContentType, getMaxAttachmentBytes, resolveAttachmentIdentity, SVG_CONTENT_TYPE, normalizeContentType } from "../../attachment-types.js";
import { HttpError, forbidden } from "../../errors.js";
import { logger } from "../../middleware/logger.js";
import { getStorageService } from "../../storage/index.js";
import type { StorageService } from "../../storage/types.js";
import { canActorReadIssuePrivacy } from "../authorization.js";
import { instanceSettingsService } from "../instance-settings.js";
import { claimOpenwaCompletionReport, isOpenwaCompletionTurn, openwaCompletionOwedToOwner, settleOpenwaCompletionReport, silenceOpenwaCompletionReport } from "../chat-completion-delivery.js";
import { openwaOwnerFacingChat, registerOpenwaGroupGateway } from "./owner-group.js";
import { openwaGroupParticipants, openwaMentionParticipant, type OpenwaGroupParticipants } from "./group-participants.js";
import { parseOpenwaThreadId } from "./adapter.js";
import { openwaApprovalResolveTool, openwaApprovalWithdrawTool, openwaRequestApprovalTool } from "./approvals.js";
import { logOpenwaActivity, recordOpenwaAudit } from "./audit.js";
import {
  isOpenwaConversationTreeIssue,
  noteOpenwaRunAction,
  openwaLiveWindowRoot,
  readOpenwaRunContext,
  type OpenwaRunContext,
  type OpenwaSenderClass,
} from "./authority.js";
import { OPENWA_DOCUMENT_CAPTION_LIMIT, formatOpenwaPublication, markdownToWhatsapp } from "./format.js";
import {
  OpenwaGatewayError,
  type OpenwaGatewayClient,
  type OpenwaHistoryMessage,
  type OpenwaSendResult,
  type OpenwaStoredMessage,
} from "./gateway.js";
import { openwaCallTool, openwaCatalogTool, openwaDescribeTool } from "./call.js";
import { assertOpenwaConfigOwnerRun, openwaEndpointConfigTool, refuseOpenwaUiOnlyConfig } from "./config-tool.js";
import { openwaAutonomyWindowTool } from "./autonomy-window-tool.js";
import { openwaLinkedGetMediaTool, openwaLinkedListTool, openwaLinkedReadTool, type OpenwaLinkedService } from "./linked.js";
import { maskOpenwaDigits } from "./guidance.js";
import { openwaAttachmentLocalPaths, type OpenwaIngestedMedia, type OpenwaMediaService } from "./media.js";
import { openwaChatKey, type OpenwaOutboundRegistry } from "./outbound.js";
import { openwaCurrentOwnerUserId, openwaCurrentOwners, type OpenwaOwnerService } from "./owners.js";
import { openwaOutsideAllowlistNeedsGrant, openwaResourceGroupActive } from "./policy.js";
import { recordOpenwaCrossChatSendSafely } from "./cross-chat-record.js";
import { markTriggersAnswered, recordOpenwaRunOutcome } from "./publication.js";
import { openwaWidString } from "./receiver.js";
import { redactOpenwaSecrets } from "./redact.js";
import {
  createOpenwaWrite,
  finishOpenwaWrite,
  openwaToolArgsHash,
  openwaWriteHashMatches,
  openwaWriteReplay,
  runOpenwaWrite,
  type OpenwaPlannedSend,
  type OpenwaWriteScope,
} from "./tool-writes.js";

type EndpointRow = typeof chatEndpoints.$inferSelect;
type ConversationRow = typeof chatConversations.$inferSelect;
type Args = Record<string, unknown>;

export const OPENWA_HANDOFF_ACTION_KIND = "openwa_handoff";
const USABLE_ENDPOINT_STATUSES = new Set(["active", "verifying", "attention"]);
const ACTIVE_RUN_STATUSES = new Set(["queued", "running"]);
const ISSUE_ANCESTRY_DEPTH = 8;
const READ_TEXT_DEFAULT_CHARS = 4000;
const QUOTE_DEFAULT_CHARS = 500;
const TRANSCRIPT_DEFAULT_CHARS = 16000;
const FIND_DEFAULT_LIMIT = 40;
const GATEWAY_LIST_LIMIT = 1000;
const STORED_PAGE_LIMIT = 100;
const RESULT_ENVELOPE_BYTES = 1024;
const CHAT_ID = /^[A-Za-z0-9._-]{1,128}@(c\.us|g\.us|lid|s\.whatsapp\.net)$/i;
const CHAT_REF = /^openwa:([A-Za-z0-9-]{1,64}):(.+)$/;
const E164 = /^\+?([1-9]\d{6,14})$/;

export type OpenwaToolErrorCode =
  | "approval_not_authorized"
  | "owner_decision_unclear"
  | "approval_action_pending"
  | "approval_not_needed"
  | "already_resolved"
  | "no_owner_chat"
  | "message_too_long"
  | "requester_unknown"
  | "owner_only"
  | "chat_inactive"
  | "reply_denied"
  | "unavailable_on_engine"
  | "unavailable_without_admin_key"
  | "retry_after"
  | "quote_unresolvable"
  | "number_not_on_whatsapp"
  | "gateway_unavailable"
  | "session_not_ready"
  | "idempotency_conflict"
  | "invalid_target"
  | "invalid_cursor"
  | "attachment_unavailable"
  | "caption_too_long"
  | "not_found"
  | "gateway_error"
  | "gateway_admin_disabled"
  | "self_session_requires_confirmation"
  | "secret_issuing_operation"
  | "ui_only_setting"
  | "config_conflict"
  | "linked_chat_not_allowed"
  | "linked_session_unavailable"
  | "completion_already_reported"
  | "completion_silenced"
  | "completion_report_origin_only"
  | "invalid_arguments";

export class OpenwaToolError extends HttpError {
  readonly code: OpenwaToolErrorCode;

  constructor(status: number, code: OpenwaToolErrorCode, message: string, extra: Record<string, unknown> = {}) {
    super(status, message, { code, ...extra });
    this.code = code;
  }
}

export interface OpenwaToolBinding {
  companyId: string;
  agentId: string;
  runId: string;
  issueId: string;
  workMode?: string;
}

export interface OpenwaToolRuntimeHandle {
  gateway: OpenwaGatewayClient;
  registry: OpenwaOutboundRegistry;
  media?: OpenwaMediaService;
  storage?: StorageService;
}

export interface OpenwaToolRuntime {
  resolve(endpoint: EndpointRow): Promise<OpenwaToolRuntimeHandle>;
  owners: OpenwaOwnerService;
  linked: OpenwaLinkedService;
}

const runtimes = new WeakMap<Db, OpenwaToolRuntime>();

export function registerOpenwaToolRuntime(db: Db, runtime: OpenwaToolRuntime): () => void {
  runtimes.set(db, runtime);
  const unregisterGroupGateway = registerOpenwaGroupGateway(db, async (endpoint) => (await runtime.resolve(endpoint)).gateway);
  return () => {
    unregisterGroupGateway();
    if (runtimes.get(db) === runtime) runtimes.delete(db);
  };
}

export async function openwaToolRuntimeFor(db: Db, endpoint: EndpointRow): Promise<OpenwaToolRuntimeHandle | null> {
  const runtime = runtimes.get(db);
  return runtime ? runtime.resolve(endpoint) : null;
}

export function openwaToolOwners(db: Db): OpenwaOwnerService {
  const runtime = runtimes.get(db);
  if (!runtime) throw new OpenwaToolError(503, "gateway_unavailable", "The OpenWA runtime is not available in this process");
  return runtime.owners;
}

function openwaToolLinked(db: Db): OpenwaLinkedService {
  const runtime = runtimes.get(db);
  if (!runtime) throw new OpenwaToolError(503, "gateway_unavailable", "The OpenWA runtime is not available in this process");
  return runtime.linked;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function clip(value: string, limit: number): { text: string; truncated: boolean } {
  const chars = [...value];
  return chars.length <= limit ? { text: value, truncated: false } : { text: chars.slice(0, limit).join("") + "…", truncated: true };
}

export function resultBytes(args: Args): number {
  const value = Number(args.maxBytes);
  return Number.isFinite(value) && value >= OPENWA_TOOL_RESULT_MIN_BYTES ? Math.floor(value) : OPENWA_TOOL_RESULT_DEFAULT_BYTES;
}

export function textChars(args: Args, fallback: number): number {
  const value = Number(args.maxChars);
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}

export interface MessageChars {
  text: number;
  quote: number;
}

export function messageChars(args: Args): MessageChars {
  return { text: textChars(args, READ_TEXT_DEFAULT_CHARS), quote: textChars(args, QUOTE_DEFAULT_CHARS) };
}

function countArg(value: unknown, fallback: number): number {
  const count = Math.floor(Number(value ?? fallback));
  return Number.isFinite(count) && count >= 1 ? count : fallback;
}

function bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "");
}

function phoneDigits(jid: string | null | undefined): string | null {
  const match = /^\+?(\d{5,})(?::\d+)?@(?:c\.us|s\.whatsapp\.net)$/i.exec(jid ?? "");
  return match ? match[1]! : null;
}

function displayName(value: unknown): string | null {
  const name = str(value);
  if (!name) return null;
  const clipped = clip(name, 200).text;
  return /\d{6,}/.test(clipped) ? maskOpenwaDigits(clipped) : clipped;
}

interface ConversationBinding {
  conversationId: string;
  conversationIssueId: string;
  endpointId: string;
  connectionId: string;
  assignedAgentId: string;
  status: string;
}

/** The run requester's own owner DM on the OpenWA endpoint assigned to a CEO agent, used as the home chat of its runs on tasks outside any WhatsApp conversation. */
async function ceoHomeConversation(db: Db, companyId: string, run: { agentId: string; runId: string }): Promise<ConversationBinding | null> {
  const { agentId } = run;
  const [row] = await db
    .select({ role: agents.role, responsibleUserId: heartbeatRuns.responsibleUserId })
    .from(heartbeatRuns)
    .innerJoin(agents, and(eq(agents.companyId, heartbeatRuns.companyId), eq(agents.id, heartbeatRuns.agentId)))
    .where(and(eq(heartbeatRuns.companyId, companyId), eq(heartbeatRuns.id, run.runId), eq(heartbeatRuns.agentId, agentId)))
    .limit(1);
  if (row?.role !== "ceo" || !row.responsibleUserId) return null;
  const endpoints = await db
    .select({ id: chatEndpoints.id, companyId: chatEndpoints.companyId, connectionId: chatEndpoints.connectionId, status: chatEndpoints.status })
    .from(chatEndpoints)
    .where(and(eq(chatEndpoints.companyId, companyId), eq(chatEndpoints.assignedAgentId, agentId), eq(chatEndpoints.provider, "openwa")))
    .orderBy(chatEndpoints.createdAt);
  const endpoint = endpoints.find((row) => USABLE_ENDPOINT_STATUSES.has(row.status));
  if (!endpoint || !endpoint.connectionId) return null;
  const ownerKeys = new Set((await openwaCurrentOwners(db, endpoint))
    .filter((owner) => owner.userId === row.responsibleUserId)
    .flatMap((owner) => owner.jids.map(openwaChatKey)));
  if (ownerKeys.size === 0) return null;
  const conversations = await db
    .select({
      id: chatConversations.id,
      issueId: chatConversations.issueId,
      externalThreadId: chatConversations.externalThreadId,
      externalConversationId: chatConversations.externalConversationId,
    })
    .from(chatConversations)
    .where(and(
      eq(chatConversations.companyId, companyId),
      eq(chatConversations.endpointId, endpoint.id),
      eq(chatConversations.isDirectMessage, true),
    ))
    .orderBy(desc(chatConversations.updatedAt));
  const home = conversations.find((row) =>
    row.issueId && ownerKeys.has(openwaChatKey(parseOpenwaThreadId(row.externalThreadId || row.externalConversationId).chatId)));
  if (!home?.issueId) return null;
  return {
    conversationId: home.id,
    conversationIssueId: home.issueId,
    endpointId: endpoint.id,
    connectionId: endpoint.connectionId,
    assignedAgentId: agentId,
    status: endpoint.status,
  };
}

async function findOpenwaConversation(
  db: Db,
  companyId: string,
  issueId: string,
  run?: { agentId: string; runId?: string },
): Promise<ConversationBinding | null> {
  const rows = (await db.execute(sql`
    with recursive chain(id, parent_id, depth) as (
      select id, parent_id, 0 from issues where company_id = ${companyId} and id = ${issueId}
      union all
      select parent.id, parent.parent_id, chain.depth + 1
      from issues parent join chain on parent.id = chain.parent_id
      where parent.company_id = ${companyId} and chain.depth < ${ISSUE_ANCESTRY_DEPTH}
    )
    select c.id as conversation_id, c.issue_id as conversation_issue_id, e.id as endpoint_id,
      e.connection_id, e.assigned_agent_id, e.status
    from chain
    join chat_conversations c on c.company_id = ${companyId} and c.issue_id = chain.id
    join chat_endpoints e on e.company_id = c.company_id and e.id = c.endpoint_id and e.provider = 'openwa'
    order by chain.depth asc, c.created_at desc
    limit 1
  `)) as unknown as Array<Record<string, unknown>>;
  const row = rows[0];
  if (!row) return run?.runId ? ceoHomeConversation(db, companyId, { agentId: run.agentId, runId: run.runId }) : null;
  return {
    conversationId: String(row.conversation_id),
    conversationIssueId: String(row.conversation_issue_id),
    endpointId: String(row.endpoint_id),
    connectionId: String(row.connection_id),
    assignedAgentId: String(row.assigned_agent_id),
    status: String(row.status),
  };
}

async function chatConnectorsEnabled(db: Db): Promise<boolean> {
  return Boolean((await instanceSettingsService(db).getExperimental()).enableChatConnectors);
}

export async function openwaAssignedResource(
  db: Db,
  binding: { companyId: string; agentId: string; runId?: string; issueId?: string },
): Promise<Array<{ id: string; label: string; connectionId: string }>> {
  if (!binding.runId || !binding.issueId) return [];
  if (!(await chatConnectorsEnabled(db))) return [];
  const found = await findOpenwaConversation(db, binding.companyId, binding.issueId, binding);
  if (!found || found.assignedAgentId !== binding.agentId || !USABLE_ENDPOINT_STATUSES.has(found.status)) return [];
  return [{ id: found.endpointId, label: "OpenWA", connectionId: found.connectionId }];
}

export async function openwaToolBindingForRun(
  db: Db,
  input: { companyId: string; agentId: string; runId: string },
): Promise<OpenwaToolBinding | null> {
  const [run] = await db
    .select({ contextSnapshot: heartbeatRuns.contextSnapshot })
    .from(heartbeatRuns)
    .where(and(eq(heartbeatRuns.id, input.runId), eq(heartbeatRuns.companyId, input.companyId), eq(heartbeatRuns.agentId, input.agentId)))
    .limit(1);
  const context = record(run?.contextSnapshot);
  const issueId = str(context.issueId) ?? str(context.taskId);
  if (!issueId) return null;
  const binding = { ...input, issueId };
  return (await openwaAssignedResource(db, binding)).length ? binding : null;
}

export interface Target {
  chatId: string;
  chatKey: string;
  isGroup: boolean;
  isOrigin: boolean;
  number: string | null;
  ownerReport?: true;
}

export interface ToolContext {
  db: Db;
  binding: OpenwaToolBinding;
  endpoint: EndpointRow;
  conversation: ConversationRow;
  policy: OpenwaEndpointPolicy;
  run: { id: string; companyId: string; contextSnapshot: Record<string, unknown>; visibleBefore: Date; responsibleUserId: string | null };
  openwa: OpenwaRunContext | null;
  senderClass: OpenwaSenderClass;
  runClass: OpenwaTriggerClass | null;
  completion: boolean;
  sessionId: string;
  selfChatKey: string;
  origin: Target;
  audit: { chatKey: string | null; actionId: string | null; operation: string | null };
  runtime(): Promise<OpenwaToolRuntimeHandle>;
}

export function chatRef(ctx: Pick<ToolContext, "sessionId">, chatId: string): string {
  return "openwa:" + ctx.sessionId + ":" + chatId;
}

async function resolveContext(db: Db, binding: OpenwaToolBinding): Promise<ToolContext> {
  if (!(await chatConnectorsEnabled(db))) throw forbidden("Chat connectors are disabled");
  const [run] = await db
    .select({
      id: heartbeatRuns.id,
      companyId: heartbeatRuns.companyId,
      status: heartbeatRuns.status,
      contextSnapshot: heartbeatRuns.contextSnapshot,
      startedAt: heartbeatRuns.startedAt,
      createdAt: heartbeatRuns.createdAt,
      responsibleUserId: heartbeatRuns.responsibleUserId,
    })
    .from(heartbeatRuns)
    .where(and(eq(heartbeatRuns.id, binding.runId), eq(heartbeatRuns.companyId, binding.companyId), eq(heartbeatRuns.agentId, binding.agentId)))
    .limit(1);
  if (!run || !ACTIVE_RUN_STATUSES.has(run.status)) throw forbidden("OpenWA tools require the agent's active run");
  const snapshot = record(run.contextSnapshot);
  if ((str(snapshot.issueId) ?? str(snapshot.taskId)) !== binding.issueId) throw forbidden("OpenWA tools require the run's own task");
  const found = await findOpenwaConversation(db, binding.companyId, binding.issueId, binding);
  if (!found || found.assignedAgentId !== binding.agentId || !USABLE_ENDPOINT_STATUSES.has(found.status))
    throw forbidden("This connector is no longer assigned or authorized");
  const [[endpoint], [conversation]] = await Promise.all([
    db.select().from(chatEndpoints).where(and(eq(chatEndpoints.companyId, binding.companyId), eq(chatEndpoints.id, found.endpointId))),
    db
      .select()
      .from(chatConversations)
      .where(and(eq(chatConversations.companyId, binding.companyId), eq(chatConversations.id, found.conversationId))),
  ]);
  if (!endpoint || !conversation) throw forbidden("This connector is no longer assigned or authorized");
  const openwa = readOpenwaRunContext(snapshot);
  if (openwa && openwa.endpointId !== endpoint.id) throw forbidden("The run belongs to another OpenWA endpoint");
  const thread = parseOpenwaThreadId(conversation.externalThreadId || conversation.externalConversationId);
  const sessionId = (endpoint.providerAccountId ?? "").slice((endpoint.providerAccountId ?? "").lastIndexOf("#") + 1);
  if (thread.sessionId !== sessionId) throw forbidden("The conversation belongs to another OpenWA session");
  const runRecord = {
    id: run.id,
    companyId: run.companyId,
    contextSnapshot: snapshot,
    visibleBefore: run.startedAt ?? run.createdAt,
    responsibleUserId: run.responsibleUserId,
  };
  const runClass: OpenwaTriggerClass | null = found.conversationIssueId === binding.issueId ? (openwa?.triggerClass ?? "other") : null;
  const senderClass: OpenwaSenderClass = openwa?.senderClass ?? (runClass === null ? "owner" : "non_owner");
  const completion = runClass !== null && (await isOpenwaCompletionTurn(db, { companyId: binding.companyId, runId: run.id, issueId: binding.issueId }));
  const originKey = openwaChatKey(thread.chatId);
  let handle: Promise<OpenwaToolRuntimeHandle> | null = null;
  return {
    db,
    binding,
    endpoint,
    conversation,
    policy: openwaEndpointPolicySchema.parse(endpoint.policy),
    run: runRecord,
    openwa,
    senderClass,
    runClass,
    completion,
    sessionId,
    selfChatKey: (endpoint.botExternalId ?? "").replace(/\D/g, "") + "@c.us",
    origin: { chatId: thread.chatId, chatKey: originKey, isGroup: thread.isGroup, isOrigin: true, number: phoneDigits(thread.chatId) },
    audit: { chatKey: originKey, actionId: null, operation: null },
    runtime() {
      handle ??= (async () => {
        const runtime = runtimes.get(db);
        if (!runtime) throw new OpenwaToolError(503, "gateway_unavailable", "The OpenWA runtime is not available in this process");
        try {
          return await runtime.resolve(endpoint);
        } catch (error) {
          if (error instanceof OpenwaToolError) throw error;
          throw new OpenwaToolError(503, "gateway_unavailable", "The OpenWA runtime for this endpoint is not available");
        }
      })();
      return handle;
    },
  };
}

export function resolveTarget(ctx: ToolContext, ref: unknown): Target {
  const value = str(ref);
  if (!value) return ctx.origin;
  let chatId: string;
  let number: string | null = null;
  const refMatch = CHAT_REF.exec(value);
  if (refMatch) {
    if (refMatch[1] !== ctx.sessionId) throw new OpenwaToolError(400, "invalid_target", "The chatRef belongs to another WhatsApp session");
    chatId = refMatch[2]!;
  } else if (/@g\.us$/i.test(value)) {
    chatId = value;
  } else {
    const e164 = E164.exec(value.replace(/[\s()-]/g, ""));
    if (!e164) throw new OpenwaToolError(400, "invalid_target", "Use a chatRef, a group id or an E.164 number");
    number = e164[1]!;
    chatId = number + "@c.us";
  }
  if (!CHAT_ID.test(chatId)) throw new OpenwaToolError(400, "invalid_target", "The chat reference is malformed");
  const chatKey = openwaChatKey(chatId);
  return {
    chatId: chatKey === ctx.origin.chatKey ? ctx.origin.chatId : chatId,
    chatKey,
    isGroup: /@g\.us$/i.test(chatId),
    isOrigin: chatKey === ctx.origin.chatKey,
    number: number ?? phoneDigits(chatId),
  };
}

export async function enabledChatKeys(ctx: ToolContext, targets?: Target[]): Promise<Set<string>> {
  const keys = targets?.map((target) => target.chatKey) ?? [];
  const rows = await ctx.db
    .select({ providerResourceId: chatEndpointResources.providerResourceId, metadata: chatEndpointResources.metadata })
    .from(chatEndpointResources)
    .where(
      and(
        eq(chatEndpointResources.companyId, ctx.endpoint.companyId),
        eq(chatEndpointResources.endpointId, ctx.endpoint.id),
        sql`${chatEndpointResources.settings}->>'activation' = 'on'`,
        targets
          ? or(
              inArray(chatEndpointResources.providerResourceId, targets.map((target) => chatRef(ctx, target.chatId))),
              inArray(sql<string>`${chatEndpointResources.metadata}->>'chatKey'`, keys),
            )
          : undefined,
      ),
    );
  const enabled = new Set<string>([ctx.selfChatKey, ctx.origin.chatKey]);
  for (const row of rows) {
    const key = str(row.metadata.chatKey);
    if (key) enabled.add(openwaChatKey(key));
    const match = CHAT_REF.exec(row.providerResourceId);
    if (match) enabled.add(openwaChatKey(match[2]!));
  }
  return enabled;
}

export async function assertReadable(ctx: ToolContext, target: Target): Promise<void> {
  if (ctx.policy.numberMode !== "owner_number" || target.isOrigin || target.chatKey === ctx.selfChatKey) return;
  if ((await enabledChatKeys(ctx, [target])).has(target.chatKey)) return;
  throw new OpenwaToolError(403, "chat_inactive", "In owner_number mode only chats enabled in Settings are visible");
}

export function toolErrorFromGateway(error: unknown, quoting: boolean): unknown {
  if (!(error instanceof OpenwaGatewayError)) return error;
  const extra = { operationId: error.operationId };
  switch (error.code) {
    case "retry_after":
    case "rate_limited": {
      const seconds = error.retryAfterSeconds;
      return new OpenwaToolError(
        429,
        "retry_after",
        seconds === null ? "WhatsApp is throttling this session; retry later" : "WhatsApp is throttling this session; retry after " + seconds + " seconds",
        { ...extra, retryAfterSeconds: seconds, pacing: error.pacing },
      );
    }
    case "unavailable_on_engine":
      return new OpenwaToolError(422, "unavailable_on_engine", "This operation is not supported by the gateway's WhatsApp engine", extra);
    case "unavailable_without_admin_key":
      return new OpenwaToolError(422, "unavailable_without_admin_key", "This operation needs an OpenWA admin key, which is not configured", extra);
    case "gateway_unavailable":
      return new OpenwaToolError(503, "gateway_unavailable", "The OpenWA gateway is unreachable", { ...extra, retryAfterSeconds: error.retryAfterSeconds });
    case "conflict":
      return new OpenwaToolError(
        409,
        "session_not_ready",
        error.retryAfterSeconds === null
          ? "The WhatsApp session is not ready"
          : "The WhatsApp session is not ready; retry after " + error.retryAfterSeconds + " seconds",
        { ...extra, retryAfterSeconds: error.retryAfterSeconds },
      );
    case "not_found":
      return quoting
        ? new OpenwaToolError(422, "quote_unresolvable", "The quoted message cannot be resolved in this chat", extra)
        : new OpenwaToolError(404, "not_found", "WhatsApp has no such chat, contact or message", extra);
    case "bad_request":
      return quoting && /quot/i.test(error.message)
        ? new OpenwaToolError(422, "quote_unresolvable", "The quoted message cannot be resolved in this chat", extra)
        : new OpenwaToolError(422, "gateway_error", error.message, extra);
    default:
      return new OpenwaToolError(502, "gateway_error", error.message, extra);
  }
}

async function gatewayCall<T>(ctx: ToolContext, run: (gateway: OpenwaGatewayClient) => Promise<T>): Promise<T> {
  const { gateway } = await ctx.runtime();
  try {
    return await run(gateway);
  } catch (error) {
    throw toolErrorFromGateway(error, false);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const WA_MESSAGE_CHAT = /^(?:true|false)_([^_]+@(?:c\.us|g\.us|lid|s\.whatsapp\.net))_/i;
const LIVE_LIMIT = 100;
const DEEP_LIMIT = 2000;

function requireConversationRun(ctx: ToolContext): OpenwaTriggerClass {
  if (!ctx.runClass) throw forbidden("Only runs on the WhatsApp conversation issue can change trigger state");
  return ctx.runClass;
}

function visibleTriggerScope(ctx: ToolContext) {
  const deliveryIds = ctx.openwa?.deliveryIds ?? [];
  return and(
    eq(chatDeliveries.companyId, ctx.endpoint.companyId),
    eq(chatDeliveries.endpointId, ctx.endpoint.id),
    eq(chatDeliveries.conversationId, ctx.conversation.id),
    eq(chatDeliveries.answerState, "pending"),
    or(lte(chatDeliveries.receivedAt, ctx.run.visibleBefore), ...(deliveryIds.length ? [inArray(chatDeliveries.id, deliveryIds)] : [])),
  );
}

/** Ids of this run's visible pending triggers from anyone but an owner. */
export async function openwaPendingNonOwnerTriggerIds(ctx: ToolContext): Promise<string[]> {
  const rows = await ctx.db
    .select({ id: chatDeliveries.id })
    .from(chatDeliveries)
    .where(and(visibleTriggerScope(ctx), sql`${chatDeliveries.principalRole} is distinct from 'owner'`));
  return rows.map((row) => row.id).sort();
}

/** True when waMessageId is a visible pending trigger of this run. */
async function quotesVisibleTrigger(ctx: ToolContext, waMessageId: string): Promise<boolean> {
  const [row] = await ctx.db
    .select({ id: chatDeliveries.id })
    .from(chatDeliveries)
    .where(and(visibleTriggerScope(ctx), sql`${chatDeliveries.normalizedEvent}->'openwa'->>'waMessageId' = ${waMessageId}`))
    .limit(1);
  return Boolean(row);
}

async function resolveQuote(ctx: ToolContext, target: Target, quote: unknown): Promise<string | null> {
  const value = str(quote);
  if (!value) return null;
  let waMessageId = value;
  if (UUID.test(value)) {
    const [row] = await ctx.db
      .select({ normalizedEvent: chatDeliveries.normalizedEvent })
      .from(chatDeliveries)
      .where(and(eq(chatDeliveries.companyId, ctx.endpoint.companyId), eq(chatDeliveries.endpointId, ctx.endpoint.id), eq(chatDeliveries.id, value)))
      .limit(1);
    const openwa = record(row?.normalizedEvent.openwa);
    const resolved = str(openwa.waMessageId);
    if (!resolved || openwaChatKey(str(openwa.chatKey) ?? "") !== target.chatKey)
      throw new OpenwaToolError(422, "quote_unresolvable", "The quoted trigger is not a message of this chat");
    waMessageId = resolved;
  }
  const chat = WA_MESSAGE_CHAT.exec(waMessageId);
  if (chat && openwaChatKey(chat[1]!) !== target.chatKey)
    throw new OpenwaToolError(422, "quote_unresolvable", "The quoted message belongs to another chat");
  return waMessageId;
}

function mentionTargets(ctx: ToolContext, mentions: unknown): Array<{ jid: string; token: string }> {
  if (!Array.isArray(mentions)) return [];
  const out = new Map<string, { jid: string; token: string }>();
  for (const entry of mentions) {
    const value = String(entry);
    const ref = CHAT_REF.exec(value);
    let jid: string;
    if (ref) {
      if (ref[1] !== ctx.sessionId) throw new OpenwaToolError(400, "invalid_target", "A mention chatRef belongs to another WhatsApp session");
      jid = ref[2]!;
      if (!/^\d{5,25}@(c\.us|lid)$/i.test(jid)) throw new OpenwaToolError(400, "invalid_target", "Mentions must be people, not groups");
    } else {
      const e164 = E164.exec(value);
      if (!e164) throw new OpenwaToolError(400, "invalid_target", "Mentions are E.164 numbers or DM chatRefs");
      jid = e164[1]! + "@c.us";
    }
    const digits = jid.slice(0, jid.indexOf("@"));
    out.set(jid.toLowerCase(), { jid: jid.toLowerCase(), token: "@" + digits });
  }
  return [...out.values()];
}

export function openwaMentionText(text: string, mentions: ReadonlyArray<{ token: string }>): string {
  const missing = mentions.filter((mention) => !new RegExp("(^|[^\\d])" + mention.token.replace(/[+]/g, "\\+") + "(?!\\d)").test(text));
  return missing.length ? missing.map((mention) => mention.token).join(" ") + " " + text : text;
}

const MENTION_LOOKUP_LIMIT = 200;

function sameSender(sender: Record<string, unknown>, mention: { jid: string }): boolean | null {
  const jid = str(sender.jid)?.toLowerCase() ?? null;
  if (jid === mention.jid) return true;
  const wanted = phoneDigits(mention.jid);
  const phone = str(sender.phone)?.replace(/\D/g, "") || phoneDigits(jid);
  if (wanted && phone) return wanted === phone;
  return jid && jid.slice(jid.indexOf("@")) === mention.jid.slice(mention.jid.indexOf("@")) ? false : null;
}

interface MentionReceiptItem {
  token: string;
  ref: string;
  name: string | null;
  quotedSender?: boolean | null;
  participant?: boolean | null;
}

async function mentionReceipt(
  ctx: ToolContext,
  target: Target,
  mentions: ReadonlyArray<{ jid: string; token: string }>,
  quote: string | null,
  groupParticipants: Promise<OpenwaGroupParticipants | null> | null,
): Promise<MentionReceiptItem[]> {
  const openwa = sql`${chatDeliveries.normalizedEvent}->'openwa'`;
  const senderJid = sql`lower(${openwa}->'sender'->>'jid')`;
  const senderPhone = sql`${openwa}->'sender'->>'phone'`;
  const waMessageId = sql<string | null>`${openwa}->>'waMessageId'`;
  const phones = mentions.map((mention) => phoneDigits(mention.jid)).filter((digits): digits is string => digits !== null);
  const lookup = ctx.db
    .select({ sender: sql<unknown>`${openwa}->'sender'`, waMessageId })
    .from(chatDeliveries)
    .where(
      and(
        eq(chatDeliveries.companyId, ctx.endpoint.companyId),
        eq(chatDeliveries.endpointId, ctx.endpoint.id),
        target.isOrigin
          ? eq(chatDeliveries.conversationId, ctx.conversation.id)
          : inArray(
              chatDeliveries.conversationId,
              ctx.db
                .select({ id: chatConversations.id })
                .from(chatConversations)
                .where(
                  and(
                    eq(chatConversations.companyId, ctx.endpoint.companyId),
                    eq(chatConversations.endpointId, ctx.endpoint.id),
                    eq(chatConversations.externalConversationId, chatRef(ctx, target.chatId)),
                  ),
                ),
            ),
        or(
          inArray(senderJid, mentions.map((mention) => mention.jid)),
          ...(phones.length ? [inArray(senderPhone, phones)] : []),
          ...(quote ? [eq(waMessageId, quote)] : []),
        ),
      ),
    )
    .orderBy(desc(chatDeliveries.receivedAt))
    .limit(MENTION_LOOKUP_LIMIT)
    .catch((error: unknown) => {
      logger.warn({ err: error, endpointId: ctx.endpoint.id, runId: ctx.run.id }, "failed to look up OpenWA mention names");
      return [];
    });
  const [rows, participants] = await Promise.all([lookup, groupParticipants]);
  const senders = rows.map((row) => ({ sender: record(row.sender), waMessageId: row.waMessageId }));
  const quoted = quote ? (senders.find((row) => row.waMessageId === quote)?.sender ?? null) : null;
  return mentions.map((mention) => {
    const named = senders.find((row) => sameSender(row.sender, mention) === true && str(row.sender.name));
    return {
      token: mention.token,
      ref: chatRef(ctx, openwaChatKey(mention.jid)),
      name: named ? displayName(named.sender.name) : null,
      ...(quote ? { quotedSender: quoted ? sameSender(quoted, mention) : null } : {}),
      ...(groupParticipants ? { participant: openwaMentionParticipant(participants, mention.jid) } : {}),
    };
  });
}

function mentionWarnings(mentions: readonly MentionReceiptItem[]): Array<{ code: "mention_not_in_group"; token: string; message: string }> {
  return mentions
    .filter((mention) => mention.participant === false)
    .map((mention) => ({
      code: "mention_not_in_group",
      token: mention.token,
      message: "Sent, but " + mention.token + " is not a current participant of this group, so the tag reached no one. Check the number with openwa_read_chat or openwa_find.",
    }));
}

export async function replyRequirementFailure(ctx: ToolContext, quotedMessageId: string | null = null): Promise<{ category: OpenwaGrantCategory; reason: string } | null> {
  return (await replyRequirementGaps(ctx, true, quotedMessageId))[0] ?? null;
}

/** Reply requirements of this run's visible triggers (only the quoted one when the reply quotes a visible trigger) that its grants do not cover; ownerAbsentExempt false ignores the owner_absent holding-reply exemption. */
export async function replyRequirementGaps(
  ctx: ToolContext,
  ownerAbsentExempt = true,
  quotedMessageId: string | null = null,
): Promise<Array<{ category: OpenwaGrantCategory; reason: string }>> {
  if (ctx.senderClass === "owner" || !ctx.runClass || ctx.completion) return [];
  const resource = ctx.conversation.resourceId
    ? await ctx.db
        .select({ settings: chatEndpointResources.settings, metadata: chatEndpointResources.metadata, availability: chatEndpointResources.availability })
        .from(chatEndpointResources)
        .where(and(eq(chatEndpointResources.companyId, ctx.endpoint.companyId), eq(chatEndpointResources.id, ctx.conversation.resourceId)))
        .then((rows) => rows[0] ?? null)
    : null;
  const settings = ctx.conversation.resourceId ? openwaChatSettingsSchema.safeParse(resource?.settings ?? {}) : null;
  const groupActive = ctx.origin.isGroup && openwaResourceGroupActive(ctx.policy, resource);
  const replyPolicy = (settings?.success ? settings.data.replyPolicy : undefined) ?? ctx.policy.replyPolicy;
  const event = str(record(ctx.run.contextSnapshot.openwa).event);
  const policyNeedsReply =
    ctx.runClass === "other" && (replyPolicy === "ask_owner" || (replyPolicy === "owner_absent_only" && event !== "owner_absent"));
  const visible = await ctx.db
    .select({ principalId: chatDeliveries.principalId, principalRole: chatDeliveries.principalRole, normalizedEvent: chatDeliveries.normalizedEvent })
    .from(chatDeliveries)
    .where(and(visibleTriggerScope(ctx), eq(chatDeliveries.triggerClass, ctx.runClass)));
  const quoted = quotedMessageId ? visible.filter((trigger) => str(record(record(trigger.normalizedEvent).openwa).waMessageId) === quotedMessageId) : [];
  const pending = quoted.length ? quoted : visible;
  const needs: Array<{ principalId: string | null; category: OpenwaGrantCategory; reason: string }> = [];
  for (const trigger of pending) {
    if (trigger.principalRole === "owner") continue;
    if (trigger.principalRole === "outside_allowlist" && openwaOutsideAllowlistNeedsGrant(trigger.normalizedEvent, groupActive, ctx.policy, ownerAbsentExempt ? ctx.openwa?.event : null))
      needs.push({ principalId: trigger.principalId, category: "reply_outside_allowlist", reason: "The sender is outside the allowlist" });
    if (policyNeedsReply) needs.push({ principalId: trigger.principalId, category: "reply", reason: "The chat's reply policy is " + replyPolicy });
  }
  if (policyNeedsReply && pending.length === 0)
    needs.push({ principalId: ctx.openwa?.requesterPrincipalId ?? null, category: "reply", reason: "The chat's reply policy is " + replyPolicy });
  if (needs.length === 0) return [];
  const grantIds = ctx.openwa?.grantIds ?? [];
  const grants = grantIds.length
    ? ((await ctx.db.execute(sql`
        select category, requester_principal_id from chat_owner_grants
        where company_id = ${ctx.endpoint.companyId} and endpoint_id = ${ctx.endpoint.id}
          and origin_chat_key = ${ctx.origin.chatKey} and status = 'live' and expires_at > now()
          and id in (${sql.join(grantIds.map((id) => sql`${id}::uuid`), sql`, `)})
      `)) as unknown as Array<{ category: string; requester_principal_id: string | null }>)
    : [];
  return needs
    .filter((need) => !(need.principalId !== null && grants.some((grant) => grant.category === need.category && grant.requester_principal_id === need.principalId)))
    .map(({ category, reason }) => ({ category, reason }));
}

async function ownerPrincipal(ctx: ToolContext, digits: string): Promise<boolean> {
  const principals = await ctx.db
    .select({ id: chatExternalPrincipals.id })
    .from(chatExternalPrincipals)
    .where(
      and(
        eq(chatExternalPrincipals.companyId, ctx.endpoint.companyId),
        eq(chatExternalPrincipals.provider, "openwa"),
        eq(chatExternalPrincipals.providerAccountId, ctx.endpoint.providerAccountId ?? ""),
        eq(chatExternalPrincipals.externalId, digits.replace(/\D/g, "") + "@c.us"),
      ),
    )
    .limit(1);
  if (!principals[0]) return false;
  return (await openwaCurrentOwnerUserId(ctx.db, ctx.endpoint, principals[0].id)).ownerId !== null;
}

/** Refuses sends from an approval_reply run to the approval's origin chat; the approval_resolved run carries out the approved action. */
async function assertNotApprovalOrigin(ctx: ToolContext, target: Target): Promise<void> {
  if (ctx.openwa?.event !== "approval_reply" || !ctx.openwa.approvalRequestId) return;
  const [request] = await ctx.db
    .select({ originChatKey: chatOwnerApprovalRequests.originChatKey })
    .from(chatOwnerApprovalRequests)
    .where(
      and(
        eq(chatOwnerApprovalRequests.companyId, ctx.endpoint.companyId),
        eq(chatOwnerApprovalRequests.endpointId, ctx.endpoint.id),
        eq(chatOwnerApprovalRequests.id, ctx.openwa.approvalRequestId),
      ),
    )
    .limit(1);
  if (request && openwaChatKey(request.originChatKey) === target.chatKey)
    throw new OpenwaToolError(409, "approval_action_pending", "Resolve the approval with openwa_approval_resolve; the approved action is carried out in that chat by the approval_resolved run", {
      approvalRequestId: ctx.openwa.approvalRequestId,
    });
}

async function assertSendAllowed(ctx: ToolContext, target: Target, quote: string | null): Promise<void> {
  await assertNotApprovalOrigin(ctx, target);
  if (!target.isOrigin && !(ctx.completion && target.ownerReport)) {
    noteOpenwaRunAction(ctx.db, ctx.run, { seam: "openwa_send", category: "cross_chat_send" });
    return;
  }
  const failure = await replyRequirementFailure(ctx, quote);
  if (failure)
    throw new OpenwaToolError(403, "reply_denied", failure.reason + "; replying here needs owner approval", {
      category: failure.category,
      hint: "Ask an endpoint owner with openwa_request_approval, or stay silent.",
    });
}

async function attachmentIssueSendable(ctx: ToolContext, issueId: string): Promise<boolean> {
  if (issueId === ctx.binding.issueId || issueId === ctx.conversation.issueId) return true;
  const companyId = ctx.endpoint.companyId;
  const [issue] = await ctx.db
    .select({
      id: issues.id,
      companyId: issues.companyId,
      visibility: issues.visibility,
      privacyRootIssueId: issues.privacyRootIssueId,
      responsibleUserId: issues.responsibleUserId,
      createdByUserId: issues.createdByUserId,
      assigneeUserId: issues.assigneeUserId,
      assigneeAgentId: issues.assigneeAgentId,
      projectId: issues.projectId,
    })
    .from(issues)
    .where(and(eq(issues.companyId, companyId), eq(issues.id, issueId)))
    .limit(1);
  if (!issue || issue.visibility === "private") return false;
  if (await isOpenwaConversationTreeIssue(ctx.db, { companyId, rootIssueId: ctx.conversation.issueId, issueKey: issueId })) return true;
  const windowRoot = await openwaLiveWindowRoot(ctx.db, companyId, ctx.conversation.issueId);
  if (windowRoot !== null && (await isOpenwaConversationTreeIssue(ctx.db, { companyId, rootIssueId: windowRoot, issueKey: issueId }))) return true;
  if (ctx.senderClass !== "owner") return false;
  return canActorReadIssuePrivacy(ctx.db, { type: "agent", agentId: ctx.binding.agentId, companyId, onBehalfOfUserId: ctx.run.responsibleUserId }, issue);
}

async function attachmentBase64(ctx: ToolContext, attachmentId: string, storage: StorageService | undefined) {
  const [row] = await ctx.db
    .select({ asset: assets, issueId: issueAttachments.issueId })
    .from(issueAttachments)
    .innerJoin(assets, and(eq(assets.id, issueAttachments.assetId), eq(assets.companyId, ctx.endpoint.companyId)))
    .where(and(eq(issueAttachments.id, attachmentId), eq(issueAttachments.companyId, ctx.endpoint.companyId)))
    .limit(1);
  if (!row || row.asset.byteSize > getMaxAttachmentBytes() || !(await attachmentIssueSendable(ctx, row.issueId)))
    throw new OpenwaToolError(422, "attachment_unavailable", "Media must be an attachment of this chat's task tree or of a live autonomy window's tree (in an owner's run: of any non-private task the agent may read), within the attachment size limit");
  const stored = await (storage ?? getStorageService()).getObject(ctx.endpoint.companyId, row.asset.objectKey);
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stored.stream) {
      const buffer = Buffer.from(chunk as Uint8Array);
      total += buffer.length;
      if (total > getMaxAttachmentBytes()) throw new OpenwaToolError(422, "attachment_unavailable", "Attachment exceeds the size limit");
      chunks.push(buffer);
    }
  } finally {
    stored.stream.destroy();
  }
  const data = Buffer.concat(chunks);
  if (createHash("sha256").update(data).digest("hex") !== row.asset.sha256)
    throw new OpenwaToolError(422, "attachment_unavailable", "Attachment changed before sending");
  const identity = resolveAttachmentIdentity({
    contentType: row.asset.contentType,
    filename: row.asset.originalFilename,
    body: data,
  });
  return {
    base64: data.toString("base64"),
    mimetype: identity.contentType,
    filename: identity.filename || "attachment",
  };
}

/** Gateway media kind for an attachment: the requested kind when the file's MIME family fits it, otherwise a document. */
export function openwaGatewayMediaKind(kind: OpenwaSendKind, mimetype: string): "image" | "video" | "audio" | "document" | "sticker" {
  const essence = normalizeContentType(mimetype);
  const family = essence.slice(0, essence.indexOf("/"));
  if ((kind === "image" || kind === "sticker") && family === "image" && essence !== SVG_CONTENT_TYPE) return kind;
  if (kind === "video" && family === "video") return "video";
  if ((kind === "audio" || kind === "voice") && family === "audio") return "audio";
  return "document";
}

export function prefixFor(ctx: ToolContext): string | null {
  return ctx.policy.numberMode === "owner_number" && ctx.policy.ownerNumberPrefix.enabled ? ctx.policy.ownerNumberPrefix.text : null;
}

function messageText(text: string): string {
  if (!text.trim()) throw new OpenwaToolError(422, "gateway_error", "The message text is empty");
  return text;
}

export function messageIdOf(result: unknown): OpenwaSendResult {
  const data = record(result);
  return { messageId: String(data.messageId ?? ""), timestamp: Number(data.timestamp ?? 0) };
}

function attachmentSuffix(mimetype: string): string {
  const extension = attachmentExtensionForContentType(mimetype);
  return extension ? "." + extension : "";
}

async function planSends(ctx: ToolContext, args: Args, target: Target, quote: string | null): Promise<{ sends: OpenwaPlannedSend[]; text: string | null; kind: OpenwaSendKind }> {
  const handle = await ctx.runtime();
  const gateway = handle.gateway;
  const kind = (args.kind as OpenwaSendKind | undefined) ?? "text";
  const mentions = mentionTargets(ctx, args.mentions);
  const mentionIds = mentions.map((mention) => mention.jid);
  const withQuote = (index: number) => (index === 0 && quote ? { quotedMessageId: quote } : {});
  const withMentions = (index: number) => (index === 0 && mentionIds.length ? { mentions: mentionIds } : {});
  const chatId = target.chatId;
  if (kind === "text") {
    const markdown = openwaMentionText(messageText(String(args.text)), mentions);
    const formatted = formatOpenwaPublication({ markdown, prefix: prefixFor(ctx) });
    if (formatted.kind === "text") {
      return {
        kind,
        text: formatted.parts.join("\n\n"),
        sends: formatted.parts.map((part, index) => ({
          key: "part:" + index,
          body: part,
          send: () => gateway.sendText({ chatId, text: part, ...withQuote(index), ...withMentions(index) }),
        })),
      };
    }
    const encoded = Buffer.from(formatted.document.content, "utf8").toString("base64");
    return {
      kind,
      text: formatted.caption,
      sends: [
        {
          key: "document",
          body: formatted.caption,
          send: () =>
            gateway.sendMedia({
              kind: "document",
              chatId,
              base64: encoded,
              filename: formatted.document.filename,
              mimetype: formatted.document.mimetype,
              caption: formatted.caption,
              ...withQuote(0),
              ...withMentions(0),
            }),
        },
      ],
    };
  }
  if (kind === "location") {
    const location = record(args.location);
    return {
      kind,
      text: null,
      sends: [
        {
          key: "location",
          body: "",
          send: async () =>
            messageIdOf(
              record(
                await gateway.call("MessageController_sendLocation", {
                  chatId,
                  latitude: location.lat,
                  longitude: location.lng,
                  ...(location.name ? { description: location.name } : {}),
                  ...(location.address ? { address: location.address } : {}),
                  ...withQuote(0),
                }),
              ).data,
            ),
        },
      ],
    };
  }
  if (kind === "contact") {
    const contact = record(args.contact);
    return {
      kind,
      text: null,
      sends: [
        {
          key: "contact",
          body: "",
          send: async () =>
            messageIdOf(
              record(
                await gateway.call("MessageController_sendContact", {
                  chatId,
                  contactName: String(contact.name),
                  contactNumber: String(contact.number).replace(/^\+/, ""),
                  ...withQuote(0),
                }),
              ).data,
            ),
        },
      ],
    };
  }
  if (kind === "poll") {
    const poll = record(args.poll);
    return {
      kind,
      text: String(poll.question),
      sends: [
        {
          key: "poll",
          body: String(poll.question),
          send: async () =>
            messageIdOf(
              record(
                await gateway.call("MessageController_sendPoll", {
                  chatId,
                  name: String(poll.question),
                  options: poll.options,
                  ...(poll.multi ? { allowMultipleAnswers: true } : {}),
                  ...withQuote(0),
                }),
              ).data,
            ),
        },
      ],
    };
  }
  const media = await attachmentBase64(ctx, String(args.attachmentId), handle.storage);
  const override = typeof args.filename === "string" ? args.filename.replaceAll("\\", "/").split("/").pop()?.trim() : null;
  const identity = override
    ? resolveAttachmentIdentity({
        contentType: media.mimetype,
        filename: override.includes(".") ? override : override + attachmentSuffix(media.mimetype),
        body: Buffer.from(media.base64, "base64"),
      })
    : { contentType: media.mimetype, filename: media.filename };
  const named = { base64: media.base64, mimetype: identity.contentType, filename: identity.filename };
  const gatewayKind = openwaGatewayMediaKind(kind, named.mimetype);
  const sentKind: OpenwaSendKind = gatewayKind === "document" ? "document" : kind;
  const prefix = prefixFor(ctx);
  const captionSource = args.text ? markdownToWhatsapp(openwaMentionText(messageText(String(args.text)), mentions)) : mentions.length ? mentions.map((mention) => mention.token).join(" ") : "";
  const caption = captionSource ? (prefix ? prefix + "\n" + captionSource : captionSource) : "";
  if ([...caption].length > OPENWA_DOCUMENT_CAPTION_LIMIT)
    throw new OpenwaToolError(422, "caption_too_long", "Media captions are limited to " + OPENWA_DOCUMENT_CAPTION_LIMIT + " characters; send the text separately");
  return {
    kind: sentKind,
    text: caption || null,
    sends: [
      {
        key: "media",
        body: caption,
        send: () =>
          gateway.sendMedia({
            kind: gatewayKind,
            chatId,
            base64: named.base64,
            mimetype: named.mimetype,
            filename: named.filename,
            ...(caption && sentKind !== "sticker" ? { caption } : {}),
            ...(sentKind === "voice" ? { ptt: true } : {}),
            ...withQuote(0),
            ...withMentions(0),
          }),
      },
    ],
  };
}

async function ownerReportTarget(ctx: ToolContext, target: Target): Promise<Target> {
  const owed = ctx.completion
    ? target.isOrigin && (await openwaCompletionOwedToOwner(ctx.db, { companyId: ctx.endpoint.companyId, runId: ctx.run.id, issueId: ctx.binding.issueId }))
    : !target.isOrigin && !target.isGroup && target.number !== null && (await ownerPrincipal(ctx, target.number));
  if (!owed) return target;
  const route = await openwaOwnerFacingChat(ctx.db, ctx.endpoint, ctx.origin.chatKey, {
    source: ctx.completion ? "task_completion" : "send",
    runId: ctx.run.id,
    conversationId: ctx.conversation.id,
  });
  if (!route || (route.chatKey === ctx.origin.chatKey && target.isOrigin)) return target;
  if (route.chatKey === ctx.origin.chatKey) return { ...ctx.origin, ownerReport: true };
  return { chatId: route.chatId, chatKey: route.chatKey, isGroup: true, isOrigin: false, number: null, ownerReport: true };
}

async function precheckNumber(ctx: ToolContext, target: Target): Promise<Target> {
  if (target.isOrigin || target.isGroup || !target.number) return target;
  const [known] = await ctx.db
    .select({ id: chatOutboundMessages.id })
    .from(chatOutboundMessages)
    .where(
      and(
        eq(chatOutboundMessages.companyId, ctx.endpoint.companyId),
        eq(chatOutboundMessages.endpointId, ctx.endpoint.id),
        eq(chatOutboundMessages.chatKey, target.chatKey),
        eq(chatOutboundMessages.state, "sent"),
      ),
    )
    .limit(1);
  if (known) return target;
  const check = await gatewayCall(ctx, (gateway) => gateway.checkNumber(target.number!));
  if (!check.exists) throw new OpenwaToolError(422, "number_not_on_whatsapp", "The number " + maskOpenwaPhoneNumber(target.number) + " is not on WhatsApp");
  const chatId = check.whatsappId && CHAT_ID.test(check.whatsappId) ? check.whatsappId : target.chatId;
  return { ...target, chatId, chatKey: openwaChatKey(chatId), isOrigin: openwaChatKey(chatId) === ctx.origin.chatKey };
}

export async function consumeReplyGrants(ctx: ToolContext): Promise<void> {
  const grantIds = ctx.openwa?.grantIds ?? [];
  if (ctx.senderClass === "owner" || !grantIds.length) return;
  await ctx.db.transaction(async (tx) => {
    const consumed = (await tx.execute(sql`
      update chat_owner_grants set status = 'consumed', consumed_at = now(), consumed_by_run_id = ${ctx.run.id}, updated_at = now()
      where company_id = ${ctx.endpoint.companyId} and endpoint_id = ${ctx.endpoint.id} and origin_chat_key = ${ctx.origin.chatKey}
        and scope = 'one_action' and status = 'live' and category in ('reply', 'reply_outside_allowlist')
        and id in (${sql.join(grantIds.map((id) => sql`${id}::uuid`), sql`, `)})
      returning id, category
    `)) as unknown as Array<{ id: string; category: string }>;
    for (const grant of consumed)
      await logOpenwaActivity(tx, {
        companyId: ctx.endpoint.companyId,
        endpointId: ctx.endpoint.id,
        action: "openwa.grant_consumed",
        agentId: ctx.binding.agentId,
        runId: ctx.run.id,
        details: { grantId: grant.id, category: grant.category, scope: "one_action" },
      });
  });
}

async function openwaSend(ctx: ToolContext, args: Args): Promise<Record<string, unknown>> {
  let target = resolveTarget(ctx, args.chat);
  ctx.audit.chatKey = target.chatKey;
  const scope: OpenwaWriteScope = {
    companyId: ctx.endpoint.companyId,
    endpointId: ctx.endpoint.id,
    conversationId: ctx.conversation.id,
    issueId: ctx.binding.issueId,
    runId: ctx.binding.runId,
    tool: "openwa_send",
    idempotencyKey: String(args.idempotencyKey),
  };
  const hash = openwaToolArgsHash("openwa_send", args);
  const action = await createOpenwaWrite(ctx.db, scope, hash, { chatKey: target.chatKey });
  ctx.audit.actionId = action.id;
  if (!openwaWriteHashMatches(action, hash))
    throw new OpenwaToolError(409, "idempotency_conflict", "This idempotencyKey already belongs to a different OpenWA operation", { actionId: action.id });
  const replay = openwaWriteReplay(action);
  if (replay) return replay;
  if (ctx.completion) {
    if (!target.isOrigin)
      throw new OpenwaToolError(403, "completion_report_origin_only", "A task_completion run reports only to the origin chat; omit `chat`");
    const claim = await claimOpenwaCompletionReport(ctx.db, { companyId: ctx.endpoint.companyId, runId: ctx.run.id, actionId: action.id });
    if (claim === "reported")
      throw new OpenwaToolError(409, "completion_already_reported", "These task outcomes were already reported in this chat; end the run without sending anything else");
    if (claim === "silenced")
      throw new OpenwaToolError(409, "completion_silenced", "This run already chose silence for these task outcomes; end the run without sending anything");
  }
  const releaseReport = async (delivered: boolean) => {
    if (ctx.completion) await settleOpenwaCompletionReport(ctx.db, { companyId: ctx.endpoint.companyId, actionId: action.id, delivered });
  };
  try {
    target = await precheckNumber(ctx, await ownerReportTarget(ctx, target));
  } catch (error) {
    await releaseReport(false);
    throw error;
  }
  ctx.audit.chatKey = target.chatKey;
  const quote = ctx.completion || target.ownerReport ? null : await resolveQuote(ctx, target, args.quoteMessageId);
  await assertSendAllowed(ctx, target, quote);
  let planned: Awaited<ReturnType<typeof planSends>>;
  try {
    planned = await planSends(ctx, args, target, quote);
  } catch (error) {
    await releaseReport(false);
    throw error;
  }
  const { gateway, registry } = await ctx.runtime();
  let outcome = await runOpenwaWrite(ctx.db, { action, registry, gateway, chatId: target.chatId, runId: ctx.run.id, sends: planned.sends });
  let quoteDropped = false;
  if (outcome.state === "failed" && outcome.delivered === 0 && quote && (await quotesVisibleTrigger(ctx, quote))) {
    const mapped = toolErrorFromGateway(outcome.error, true);
    if (mapped instanceof OpenwaToolError && mapped.code === "quote_unresolvable") {
      planned = await planSends(ctx, args, target, null);
      quoteDropped = true;
      outcome = await runOpenwaWrite(ctx.db, { action, registry, gateway, chatId: target.chatId, runId: ctx.run.id, sends: planned.sends });
    }
  }
  if (outcome.state === "failed") {
    if (outcome.delivered === 0) await releaseReport(false);
    else await releaseReport(true);
    const mapped = toolErrorFromGateway(outcome.error, Boolean(quote) && !quoteDropped);
    if (mapped instanceof HttpError) mapped.details = { ...record(mapped.details), actionId: action.id, state: "failed" };
    throw mapped;
  }
  if (outcome.state !== "delivered")
    return {
      actionId: action.id,
      state: outcome.state,
      instruction: "The outcome is not confirmed yet. Do not send again with a new key; retry later with the same idempotencyKey to reconcile.",
    };
  await releaseReport(true);
  if (target.isOrigin && !ctx.completion)
    await recordOpenwaRunOutcome(ctx.db, {
      companyId: ctx.endpoint.companyId,
      endpointId: ctx.endpoint.id,
      conversationId: ctx.conversation.id,
      runId: ctx.run.id,
      outcome: "replied",
    });
  const answeredTriggerIds =
    target.isOrigin && ctx.runClass && !ctx.completion
      ? await markTriggersAnswered(ctx.db, {
          companyId: ctx.endpoint.companyId,
          endpointId: ctx.endpoint.id,
          conversationId: ctx.conversation.id,
          chatKey: target.chatKey,
          quotedMessageId: quote,
          runClass: ctx.runClass,
          visibleBefore: ctx.run.visibleBefore,
          deliveryIds: ctx.openwa?.deliveryIds ?? [],
        })
      : [];
  if (target.isOrigin) await consumeReplyGrants(ctx);
  const mentioned = mentionTargets(ctx, args.mentions);
  const mentions = mentioned.length
    ? await mentionReceipt(ctx, target, mentioned, quoteDropped ? null : quote, target.isGroup ? openwaGroupParticipants(ctx.endpoint.id, gateway, target.chatKey) : null)
    : null;
  const warnings = mentions ? mentionWarnings(mentions) : [];
  const receipt = {
    messageIds: outcome.messageIds,
    chatRef: chatRef(ctx, target.chatId),
    ...(mentions ? { mentions } : {}),
    ...(warnings.length ? { warnings } : {}),
    answeredTriggerIds,
    ...(target.ownerReport ? { ownerReportChat: true } : {}),
    ...(quote && !quoteDropped ? { quotedMessageId: quote } : {}),
    ...(quoteDropped ? { quoteDropped: true } : {}),
  };
  await finishOpenwaWrite(ctx.db, action, receipt);
  await auditSafely(ctx, {
    kind: "message_sent",
    metadata: { source: "tool", actionId: action.id, kind: planned.kind, messageIds: outcome.messageIds, quotedMessageId: quoteDropped ? null : quote, ...(quoteDropped ? { quoteDropped: true } : {}) },
    content: planned.text === null ? null : { text: planned.text },
  });
  if (!target.isOrigin)
    await recordOpenwaCrossChatSendSafely(
      ctx.db,
      {
        companyId: ctx.endpoint.companyId,
        endpointId: ctx.endpoint.id,
        originIssueId: ctx.binding.issueId,
        targetThreadIds: [chatRef(ctx, target.chatId), chatRef(ctx, target.chatKey)],
        kind: planned.kind,
        text: planned.text,
        filename: typeof args.filename === "string" ? args.filename : null,
        quotedMessageId: quoteDropped ? null : quote,
        mentions: (mentions ?? []).map((mention) => ({ token: mention.token, name: mention.name })),
        messageIds: outcome.messageIds,
        sentAt: new Date(),
      },
      ctx.run.id,
    );
  return { actionId: action.id, state: "delivered", ...receipt };
}

function senderView(
  ctx: Pick<ToolContext, "sessionId">,
  jid: string | null | undefined,
  name: unknown,
  phone?: unknown,
  ownerKeys?: ReadonlySet<string>,
) {
  const id = str(jid);
  const digits = phoneDigits(id) ?? (typeof phone === "string" && /^\d{5,}$/.test(phone) ? phone : null);
  const owner = ownerKeys !== undefined && ((id !== null && ownerKeys.has(openwaChatKey(id))) || (digits !== null && ownerKeys.has(digits)));
  return {
    ref: id && /@(c\.us|lid|s\.whatsapp\.net)$/i.test(id) ? chatRef(ctx, openwaChatKey(id)) : null,
    phone: digits ? maskOpenwaPhoneNumber(digits) : null,
    name: displayName(name),
    ...(ownerKeys ? { role: owner ? ("owner" as const) : ("non_owner" as const) } : {}),
  };
}

/** Chat keys and digits of the endpoint's current owners, for the server-derived sender role in read results. */
async function ownerSenderKeys(ctx: ToolContext): Promise<ReadonlySet<string>> {
  const owners = await openwaCurrentOwners(ctx.db, ctx.endpoint);
  return new Set(owners.flatMap((owner) => [...owner.jids.map((jid) => openwaChatKey(jid)), ...(owner.digits ? [owner.digits] : [])]));
}

function textView(value: unknown, maxChars: number) {
  const text = typeof value === "string" ? value : "";
  const clipped = clip(text, maxChars);
  return clipped.truncated ? { text: clipped.text, textTruncated: true, textChars: [...text].length } : { text: clipped.text };
}

function mentionView(value: unknown): string[] {
  return Array.isArray(value)
    ? value
        .map(openwaWidString)
        .filter((entry): entry is string => entry !== null)
        .map((jid) => (phoneDigits(jid) ? maskOpenwaPhoneNumber(phoneDigits(jid)!) : maskOpenwaDigits(jid)))
    : [];
}

function locationView(value: unknown) {
  const location = record(value);
  const lat = Number(location.latitude ?? location.lat);
  const lng = Number(location.longitude ?? location.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const name = str(location.description) ?? str(location.name);
  return name ? { lat, lng, name } : { lat, lng };
}

function quotedView(value: unknown, maxChars: number) {
  const quoted = record(value);
  const id = str(quoted.id) ?? str(quoted.waMessageId);
  if (!id) return null;
  return { id, ...textView(quoted.body, maxChars) };
}

function storedView(ctx: ToolContext, message: OpenwaStoredMessage, ownerKeys: ReadonlySet<string>, chars: MessageChars) {
  const metadata = record(message.metadata);
  const fromMe = message.direction === "outgoing";
  return {
    id: message.waMessageId ?? "row:" + message.id,
    fromMe,
    sender: fromMe ? null : senderView(ctx, message.author ?? message.from, message.chatName, undefined, ownerKeys),
    type: message.type,
    timestamp: message.timestamp ?? Math.floor(Date.parse(message.createdAt) / 1000),
    ...textView(message.body, chars.text),
    quoted: quotedView(metadata.quotedMessage ?? metadata.quoted, chars.quote),
    mentions: mentionView(metadata.mentionedIds),
    media: message.mediaMimetype ? { mime: message.mediaMimetype } : null,
    location: locationView(metadata.location),
  };
}

export function liveView(
  ctx: Pick<ToolContext, "sessionId">,
  message: OpenwaHistoryMessage,
  ownerKeys?: ReadonlySet<string>,
  chars: MessageChars = { text: READ_TEXT_DEFAULT_CHARS, quote: QUOTE_DEFAULT_CHARS },
) {
  const media = record(message.media);
  const contact = record(message.contact);
  return {
    id: message.id,
    fromMe: message.fromMe,
    sender: message.fromMe
      ? null
      : senderView(ctx, message.author ?? message.from, contact.name ?? contact.pushName, message.senderPhone, ownerKeys),
    type: message.type,
    timestamp: message.timestamp,
    ...textView(message.body, chars.text),
    quoted: quotedView(message.quotedMessage, chars.quote),
    mentions: mentionView(message.mentionedIds),
    media: str(media.mimetype)
      ? { mime: str(media.mimetype), ...(str(media.filename) ? { filename: str(media.filename) } : {}), ...(typeof media.sizeBytes === "number" ? { size: media.sizeBytes } : {}) }
      : null,
    location: locationView(message.location),
  };
}

export function byteBudget(envelope: Record<string, unknown>, maxBytes = OPENWA_TOOL_RESULT_DEFAULT_BYTES): (item: unknown, taken: number) => boolean {
  const budget = maxBytes - bytes(envelope) - RESULT_ENVELOPE_BYTES;
  let used = 0;
  return (item, taken) => {
    const size = bytes(item) + 1;
    if (used + size > budget && taken > 0) return false;
    used += size;
    return true;
  };
}

export function fitPage<T>(envelope: Record<string, unknown>, items: T[], maxBytes = OPENWA_TOOL_RESULT_DEFAULT_BYTES): { page: T[]; truncated: boolean } {
  const fits = byteBudget(envelope, maxBytes);
  const page: T[] = [];
  for (const item of items) {
    if (!fits(item, page.length)) return { page, truncated: true };
    page.push(item);
  }
  return { page, truncated: false };
}

async function openwaReadChat(ctx: ToolContext, args: Args): Promise<Record<string, unknown>> {
  const target = resolveTarget(ctx, args.chat);
  ctx.audit.chatKey = target.chatKey;
  await assertReadable(ctx, target);
  const cursor = str(args.cursor);
  const source = args.source === "live" || (args.source === undefined && cursor?.startsWith("l:")) ? "live" : "stored";
  const deep = args.deep === true;
  const limit = countArg(args.limit, 50);
  const chars = messageChars(args);
  const maxBytes = resultBytes(args);
  const ref = chatRef(ctx, target.chatId);
  const ownerKeys = await ownerSenderKeys(ctx);
  if (source === "stored") {
    if (cursor && !cursor.startsWith("s:")) throw new OpenwaToolError(400, "invalid_cursor", "The cursor belongs to the live source");
    let after = cursor ? cursor.slice(2) : null;
    const envelope = { chatRef: ref, source };
    const fits = byteBudget(envelope, maxBytes);
    const messages: ReturnType<typeof storedView>[] = [];
    let lastRow: string | null = null;
    let truncated = false;
    let exhausted = false;
    while (messages.length < limit && !truncated && !exhausted) {
      const want = Math.min(limit - messages.length, STORED_PAGE_LIMIT);
      const page = await gatewayCall(ctx, (gateway) => gateway.listStoredMessages({ chatId: target.chatId, limit: want, after, inlineMedia: false }));
      for (const message of page.messages) {
        const view = storedView(ctx, message, ownerKeys, chars);
        if (!fits(view, messages.length)) {
          truncated = true;
          break;
        }
        messages.push(view);
        lastRow = message.id;
      }
      exhausted = page.messages.length < want;
      after = page.messages.at(-1)?.id ?? after;
    }
    const more = truncated || !exhausted;
    return { ...envelope, messages, nextCursor: more && lastRow ? "s:" + lastRow : null, ...(truncated ? { truncated: true } : {}) };
  }
  if (cursor && !cursor.startsWith("l:")) throw new OpenwaToolError(400, "invalid_cursor", "The cursor belongs to the stored source");
  const offset = cursor ? Number(cursor.slice(2)) : 0;
  if (!Number.isInteger(offset) || offset < 0 || offset >= DEEP_LIMIT) throw new OpenwaToolError(400, "invalid_cursor", "The cursor is malformed");
  const want = Math.min(offset + limit, deep || offset + limit > LIVE_LIMIT ? DEEP_LIMIT : LIVE_LIMIT);
  const history = await gatewayCall(ctx, (gateway) =>
    gateway.chatHistory({ chatId: target.chatId, limit: want, deep: deep || want > LIVE_LIMIT, includeMedia: false }),
  );
  const ordered = [...history].sort((a, b) => b.timestamp - a.timestamp).slice(offset, offset + limit);
  const envelope = { chatRef: ref, source };
  const fitted = fitPage(envelope, ordered.map((message) => liveView(ctx, message, ownerKeys, chars)), maxBytes);
  const consumed = offset + fitted.page.length;
  const more = fitted.truncated || (history.length >= want && consumed < DEEP_LIMIT);
  return {
    ...envelope,
    messages: fitted.page,
    nextCursor: more ? "l:" + consumed : null,
    ...(fitted.truncated ? { truncated: true } : {}),
    ...liveCeiling(history.length, want, consumed),
  };
}

export function liveCeiling(fetched: number, want: number, consumed: number): { historyCeiling?: number } {
  return fetched >= want && consumed >= DEEP_LIMIT ? { historyCeiling: DEEP_LIMIT } : {};
}

function mediaView(item: OpenwaIngestedMedia, localPaths: ReadonlyMap<string, string>, maxChars: number) {
  const transcript = item.transcript ? clip(item.transcript, maxChars) : null;
  const localPath = item.attachmentId ? localPaths.get(item.attachmentId) : undefined;
  return {
    kind: item.kind,
    status: item.status,
    ...(item.reason ? { reason: item.reason } : {}),
    ...(item.limitBytes ? { limitBytes: item.limitBytes } : {}),
    attachmentId: item.attachmentId,
    ...(localPath ? { localPath } : item.attachmentId ? { contentPath: "/api/attachments/" + item.attachmentId + "/content" } : {}),
    mime: item.mime,
    size: item.size,
    ...(item.filename ? { filename: item.filename } : {}),
    ...(item.transcriptStatus ? { transcriptStatus: item.transcriptStatus } : {}),
    ...(transcript ? { transcript: transcript.text, ...(transcript.truncated || item.transcriptTruncated ? { transcriptTruncated: true } : {}) } : {}),
    ...(item.transcriptAttachmentId ? { transcriptAttachmentId: item.transcriptAttachmentId } : {}),
    ...(item.location ? { location: { lat: item.location.lat, lng: item.location.lng, name: item.location.name } } : {}),
    ...(item.contact ? { contact: { name: item.contact.name, phones: item.contact.numbers.map((entry) => maskOpenwaPhoneNumber(entry)) } } : {}),
  };
}

async function refuseLinkedChatRef(ctx: ToolContext, ref: unknown): Promise<void> {
  const match = CHAT_REF.exec(str(ref) ?? "");
  if (!match || match[1] === ctx.sessionId) return;
  const [linked] = await ctx.db
    .select({ id: chatOpenwaLinkedSessions.id })
    .from(chatOpenwaLinkedSessions)
    .where(
      and(
        eq(chatOpenwaLinkedSessions.companyId, ctx.endpoint.companyId),
        eq(chatOpenwaLinkedSessions.endpointId, ctx.endpoint.id),
        eq(chatOpenwaLinkedSessions.sessionId, match[1]!),
      ),
    )
    .limit(1);
  if (linked) throw new OpenwaToolError(400, "invalid_target", "This chat is on a linked number; use openwa_linked_get_media with its linkedRef");
}

export async function openwaMediaResult(
  ctx: ToolContext,
  handle: OpenwaToolRuntimeHandle,
  envelope: Record<string, unknown>,
  items: OpenwaIngestedMedia[],
  args: Args = {},
): Promise<Record<string, unknown>> {
  const localPaths = await openwaAttachmentLocalPaths(
    ctx.db,
    handle.storage ?? getStorageService(),
    ctx.endpoint.companyId,
    items.flatMap((item) => (item.status === "stored" && item.attachmentId ? [item.attachmentId] : [])),
  );
  const maxChars = textChars(args, TRANSCRIPT_DEFAULT_CHARS);
  const fitted = fitMedia(envelope, items.map((item) => mediaView(item, localPaths, maxChars)), resultBytes(args));
  return { ...envelope, media: fitted.media, ...(fitted.omitted ? { truncated: true, omittedMedia: fitted.omitted } : {}) };
}

async function openwaGetMedia(ctx: ToolContext, args: Args): Promise<Record<string, unknown>> {
  await refuseLinkedChatRef(ctx, args.chat);
  const target = resolveTarget(ctx, args.chat);
  ctx.audit.chatKey = target.chatKey;
  await assertReadable(ctx, target);
  const messageId = await resolveQuote(ctx, target, args.messageId).catch((error) => {
    if (error instanceof OpenwaToolError && error.code === "quote_unresolvable")
      throw new OpenwaToolError(404, "not_found", "The message is not in this chat");
    throw error;
  });
  const handle = await ctx.runtime();
  if (!handle.media) throw new OpenwaToolError(503, "gateway_unavailable", "OpenWA media handling is not available in this process");
  const items = await handle.media.fetchOpenwaMessageMedia({
    endpoint: ctx.endpoint,
    client: handle.gateway,
    issueId: ctx.binding.issueId,
    chatId: target.chatId,
    messageId: messageId!,
  });
  return openwaMediaResult(ctx, handle, { chatRef: chatRef(ctx, target.chatId), messageId }, items, args);
}

function fitMedia(
  envelope: Record<string, unknown>,
  views: Array<ReturnType<typeof mediaView>>,
  maxBytes: number,
): { media: Array<ReturnType<typeof mediaView>>; omitted: number } {
  const budget = maxBytes - bytes(envelope) - RESULT_ENVELOPE_BYTES;
  let used = 0;
  const media: Array<ReturnType<typeof mediaView>> = [];
  for (const [index, view] of views.entries()) {
    const room = Math.floor((budget - used) / (views.length - index)) - 1;
    let fitted = view;
    if (bytes(fitted) > room && typeof fitted.transcript === "string") {
      const chars = [...fitted.transcript];
      do {
        const over = bytes({ ...fitted, transcript: chars.join("") + "…", transcriptTruncated: true }) - room;
        if (over <= 0) break;
        chars.length = Math.max(0, chars.length - Math.max(1, Math.ceil(over / 4)));
      } while (chars.length > 0);
      fitted = { ...fitted, transcript: chars.join("") + "…", transcriptTruncated: true };
    }
    if (bytes(fitted) > room) return { media, omitted: views.length - index };
    used += bytes(fitted) + 1;
    media.push(fitted);
  }
  return { media, omitted: 0 };
}

function matches(query: string, ...values: unknown[]): boolean {
  const needle = query.toLowerCase();
  const digits = query.replace(/\D/g, "");
  return values.some((value) => {
    if (typeof value !== "string" || !value) return false;
    if (value.toLowerCase().includes(needle)) return true;
    return digits.length >= 4 && value.replace(/\D/g, "").includes(digits);
  });
}

async function openwaFind(ctx: ToolContext, args: Args): Promise<Record<string, unknown>> {
  if (typeof args.phone === "string") {
    const digits = args.phone.replace(/^\+/, "");
    const check = await gatewayCall(ctx, (gateway) => gateway.checkNumber(digits));
    const chatId = check.whatsappId && CHAT_ID.test(check.whatsappId) ? check.whatsappId : digits + "@c.us";
    return { phone: maskOpenwaPhoneNumber(digits), exists: check.exists, chatRef: check.exists ? chatRef(ctx, openwaChatKey(chatId)) : null };
  }
  if (typeof args.lid === "string") {
    const lid = args.lid;
    const resolved = await gatewayCall(ctx, (gateway) => gateway.contactPhone(lid));
    const owner = resolved.phone ? await ownerPrincipal(ctx, resolved.phone) : false;
    return {
      lid: chatRef(ctx, lid),
      phone: resolved.phone ? maskOpenwaPhoneNumber(resolved.phone) : null,
      chatRef: resolved.phone ? chatRef(ctx, resolved.phone + "@c.us") : null,
      ...(owner ? { role: "owner" } : {}),
    };
  }
  const query = String(args.query);
  const cursor = str(args.cursor);
  const offset = cursor ? Number(cursor.slice(2)) : 0;
  if (cursor && (!cursor.startsWith("f:") || !Number.isInteger(offset) || offset <= 0))
    throw new OpenwaToolError(400, "invalid_cursor", "The cursor is malformed");
  const limit = countArg(args.limit, FIND_DEFAULT_LIMIT);
  const [contactsResult, chatsResult] = await gatewayCall(ctx, (gateway) =>
    Promise.all([
      gateway.call("ContactController_findAll", { limit: GATEWAY_LIST_LIMIT }),
      gateway.call("SessionController_getChats", { limit: GATEWAY_LIST_LIMIT }),
    ]),
  );
  const list = (result: unknown) => {
    const data = record(result).data;
    return Array.isArray(data) ? data.map(record) : [];
  };
  const enabled = ctx.policy.numberMode === "owner_number" ? await enabledChatKeys(ctx) : null;
  const chats = list(chatsResult)
    .filter((chat) => typeof chat.id === "string" && CHAT_ID.test(chat.id))
    .filter((chat) => !enabled || enabled.has(openwaChatKey(String(chat.id))))
    .filter((chat) => matches(query, chat.name, chat.id))
    .map((chat) => ({ chatRef: chatRef(ctx, openwaChatKey(String(chat.id))), name: displayName(chat.name), kind: String(chat.id).endsWith("@g.us") ? "group" : "dm" }));
  const contacts = list(contactsResult)
    .filter((contact) => typeof contact.id === "string" && CHAT_ID.test(contact.id))
    .filter((contact) => matches(query, contact.name, contact.pushName, contact.number))
    .map((contact) => {
      const digits = str(contact.number) ?? phoneDigits(String(contact.id));
      return {
        chatRef: chatRef(ctx, openwaChatKey(String(contact.id))),
        name: displayName(contact.name ?? contact.pushName),
        phone: digits ? maskOpenwaPhoneNumber(digits) : null,
      };
    });
  const matched = [...chats.map((chat) => ({ chat })), ...contacts.map((contact) => ({ contact }))];
  const pageItems = matched.slice(offset, offset + limit);
  const fitted = fitPage({ query, nextCursor: "f:" + matched.length, total: matched.length }, pageItems, resultBytes(args));
  const next = offset + fitted.page.length;
  const gatewayCapped = list(contactsResult).length >= GATEWAY_LIST_LIMIT || list(chatsResult).length >= GATEWAY_LIST_LIMIT;
  return {
    query,
    chats: fitted.page.flatMap((entry) => ("chat" in entry ? [entry.chat] : [])),
    contacts: fitted.page.flatMap((entry) => ("contact" in entry ? [entry.contact] : [])),
    total: matched.length,
    nextCursor: next < matched.length ? "f:" + next : null,
    ...(fitted.truncated ? { truncated: true } : {}),
    ...(gatewayCapped ? { gatewayListLimit: GATEWAY_LIST_LIMIT } : {}),
  };
}

async function openwaStaySilent(ctx: ToolContext, args: Args): Promise<Record<string, unknown>> {
  const runClass = requireConversationRun(ctx);
  const listed = Array.isArray(args.triggerIds) ? (args.triggerIds as string[]) : null;
  const rows = listed?.length === 0 ? [] : await ctx.db
    .update(chatDeliveries)
    .set({ answerState: "silenced", updatedAt: new Date() })
    .where(
      listed
        ? and(
            eq(chatDeliveries.companyId, ctx.endpoint.companyId),
            eq(chatDeliveries.endpointId, ctx.endpoint.id),
            eq(chatDeliveries.conversationId, ctx.conversation.id),
            eq(chatDeliveries.answerState, "pending"),
            inArray(chatDeliveries.id, listed),
          )
        : and(visibleTriggerScope(ctx), eq(chatDeliveries.triggerClass, runClass)),
    )
    .returning({ id: chatDeliveries.id });
  const completionSilenced = ctx.completion
    ? await silenceOpenwaCompletionReport(ctx.db, { companyId: ctx.endpoint.companyId, runId: ctx.run.id, issueId: ctx.binding.issueId })
    : 0;
  await recordOpenwaRunOutcome(ctx.db, {
    companyId: ctx.endpoint.companyId,
    endpointId: ctx.endpoint.id,
    conversationId: ctx.conversation.id,
    runId: ctx.run.id,
    outcome: "silenced",
  });
  const silenced = rows.map((row) => row.id);
  const skipped = listed ? listed.filter((id) => !silenced.includes(id)) : [];
  return { silenced, ...(skipped.length ? { notPending: skipped } : {}), ...(completionSilenced ? { completionSilenced } : {}) };
}

async function openwaHandoff(ctx: ToolContext, args: Args): Promise<Record<string, unknown>> {
  requireConversationRun(ctx);
  const listed = [...new Set(args.triggerIds as string[])].sort();
  const note = String(args.note);
  return ctx.db.transaction(async (tx) => {
    const candidates = await tx
      .select({ id: chatDeliveries.id, triggerClass: chatDeliveries.triggerClass, answerState: chatDeliveries.answerState })
      .from(chatDeliveries)
      .where(
        and(
          eq(chatDeliveries.companyId, ctx.endpoint.companyId),
          eq(chatDeliveries.endpointId, ctx.endpoint.id),
          eq(chatDeliveries.conversationId, ctx.conversation.id),
          inArray(chatDeliveries.id, listed),
        ),
      )
      .for("update");
    const notOwner = listed.filter((id) => candidates.find((row) => row.id === id)?.triggerClass !== "owner");
    if (notOwner.length)
      throw new OpenwaToolError(422, "owner_only", "Only owner triggers of this chat can be handed off", { triggerIds: notOwner });
    const pending = candidates.filter((row) => row.answerState === "pending").map((row) => row.id);
    const handedOff = pending.length
      ? (
          await tx
            .update(chatDeliveries)
            .set({ answerState: "handed_off", updatedAt: new Date() })
            .where(and(eq(chatDeliveries.endpointId, ctx.endpoint.id), inArray(chatDeliveries.id, pending), eq(chatDeliveries.answerState, "pending")))
            .returning({ id: chatDeliveries.id })
        ).map((row) => row.id)
      : [];
    const providerActionId = "openwa-handoff:" + ctx.run.id + ":" + createHash("sha256").update(listed.join(",")).digest("hex").slice(0, 32);
    const [stored] = await tx
      .insert(chatActions)
      .values({
        companyId: ctx.endpoint.companyId,
        endpointId: ctx.endpoint.id,
        conversationId: ctx.conversation.id,
        kind: OPENWA_HANDOFF_ACTION_KIND,
        providerActionId,
        status: "received",
        payload: { version: 1, runId: ctx.run.id, issueId: ctx.conversation.issueId, chatKey: ctx.origin.chatKey, triggerIds: handedOff, note },
      })
      .onConflictDoUpdate({
        target: [chatActions.endpointId, chatActions.providerActionId],
        set: { payload: { version: 1, runId: ctx.run.id, issueId: ctx.conversation.issueId, chatKey: ctx.origin.chatKey, triggerIds: handedOff, note }, updatedAt: new Date() },
      })
      .returning({ id: chatActions.id });
    ctx.audit.actionId = stored!.id;
    const skipped = listed.filter((id) => !handedOff.includes(id));
    return { handedOff, handoffId: stored!.id, ...(skipped.length ? { notPending: skipped } : {}) };
  });
}

export async function auditSafely(
  ctx: ToolContext,
  entry: { kind: "tool_called" | "message_sent"; metadata: Record<string, unknown>; content: Record<string, unknown> | null },
): Promise<void> {
  try {
    await recordOpenwaAudit(ctx.db, {
      companyId: ctx.endpoint.companyId,
      endpointId: ctx.endpoint.id,
      kind: entry.kind,
      actorKind: "agent",
      actorRef: ctx.binding.agentId,
      chatKey: ctx.audit.chatKey,
      conversationId: ctx.conversation.id,
      runId: ctx.run.id,
      metadata: entry.metadata,
      content: entry.content && redactOpenwaSecrets(entry.content),
      retentionDays: ctx.policy.auditContentRetentionDays,
    });
  } catch (error) {
    logger.warn({ err: error, endpointId: ctx.endpoint.id, runId: ctx.run.id }, "failed to record OpenWA tool audit");
  }
}

const EXECUTORS: Record<string, (ctx: ToolContext, args: Args) => Promise<Record<string, unknown>>> = {
  openwa_send: openwaSend,
  openwa_read_chat: openwaReadChat,
  openwa_get_media: openwaGetMedia,
  openwa_find: openwaFind,
  openwa_request_approval: (ctx, args) => openwaRequestApprovalTool(ctx, args),
  openwa_approval_resolve: (ctx, args) => openwaApprovalResolveTool(ctx, args),
  openwa_approval_withdraw: (ctx, args) => openwaApprovalWithdrawTool(ctx, args),
  openwa_stay_silent: openwaStaySilent,
  openwa_handoff: openwaHandoff,
  openwa_catalog: (ctx, args) => openwaCatalogTool(ctx, args),
  openwa_endpoint_config: (ctx, args) => openwaEndpointConfigTool(ctx, args),
  openwa_autonomy_window: (ctx, args) => openwaAutonomyWindowTool(ctx, args),
  openwa_describe: (ctx, args) => openwaDescribeTool(ctx, args),
  openwa_call: (ctx, args) => openwaCallTool(ctx, args),
  openwa_linked_list: (ctx) => openwaLinkedListTool(ctx, openwaToolLinked(ctx.db)),
  openwa_linked_read: (ctx, args) => openwaLinkedReadTool(ctx, openwaToolLinked(ctx.db), args),
  openwa_linked_get_media: (ctx, args) => openwaLinkedGetMediaTool(ctx, openwaToolLinked(ctx.db), args),
};

const LINKED_TOOLS = new Set(["openwa_linked_list", "openwa_linked_read", "openwa_linked_get_media"]);

function linkedResultSummary(result: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(result.messages)) return { linkedRef: result.linkedRef ?? null, chatRef: result.chatRef ?? null, count: result.messages.length };
  if (Array.isArray(result.media)) return { linkedRef: result.linkedRef ?? null, chatRef: result.chatRef ?? null, messageId: result.messageId ?? null, count: result.media.length };
  return { count: Array.isArray(result.linked) ? result.linked.length : 0 };
}

const UNREDACTED_TOOLS = new Set([
  "openwa_catalog",
  "openwa_describe",
  "openwa_send",
  "openwa_read_chat",
  "openwa_get_media",
  "openwa_find",
  "openwa_call",
  "openwa_linked_read",
  "openwa_linked_get_media",
]);

export async function executeOpenwaTool(db: Db, binding: OpenwaToolBinding, name: string, value: unknown): Promise<Record<string, unknown>> {
  const tool = openwaTool(name);
  const execute = EXECUTORS[name];
  if (!tool || !execute) throw forbidden("Unknown OpenWA tool");
  const config = name === "openwa_endpoint_config";
  let args: Args = config ? record(value) : (tool.schema.parse(value) as Args);
  const ctx = await resolveContext(db, binding);
  const started = performance.now();
  try {
    if (config) {
      assertOpenwaConfigOwnerRun(ctx);
      refuseOpenwaUiOnlyConfig(value);
      args = tool.schema.parse(value) as Args;
    }
    const output = await execute(ctx, args);
    const result = UNREDACTED_TOOLS.has(name) ? output : redactOpenwaSecrets(output);
    await auditSafely(ctx, {
      kind: "tool_called",
      metadata: {
        tool: name,
        latencyMs: Math.round(performance.now() - started),
        errorCode: null,
        actionId: ctx.audit.actionId,
        ...(ctx.audit.operation ? { operation: ctx.audit.operation } : {}),
      },
      content: { args, resultSummary: LINKED_TOOLS.has(name) ? linkedResultSummary(result) : result },
    });
    return result;
  } catch (error) {
    const details = error instanceof HttpError ? record(error.details) : {};
    const errorCode =
      typeof details.code === "string"
        ? details.code
        : error instanceof HttpError
          ? "http_" + error.status
          : (error as { name?: unknown } | null)?.name === "ZodError"
            ? "invalid_arguments"
            : "internal_error";
    await auditSafely(ctx, {
      kind: "tool_called",
      metadata: {
        tool: name,
        latencyMs: Math.round(performance.now() - started),
        errorCode,
        actionId: ctx.audit.actionId,
        ...(ctx.audit.operation ? { operation: ctx.audit.operation } : {}),
        ...(details.pacing === true ? { pacing: true } : {}),
      },
      content: { args, resultSummary: { error: error instanceof Error ? error.message : String(error) } },
    });
    throw error;
  }
}

export function openwaToolErrorBody(error: unknown): Record<string, unknown> {
  if (error instanceof HttpError) {
    const details = record(error.details);
    return redactOpenwaSecrets({ error: typeof details.code === "string" ? details.code : "http_" + error.status, message: error.message, ...details });
  }
  if (error && typeof error === "object" && (error as { name?: unknown }).name === "ZodError")
    return { error: "invalid_arguments", issues: (error as { issues?: unknown }).issues };
  return { error: "internal_error", message: error instanceof Error ? error.message : String(error) };
}
