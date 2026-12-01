import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PostCommitEffect } from "../../modules/run-dispatch/index.js";
import { buildHeartbeatRunStatusLiveEventPayload } from "../heartbeat-run-status-payload.js";
import {
  createDueScheduledRetryPromoter,
  expectsAutomaticTransientUpstreamRetry,
  quickFirstRetryDelayMs,
} from "./transient-retry.js";

const streamFailure = {
  status: "failed",
  errorCode: "omp_stream_interrupted",
  resultJson: { errorFamily: "transient_upstream" },
  contextSnapshot: {},
  scheduledRetryAttempt: 0,
  scheduledRetryReason: null,
};

describe("quickFirstRetryDelayMs", () => {
  it("shortens only the first retry of an interrupted stream", () => {
    expect(quickFirstRetryDelayMs({ errorCode: "omp_stream_interrupted" }, 1)).toBe(5_000);
    expect(quickFirstRetryDelayMs({ errorCode: "omp_stream_interrupted" }, 2)).toBeNull();
  });

  it.each(["omp_transient_upstream", "omp_provider_quota", "omp_provider_concurrency_limit", "omp_exit_1", null])(
    "leaves %s on the standard delay",
    (errorCode) => {
      expect(quickFirstRetryDelayMs({ errorCode }, 1)).toBeNull();
    },
  );
});

describe("expectsAutomaticTransientUpstreamRetry", () => {
  it("expects a retry for a transient upstream failure with budget left", () => {
    expect(expectsAutomaticTransientUpstreamRetry(streamFailure)).toBe(true);
    expect(expectsAutomaticTransientUpstreamRetry({ ...streamFailure, scheduledRetryAttempt: 1, scheduledRetryReason: "transient_failure" })).toBe(true);
  });

  it("expects none once the bounded budget is spent", () => {
    expect(expectsAutomaticTransientUpstreamRetry({ ...streamFailure, scheduledRetryAttempt: 2, scheduledRetryReason: "transient_failure" })).toBe(false);
  });

  it.each([
    ["a quota failure", { ...streamFailure, errorCode: "omp_provider_quota", resultJson: { errorFamily: "provider_quota" } }],
    ["an unclassified exit", { ...streamFailure, errorCode: "omp_exit_1", resultJson: {} }],
    ["a succeeded run", { ...streamFailure, status: "succeeded" }],
    ["a cancelled run", { ...streamFailure, status: "cancelled" }],
  ])("expects none for %s", (_name, run) => {
    expect(expectsAutomaticTransientUpstreamRetry(run)).toBe(false);
  });

  it("publishes the expectation on the run status event", () => {
    const base = { id: "run", agentId: "agent", invocationSource: "automation", triggerDetail: "system", error: "stream", startedAt: null, finishedAt: null };
    expect(buildHeartbeatRunStatusLiveEventPayload({ ...base, ...streamFailure })).toMatchObject({ status: "failed", autoRetryExpected: true });
    expect(buildHeartbeatRunStatusLiveEventPayload({ ...base, ...streamFailure, errorCode: "omp_exit_1", resultJson: {} })).toMatchObject({ autoRetryExpected: false });
  });
});

describe("createDueScheduledRetryPromoter", () => {
  const retry = { runId: "run", companyId: "company", agentId: "agent" };
  const effects: PostCommitEffect[] = [];

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function promoter(outcome: "promoted" | "not_promoted" = "promoted") {
    const deps = {
      isShuttingDown: vi.fn(() => false),
      promote: vi.fn(async () => (outcome === "promoted" ? { outcome, postCommitEffects: effects } : { outcome })),
      afterPromoted: vi.fn(async () => undefined),
      onError: vi.fn(),
    };
    return { deps, arm: createDueScheduledRetryPromoter(deps as never) };
  }

  it("promotes at the due time and starts the agent without waiting for the scheduler tick", async () => {
    const { deps, arm } = promoter();
    arm({ ...retry, delayMs: 5_000 });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(deps.promote).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(deps.promote).toHaveBeenCalledWith({ runId: "run", companyId: "company" });
    expect(deps.afterPromoted).toHaveBeenCalledWith(retry, effects);
  });

  it("starts nothing when the retry was not promoted", async () => {
    const { deps, arm } = promoter("not_promoted");
    arm({ ...retry, delayMs: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.promote).toHaveBeenCalledOnce();
    expect(deps.afterPromoted).not.toHaveBeenCalled();
  });

  it("leaves a distant retry to the scheduler tick", async () => {
    const { deps, arm } = promoter();
    arm({ ...retry, delayMs: 30 * 60_000 });
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    expect(deps.promote).not.toHaveBeenCalled();
  });

  it("does nothing during shutdown", async () => {
    const { deps, arm } = promoter();
    deps.isShuttingDown.mockReturnValue(true);
    arm({ ...retry, delayMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(deps.promote).not.toHaveBeenCalled();
  });

  it("reports a failed promotion without throwing", async () => {
    const { deps, arm } = promoter();
    const failure = new Error("database unavailable");
    deps.promote.mockRejectedValue(failure);
    arm({ ...retry, delayMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(deps.onError).toHaveBeenCalledWith(failure, retry);
  });
});
