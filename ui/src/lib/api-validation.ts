import { ApiError } from "@/api/client";

export interface ApiValidationIssue {
  path: PropertyKey[];
  message: string;
  code?: string;
  origin?: string;
  minimum?: number;
  maximum?: number;
}

export function apiValidationIssues(error: unknown): ApiValidationIssue[] | null {
  if (!(error instanceof ApiError) || !error.body || typeof error.body !== "object") return null;
  const details = (error.body as { details?: unknown }).details;
  const raw = Array.isArray(details)
    ? details
    : details && typeof details === "object" && Array.isArray((details as { issues?: unknown }).issues)
      ? (details as { issues: unknown[] }).issues
      : null;
  if (!raw) return null;
  const issues = raw.flatMap((issue): ApiValidationIssue[] => {
    if (!issue || typeof issue !== "object") return [];
    const { path, message, code, origin, minimum, maximum } = issue as Record<string, unknown>;
    if (typeof message !== "string") return [];
    return [
      {
        path: Array.isArray(path) ? (path as PropertyKey[]) : [],
        message,
        ...(typeof code === "string" ? { code } : {}),
        ...(typeof origin === "string" ? { origin } : {}),
        ...(typeof minimum === "number" ? { minimum } : {}),
        ...(typeof maximum === "number" ? { maximum } : {}),
      },
    ];
  });
  return issues.length ? issues : null;
}

function issueDetail(issue: ApiValidationIssue): string {
  const unit = issue.origin === "string" ? " characters" : issue.origin === "array" ? " entries" : "";
  if (issue.code === "too_big" && issue.maximum !== undefined) return `use at most ${issue.maximum}${unit}`;
  if (issue.code === "too_small" && issue.minimum !== undefined) {
    return issue.minimum <= 1 && unit ? "required" : `use at least ${issue.minimum}${unit}`;
  }
  return issue.message;
}

export function apiValidationMessage(error: unknown, fieldLabels: Record<string, string> = {}): string | null {
  const issues = apiValidationIssues(error);
  if (!issues) return null;
  const parts = new Set<string>();
  for (const issue of issues) {
    const field = issue.path.length > 0 ? String(issue.path[0]) : "";
    parts.add(`${fieldLabels[field] ?? (field || "Request")}: ${issueDetail(issue)}`);
  }
  return [...parts].join("; ");
}
