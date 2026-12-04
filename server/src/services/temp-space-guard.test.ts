import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@tickernelz/wardmote-db";
import { TEMP_OWNER_MARKER } from "@tickernelz/wardmote-adapter-utils/temp-space";
import { HEARTBEAT_RUN_SCRATCH_MARKER } from "./run-scratch.js";
import {
  assessTempSpace,
  describeTempSpace,
  describeTempSpaceForCompany,
  listTopTempConsumers,
  summarizeTempSpace,
  sweepStaleTempDirs,
  tempSpaceGuardService,
  type TempRunState,
} from "./temp-space-guard.js";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const GB = 1024 ** 3;
const RUN = {
  finished: "11111111-1111-4111-8111-111111111111",
  live: "22222222-2222-4222-8222-222222222222",
  lingering: "33333333-3333-4333-8333-333333333333",
  oldLingering: "44444444-4444-4444-8444-444444444444",
  deleted: "55555555-5555-4555-8555-555555555555",
  foreign: "66666666-6666-4666-8666-666666666666",
};

let base: string;
let root: string;
let instanceRoot: string;

function runs(): Map<string, TempRunState> {
  const row = (status: string, finishedAt: Date | null, processGroupId: number | null, companyId = "company-1"): TempRunState => ({
    status, finishedAt, processGroupId, companyId, agentName: "Raka (OSS Dev)", issueIdentifier: "ZHA-9177",
  });
  return new Map([
    [RUN.finished, row("failed", new Date(NOW.getTime() - 5 * 60 * 1000), null)],
    [RUN.live, row("running", null, 4242)],
    [RUN.lingering, row("succeeded", new Date(NOW.getTime() - 5 * 60 * 1000), 4343)],
    [RUN.oldLingering, row("cancelled", new Date(NOW.getTime() - 2 * HOUR), 4343)],
  ]);
}

async function scratchDir(name: string, runId: string, options: { instance?: string | null; bytes?: number; ageMs?: number } = {}) {
  const dir = path.join(root, name);
  await fs.mkdir(dir);
  const marker: Record<string, unknown> = {
    version: 1, companyId: "company-1", agentId: "agent-1", runId, issueId: null, issueIdentifier: "ZHA-9177",
    createdAt: NOW.toISOString(),
  };
  if (options.instance !== null) marker.instanceRoot = options.instance ?? instanceRoot;
  await fs.writeFile(path.join(dir, HEARTBEAT_RUN_SCRATCH_MARKER), JSON.stringify(marker));
  if (options.bytes) await fs.writeFile(path.join(dir, "agent.log"), Buffer.alloc(options.bytes, 1));
  if (options.ageMs) {
    const at = new Date(NOW.getTime() - options.ageMs);
    await fs.utimes(dir, at, at);
  }
  return dir;
}

async function exists(target: string) {
  return fs.stat(target).then(() => true, () => false);
}

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), "temp-space-guard-test-"));
  root = path.join(base, "tmpfs");
  instanceRoot = path.join(base, "home", "instances", "default");
  await fs.mkdir(root);
});

afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

describe("sweepStaleTempDirs", () => {
  it("removes temp dirs of finished runs and keeps those of live runs", async () => {
    const finished = await scratchDir("pcr-11111111-aaaaaa", RUN.finished, { bytes: 64 * 1024 });
    const finishedTemp = await scratchDir("pctmp-11111111-bbbbbb", RUN.finished);
    const live = await scratchDir("pcr-22222222-cccccc", RUN.live);

    const result = await sweepStaleTempDirs({ roots: [root], instanceRoot, loadRuns: async () => runs(), now: NOW, isProcessGroupAlive: () => false });

    expect(await exists(finished)).toBe(false);
    expect(await exists(finishedTemp)).toBe(false);
    expect(await exists(live)).toBe(true);
    expect(result).toMatchObject({ scanned: 3, removed: 2, live: 1 });
    expect(result.removedBytes).toBeGreaterThanOrEqual(64 * 1024);
  });

  it("waits for a finished run's leftover processes for an hour, then removes its dir", async () => {
    const recent = await scratchDir("pcr-33333333-aaaaaa", RUN.lingering);
    const old = await scratchDir("pcr-44444444-aaaaaa", RUN.oldLingering);

    const result = await sweepStaleTempDirs({ roots: [root], instanceRoot, loadRuns: async () => runs(), now: NOW, isProcessGroupAlive: () => true });

    expect(await exists(recent)).toBe(true);
    expect(await exists(old)).toBe(false);
    expect(result).toMatchObject({ removed: 1, live: 1 });
  });

  it("never touches another instance's dirs, unowned dirs, or legacy dirs this database does not know", async () => {
    const foreign = await scratchDir("pcr-66666666-aaaaaa", RUN.foreign, { instance: path.join(base, "other", "instances", "e2e"), ageMs: 72 * HOUR });
    const legacyUnknown = await scratchDir("pcr-55555555-aaaaaa", RUN.deleted, { instance: null, ageMs: 72 * HOUR });
    const legacyFinished = await scratchDir("pcr-11111111-cccccc", RUN.finished, { instance: null });
    const probe = path.join(root, "zha9123-probe");
    const unowned = path.join(root, "wardmote-omp-overlay-old");
    await fs.mkdir(probe);
    await fs.mkdir(unowned);

    const result = await sweepStaleTempDirs({ roots: [root], instanceRoot, loadRuns: async () => runs(), now: NOW, isProcessGroupAlive: () => false });

    expect(await exists(foreign)).toBe(true);
    expect(await exists(legacyUnknown)).toBe(true);
    expect(await exists(legacyFinished)).toBe(false);
    expect(await exists(probe)).toBe(true);
    expect(await exists(unowned)).toBe(true);
    expect(result).toMatchObject({ removed: 1, foreign: 2, unowned: 1 });
  });

  it("keeps a foreign instance's dir even when this database knows that run and it finished", async () => {
    const foreign = await scratchDir("pcr-11111111-fffffff", RUN.finished, { instance: path.join(base, "other", "instances", "clone"), ageMs: 72 * HOUR });

    const result = await sweepStaleTempDirs({ roots: [root], instanceRoot, loadRuns: async () => runs(), now: NOW, isProcessGroupAlive: () => false });

    expect(await exists(foreign)).toBe(true);
    expect(result).toMatchObject({ removed: 0, foreign: 1 });
  });

  it("removes this instance's dirs for a deleted run only after a day", async () => {
    const fresh = await scratchDir("pcr-55555555-aaaaaa", RUN.deleted, { ageMs: HOUR });
    const stale = await scratchDir("pcr-55555555-bbbbbb", RUN.deleted, { ageMs: 25 * HOUR });

    await sweepStaleTempDirs({ roots: [root], instanceRoot, loadRuns: async () => runs(), now: NOW, isProcessGroupAlive: () => false });

    expect(await exists(fresh)).toBe(true);
    expect(await exists(stale)).toBe(false);
  });

  it("removes a scheduled-retry run's dir once it finished, and keeps one whose status is unknown", async () => {
    const retried = await scratchDir("pcr-77777777-aaaaaa", "77777777-7777-4777-8777-777777777777");
    const unknown = await scratchDir("pcr-88888888-aaaaaa", "88888888-8888-4888-8888-888888888888");
    const loadRuns = async () => new Map([
      ["77777777-7777-4777-8777-777777777777", { status: "scheduled_retry", finishedAt: new Date(NOW.getTime() - 10 * 60 * 1000), processGroupId: null, companyId: "company-1", agentName: null, issueIdentifier: null }],
      ["88888888-8888-4888-8888-888888888888", { status: "waiting_for_input", finishedAt: null, processGroupId: null, companyId: "company-1", agentName: null, issueIdentifier: null }],
    ]);

    await sweepStaleTempDirs({ roots: [root], instanceRoot, loadRuns, now: NOW, isProcessGroupAlive: () => false });

    expect(await exists(retried)).toBe(false);
    expect(await exists(unknown)).toBe(true);
  });

  it("removes adapter temp dirs that carry the run owner marker", async () => {
    const overlay = path.join(root, "wardmote-omp-overlay-xyz");
    await fs.mkdir(overlay);
    await fs.writeFile(path.join(overlay, TEMP_OWNER_MARKER), JSON.stringify({ version: 1, runId: RUN.finished, instanceRoot, createdAt: NOW.toISOString() }));
    await fs.writeFile(path.join(overlay, "config.yml"), "a: 1\n");

    await sweepStaleTempDirs({ roots: [root], instanceRoot, loadRuns: async () => runs(), now: NOW, isProcessGroupAlive: () => false });

    expect(await exists(overlay)).toBe(false);
  });
});

describe("listTopTempConsumers", () => {
  it("ranks the largest entries and names the run, agent and issue behind each", async () => {
    await scratchDir("pcr-22222222-cccccc", RUN.live, { bytes: 3 * 1024 * 1024 });
    const probe = path.join(root, "zha9123-probe");
    await fs.mkdir(probe);
    await fs.writeFile(path.join(probe, "prefix.bin"), Buffer.alloc(1024 * 1024, 1));
    await fs.writeFile(path.join(root, "small.txt"), "x");

    const top = await listTopTempConsumers({ roots: [root], loadRuns: async () => runs(), runLimitBytes: 2 * 1024 * 1024, limit: 2 });

    expect(top.map((consumer) => path.basename(consumer.path))).toEqual(["pcr-22222222-cccccc", "zha9123-probe"]);
    expect(top[0]).toMatchObject({ runId: RUN.live, agentName: "Raka (OSS Dev)", issueIdentifier: "ZHA-9177", live: true, overRunLimit: true });
    expect(top[1]).toMatchObject({ runId: null, agentName: null, overRunLimit: false });
  });
});

describe("company scoping", () => {
  const status = {
    level: "warning" as const, path: "/tmp", freeBytes: 8 * GB, totalBytes: 32 * GB, usedPercent: 75,
    checkedAt: NOW.toISOString(), consumersMeasuredAt: NOW.toISOString(), lastSweep: null,
    topConsumers: [
      { path: "/tmp/pcr-aaaaaaaa-xxxxxx", bytes: 3 * GB, runId: "aaaaaaaa-1111-4111-8111-111111111111", companyId: "company-1", agentName: "Raka (OSS Dev)", issueIdentifier: "ZHA-9177", live: true, overRunLimit: false },
      { path: "/tmp/pcr-bbbbbbbb-xxxxxx", bytes: 2 * GB, runId: "bbbbbbbb-1111-4111-8111-111111111111", companyId: "company-2", agentName: "Wira (Support)", issueIdentifier: "ZHA-9056", live: true, overRunLimit: false },
      { path: "/tmp/zha9123-probe", bytes: 1 * GB, runId: null, companyId: null, agentName: null, issueIdentifier: null, live: false, overRunLimit: false },
    ],
  };

  it("never puts another company's run, agent or issue into a company report", () => {
    const report = describeTempSpaceForCompany(status, "company-1");

    expect(report.consumers.map((consumer) => consumer.companyId)).toEqual(["company-1"]);
    expect(report.message).toContain("Raka (OSS Dev)");
    expect(report.message).not.toContain("Wira");
    expect(report.message).not.toContain("ZHA-9056");
    expect(report.otherCompanyBytes).toBe(2 * GB);
  });

  it("keeps the instance-wide summary free of every run label", () => {
    const summary = summarizeTempSpace(status);
    const serialized = JSON.stringify(summary);

    expect(summary).toMatchObject({ level: "warning", usedPercent: 75 });
    expect(serialized).not.toContain("Raka");
    expect(serialized).not.toContain("ZHA-9177");
    expect(serialized).not.toContain("pcr-");
    expect(describeTempSpace(summary)).not.toContain("Raka");
  });
});

describe("tempSpaceGuardService", () => {
  const config = { enabled: true, intervalMinutes: 5, tempWarnUsedPercent: 70, tempWarnFreeGb: 4, tempRunMaxGb: 8, tempSweepIntervalMinutes: 30 };

  it("warns at 70% used with the largest users and sweeps right away", async () => {
    const finished = await scratchDir("pcr-11111111-aaaaaa", RUN.finished);
    await scratchDir("pcr-22222222-cccccc", RUN.live, { bytes: 1024 * 1024 });
    const guard = tempSpaceGuardService({} as Db, {
      config,
      roots: [root],
      instanceRoot,
      loadRuns: async () => runs(),
      listCompanyIds: async () => [],
      statfs: () => ({ freeBytes: 25 * 1024 ** 3, totalBytes: 100 * 1024 ** 3 }),
      now: () => NOW,
    });

    const status = await guard.tick();

    expect(status).toMatchObject({ level: "warning", usedPercent: 75 });
    expect(status?.topConsumers[0]).toMatchObject({ runId: RUN.live, agentName: "Raka (OSS Dev)" });
    expect(status?.lastSweep).toMatchObject({ removed: 1 });
    expect(await exists(finished)).toBe(false);
  });

  it("measures the largest users once when space becomes low and drops them when it recovers", async () => {
    let now = NOW;
    let freeBytes = 8 * GB;
    const guard = tempSpaceGuardService({} as Db, {
      config,
      roots: [root],
      instanceRoot,
      loadRuns: async () => runs(),
      listCompanyIds: async () => [],
      statfs: () => ({ freeBytes, totalBytes: 32 * GB }),
      now: () => now,
    });
    await scratchDir("pcr-22222222-cccccc", RUN.live, { bytes: 1024 * 1024 });

    const first = await guard.tick();
    expect(first!.consumersMeasuredAt).toBe(NOW.toISOString());
    expect(first!.topConsumers[0]).toMatchObject({ companyId: "company-1" });
    for (const minutes of [5, 31, 65]) {
      now = new Date(NOW.getTime() + minutes * 60 * 1000);
      expect((await guard.tick())!.consumersMeasuredAt).toBe(NOW.toISOString());
    }
    freeBytes = 30 * GB;
    now = new Date(NOW.getTime() + 70 * 60 * 1000);
    expect(await guard.tick()).toMatchObject({ level: "ok", topConsumers: [], consumersMeasuredAt: null });
    freeBytes = 8 * GB;
    now = new Date(NOW.getTime() + 75 * 60 * 1000);
    expect((await guard.tick())!.consumersMeasuredAt).toBe(now.toISOString());
  });

  it("stays quiet with room to spare and skips sweeping until the sweep interval passes", async () => {
    let now = NOW;
    const guard = tempSpaceGuardService({} as Db, {
      config,
      roots: [root],
      instanceRoot,
      loadRuns: async () => runs(),
      listCompanyIds: async () => [],
      statfs: () => ({ freeBytes: 80 * 1024 ** 3, totalBytes: 100 * 1024 ** 3 }),
      now: () => now,
    });

    expect(await guard.tick()).toMatchObject({ level: "ok", topConsumers: [], lastSweep: { at: NOW.toISOString(), removed: 0 } });
    const finished = await scratchDir("pcr-11111111-aaaaaa", RUN.finished);
    now = new Date(NOW.getTime() + 5 * 60 * 1000);
    expect((await guard.tick())?.lastSweep?.at).toBe(NOW.toISOString());
    expect(await exists(finished)).toBe(true);
    now = new Date(NOW.getTime() + 31 * 60 * 1000);
    expect((await guard.tick())?.lastSweep).toMatchObject({ at: now.toISOString(), removed: 1 });
    expect(await exists(finished)).toBe(false);
  });
});

describe("assessTempSpace", () => {
  it("warns above 70% used or below 4 GB free, capped at half of a small volume", () => {
    const thresholds = { tempWarnUsedPercent: 70, tempWarnFreeGb: 4 };
    expect(assessTempSpace({ freeBytes: 31 * 1024 ** 3, totalBytes: 32 * 1024 ** 3 }, thresholds)).toBe("ok");
    expect(assessTempSpace({ freeBytes: 9 * 1024 ** 3, totalBytes: 32 * 1024 ** 3 }, thresholds)).toBe("warning");
    expect(assessTempSpace({ freeBytes: 3.9 * 1024 ** 3, totalBytes: 10 * 1024 ** 3 }, thresholds)).toBe("warning");
    expect(assessTempSpace({ freeBytes: 40 * 1024 ** 2, totalBytes: 64 * 1024 ** 2 }, thresholds)).toBe("ok");
  });
});
