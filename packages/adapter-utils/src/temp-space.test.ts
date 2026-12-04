import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TempSpaceUnavailableError,
  isTempSpaceError,
  makeTempDir,
  readTempOwnerMarker,
} from "./temp-space.js";

function edquot(): NodeJS.ErrnoException {
  return Object.assign(new Error("Unknown system error -122, write"), {
    errno: -122,
    code: "Unknown system error -122",
    syscall: "write",
  });
}

function enospc(): NodeJS.ErrnoException {
  return Object.assign(new Error("ENOSPC: no space left on device, mkdtemp"), {
    errno: -28,
    code: "ENOSPC",
    syscall: "mkdtemp",
  });
}

let base: string;
let primaryRoot: string;
let fallbackRoot: string;

function failInside(root: string, method: "writeFile" | "mkdtemp", error: () => Error) {
  const original = fs[method] as (...args: unknown[]) => Promise<unknown>;
  return vi.spyOn(fs, method).mockImplementation((async (...args: unknown[]) => {
    const target = String(args[0]);
    if (target.startsWith(root + path.sep)) throw error();
    return original.apply(fs, args);
  }) as never);
}

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), "temp-space-test-"));
  primaryRoot = path.join(base, "tmpfs");
  fallbackRoot = path.join(base, "instance", "tmp");
  await fs.mkdir(primaryRoot);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(base, { recursive: true, force: true });
});

describe("makeTempDir", () => {
  it("creates the directory under the primary root when it has room", async () => {
    const result = await makeTempDir("wardmote-x-", undefined, { primaryRoot, fallbackRoot, minFreeBytes: 0 });
    expect(path.dirname(result.dir)).toBe(primaryRoot);
    expect(result.fallback).toBeNull();
    await expect(fs.readdir(result.dir)).resolves.toEqual([]);
  });

  it("falls back to disk when a write in the primary root hits EDQUOT", async () => {
    failInside(primaryRoot, "writeFile", edquot);
    const result = await makeTempDir(
      "wardmote-omp-overlay-",
      async (dir) => fs.writeFile(path.join(dir, "config.yml"), "a: 1\n"),
      { primaryRoot, fallbackRoot, minFreeBytes: 0 },
    );
    expect(path.dirname(result.dir)).toBe(fallbackRoot);
    expect(result.fallback).toBe("write_failed");
    await expect(fs.readFile(path.join(result.dir, "config.yml"), "utf8")).resolves.toBe("a: 1\n");
    await expect(fs.readdir(primaryRoot)).resolves.toEqual([]);
  });

  it("falls back to disk when the populate step hits EDQUOT after the probe passed", async () => {
    let calls = 0;
    const result = await makeTempDir(
      "pcr-abc-",
      async (dir) => {
        calls += 1;
        if (dir.startsWith(primaryRoot)) throw edquot();
        await fs.writeFile(path.join(dir, "marker.json"), "{}");
      },
      { primaryRoot, fallbackRoot, minFreeBytes: 0 },
    );
    expect(calls).toBe(2);
    expect(path.dirname(result.dir)).toBe(fallbackRoot);
    await expect(fs.readdir(primaryRoot)).resolves.toEqual([]);
  });

  it("falls back to disk when mkdtemp in the primary root hits ENOSPC", async () => {
    failInside(primaryRoot, "mkdtemp", enospc);
    const result = await makeTempDir("pctmp-abc-", undefined, { primaryRoot, fallbackRoot, minFreeBytes: 0 });
    expect(path.dirname(result.dir)).toBe(fallbackRoot);
    expect(result.fallback).toBe("write_failed");
  });

  it("skips the primary root when statfs shows less free space than the floor", async () => {
    const mkdtemp = vi.spyOn(fs, "mkdtemp");
    const result = await makeTempDir("pcr-abc-", undefined, {
      primaryRoot,
      fallbackRoot,
      minFreeBytes: Number.MAX_SAFE_INTEGER,
    });
    expect(result.fallback).toBe("low_space");
    expect(path.dirname(result.dir)).toBe(fallbackRoot);
    expect(mkdtemp.mock.calls.every(([prefix]) => !String(prefix).startsWith(primaryRoot))).toBe(true);
  });

  it("rethrows errors that are not about space without touching the fallback", async () => {
    failInside(primaryRoot, "writeFile", () => Object.assign(new Error("EACCES: permission denied"), { code: "EACCES", errno: -13 }));
    await expect(makeTempDir("pcr-abc-", undefined, { primaryRoot, fallbackRoot, minFreeBytes: 0 })).rejects.toMatchObject({ code: "EACCES" });
    await expect(fs.stat(fallbackRoot)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reports scratch_unavailable when the fallback is full as well", async () => {
    failInside(base, "writeFile", edquot);
    const error = await makeTempDir("pcr-abc-", undefined, { primaryRoot, fallbackRoot, minFreeBytes: 0 }).catch((caught) => caught);
    expect(error).toBeInstanceOf(TempSpaceUnavailableError);
    expect(error).toMatchObject({ code: "scratch_unavailable" });
    expect(isTempSpaceError(error)).toBe(true);
  });
});

describe("makeTempDir owner marker", () => {
  it("marks a run-owned directory with the run and instance before populating it", async () => {
    const env = { WARDMOTE_HOME: path.join(base, "home"), WARDMOTE_INSTANCE_ID: "default" };
    const result = await makeTempDir("wardmote-omp-overlay-", undefined, { primaryRoot, fallbackRoot, minFreeBytes: 0, env, ownerRunId: "run-1" });
    await expect(readTempOwnerMarker(result.dir)).resolves.toMatchObject({
      runId: "run-1",
      instanceRoot: path.join(base, "home", "instances", "default"),
    });
  });
});

describe("isTempSpaceError", () => {
  it("recognises EDQUOT, ENOSPC and EROFS including wrapped causes", () => {
    expect(isTempSpaceError(edquot())).toBe(true);
    expect(isTempSpaceError(enospc())).toBe(true);
    expect(isTempSpaceError(Object.assign(new Error("EROFS"), { code: "EROFS" }))).toBe(true);
    expect(isTempSpaceError(new Error("adapter failed", { cause: edquot() }))).toBe(true);
    expect(isTempSpaceError(new Error("Unknown system error -122, write"))).toBe(true);
    expect(isTempSpaceError(Object.assign(new Error("EACCES"), { code: "EACCES" }))).toBe(false);
    expect(isTempSpaceError(new Error("model overloaded"))).toBe(false);
  });
});
