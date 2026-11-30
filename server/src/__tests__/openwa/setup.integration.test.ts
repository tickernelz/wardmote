import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  activityLog,
  agents,
  authUsers,
  chatAuditEntries,
  chatEndpoints,
  companies,
  companyMemberships,
  createDb,
  principalPermissionGrants,
  toolConnections,
} from "@tickernelz/wardmote-db";
import { startEmbeddedPostgresTestDatabase } from "../helpers/embedded-postgres.js";
import { describeEmbeddedPostgres } from "../helpers/route-test-harness.js";
import { errorHandler } from "../../middleware/index.js";
import { chatChannelRoutes } from "../../routes/chat-channels.js";
import { chatChannelService, type ChatChannelService } from "../../services/chat-channels.js";
import { ChatSdkRuntime, type ChatSdkEndpointRuntime } from "../../services/chat-sdk-runtime.js";
import { agentService } from "../../services/agents.js";
import { OPENWA_AGENT_ADAPTER_ATTENTION_MESSAGE } from "../../services/openwa/agent-adapter.js";
import { OPENWA_GATEWAY_VERSION } from "@tickernelz/wardmote-shared/openwa-operations";

const OPERATOR_KEY = "operator-key-0123456789";
const ADMIN_KEY = "admin-key-0123456789";
const CHAT_SCOPED_KEY = "chat-scoped-key-0123456789";
const VIEWER_KEY = "viewer-key-0123456789";
const NO_SEND_KEY = "no-send-key-0123456789";
const NO_GROUPS_KEY = "no-groups-key-0123456789";
const OTHER_SESSION_KEY = "other-session-key-0123456789";
const SESSION_ID = "3b1f7c2e-5a8d-4e61-9c47-0d2a6b8e5f13";
const SECOND_SESSION_ID = "0f1e2d3c-4b5a-4968-8776-655443322110";
const PHONE = "6281200005678";

type FakeSession = { id: string; name: string; status: string; phone: string | null; pushName: string | null };

type MintedKey = { id: string; name: string; role: string; allowedSessions: string[]; active: boolean };

interface FakeGateway {
  baseUrl: string;
  version: string | null;
  sessions: FakeSession[];
  sessionsStatus: number;
  sessionsBody: unknown;
  requests: string[];
  keyedRequests: string[];
  minted: Map<string, MintedKey>;
  close(): Promise<void>;
}

async function startFakeGateway(): Promise<FakeGateway> {
  const state = {
    version: OPENWA_GATEWAY_VERSION as string | null,
    sessions: [{ id: SESSION_ID, name: "ops", status: "ready", phone: PHONE, pushName: "Ops Desk" }] as FakeSession[],
    sessionsStatus: 200,
    sessionsBody: undefined as unknown,
    requests: [] as string[],
    keyedRequests: [] as string[],
    minted: new Map<string, MintedKey>(),
  };
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://gateway");
    state.requests.push(`${req.method} ${url.pathname}`);
    const key = req.headers["x-api-key"];
    if (url.pathname === "/api/docs-json" && req.method === "GET") {
      if (state.version === null) return json(res, 404, { message: "Not Found", statusCode: 404 });
      return json(res, 200, { openapi: "3.0.0", info: { title: "OpenWA API", version: state.version } });
    }
    const minted = typeof key === "string" ? state.minted.get(key) : undefined;
    state.keyedRequests.push(`${minted ? "minted" : key === ADMIN_KEY ? "admin" : "other"} ${req.method} ${url.pathname}`);
    if (minted && !minted.active) return json(res, 401, { message: "Invalid API key", error: "Unauthorized", statusCode: 401 });
    if (url.pathname === "/api/auth/api-keys" && req.method === "POST") {
      if (key !== ADMIN_KEY) return json(res, 403, { message: "Insufficient permissions. Required: admin", statusCode: 403 });
      let raw = "";
      req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
      req.on("end", () => {
        const input = JSON.parse(raw || "{}") as { name?: string; role?: string; allowedSessions?: string[] };
        const entry = { id: randomUUID(), name: String(input.name), role: String(input.role), allowedSessions: input.allowedSessions ?? [], active: true };
        const apiKey = "owa_minted_" + randomUUID().replaceAll("-", "");
        state.minted.set(apiKey, entry);
        json(res, 201, { ...entry, isActive: true, apiKey });
      });
      return;
    }
    const revoke = /^\/api\/auth\/api-keys\/([^/]+)\/revoke$/.exec(url.pathname);
    if (revoke && req.method === "POST") {
      if (key !== ADMIN_KEY) return json(res, 403, { message: "Insufficient permissions. Required: admin", statusCode: 403 });
      const entry = [...state.minted.values()].find((candidate) => candidate.id === revoke[1]);
      if (!entry) return json(res, 404, { message: "API key not found", statusCode: 404 });
      entry.active = false;
      return json(res, 200, { id: entry.id, isActive: false });
    }
    if (key === OTHER_SESSION_KEY)
      return json(res, 403, { message: "API key is not allowed for this session", error: "Forbidden", statusCode: 403, code: "FORBIDDEN" });
    if (!minted && ![OPERATOR_KEY, ADMIN_KEY, CHAT_SCOPED_KEY, VIEWER_KEY, NO_SEND_KEY, NO_GROUPS_KEY].includes(key))
      return json(res, 401, { message: "Invalid API key", error: "Unauthorized", statusCode: 401 });
    if (key === CHAT_SCOPED_KEY)
      return json(res, 403, { message: "API key is restricted to selected chats", error: "Forbidden", statusCode: 403 });
    if (url.pathname === "/api/auth/validate" && req.method === "POST") {
      const role = minted ? minted.role : key === ADMIN_KEY ? "admin" : key === VIEWER_KEY ? "viewer" : "operator";
      const deniedPermissions = key === NO_SEND_KEY ? ["messages:send"] : key === NO_GROUPS_KEY ? ["groups:read", "contacts:read"] : undefined;
      return json(res, 200, { valid: true, role, engineType: "whatsapp-web.js", ...(minted ? { scoped: true } : {}), ...(deniedPermissions ? { deniedPermissions } : {}) });
    }
    if (url.pathname === "/api/sessions" && req.method === "GET") {
      if (state.sessionsStatus !== 200) return json(res, state.sessionsStatus, { message: "Too Many Requests", statusCode: state.sessionsStatus });
      const visible = minted ? state.sessions.filter((session) => minted.allowedSessions.includes(session.id)) : state.sessions;
      return json(res, 200, state.sessionsBody ?? visible.map((session) => ({
        ...session,
        connectedAt: null,
        lastActive: null,
        createdAt: "2026-10-02T00:00:00.000Z",
        updatedAt: "2026-10-03T00:00:00.000Z",
        lastError: null,
        restriction: null,
        engineLoaded: true,
      })));
    }
    const sessionPath = /^\/api\/sessions\/([^/]+)$/.exec(url.pathname);
    if (sessionPath && req.method === "GET") {
      const session = state.sessions.find((candidate) => candidate.id === sessionPath[1]);
      if (!session) return json(res, 404, { message: "Session not found", statusCode: 404 });
      return json(res, 200, {
        ...session,
        connectedAt: null,
        lastActive: null,
        createdAt: "2026-10-02T00:00:00.000Z",
        updatedAt: "2026-10-03T00:00:00.000Z",
        lastError: null,
        restriction: { active: true, kind: "temporary_ban", expiresAt: "2026-10-04T00:00:00.000Z" },
        engineLoaded: true,
      });
    }
    return json(res, 404, { message: "Not Found", statusCode: 404 });
  };
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return Object.assign(state, {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  });
}

describeEmbeddedPostgres("OpenWA setup inspection and configure", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  let secretsDir: string;
  let gateway: FakeGateway | undefined;
  const previousKeyFile = process.env.WARDMOTE_SECRETS_MASTER_KEY_FILE;
  const services: ChatChannelService[] = [];
  const companyIds: string[] = [];

  beforeAll(async () => {
    database = await startEmbeddedPostgresTestDatabase("wardmote-openwa-setup-");
    db = createDb(database.connectionString);
    secretsDir = await mkdtemp(path.join(tmpdir(), "openwa-secrets-"));
    process.env.WARDMOTE_SECRETS_MASTER_KEY_FILE = path.join(secretsDir, "master.key");
  }, 30_000);

  afterEach(async () => {
    await Promise.all(services.splice(0).map((service) => service.shutdown()));
    for (const id of companyIds.splice(0))
      await db.update(chatEndpoints).set({ status: "archived" }).where(eq(chatEndpoints.companyId, id));
    await gateway?.close();
    gateway = undefined;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await database?.cleanup();
    if (secretsDir) await rm(secretsDir, { recursive: true, force: true });
    if (previousKeyFile === undefined) delete process.env.WARDMOTE_SECRETS_MASTER_KEY_FILE;
    else process.env.WARDMOTE_SECRETS_MASTER_KEY_FILE = previousKeyFile;
  });

  function fakeRuntime(): ChatSdkRuntime {
    const runtime = new ChatSdkRuntime();
    const live = new Map<string, ChatSdkEndpointRuntime>();
    vi.spyOn(runtime, "replaceEndpoint").mockImplementation(async (options) => {
      const instance = { initialize: async () => undefined, shutdown: async () => undefined, getProviderAdapter: () => null } as unknown as ChatSdkEndpointRuntime;
      live.set(options.endpointId, instance);
      return instance;
    });
    vi.spyOn(runtime, "get").mockImplementation((endpointId) => live.get(endpointId) ?? null);
    vi.spyOn(runtime, "removeEndpoint").mockImplementation(async (endpointId) => live.delete(endpointId));
    return runtime;
  }

  function live(): FakeGateway {
    if (!gateway) throw new Error("fake gateway is not running");
    return gateway;
  }

  async function setup(options: { adapterType?: string; publicBaseUrl?: string | null; nativeBotIdentityClaimBarrier?: () => Promise<void> } = {}) {
    gateway ??= await startFakeGateway();
    const companyId = randomUUID();
    const agentId = randomUUID();
    const userId = randomUUID();
    companyIds.push(companyId);
    await db.insert(companies).values({
      id: companyId,
      name: "OpenWA test",
      issuePrefix: `W${companyId.replaceAll("-", "").slice(0, 7).toUpperCase()}`,
      requireBoardApprovalForNewAgents: false,
    });
    await db.insert(agents).values({
      id: agentId,
      companyId,
      name: "WhatsApp Agent",
      role: "engineer",
      status: "idle",
      adapterType: options.adapterType ?? "omp_local",
      adapterConfig: {},
      runtimeConfig: {},
      permissions: {},
    });
    await db.insert(authUsers).values({
      id: userId,
      name: "Operator",
      email: `${userId}@example.com`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(companyMemberships).values({
      companyId,
      principalType: "user",
      principalId: userId,
      status: "active",
      membershipRole: "operator",
    });
    await db.insert(principalPermissionGrants).values({
      companyId,
      principalType: "user",
      principalId: userId,
      permissionKey: "tools:manage_connections",
      grantedByUserId: userId,
    });
    const service = chatChannelService(db, {
      runtime: fakeRuntime(),
      publicBaseUrl: options.publicBaseUrl === undefined ? "https://wardmote.example" : options.publicBaseUrl,
      heartbeat: { wakeup: async () => ({ accepted: true }) } as never,
      scheduleDeferredWork: () => {},
      nativeBotIdentityClaimBarrier: options.nativeBotIdentityClaimBarrier,
    });
    services.push(service);
    const endpoint = await service.create(companyId, { provider: "openwa", assignedAgentId: agentId }, userId);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.actor = {
        type: "board",
        source: "session",
        userId,
        isInstanceAdmin: false,
        companyIds: [companyId],
        memberships: [{ companyId, status: "active", membershipRole: "operator" }],
      } as never;
      next();
    });
    app.use("/api", chatChannelRoutes(db, { heartbeat: { wakeup: async () => undefined } as never, service }));
    app.use(errorHandler);
    return { app, service, endpoint, companyId, agentId, userId };
  }

  const inspect = (app: express.Express, endpointId: string, body: Record<string, unknown>) =>
    request(app).post(`/api/chat-endpoints/${endpointId}/openwa/inspect`).send(body);
  const configure = (
    app: express.Express,
    endpointId: string,
    overrides: { attestations?: { pacing: boolean; soleClient: boolean }; sessionId?: string; credentials?: Record<string, string> } = {},
  ) =>
    request(app).post(`/api/chat-endpoints/${endpointId}/setup`).send({
      action: "configure",
      credentials: overrides.credentials ?? { apiKey: OPERATOR_KEY },
      openwa: {
        baseUrl: live().baseUrl,
        sessionId: overrides.sessionId ?? SESSION_ID,
        numberMode: "agent_number",
        attestations: overrides.attestations ?? { pacing: true, soleClient: true },
      },
    });

  it("inspects a valid gateway read-only and returns no secrets", async () => {
    const { app, endpoint } = await setup();
    const response = await inspect(app, endpoint.id, { baseUrl: live().baseUrl + "/", apiKey: OPERATOR_KEY });
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toEqual({
      baseUrl: live().baseUrl,
      gatewayVersion: OPENWA_GATEWAY_VERSION,
      pinnedVersion: OPENWA_GATEWAY_VERSION,
      engine: "whatsapp-web.js",
      keyRole: "operator",
      adminKey: null,
      canManageSessions: false,
      agentKeyMinted: false,
      warnings: [],
      eligible: true,
      sessions: [{ sessionId: SESSION_ID, name: "ops", status: "ready", maskedNumber: "+62xxx...5678", pushName: "Ops Desk", eligible: true }],
    });
    expect(JSON.stringify(response.body)).not.toContain(OPERATOR_KEY);
    expect(JSON.stringify(response.body)).not.toContain(PHONE);
    expect(live().requests.every((line) => line.startsWith("GET ") || line === "POST /api/auth/validate")).toBe(true);
  });

  it("validates an optional admin key and warns about an unknown gateway version", async () => {
    const { app, endpoint } = await setup();
    live().version = null;
    const response = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, apiKey: OPERATOR_KEY, adminApiKey: ADMIN_KEY });
    expect(response.status).toBe(200);
    expect(response.body.gatewayVersion).toBeNull();
    expect(response.body.adminKey).toEqual({ role: "admin" });
    expect(response.body.warnings.join(" ")).toContain("assumes OpenWA " + OPENWA_GATEWAY_VERSION);
  });

  it("warns when the key sees more than one session", async () => {
    const { app, endpoint } = await setup();
    live().sessions.push({ id: SECOND_SESSION_ID, name: "other", status: "qr_ready", phone: null, pushName: null });
    const response = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, apiKey: OPERATOR_KEY });
    expect(response.status).toBe(200);
    expect(response.body.warnings.join(" ")).toContain("not scoped to one session");
    expect(response.body.sessions[1]).toMatchObject({ sessionId: SECOND_SESSION_ID, eligible: false, maskedNumber: null });
  });

  it("rejects a key restricted to selected chats", async () => {
    const { app, endpoint } = await setup();
    const response = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, apiKey: CHAT_SCOPED_KEY });
    expect(response.status).toBe(422);
    expect(response.body.details.code).toBe("openwa_key_chat_scoped");
  });

  it("rejects an agent whose adapter cannot sign run tokens", async () => {
    const { app, endpoint } = await setup({ adapterType: "wardmote_runner" });
    const inspected = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, apiKey: OPERATOR_KEY });
    expect(inspected.status).toBe(422);
    expect(inspected.body.details.code).toBe("openwa_agent_adapter_unsupported");
    const configured = await configure(app, endpoint.id);
    expect(configured.status).toBe(422);
    expect(configured.body.details.code).toBe("openwa_agent_adapter_unsupported");
    expect(live().requests).toEqual([]);
  });

  it("reports a key refused by its session or IP restriction as a scope problem, not an invalid key", async () => {
    const { app, endpoint } = await setup();
    const scoped = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, apiKey: OTHER_SESSION_KEY });
    expect(scoped.status).toBe(422);
    expect(scoped.body.details.code).toBe("openwa_credentials_scope");
    expect(JSON.stringify(scoped.body)).not.toContain(OTHER_SESSION_KEY);
  });

  it("rejects a wrong or viewer key with 422", async () => {
    const { app, endpoint } = await setup();
    const wrong = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, apiKey: "wrong-key" });
    expect(wrong.status).toBe(422);
    expect(wrong.body.details.code).toBe("openwa_credentials_invalid");
    expect(JSON.stringify(wrong.body)).not.toContain("wrong-key");
    const viewer = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, apiKey: VIEWER_KEY });
    expect(viewer.status).toBe(422);
    expect(viewer.body.details.code).toBe("openwa_key_role_insufficient");
  });

  it("refuses a key whose deniedPermissions block sending and warns when only lookups are blocked", async () => {
    const { app, endpoint } = await setup();
    const noSend = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, apiKey: NO_SEND_KEY });
    expect(noSend.status).toBe(422);
    expect(noSend.body.details.code).toBe("openwa_key_capability_denied");
    expect(noSend.body.error).toContain("messages:send");
    const noGroups = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, apiKey: NO_GROUPS_KEY });
    expect(noGroups.status).toBe(200);
    expect(noGroups.body.warnings.join(" ")).toContain("groups:read");
    expect(noGroups.body.warnings.join(" ")).toContain("contacts:read");
  });

  it("returns 503 telling the user not to replace credentials when the gateway is down", async () => {
    const { app, endpoint } = await setup();
    const baseUrl = live().baseUrl;
    await live().close();
    const response = await inspect(app, endpoint.id, { baseUrl, apiKey: OPERATOR_KEY });
    expect(response.status).toBe(503);
    expect(response.body.error).toContain("do not replace the API key");
    expect(response.body.details.code).toBe("openwa_gateway_unreachable");
    gateway = await startFakeGateway();
  });

  it("maps gateway throttling to 429 and a malformed session list to 502", async () => {
    const { app, endpoint } = await setup();
    live().sessionsStatus = 429;
    const limited = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, apiKey: OPERATOR_KEY });
    expect(limited.status).toBe(429);
    live().sessionsStatus = 200;
    live().sessionsBody = { sessions: "nope" };
    const malformed = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, apiKey: OPERATOR_KEY });
    expect(malformed.status).toBe(502);
    expect(malformed.body.details.code).toBe("openwa_invalid_response");
  });

  it("rejects a gateway URL with a path or embedded credentials", async () => {
    const { app, endpoint } = await setup();
    for (const baseUrl of [live().baseUrl + "/api", "http://user:pass@127.0.0.1:1", "ftp://127.0.0.1"]) {
      const response = await inspect(app, endpoint.id, { baseUrl, apiKey: OPERATOR_KEY });
      expect(response.status).toBe(400);
    }
  });

  it("requires both attestations before configuring", async () => {
    const { app, endpoint, service } = await setup();
    for (const attestations of [{ pacing: false, soleClient: true }, { pacing: true, soleClient: false }]) {
      const response = await configure(app, endpoint.id, { attestations });
      expect(response.status).toBe(422);
      expect(response.body.details.code).toBe("openwa_attestations_required");
    }
    expect((await service.get(endpoint.id)).status).toBe("draft");
  });

  it("configures with vaulted keys, the session identity, and attestations, then waits in the test step", async () => {
    const { app, endpoint, companyId } = await setup();
    const response = await request(app).post(`/api/chat-endpoints/${endpoint.id}/setup`).send({
      action: "configure",
      credentials: { apiKey: OPERATOR_KEY, adminApiKey: ADMIN_KEY },
      openwa: {
        baseUrl: live().baseUrl,
        sessionId: SESSION_ID,
        numberMode: "owner_number",
        attestations: { pacing: true, soleClient: true },
      },
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      status: "verifying",
      providerAccountId: `${live().baseUrl}#${SESSION_ID}`,
      botExternalId: PHONE,
      botUsername: "Ops Desk",
      botLabel: "Ops Desk",
      setup: { step: "test" },
      policy: { numberMode: "owner_number", attestations: { pacing: true, soleClient: true }, triggers: { selfChat: true } },
    });
    expect(response.body.policyRevision).toBe(1);
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain(OPERATOR_KEY);
    expect(serialized).not.toContain(ADMIN_KEY);
    const [connection] = await db.select().from(toolConnections).where(eq(toolConnections.companyId, companyId));
    expect(connection.config).toEqual({ provider: "openwa", openwa: { baseUrl: live().baseUrl, sessionId: SESSION_ID } });
    expect(connection.credentialSecretRefs.map((ref) => ref.configPath).sort()).toEqual(["credentials.adminApiKey", "credentials.apiKey"]);
    expect(JSON.stringify(connection)).not.toContain(OPERATOR_KEY);
  });

  it("reads gateway health with the stored key and reports observed pacing without secrets or full numbers", async () => {
    const { app, endpoint, companyId, userId } = await setup();
    expect((await request(app).post(`/api/chat-endpoints/${endpoint.id}/setup`).send({
      action: "configure",
      credentials: { apiKey: OPERATOR_KEY, adminApiKey: ADMIN_KEY },
      openwa: { baseUrl: live().baseUrl, sessionId: SESSION_ID, numberMode: "agent_number", attestations: { pacing: true, soleClient: true } },
    })).status).toBe(200);
    const attested = await request(app).get(`/api/chat-endpoints/${endpoint.id}/openwa/health`);
    expect(attested.status).toBe(200);
    expect(attested.headers["cache-control"]).toBe("no-store");
    expect(attested.body).toMatchObject({
      gatewayVersion: OPENWA_GATEWAY_VERSION,
      pinnedVersion: OPENWA_GATEWAY_VERSION,
      engine: "whatsapp-web.js",
      session: { status: "ready", maskedNumber: "+62xxx...5678", restriction: { active: true, kind: "temporary_ban", expiresAt: "2026-10-04T00:00:00.000Z" } },
      pacing: { attested: true, observedAt: null },
      adminKeyConfigured: true,
      gatewayError: null,
    });
    const serialized = JSON.stringify(attested.body);
    expect(serialized).not.toContain(OPERATOR_KEY);
    expect(serialized).not.toContain(ADMIN_KEY);
    expect(serialized).not.toContain(PHONE);
    expect(live().requests).toContain(`GET /api/sessions/${SESSION_ID}`);
    const limitedAt = new Date("2026-10-03T05:00:00.000Z");
    await db.insert(chatAuditEntries).values([
      { companyId, endpointId: endpoint.id, kind: "tool_called", actorKind: "agent", metadata: { tool: "openwa_send", errorCode: "retry_after", pacing: true }, occurredAt: limitedAt },
      { companyId, endpointId: endpoint.id, kind: "tool_called", actorKind: "agent", metadata: { tool: "openwa_send", errorCode: "retry_after" }, occurredAt: new Date("2026-10-03T06:00:00.000Z") },
    ]);
    const observed = await request(app).get(`/api/chat-endpoints/${endpoint.id}/openwa/health`);
    expect(observed.body.pacing).toEqual({ attested: true, observedAt: limitedAt.toISOString() });
    await gateway?.close();
    gateway = undefined;
    const down = await request(app).get(`/api/chat-endpoints/${endpoint.id}/openwa/health`);
    expect(down.status).toBe(200);
    expect(down.body.gatewayError).toContain("could not reach the OpenWA gateway");
    expect(down.body.pacing.observedAt).toBe(limitedAt.toISOString());
    await db.delete(principalPermissionGrants).where(eq(principalPermissionGrants.principalId, userId));
    expect((await request(app).get(`/api/chat-endpoints/${endpoint.id}/openwa/health`)).status).toBe(403);
  });

  it("configures without a public Wardmote URL because ingress is an outbound socket", async () => {
    const { app, endpoint } = await setup({ publicBaseUrl: null });
    const response = await configure(app, endpoint.id);
    expect(response.status).toBe(200);
    expect(response.body.setup.step).toBe("test");
  });

  it("refuses a second endpoint on the same gateway session or number with 409", async () => {
    const first = await setup();
    expect((await configure(first.app, first.endpoint.id)).status).toBe(200);
    const second = await setup();
    const inspected = await inspect(second.app, second.endpoint.id, { baseUrl: live().baseUrl, apiKey: OPERATOR_KEY });
    expect(inspected.body.sessions[0]).toMatchObject({ eligible: false, unavailableReason: "This session or WhatsApp number already belongs to another channel" });
    const response = await configure(second.app, second.endpoint.id);
    expect(response.status).toBe(409);
    expect(response.body.details.code).toBe("chat_bot_identity_in_use");
    live().sessions.splice(0, 1, { id: SECOND_SESSION_ID, name: "same number", status: "ready", phone: PHONE, pushName: "Ops Desk" });
    const sameNumber = await configure(second.app, second.endpoint.id, { sessionId: SECOND_SESSION_ID });
    expect(sameNumber.status).toBe(409);
  });

  it("puts the endpoint in attention when its agent switches to an adapter without run tokens", async () => {
    const { app, endpoint, service, agentId } = await setup();
    expect((await configure(app, endpoint.id)).status).toBe(200);
    await agentService(db).update(agentId, { adapterType: "omp_local" });
    expect((await service.get(endpoint.id)).status).toBe("verifying");
    await agentService(db).update(agentId, { adapterType: "wardmote_runner" });
    const updated = await service.get(endpoint.id);
    expect(updated.status).toBe("attention");
    expect(updated.healthMessage).toBe(OPENWA_AGENT_ADAPTER_ATTENTION_MESSAGE);
  });

  const patchPolicy = (app: express.Express, endpointId: string, body: unknown) =>
    request(app).patch(`/api/chat-endpoints/${endpointId}/openwa/policy`).send(body as object);
  const storedMode = async (endpointId: string) =>
    (await db.select({ inflightMode: chatEndpoints.inflightMode }).from(chatEndpoints).where(eq(chatEndpoints.id, endpointId)))[0]?.inflightMode;
  const configChanges = (companyId: string, endpointId: string) =>
    db
      .select({ actorId: activityLog.actorId, details: activityLog.details })
      .from(activityLog)
      .where(and(eq(activityLog.companyId, companyId), eq(activityLog.entityId, endpointId), eq(activityLog.action, "openwa.config_changed")));

  it("sets the in-flight mode through the policy route and records the change", async () => {
    const { app, endpoint, companyId, userId } = await setup();
    expect(await storedMode(endpoint.id)).toBe("steer");
    const response = await patchPolicy(app, endpoint.id, { inflightMode: "queue" });
    expect(response.status).toBe(200);
    expect(response.body.inflightMode).toBe("queue");
    expect(response.body.policyRevision).toBe(endpoint.policyRevision! + 1);
    expect(await storedMode(endpoint.id)).toBe("queue");
    expect(await configChanges(companyId, endpoint.id)).toEqual([
      {
        actorId: userId,
        details: expect.objectContaining({ scope: "endpoint", changed: ["inflightMode"], inflightMode: { before: "steer", after: "queue" } }),
      },
    ]);
    const repeat = await patchPolicy(app, endpoint.id, { inflightMode: "queue" });
    expect(repeat.body).toMatchObject({ inflightMode: "queue", policyRevision: response.body.policyRevision });
    expect(await configChanges(companyId, endpoint.id)).toHaveLength(1);
  });

  it("rejects an unknown in-flight mode without touching the endpoint", async () => {
    const { app, endpoint, companyId } = await setup();
    const response = await patchPolicy(app, endpoint.id, { inflightMode: "drop", rotateAfterIdleHours: 12 });
    expect(response.status).toBe(400);
    expect(await storedMode(endpoint.id)).toBe("steer");
    expect(await configChanges(companyId, endpoint.id)).toEqual([]);
  });

  it("leaves the in-flight mode alone on a policy-only patch", async () => {
    const { app, endpoint, companyId } = await setup();
    const response = await patchPolicy(app, endpoint.id, { rotateAfterIdleHours: 12 });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ inflightMode: "steer", policy: { rotateAfterIdleHours: 12 } });
    expect(await storedMode(endpoint.id)).toBe("steer");
    const [change] = await configChanges(companyId, endpoint.id);
    expect(change?.details).toMatchObject({ changed: ["rotateAfterIdleHours"] });
    expect(change?.details).not.toHaveProperty("inflightMode");
  });

  it("refuses to change the in-flight mode of another company's endpoint", async () => {
    const own = await setup();
    const other = await setup();
    const response = await patchPolicy(own.app, other.endpoint.id, { inflightMode: "queue" });
    expect(response.status).toBe(404);
    expect(await storedMode(other.endpoint.id)).toBe("steer");
    expect(await configChanges(other.companyId, other.endpoint.id)).toEqual([]);
  });
  const health = (app: express.Express, endpointId: string) => request(app).get(`/api/chat-endpoints/${endpointId}/openwa/health`);

  it("inspects with only the admin key, offers session management, and lists a gateway with no session yet", async () => {
    const { app, endpoint } = await setup();
    const response = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, adminApiKey: ADMIN_KEY });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ keyRole: "admin", adminKey: { role: "admin" }, canManageSessions: true, agentKeyMinted: true, eligible: true });
    expect(response.body.warnings.join(" ")).not.toContain("not scoped");
    live().sessions.splice(0);
    const empty = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, adminApiKey: ADMIN_KEY });
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ canManageSessions: true, eligible: false, sessions: [] });
    const operatorOnly = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, apiKey: OPERATOR_KEY });
    expect(operatorOnly.status).toBe(422);
    expect(operatorOnly.body.details.code).toBe("openwa_no_session");
    expect(JSON.stringify([response.body, empty.body])).not.toContain(ADMIN_KEY);
  });

  it("refuses an operator key in the admin key field", async () => {
    const { app, endpoint } = await setup();
    const response = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, adminApiKey: OPERATOR_KEY });
    expect(response.status).toBe(422);
    expect(response.body.details.code).toBe("openwa_admin_key_invalid");
    const wrong = await inspect(app, endpoint.id, { baseUrl: live().baseUrl, adminApiKey: "wrong-admin-key" });
    expect(wrong.status).toBe(422);
    expect(wrong.body.details.code).toBe("openwa_admin_key_invalid");
    expect(JSON.stringify(wrong.body)).not.toContain("wrong-admin-key");
  });

  it("strips zero-width characters pasted into the gateway URL and keys", async () => {
    const { app, endpoint } = await setup();
    const response = await inspect(app, endpoint.id, { baseUrl: live().baseUrl + "\u2060", apiKey: "\u200b" + OPERATOR_KEY + "\u2060" });
    expect(response.status).toBe(200);
    expect(response.body.baseUrl).toBe(live().baseUrl);
    const configured = await configure(app, endpoint.id, { credentials: { apiKey: OPERATOR_KEY + "\u200b" } });
    expect(configured.status).toBe(200);
    expect(live().minted.size).toBe(0);
  });

  it("gives the agent a new operator key limited to the session when only the admin key is supplied", async () => {
    const { app, endpoint, companyId } = await setup();
    const response = await configure(app, endpoint.id, { credentials: { adminApiKey: ADMIN_KEY } });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: "verifying", providerAccountId: `${live().baseUrl}#${SESSION_ID}` });
    const minted = [...live().minted.values()];
    expect(minted).toEqual([{ id: expect.any(String), name: "wardmote-" + endpoint.id.slice(0, 8), role: "operator", allowedSessions: [SESSION_ID], active: true }]);
    const [connection] = await db.select().from(toolConnections).where(eq(toolConnections.companyId, companyId));
    expect(connection.credentialSecretRefs.map((ref) => ref.configPath).sort()).toEqual(["credentials.adminApiKey", "credentials.apiKey"]);
    const before = live().keyedRequests.length;
    const checked = await health(app, endpoint.id);
    expect(checked.status).toBe(200);
    expect(checked.body.adminKeyConfigured).toBe(true);
    expect(live().keyedRequests.slice(before)).toContain(`minted GET /api/sessions/${SESSION_ID}`);
    expect(JSON.stringify(response.body)).not.toContain("owa_minted_");
    expect(JSON.stringify(response.body)).not.toContain(ADMIN_KEY);
  });

  it("moves an admin key pasted as the operator key out of the agent's reach", async () => {
    const { app, endpoint } = await setup();
    const response = await configure(app, endpoint.id, { credentials: { apiKey: ADMIN_KEY } });
    expect(response.status).toBe(200);
    expect([...live().minted.values()]).toMatchObject([{ role: "operator", allowedSessions: [SESSION_ID], active: true }]);
    const before = live().keyedRequests.length;
    expect((await health(app, endpoint.id)).body.adminKeyConfigured).toBe(true);
    const sessionReads = live().keyedRequests.slice(before).filter((line) => line.endsWith(`GET /api/sessions/${SESSION_ID}`));
    expect(sessionReads.length).toBeGreaterThan(0);
    expect(sessionReads.every((line) => line.startsWith("minted "))).toBe(true);
  });

  it("revokes the minted key when the chosen session cannot be verified", async () => {
    const { app, endpoint } = await setup();
    live().sessions[0]!.status = "qr_ready";
    const response = await configure(app, endpoint.id, { credentials: { adminApiKey: ADMIN_KEY } });
    expect(response.status).toBe(422);
    expect(response.body.details.code).toBe("openwa_session_not_ready");
    expect([...live().minted.values()]).toMatchObject([{ active: false }]);
  });

  it("revokes the minted key when the channel changes after the session was verified", async () => {
    let endpointId = "";
    const { app, endpoint } = await setup({
      nativeBotIdentityClaimBarrier: async () => {
        await db.update(chatEndpoints).set({ status: "attention" }).where(eq(chatEndpoints.id, endpointId));
      },
    });
    endpointId = endpoint.id;
    const response = await configure(app, endpoint.id, { credentials: { adminApiKey: ADMIN_KEY } });
    expect(response.status).toBe(409);
    expect(response.body.details.code).toBe("chat_endpoint_setup_changed");
    expect([...live().minted.values()]).toMatchObject([{ active: false }]);
  });

  it("keeps the minted key when the credential write committed but its acknowledgement was lost", async () => {
    const { app, endpoint, companyId } = await setup();
    const transaction = db.transaction.bind(db);
    let lostAcknowledgement = false;
    vi.spyOn(db, "transaction").mockImplementation((async (...args: Parameters<typeof db.transaction>) => {
      const result = await transaction(...args);
      const [connection] = await db.select({ refs: toolConnections.credentialSecretRefs }).from(toolConnections).where(eq(toolConnections.companyId, companyId));
      if (!lostAcknowledgement && connection?.refs.some((ref) => ref.configPath === "credentials.apiKey")) {
        lostAcknowledgement = true;
        throw new Error("Connection terminated unexpectedly");
      }
      return result;
    }) as typeof db.transaction);
    const response = await configure(app, endpoint.id, { credentials: { adminApiKey: ADMIN_KEY } });
    expect(lostAcknowledgement).toBe(true);
    expect(response.status).toBe(500);
    expect([...live().minted.values()]).toMatchObject([{ active: true }]);
  });

  it("adds an admin key on reconnect without retyping the operator key", async () => {
    const { app, endpoint, companyId } = await setup();
    expect((await configure(app, endpoint.id)).status).toBe(200);
    expect((await health(app, endpoint.id)).body.adminKeyConfigured).toBe(false);
    const reconnected = await request(app).post(`/api/chat-endpoints/${endpoint.id}/setup`).send({ action: "reconnect", credentials: { adminApiKey: ADMIN_KEY } });
    expect(reconnected.status).toBe(200);
    expect(live().minted.size).toBe(0);
    const [connection] = await db.select().from(toolConnections).where(eq(toolConnections.companyId, companyId));
    expect(connection.credentialSecretRefs.map((ref) => ref.configPath).sort()).toEqual(["credentials.adminApiKey", "credentials.apiKey"]);
    expect((await health(app, endpoint.id)).body.adminKeyConfigured).toBe(true);
  });
});
