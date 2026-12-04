import { statfsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { agents, heartbeatRuns, issues, type Db } from "@tickernelz/wardmote-db";
import { HEARTBEAT_RUN_STATUSES, type DiskGuardConfig } from "@tickernelz/wardmote-shared";
import { resolveWardmoteInstanceRootForAdapter } from "@tickernelz/wardmote-adapter-utils/server-utils";
import { readTempOwnerMarker, resolveTempFallbackRoot } from "@tickernelz/wardmote-adapter-utils/temp-space";
import { logger } from "../middleware/logger.js";
import { logActivity } from "./activity-log.js";
import { isProcessGroupAlive } from "./local-service-supervisor.js";
import { RUNTIME_TEMP_DIR_PREFIX, SCRATCH_DIR_PREFIX, readHeartbeatRunScratchMarker } from "./run-scratch.js";

const GB = 1024 ** 3;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const TOP_CONSUMER_COUNT = 10;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OWNED_PREFIXES = [SCRATCH_DIR_PREFIX, RUNTIME_TEMP_DIR_PREFIX, "wardmote-"];
const ACTIVE_RUN_STATUSES = new Set<string>(["queued", "running"]);
const KNOWN_RUN_STATUSES = new Set<string>(HEARTBEAT_RUN_STATUSES);

export type TempSpaceLevel = "ok" | "warning";

/** An unknown status stays live so a new lifecycle state never loses its scratch by accident. */
export function isTempOwnerRunFinished(status: string): boolean {
  return KNOWN_RUN_STATUSES.has(status) && !ACTIVE_RUN_STATUSES.has(status);
}

export type TempRunState = {
  status: string;
  finishedAt: Date | null;
  processGroupId: number | null;
  agentName: string | null;
  issueIdentifier: string | null;
};

export type TempDirOwner = {
  runId: string;
  instanceRoot: string | null;
  issueIdentifier: string | null;
};

export type TempSweepResult = {
  at: string;
  scanned: number;
  removed: number;
  removedBytes: number;
  live: number;
  unowned: number;
  foreign: number;
};

export type TempConsumer = {
  path: string;
  bytes: number;
  runId: string | null;
  agentName: string | null;
  issueIdentifier: string | null;
  live: boolean;
  overRunLimit: boolean;
};

export type TempSpaceStatus = {
  level: TempSpaceLevel;
  path: string;
  freeBytes: number;
  totalBytes: number;
  usedPercent: number;
  checkedAt: string;
  topConsumers: TempConsumer[];
  lastSweep: TempSweepResult | null;
};

type TempGuardConfig = Pick<
  DiskGuardConfig,
  "enabled" | "intervalMinutes" | "tempWarnUsedPercent" | "tempWarnFreeGb" | "tempRunMaxGb" | "tempSweepIntervalMinutes"
>;

type SpaceReading = { freeBytes: number; totalBytes: number };

export type LoadTempRuns = (runIds: string[]) => Promise<Map<string, TempRunState>>;

export function assessTempSpace(reading: SpaceReading, config: Pick<TempGuardConfig, "tempWarnUsedPercent" | "tempWarnFreeGb">): TempSpaceLevel {
  if (reading.totalBytes <= 0) return "ok";
  const usedPercent = ((reading.totalBytes - reading.freeBytes) / reading.totalBytes) * 100;
  const warnFreeBytes = Math.min(config.tempWarnFreeGb * GB, reading.totalBytes / 2);
  return usedPercent > config.tempWarnUsedPercent || reading.freeBytes < warnFreeBytes ? "warning" : "ok";
}

function formatBytes(bytes: number) {
  return bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

export function describeTempSpace(status: Pick<TempSpaceStatus, "level" | "path" | "freeBytes" | "totalBytes" | "usedPercent" | "topConsumers">) {
  const space = `${formatBytes(status.freeBytes)} free of ${formatBytes(status.totalBytes)} (${status.usedPercent.toFixed(1)}% used) on ${status.path}`;
  if (status.level === "ok") return `Temporary space back to normal: ${space}.`;
  const users = status.topConsumers.slice(0, 5).map((consumer) => {
    const owner = [consumer.agentName, consumer.issueIdentifier, consumer.runId ? `run ${consumer.runId.slice(0, 8)}` : null]
      .filter(Boolean)
      .join(", ");
    return `${path.basename(consumer.path)} ${formatBytes(consumer.bytes)}${owner ? ` (${owner})` : ""}`;
  });
  return `Temporary space is running low: ${space}. Runs fall back to disk when it fills.${users.length > 0 ? ` Largest users: ${users.join("; ")}.` : ""}`;
}

export async function measurePathBytes(target: string): Promise<number> {
  let total = 0;
  const stack = [target];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let stats;
    try {
      stats = await fs.lstat(current);
    } catch {
      continue;
    }
    total += stats.blocks * 512;
    if (!stats.isDirectory()) continue;
    try {
      for (const name of await fs.readdir(current)) stack.push(path.join(current, name));
    } catch {
      continue;
    }
  }
  return total;
}

async function readOwner(dir: string): Promise<TempDirOwner | null> {
  const name = path.basename(dir);
  if (name.startsWith(SCRATCH_DIR_PREFIX) || name.startsWith(RUNTIME_TEMP_DIR_PREFIX)) {
    const marker = await readHeartbeatRunScratchMarker(dir);
    if (marker) return { runId: marker.runId, instanceRoot: marker.instanceRoot ?? null, issueIdentifier: marker.issueIdentifier };
  }
  const owner = await readTempOwnerMarker(dir);
  return owner ? { runId: owner.runId, instanceRoot: owner.instanceRoot, issueIdentifier: null } : null;
}

async function listEntries(roots: string[], ownedOnly: boolean) {
  const entries: Array<{ path: string; isDirectory: boolean; mtimeMs: number }> = [];
  for (const root of new Set(roots.map((value) => path.resolve(value)))) {
    let names: string[];
    try {
      names = await fs.readdir(root);
    } catch {
      continue;
    }
    for (const name of names) {
      if (ownedOnly && !OWNED_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
      const entryPath = path.join(root, name);
      try {
        const stats = await fs.lstat(entryPath);
        if (ownedOnly && !stats.isDirectory()) continue;
        entries.push({ path: entryPath, isDirectory: stats.isDirectory(), mtimeMs: stats.mtimeMs });
      } catch {
        continue;
      }
    }
  }
  return entries;
}

async function loadOwners(dirs: string[]) {
  const owners = new Map<string, TempDirOwner>();
  for (const dir of dirs) {
    const owner = await readOwner(dir);
    if (owner && UUID_RE.test(owner.runId)) owners.set(dir, owner);
  }
  return owners;
}

/** Removes Wardmote run temp dirs whose run finished, including runs a restart or process loss left behind. */
export async function sweepStaleTempDirs(input: {
  roots: string[];
  instanceRoot: string;
  loadRuns: LoadTempRuns;
  isProcessGroupAlive?: (processGroupId: number | null) => boolean;
  now?: Date;
  liveProcessGraceMs?: number;
  orphanAgeMs?: number;
}): Promise<TempSweepResult> {
  const now = input.now ?? new Date();
  const graceMs = input.liveProcessGraceMs ?? HOUR_MS;
  const orphanAgeMs = input.orphanAgeMs ?? 24 * HOUR_MS;
  const groupAlive = input.isProcessGroupAlive ?? isProcessGroupAlive;
  const instanceRoot = path.resolve(input.instanceRoot);
  const entries = await listEntries(input.roots, true);
  const owners = await loadOwners(entries.map((entry) => entry.path));
  const runs = owners.size > 0 ? await input.loadRuns([...new Set([...owners.values()].map((owner) => owner.runId))]) : new Map();
  const result: TempSweepResult = { at: now.toISOString(), scanned: entries.length, removed: 0, removedBytes: 0, live: 0, unowned: 0, foreign: 0 };
  for (const entry of entries) {
    const owner = owners.get(entry.path);
    if (!owner) {
      result.unowned += 1;
      continue;
    }
    const ours = owner.instanceRoot !== null && path.resolve(owner.instanceRoot) === instanceRoot;
    if (owner.instanceRoot !== null && !ours) {
      result.foreign += 1;
      continue;
    }
    const run = runs.get(owner.runId);
    let remove: boolean;
    if (!run) {
      if (!ours) {
        result.foreign += 1;
        continue;
      }
      remove = now.getTime() - entry.mtimeMs >= orphanAgeMs;
    } else if (!isTempOwnerRunFinished(run.status)) {
      remove = false;
    } else {
      const finishedAgoMs = run.finishedAt ? now.getTime() - run.finishedAt.getTime() : Number.POSITIVE_INFINITY;
      remove = finishedAgoMs >= graceMs || !groupAlive(run.processGroupId);
    }
    if (!remove) {
      result.live += 1;
      continue;
    }
    const bytes = await measurePathBytes(entry.path);
    try {
      await fs.rm(entry.path, { recursive: true, force: true });
      result.removed += 1;
      result.removedBytes += bytes;
    } catch (err) {
      logger.warn({ err, dir: entry.path }, "could not remove stale run temp directory");
    }
  }
  return result;
}

/** The largest top-level entries in the temp roots, labelled with the run that owns them. */
export async function listTopTempConsumers(input: {
  roots: string[];
  loadRuns: LoadTempRuns;
  runLimitBytes: number;
  limit?: number;
}): Promise<TempConsumer[]> {
  const entries = await listEntries(input.roots, false);
  const sized = await Promise.all(entries.map(async (entry) => ({ ...entry, bytes: await measurePathBytes(entry.path) })));
  const top = sized.sort((a, b) => b.bytes - a.bytes).slice(0, input.limit ?? TOP_CONSUMER_COUNT);
  const owners = await loadOwners(top.filter((entry) => entry.isDirectory).map((entry) => entry.path));
  const runIds = [...new Set([...owners.values()].map((owner) => owner.runId))];
  const runs = runIds.length > 0 ? await input.loadRuns(runIds) : new Map<string, TempRunState>();
  return top.map((entry) => {
    const owner = owners.get(entry.path) ?? null;
    const run = owner ? runs.get(owner.runId) ?? null : null;
    return {
      path: entry.path,
      bytes: entry.bytes,
      runId: owner?.runId ?? null,
      agentName: run?.agentName ?? null,
      issueIdentifier: owner?.issueIdentifier ?? run?.issueIdentifier ?? null,
      live: run ? !isTempOwnerRunFinished(run.status) : false,
      overRunLimit: owner !== null && entry.bytes > input.runLimitBytes,
    };
  });
}

export function loadTempRunsFromDb(db: Db): LoadTempRuns {
  return async (runIds) => {
    const ids = runIds.filter((id) => UUID_RE.test(id));
    if (ids.length === 0) return new Map();
    const rows = await db
      .select({
        id: heartbeatRuns.id,
        status: heartbeatRuns.status,
        finishedAt: heartbeatRuns.finishedAt,
        processGroupId: heartbeatRuns.processGroupId,
        agentName: agents.name,
        issueIdentifier: issues.identifier,
      })
      .from(heartbeatRuns)
      .leftJoin(agents, eq(agents.id, heartbeatRuns.agentId))
      .leftJoin(issues, eq(issues.id, heartbeatRuns.issueId))
      .where(inArray(heartbeatRuns.id, ids));
    return new Map(rows.map((row) => [row.id, {
      status: row.status,
      finishedAt: row.finishedAt,
      processGroupId: row.processGroupId,
      agentName: row.agentName,
      issueIdentifier: row.issueIdentifier,
    }]));
  };
}

export type TempSpaceGuardOptions = {
  config: TempGuardConfig;
  listCompanyIds: () => Promise<string[]>;
  roots?: string[];
  instanceRoot?: string;
  loadRuns?: LoadTempRuns;
  statfs?: (root: string) => SpaceReading;
  now?: () => Date;
};

function readSpace(root: string): SpaceReading {
  const stats = statfsSync(root);
  return { freeBytes: stats.bavail * stats.bsize, totalBytes: stats.blocks * stats.bsize };
}

/** Watches the system temp dir, sweeps stale run temp dirs, and warns before runs start falling back. */
export function tempSpaceGuardService(db: Db, options: TempSpaceGuardOptions) {
  const { config } = options;
  const primaryRoot = path.resolve(options.roots?.[0] ?? os.tmpdir());
  const roots = options.roots ?? [primaryRoot, resolveTempFallbackRoot()];
  const instanceRoot = options.instanceRoot ?? resolveWardmoteInstanceRootForAdapter();
  const loadRuns = options.loadRuns ?? loadTempRunsFromDb(db);
  const statfs = options.statfs ?? readSpace;
  const now = options.now ?? (() => new Date());
  let status: TempSpaceStatus | null = null;
  let lastSweepAtMs = Number.NEGATIVE_INFINITY;
  let active: Promise<TempSpaceStatus | null> | null = null;

  async function recordActivity(action: string, details: Record<string, unknown>) {
    try {
      for (const companyId of await options.listCompanyIds()) {
        await logActivity(db, {
          companyId,
          actorType: "system",
          actorId: "temp-space-guard",
          action,
          entityType: "instance_settings",
          entityId: "default",
          details,
        });
      }
    } catch (err) {
      logger.warn({ err, action }, "temp space guard could not record activity");
    }
  }

  async function check(): Promise<TempSpaceStatus | null> {
    const at = now();
    let reading: SpaceReading;
    try {
      reading = statfs(primaryRoot);
    } catch (err) {
      logger.warn({ err, path: primaryRoot }, "temp space guard could not read free space");
      return status;
    }
    const levelBefore = assessTempSpace(reading, config);
    let lastSweep = status?.lastSweep ?? null;
    const sweepDue = at.getTime() - lastSweepAtMs >= config.tempSweepIntervalMinutes * MINUTE_MS || levelBefore === "warning";
    if (sweepDue) {
      lastSweepAtMs = at.getTime();
      lastSweep = await sweepStaleTempDirs({ roots, instanceRoot, loadRuns, now: at });
      logger.info({ tempSweep: lastSweep }, "run temp directory sweep");
      if (lastSweep.removed > 0) {
        reading = statfs(primaryRoot);
        await recordActivity("instance.temp_space.swept", { path: primaryRoot, ...lastSweep });
      }
    }
    const level = assessTempSpace(reading, config);
    const topConsumers = level === "warning"
      ? await listTopTempConsumers({ roots, loadRuns, runLimitBytes: config.tempRunMaxGb * GB })
      : [];
    const previousLevel = status?.level ?? "ok";
    status = {
      level,
      path: primaryRoot,
      freeBytes: reading.freeBytes,
      totalBytes: reading.totalBytes,
      usedPercent: reading.totalBytes > 0 ? ((reading.totalBytes - reading.freeBytes) / reading.totalBytes) * 100 : 0,
      checkedAt: at.toISOString(),
      topConsumers,
      lastSweep,
    };
    if (level !== previousLevel) {
      const message = describeTempSpace(status);
      logger.warn({ tempSpace: { ...status, previousLevel } }, message);
      await recordActivity(level === "warning" ? "instance.temp_space.low" : "instance.temp_space.ok", {
        path: primaryRoot,
        freeBytes: reading.freeBytes,
        totalBytes: reading.totalBytes,
        usedPercent: Number(status.usedPercent.toFixed(2)),
        topConsumers,
        message,
      });
    }
    return status;
  }

  return {
    intervalMs: config.intervalMinutes * MINUTE_MS,
    status: () => status,
    tick() {
      if (!config.enabled) return Promise.resolve(null);
      if (active) return active;
      active = check().finally(() => {
        active = null;
      });
      return active;
    },
  };
}
