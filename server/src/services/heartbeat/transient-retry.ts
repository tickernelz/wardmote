import type { heartbeatRuns } from "@tickernelz/wardmote-db";
import type { PostCommitEffect, PromoteScheduledRetryOutcome } from "../../modules/run-dispatch/index.js";
import { parseObject } from "../../adapters/utils.js";
import { executionFailureRetryCount } from "../execution-recovery-attempt.js";
import { MODEL_FALLBACK_PRIMARY_RETRY_DELAY_MS, readModelFallbackAttemptBudget } from "../model-fallback.js";

type TransientRetryRun = Pick<typeof heartbeatRuns.$inferSelect, "errorCode" | "resultJson">;

export const BOUNDED_TRANSIENT_HEARTBEAT_RETRY_DELAYS_MS = [
  30_000, 30_000,
] as const;

export const BOUNDED_TRANSIENT_HEARTBEAT_RETRY_MAX_ATTEMPTS =
  BOUNDED_TRANSIENT_HEARTBEAT_RETRY_DELAYS_MS.length;

export const QUICK_FIRST_RETRY_DELAY_MS = MODEL_FALLBACK_PRIMARY_RETRY_DELAY_MS;

const QUICK_FIRST_RETRY_ERROR_CODES: Record<string, true> = {
  omp_stream_interrupted: true,
};

export function quickFirstRetryDelayMs(
  run: Pick<typeof heartbeatRuns.$inferSelect, "errorCode">,
  attempt: number,
): number | null {
  return attempt === 1 && QUICK_FIRST_RETRY_ERROR_CODES[run.errorCode ?? ""] === true
    ? QUICK_FIRST_RETRY_DELAY_MS
    : null;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

export function readHeartbeatRunErrorFamily(run: TransientRetryRun) {
  const resultJson = parseObject(run.resultJson);
  const persistedFamily = readNonEmptyString(resultJson.errorFamily);
  if (persistedFamily) return persistedFamily;

  if (run.errorCode === "provider_quota") {
    return "provider_quota";
  }
  if (
    run.errorCode === "codex_transient_upstream" ||
    run.errorCode === "claude_transient_upstream" ||
    run.errorCode === "codex_harness_crash"
  ) {
    return "transient_upstream";
  }
  return null;
}

function readTransientRetryNotBeforeFromRun(
  run: Pick<typeof heartbeatRuns.$inferSelect, "resultJson">,
) {
  const resultJson = parseObject(run.resultJson);
  const value = resultJson.retryNotBefore ?? resultJson.transientRetryNotBefore;
  if (!(
    typeof value === "string" ||
    typeof value === "number" ||
    value instanceof Date
  )) {
    return null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function readTransientRecoveryContractFromRun(run: TransientRetryRun) {
  const errorFamily = readHeartbeatRunErrorFamily(run);
  return errorFamily === "transient_upstream" ||
    errorFamily === "provider_quota"
    ? {
        errorFamily,
        retryNotBefore: readTransientRetryNotBeforeFromRun(run),
      }
    : null;
}

export function expectsAutomaticTransientUpstreamRetry(
  run: Pick<typeof heartbeatRuns.$inferSelect, "status" | "errorCode" | "resultJson"> &
    Partial<Pick<typeof heartbeatRuns.$inferSelect, "contextSnapshot" | "scheduledRetryAttempt" | "scheduledRetryReason">>,
): boolean {
  if (run.status !== "failed") return false;
  if (readTransientRecoveryContractFromRun(run)?.errorFamily !== "transient_upstream") return false;
  return executionFailureRetryCount(run) <
    readModelFallbackAttemptBudget(run.contextSnapshot, BOUNDED_TRANSIENT_HEARTBEAT_RETRY_MAX_ATTEMPTS);
}

const DUE_RETRY_TIMER_MAX_DELAY_MS = 2 * 60_000;

export interface ScheduledRetryHandle {
  runId: string;
  companyId: string;
  agentId: string;
}

export function createDueScheduledRetryPromoter(deps: {
  isShuttingDown: () => boolean;
  promote: (retry: { runId: string; companyId: string }) => Promise<PromoteScheduledRetryOutcome>;
  afterPromoted: (retry: ScheduledRetryHandle, effects: PostCommitEffect[]) => Promise<void>;
  onError: (err: unknown, retry: ScheduledRetryHandle) => void;
}) {
  return ({ delayMs, ...retry }: ScheduledRetryHandle & { delayMs: number }) => {
    if (delayMs > DUE_RETRY_TIMER_MAX_DELAY_MS) return;
    const timer = setTimeout(() => {
      void (async () => {
        if (deps.isShuttingDown()) return;
        const promotion = await deps.promote({ runId: retry.runId, companyId: retry.companyId });
        if (promotion.outcome !== "promoted") return;
        await deps.afterPromoted(retry, promotion.postCommitEffects);
      })().catch((err) => deps.onError(err, retry));
    }, delayMs);
    timer.unref?.();
  };
}
