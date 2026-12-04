import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveTempFallbackRoot } from "@tickernelz/wardmote-adapter-utils/temp-space";
import {
  HEARTBEAT_RUN_SCRATCH_MARKER,
  buildHeartbeatRunScratchEnv,
  cleanupHeartbeatRunScratch,
  prepareHeartbeatRunScratch,
  type HeartbeatRunScratch,
} from "./run-scratch.js";

const cleanupDirs = new Set<string>();

async function trackScratch(scratch: HeartbeatRunScratch) {
  cleanupDirs.add(scratch.dir);
  cleanupDirs.add(scratch.tempDir);
  return scratch;
}

afterEach(async () => {
  await Promise.all(
    Array.from(cleanupDirs, (dir) =>
      fs.rm(dir, { recursive: true, force: true }).catch(() => undefined),
    ),
  );
  cleanupDirs.clear();
});

describe("heartbeat run scratch cleanup", () => {
  it("removes only a marked run-owned scratch directory", async () => {
    const scratch = await trackScratch(await prepareHeartbeatRunScratch({
      companyId: "company-1",
      agentId: "agent-1",
      runId: "run-1",
      issueId: "issue-1",
      issueIdentifier: "PAP-13071",
      now: new Date("2026-07-08T00:00:00.000Z"),
    }));
    await fs.writeFile(path.join(scratch.dir, "tool-cache.txt"), "cache");

    const result = await cleanupHeartbeatRunScratch({ scratch });

    expect(result).toEqual({ removed: true, dir: scratch.dir });
    await expect(fs.stat(scratch.dir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.stat(scratch.tempDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("still removes the runtime temp root after the agent deleted its scratch directory", async () => {
    const scratch = await trackScratch(await prepareHeartbeatRunScratch({
      companyId: "company-1",
      agentId: "agent-1",
      runId: "run-1",
    }));
    await fs.rm(scratch.dir, { recursive: true, force: true });

    const result = await cleanupHeartbeatRunScratch({ scratch });

    expect(result).toEqual({ removed: false, dir: scratch.dir, reason: "missing" });
    await expect(fs.stat(scratch.tempDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("puts run scratch on disk and keeps the runtime temp dir short enough for nested Chrome singleton sockets", async () => {
    const previousTmpdir = process.env.TMPDIR;
    process.env.TMPDIR = "/tmp";
    try {
      const scratch = await trackScratch(await prepareHeartbeatRunScratch({
        companyId: "company-1",
        agentId: "agent-1",
        runId: "5059b89f-ecc0-4a6e-9d6e-1f0b1c2d3e4f",
        issueId: "issue-1",
        issueIdentifier: "ZHA-720 with a long, descriptive identifier",
      }));
      const chromeSocket = path.join(
        scratch.tempDir,
        "tmp7de1x0ir_chrome_odoo",
        "com.google.Chrome.osrEVc",
        "SingletonSocket",
      );

      expect(path.dirname(scratch.dir)).toBe(resolveTempFallbackRoot());
      expect(scratch.fallback).toBeNull();
      expect(path.basename(scratch.dir)).toMatch(/^pcr-5059b89f-[A-Za-z0-9]{6}$/);
      expect(path.dirname(scratch.tempDir)).toBe("/tmp");
      expect(scratch.tempDir.length).toBeLessThanOrEqual(30);
      expect(Buffer.byteLength(chromeSocket) + 1).toBeLessThanOrEqual(108);
      expect(JSON.parse(await fs.readFile(scratch.markerPath, "utf8"))).toMatchObject({
        runId: "5059b89f-ecc0-4a6e-9d6e-1f0b1c2d3e4f",
        issueIdentifier: "ZHA-720 with a long, descriptive identifier",
      });
    } finally {
      if (previousTmpdir === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmpdir;
    }
  });

  it("preserves marked scratch when the marker owner does not match the run", async () => {
    const scratch = await trackScratch(await prepareHeartbeatRunScratch({
      companyId: "company-1",
      agentId: "agent-1",
      runId: "run-1",
    }));
    const mismatched = {
      ...scratch,
      metadata: {
        ...scratch.metadata,
        runId: "run-2",
      },
    };

    const result = await cleanupHeartbeatRunScratch({ scratch: mismatched });

    expect(result).toEqual({ removed: false, dir: scratch.dir, reason: "owner_mismatch" });
    await expect(fs.stat(scratch.dir)).resolves.toMatchObject({ isDirectory: expect.any(Function) });
  });

  it("skips cleanup while the run process group is still alive", async () => {
    const scratch = await trackScratch(await prepareHeartbeatRunScratch({
      companyId: "company-1",
      agentId: "agent-1",
      runId: "run-1",
    }));

    const result = await cleanupHeartbeatRunScratch({
      scratch,
      processGroupId: 123,
      isProcessGroupAlive: () => true,
    });

    expect(result).toEqual({ removed: false, dir: scratch.dir, reason: "process_group_alive" });
    await expect(fs.stat(scratch.dir)).resolves.toMatchObject({ isDirectory: expect.any(Function) });
  });

  it("builds explicit scratch env without clobbering configured temp dirs", async () => {
    const scratch = await trackScratch(await prepareHeartbeatRunScratch({
      companyId: "company-1",
      agentId: "agent-1",
      runId: "run-1",
    }));

    const result = buildHeartbeatRunScratchEnv({ TMPDIR: "/custom/tmp" }, scratch);

    expect(result.env.WARDMOTE_RUN_SCRATCH_DIR).toBe(scratch.dir);
    expect(result.env.WARDMOTE_TASK_SCRATCH_DIR).toBe(scratch.dir);
    expect(result.env.WARDMOTE_SCRATCH_DIR).toBe(scratch.dir);
    expect(result.env.WARDMOTE_TMPDIR).toBe(scratch.tempDir);
    expect(result.env.TMPDIR).toBeUndefined();
    expect(result.env.TEMP).toBe(scratch.tempDir);
    expect(result.env.TMP).toBe(scratch.tempDir);
    expect(result.tempKeysApplied).toEqual(["TEMP", "TMP"]);
  });

  it("keeps the runtime temp root when the agent clears its scratch directory", async () => {
    const scratch = await trackScratch(await prepareHeartbeatRunScratch({
      companyId: "company-1",
      agentId: "agent-1",
      runId: "abc76bcf-3b34-4ca9-b7c0-aa194cdc67b0",
    }));
    await fs.writeFile(path.join(scratch.dir, "main-wt", "README.md"), "agent scratch").catch(async () => {
      await fs.mkdir(path.join(scratch.dir, "main-wt"));
      await fs.writeFile(path.join(scratch.dir, "main-wt", "README.md"), "agent scratch");
    });

    await fs.rm(scratch.dir, { recursive: true, force: true });

    const runtimeTemp = await fs.mkdtemp(path.join(scratch.tempDir, "omp-rpc-output-"));
    await fs.writeFile(path.join(runtimeTemp, "output"), "final output");
    expect(path.dirname(runtimeTemp)).toBe(scratch.tempDir);
    await expect(fs.readFile(path.join(runtimeTemp, "output"), "utf8")).resolves.toBe("final output");
    expect(scratch.tempDir.startsWith(scratch.dir + path.sep)).toBe(false);
  });

  it("falls back to the instance tmp dir when the tmpfs marker write hits EDQUOT and still cleans it up", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "run-scratch-edquot-"));
    cleanupDirs.add(base);
    const primaryRoot = path.join(base, "tmpfs");
    await fs.mkdir(primaryRoot);
    const previousHome = process.env.WARDMOTE_HOME;
    process.env.WARDMOTE_HOME = path.join(base, "home");
    const originalWriteFile = fs.writeFile;
    vi.spyOn(fs, "writeFile").mockImplementation((async (...args: Parameters<typeof fs.writeFile>) => {
      if (String(args[0]).startsWith(primaryRoot + path.sep)) {
        throw Object.assign(new Error("Unknown system error -122, write"), { errno: -122, code: "Unknown system error -122" });
      }
      return originalWriteFile.apply(fs, args);
    }) as typeof fs.writeFile);
    try {
      const scratch = await prepareHeartbeatRunScratch({
        companyId: "company-1",
        agentId: "agent-1",
        runId: "run-1",
        tempDirOptions: { primaryRoot, minFreeBytes: 0 },
      });
      const fallbackRoot = resolveTempFallbackRoot();
      expect(fallbackRoot.startsWith(path.join(base, "home", "instances") + path.sep)).toBe(true);

      expect(scratch.fallback).toBe("write_failed");
      expect(path.dirname(scratch.dir)).toBe(fallbackRoot);
      expect(path.dirname(scratch.tempDir)).toBe(fallbackRoot);
      expect(JSON.parse(await fs.readFile(scratch.markerPath, "utf8"))).toMatchObject({ runId: "run-1" });
      await expect(fs.readdir(primaryRoot)).resolves.toEqual([]);

      await expect(cleanupHeartbeatRunScratch({ scratch })).resolves.toEqual({ removed: true, dir: scratch.dir });
      await expect(fs.readdir(fallbackRoot)).resolves.toEqual([]);
    } finally {
      vi.restoreAllMocks();
      if (previousHome === undefined) delete process.env.WARDMOTE_HOME;
      else process.env.WARDMOTE_HOME = previousHome;
    }
  });
});
