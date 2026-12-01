import { Router } from "express";
import type { Db } from "@tickernelz/wardmote-db";
import { normalizeIssueIdentifier } from "@tickernelz/wardmote-shared";
import { accessService, issueService } from "../services/index.js";
import { canActorReadHeartbeatRun } from "../services/heartbeat-run-privacy.js";
import { buildIssueLiveProgress } from "../services/issue-live-progress.js";
import { createRunSecretRedactionRegistry } from "../services/run-secret-redaction.js";
import type { RunLogStore } from "../services/run-log-store.js";
import { getAccessibleResource } from "./authz.js";

export function issueLiveProgressRoutes(db: Db, options: { logStore?: RunLogStore } = {}) {
  const router = Router();
  const access = accessService(db);
  const issueSvc = issueService(db);
  const runRedactions = createRunSecretRedactionRegistry(db);

  router.get("/issues/:issueId/live-progress", async (req, res) => {
    const rawId = req.params.issueId as string;
    const identifier = normalizeIssueIdentifier(rawId);
    const issue = await getAccessibleResource(
      req,
      res,
      identifier ? issueSvc.getByIdentifier(identifier) : issueSvc.getById(rawId),
      "Issue not found",
    );
    if (!issue) return;

    const telemetry = await access.decide({
      actor: req.actor,
      action: "company_scope:read",
      resource: { type: "company", companyId: issue.companyId },
    });
    if (!telemetry.allowed) {
      res.status(403).json({ error: "Run telemetry is outside this actor's authorization boundary" });
      return;
    }

    const readable = await canActorReadHeartbeatRun(db, access, req.actor, {
      companyId: issue.companyId,
      scopeKind: "issue",
      issueId: issue.id,
    });
    if (!readable) {
      res.status(404).json({ error: "Issue not found" });
      return;
    }

    const progress = await buildIssueLiveProgress(db, issue, { logStore: options.logStore });
    res.set("Cache-Control", "no-cache, no-store");
    res.json(
      progress.activeRun
        ? await runRedactions.redactForRun(issue.companyId, progress.activeRun.runId, progress)
        : progress,
    );
  });

  return router;
}
