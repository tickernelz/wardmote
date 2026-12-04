import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveWardmoteInstanceRootForAdapter } from "./server-utils.js";

export const TEMP_SPACE_UNAVAILABLE_CODE = "scratch_unavailable";
export const TEMP_OWNER_MARKER = ".wardmote-temp-owner.json";
export const DEFAULT_TEMP_MIN_FREE_BYTES = 256 * 1024 * 1024;

const TEMP_SPACE_ERROR_CODES = new Set(["ENOSPC", "EDQUOT", "EROFS"]);
const TEMP_SPACE_ERRNOS = new Set([-28, -30, -122]);
const TEMP_SPACE_MESSAGE_RE =
  /\b(?:ENOSPC|EDQUOT|EROFS)\b|system error -(?:28|30|122)\b|no space left on device|disk quota exceeded|read-only file system/i;
const SPACE_PROBE_FILE = ".wardmote-space-probe";

export type TempDirFallbackReason = "low_space" | "write_failed";

export interface TempDirOptions {
  primaryRoot?: string;
  fallbackRoot?: string;
  minFreeBytes?: number;
  env?: NodeJS.ProcessEnv;
  ownerRunId?: string | null;
}

export interface TempOwnerMarker {
  version: 1;
  runId: string;
  instanceRoot: string;
  createdAt: string;
}

export interface TempDirResult {
  dir: string;
  root: string;
  fallback: TempDirFallbackReason | null;
}

export class TempSpaceUnavailableError extends Error {
  readonly code = TEMP_SPACE_UNAVAILABLE_CODE;
  readonly providerWorkStarted: boolean | null;

  constructor(message: string, options: { cause?: unknown; providerWorkStarted?: boolean | null } = {}) {
    super(message, { cause: options.cause });
    this.name = "TempSpaceUnavailableError";
    this.providerWorkStarted = options.providerWorkStarted ?? null;
  }
}

export function isTempSpaceError(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== "object" || depth > 4) return false;
  if (error instanceof TempSpaceUnavailableError) return true;
  const { code, errno, message, cause } = error as { code?: unknown; errno?: unknown; message?: unknown; cause?: unknown };
  if (typeof code === "string" && (TEMP_SPACE_ERROR_CODES.has(code) || code === TEMP_SPACE_UNAVAILABLE_CODE)) return true;
  if (typeof errno === "number" && TEMP_SPACE_ERRNOS.has(errno)) return true;
  if (typeof message === "string" && TEMP_SPACE_MESSAGE_RE.test(message)) return true;
  return isTempSpaceError(cause, depth + 1);
}

export function resolveTempFallbackRoot(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveWardmoteInstanceRootForAdapter({ env }), "tmp");
}

export async function readTempRootFreeBytes(root: string): Promise<number | null> {
  try {
    const stats = await fs.statfs(root);
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
}

async function createTempDirIn(root: string, prefix: string, populate?: (dir: string) => Promise<void>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(root, prefix));
  try {
    const probe = path.join(dir, SPACE_PROBE_FILE);
    await fs.writeFile(probe, "1", { mode: 0o600 });
    await fs.unlink(probe);
    await populate?.(dir);
    return dir;
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export async function readTempOwnerMarker(dir: string): Promise<TempOwnerMarker | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(dir, TEMP_OWNER_MARKER), "utf8")) as Record<string, unknown>;
    if (parsed?.version !== 1 || typeof parsed.runId !== "string" || typeof parsed.instanceRoot !== "string") return null;
    return {
      version: 1,
      runId: parsed.runId,
      instanceRoot: parsed.instanceRoot,
      createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : "",
    };
  } catch {
    return null;
  }
}

export async function makeTempDir(
  prefix: string,
  populate?: (dir: string) => Promise<void>,
  options: TempDirOptions = {},
): Promise<TempDirResult> {
  const ownerRunId = options.ownerRunId?.trim();
  if (ownerRunId) {
    const marker: TempOwnerMarker = {
      version: 1,
      runId: ownerRunId,
      instanceRoot: resolveWardmoteInstanceRootForAdapter({ env: options.env }),
      createdAt: new Date().toISOString(),
    };
    const fill = populate;
    populate = async (dir) => {
      await fs.writeFile(path.join(dir, TEMP_OWNER_MARKER), `${JSON.stringify(marker)}\n`, { mode: 0o600 });
      await fill?.(dir);
    };
  }
  const primaryRoot = path.resolve(options.primaryRoot ?? os.tmpdir());
  const fallbackRoot = path.resolve(options.fallbackRoot ?? resolveTempFallbackRoot(options.env));
  let fallback: TempDirFallbackReason | null = primaryRoot === fallbackRoot ? null : "low_space";
  let primaryError: unknown = null;
  if (primaryRoot !== fallbackRoot) {
    const freeBytes = await readTempRootFreeBytes(primaryRoot);
    if (freeBytes === null || freeBytes >= (options.minFreeBytes ?? DEFAULT_TEMP_MIN_FREE_BYTES)) {
      try {
        return { dir: await createTempDirIn(primaryRoot, prefix, populate), root: primaryRoot, fallback: null };
      } catch (error) {
        if (!isTempSpaceError(error)) throw error;
        fallback = "write_failed";
        primaryError = error;
      }
    }
  }
  try {
    await fs.mkdir(fallbackRoot, { recursive: true, mode: 0o700 });
    return { dir: await createTempDirIn(fallbackRoot, prefix, populate), root: fallbackRoot, fallback };
  } catch (error) {
    if (!isTempSpaceError(error)) throw error;
    throw new TempSpaceUnavailableError(
      `No space for temporary directory ${prefix} in ${primaryRoot} or ${fallbackRoot}`,
      { cause: primaryError ?? error },
    );
  }
}

export async function makeTempDirPath(prefix: string): Promise<string> {
  return (await makeTempDir(prefix)).dir;
}

export function isPathInsideTempRoots(target: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const resolved = path.resolve(target);
  return [os.tmpdir(), resolveTempFallbackRoot(env)].some((root) => {
    const relative = path.relative(path.resolve(root), resolved);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  });
}
