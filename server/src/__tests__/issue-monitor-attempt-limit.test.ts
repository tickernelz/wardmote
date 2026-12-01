import { describe, expect, it } from "vitest";
import { eligibleIssueMonitorWait } from "../services/issue-monitors.ts";
import { hasUnconsumedIssueMonitorPath } from "../services/recovery/issue-graph-liveness.ts";

const NOW = new Date("2026-04-11T12:00:00.000Z");
const NEXT_CHECK_AT = new Date("2026-04-11T12:10:00.000Z");

function monitoredIssue(monitor: Record<string, unknown>, attempts: number) {
  return {
    assigneeAgentId: "agent-1",
    assigneeUserId: null,
    status: "in_progress",
    monitorNextCheckAt: NEXT_CHECK_AT,
    monitorAttemptCount: attempts,
    executionPolicy: {
      mode: "normal",
      commentRequired: true,
      stages: [],
      monitor: { nextCheckAt: NEXT_CHECK_AT.toISOString(), notes: "Check deploy", ...monitor },
    },
    executionState: null,
  };
}

describe("issue monitor attempt limit", () => {
  it.each([500, 5000])("keeps a monitor without maxAttempts live at attempt %i", (attempts) => {
    const issue = monitoredIssue({}, attempts);

    expect(eligibleIssueMonitorWait(issue as never, "agent-1", NOW)).toBe(NEXT_CHECK_AT.toISOString());
    expect(hasUnconsumedIssueMonitorPath(issue as never, NOW)).toBe(true);
  });

  it("stops a monitor once the attempts it was limited to are used", () => {
    const issue = monitoredIssue({ maxAttempts: 100 }, 100);

    expect(eligibleIssueMonitorWait(issue as never, "agent-1", NOW)).toBeNull();
    expect(hasUnconsumedIssueMonitorPath(issue as never, NOW)).toBe(false);
  });
});
