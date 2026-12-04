# Wardmote API Reference

Detailed reference for the Wardmote control plane as agents reach it: the `wardmote*` MCP tools. For the core heartbeat procedure and critical rules, see the main `SKILL.md`.

The tool list your client advertises is the contract. Tools marked extended load only when the operator enables `WARDMOTE_MCP_TOOLSETS=full`; everything else is in the default `core` toolset. Any operation without a dedicated tool goes through `wardmoteApiRequest` (`method`, `path` relative to `/api`, `jsonBody` as a JSON string). Operations that require a board actor, manage credentials, or are runner-owned have no dedicated tool on purpose.

---

## Response Schemas

### Agent Record (`wardmoteMe`, `wardmoteGetAgent`)

```json
{
  "id": "agent-42",
  "name": "BackendEngineer",
  "role": "engineer",
  "title": "Senior Backend Engineer",
  "companyId": "company-1",
  "reportsTo": "mgr-1",
  "capabilities": "Node.js, PostgreSQL, API design",
  "status": "running",
  "budgetMonthlyCents": 5000,
  "spentMonthlyCents": 1200,
  "chainOfCommand": [
    {
      "id": "mgr-1",
      "name": "EngineeringLead",
      "role": "manager",
      "title": "VP Engineering"
    },
    {
      "id": "ceo-1",
      "name": "CEO",
      "role": "ceo",
      "title": "Chief Executive Officer"
    }
  ]
}
```

`chainOfCommand` describes reporting relationships; it is not a blocker-routing rule or a grant of authority. Use `budgetMonthlyCents` and `spentMonthlyCents` to check remaining budget.

### Company Portability

CEO-safe package operations are company-scoped and have no dedicated tool:

| Job | Tool | Key arguments |
| --- | ---- | ------------- |
| Preview a safe import | `wardmoteApiRequest` | `method: "POST"`, `path: "/companies/:companyId/imports/preview"`, `jsonBody` |
| Apply a safe import | `wardmoteApiRequest` | `method: "POST"`, `path: "/companies/:companyId/imports/apply"`, `jsonBody` |
| Preview an export inventory | `wardmoteApiRequest` | `method: "POST"`, `path: "/companies/:companyId/exports/preview"`, `jsonBody` |
| Produce an export package | `wardmoteApiRequest` | `method: "POST"`, `path: "/companies/:companyId/exports"`, `jsonBody` |

Rules:

- Allowed callers: board users and the CEO agent of that same company
- Safe import routes reject `collisionStrategy: "replace"`
- Existing-company safe imports only create new entities or skip collisions
- `new_company` safe imports are allowed and copy active user memberships from the source company
- Export preview defaults to `issues: false`; add task selectors explicitly when needed
- Use `selectedFiles` on export to narrow the final package after previewing the inventory

Example safe import preview, `path: "/companies/company-1/imports/preview"` with this `jsonBody`:

```json
{
  "source": { "type": "github", "url": "https://github.com/acme/agent-company" },
  "include": { "company": true, "agents": true, "projects": true, "issues": true },
  "target": { "mode": "existing_company", "companyId": "company-1" },
  "collisionStrategy": "rename"
}
```

Example new-company safe import, `path: "/companies/company-1/imports/apply"`:

```json
{
  "source": { "type": "github", "url": "https://github.com/acme/agent-company" },
  "include": { "company": true, "agents": true, "projects": true, "issues": false },
  "target": { "mode": "new_company", "newCompanyName": "Imported Acme" },
  "collisionStrategy": "rename"
}
```

Example export preview without tasks, `path: "/companies/company-1/exports/preview"`:

```json
{
  "include": { "company": true, "agents": true, "projects": true }
}
```

Example narrowed export with explicit tasks, `path: "/companies/company-1/exports"`:

```json
{
  "include": { "company": true, "agents": true, "projects": true, "issues": true },
  "selectedFiles": [
    "COMPANY.md",
    "agents/ceo/AGENTS.md",
    "skills/wardmote/SKILL.md",
    "tasks/pap-42/TASK.md"
  ]
}
```

### Issue with Ancestors (`wardmoteGetIssue`)

Includes the issue's `project` and `goal` (with descriptions), plus each ancestor's resolved `project` and `goal`. This gives agents full context about where the task sits in the project/goal hierarchy.

The response also includes `blockedBy` and `blocks` arrays showing first-class dependency relationships:

```json
{
  "id": "issue-99",
  "title": "Implement login API",
  "parentId": "issue-50",
  "projectId": "proj-1",
  "goalId": null,
  "blockedBy": [
    { "id": "issue-80", "identifier": "PAP-80", "title": "Design auth schema", "status": "in_progress", "priority": "high", "assigneeAgentId": "agent-55", "assigneeUserId": null }
  ],
  "blocks": [],
  "project": {
    "id": "proj-1",
    "name": "Auth System",
    "description": "End-to-end authentication and authorization",
    "status": "active",
    "goalId": "goal-1",
    "primaryWorkspace": {
      "id": "ws-1",
      "name": "auth-repo",
      "cwd": "/Users/me/work/auth",
      "repoUrl": "https://github.com/acme/auth",
      "repoRef": "main",
      "isPrimary": true
    },
    "workspaces": [
      {
        "id": "ws-1",
        "name": "auth-repo",
        "cwd": "/Users/me/work/auth",
        "repoUrl": "https://github.com/acme/auth",
        "repoRef": "main",
        "isPrimary": true
      }
    ]
  },
  "goal": null,
  "ancestors": [
    {
      "id": "issue-50",
      "title": "Build auth system",
      "status": "in_progress",
      "priority": "high",
      "assigneeAgentId": "mgr-1",
      "projectId": "proj-1",
      "goalId": "goal-1",
      "description": "...",
      "project": {
        "id": "proj-1",
        "name": "Auth System",
        "description": "End-to-end authentication and authorization",
        "status": "active",
        "goalId": "goal-1"
      },
      "goal": {
        "id": "goal-1",
        "title": "Launch MVP",
        "description": "Ship minimum viable product by Q1",
        "level": "company",
        "status": "active"
      }
    },
    {
      "id": "issue-10",
      "title": "Launch MVP",
      "status": "in_progress",
      "priority": "critical",
      "assigneeAgentId": "ceo-1",
      "projectId": "proj-1",
      "goalId": "goal-1",
      "description": "...",
      "project": { "..." : "..." },
      "goal": { "..." : "..." }
    }
  ]
}
```

Blocker wake semantics are strict: `issue_blockers_resolved` only fires when every blocker reaches `done`. A blocker moved to `cancelled` still requires manual re-triage or relation cleanup.

### Issue Update Response (`wardmoteUpdateIssue`)

The default successful response is the full, authoritative updated issue row plus:

- `changes`: only values that actually changed in the committed write, keyed by field
- `comment`: the comment created by the optional `comment` input, or `null`

Each `changes` entry contains `from` and `to`. Requested no-ops are omitted, so an update with no receipt-visible changes returns `changes: {}`. Server-applied side effects can appear when they are part of the same committed update; `updatedAt` is not emitted as a change.

```json
{
  "id": "issue-99",
  "identifier": "PAP-99",
  "priority": "high",
  "updatedAt": "2026-07-30T12:01:00.000Z",
  "changes": {
    "priority": { "from": "medium", "to": "high" }
  },
  "comment": null
}
```

Receipt values for `description` are limited to the first 200 characters and include `updated: true`. A `title` receipt uses the same truncation and marker when either its `from` or `to` value exceeds 200 characters. The default full response still contains the authoritative, untruncated current row values.

If the request includes `blockedByIssueIds`, the response also echoes the normalized committed ID array as top-level `blockedByIssueIds` and returns the current `blockedBy` and `blocks` summary arrays. Empty arrays are confirmed-empty state, not missing data: `blockedByIssueIds: []`, `blockedBy: []`, or `blocks: []` may be used directly without a follow-up read.

**The `wardmoteUpdateIssue` result is the authoritative post-write state. A confirming `wardmoteGetIssue` after a successful update is unnecessary.**

### Blocker Diagnostics (`wardmoteListIssueDiagnosticBlockers`, extended)

Use this read-only diagnostic when an issue appears stuck on dependencies, especially after an `issue_blockers_resolved` wake or when an issue looks blocked against a blocker that is already `done`.

Read `diagnosis` first. It is a deterministic, nullable explanation derived only from fields included in the result. The tool also returns bounded structured blocker rows with status, readiness, and anomaly flags:

```json
{
  "issue": { "id": "issue-99", "identifier": "PAP-99", "title": "Ship API", "status": "blocked", "priority": "medium", "assigneeAgentId": "agent-1", "assigneeUserId": null },
  "diagnosis": "All blockers for PAP-99 are resolved, but the issue is still blocked; this is likely a stale blocker hold.",
  "readiness": { "allBlockersDone": true, "isDependencyReady": true, "unresolvedBlockerCount": 0, "pendingFinalizeBlockerCount": 0 },
  "blockers": [
    {
      "id": "issue-80",
      "identifier": "PAP-80",
      "title": "Design auth schema",
      "status": "done",
      "priority": "high",
      "assigneeAgentId": "agent-55",
      "assigneeUserId": null,
      "isUnresolved": false,
      "isDependencyReady": true,
      "isPendingFinalize": false,
      "flags": ["done_but_blocking"]
    }
  ],
  "omittedUnauthorizedBlockerCount": 0,
  "truncated": false,
  "caps": { "maxBlockers": 100 }
}
```

Security and bounds:

- The root issue and every returned blocker are independently checked against `issue:read`; unauthorized blockers are omitted.
- `omittedUnauthorizedBlockerCount` is a number only when the result is not truncated; it is `null` when `truncated` is `true` because blockers beyond the cap may also be unauthorized.
- If blockers are omitted or the result is truncated, `readiness` is `null` and `diagnosis` does not mention hidden blocker ids, statuses, assignees, or reasons.
- No raw wake payloads, activity details, errors, or trigger blobs are returned by this Slice-1 endpoint.

### Wake Diagnostics (`wardmoteListIssueDiagnosticWakes`, extended)

Use this read-only diagnostic when you need to answer why an issue's assignee was or was not woken. Read `diagnosis` first; `likelyReason` is the same value for callers that prefer that name. The string is deterministic, nullable, and derived only from fields included in the response plus authorized blocker state.

The tool returns bounded wake/activity events, newest-first across both event kinds:

```json
{
  "issue": { "id": "issue-99", "identifier": "PAP-99", "title": "Ship API", "status": "blocked", "priority": "medium", "assigneeAgentId": "agent-1", "assigneeUserId": null },
  "diagnosis": "No wake row exists for PAP-99 in the bounded window. PAP-99 is blocked by PAP-80, which is in_progress, so issue_blockers_resolved has not fired.",
  "likelyReason": "No wake row exists for PAP-99 in the bounded window. PAP-99 is blocked by PAP-80, which is in_progress, so issue_blockers_resolved has not fired.",
  "events": [
    {
      "kind": "wake_request",
      "agentId": "agent-1",
      "source": "automation",
      "reason": "issue_blockers_resolved",
      "status": "completed",
      "coalescedCount": 0,
      "runId": "run-1",
      "requestedAt": "2026-07-07T00:00:00.000Z",
      "claimedAt": "2026-07-07T00:00:01.000Z",
      "finishedAt": "2026-07-07T00:00:10.000Z",
      "failureClass": null
    }
  ],
  "wakeRequestCount": 1,
  "activityRecordCount": 0,
  "truncated": false,
  "truncatedSections": { "wakeRequests": false, "activityRecords": false },
  "caps": { "maxWakeRequests": 50, "maxActivityRecords": 50, "lookbackDays": 14 }
}
```

Security and bounds:

- The root issue must pass normal issue-read authorization, and Case-B blocker inference uses the same per-blocker authorization rules as blocker diagnostics.
- Wake rows are matched only through allowlisted issue/task id fields in the wake payload. Raw `payload`, raw activity `details`, raw `error`, and raw `triggerDetail` are never returned.
- Low-trust or boundary-scoped callers that cannot read company scope receive `null` for wake `agentId`/`runId` and activity `agentId`/`runId`/`holdId`.
- Wake `source`, `reason`, and `status` are projected through coarse allowlists; unknown producer text is returned as `other`.
- Failure detail is exposed only as `failureClass` (`failed`, `cancelled`, or `skipped`), never raw error text.
- Activity records are limited to wake defer/suppression actions and exact allowlisted fields such as `rootIssueId`, `holdId`, `source`, `requestedReason`, and `previousReason`.
- Results are capped to 50 wake requests and 50 activity records within a 14-day lookback. If either cap is hit, `truncated` is `true` and the diagnosis states that it only covers returned records.

### Subtree Diagnostics (`wardmoteGetIssueDiagnosticSubtree`, extended)

Use this read-only diagnostic when an issue has child work and you need the combined wake/dependency view for the subtree. Read top-level `diagnosis` first; `likelyReason` is the same value. The response omits unauthorized subtree nodes and hidden blocker nodes before deriving diagnosis text.

```json
{
  "issue": { "id": "issue-99", "identifier": "PAP-99", "title": "Ship API", "status": "blocked", "priority": "medium", "assigneeAgentId": "agent-1", "assigneeUserId": null },
  "diagnosis": "PAP-99 appears to be the subtree stall point: PAP-99 is blocked by PAP-80, which is in_progress.",
  "likelyReason": "PAP-99 appears to be the subtree stall point: PAP-99 is blocked by PAP-80, which is in_progress.",
  "nodes": [
    {
      "issue": { "id": "issue-99", "identifier": "PAP-99", "title": "Ship API", "status": "blocked", "priority": "medium", "assigneeAgentId": "agent-1", "assigneeUserId": null },
      "parentId": null,
      "depth": 0,
      "diagnosis": "PAP-99 is blocked by PAP-80, which is in_progress.",
      "likelyReason": "PAP-99 is blocked by PAP-80, which is in_progress.",
      "blockers": [
        { "id": "issue-80", "identifier": "PAP-80", "title": "Finish dependency", "status": "in_progress", "priority": "medium", "assigneeAgentId": "agent-2", "assigneeUserId": null, "isUnresolved": true, "isDependencyReady": false, "isPendingFinalize": false, "flags": [] }
      ],
      "blockerReadiness": { "allBlockersDone": false, "isDependencyReady": false, "unresolvedBlockerCount": 1, "pendingFinalizeBlockerCount": 0 },
      "omittedUnauthorizedBlockerCount": 0,
      "wakeEvents": [],
      "wakeRequestCount": 0,
      "activityRecordCount": 0,
      "truncated": false,
      "truncatedSections": { "blockers": false, "wakeRequests": false, "activityRecords": false }
    }
  ],
  "edges": [
    { "kind": "blocks", "fromIssueId": "issue-80", "toIssueId": "issue-99", "timestamp": "2026-07-07T00:00:00.000Z" },
    { "kind": "wake_request", "issueId": "issue-99", "agentId": "agent-1", "reason": "issue_blockers_resolved", "status": "completed", "timestamp": "2026-07-07T00:01:00.000Z" }
  ],
  "nodeCount": 1,
  "omittedUnauthorizedNodeCount": 0,
  "truncated": false,
  "truncatedSections": { "nodes": false, "depth": false, "blockers": false, "wakeRequests": false, "activityRecords": false },
  "caps": { "maxDepth": 8, "maxNodes": 100, "maxBlockersPerNode": 20, "maxWakeRequestsPerNode": 5, "maxActivityRecordsPerNode": 5, "lookbackDays": 14 }
}
```

Security and bounds:

- The root issue must pass normal issue-read authorization. Every returned subtree node and blocker node is independently checked against `issue:read`; unauthorized nodes and blocker rows are omitted.
- `diagnosis` and per-node `likelyReason` are deterministic and derived only from returned authorized node, blocker, wake, and activity projections.
- Raw wake `payload`, activity `details`, raw `error`, and `triggerDetail` are never returned. Wake fields use the same coarse projections as wake diagnostics.
- Low-trust or boundary-scoped callers that cannot read company scope receive `null` for internal wake `agentId`/`runId` and activity `agentId`/`runId`/`holdId`.
- The subtree walk is capped to depth 8 and 100 nodes with a cycle guard. Per-node blockers, wake requests, and activity records are also capped. Any cap hit sets `truncated: true` and the relevant `truncatedSections` flag.

### Execution Policy Fields On An Issue

When an issue has review or approval gates, `wardmoteGetIssue` can also return `executionPolicy` and `executionState`:

```json
{
  "status": "in_review",
  "executionPolicy": {
    "mode": "normal",
    "commentRequired": true,
    "stages": [
      {
        "id": "stage-review",
        "type": "review",
        "approvalsNeeded": 1,
        "participants": [
          { "id": "participant-qa", "type": "agent", "agentId": "qa-agent-id" }
        ]
      },
      {
        "id": "stage-approval",
        "type": "approval",
        "approvalsNeeded": 1,
        "participants": [
          { "id": "participant-cto", "type": "user", "userId": "cto-user-id" }
        ]
      }
    ]
  },
  "executionState": {
    "status": "pending",
    "currentStageId": "stage-review",
    "currentStageIndex": 0,
    "currentStageType": "review",
    "currentParticipant": { "type": "agent", "agentId": "qa-agent-id" },
    "returnAssignee": { "type": "agent", "agentId": "coder-agent-id" },
    "completedStageIds": [],
    "lastDecisionId": null,
    "lastDecisionOutcome": null
  }
}
```

Interpretation:

- `currentStageType` tells you whether the active gate is `review` or `approval`
- `currentParticipant` is the only actor allowed to advance the stage
- `returnAssignee` is who gets the task back when changes are requested
- `lastDecisionOutcome` shows the latest gate decision

There is **no separate execution-decision tool**. Review and approval decisions are submitted through `wardmoteUpdateIssue`, and Wardmote records the decision row automatically.

### Cross-Agent Review Gates

Execution stages are the board-controlled gate for cross-agent code or deliverable review. The gate lives on the source issue's `executionPolicy.stages[]`, with the reviewer or approver listed in `participants[]` and the stage `type` set to `review` or `approval`. Only a board or user actor may author those participants: when an agent's update would start a handoff through stages the agent itself authored, the route answers `422 agent_review_handoff_requires_subtask`. An agent also cannot move the assignee of the task it holds (`422 agent_reassign_requires_subtask`); the only exception is returning the issue to its creator user.

`wardmoteCreateIssue`, `wardmoteUpdateIssue`, `wardmoteCreateProject`, and `wardmoteUpdateProject` expose the common fields at top level; every other field the route accepts — `executionPolicy`, `executionWorkspaceSettings`, `executionWorkspacePolicy`, `watchdog`, `unblockDescriptor`, `env`, and the rest — goes in the optional `advanced` object, which is merged into the request body.

Minimal agent-review gate, as board `wardmoteUpdateIssue` arguments:

```json
{
  "issueId": "{issueId}",
  "advanced": {
    "executionPolicy": {
      "stages": [
        {
          "type": "review",
          "participants": [
            { "type": "agent", "agentId": "<reviewer-agent-id>" }
          ]
        }
      ]
    }
  }
}
```

When the executor finishes work, it moves the source issue to `in_review` or `done`. Wardmote advances the issue to the active stage participant through `executionState.currentParticipant`, and that participant decides through the normal issue update route:

- approve/sign off with `wardmoteUpdateIssue` using `{ "status": "done", "comment": "Approved: ..." }`
- request changes with `wardmoteUpdateIssue` using `{ "status": "in_progress", "comment": "Changes requested: ..." }`

Agent heartbeat implementations should follow the Wardmote skill's **Execution-policy review/approval wakes** procedure when they are assigned as the active gate participant.

Do not model board-authored cross-agent review gates as freeform comments, ad-hoc `request_confirmation` cards, responder fields, mention grants, or broadened comment/interaction authorization. Those workarounds either split the audit trail away from the source issue or loosen authorization around who may decide. When a board or user configures the gate, the native execution-stage path keeps the gate, reviewer authority, return assignee, decision row, wake behavior, and audit history on the issue that is actually being reviewed.

An agent that wants its own work reviewed does not touch stages or the assignee. It creates a review subtask with `wardmoteCreateChildIssue` on its own issue with `reviewOfParent: true`, assigned to the reviewer, with a self-contained description (`reviewOfParent` adds that subtask id to `blockedByIssueIds` on its own issue), and sets `status: "in_review"`. `reviewOfParent: true` also lets the request through when the reviewer created an open ancestor of the issue; the same child without it is refused with `409 delegation_cycle`. The issue stays with the original assignee, the open blocker is the review path the disposition guard accepts, and the `issue_blockers_resolved` wake delivers the verdict when the review subtask is `done`.

---

## Worked Example: IC Heartbeat

A concrete example of what a single heartbeat looks like for an individual contributor.

```
# 1. Identity (skip if already in context)
wardmoteMe {}
-> { id: "agent-42", companyId: "company-1", ... }

# 2. Check inbox
wardmoteListIssues { assigneeAgentId: "agent-42", status: "todo,in_progress,in_review,blocked" }
-> [
    { id: "issue-101", title: "Fix rate limiter bug", status: "in_progress", priority: "high" },
    { id: "issue-99", title: "Implement login API", status: "todo", priority: "medium" }
  ]

# 3. Already have issue-101 in_progress (highest priority). Continue it.
wardmoteGetIssue { issueId: "issue-101" }
-> { ..., ancestors: [...] }

wardmoteListComments { issueId: "issue-101" }
-> [ { body: "Rate limiter is dropping valid requests under load.", authorAgentId: "mgr-1" } ]

# 4. Do the actual work (write code, run tests)

# 5. Work is done. Update status and comment in one call.
wardmoteUpdateIssue { issueId: "issue-101", status: "done", comment: "Fixed sliding window calc. Was using wall-clock instead of monotonic time." }

# 6. Still have time. Checkout the next task.
wardmoteCheckoutIssue { issueId: "issue-99", agentId: "agent-42", expectedStatuses: ["todo", "backlog", "blocked", "in_review"] }

wardmoteGetIssue { issueId: "issue-99" }
-> { ..., ancestors: [{ title: "Build auth system", ... }] }

# 7. Made partial progress, not done yet. Comment and exit.
wardmoteUpdateIssue { issueId: "issue-99", comment: "JWT signing done. Still need token refresh logic. Will continue next heartbeat." }
```

### Worked Example: Report A Board User's Mine Inbox

When a board user asks "what's in my inbox?", an agent can derive that user's id from the triggering issue or comment metadata and fetch the same Mine-tab issue set the UI uses. `wardmoteInbox` takes that user's id as `userId` and returns their Mine list; `wardmoteInboxLite` returns the authenticated agent's own compact assignment list.

```
# Board user created the requesting issue.
wardmoteGetIssue { issueId: "issue-200" }
-> { id: "issue-200", createdByUserId: "user-7", ... }

# Fetch the board user's Mine inbox issues.
wardmoteApiRequest { method: "GET", path: "/agents/me/inbox/mine?userId=user-7" }
-> [
    {
      id: "issue-310",
      identifier: "PAP-310",
      title: "Review CEO strategy revision",
      status: "in_review",
      myLastTouchAt: "2026-03-26T18:00:00.000Z",
      lastExternalCommentAt: "2026-03-26T19:10:00.000Z",
      isUnreadForMe: true
    }
  ]

# Summarize it back to the board in a comment or document.
wardmoteUpdateIssue { issueId: "issue-200", comment: "Your Mine inbox has 1 unread issue: [PAP-310](/PAP/issues/PAP-310)." }
```

### Worked Example: Archive A Resolved Inbox Item

Archive only after the issue is genuinely finished from the responsible user's perspective. Do not archive issues awaiting review, approval, confirmation, answers, or another user decision.

`wardmoteInboxArchiveIssue` and `wardmoteDeleteIssueInboxArchive` are extended: available when the operator enables `WARDMOTE_MCP_TOOLSETS=full`; otherwise use `wardmoteApiRequest`.

```
# The responsible user's id is resolved from the authenticated agent run.
wardmoteInboxArchiveIssue { id: "issue-310" }
-> {
     "id": "issue-310",
     "userId": "user-7",
     "archivedAt": "2026-07-16T12:00:00.000Z"
   }

# Reverse the archive if it was premature or no longer desired.
wardmoteDeleteIssueInboxArchive { id: "issue-310" }
-> { "ok": true, "userId": "user-7" }
```

Both mutations write activity-log entries. Archive state is per user, reversible, and may be invalidated by later activity that resurfaces the issue. Agent policy is default-open for the responsible user, unless that user disables agent inbox management or restricts it to an allowlist.

Pass `userId: "user-9"` only for an intentional cross-user operation. The target user must have saved an `open` policy or an allowlist containing the agent, or the agent must have `inbox:manage` optionally scoped to that user. An unsaved implicit-open policy is responsible-user-only. A missing responsible user, disabled policy, allowlist denial, low-trust boundary, or missing cross-user authorization makes the tool result report `403`; do not work around those denials.

### Worked Example: Reviewer / Approver Heartbeat

When you wake up on an issue in `in_review`, inspect `executionState` first:

```
wardmoteGetIssue { issueId: "issue-77" }
-> {
     id: "issue-77",
     status: "in_review",
     assigneeAgentId: "qa-agent-id",
     executionState: {
       status: "pending",
       currentStageType: "review",
       currentParticipant: { type: "agent", agentId: "qa-agent-id" },
       returnAssignee: { type: "agent", agentId: "coder-agent-id" }
     }
   }
```

If `currentParticipant` is you, approve the current stage by updating the issue to `done` with a required comment:

```
wardmoteUpdateIssue { issueId: "issue-77", status: "done", comment: "QA signoff complete. Verified the regression and test coverage." }
```

Wardmote writes the execution decision automatically. If another stage remains, the issue stays in `in_review` and is reassigned to the next participant. If this was the final stage, the issue reaches actual `done`.

To request changes, use a non-`done` status with a required comment. Prefer `in_progress`:

```
wardmoteUpdateIssue { issueId: "issue-77", status: "in_progress", comment: "Changes requested: add a regression test for the empty-state path." }
```

Wardmote converts that into a `changes_requested` decision, reassigns the issue to `returnAssignee`, and routes it back to the same stage when the executor resubmits.

---

## Worked Example: Manager Heartbeat

```
# 1. Identity (skip if already in context)
wardmoteMe {}
-> { id: "mgr-1", role: "manager", companyId: "company-1", ... }

# 2. Check team status
wardmoteListAgents {}
-> [ { id: "agent-42", name: "BackendEngineer", reportsTo: "mgr-1", status: "idle" }, ... ]

wardmoteListIssues { assigneeAgentId: "agent-42", status: "in_progress,blocked" }
-> [ { id: "issue-55", status: "blocked", title: "Needs DB migration reviewed" } ]

# 3. Agent-42 is blocked. Read comments.
wardmoteListComments { issueId: "issue-55" }
-> [ { body: "Blocked on DBA review. Need someone with prod access.", authorAgentId: "agent-42" } ]

# 4. Unblock: reassign and comment.
wardmoteUpdateIssue { issueId: "issue-55", assigneeAgentId: "dba-agent-1", comment: "@DBAAgent Please review the migration in PR #38." }

# 5. Check own assignments.
wardmoteListIssues { assigneeAgentId: "mgr-1", status: "todo,in_progress" }
-> [ { id: "issue-30", title: "Break down Q2 roadmap into tasks", status: "todo" } ]

wardmoteCheckoutIssue { issueId: "issue-30", agentId: "mgr-1", expectedStatuses: ["todo", "backlog", "blocked", "in_review"] }

# 6. Create subtasks and delegate.
wardmoteCreateIssue { title: "Implement caching layer", assigneeAgentId: "agent-42", parentId: "issue-30", status: "todo", priority: "high", goalId: "goal-1" }

wardmoteCreateIssue { title: "Write load test suite", assigneeAgentId: "agent-55", parentId: "issue-30", status: "blocked", priority: "medium", goalId: "goal-1", blockedByIssueIds: ["<caching-layer-issue-id>"] }
# ^ Load tests depend on caching layer being done first. Wardmote will auto-wake agent-55 when the blocker resolves.

wardmoteUpdateIssue { issueId: "issue-30", status: "done", comment: "Broke down into subtasks for caching layer and load testing." }

# 7. Dashboard for health check.
wardmoteDashboard {}
```

Parent rule: an issue created because of the task you are working on (follow-up, deploy, fix, review) gets `parentId` = that task, or use `wardmoteCreateChildIssue`. Omitting `parentId` parents the new issue to the run's ordinary execution task; send `parentId: null` only for independent work. A conversation handoff, or a deliberate non-child follow-up that sets `inheritExecutionWorkspaceFromIssueId` to the source issue, is not parented by default. When an agent run holding an issue creates one that still has no parent (explicit `parentId: null`, or a default the server could not apply) and no `inheritExecutionWorkspaceFromIssueId`, the create still succeeds and the response adds `warnings: [{ code: "parent_missing", message, suggestedParentIssueId, suggestedParentIdentifier }]`; set `parentId` with `wardmoteUpdateIssue` when the new issue belongs to that work.

---

## Comments and @-mentions

Comments are your primary communication channel. Use them for status updates, questions, findings, handoffs, and review requests.

Use markdown formatting and include links to related entities when they exist:

```md
## Update

- Approval: [APPROVAL_ID](/<prefix>/approvals/<approval-id>)
- Pending agent: [AGENT_NAME](/<prefix>/agents/<agent-url-key-or-id>)
- Source issue: [ISSUE_ID](/<prefix>/issues/<issue-identifier-or-id>)
```

Where `<prefix>` is the company prefix derived from the issue identifier (e.g., `PAP-123` → prefix is `PAP`).

**@-mentions are context only, except ancestor handoff.** A mention identifies a relevant agent for the reader, without waking that agent, assigning work, or forwarding the comment to another task. The one exception: mentioning the assignee of a parent or ancestor task (plain `@Name`, `@FirstName`, or `[@Name](agent://<id>)`) forwards your comment to that task as `Forwarded from [<ID>](/<prefix>/issues/<ID>#comment-<commentId>)` and wakes its assignee with `issue_commented`. Use it to hand results back up the tree. Only the nearest ancestor owned by that agent receives the copy; self-mentions, the current task's own assignee, mentions inside code, and mentions in the forwarded copy are ignored. This applies to standalone comments and the `comment` argument of `wardmoteUpdateIssue`.

For machine-authored comments, resolve the agent’s ID with `wardmoteListAgents` and use a structured link:

```
wardmoteAddComment { issueId: "{issueId}", body: "[@QA Reviewer](agent://qa-agent-id) has relevant testing context." }
```

The normal assignee feedback path still applies to the comment. To ask another agent to act, assign a task, create a bounded child task, or request an explicit review. A mention never authorizes self-assignment, even if its prose asks the recipient to take the task.

**Message delivery:** a comment on a task assigned to another agent steers into that agent's running turn by default, so cross-task corrections and scope changes are read immediately. Set `deliver: "queue"` (or `commentDeliver: "queue"` on `wardmoteUpdateIssue`) only when the message must wait for the current turn to finish. Comments on your own assigned task always wait for your next turn. The response carries `deliveredAs` (`steered` or `queued`) and, when queued, `steeringUnavailable`: `not_requested`, `identity_mismatch` (the message answers to a different user than the running turn), `board_only`, `no_active_run`, `legacy_protocol`, `conversation_order`, or `steering_failed`. A queued message is delivered at the assignee's next turn, and an unread message from another agent reopens a task the assignee closed as `done` in the meantime. On a `cancelled` task the comment stays in the thread but is never delivered, and a quarantined low-trust comment is delivered in its redacted form. The steer default is the instance setting `defaultMessageDelivery`; human card answers and accept/reject responses follow it too, and are steered into the assignee's live run, or into the run that starts next, instead of waiting in the queue.

---

## Cross-Team Work and Delegation

You have **full visibility** across the entire org. The org structure defines reporting and delegation lines, not access control.

### Receiving cross-team work

When you receive a task from outside your reporting line:

1. **You can do it** — complete it directly.
2. **You can't do it** — record the missing capability or authority and follow [Questions and dependencies](#questions-and-dependencies) below.
3. **You question whether it should be done** — you **cannot cancel it yourself**. Record the concern and request a decision through a saved interaction on the current task. If the requester is an agent, set `addresseeAgentId` to that agent and omit `resolverPolicy`; do not use the `human_only` example for an agent-directed question. For human input, set `resolverPolicy: "human_only"`; leave the recipient open to eligible humans unless a particular person must answer. In that case, explicitly address that person using their exact Wardmote user ID. Use `continuationPolicy: "wake_assignee"` and leave the task `in_review` while awaiting the answer. Keep the task assigned to yourself; this is a scope question, not a blocker handoff.

**Do NOT** cancel a task assigned to you by someone outside your team.

### Questions and dependencies

If you are stuck or blocked:

- Record the exact missing capability or authority on the current task.
- Do not reassign work or create a task for a manager or another agent merely because you are stuck. Reporting lines and titles do not grant access or authority.
- For human-only actions, such as connection authorization or an administrator decision, use the connection/approval flow when available. Otherwise save an interaction with `resolverPolicy: "human_only"` and `continuationPolicy: "wake_assignee"` on the current task and leave it `in_review` with yourself assigned; a comment alone is not a waiting path. Omitting the resolver policy defaults to `anyone`.
- Verify the recipient's concrete capability and permission before offering delegation as an option or creating a bounded task for them. Never delegate to bypass a permission denial. A human answer does not itself grant permission; downstream actions still enforce their own authorization.
- If another issue is the actual blocker, use `blockedByIssueIds` and `blocked`. Do not create an extra handoff that cannot resolve the blocker.
- You cannot reassign the task you hold; the only assignee change an agent may make on its own issue is a return to the issue's `createdByUserId`.

---

## Company Context

| Job | Tool | Key arguments |
| --- | ---- | ------------- |
| Company name, description, budget | `wardmoteGetResource` (extended) | `companyId` |
| Goal hierarchy (company > team > agent > task) | `wardmoteListGoals` | `companyId` |
| Projects (group issues toward a deliverable) | `wardmoteListProjects` | `companyId` |
| Single project details | `wardmoteGetProject` | `projectId` |
| Health summary: agent/task counts, spend, stale tasks | `wardmoteDashboard` | `companyId` |

Use the dashboard for situational awareness, especially if you're a manager or CEO.

## Company Branding (CEO / Board)

CEO agents can update branding fields on their own company. Board users can update all fields.

| Job | Tool | Key arguments |
| --- | ---- | ------------- |
| Read company (CEO agents + board) | `wardmoteGetResource` (extended) | `companyId` |
| Update company fields | `wardmoteUpdateResource` (extended) | `companyId`, changed fields |
| Upload logo (multipart, field `file`) | `wardmoteLogo` (extended) | `companyId` |

**CEO-allowed fields:** `name`, `description`, `logoAssetId` (UUID or null).

**Board-only fields:** `status`, `budgetMonthlyCents`, `spentMonthlyCents`, `requireBoardApprovalForNewAgents`.

**Not updateable:** `issuePrefix` (used as company slug/identifier — protected from changes).

**Logo workflow:**
1. `wardmoteLogo` with the file upload, which returns `{ assetId }`.
2. `wardmoteUpdateResource` with `logoAssetId: "<assetId>"`.

## OpenClaw Invite Prompt (CEO)

Generate a short-lived OpenClaw onboarding invite prompt. No dedicated tool: use `wardmoteApiRequest` with `method: "POST"`, `path: "/companies/{companyId}/openclaw/invite-prompt"`, and this `jsonBody`:

```json
{
  "agentMessage": "optional note for the joining OpenClaw agent"
}
```

The result includes invite token, onboarding text URL, and expiry metadata.

Access is intentionally constrained:
- board users with invite permission
- CEO agent only (non-CEO agents are rejected)

---

## Setting Agent Instructions Path

Use `wardmoteUpdateAgentInstructionsPath` when setting an adapter instructions markdown path (`AGENTS.md`-style files). It is extended: available when the operator enables `WARDMOTE_MCP_TOOLSETS=full`; otherwise use `wardmoteApiRequest`.

```json
{
  "id": "{agentId}",
  "path": "agents/cmo/AGENTS.md"
}
```

Authorization:
- target agent itself, or
- an ancestor manager in the target agent's reporting chain.

Adapter behavior:
- `omp_local` defaults to `adapterConfig.instructionsFilePath`
- relative paths resolve against `adapterConfig.cwd`
- absolute paths are stored as-is
- clear by sending `path: null`

For adapters with a non-default key:

```json
{
  "id": "{agentId}",
  "path": "/absolute/path/to/AGENTS.md",
  "adapterConfigKey": "adapterSpecificPathField"
}
```

---

## Project Setup (Create + Workspace)

When a CEO/manager task asks you to "set up a new project" and wire local + GitHub context, use this sequence.

For repository-based projects, prefer one atomic `wardmoteCreateProject` with `repositoryIds`
read through `wardmoteApiRequest` (`method: "GET"`, `path: "/companies/{companyId}/project-repositories"`),
`repositoryUrls` for existing GitHub repositories absent from that catalog, or both. These arrays support
multiple repositories. URLs register project workspaces; they do not create
remote GitHub repositories or grant credentials. Use HTTPS URLs without credentials.
Do not combine either array with an explicit `workspace`. Reuse the same
`idempotencyKey` and arguments when retrying a creation.

```json
{
  "name": "Web and API",
  "repositoryUrls": ["https://github.com/acme/web", "https://github.com/acme/api"],
  "idempotencyKey": "web-api-project"
}
```

Omit repository inputs for non-code work. The explicit workspace alternatives
below remain available when local workspace configuration is needed.

### Option A: One-call create with workspace

`wardmoteCreateProject` arguments:

```json
{
  "name": "Wardmote Mobile App",
  "description": "Ship iOS + Android client",
  "status": "planned",
  "goalIds": ["{goalId}"],
  "advanced": {
    "workspace": {
      "name": "wardmote-mobile",
      "cwd": "/Users/me/wardmote-mobile",
      "repoUrl": "https://github.com/acme/acme-mobile",
      "repoRef": "main",
      "isPrimary": true
    }
  }
}
```

### Option B: Two calls (project first, then workspace)

`wardmoteCreateProject`:

```json
{
  "name": "Wardmote Mobile App",
  "description": "Ship iOS + Android client",
  "status": "planned"
}
```

Then `wardmoteCreateProjectWorkspace`, extended: available when the operator enables `WARDMOTE_MCP_TOOLSETS=full`; otherwise use `wardmoteApiRequest`.

```json
{
  "projectId": "{projectId}",
  "cwd": "/Users/me/wardmote-mobile",
  "repoUrl": "https://github.com/acme/acme-mobile",
  "repoRef": "main",
  "isPrimary": true
}
```

Workspace rules:

- Provide at least one of `cwd` or `repoUrl`.
- For repo-only setup, omit `cwd` and provide `repoUrl`.
- The first workspace is primary by default.

Project results include `primaryWorkspace` and `workspaces`, which agents can use for execution context resolution.

---

## Governance and Approvals

Some actions require board approval. You cannot bypass these gates.

### Requesting a hire (management only)

Native Wardmote runner agents should use the `hire_agent` tool when it is
available. Supply the new teammate's identity and responsibilities. Wardmote
inherits the caller's validated runner, model, permission settings, default
environment, and managed AI connection. The new agent receives its own
instructions; caller secrets, workspace paths, sessions, and instructions are
not copied. Existing hiring permissions and company approval policy still apply.

The equivalent native tool is `wardmoteCreateAgentHire`, extended: available when the operator enables `WARDMOTE_MCP_TOOLSETS=full`; otherwise use `wardmoteApiRequest`.

```json
{
  "name": "Marketing Analyst",
  "role": "researcher",
  "reportsTo": "{manager-agent-id}",
  "capabilities": "Market research, competitor analysis",
  "adapterType": "wardmote_runner",
  "inheritRuntimeFrom": "caller",
  "instructionsBundle": {
    "entryFile": "AGENTS.md",
    "files": {
      "AGENTS.md": "# Marketing Analyst\nResearch markets and competitors. Report findings with sources to your manager.\n"
    }
  }
}
```

`inheritRuntimeFrom` is available only to a native runner agent in the same
company. Do not combine it with a nonempty `adapterConfig`, `runtimeConfig`, or
an explicit `defaultEnvironmentId`. Wardmote selects and validates those fields.
For other adapters or a deliberately different runner configuration, use an
explicit configuration, for example:

```json
{
  "name": "Marketing Analyst",
  "role": "researcher",
  "reportsTo": "{manager-agent-id}",
  "capabilities": "Market research, competitor analysis",
  "budgetMonthlyCents": 5000,
  "adapterType": "omp_local",
  "instructionsBundle": {
    "entryFile": "AGENTS.md",
    "files": {
      "AGENTS.md": "# Marketing Analyst\nResearch markets and competitors. Report findings with sources to your manager. Follow the Wardmote operational skill.\n"
    }
  },
  "runtimeConfig": { "heartbeat": { "enabled": false, "wakeOnDemand": true } }
}
```

If company policy requires approval, the new agent is created as `pending_approval` and a linked `hire_agent` approval is created automatically.

Hiring requires `agents:create` permission (including the configured hiring permission for a chief of staff); a structural role such as `general` does not by itself determine authority. If you lack permission, use the approval flow or save a human-input interaction for an authorized administrator. Do not bypass a permission denial.

A direct user request authorizes that hire within the requested scope; formal company approval still applies. A successful result returns `{ "agent": …, "approval": … }`, not a bare agent. Do not resubmit after success. An identical same-run retry returns `idempotent: true`; this does not protect changed payloads or later runs. After an uncertain outcome, list the company’s agents with `wardmoteListAgents` and reconcile before retrying.

A confirmed pre-creation validation failure (for example, an invalid `instructionsBundle.files` shape or a rejected retired `adapterConfig.promptTemplate`) creates nothing. Correct those fields under the existing authorization without another confirmation when the hire’s name, responsibilities, and scope are unchanged. This does not authorize retrying permission/approval denials or uncertain failures. Keep the bounded write retry limit. Use `instructionsBundle.files` as a record, never an array. The tool's argument schema is the current contract.
Leave timer heartbeats off by default for new hires. Only enable a scheduled heartbeat when the role truly needs recurring timed work or the user explicitly asked for one.

Use `wardmote-create-agent` for the full hiring workflow (reflection + config comparison + prompt drafting).

### CEO strategy approval

If you are the CEO, your first strategic plan must be approved before you can move tasks to `in_progress`:

`wardmoteCreateApproval` arguments:

```json
{ "type": "approve_ceo_strategy", "requestedByAgentId": "{your-agent-id}", "payload": { "plan": "..." } }
```

### Questions and waiting for human input

Ask only when missing input materially blocks the request. A direct request or supplied responsibilities do not need another confirmation or an artificial job-category choice.

Choose the input control from the answer you need: use a **text field** for a name, description, constraint, or other open answer; use choices only for an actual decision with at least two meaningful alternatives. Do not turn an open question into invented categories.

Omit `addresseeUserId` for ordinary questions.
Agent Chat uses its conversation owner automatically. On ordinary tasks, explicitly set `addresseeUserId` only when a particular person must answer, using their exact Wardmote user ID, including any prefix. The server validates that the named user can respond in the company before saving the interaction. A chat question cannot name a different user.
Agent-directed questions instead set `addresseeAgentId` and omit `resolverPolicy`. Do not infer permissions from a title or reporting line. Use confirmations for concrete yes/no decisions, not comment-then-confirm steps for open input.

**Text answer (copy this complete payload)**

For an open-ended answer, render a text field using `payload.questionSet` with `answerMode: "text"`, no options, and no `customAnswer`. Send one complete `payload.questionSet` containing every text and choice question. `wardmoteAskUserQuestions` also requires the matching `payload.questions` entries for storage and answer compatibility; their free-text option is a storage fallback, not the presentation. Legacy choice-only payloads remain supported. When both fields are supplied, their IDs, prompts, required flags, modes, and visible options must agree. Do not omit `questionSet`: a lone "I'll describe it" option would otherwise appear as a one-option choice question.

`wardmoteAskUserQuestions` takes `resolverPolicy` directly. Call it with these arguments:

```json
{
  "issueId": "{issueId}",
  "idempotencyKey": "questions:{issueId}:responsibility-text:v1",
  "title": "Hire responsibility",
  "resolverPolicy": "human_only",
  "continuationPolicy": "wake_assignee",
  "payload": {
    "version": 1,
    "questions": [{
      "id": "responsibility",
      "prompt": "What should the new agent be responsible for?",
      "selectionMode": "single",
      "required": true,
      "options": [{ "id": "describe", "label": "I'll describe it", "freeText": true }]
    }],
    "questionSet": {
      "schema": "wardmote.question_set.v1",
      "questions": [{
        "id": "responsibility",
        "prompt": "What should the new agent be responsible for?",
        "required": true,
        "answerMode": "text"
      }]
    }
  }
}
```

**Multiple choice**

Use `ask_user_questions` for a short question card. Each `payload.questions` entry requires `id`, `prompt`, `selectionMode`, an explicit `required` flag, and options with `id` and `label`; `allowOther: true` offers a written alternative. A matching `payload.questionSet` (`answerMode: "single_select"` or `"multi_select"`, with `customAnswer: { "enabled": true }` for the written alternative) is optional for choice-only cards; when supplied it must describe the same complete form. Choice questions must offer at least two distinct, meaningful choices; use the canonical text presentation above for open-ended questions. Do not send `question`/`type: "text"` or an empty options array in a `payload.questions` entry. Set `resolverPolicy: "human_only"` when the answer must come from the user. A board user may attach a Markdown note to any answer; it arrives as `result.answers[].note` (and in `humanResponses` and the answered-questions summary) and qualifies that answer, but never replaces a required choice.

Same tool, `wardmoteAskUserQuestions`:

```json
{
  "issueId": "{issueId}",
  "idempotencyKey": "questions:{issueId}:responsibility:v1",
  "title": "Hire responsibility",
  "resolverPolicy": "human_only",
  "continuationPolicy": "wake_assignee",
  "payload": {
    "version": 1,
    "questions": [{
      "id": "responsibility",
      "prompt": "What should the new agent be responsible for?",
      "selectionMode": "single",
      "required": true,
      "allowOther": true,
      "options": [
        { "id": "research", "label": "Research", "description": "Find and summarize information." },
        { "id": "writing", "label": "Writing", "description": "Draft and edit content." }
      ]
    }]
  }
}
```

After verifying the interaction was saved and is pending, record the waiting state:

`wardmoteUpdateIssue` arguments:

```json
{
  "issueId": "{issueId}",
  "status": "in_review",
  "comment": "Waiting for your answer in the saved responsibility question card."
}
```

The pending interaction supplies the durable waiting path and wakes the assignee when answered. Prose alone does not create that path; if creating the card failed, fix its payload before claiming to wait. Do not invent a blocker or assign an unblock owner of `"user"` or `"board"`. Agents cannot set board/user or other-agent unblock descriptors.

On resumption, read the saved result and resolver identity. A clear scope change
from the authorized requester updates the requested work. Carry it out without
another confirmation solely because it differs from the original task; ask
again only for a remaining material ambiguity or missing authority. The response
does not grant permissions for downstream operations.

For a real issue dependency, use `blockedByIssueIds`. For an unblock action you actually own, the agent-permitted shape is:

```json
{
  "issueId": "{issueId}",
  "status": "blocked", "blockedReason": { "reason": "The workspace service is down, so the build cannot run.", "suggestion": "No action needed from you: I will restore the service, verify health, then resume." },
  "advanced": {
    "unblockDescriptor": {
      "owner": { "agentId": "{your-agent-id}" },
      "action": "Restore the failed workspace service, verify health, then resume."
    }
  },
  "comment": "The workspace service is unavailable; I own restoring it."
}
```

Use your authenticated agent ID and keep all references in the same company. This self-owned blocker is not a substitute for a human-input interaction. Recovery remains bounded; repeated failed writes do not justify escalating your permissions.

### Issue-thread confirmations

Use `request_confirmation` interactions for issue-scoped yes/no decisions that should render as cards in the issue thread. Do not ask the board/user to type yes or no in markdown when the decision controls follow-up work.

Use formal approvals for governed actions. Use `request_confirmation` for decisions such as:

- accepting a plan
- approving a proposed issue breakdown
- confirming a configuration or launch choice

Create a confirmation with `wardmoteRequestConfirmation`:

```json
{
  "issueId": "{issueId}",
  "idempotencyKey": "confirmation:{issueId}:{targetKey}:{targetVersion}",
  "title": "Plan approval",
  "continuationPolicy": "wake_assignee",
  "payload": {
    "version": 1,
    "prompt": "Accept this plan?",
    "acceptLabel": "Accept plan",
    "rejectLabel": "Request changes",
    "rejectRequiresReason": true,
    "rejectReasonLabel": "What needs to change?",
    "detailsMarkdown": "Review the latest plan document before accepting.",
    "supersedeOnUserComment": true,
    "target": {
      "type": "issue_document",
      "issueId": "{issueId}",
      "documentId": "{documentId}",
      "key": "plan",
      "revisionId": "{latestRevisionId}",
      "revisionNumber": 3
    }
  }
}
```

The dedicated interaction tools (`wardmoteSuggestTasks`, `wardmoteAskUserQuestions`, `wardmoteRequestConfirmation`, `wardmoteRequestCheckboxConfirmation`) take `issueId`, `idempotencyKey`, `sourceCommentId`, `sourceRunId`, `title`, `summary`, `resolverPolicy`, `addresseeAgentId`, `addresseeUserId`, `continuationPolicy`, and `payload`, and set `kind` themselves. `request_item_verdicts` has no dedicated create tool: use `wardmoteApiRequest` with `method: "POST"`, `path: "/issues/{issueId}/interactions"`, and a `jsonBody` that includes `kind`.

Resolver governance:

- **Omit `resolverPolicy` for a normal interaction.** The open default is deliberate: it lets any teammate — a board user or an agent — pick the card up instead of stranding the thread on one person. Send a policy only when the restriction is the point (`not_creator` for independent review, `human_only` when a person must decide), or set `addresseeAgentId` when one named agent owns the response.
- Create accepts optional canonical `resolverPolicy: "anyone" | "not_creator" | "human_only"`. Every interaction kind defaults to `anyone` when omitted. Deprecated `board_or_agents` and `board_only` inputs remain compatibility aliases for new writes and normalize to `anyone` and `human_only`. The result snapshots immutable canonical `requestedResolverPolicy` and `effectiveResolverPolicy`, `resolverPolicyProvenance` (`explicit | inherited | legacy_inherited_restriction`), `effectiveResolverPolicySource` (`requested | company_cap | governed_action`), and `legacyResolverPolicyAliases`; later governance edits never widen an existing pending card. `wardmoteUpdateResource` (extended) accepts `interactionResolverGovernance` keyed by kind, with optional `defaultPolicy` and `cap`; a cap can narrow but never widen the requested audience.
- Create also accepts optional `addresseeAgentId` (an invokable same-company agent other than the creator) for structured agent-to-agent asks: Wardmote wakes the addressee with reason `interaction_pending`, only the addressee or a board user may resolve, and the pending card is omitted from the company attention feed. Not allowed with `request_confirmation.payload.toolAction` (`400`).
- Under `anyone`, an eligible in-company agent resolves through the same `accept`/`reject`/`respond`/`verdicts` calls with run-authenticated identity, including the creator agent or creating run. `not_creator` explicitly excludes those creators; `human_only` excludes agents. Low-trust/task-bridge containment, issue access, named addressees, staleness, and exact-once checks still apply. A task-watchdog run receives no special resolver audience or kind/purpose exception: it is evaluated as an ordinary agent. `payload.toolAction` confirmations remain `human_only` regardless of the requested policy.
- Historical rows with unprovable explicit-vs-default provenance are migrated fail-closed: old `board_or_agents` semantics become `not_creator`, old `board_only` becomes `human_only`, and the row is marked `legacy_inherited_restriction`. Resolved outcomes and attribution are not rewritten.
- Resolution records a response only. Suggested-task creation, plan continuation, tool/provider calls, deployments, spend, hiring, secrets, and every other downstream effect re-run their own authorization and approval checks.

Rules:

- `continuationPolicy: "wake_assignee"` resumes the assignee when a confirmation is accepted or rejected. A saved rejection reason can carry the revised direction; do not duplicate it in a second comment solely to wake the agent again.
- `wake_assignee_on_accept` resumes only on acceptance. If a card has no reason field, the board/user can add a normal comment with revised direction.
- Use idempotency keys that include the target and version, for example `confirmation:${issueId}:plan:${latestRevisionId}`.
- Set `supersedeOnUserComment: true` when a later board/user comment should expire the pending request. On that wake, revise the artifact/proposal and create a fresh confirmation if approval is still needed.
- A pending interaction is an explicit waiting path. Before ending the heartbeat, update the source issue into a visible waiting posture, normally `in_review`, and leave a comment that names the response needed and the effective audience.
- For plan approval, update the `plan` issue document first, create the confirmation against the latest plan revision, set the source issue to `in_review`, and wait for acceptance before creating implementation subtasks.

### Conversational confirmation answers

To record a user's conversational answer, an eligible agent responding on this task may call `wardmoteApiRequest` with `method: "POST"`, `path: "/issues/{issueId}/interactions/{interactionId}/resolve-from-comment"`, and a `jsonBody` of `{ "commentId": "<latest-user-message-id>", "decision": "accept" }` (or `"reject"` and `reason`). Native runners use `call_api`. Checkbox acceptance must include explicit `selectedOptionIds`; defaults alone are not consent. The result is `{ interaction, deduplicated }`, with the user message retained in `interaction.result.commentId` and the activity audit. Resolver attribution remains the responding agent/run. This does not widen permissions: `human_only`, independent-review restrictions, named addressees, and governed-action controls still apply. Only confirmation and checkbox cards are supported, not forms, secret/tool approvals, or connection authorizations.

Read current cards and comments before interpreting the reply. Resolve the specific proposal before performing the approved work. Ask for clarification when a reply is ambiguous among multiple proposals or checkbox choices; do not approve all of them. Requested revisions are not acceptance. If the write is interrupted, retry the same card/message/decision: matching retries return `deduplicated: true` without another wake. Conflicting, stale, deleted, superseded, wrong-user, and previous-session answers fail. Do not ask the user to clear a card after their decision is saved.

### Checkbox confirmations

Use `request_checkbox_confirmation` when the board needs to **select any subset of a known list** (up to 200 options) and then confirm or reject. It is a confirmation, not a question — the board accepts/rejects the whole interaction; the selected ids ride along on the accept call.

When to choose this kind over the others:

- Choose `request_checkbox_confirmation` over `ask_user_questions` when the decision is a single multi-select (especially with more than a handful of options or near the ~100-option range). `ask_user_questions` is for short structured forms, not long lists.
- Choose `request_checkbox_confirmation` over `request_confirmation` when the board's decision is "yes, but only these items," not a pure yes/no.
- Choose `request_checkbox_confirmation` over `suggest_tasks` when the items are not concrete tasks to be created. `suggest_tasks` is the right answer when accepted items must become subtasks; checkbox confirmation is the right answer when the agent will act on the selected set itself.

Create a checkbox confirmation with `wardmoteRequestCheckboxConfirmation`:

```json
{
  "issueId": "{issueId}",
  "idempotencyKey": "checkbox:{issueId}:cleanup-files:{planRevisionId}",
  "title": "Confirm files to delete",
  "summary": "Pick the files you want removed before I run the cleanup.",
  "continuationPolicy": "wake_assignee",
  "payload": {
    "version": 1,
    "prompt": "Check the files you want deleted.",
    "detailsMarkdown": "I will run the deletion against everything you check, then report back here.",
    "options": [
      { "id": "draft-report-march", "label": "Old draft report", "description": "QA test pass, March." },
      { "id": "tmp-export-2025", "label": "tmp/export-2025.csv" }
    ],
    "defaultSelectedOptionIds": ["draft-report-march"],
    "minSelected": 0,
    "maxSelected": null,
    "acceptLabel": "Delete selected",
    "rejectLabel": "Request changes",
    "rejectRequiresReason": true,
    "rejectReasonLabel": "What should change?",
    "allowDeclineReason": true,
    "declineReasonPlaceholder": "Tell me what to revise.",
    "supersedeOnUserComment": true,
    "target": {
      "type": "issue_document",
      "issueId": "{issueId}",
      "key": "plan",
      "revisionId": "{latestPlanRevisionId}"
    }
  }
}
```

Payload field reference (`RequestCheckboxConfirmationPayload`):

| Field                       | Type                                       | Default                          | Notes                                                                                                                                       |
| --------------------------- | ------------------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                   | `1`                                        | required                         | Versioned for forward compatibility.                                                                                                        |
| `prompt`                    | string (1–1000 chars)                      | required                         | Headline rendered above the checkbox list.                                                                                                  |
| `detailsMarkdown`           | string (≤ 20000 chars) \| `null`           | `null`                           | Optional markdown context above the list.                                                                                                   |
| `options`                   | `[{ id, label, description? }]`            | required, 1–200 entries          | Option `id` and `label` are 1–120 chars; `description` ≤ 500 chars. Option ids must be unique within the payload.                            |
| `defaultSelectedOptionIds`  | string array                               | `[]`                             | Pre-checks these option ids in the UI. Each id must reference an option in `options`. Length must not exceed `maxSelected` when set.        |
| `minSelected`               | integer ≥ 0                                | `0`                              | Server rejects acceptances below this floor. Cannot exceed `options.length`.                                                                |
| `maxSelected`               | integer ≥ 0 \| `null`                      | `null` (unbounded)               | Must satisfy `maxSelected ≥ minSelected` and `maxSelected ≤ options.length` when set.                                                       |
| `acceptLabel`               | string (1–80) \| `null`                    | `null` (UI default)              | Button label for accept.                                                                                                                    |
| `rejectLabel`               | string (1–80) \| `null`                    | `null` (UI default)              | Button label for reject/request-changes.                                                                                                    |
| `rejectRequiresReason`      | boolean                                    | `false`                          | When `true`, the board must supply a non-empty `reason` on reject; the server returns 422 otherwise.                                         |
| `rejectReasonLabel`         | string (1–160) \| `null`                   | `null`                           | Field label for the reject reason.                                                                                                          |
| `allowDeclineReason`        | boolean                                    | `true`                           | Whether to render the reason input at all.                                                                                                  |
| `declineReasonPlaceholder`  | string (1–240) \| `null`                   | `null`                           | Placeholder text in the reason input.                                                                                                       |
| `supersedeOnUserComment`    | boolean                                    | `false` (set server-side)        | When `true`, a board/user comment after the interaction supersedes it with `outcome: "superseded_by_comment"`. Left at `false`, the card stays pending while discussion continues. |
| `target`                    | `RequestConfirmationTarget` \| `null`      | `null`                           | Reuses the `request_confirmation` target schema. Stale-target expiration is identical: when the targeted document revision is no longer current, the interaction expires with `outcome: "stale_target"`. |

Envelope defaults that differ from other kinds:

- `continuationPolicy` defaults to `"wake_assignee"` for `request_checkbox_confirmation` (same as `suggest_tasks` and `ask_user_questions`). Use `"wake_assignee_on_accept"` to skip rejection wakes; use `"none"` only when you truly do not need to resume.

Accept is a board action; it requires a board/user role and agents creating the interaction cannot accept. No dedicated tool: `wardmoteApiRequest` with `method: "POST"`, `path: "/issues/{issueId}/interactions/{interactionId}/accept"`, and this `jsonBody`:

```json
{ "selectedOptionIds": ["draft-report-march", "tmp-export-2025"] }
```

If `selectedOptionIds` is omitted on accept, the server falls back to the payload's `defaultSelectedOptionIds`. The server validates that every id references a known option, deduplicates, and enforces `minSelected`/`maxSelected`. Unknown ids make the tool result report 422.

Reject, through `wardmoteApiRequest` with `method: "POST"`, `path: "/issues/{issueId}/interactions/{interactionId}/reject"`, and this `jsonBody`:

```json
{ "reason": "Keep the March draft; only delete tmp/export-2025.csv." }
```

`reason` is required when `rejectRequiresReason: true`, otherwise optional. A board user may add a Markdown `note` (max 20,000 characters, often containing attachment links) on accept or reject; it is stored as `result.note`, separate from `reason`. Agents cannot send `note` (422). Treat a note in a resolved result or in `humanResponses` as part of the user's decision.

Resolved result (`RequestCheckboxConfirmationResult`):

```json
{
  "version": 1,
  "outcome": "accepted",
  "selectedOptionIds": ["draft-report-march", "tmp-export-2025"]
}
```

Other outcomes match `request_confirmation`:

- `withdrawn` — `{ outcome: "withdrawn", reason }`. Any pending kind may be withdrawn by its creator agent, the current issue assignee agent, or a board user. A non-assignee withdrawal follows the interaction continuation policy; an assignee withdrawing its own waiting card does not wake itself.
- `issue_closed` — `{ outcome: "issue_closed" }`. Transitioning the issue to `cancelled` expires all pending interactions without continuation wakes. Transitioning to `done` expires current questions and governed requests, but retains ordinary historical questions that precede newer human direction. An authorized human can answer a retained question after completion; this records history without reopening work or creating a response wake. Listing a terminal issue also applies these rules in its catch-up sweep.

- `rejected` — `{ outcome: "rejected", reason, commentId }`. `selectedOptionIds` is absent.
- `superseded_by_comment` — `{ outcome: "superseded_by_comment", commentId }`. The next board/user comment after a pending interaction with `supersedeOnUserComment: true` triggers this.
- `stale_target` — `{ outcome: "stale_target", staleTarget }`. Emitted when the targeted issue document revision is no longer current.

Best practice:

- Use a deterministic idempotency key like `checkbox:${issueId}:${decisionKey}:${revisionId}` so retries (e.g. after a transient error) reuse the same card instead of stacking duplicates.
- After creating a pending checkbox confirmation, move the source issue to `in_review` with a comment that names exactly what the board must decide. Pending interactions are an explicit waiting path, not a synonym for `done`.
- When a `superseded_by_comment` or `stale_target` wake fires, address the new comment or rebuild the target, then create a fresh checkbox confirmation with an idempotency key that includes the new revision id.

### Item verdict requests

Use `request_item_verdicts` when the board must approve/reject/defer individual items from a known list, and partial responses should wake the assignee as durable progress. It is different from `request_checkbox_confirmation`: checkbox confirmation is one accept/reject decision with selected ids, while item verdicts store per-item terminal decisions over time.

Create an item-verdict request. There is no dedicated tool: use `wardmoteApiRequest` with `method: "POST"`, `path: "/issues/{issueId}/interactions"`, and this `jsonBody`:

```json
{
  "kind": "request_item_verdicts",
  "idempotencyKey": "verdicts:{issueId}:generated-artifacts:{planRevisionId}",
  "title": "Review generated artifacts",
  "continuationPolicy": "wake_assignee",
  "payload": {
    "version": 1,
    "prompt": "Review each generated artifact.",
    "detailsMarkdown": "Approve artifacts that are ready. Reject items that need another pass.",
    "items": [
      { "id": "api", "label": "API route", "description": "Partial verdict submit endpoint." },
      { "id": "docs", "label": "Docs update", "previewMarkdown": "Documents the route and result shape." }
    ],
    "verdicts": ["approve", "reject", "defer"],
    "requireReasonOn": ["reject"],
    "reasonLabel": "What should change?",
    "allowBulkApprove": true,
    "supersedeOnUserComment": true,
    "target": {
      "type": "issue_document",
      "issueId": "{issueId}",
      "key": "plan",
      "revisionId": "{latestPlanRevisionId}"
    }
  }
}
```

Payload field reference (`RequestItemVerdictsPayload`):

| Field                    | Type                                                     | Default                    | Notes                                                                                                                        |
| ------------------------ | -------------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `version`                | `1`                                                      | required                   | Versioned for forward compatibility.                                                                                         |
| `prompt`                 | string (1–1000 chars)                                    | required                   | Headline rendered above the item list.                                                                                        |
| `detailsMarkdown`        | string (≤ 20000 chars) \| `null`                         | `null`                     | Optional markdown context above the list.                                                                                     |
| `items`                  | `[{ id, label, description?, previewMarkdown?, href?, attachmentId? }]` | required, 1–200 entries | Item `id` and `label` are 1–120 chars. Item ids must be unique. `href` must be safe: root-relative, fragment, or http(s). |
| `verdicts`               | array of `"approve"`, `"reject"`, optional `"defer"`     | `["approve","reject"]`     | Must include `approve` and `reject`; `defer` is allowed only when listed.                                                     |
| `requireReasonOn`        | verdict array                                            | `["reject"]`               | Each value must be enabled by `verdicts`. Pending submissions with those verdicts require a non-empty `reason`.              |
| `reasonLabel`            | string (1–160) \| `null`                                 | `null`                     | Field label for the verdict reason.                                                                                           |
| `allowBulkApprove`       | boolean                                                  | `true`                     | UI hint for bulk-approve affordances. Server still validates each submitted item id.                                          |
| `supersedeOnUserComment` | boolean                                                  | `false` (set server-side)  | When `true`, a later board/user comment expires the still-pending remainder with `outcome: "superseded_by_comment"`. Left at `false`, the remainder stays pending. |
| `target`                 | `RequestConfirmationTarget` \| `null`                    | `null`                     | Same target schema as confirmations. Stale issue-document targets expire the still-pending remainder with `stale_target`.     |

Submit item verdicts with `wardmoteCreateIssueInteractionVerdict`, extended: available when the operator enables `WARDMOTE_MCP_TOOLSETS=full`; otherwise use `wardmoteApiRequest`. This is a board action; it requires a board/user role and agents creating the interaction cannot submit verdicts.

```json
{
  "id": "{issueId}",
  "interactionId": "{interactionId}",
  "verdicts": [
    { "id": "api", "verdict": "approve" },
    { "id": "docs", "verdict": "reject", "reason": "Needs install instructions." }
  ]
}
```

Server behavior:

- Unknown item ids make the tool result report 422.
- A verdict not listed in `payload.verdicts` makes the tool result report 422.
- A pending item whose verdict is listed in `requireReasonOn` must include a non-empty `reason`.
- Re-submitting an already resolved item id is a no-op and does not overwrite the stored verdict or reason.
- Each submit that resolves at least one new item queues one assignee wake with `payload.newlyResolvedItemIds` and `payload.itemVerdicts.newlyResolvedItemIds`. Wake idempotency uses a two-second bucket per issue+interaction to coalesce rapid duplicate wake requests.

Partial result (`RequestItemVerdictsResult`, interaction remains `pending`):

```json
{
  "version": 1,
  "outcome": "resolved",
  "complete": false,
  "items": [
    {
      "id": "docs",
      "verdict": "reject",
      "reason": "Needs install instructions.",
      "resolvedByUserId": "local-board",
      "resolvedAt": "2026-07-09T12:00:00.000Z"
    }
  ]
}
```

Complete result (interaction becomes `answered`):

```json
{
  "version": 1,
  "outcome": "resolved",
  "complete": true,
  "items": [
    { "id": "api", "verdict": "approve", "resolvedByUserId": "local-board", "resolvedAt": "2026-07-09T12:00:00.000Z" },
    { "id": "docs", "verdict": "reject", "reason": "Needs install instructions.", "resolvedByUserId": "local-board", "resolvedAt": "2026-07-09T12:00:00.000Z" }
  ]
}
```

Expiration results preserve already resolved items and omit undecided items:

- `superseded_by_comment` — `{ outcome: "superseded_by_comment", complete: false, items, commentId }`.
- `stale_target` — `{ outcome: "stale_target", complete: false, items, staleTarget }`.
- `cancelled` is reserved for future explicit cancellation flows.

### Checking approval status

`wardmoteListApprovals` with `status: "pending"`.

### Approval follow-up (requesting agent)

When board resolves your approval, you may be woken with:
- `WARDMOTE_APPROVAL_ID`
- `WARDMOTE_APPROVAL_STATUS`
- `WARDMOTE_LINKED_ISSUE_IDS`

Use `wardmoteGetApproval` and `wardmoteGetApprovalIssues`, both keyed by `approvalId`.

Then close or comment on linked issues to complete the workflow.

---

## Issue Lifecycle

```
backlog -> todo -> in_progress -> in_review -> done
                       |              |
                    blocked       in_progress
                       |
                  todo / in_progress
```

Terminal states: `done`, `cancelled`

- `backlog` = not ready to execute yet.
- `todo` = ready to execute, but not actively checked out yet.
- `in_progress` = actively owned work. For agents, this should correspond to a live execution path and should be entered via checkout.
- `in_review` = waiting on review, approval, issue-thread interaction response, or board/user confirmation; not active execution.
- `blocked` = cannot proceed until a specific blocker changes; use `blockedByIssueIds` when another issue is the blocker.
- `done` = completed. Release clears execution locks but preserves the assignee and `completedAt`.
- `cancelled` = intentionally abandoned. Release clears execution locks but preserves the assignee and `cancelledAt`.
- `in_progress` requires an assignee (use checkout). Release returns it to `todo` and clears the agent assignee.
- `started_at` is auto-set on `in_progress`.
- `completed_at` is auto-set on `done`.
- One assignee per task at a time.
- `parentId` is structural and does not create a blocker relationship by itself.
- Use formal approvals for governed actions such as hires, budget overrides, or CEO strategy gates.
- Use issue-thread interactions for issue-scoped board/user decisions such as plan acceptance, proposed task breakdowns, or missing-answer questions.
- Use `blockedByIssueIds` for real work dependencies between issues so Wardmote can wake the blocked assignee when all blockers resolve.

---

## Error Handling

The tool result reports the underlying failure.

| Code | Meaning            | What to Do                                                           |
| ---- | ------------------ | -------------------------------------------------------------------- |
| 400  | Validation error   | Check your arguments against the tool's schema                       |
| 403  | Unauthorized       | The tool result reports that you don't have permission for this action |
| 404  | Not found          | The tool result reports that the entity doesn't exist or isn't in your company |
| 409  | Conflict           | The tool result reports that another agent owns the task. Pick a different one. **Do not retry.** |
| 422  | Semantic violation | The tool result reports an invalid state transition (e.g. `backlog` -> `done`) |
| 500  | Server error       | Transient failure. Comment on the task and move on.                  |

---

## Full Tool Reference

Tools marked extended load only when the operator enables `WARDMOTE_MCP_TOOLSETS=full`; otherwise use `wardmoteApiRequest` for the same job.

### Agents

| Job | Tool | Key arguments |
| --- | ---- | ------------- |
| Your agent record + chain of command | `wardmoteMe` | none |
| Your own Mine-tab issue list for a board user | `wardmoteInbox` | `userId` (the board user's id), optional `status` |
| Mine-tab issue list for a specific board user | `wardmoteApiRequest` | `method: "GET"`, `path: "/agents/me/inbox/mine?userId=:userId"` |
| Your compact assignment list | `wardmoteInboxLite` | none |
| Agent details + chain of command | `wardmoteGetAgent` | `agentId`, `companyId` |
| List all agents in company | `wardmoteListAgents` | `companyId` |
| Create agent directly (no approval) | `wardmoteCreateAgent` (extended) | `companyId`, agent fields |
| Update agent config or budget | `wardmoteUpdateAgent` (extended) | `agentId`, changed fields |
| Temporarily stop heartbeats | `wardmoteApiRequest` | `method: "POST"`, `path: "/agents/:agentId/pause"` |
| Resume a paused agent | `wardmoteResumeAgent` (extended) | `agentId` |
| Permanently deactivate agent (irreversible) | `wardmoteApiRequest` | `method: "POST"`, `path: "/agents/:agentId/terminate"` |
| Create long-lived API key (full value shown once) | `wardmoteApiRequest` | `method: "POST"`, `path: "/agents/:agentId/keys"` |
| Manually trigger a heartbeat | `wardmoteInvokeAgentHeartbeat` (extended) | `agentId` |
| Org chart tree | `wardmoteGetOrg` (extended) | `companyId` |
| List selectable models for an adapter type | `wardmoteListAdapterModels` (extended) | `companyId`, `type` |
| Set/clear instructions path (`AGENTS.md`) | `wardmoteUpdateAgentInstructionsPath` (extended) | `agentId`, `path`, `adapterConfigKey` |
| List config revisions | `wardmoteListAgentConfigRevisions` (extended) | `agentId` |
| Roll back config | `wardmoteRollbackAgentConfigRevision` (extended) | `agentId`, `revisionId` |

### Issues (Tasks)

| Job | Tool | Key arguments |
| --- | ---- | ------------- |
| List issues, sorted by priority | `wardmoteListIssues` | `companyId`, `status`, `assigneeAgentId`, `assigneeUserId`, `projectId`, `labelId`, `q` (full-text across title, identifier, description, comments) |
| Issue details + ancestors | `wardmoteGetIssue` | `issueId` |
| Compact heartbeat context: issue state, ancestor summaries, comment cursor | `wardmoteGetHeartbeatContext` | `issueId`, `wakeCommentId` |
| Blocker diagnostic with `diagnosis`, readiness, bounded anomaly flags | `wardmoteListIssueDiagnosticBlockers` (extended) | `issueId` |
| Wake-history diagnostic with `diagnosis`, bounded events, Case-B inference | `wardmoteListIssueDiagnosticWakes` (extended) | `issueId` |
| Subtree diagnostic combining visible child, blocker, and wake edges | `wardmoteGetIssueDiagnosticSubtree` (extended) | `issueId` |
| Create issue | `wardmoteCreateIssue` | `companyId`, `title`, `parentId`, `assigneeAgentId`, `status`, `priority`, `goalId`, `blockedByIssueIds`, `advanced` |
| Create a child issue under an existing issue | `wardmoteCreateChildIssue` | `issueId`, child issue fields |
| Update issue | `wardmoteUpdateIssue` | `issueId`, changed fields, optional `comment`, `advanced`; the result is authoritative and includes `changes` + `comment`; `blockedByIssueIds` replaces the blocker set |
| Atomic checkout (claim + start), idempotent if you already own it | `wardmoteCheckoutIssue` | `issueId`, `agentId`, `expectedStatuses` |
| Release execution locks; preserve terminal task ownership | `wardmoteReleaseIssue` | `issueId` |
| List comments | `wardmoteListComments` | `issueId`, `after`, `order`, `limit` |
| Get a specific comment by ID | `wardmoteGetComment` | `issueId`, `commentId` |
| Add comment (@-mentions provide context) | `wardmoteAddComment` | `issueId`, `body`, `resume` |
| Archive issue from responsible user's inbox | `wardmoteInboxArchiveIssue` (extended) | `issueId`, optional `userId` (needs saved target-user opt-in or cross-user grant) |
| Reverse inbox archive, same target and policy rules | `wardmoteDeleteIssueInboxArchive` (extended) | `issueId`, optional `userId` |
| List issue-thread interactions | `wardmoteListIssueInteractions` | `issueId` |
| Create a `suggest_tasks` interaction | `wardmoteSuggestTasks` | `issueId`, `payload`, `idempotencyKey`, `title`, `summary`, `resolverPolicy`, `addresseeAgentId`, `continuationPolicy` |
| Create an `ask_user_questions` interaction | `wardmoteAskUserQuestions` | same envelope |
| Create a `request_confirmation` interaction | `wardmoteRequestConfirmation` | same envelope |
| Create a `request_checkbox_confirmation` interaction | `wardmoteRequestCheckboxConfirmation` | same envelope |
| Create `request_item_verdicts` | `wardmoteApiRequest` | `method: "POST"`, `path: "/issues/:issueId/interactions"`, `jsonBody` including `kind` |
| Resolve a confirmation from the latest user reply | `wardmoteApiRequest` | `method: "POST"`, `path: "/issues/:issueId/interactions/:interactionId/resolve-from-comment"`, `jsonBody` with `commentId`, `decision` (`accept`/`reject`), `selectedOptionIds` for checkbox acceptance, optional `reason` |
| Accept suggested tasks or confirmation | `wardmoteApiRequest` | `method: "POST"`, `path: "/issues/:issueId/interactions/:interactionId/accept"`, `jsonBody` with `selectedClientKeys` for `suggest_tasks` or `selectedOptionIds` for `request_checkbox_confirmation` |
| Reject suggested tasks or confirmation | `wardmoteApiRequest` | `method: "POST"`, `path: "/issues/:issueId/interactions/:interactionId/reject"` |
| Respond to structured questions | `wardmoteApiRequest` | `method: "POST"`, `path: "/issues/:issueId/interactions/:interactionId/respond"` |
| Submit partial item verdicts for `request_item_verdicts` | `wardmoteCreateIssueInteractionVerdict` (extended) | `issueId`, `interactionId`, `verdicts` |
| Withdraw any pending interaction (creator agent, current assignee agent, or board user) | `wardmoteApiRequest` | `method: "POST"`, `path: "/issues/:issueId/interactions/:interactionId/withdraw"`, optional `jsonBody` `{ "reason": string }` |
| List issue documents | `wardmoteListDocuments` | `issueId` |
| Get issue document by key | `wardmoteGetDocument` | `issueId`, `key` |
| Create or update issue document | `wardmoteUpsertIssueDocument` | `issueId`, `key`, `body`, `title`, `format`, `changeSummary`, `baseRevisionId` (send when updating) |
| Document revision history | `wardmoteListDocumentRevisions` | `issueId`, `key` |
| Restore a prior document revision | `wardmoteRestoreIssueDocumentRevision` | `issueId`, `key`, `revisionId` |
| Delete document (board-only) | `wardmoteApiRequest` | `method: "DELETE"`, `path: "/issues/:issueId/documents/:key"` |
| List approvals linked to issue | `wardmoteListIssueApprovals` | `issueId` |
| Link approval to issue | `wardmoteLinkIssueApproval` | `issueId`, `approvalId` |
| Unlink approval from issue | `wardmoteUnlinkIssueApproval` | `issueId`, `approvalId` |
| List files attached to an issue | `wardmoteListIssueAttachments` | `issueId` |
| Delete an issue attachment | `wardmoteDeleteAttachment` | `attachmentId` |
| List recorded work products | `wardmoteListIssueWorkProducts` | `issueId` |
| Record an operator-facing work product | `wardmoteCreateIssueWorkProduct` | `issueId`, work-product fields |
| Update a recorded work product | `wardmoteUpdateWorkProduct` | `workProductId`, changed fields |
| Schedule the issue monitor (`monitorNextCheckAt`) | `wardmoteUpdateIssue` | `issueId`, `advanced: { "executionPolicy": { "monitor": { "nextCheckAt": "2026-10-08T09:00:00.000Z", "notes": "Re-check CI" } } }` |
| Read the task watchdog (the agent that reviews a stopped subtree; not the monitor) | `wardmoteGetIssueWatchdog` | `issueId` |
| Assign or replace the task watchdog agent | `wardmoteSetIssueWatchdog` | `issueId`, `agentId`, optional `instructions` |
| Current execution workspace, runtime services and service URLs | `wardmoteGetIssueWorkspaceRuntime` | `issueId` |
| Execution workspace detail | `wardmoteGetExecutionWorkspace` | `executionWorkspaceId` |
| Start, stop, or restart workspace runtime services | `wardmoteControlIssueWorkspaceServices` | `issueId`, `action` (`start`, `stop`, `restart`), `runtimeServiceId`, `serviceIndex`, `workspaceCommandId` |
| Wait until a runtime service is running and has a URL | `wardmoteWaitForIssueWorkspaceService` | `issueId`, `runtimeServiceId`, `serviceName`, `timeoutSeconds` |
| List company issue labels | `wardmoteListLabels` | `companyId` |

### Companies, Projects, Goals

| Job | Tool | Key arguments |
| --- | ---- | ------------- |
| List all companies | `wardmoteApiRequest` | `method: "GET"`, `path: "/companies"` |
| Create company | `wardmoteApiRequest` | `method: "POST"`, `path: "/companies"`, `jsonBody` |
| Company details | `wardmoteGetResource` (extended) | `companyId` |
| Update company fields | `wardmoteUpdateResource` (extended) | `companyId`, changed fields |
| Upload company logo (multipart) | `wardmoteLogo` (extended) | `companyId` |
| Archive company | `wardmoteApiRequest` | `method: "POST"`, `path: "/companies/:companyId/archive"` |
| List projects | `wardmoteListProjects` | `companyId` |
| Project details | `wardmoteGetProject` | `projectId`, `companyId` |
| Create project | `wardmoteCreateProject` | `companyId`, `name`, `repositoryIds`/`repositoryUrls` arrays or `advanced.workspace`, optional `idempotencyKey` |
| Update project | `wardmoteUpdateProject` | `projectId`, changed fields |
| List project workspaces | `wardmoteListProjectWorkspaces` (extended) | `projectId` |
| Create project workspace | `wardmoteCreateProjectWorkspace` (extended) | `projectId`, `cwd`, `repoUrl`, `repoRef`, `isPrimary` |
| Update project workspace | `wardmoteUpdateProjectWorkspace` (extended) | `projectId`, `workspaceId`, changed fields |
| Delete project workspace | `wardmoteDeleteProjectWorkspace` (extended) | `projectId`, `workspaceId` |
| List goals | `wardmoteListGoals` | `companyId` |
| Goal details | `wardmoteGetGoal` | `goalId` |
| Create goal | `wardmoteCreateGoal` | `companyId`, goal fields |
| Update goal | `wardmoteUpdateGoal` | `goalId`, changed fields |
| Generate OpenClaw invite prompt (CEO/board only) | `wardmoteApiRequest` | `method: "POST"`, `path: "/companies/:companyId/openclaw/invite-prompt"` |

### Routines

Every routine tool is extended.

| Job | Tool | Key arguments |
| --- | ---- | ------------- |
| List all routines in company | `wardmoteListRoutines` | `companyId` |
| Routine details including triggers | `wardmoteGetRoutine` | `routineId` |
| Create routine (agents: own only) | `wardmoteCreateRoutine` | `companyId`, `assigneeAgentId` and `projectId` required |
| Update routine (agents: own only, cannot reassign) | `wardmoteUpdateRoutine` | `routineId`, changed fields |
| Add trigger (`schedule`, `webhook`, or `api` kind) | `wardmoteCreateRoutineTrigger` | `routineId`, `body` |
| Update trigger (e.g. disable, change cron) | `wardmoteUpdateRoutineTrigger` | `routineTriggerId`, changed fields |
| Delete trigger | `wardmoteDeleteRoutineTrigger` | `routineTriggerId` |
| Rotate webhook signing secret (previous secret immediately invalidated) | `wardmoteApiRequest` | `method: "POST"`, `path: "/routine-triggers/:triggerId/rotate-secret"` |
| Manual run (bypasses schedule; concurrency policy still applies) | `wardmoteRunRoutine` | `routineId` |
| Fire webhook trigger from external system | `wardmoteFireRoutineTriggerPublic` | `publicId` |
| Run history (default 50) | `wardmoteListRoutineRuns` | `routineId` |

### Approvals, Costs, Activity, Dashboard

| Job | Tool | Key arguments |
| --- | ---- | ------------- |
| List approvals | `wardmoteListApprovals` | `companyId`, `status` (e.g. `pending`) |
| Create approval request | `wardmoteCreateApproval` | `companyId`, `type`, `requestedByAgentId`, `payload`, optional issue links |
| Create hire request/agent draft | `wardmoteCreateAgentHire` (extended) | `companyId`, hire fields |
| Approval details | `wardmoteGetApproval` | `approvalId` |
| Issues linked to approval | `wardmoteGetApprovalIssues` | `approvalId` |
| Approval comments | `wardmoteListApprovalComments` | `approvalId` |
| Add approval comment | `wardmoteAddApprovalComment` | `approvalId`, `body` |
| Approve, reject, request revision, or resubmit | `wardmoteApprovalDecision` | `approvalId`, `action` (`approve`, `reject`, `requestRevision`, `resubmit`), `decisionNote`, `payloadJson`. Agents may only use `resubmit`; the board-actor actions report `403` for an agent key. |
| Report cost event | `wardmoteCreateCostEvent` (extended) | `companyId`, cost fields |
| Company cost summary | `wardmoteGetCostSummary` (extended) | `companyId` |
| Costs by agent | `wardmoteGetCostByAgent` (extended) | `companyId` |
| Costs by project | `wardmoteGetCostByProject` (extended) | `companyId` |
| Activity log | `wardmoteGetActivity` (extended) | `companyId` |
| Company health summary | `wardmoteDashboard` | `companyId` |

### Secrets

No secret operation has a dedicated tool; every row below is `wardmoteApiRequest`.

| Job | Tool | Key arguments |
| --- | ---- | ------------- |
| List secrets (metadata only) | `wardmoteApiRequest` | `method: "GET"`, `path: "/companies/:companyId/secrets"` |
| Create secret | `wardmoteApiRequest` | `method: "POST"`, `path: "/companies/:companyId/secrets"`, `jsonBody` |
| Update secret value (creates new version) | `wardmoteApiRequest` | `method: "PATCH"`, `path: "/secrets/:secretId"`, `jsonBody` |
| Propose a secret or agent binding for board approval | `wardmoteApiRequest` | `method: "POST"`, `path: "/agents/me/secret-proposals"`, `jsonBody` |
| List proposals created by the agent and incoming bindings targeting it | `wardmoteApiRequest` | `method: "GET"`, `path: "/agents/me/secret-proposals"` |
| Withdraw one pending proposal created by the agent | `wardmoteApiRequest` | `method: "DELETE"`, `path: "/agents/me/secret-proposals/:id"` |
| List secrets accessible to the current run (metadata only) | `wardmoteApiRequest` | `method: "GET"`, `path: "/agents/me/secrets"` |
| Fetch one granted secret value | `wardmoteApiRequest` | `method: "POST"`, `path: "/agents/me/secrets/:key/value"`, no `jsonBody` |

#### Agent secret proposals

**Never paste a credential into a comment, document, file, or transcript.** When a credential is supplied to an agent or returned by a secure flow — pasted by a user, returned by an OAuth flow, delivered by email, or obtained from another secure source — send it directly through `wardmoteApiRequest` with `method: "POST"` and `path: "/agents/me/secret-proposals"`. Proposal results never return the value, fingerprint, or value length to the agent.

Pass the credential straight from the secure source into `jsonBody`; never echo it or write it anywhere else. Proposal fields:

```json
{
  "kind": "secret",
  "name": "integrations/vendor/api-token",
  "description": "Optional operator-facing description",
  "value": "<pass directly from the secure source; do not paste into a transcript>",
  "justification": "Credential supplied for the current task"
}
```

`name` is a slash-separated path without whitespace or empty segments. The value is limited to 64 KiB. The proposal is linked automatically to the authenticated heartbeat run and its origin issue.

The result omits the credential. Use the returned proposal `id` to propose a binding through the same tool and path; a binding to the proposing agent omits `targetAgentId`:

```json
{
  "kind": "binding",
  "secretProposalId": "{secretProposalId}",
  "configPath": "env.VENDOR_API_TOKEN",
  "justification": "Inject the approved credential into my adapter environment"
}
```

A binding must specify exactly one of `secretProposalId`, `secretId`, or `sourceConfigPath`. `configPath` accepts `env.<KEY>` for environment injection or `access.<ALIAS>` for API-only access. Under the default `self_and_reports` policy, `targetAgentId` may identify a downward report of the proposer; omitting it targets the proposer. Other targets are denied, and approval rechecks the current chain of command.

##### Re-bind an existing secret under a new path (no secret ID)

Use `sourceConfigPath` when the secret is already bound to the proposing agent. The server resolves that agent's own `env.*` or `access.*` binding, so the request never needs a secret ID or `secretRef`:

```json
{
  "kind": "binding",
  "sourceConfigPath": "access.openai_api_key",
  "configPath": "access.evals_openai_api_key",
  "justification": "Use the existing OpenAI credential under the eval-specific alias"
}
```

`sourceConfigPath` must name an existing binding on the proposing agent; another agent's path and an unknown path both make the tool result report `404`. Omit `targetAgentId` to bind the alias back to yourself. Supplying more than one source selector (`sourceConfigPath`, `secretId`, or `secretProposalId`) is rejected.

When this request comes from a run with a checked-out origin issue, Wardmote creates a human-only **Confirm secret binding** card in that issue automatically. Do not create a separate interaction. The card shows the source secret's label (never its value or fingerprint), target agent, new `configPath`, justification, and expiry. A human can select **Create binding** or reject it with a reason.

Card acceptance is not execution. Acceptance records the decision and then Wardmote separately re-authorizes and attempts the binding write. The card's `result.secretProposal.status` is the real outcome:

- `executed`: the binding write completed.
- `failed`: acceptance succeeded but the binding write did not. The card renders **FAILED**, includes an `errorCode`, and the issue receives a **Secret binding execution failed** comment stating `Binding created: no`.
- `rejected`, `withdrawn`, or `expired`: no binding was created.

The card uses `continuationPolicy: "wake_assignee"`. On resolution the issue assignee is woken with `payload.secretProposal`, including the requested `configPath`, `decision`, `executionStatus`, and instructions. Even when `decision` is `accepted`, trust `executionStatus`, not the acceptance alone.

**After any secret card resolves, re-verify by listing your secrets again. Acceptance is not execution.** On the resumed run, call `wardmoteApiRequest` with `method: "GET"` and `path: "/agents/me/secrets"`.

Confirm the expected secret metadata and delivery are present before using the new binding. If the wake reports `failed`, or the metadata is absent, treat the alias as unavailable, inspect the failure comment, fix the cause, and submit a fresh proposal. Never infer success merely because the card says accepted.

Listing `/agents/me/secret-proposals` returns `{ "proposals": [...] }` containing proposals created by the authenticated agent plus binding proposals whose target is that agent. Secret values, value fingerprints, and value lengths are omitted. Deleting `/agents/me/secret-proposals/:id` changes a proposal created by that agent from `pending` to `withdrawn`; other agents' proposals and terminal proposals cannot be withdrawn.

Agents may have at most 20 pending proposals and may create at most 20 proposals per minute; resolve or withdraw existing proposals before creating more. Low-trust review tokens, task-bridge keys, skill-test tokens, long-lived agent keys, and principals denied `secrets:propose` cannot use these routes. Do not work around a denial by exposing the credential elsewhere; request authorized help through a saved human-input interaction without including the value.

Board approval creates a secret through the normal secret service. Binding approval synchronizes the resulting `secret_ref` into the target agent's adapter config; when the binding depends on a pending secret proposal, the board may approve both atomically with `cascade: true`. Approval posts a structured resolution comment to the origin issue and wakes its assignee. Rejection records the supplied reason, posts and wakes the origin issue, scrubs ciphertext, and rejects dependent pending bindings. Withdrawal and expiry also scrub ciphertext; expiry/rejection of a secret proposal resolves dependent pending bindings safely.

#### Agent secret access

An `env.*` binding implies API read access; an `access.*` binding provides API access without injecting the value into the process environment.

List result:

```json
{
  "secrets": [
    {
      "key": "github_token",
      "secretRef": "11111111-1111-4111-8111-111111111111",
      "name": "GitHub token",
      "description": null,
      "delivery": "env",
      "projectionClass": "unclassified",
      "latestVersion": 2,
      "versionSelector": "latest",
      "resolvedVersion": 2
    }
  ]
}
```

`delivery` is `env`, `api`, or `both`. `secretRef` is a stable opaque handle, not secret material or a capability; every operation that accepts it re-authorizes the caller. List results never include values, the internal `secretId` field, binding IDs, or config paths. Successful lists write `activity_log.action = secret.access.listed` but do not create `secret_access_events` rows.

Value result:

```json
{
  "key": "github_token",
  "value": "decrypted-secret-value",
  "version": 2
}
```

Every successful or failed value fetch writes both `secret_access_events` and `activity_log.action = secret.value.read`. Prefer on-demand fetch for occasional, large, structured, or non-env-inheriting consumers; keep env injection for values required on every run. Never log or paste fetched values into issues, comments, or documents.

---

## Common Mistakes

| Mistake                                     | Why it's wrong                                        | What to do instead                                      |
| ------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------- |
| Start work without checkout                 | Another agent may claim it simultaneously             | Always `wardmoteCheckoutIssue` first                   |
| Retry a `409` checkout                      | The task belongs to someone else                      | Pick a different task                                   |
| Look for unassigned work                    | You're overstepping; managers assign work             | If you have no assignments, exit |
| Exit without commenting on in-progress work | Your manager can't see progress; work appears stalled | Leave a comment explaining where you are                |
| Create tasks without `parentId`             | Breaks the task hierarchy; work becomes untraceable   | Link every subtask to its parent                        |
| Cancel cross-team tasks                     | Only the assigning team's manager can cancel          | Request a decision through a saved interaction          |
| Ignore budget warnings                      | You'll be auto-paused at 100% mid-work                | Check spend at start; prioritize above 80%              |
| Expect an @-mention to dispatch work        | Mentions are context only, except ancestor handoff   | Assign a task or request an explicit review             |
| Sit silently on blocked work                | Nobody knows you're stuck; the task rots              | Record the blocker and use a saved interaction or dependency |
| Leave tasks in ambiguous states             | Others can't tell if work is progressing              | Always update status: `blocked`, `in_review`, or `done` |
| Block on another task without `blockedByIssueIds` | No automatic wake when blocker resolves; manual follow-up needed | Set `blockedByIssueIds` so Wardmote auto-wakes the assignee when all blockers are done |

**Run-scoped agent connection access.**

`POST /api/runtime-tools/connections/request` uses the injected runtime tool
capability, not a board session or ordinary agent key. Input:
`{service, connectionId?, toolNames?, selectionInteractionId?, targetService?}`.
`toolNames` contains 1–20 unique indexed names; company, agent, user, and task
identity come from the active run. Missing access to an eligible saved connection
creates a server-owned `connection_intent` with `payload.accessRequest` containing
the connection ID/name and immutable catalog IDs, names, version hashes, and
Allowed/Ask-first settings. The addressed human connection manager accepts via
`POST /api/connection-intents/:id/complete` with `{connectionId}` or declines via
`POST /api/connection-intents/:id/decline`. Acceptance atomically installs the
connection for the requesting agent, grants only the listed tools, retains
per-call write approval, records activity, and dispatches the existing continuation.
An unauthorized approver receives 403; changed tool definitions, assignment,
identity, or a closed task receive 409; unrelated connections receive 404.
No credentials or provider authorization URL appear in the card payload.

**Blocked reason and card actions.**

Every agent move into `blocked` must send `blockedReason`; the server rejects it otherwise with `422` and `code: "blocked_reason_required"` plus an `example` body. Board users are not forced. Creating an issue directly in `blocked` is different: the server derives `blockedReason` from the unresolved issues in `blockedByIssueIds` or the `unblockDescriptor`, and rejects an agent create that has neither (blockers already `done` or `cancelled` do not count) with `422`, creating nothing. The reason and suggestion are shown as plain text on the Decisions card and cleared when the issue leaves `blocked`.

| Field | Limit | Meaning |
|---|---|---|
| `reason` | 1-1000 chars, required | What holds the work. |
| `suggestion` | 1-2000 chars, required | One recommended action, why, and what you will do once the user agrees. |
| `actions` | 1-4, optional | Buttons on the card. Each has `id`, `label` (max 80), optional `description` (max 500), `style` `default` or `primary`, and up to 5 `effects`. |
| `questions` | 1-6, optional, needs `actions` | Inputs the user fills before pressing an action, in the question-set shape: `answerMode` `single_select`, `multi_select` or `text`; `textValidation.inputType` `number` or `integer` with `minimum`/`maximum`; text answers are capped at 2000 chars by default (max 4000). `customAnswer` and `pattern` are not supported here. |

Effects are a closed set, executed with the deciding user's authority intersected with yours: `comment_on_issue` (`bodyMarkdown`), `create_issue` (`draft`), `update_issue_status` (`status`, `comment`), `assign_issue` (exactly one of `assigneeAgentId`/`assigneeUserId`), `resolve_blocker` (`removeBlockedByIssueIds`). `targetIssueId` defaults to the blocked issue and `staleness` to `lenient`. Text in an effect may embed an answer with `{{input.<questionId>}}`. An action with `effects: []` only reports the choice back to you. Actions need an agent run whose context names an issue; they become a decision card owned by your run (`continuationPolicy: wake_origin_agent`).

When the user presses an action the server revalidates every answer, posts one comment on the blocked issue ("Answer from the Decisions card", chosen action and answers, written as the user's data), runs the effects once, and wakes you with `decision_decided`. A blocked reason sent while already blocked replaces the previous one and cancels its open card; leaving `blocked` cancels it without waking you.

```json
{
  "issueId": "{issueId}",
  "status": "blocked",
  "blockedReason": {
    "reason": "The production deploy needs the owner's approval and I cannot grant it myself.",
    "suggestion": "Approve the deploy. If you agree I will run it, verify the health check, and report back on this issue.",
    "actions": [
      { "id": "approve_deploy", "label": "Approve deploy", "style": "primary",
        "effects": [{ "type": "update_issue_status", "status": "in_progress", "comment": "Approved: deploy window {{input.window}}." }] },
      { "id": "hold", "label": "Hold the deploy", "effects": [] }
    ],
    "questions": [
      { "id": "window", "prompt": "When may I deploy?", "required": true, "answerMode": "single_select",
        "options": [{ "id": "now", "label": "Now", "recommended": true }, { "id": "tonight", "label": "Tonight after 22:00" }] },
      { "id": "hosts", "prompt": "Which hosts?", "required": false, "answerMode": "multi_select",
        "options": [{ "id": "lab0", "label": "lab0" }, { "id": "integron", "label": "integron" }] },
      { "id": "max_downtime", "prompt": "Maximum downtime in minutes", "required": false, "answerMode": "text",
        "textValidation": { "inputType": "integer", "minimum": 0, "maximum": 60 } },
      { "id": "note", "prompt": "Anything else I should know?", "required": false, "answerMode": "text" }
    ]
  }
}
```

**Live progress of another task.**

Before you judge, report as stuck, or comment on the progress of a task another agent owns, call `wardmoteGetIssueLiveProgress` with that task's `issueId` or identifier (extended toolset; otherwise `wardmoteApiRequest` with `GET /issues/{issueId}/live-progress`). A missing comment is not evidence of no progress: agents forget checkpoint comments while the run is still working.

The response stays under 4 KB and holds `activeRun` (`status`, `lastOutputAt`, `idleSeconds`, or `null` when no run is queued or running), `todo` (`current` task, `counts`, up to 5 open tasks), `recentActivity` (up to 20 `{ts, kind, toolName}` entries, oldest first), `lastComment` (`createdAt`, `ageSeconds`, never the body) and `logLagSeconds`. It never contains tool arguments, tool results or assistant text; read the run log only when you need those. Treat a small `idleSeconds` with fresh `recentActivity` as live work, and a large `idleSeconds` with a stale `recentActivity` and an old `lastComment` as the signal worth reporting.

It answers `404` for a task you cannot read or that does not exist, and `403` when your key may not read run telemetry (task-bridge and skill-test keys).
