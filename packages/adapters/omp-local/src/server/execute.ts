import fs from "node:fs/promises";
import { createProviderStoppedBoundary } from "@tickernelz/wardmote-adapter-utils/provider-stopped-boundary";
import os from "node:os";
import path from "node:path";
import { createUsageCheckpointLog } from "@tickernelz/wardmote-adapter-utils/usage-checkpoint";
import {
  inferOpenAiCompatibleBiller,
  type AdapterExecutionContext,
  type AdapterExecutionResult,
} from "@tickernelz/wardmote-adapter-utils";
import {
  type AdapterExecutionTargetWardmoteBridgeHandle,
  adapterExecutionTargetIsRemote,
  adapterExecutionTargetSessionIdentity,
  adapterExecutionTargetSessionMatches,
  adapterExecutionTargetSupportsLiveStdin,
  adapterExecutionTargetUsesManagedHome,
  adapterExecutionTargetUsesWardmoteBridge,
  describeAdapterExecutionTarget,
  ensureAdapterExecutionTargetCommandResolvable,
  ensureAdapterExecutionTargetDirectory,
  ensureAdapterExecutionTargetRuntimeCommandInstalled,
  overrideAdapterExecutionTargetRemoteCwd,
  prepareAdapterExecutionTargetRuntime,
  readAdapterExecutionTarget,
  resolveAdapterExecutionTargetCommandForLogs,
  resolveAdapterExecutionTargetTimeoutSec,
  runAdapterExecutionTargetProcess,
  startAdapterExecutionTargetWardmoteBridge,
} from "@tickernelz/wardmote-adapter-utils/execution-target";
import {
  wardmoteAgentPromptTemplate,
  appendWithCap,
  asBoolean,
  asNumber,
  asString,
  buildInvocationEnvForLogs,
  buildWardmoteEnv,
  buildRuntimeToolsEnv,
  ensureAbsoluteDirectory,
  ensurePathInEnv,
  joinPromptSections,
  parseObject,
  readWardmoteIssueWorkModeFromContext,
  refreshWardmoteWorkspaceEnvForExecution,
  renderWardmoteWakePrompt,
  renderTemplate,
  isForbiddenConfigEnvKey,
  isWardmoteRuntimeEnvKey,
  sanitizeInheritedWardmoteEnv,
  selectWardmoteTaskMarkdown,
} from "@tickernelz/wardmote-adapter-utils/server-utils";
import {
  WARDMOTE_ASSIGNED_MCP_SERVER_NAME,
  wardmoteRestGuidance,
  type WardmoteAccessMode,
} from "@tickernelz/wardmote-adapter-utils/wardmote-mcp";
import { ASSIGNED_TOOLS_CLI_ENV, writeAssignedToolsCli, type AssignedToolsCli } from "./assigned-tools-cli.js";
import { OMP_INSTALL_COMMAND } from "../metadata.js";
import {
  prepareOmpRuntimeConfig,
  resolveOmpCommand,
  type PreparedOmpRuntimeConfig,
} from "./config.js";
import {
  createOmpJsonlParser,
  createOmpOutputAccumulator,
  type OmpAccounting,
  isOmpUnknownSessionError,
  parseOmpJsonLine,
  type ParsedOmpOutput,
} from "./parse.js";
import { classifyOmpFailure } from "./failure.js";
import { createOmpProgressReporter } from "./progress.js";
import { createOmpRpcSteerSession, runOmpRpcSession } from "./rpc-session.js";
import { registerAdapterSteerTarget } from "@tickernelz/wardmote-adapter-utils/adapter-steer-registry";
import { runToolProfile } from "@tickernelz/wardmote-adapter-utils/tool-profile";
import {
  historyTokenBudget,
  wakeHistoryTokens,
  windowWakeHistory,
  type ContinuationHistoryWindow,
} from "@tickernelz/wardmote-adapter-utils/continuation-history-window";
import { resolveOmpModelContextWindow } from "./models.js";
import { ensureOmpSkills } from "./skills.js";
import { writeOmpSettingsOverlay, type OmpSettingsOverlay } from "./settings-overlay.js";
import { createOmpModelFallbackTracker, ompFallbackChain, ompFallbackHold, type OmpModelFallbackTracker } from "./model-fallback.js";
import {
  OMP_FABRIC_AGENT_DEPTH_ENV,
  OMP_FABRIC_AGENT_DEPTH_PIN,
  OMP_SUBAGENT_PROMPT_LINE,
} from "./subagent-gate.js";
import { writeOmpToolGuardExtension, type OmpToolGuardExtension } from "./tool-guard.js";
import { prependPythonPath, writeOmpPythonEnvBridge, type OmpPythonEnvBridge } from "./python-env.js";
import {
  WARDMOTE_MCP_BIN,
  WARDMOTE_MCP_CREDENTIAL_CODE,
  WARDMOTE_MCP_TRANSIENT_FAILURE_RE,
  WARDMOTE_MCP_SERVER_NAME,
  WARDMOTE_MCP_TOOLSETS_ENV,
  WARDMOTE_MCP_UNAVAILABLE_CODE,
  createMcpConnectFailureDetector,
  wardmoteMcpUnavailableRecovery,
  wardmoteMcpGuidance,
  wardmoteMcpEndpoint,
  wardmoteMcpTransport,
  probeWardmoteMcpEndpoint,
  wardmoteMcpToolsets,
  probeWardmoteMcpServer,
  resolveWardmoteMcpServerCommand,
  writeWardmoteMcpExtension,
  type WardmoteMcpExtension,
  type WardmoteMcpProbe,
} from "./wardmote-mcp.js";

const RESULT_TRANSCRIPT_MAX_CHARS = 16 * 1024;
const RESULT_TOOL_CALL_MAX_CHARS = 4 * 1024;

/** Keeps a tool call's result to a diagnostic tail so a verbose run stays inside the result budget. */
function boundToolCallForResult(
  call: { result?: unknown; args?: unknown; toolName?: string; toolCallId?: string; isError?: boolean },
): Record<string, unknown> {
  const result = typeof call.result === "string" ? call.result : JSON.stringify(call.result ?? null);
  const args = typeof call.args === "string" ? call.args : JSON.stringify(call.args ?? null);
  return {
    toolCallId: call.toolCallId ?? "",
    toolName: call.toolName ?? "",
    args: appendWithCap("", args, RESULT_TOOL_CALL_MAX_CHARS),
    result: appendWithCap("", result, RESULT_TOOL_CALL_MAX_CHARS),
    isError: call.isError === true,
  };
}

const CAPABILITY_MANIFEST = {
  bindings: [
    "omp-jsonl",
    "session-dir-resume",
    "wardmote-workspace-env",
    "wardmote-skills",
    "local-execution",
    "ssh-execution",
    "sandbox-execution",
  ],
  limits: [
    "one-process-per-heartbeat",
    "no-live-steering",
    "no-interactive-dialogs",
    "no-rpc-transport",
    "schema-driven-ui-only",
    "no-provider-quota-hook",
    "no-remote-session-resume",
  ],
} as const;

const RPC_CAPABILITY_MANIFEST = {
  bindings: [
    "omp-jsonl",
    "omp-rpc-transport",
    "same-turn-steering",
    "session-dir-resume",
    "wardmote-workspace-env",
    "wardmote-skills",
    "local-execution",
  ],
  limits: [
    "one-process-per-heartbeat",
    "no-interactive-dialogs",
    "schema-driven-ui-only",
    "no-provider-quota-hook",
    "no-remote-session-resume",
  ],
} as const;

export function ompRpcSteeringEnabled(config: Record<string, unknown>): boolean {
  return asBoolean(config.rpcSteering, true);
}

type ProcessAttempt = {
  proc: {
    exitCode: number | null;
    signal: string | null;
    timedOut: boolean;
    stdout: string;
    stderr: string;
  };
  parsed: ParsedOmpOutput;
  pendingToolCount: number;
  sawProviderWork: boolean;
  reporterFailed: boolean;
  mcpConnectFailed: boolean;
  mcpConnectTransient: boolean;
  rpcSessionId: string | null;
  rpcPromptError: string | null;
  rpcProtocolVersion: number | null;
  stdoutTranscript: string;
  modelFallback: ReturnType<OmpModelFallbackTracker["snapshot"]> | null;
  accounting: OmpAccounting;
};

const PROMPT_TOO_LONG_RETRIES = 3;
const HISTORY_TOKENS_WITHOUT_WINDOW_LOOKUP = 50_000;

function attemptFailureFamily(attempt: ProcessAttempt) {
  return classifyOmpFailure({
    parsedError: attempt.rpcPromptError || attempt.parsed.errors.find((error) => error.trim()) || "",
    stderr: attempt.proc.stderr,
    timedOut: attempt.proc.timedOut,
    exitCode: attempt.proc.exitCode ?? 1,
    signal: attempt.proc.signal,
  }).errorFamily;
}

function attemptFailed(attempt: ProcessAttempt): boolean {
  return !attempt.proc.timedOut && ((attempt.proc.exitCode ?? 0) !== 0 || attempt.parsed.errors.length > 0);
}

function stringList(value: unknown, commaSeparated = false): string[] {
  const values = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(commaSeparated ? /[\r\n,]+/ : /\r?\n/)
      : [];
  return values
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const REMOTE_PATH_FIELDS = ["configFiles", "extensions", "hooks", "pluginDirs"] as const;

export function rewriteRemoteConfigPaths(
  config: Record<string, unknown>,
  localCwd: string,
  remoteCwd: string,
): Record<string, unknown> {
  const rewritten = { ...config };
  for (const field of REMOTE_PATH_FIELDS) {
    const values = stringList(config[field]);
    if (values.length === 0) continue;
    rewritten[field] = values.map((value) => {
      const expanded = value === "~"
        ? os.homedir()
        : value.startsWith("~/") || value.startsWith("~\\")
          ? path.resolve(os.homedir(), value.slice(2))
          : path.resolve(localCwd, value);
      const relative = path.relative(localCwd, expanded);
      if (relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) {
        throw new Error(
          `Remote OMP ${field} path must be inside the synchronized workspace: ${value}`,
        );
      }
      return relative && relative !== "."
        ? path.posix.join(remoteCwd, ...relative.split(path.sep))
        : remoteCwd;
    });
  }
  return rewritten;
}

function firstNonEmptyLine(text: string): string {
  return text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
}

function safePathSegment(value: string): string {
  return encodeURIComponent(value).replaceAll(".", "%2E");
}

function executionCwdsMatch(saved: string, current: string, remote: boolean): boolean {
  return remote
    ? path.posix.normalize(saved) === path.posix.normalize(current)
    : path.resolve(saved) === path.resolve(current);
}

function stringsOnly(env: NodeJS.ProcessEnv | Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

function modelEffortOverrides(config: Record<string, unknown>): Record<string, string> {
  const raw = config.modelEfforts;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const overrides: Record<string, string> = {};
  for (const [selector, effort] of Object.entries(raw as Record<string, unknown>)) {
    const level = asString(effort, "").trim();
    if (selector.trim() && level) overrides[selector.trim()] = level;
  }
  return overrides;
}

/** The fallback's own effort when the run starts on a fallback, else the agent's thinking level. */
export function resolveOmpThinking(config: Record<string, unknown>, model: string): string {
  const perModel = modelEffortOverrides(config)[model];
  if (perModel) return perModel;
  return (asString(config.thinking, "") || asString(config.thinkingEffort, "") || asString(config.effort, "")).trim();
}

function configuredModelProvider(model: string): string | null {
  if (!model || model.startsWith("@")) return null;
  const separator = model.indexOf("/");
  return separator > 0 ? model.slice(0, separator) : null;
}

function resolveBiller(env: Record<string, string>, provider: string | null): string {
  return provider === "openai"
    ? inferOpenAiCompatibleBiller(env, "openai") ?? "unknown"
    : provider ?? inferOpenAiCompatibleBiller(env, null) ?? "unknown";
}

function addWakeEnvironment(
  env: Record<string, string>,
  runId: string,
  context: Record<string, unknown>,
): void {
  env.WARDMOTE_RUN_ID = runId;
  const taskId = asString(context.taskId, "").trim() || asString(context.issueId, "").trim();
  const wakeReason = asString(context.wakeReason, "").trim();
  const wakeCommentId = asString(context.wakeCommentId, "").trim() || asString(context.commentId, "").trim();
  const approvalId = asString(context.approvalId, "").trim();
  const approvalStatus = asString(context.approvalStatus, "").trim();
  const linkedIssueIds = Array.isArray(context.issueIds)
    ? context.issueIds.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    : [];
  const issueWorkMode = readWardmoteIssueWorkModeFromContext(context);
  if (taskId) env.WARDMOTE_TASK_ID = taskId;
  if (wakeReason) env.WARDMOTE_WAKE_REASON = wakeReason;
  if (wakeCommentId) env.WARDMOTE_WAKE_COMMENT_ID = wakeCommentId;
  if (approvalId) env.WARDMOTE_APPROVAL_ID = approvalId;
  if (approvalStatus) env.WARDMOTE_APPROVAL_STATUS = approvalStatus;
  if (linkedIssueIds.length > 0) env.WARDMOTE_LINKED_ISSUE_IDS = linkedIssueIds.join(",");
  if (issueWorkMode) env.WARDMOTE_ISSUE_WORK_MODE = issueWorkMode;
}

export function buildOmpArgs(input: {
  config: Record<string, unknown>;
  context?: Record<string, unknown>;
  cwd?: string;
  systemPrompt: string;
  userPrompt: string;
  sessionDir: string;
  resumeSessionId: string | null;
  omitProfile: boolean;
  effectiveProfile: string | null;
  settingsOverlayPath: string | null;
  mcpExtensionPath: string | null;
  toolGuardExtensionPath: string | null;
  rpc: boolean;
}): string[] {
  const { config } = input;
  const args = input.rpc ? ["--mode", "rpc"] : ["--mode", "json", "-p"];
  const baseSystemPrompt = asString(config.systemPrompt, "").trim();
  if (baseSystemPrompt) args.push("--system-prompt", baseSystemPrompt);
  args.push("--append-system-prompt", input.systemPrompt);
  const model = asString(config.model, "").trim();
  const thinking = resolveOmpThinking(config, model);
  const profile = input.effectiveProfile ?? "";
  const smol = asString(config.smolModel, "").trim();
  const slow = asString(config.slowModel, "").trim();
  const plan = asString(config.planModel, "").trim();
  const modelCycle = stringList(config.modelCycle, true);
  const tools = stringList(config.tools, true);
  const skills = stringList(config.skills, true);
  const approvalMode = asString(config.approvalMode, "").trim();
  const noSession = asBoolean(config.noSession, false);

  if (model) args.push("--model", model);
  args.push(asBoolean(config.printThoughts, true) ? "--print-thoughts" : "--hide-thinking");
  if (thinking) args.push("--thinking", thinking);
  if (profile && !input.omitProfile) args.push("--profile", profile);
  if (smol) args.push("--smol", smol);
  if (slow) args.push("--slow", slow);
  if (plan) args.push("--plan", plan);
  if (modelCycle.length > 0) args.push("--models", modelCycle.join(","));
  if (asBoolean(config.noTools, false)) args.push("--no-tools");
  if (tools.length > 0) args.push("--tools", tools.join(","));
  if (skills.length > 0) args.push("--skills", skills.join(","));

  args.push(
    "--approval-mode",
    ["always-ask", "write", "yolo"].includes(approvalMode) ? approvalMode : "yolo",
  );

  if (asBoolean(config.advisor, false)) args.push("--advisor");
  const noPrewalk = asBoolean(config.noPrewalk, false);
  const prewalkInto = asString(config.prewalkInto, "").trim();
  if (noPrewalk) {
    args.push("--no-prewalk");
  } else {
    if (asBoolean(config.prewalk, false)) args.push("--prewalk");
    if (prewalkInto) args.push("--prewalk-into", prewalkInto);
  }
  if (asBoolean(config.allowHome, false)) args.push("--allow-home");
  const planYolo = asBoolean(config.planYolo, false);
  const planYoloInto = asString(config.planYoloInto, "").trim();
  if (planYolo) {
    args.push("--plan-yolo");
    if (planYoloInto) args.push("--plan-yolo-into", planYoloInto);
  }

  const maxTime = asString(config.maxTime, "").trim() || (asNumber(config.maxTime, 0) > 0 ? String(asNumber(config.maxTime, 0)) : "");
  if (maxTime) args.push("--max-time", maxTime);
  if (input.settingsOverlayPath) args.push("--config", input.settingsOverlayPath);
  for (const configFile of stringList(config.configFiles)) args.push("--config", configFile);
  if (input.mcpExtensionPath) args.push("--extension", input.mcpExtensionPath);
  if (input.toolGuardExtensionPath) args.push("--extension", input.toolGuardExtensionPath);
  for (const extension of stringList(config.extensions)) args.push("--extension", extension);
  for (const pluginDir of stringList(config.pluginDirs)) args.push("--plugin-dir", pluginDir);
  for (const hook of stringList(config.hooks)) args.push("--hook", hook);

  if (asBoolean(config.noExtensions, false)) args.push("--no-extensions");
  if (asBoolean(config.noSkills, false)) args.push("--no-skills");
  if (asBoolean(config.noRules, false)) args.push("--no-rules");
  if (asBoolean(config.noLsp, false)) args.push("--no-lsp");
  if (asBoolean(config.noPty, false)) args.push("--no-pty");
  if (asBoolean(config.noTitle, true)) args.push("--no-title");

  if (noSession) {
    args.push("--no-session");
  } else {
    args.push("--session-dir", input.sessionDir);
    if (input.resumeSessionId) args.push("--resume", input.resumeSessionId);
  }

  const primaryCwd = input.cwd ? path.resolve(input.cwd) : "";
  const addedDirs = new Set<string>();
  for (const dir of stringList(config.addDirs)) {
    const resolved = path.resolve(dir);
    if (resolved && resolved !== primaryCwd && !addedDirs.has(resolved)) {
      addedDirs.add(resolved);
      args.push("--add-dir=" + resolved);
    }
  }
  if (input.context && Array.isArray(input.context.wardmoteWorkspaces)) {
    for (const ws of input.context.wardmoteWorkspaces) {
      if (ws && typeof ws === "object" && !Array.isArray(ws)) {
        const wsCwd = asString((ws as Record<string, unknown>).cwd, "").trim();
        if (wsCwd) {
          const resolved = path.resolve(wsCwd);
          if (resolved && resolved !== primaryCwd && !addedDirs.has(resolved)) {
            addedDirs.add(resolved);
            args.push("--add-dir=" + resolved);
          }
        }
      }
    }
  }
  args.push(...stringList(config.extraArgs));
  if (!input.rpc) args.push(input.userPrompt);
  return args;
}

export const OMP_TODO_PROMPT_LINE =
  "For multi-step work, keep your plan in the todo tool; Wardmote shows it to the user live, so no separate checklist is needed.";

const OMP_HEARTBEAT_PROMPT_TEMPLATE =
  "You are agent {{agent.id}} ({{agent.name}}). Continue your Wardmote work under the execution contract in your system prompt.";

/** Local root under which each agent gets its default OMP session directory. */
export function defaultOmpSessionRoot() {
  return path.join(os.homedir(), ".omp", "wardmote", "sessions");
}

async function findOmpSessionFile(sessionDir: string, sessionId: string) {
  const entries = await fs.readdir(sessionDir).catch(() => [] as string[]);
  const match = entries.find((entry) => entry.endsWith(`${sessionId}.jsonl`));
  return match ? path.join(sessionDir, match) : null;
}

async function readOmpSessionBytes(
  sessionDir: string,
  sessionId: string | null,
) {
  if (!sessionId) return null;
  const file = await findOmpSessionFile(sessionDir, sessionId);
  if (!file) return null;
  const stats = await fs.stat(file).catch(() => null);
  return stats?.isFile() ? stats.size : null;
}

async function buildPrompts(input: {
  config: Record<string, unknown>;
  context: Record<string, unknown>;
  agent: AdapterExecutionContext["agent"];
  runId: string;
  resumedSession: boolean;
  cwd: string;
  wardmoteAccess: WardmoteAccessMode;
  assignedToolsCliEnv: string | null;
  historyTokenBudget: number | null;
  onLog: AdapterExecutionContext["onLog"];
}): Promise<{
  systemPrompt: string;
  userPrompt: string;
  promptMetrics: Record<string, number>;
  notes: string[];
  historyWindow: ContinuationHistoryWindow | null;
}> {
  const templateData = {
    agentId: input.agent.id,
    companyId: input.agent.companyId,
    runId: input.runId,
    company: { id: input.agent.companyId },
    agent: input.agent,
    run: { id: input.runId, source: "on_demand" },
    context: input.context,
  };
  const notes: string[] = [];
  const instructionsPath = asString(input.config.instructionsFilePath, "").trim();
  let instructions = "";
  let instructionsSource = "";
  if (instructionsPath) {
    const resolvedPath = path.resolve(input.cwd, instructionsPath);
    try {
      instructions = await fs.readFile(resolvedPath, "utf8");
      instructionsSource = `Your agent instructions in the system prompt were loaded from ${resolvedPath}. Resolve relative file references in them from ${path.dirname(resolvedPath)}/.`;
      notes.push(`Loaded agent instructions from ${resolvedPath}`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await input.onLog("stderr", `[wardmote] Warning: could not read agent instructions file "${resolvedPath}": ${reason}\n`);
      notes.push(`Configured instructionsFilePath ${resolvedPath}, but it could not be read.`);
    }
  }

  const contractTemplate = wardmoteAgentPromptTemplate(input.wardmoteAccess);
  const wardmoteContract = renderTemplate(contractTemplate, templateData);
  const systemPrompt = joinPromptSections([instructions, wardmoteContract, OMP_TODO_PROMPT_LINE, OMP_SUBAGENT_PROMPT_LINE]);
  const promptTemplate = asString(input.config.promptTemplate, OMP_HEARTBEAT_PROMPT_TEMPLATE);
  const bootstrapTemplate = asString(input.config.bootstrapPromptTemplate, "");
  const bootstrapPrompt = !input.resumedSession && bootstrapTemplate.trim()
    ? renderTemplate(bootstrapTemplate, templateData).trim()
    : "";
  const taskContextNote = selectWardmoteTaskMarkdown(input.context, { resumedSession: input.resumedSession });
  const windowed = input.historyTokenBudget !== null && !input.resumedSession
    ? windowWakeHistory(input.context.wardmoteWake, input.historyTokenBudget)
    : { wake: input.context.wardmoteWake, window: null };
  const wakePrompt = renderWardmoteWakePrompt(windowed.wake, {
    resumedSession: input.resumedSession,
    suppressIssueDescription: taskContextNote.length > 0,
    wardmoteAccess: input.wardmoteAccess,
    assignedToolsCliEnv: input.assignedToolsCliEnv,
  });
  const wakePayload = parseObject(input.context.wardmoteWake);
  const recoveryWake = Object.keys(parseObject(wakePayload.recovery)).length > 0 ||
    asString(wakePayload.reason, "").trim() === "source_scoped_recovery_action";
  const heartbeatPrompt = (
    (input.resumedSession && wakePrompt.length > 0) || recoveryWake
  )
    ? ""
    : renderTemplate(promptTemplate, templateData).trim();
  const sessionHandoff = asString(input.context.wardmoteSessionHandoffMarkdown, "").trim();
  const userPrompt = joinPromptSections([
    bootstrapPrompt,
    wakePrompt,
    sessionHandoff,
    taskContextNote,
    heartbeatPrompt,
    instructionsSource,
  ]);
  return {
    systemPrompt,
    userPrompt,
    promptMetrics: {
      systemPromptChars: systemPrompt.length,
      instructionsChars: instructions.length,
      promptChars: userPrompt.length,
      bootstrapPromptChars: bootstrapPrompt.length,
      wakePromptChars: wakePrompt.length,
      sessionHandoffChars: sessionHandoff.length,
      taskContextChars: taskContextNote.length,
      heartbeatPromptChars: heartbeatPrompt.length,
    },
    notes,
    historyWindow: windowed.window,
  };
}

export function applyOmpRuntimeToggleEnv(
  env: Record<string, string | undefined>,
  config: Record<string, unknown>,
): void {
  if (asBoolean(config.noPty, false)) env.PI_NO_PTY = "1";
  else delete env.PI_NO_PTY;
  if (asBoolean(config.noTitle, true)) env.PI_NO_TITLE = "1";
  else delete env.PI_NO_TITLE;
  env.OMP_MCP_STARTUP_TIMEOUT_MS = "0";
  env[OMP_FABRIC_AGENT_DEPTH_ENV] = OMP_FABRIC_AGENT_DEPTH_PIN;
}

export function applyRuntimeToolAccess(
  env: Record<string, string>,
  tools: AdapterExecutionContext["runtimeTools"],
  mcp: AdapterExecutionContext["runtimeMcp"],
): string {
  const sections: string[] = [];
  if (tools) {
    Object.assign(env, buildRuntimeToolsEnv(tools));
    sections.push(
      [
        "Wardmote runtime tools are delivered through the environment of this run.",
        "Bearer token: $WARDMOTE_RUNTIME_TOOLS_TOKEN (valid until $WARDMOTE_RUNTIME_TOOLS_EXPIRES_AT).",
        `Search connections: POST $WARDMOTE_RUNTIME_TOOLS_CONNECTIONS_SEARCH_URL`,
        `Request a connection: POST $WARDMOTE_RUNTIME_TOOLS_CONNECTION_REQUEST_URL`,
        `MCP endpoint: $WARDMOTE_RUNTIME_TOOLS_MCP_URL`,
        "Send the bearer token as the Authorization header. Never print the token.",
      ].join("\n"),
    );
  }
  const servers = mcp?.getServers() ?? [];
  if (servers.length > 0) {
    env.WARDMOTE_RUNTIME_MCP_SERVERS = JSON.stringify(
      servers.map((server) => ({ name: server.name, url: server.url, connectionId: server.connectionId })),
    );
    env.WARDMOTE_RUNTIME_MCP_TOKENS = JSON.stringify(
      Object.fromEntries(servers.map((server) => [server.name, server.token])),
    );
    sections.push(
      [
        `Wardmote provisioned ${servers.length} MCP server(s) for this run: ${servers.map((s) => s.name).join(", ")}.`,
        "Endpoints are in $WARDMOTE_RUNTIME_MCP_SERVERS and their bearer tokens in $WARDMOTE_RUNTIME_MCP_TOKENS, keyed by server name.",
        "OMP does not load these servers, so their tools are not in your tool list or in fabric `mcp.*`.",
        `Call them with "$${ASSIGNED_TOOLS_CLI_ENV}" [--server <name>] list | schema <tool> | call <tool> '<json arguments>' (default server ${WARDMOTE_ASSIGNED_MCP_SERVER_NAME}).`,
      ].join("\n"),
    );
  }
  return sections.join("\n\n");
}

export function applyPreparedOmpAgentEnvironment(
  env: Record<string, string>,
  prepared: PreparedOmpRuntimeConfig,
  agentDir: string | null = prepared.agentDir,
): void {
  if (agentDir) env.PI_CODING_AGENT_DIR = agentDir;
  if (!prepared.materialized && !(prepared.profileSpecified && prepared.profile === null)) return;
  env.OMP_PROFILE = "";
  env.PI_PROFILE = "";
}

export async function execute(ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> {
  const { runId, agent, runtime, config, context, onLog, onMeta, onSpawn, authToken } = ctx;
  const executionTarget = readAdapterExecutionTarget({
    executionTarget: ctx.executionTarget,
    legacyRemoteExecution: ctx.executionTransport?.remoteExecution,
  });
  const remote = adapterExecutionTargetIsRemote(executionTarget);
  const workspace = parseObject(context.wardmoteWorkspace);
  const workspaceCwd = asString(workspace.cwd, "").trim();
  const workspaceSource = asString(workspace.source, "");
  const configuredCwd = asString(config.cwd, "").trim();
  const useConfiguredInsteadOfAgentHome = workspaceSource === "agent_home" && configuredCwd.length > 0;
  const effectiveWorkspaceCwd = useConfiguredInsteadOfAgentHome ? "" : workspaceCwd;
  const cwd = effectiveWorkspaceCwd || configuredCwd || process.cwd();
  await ensureAbsoluteDirectory(cwd, { createIfMissing: true });

  const preparedConfig = await prepareOmpRuntimeConfig(config, { forceMaterialized: remote });
  const providerStop = createProviderStoppedBoundary(ctx.onProviderStopped);
  let restoreWorkspace: (() => Promise<void>) | null = null;
  let wardmoteBridge: AdapterExecutionTargetWardmoteBridgeHandle | null = null;
  let settingsOverlay: OmpSettingsOverlay | null = null;
  let mcpExtension: WardmoteMcpExtension | null = null;
  let toolGuardExtension: OmpToolGuardExtension | null = null;
  let pythonEnvBridge: OmpPythonEnvBridge | null = null;
  let assignedToolsCli: AssignedToolsCli | null = null;
  try {
    await ensureOmpSkills(config, preparedConfig.agentDir ?? undefined);

    const configuredEnv = parseObject(config.env);
    const env: Record<string, string> = buildWardmoteEnv(agent, { sameHost: !remote }, ctx.agentIdentity);
    addWakeEnvironment(env, runId, context);
    const workspaceHints = Array.isArray(context.wardmoteWorkspaces)
      ? context.wardmoteWorkspaces.filter(
          (value): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value),
        )
      : [];
    let effectiveExecutionCwd = executionTarget?.kind === "remote" ? executionTarget.remoteCwd : cwd;
    refreshWardmoteWorkspaceEnvForExecution({
      env,
      envConfig: {},
      workspaceCwd: effectiveWorkspaceCwd,
      workspaceSource,
      workspaceStrategy: asString(workspace.strategy, ""),
      workspaceId: asString(workspace.workspaceId, ""),
      workspaceRepoUrl: asString(workspace.repoUrl, ""),
      workspaceRepoRef: asString(workspace.repoRef, ""),
      workspaceBranch: asString(workspace.branch, ""),
      workspaceWorktreePath: asString(workspace.worktreePath, ""),
      workspaceHints,
      agentHome: asString(workspace.agentHome, ""),
      executionTargetIsRemote: remote,
      executionCwd: effectiveExecutionCwd,
    });
    for (const [key, value] of Object.entries(configuredEnv)) {
      if (typeof value !== "string") continue;
      if (isForbiddenConfigEnvKey(key)) continue;
      if (isWardmoteRuntimeEnvKey(key) && Object.hasOwn(env, key)) continue;
      env[key] = value;
    }
    if (!env.WARDMOTE_API_KEY && authToken) env.WARDMOTE_API_KEY = authToken;
    const runtimeToolGuidance = applyRuntimeToolAccess(env, ctx.runtimeTools, ctx.runtimeMcp);
    applyPreparedOmpAgentEnvironment(env, preparedConfig);

    const inheritedLocalEnv = stringsOnly(sanitizeInheritedWardmoteEnv(process.env));
    applyPreparedOmpAgentEnvironment(inheritedLocalEnv, preparedConfig, null);
    if (preparedConfig.materialized || (preparedConfig.profileSpecified && preparedConfig.profile === null)) {
      inheritedLocalEnv.OMP_PROFILE = "";
      inheritedLocalEnv.PI_PROFILE = "";
    }
    applyOmpRuntimeToggleEnv(env, config);
    applyOmpRuntimeToggleEnv(inheritedLocalEnv, config);
    const localRuntimeEnv = stringsOnly(ensurePathInEnv({ ...inheritedLocalEnv, ...env }));
    const targetEnv = remote ? stringsOnly(ensurePathInEnv(env)) : localRuntimeEnv;
    const command = resolveOmpCommand(config);
    const timeoutSec = resolveAdapterExecutionTargetTimeoutSec(
      executionTarget,
      asNumber(config.timeoutSec, 43200),
    );
    const graceSec = asNumber(config.graceSec, 20);

    await ensureAdapterExecutionTargetRuntimeCommandInstalled({
      runId,
      target: executionTarget,
      installCommand: ctx.runtimeCommandSpec?.installCommand,
      detectCommand: ctx.runtimeCommandSpec?.detectCommand ?? command,
      cwd,
      env: targetEnv,
      timeoutSec,
      graceSec,
      onLog,
    });
    await ensureAdapterExecutionTargetCommandResolvable(command, executionTarget, cwd, targetEnv, {
      installCommand: OMP_INSTALL_COMMAND,
      timeoutSec,
    });

    let runtimeRootDir: string | null = null;
    let executionConfig = config;
    if (remote) {
      await onLog(
        "stdout",
        `[wardmote] Syncing workspace and OMP runtime assets to ${describeAdapterExecutionTarget(executionTarget)}.\n`,
      );
      const preparedTarget = await prepareAdapterExecutionTargetRuntime({
        runId,
        target: executionTarget,
        adapterKey: "omp",
        workspaceLocalDir: cwd,
        timeoutSec,
        installCommand: ctx.runtimeCommandSpec?.installCommand ?? OMP_INSTALL_COMMAND,
        detectCommand: ctx.runtimeCommandSpec?.detectCommand ?? command,
        onProgress: (line) => onLog("stdout", line),
        onRuntimeProgress: ctx.onRuntimeProgress,
        assets: preparedConfig.agentDir
          ? [{ key: "agentDir", localDir: preparedConfig.agentDir, followSymlinks: true }]
          : [],
      });
      restoreWorkspace = () => preparedTarget.restoreWorkspace((line) => onLog("stdout", line));
      effectiveExecutionCwd = preparedTarget.workspaceRemoteDir ?? effectiveExecutionCwd;
      executionConfig = { ...rewriteRemoteConfigPaths(config, cwd, effectiveExecutionCwd), noSession: true };
      runtimeRootDir = preparedTarget.runtimeRootDir;
      applyPreparedOmpAgentEnvironment(env, preparedConfig, preparedTarget.assetDirs.agentDir ?? null);
      if (adapterExecutionTargetUsesManagedHome(executionTarget) && runtimeRootDir) env.HOME = runtimeRootDir;
      refreshWardmoteWorkspaceEnvForExecution({
        env,
        envConfig: {},
        workspaceCwd: effectiveWorkspaceCwd,
        workspaceSource,
        workspaceStrategy: asString(workspace.strategy, ""),
        workspaceId: asString(workspace.workspaceId, ""),
        workspaceRepoUrl: asString(workspace.repoUrl, ""),
        workspaceRepoRef: asString(workspace.repoRef, ""),
        workspaceBranch: asString(workspace.branch, ""),
        workspaceWorktreePath: asString(workspace.worktreePath, ""),
        workspaceHints,
        agentHome: asString(workspace.agentHome, ""),
        executionTargetIsRemote: true,
        executionCwd: effectiveExecutionCwd,
      });
      applyPreparedOmpAgentEnvironment(env, preparedConfig, preparedTarget.assetDirs.agentDir ?? null);
    }

    const runtimeTarget = overrideAdapterExecutionTargetRemoteCwd(executionTarget, effectiveExecutionCwd);
    if (remote && adapterExecutionTargetUsesWardmoteBridge(runtimeTarget)) {
      wardmoteBridge = await startAdapterExecutionTargetWardmoteBridge({
        runId,
        target: runtimeTarget,
        runtimeRootDir,
        adapterKey: "omp",
        timeoutSec,
        hostApiToken: env.WARDMOTE_API_KEY,
        hostApiUrl: env.WARDMOTE_API_URL,
        onLog,
      });
      if (wardmoteBridge) Object.assign(env, wardmoteBridge.env);
    }

    const omitProfile = preparedConfig.materialized || (preparedConfig.profileSpecified && preparedConfig.profile === null);
    const invocationEnv = remote ? stringsOnly(ensurePathInEnv(env)) : localRuntimeEnv;
    if (remote) applyPreparedOmpAgentEnvironment(invocationEnv, preparedConfig, env.PI_CODING_AGENT_DIR ?? null);
    const resolvedCommand = await resolveAdapterExecutionTargetCommandForLogs(
      command,
      runtimeTarget,
      cwd,
      invocationEnv,
    );
    const loggedEnv = buildInvocationEnvForLogs(env, {
      runtimeEnv: invocationEnv,
      includeRuntimeKeys: ["HOME"],
      resolvedCommand,
    });

    const runtimeParams = parseObject(runtime.sessionParams);
    const savedSessionId = asString(runtimeParams.sessionId, runtime.sessionId ?? "").trim();
    const savedCwd = asString(runtimeParams.cwd, "").trim();
    const savedSessionDir = asString(runtimeParams.sessionDir, "").trim();
    const savedRemoteExecution = parseObject(runtimeParams.remoteExecution);
    const ephemeralSession = asBoolean(executionConfig.noSession, false);
    const canResume = Boolean(
      !ephemeralSession &&
      savedSessionId &&
      (!savedCwd || executionCwdsMatch(savedCwd, effectiveExecutionCwd, remote)) &&
      adapterExecutionTargetSessionMatches(savedRemoteExecution, runtimeTarget),
    );
    if (savedSessionId && !canResume) {
      await onLog(
        "stdout",
        `[wardmote] OMP session "${savedSessionId}" does not match the current workspace or execution target; starting fresh.\n`,
      );
    }

    const configuredSessionDir = asString(executionConfig.sessionDir, "").trim();
    const defaultSessionDir = remote
      ? path.posix.join(
          runtimeRootDir ?? path.posix.join(effectiveExecutionCwd, ".wardmote-runtime", "omp"),
          "sessions",
          safePathSegment(agent.id),
        )
      : path.join(defaultOmpSessionRoot(), safePathSegment(agent.id));
    const sessionDir = canResume && savedSessionDir
      ? savedSessionDir
      : configuredSessionDir || defaultSessionDir;
    if (!ephemeralSession) {
      await ensureAdapterExecutionTargetDirectory(runId, runtimeTarget, sessionDir, {
        cwd,
        env: invocationEnv,
        timeoutSec: Math.min(timeoutSec || 15, 15),
        graceSec: Math.min(graceSec, 5),
        onLog,
        createIfMissing: true,
      });
    }

    settingsOverlay = await writeOmpSettingsOverlay({
      runId,
      target: runtimeTarget,
      remote,
      config: executionConfig,
      remoteRootDir: runtimeRootDir,
      cwd: remote ? effectiveExecutionCwd : cwd,
      env: invocationEnv,
      timeoutSec,
      graceSec,
    });

    const fallbackChain = ompFallbackChain(executionConfig);
    const rpcActive = ompRpcSteeringEnabled(executionConfig) && adapterExecutionTargetSupportsLiveStdin(runtimeTarget);
    const mcpToolsets = wardmoteMcpToolsets(executionConfig);
    const mcpEnabled = asBoolean(executionConfig.wardmoteMcp, true);
    const mcpTransport = wardmoteMcpTransport(executionConfig);
    const mcpCommand = remote || mcpTransport === "http"
      ? { command: WARDMOTE_MCP_BIN, args: ["--toolsets", mcpToolsets], source: "path" as const }
      : resolveWardmoteMcpServerCommand();
    const mcpApiKey = asString(invocationEnv.WARDMOTE_API_KEY, "").trim();
    const mcpEndpoint = wardmoteMcpEndpoint(asString(invocationEnv.WARDMOTE_API_URL, ""), mcpToolsets);
    let mcpProbe: WardmoteMcpProbe | null = null;
    if (mcpEnabled && mcpApiKey && (mcpTransport === "http" || !remote)) {
      mcpProbe = mcpTransport === "http"
        ? await probeWardmoteMcpEndpoint({
            url: mcpEndpoint,
            apiKey: mcpApiKey,
            runId: asString(invocationEnv.WARDMOTE_RUN_ID, runId),
          })
        : await probeWardmoteMcpServer({
            command: mcpCommand,
            env: { ...invocationEnv, [WARDMOTE_MCP_TOOLSETS_ENV]: mcpToolsets },
          });
      if (!mcpProbe.ok) {
        const source = mcpTransport === "http" ? mcpEndpoint : mcpCommand.command;
        const message = mcpProbe.credentialRejected
          ? `Wardmote MCP endpoint (${source}) rejected this run's credentials: ${mcpProbe.detail}`
          : `Wardmote MCP ${mcpTransport === "http" ? "endpoint" : "server"} (${source}) is unavailable: ${mcpProbe.detail}`;
        await onLog("stderr", `[wardmote] ${message}\n`);
        return {
          exitCode: 1,
          signal: null,
          timedOut: false,
          errorMessage: message,
          ...(mcpProbe.credentialRejected
            ? { errorCode: WARDMOTE_MCP_CREDENTIAL_CODE }
            : {
                errorCode: WARDMOTE_MCP_UNAVAILABLE_CODE,
                ...(mcpProbe.transient ? wardmoteMcpUnavailableRecovery() : {}),
              }),
          usageComplete: true,
          usageBasis: "per_run",
          costStatus: "unpriced",
          costUsd: null,
          sessionId: null,
          sessionParams: null,
          executionRecovery: { kind: "bootstrap", providerWorkStarted: false },
          resultJson: {
            capabilityManifest: rpcActive ? RPC_CAPABILITY_MANIFEST : CAPABILITY_MANIFEST,
            wardmoteMcp: {
              transport: mcpTransport,
              source,
              toolsets: mcpToolsets,
              detail: mcpProbe.detail,
              durationMs: mcpProbe.durationMs,
            },
          },
        };
      }
    }
    if (mcpEnabled && !mcpApiKey) {
      await onLog(
        "stderr",
        "[wardmote] Warning: this run carries no Wardmote API key, so the Wardmote MCP tools are not armed.\n",
      );
    }
    if (!mcpEnabled) {
      await onLog(
        "stderr",
        "[wardmote] Warning: wardmoteMcp is off for this agent. The agent has no Wardmote tools this run and cannot read issues, comment, or update status.\n",
      );
    }
    if (mcpApiKey) {
      mcpExtension = await writeWardmoteMcpExtension({
        runId,
        target: runtimeTarget,
        remote,
        enabled: mcpEnabled,
        transport: mcpTransport,
        toolsets: mcpToolsets,
        command: mcpCommand,
        env: invocationEnv,
        remoteRootDir: runtimeRootDir,
        cwd: remote ? effectiveExecutionCwd : cwd,
        timeoutSec,
        graceSec,
      });
    }
    toolGuardExtension = await writeOmpToolGuardExtension({
      runId,
      target: runtimeTarget,
      remote,
      env: invocationEnv,
      remoteRootDir: runtimeRootDir,
      cwd: remote ? effectiveExecutionCwd : cwd,
      timeoutSec,
      graceSec,
      profile: runToolProfile(context),
      fallbackHold: ompFallbackHold(executionConfig, asString(context.wardmotePrimaryModel, "").trim()),
    });
    pythonEnvBridge = await writeOmpPythonEnvBridge({
      runId,
      target: runtimeTarget,
      remote,
      env: invocationEnv,
      remoteRootDir: runtimeRootDir,
      cwd: remote ? effectiveExecutionCwd : cwd,
      timeoutSec,
      graceSec,
    });
    if (!remote) {
      invocationEnv.PYTHONPATH = prependPythonPath(pythonEnvBridge.dir, invocationEnv.PYTHONPATH, path.delimiter);
    }
    const runtimeMcpServers = ctx.runtimeMcp?.getServers() ?? [];
    if (runtimeMcpServers.length > 0) {
      assignedToolsCli = await writeAssignedToolsCli({
        runId,
        target: runtimeTarget,
        remote,
        env: invocationEnv,
        remoteRootDir: runtimeRootDir,
        cwd: remote ? effectiveExecutionCwd : cwd,
        timeoutSec,
        graceSec,
      });
      invocationEnv[ASSIGNED_TOOLS_CLI_ENV] = assignedToolsCli.path;
    }
    const assignedToolsCliEnv = runtimeMcpServers.some((server) => server.name === WARDMOTE_ASSIGNED_MCP_SERVER_NAME)
      ? ASSIGNED_TOOLS_CLI_ENV
      : null;
    const launchOmp = pythonEnvBridge.launch;
    const mcpArmed = mcpEnabled && mcpExtension !== null;
    const wardmoteAccess: WardmoteAccessMode = mcpArmed ? "mcp" : "rest";

    const historyWindows: Array<ContinuationHistoryWindow & { attempt: number; contextWindow: number | null }> = [];
    let contextWindowLookup: Promise<number | null> | null = null;
    const modelContextWindow = () => contextWindowLookup ??= remote
      ? Promise.resolve(null)
      : resolveOmpModelContextWindow(asString(executionConfig.model, ""), {
          command,
          cwd,
          env: invocationEnv,
          profile: preparedConfig.profile,
          configFiles: executionConfig.configFiles,
          extensions: executionConfig.extensions,
        });
    const buildRunPrompts = async (resumedSession: boolean, budget: number | null) => {
      const built = await buildPrompts({
        config: executionConfig,
        context,
        agent,
        runId,
        resumedSession,
        cwd,
        wardmoteAccess,
        assignedToolsCliEnv,
        historyTokenBudget: budget,
        onLog,
      });
      built.systemPrompt = joinPromptSections([
        built.systemPrompt,
        runtimeToolGuidance,
        mcpArmed
          ? wardmoteMcpGuidance(mcpToolsets, mcpProbe?.toolCount ?? null)
          : wardmoteRestGuidance(),
      ]);
      built.promptMetrics.systemPromptChars = built.systemPrompt.length;
      return built;
    };
    const recordHistoryWindow = async (built: Awaited<ReturnType<typeof buildRunPrompts>>, attempt: number) => {
      if (built.historyWindow) historyWindows.push({ attempt, contextWindow: await modelContextWindow(), ...built.historyWindow });
    };
    const initialHistoryBudget = !canResume && wakeHistoryTokens(context.wardmoteWake) > HISTORY_TOKENS_WITHOUT_WINDOW_LOOKUP
      ? historyTokenBudget(await modelContextWindow())
      : null;
    let prompts = await buildRunPrompts(canResume, initialHistoryBudget);
    await recordHistoryWindow(prompts, 0);
    const commandNotes = [
      ...preparedConfig.notes,
      ...prompts.notes,
      canResume ? `Resuming OMP session ${savedSessionId}` : `Using fresh OMP session directory ${sessionDir}`,
      ...(remote ? ["Remote execution uses an ephemeral OMP session; remote runtime directories are per run."] : []),
      rpcActive
        ? "OMP runs in RPC mode: the prompt travels on stdin and same-turn steering is available for this run."
        : "OMP runs in one-shot print mode; same-turn steering is unavailable for this run.",
      mcpArmed
        ? `Wardmote MCP server armed from ${mcpCommand.source === "path" ? WARDMOTE_MCP_BIN : mcpCommand.command} with toolsets ${mcpToolsets}${mcpProbe ? ` (${mcpProbe.toolCount ?? 0} tools, handshake ${mcpProbe.durationMs}ms)` : ""}`
        : mcpEnabled
          ? "Wardmote MCP server not armed: this run has no Wardmote API key."
          : "Wardmote MCP server disabled by adapter configuration; the agent has no Wardmote tools this run.",
    ];

    const runAttempt = async (resumeSessionId: string | null): Promise<ProcessAttempt> => {
      const args = buildOmpArgs({
        config: executionConfig,
        context,
        cwd,
        systemPrompt: prompts.systemPrompt,
        userPrompt: prompts.userPrompt,
        sessionDir,
        resumeSessionId,
        omitProfile,
        effectiveProfile: preparedConfig.profile,
        settingsOverlayPath: settingsOverlay?.path ?? null,
        mcpExtensionPath: mcpExtension?.path ?? null,
        toolGuardExtensionPath: toolGuardExtension?.path ?? null,
        rpc: rpcActive,
      });
      if (onMeta) {
        await onMeta({
          adapterType: "omp_local",
          command: resolvedCommand,
          cwd: effectiveExecutionCwd,
          commandArgs: rpcActive
            ? args
            : args.map((value, index) => index === args.length - 1 ? `<prompt ${prompts.userPrompt.length} chars>` : value),
          commandNotes,
          env: loggedEnv,
          prompt: prompts.userPrompt,
          promptMetrics: prompts.promptMetrics,
          context,
        });
      }

      let stdoutBuffer = "";
      let reporterFailed = false;
      let logQueue = Promise.resolve();
      const queueLog = (stream: "stdout" | "stderr", chunk: string): Promise<void> => {
        logQueue = logQueue.then(() => onLog(stream, chunk)).catch(() => {});
        return logQueue;
      };
      const reporter = createOmpProgressReporter(ctx.onRuntimeProgress, ctx.onEvent);
      const accumulator = createOmpOutputAccumulator();
      const fallbackTracker = fallbackChain
        ? createOmpModelFallbackTracker({
            primary: asString(context.wardmotePrimaryModel, "").trim() || fallbackChain.key,
            start: fallbackChain.key,
            emit: ctx.onEvent,
          })
        : null;
      const ingestLine = async (line: string): Promise<void> => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const event = parseOmpJsonLine(trimmed);
        accumulator.push(trimmed, event);
        await fallbackTracker?.ingest(event);
        try {
          await reporter.ingest(trimmed, event);
        } catch {
          reporterFailed = true;
        }
      };
      let mcpConnectFailed = false;
      let mcpConnectTransient = false;
      const connectFailureDetector = createMcpConnectFailureDetector();
      let stdoutTranscript = "";
      const bufferedOnLog = async (stream: "stdout" | "stderr", chunk: string): Promise<void> => {
        const connectFailure = mcpArmed && !mcpConnectFailed ? connectFailureDetector.push(stream, chunk) : null;
        if (connectFailure !== null) {
          mcpConnectFailed = true;
          mcpConnectTransient = WARDMOTE_MCP_TRANSIENT_FAILURE_RE.test(connectFailure);
          await queueLog(
            "stderr",
            "[wardmote] The Wardmote MCP server did not connect, so the agent has no Wardmote tools. Stopping the run.\n",
          );
          triggerProcessAbort();
        }
        if (stream === "stderr") {
          await queueLog(stream, chunk);
          return;
        }
        stdoutBuffer += chunk;
        let newline = stdoutBuffer.indexOf("\n");
        while (newline >= 0) {
          const completeLine = stdoutBuffer.slice(0, newline + 1);
          stdoutBuffer = stdoutBuffer.slice(newline + 1);
          await queueLog("stdout", completeLine);
          await ingestLine(completeLine);
          stdoutTranscript = appendWithCap(stdoutTranscript, completeLine, RESULT_TRANSCRIPT_MAX_CHARS);
          newline = stdoutBuffer.indexOf("\n");
        }
      };

      let spawnedPgid: number | null = null;
      let spawnedPid: number | null = null;
      let abortHandler: (() => void) | null = null;

      const handleSpawn = async (meta: { pid: number; processGroupId: number | null; startedAt: string }) => {
        spawnedPid = meta.pid;
        spawnedPgid = meta.processGroupId;
        if (onSpawn) await onSpawn(meta);
        if (ctx.signal?.aborted) {
          triggerProcessAbort();
        }
      };

      const triggerProcessAbort = () => {
        try {
          if (spawnedPgid && spawnedPgid > 0) {
            process.kill(-spawnedPgid, "SIGINT");
          } else if (spawnedPid && spawnedPid > 0) {
            process.kill(spawnedPid, "SIGINT");
          }
        } catch {
        }
      };

      if (ctx.signal) {
        abortHandler = () => triggerProcessAbort();
        if (ctx.signal.aborted) {
          triggerProcessAbort();
        } else {
          ctx.signal.addEventListener("abort", abortHandler, { once: true });
        }
      }

      await ctx.onCancellationReady?.();

      let proc;
      let rpcSessionId: string | null = null;
      let rpcPromptError: string | null = null;
      let rpcProtocolVersion: number | null = null;
      const steerSession = rpcActive ? createOmpRpcSteerSession() : null;
      const releaseSteerTarget = steerSession
        ? registerAdapterSteerTarget(runId, steerSession)
        : null;
      const consumeAccounting = createOmpJsonlParser();
      let retainedAccounting: OmpAccounting = consumeAccounting("");
      const accountingLog = createUsageCheckpointLog(bufferedOnLog, ctx.onUsage ?? undefined, stdout => {
        retainedAccounting = consumeAccounting(stdout);
        const parsed = retainedAccounting;
        const provider = parsed.provider ?? configuredModelProvider(asString(executionConfig.model, "").trim());
        const model = parsed.model ?? (asString(executionConfig.model, "").trim() || null);
        const hasCompleteAccounting = parsed.usageComplete || parsed.costUsd != null;
        return {
          usage: parsed.usageReported ? (parsed.usage ?? undefined) : undefined,
          usageBasis: "per_run",
          provider,
          biller: resolveBiller(invocationEnv, provider),
          billingType: "unknown",
          model,
          costUsd: parsed.costUsd,
          costStatus: hasCompleteAccounting ? undefined : "unpriced",
          complete: parsed.usageComplete,
        };
      });
      const launch = launchOmp(command, args);
      try {
        if (rpcActive && steerSession) {
          const rpcRun = await runOmpRpcSession({
            runId,
            command: launch.command,
            args: launch.args,
            cwd,
            env: invocationEnv,
            timeoutSec,
            graceSec,
            prompt: prompts.userPrompt,
            runtimeTarget,
            onLog: accountingLog,
            onSpawn: handleSpawn,
            onRuntimeProgress: ctx.onRuntimeProgress,
            session: steerSession,
            onProcessStopped: providerStop.beginInvocation(),
          });
          proc = rpcRun.proc;
          if (rpcRun.sessionId) rpcSessionId = rpcRun.sessionId;
          rpcPromptError = rpcRun.promptError;
          rpcProtocolVersion = rpcRun.protocolVersion;
        } else {
          proc = await runAdapterExecutionTargetProcess(runId, runtimeTarget, launch.command, launch.args, {
            onProcessStopped: providerStop.beginInvocation(),
            cwd,
            env: invocationEnv,
            timeoutSec,
            graceSec,
            onSpawn: handleSpawn,
            onRuntimeProgress: ctx.onRuntimeProgress,
            onLog: accountingLog,
            runLogTail: wardmoteBridge?.runLogTail,
          });
        }
        if (stdoutBuffer) {
          await queueLog("stdout", stdoutBuffer);
          await ingestLine(stdoutBuffer);
        }
        await logQueue;
        await accountingLog.flush();
        await accountingLog.flush({
          complete: proc.exitCode === 0 && !proc.timedOut && !proc.signal
            && (retainedAccounting.usageComplete || retainedAccounting.costUsd != null),
        });
      } finally {
        releaseSteerTarget?.();
        if (ctx.signal && abortHandler) {
          ctx.signal.removeEventListener("abort", abortHandler);
        }
        try {
          await reporter.flush();
        } catch {
          reporterFailed = true;
        }
      }
      return {
        proc,
        parsed: accumulator.result(),
        pendingToolCount: reporter.pendingToolCount(),
        sawProviderWork: reporter.sawProviderWork(),
        reporterFailed,
        mcpConnectFailed,
        mcpConnectTransient,
        rpcSessionId,
        rpcPromptError,
        rpcProtocolVersion,
        stdoutTranscript,
        modelFallback: fallbackTracker?.snapshot() ?? null,
        accounting: retainedAccounting,
      };
    };

    const toResult = (
      attempt: ProcessAttempt,
      retriedFresh: boolean,
      priorAttempt?: ProcessAttempt,
    ): AdapterExecutionResult => {
      const parsedError = attempt.parsed.errors.find((error) => error.trim()) ?? "";
      const rpcPromptError = attempt.rpcPromptError ?? "";
      const stderrLine = firstNonEmptyLine(attempt.proc.stderr);
      const processExitCode = attempt.proc.exitCode ?? (attempt.proc.signal ? 1 : 0);
      const effectiveExitCode = processExitCode === 0 && (parsedError || rpcPromptError) ? 1 : processExitCode;
      const resolvedSessionId = ephemeralSession
        ? null
        : attempt.rpcSessionId
          ?? attempt.parsed.sessionId
          ?? (!retriedFresh ? savedSessionId || null : null);
      const remoteExecution = remote ? adapterExecutionTargetSessionIdentity(runtimeTarget) : null;
      const sessionParams = resolvedSessionId
        ? {
            sessionId: resolvedSessionId,
            cwd: effectiveExecutionCwd,
            sessionDir,
            ...(remoteExecution ? { remoteExecution } : {}),
          }
        : null;
      const provider = attempt.parsed.provider ?? configuredModelProvider(asString(executionConfig.model, "").trim());
      const model = attempt.parsed.model ?? (asString(executionConfig.model, "").trim() || null);
      const mcpFailure = attempt.mcpConnectFailed
        ? `Wardmote MCP server "${WARDMOTE_MCP_SERVER_NAME}" failed to connect; the agent had no Wardmote tools.`
        : "";
      const fallbackError = mcpFailure || rpcPromptError || parsedError || stderrLine || `OMP exited with code ${effectiveExitCode}.`;
      const failed = effectiveExitCode !== 0 || attempt.proc.timedOut || attempt.mcpConnectFailed;
      const classification = failed
        ? classifyOmpFailure({
            parsedError: rpcPromptError || parsedError,
            stderr: attempt.proc.stderr,
            timedOut: attempt.proc.timedOut,
            exitCode: effectiveExitCode,
            signal: attempt.proc.signal,
          })
        : { errorCode: null, errorFamily: null, retryNotBefore: null };
      const failureContract = attempt.mcpConnectFailed
        ? {
            errorCode: WARDMOTE_MCP_UNAVAILABLE_CODE,
            errorFamily: null,
            retryNotBefore: null,
            ...(attempt.mcpConnectTransient ? wardmoteMcpUnavailableRecovery() : {}),
          }
        : classification;
      const cancelled = ctx.signal?.aborted === true && (failed || attempt.proc.signal !== null);
      const executionRecovery = cancelled && resolvedSessionId && attempt.pendingToolCount === 0
        ? { kind: "interrupted", providerStopped: true, sessionPreserved: true, actionOutcomes: "settled" } as const
        : !attempt.sawProviderWork && failed
          ? { kind: "bootstrap", providerWorkStarted: false } as const
          : null;
      const accounting = attempt.accounting;
      const hasCompleteAccounting = accounting.usageComplete || accounting.costUsd != null;
      const usageComplete = accounting.usageReported && hasCompleteAccounting
        && !attempt.proc.timedOut && !attempt.proc.signal && attempt.proc.exitCode === 0;
      const result: AdapterExecutionResult & { usageBasis: "per_run" } = {
        exitCode: effectiveExitCode,
        signal: attempt.proc.signal,
        timedOut: attempt.proc.timedOut,
        errorMessage: attempt.proc.timedOut
          ? `Timed out after ${timeoutSec}s`
          : failed
            ? fallbackError
            : null,
        ...(failureContract.errorCode ? { errorCode: failureContract.errorCode } : {}),
        ...(failureContract.errorFamily ? { errorFamily: failureContract.errorFamily } : {}),
        ...(failureContract.retryNotBefore ? { retryNotBefore: failureContract.retryNotBefore } : {}),
        ...(executionRecovery ? { executionRecovery } : {}),
        usage: accounting.usageReported ? (accounting.usage ?? undefined) : undefined,
        usageComplete,
        usageBasis: "per_run",
        sessionId: resolvedSessionId,
        sessionParams,
        sessionDisplayId: resolvedSessionId,
        provider,
        biller: resolveBiller(invocationEnv, provider),
        model,
        billingType: "unknown",
        costUsd: accounting.costUsd,
        ...(accounting.costUsd != null && accounting.costUsd > 0 ? { cacheAdjustedCostUsd: accounting.costUsd } : {}),
        ...(hasCompleteAccounting ? {} : { costStatus: "unpriced" as const }),
        summary: attempt.parsed.finalMessage ?? attempt.parsed.messages.at(-1) ?? null,
        clearSession: retriedFresh && !resolvedSessionId,
        resultJson: {
          ...(executionRecovery?.kind === "interrupted"
            ? { executionCancellation: { state: "acknowledged" } }
            : {}),
          ...(attempt.modelFallback ? { modelFallback: attempt.modelFallback } : {}),
          ...(historyWindows.length > 0 ? { historyWindows } : {}),
          stdout: attempt.stdoutTranscript,
          stderr: attempt.proc.stderr,
          errors: rpcPromptError ? [...attempt.parsed.errors, rpcPromptError] : attempt.parsed.errors,
          toolCalls: attempt.parsed.toolCalls.map(boundToolCallForResult),
          unknownLines: attempt.parsed.unknownLines,
          ...(attempt.reporterFailed ? { progressReporterFailed: true } : {}),
          capabilityManifest: rpcActive ? RPC_CAPABILITY_MANIFEST : CAPABILITY_MANIFEST,
          ...(rpcActive
            ? { ompTransport: { mode: "rpc", protocolVersion: attempt.rpcProtocolVersion } }
            : {}),
          ...(priorAttempt
            ? {
                staleSessionAttempt: {
                  stdout: priorAttempt.proc.stdout,
                  stderr: priorAttempt.proc.stderr,
                },
              }
            : {}),
        },
      };
      return result;
    };

    const attachSessionBytes = async (result: AdapterExecutionResult) => {
      result.sessionBytes = await readOmpSessionBytes(
        sessionDir,
        result.sessionId ?? null,
      );
      return result;
    };

    const initial = await runAttempt(canResume ? savedSessionId : null);
    const initialFailed = attemptFailed(initial);
    if (
      canResume &&
      initialFailed &&
      isOmpUnknownSessionError(initial.proc.stdout, initial.proc.stderr)
    ) {
      await onLog(
        "stdout",
        `[wardmote] OMP session "${savedSessionId}" is unavailable; retrying once with a fresh session.\n`,
      );
      const retry = await runAttempt(null);
      return attachSessionBytes(toResult(retry, true, initial));
    }
    if (initialFailed && !ctx.signal?.aborted && attemptFailureFamily(initial) === "prompt_too_long") {
      const baseBudget = historyTokenBudget(await modelContextWindow());
      let latest = initial;
      let sentHistoryTokens = canResume
        ? null
        : prompts.historyWindow?.historyTokensAfter ?? wakeHistoryTokens(context.wardmoteWake);
      for (let retry = 1; retry <= PROMPT_TOO_LONG_RETRIES; retry += 1) {
        const budget = sentHistoryTokens === null ? baseBudget : Math.floor(Math.min(baseBudget, sentHistoryTokens) / 2);
        const nextPrompts = await buildRunPrompts(false, budget);
        const nextHistoryTokens = nextPrompts.historyWindow?.historyTokensAfter ?? wakeHistoryTokens(context.wardmoteWake);
        if (sentHistoryTokens !== null && nextHistoryTokens >= sentHistoryTokens) break;
        await onLog(
          "stdout",
          `[wardmote] The provider rejected the prompt as too long; retrying on a fresh session with about ${nextHistoryTokens} history tokens (budget ${budget}, retry ${retry}/${PROMPT_TOO_LONG_RETRIES}).\n`,
        );
        prompts = nextPrompts;
        await recordHistoryWindow(prompts, retry);
        sentHistoryTokens = nextHistoryTokens;
        latest = await runAttempt(null);
        if (ctx.signal?.aborted || !attemptFailed(latest) || attemptFailureFamily(latest) !== "prompt_too_long") break;
      }
      return attachSessionBytes(latest === initial ? toResult(initial, false) : toResult(latest, true, initial));
    }
    if (initialFailed && !ctx.signal?.aborted && attemptFailureFamily(initial) === "provider_request_rejected") {
      await onLog(
        "stdout",
        "[wardmote] The provider rejected the request as invalid; the same session would resend the rejected content, so retrying once with a fresh session.\n",
      );
      const retry = await runAttempt(null);
      return attachSessionBytes(toResult(retry, true, initial));
    }
    return attachSessionBytes(toResult(initial, false));
  } finally {
    try {
      try {
        await providerStop.collectBeforeRestore();
      } finally {
        await Promise.all([
          wardmoteBridge?.stop(),
          restoreWorkspace?.(),
        ]);
      }
    } finally {
      await settingsOverlay?.cleanup().catch(() => {});
      await mcpExtension?.cleanup().catch(() => {});
      await toolGuardExtension?.cleanup().catch(() => {});
      await pythonEnvBridge?.cleanup().catch(() => {});
      await assignedToolsCli?.cleanup().catch(() => {});
      await preparedConfig.cleanup();
    }
  }
}
