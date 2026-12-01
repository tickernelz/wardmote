export interface AutomaticRetrySuccessor {
  status: string;
  scheduledRetryAt?: string | null;
}

const PENDING_RETRY_STATUSES = new Set(["scheduled_retry", "queued", "running"]);

export function automaticRetryMarker(
  successor: AutomaticRetrySuccessor | undefined,
  errorCode: string,
): { label: string; detail: string } | null {
  if (!successor?.scheduledRetryAt) return null;
  if (PENDING_RETRY_STATUSES.has(successor.status)) {
    return { label: "Retrying", detail: `The run stopped (${errorCode}). Retrying automatically.` };
  }
  if (successor.status === "succeeded") {
    return { label: "Retried", detail: `The run stopped (${errorCode}) and the automatic retry succeeded.` };
  }
  return {
    label: "Retried",
    detail: `The run stopped (${errorCode}). The automatic retry did not finish; see the latest run.`,
  };
}
