import fs from "node:fs/promises";
import path from "node:path";
import {
  isPathInsideTempRoots,
  makeTempDir,
  resolveTempFallbackRoot,
  type TempDirFallbackReason,
  type TempDirOptions,
} from "@tickernelz/wardmote-adapter-utils/temp-space";
import { resolveWardmoteInstanceRootForAdapter } from "@tickernelz/wardmote-adapter-utils/server-utils";

export const HEARTBEAT_RUN_SCRATCH_MARKER = ".wardmote-run-scratch.json";

export interface HeartbeatRunScratchMetadata {
  version: 1;
  companyId: string;
  agentId: string;
  runId: string;
  issueId: string | null;
  issueIdentifier: string | null;
  createdAt: string;
  instanceRoot?: string;
}

export interface HeartbeatRunScratch {
  dir: string;
  tempDir: string;
  markerPath: string;
  metadata: HeartbeatRunScratchMetadata;
  fallback: TempDirFallbackReason | null;
}

export interface HeartbeatRunScratchEnvResult {
  env: Record<string, string>;
  tempKeysApplied: string[];
}

export type HeartbeatRunScratchCleanupResult =
  | { removed: true; dir: string }
  | { removed: false; dir: string; reason: "missing" | "unmarked" | "owner_mismatch" | "process_group_alive" };

const TEMP_ENV_KEYS = ["TMPDIR", "TEMP", "TMP"] as const;
export const SCRATCH_DIR_PREFIX = "pcr-";
export const RUNTIME_TEMP_DIR_PREFIX = "pctmp-";
const RUN_SEGMENT_CHARS = 8;

function runPathSegment(runId: string): string {
  const normalized = runId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, RUN_SEGMENT_CHARS);
  return normalized || "run";
}

export async function readHeartbeatRunScratchMarker(dir: string) {
  return readMarker(path.join(dir, HEARTBEAT_RUN_SCRATCH_MARKER));
}

async function readMarker(markerPath: string): Promise<HeartbeatRunScratchMetadata | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(markerPath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    if (
      rec.version !== 1 ||
      typeof rec.companyId !== "string" ||
      typeof rec.agentId !== "string" ||
      typeof rec.runId !== "string" ||
      typeof rec.createdAt !== "string"
    ) {
      return null;
    }
    return {
      version: 1,
      companyId: rec.companyId,
      agentId: rec.agentId,
      runId: rec.runId,
      issueId: typeof rec.issueId === "string" ? rec.issueId : null,
      issueIdentifier: typeof rec.issueIdentifier === "string" ? rec.issueIdentifier : null,
      createdAt: rec.createdAt,
      ...(typeof rec.instanceRoot === "string" ? { instanceRoot: rec.instanceRoot } : {}),
    };
  } catch {
    return null;
  }
}

export async function prepareHeartbeatRunScratch(input: {
  companyId: string;
  agentId: string;
  runId: string;
  issueId?: string | null;
  issueIdentifier?: string | null;
  now?: Date;
  tempDirOptions?: TempDirOptions;
}): Promise<HeartbeatRunScratch> {
  const segment = runPathSegment(input.runId);
  const metadata: HeartbeatRunScratchMetadata = {
    version: 1,
    companyId: input.companyId,
    agentId: input.agentId,
    runId: input.runId,
    issueId: input.issueId ?? null,
    issueIdentifier: input.issueIdentifier ?? null,
    createdAt: (input.now ?? new Date()).toISOString(),
    instanceRoot: resolveWardmoteInstanceRootForAdapter(),
  };
  const serialized = `${JSON.stringify(metadata, null, 2)}\n`;
  const writeMarker = (dir: string) =>
    fs.writeFile(path.join(dir, HEARTBEAT_RUN_SCRATCH_MARKER), serialized, { mode: 0o600 });
  const scratch = await makeTempDir(`${SCRATCH_DIR_PREFIX}${segment}-`, writeMarker, {
    primaryRoot: resolveTempFallbackRoot(),
    ...input.tempDirOptions,
  });
  try {
    const temp = await makeTempDir(`${RUNTIME_TEMP_DIR_PREFIX}${segment}-`, writeMarker, input.tempDirOptions);
    return {
      dir: scratch.dir,
      tempDir: temp.dir,
      markerPath: path.join(scratch.dir, HEARTBEAT_RUN_SCRATCH_MARKER),
      metadata,
      fallback: scratch.fallback ?? temp.fallback,
    };
  } catch (error) {
    await fs.rm(scratch.dir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export function buildHeartbeatRunScratchEnv(
  existingEnv: Record<string, unknown>,
  scratch: HeartbeatRunScratch,
): HeartbeatRunScratchEnvResult {
  const env: Record<string, string> = {
    WARDMOTE_RUN_SCRATCH_DIR: scratch.dir,
    WARDMOTE_TASK_SCRATCH_DIR: scratch.dir,
    WARDMOTE_SCRATCH_DIR: scratch.dir,
    WARDMOTE_TMPDIR: scratch.tempDir,
  };
  const tempKeysApplied: string[] = [];
  for (const key of TEMP_ENV_KEYS) {
    const existing = existingEnv[key];
    if (typeof existing === "string" && existing.trim().length > 0) continue;
    env[key] = scratch.tempDir;
    tempKeysApplied.push(key);
  }
  return { env, tempKeysApplied };
}

async function removeOwnedScratchDir(input: {
  dir: string;
  ownedBy: HeartbeatRunScratchMetadata;
  prefixes: readonly string[];
}): Promise<"removed" | "missing" | "unmarked" | "owner_mismatch"> {
  const dir = path.resolve(input.dir);
  if (!isPathInsideTempRoots(dir)) return "unmarked";
  const name = path.basename(dir);
  if (!input.prefixes.some((prefix) => name.startsWith(prefix))) return "unmarked";
  try {
    const stats = await fs.stat(dir);
    if (!stats.isDirectory()) return "missing";
  } catch {
    return "missing";
  }

  const marker = await readMarker(path.join(dir, HEARTBEAT_RUN_SCRATCH_MARKER));
  if (!marker) return "unmarked";
  if (
    marker.companyId !== input.ownedBy.companyId ||
    marker.agentId !== input.ownedBy.agentId ||
    marker.runId !== input.ownedBy.runId
  ) {
    return "owner_mismatch";
  }

  await fs.rm(dir, { recursive: true, force: true });
  return "removed";
}

export async function cleanupHeartbeatRunScratch(input: {
  scratch: HeartbeatRunScratch;
  processGroupId?: number | null;
  isProcessGroupAlive?: (processGroupId: number | null | undefined) => boolean;
}): Promise<HeartbeatRunScratchCleanupResult> {
  const dir = path.resolve(input.scratch.dir);
  if (input.isProcessGroupAlive?.(input.processGroupId) === true) {
    return { removed: false, dir, reason: "process_group_alive" };
  }

  const outcome = await removeOwnedScratchDir({
    dir,
    ownedBy: input.scratch.metadata,
    prefixes: [SCRATCH_DIR_PREFIX],
  });
  await removeOwnedScratchDir({
    dir: input.scratch.tempDir,
    ownedBy: input.scratch.metadata,
    prefixes: [RUNTIME_TEMP_DIR_PREFIX],
  });

  if (outcome === "removed") return { removed: true, dir };
  return { removed: false, dir, reason: outcome };
}
