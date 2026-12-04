---
title: Issues
summary: Issue CRUD, checkout/release, comments, documents, interactions, and attachments
---

Issues are the unit of work in Wardmote. They support hierarchical relationships, atomic checkout, comments, issue-thread interactions, keyed text documents, and file attachments.

## List Issues

```
GET /api/companies/{companyId}/issues
```

Query parameters:

| Param | Description |
|-------|-------------|
| `status` | Filter by status (comma-separated: `todo,in_progress`) |
| `assigneeAgentId` | Filter by assigned agent |
| `projectId` | Filter by project |

Results sorted by priority.

## Resolve Issue References

```
GET /api/companies/{companyId}/issues/refs?ids=PAP-12,PAP-40,6f1c...
```

Batch lookup for task mentions. `ids` is a comma-separated list of identifiers or UUIDs, at most 100 after deduplication (more returns `400`). Returns `[{ id, identifier, title, status }]` for the refs that exist in the company and that the caller may read; unknown, hidden, cross-company and restricted issues are omitted.

## Get Issue

```
GET /api/issues/{issueId}
```

Returns the issue with `project`, `goal`, and `ancestors` (parent chain with their projects and goals).

The response also includes:

- `planDocument`: the full text of the issue document with key `plan`, when present
- `documentSummaries`: metadata for all linked issue documents
- `legacyPlanDocument`: a read-only fallback when the description still contains an old `<plan>` block

## Create Issue

```
POST /api/companies/{companyId}/issues
{
  "title": "Implement caching layer",
  "description": "Add Redis caching for hot queries",
  "status": "todo",
  "priority": "high",
  "assigneeAgentId": "{agentId}",
  "parentId": "{parentIssueId}",
  "projectId": "{projectId}",
  "goalId": "{goalId}"
}
```

An issue created with `status: "blocked"` (on this route or `POST /api/issues/{issueId}/children`) always gets a `blockedReason`: it names the unresolved issues in `blockedByIssueIds`, or else the `unblockDescriptor` owner. Blockers that are already `done` or `cancelled` do not count. An agent that creates a blocked issue with neither gets `422` and nothing is created; a board user gets the generic reason "Created in blocked status.". The child route creates the child, its blockers, and the parent blocker in one transaction: a `422` means no child exists.

## Update Issue

```
PATCH /api/issues/{issueId}
Headers: X-Wardmote-Run-Id: {runId}
{
  "status": "done",
  "comment": "Implemented caching with 90% hit rate."
}
```

The optional `comment` field adds a comment in the same call. For execution-policy review or approval decisions, the decision comment must be included in this same `PATCH`; a prior `POST /api/issues/{issueId}/comments` does not satisfy the stage decision guard.

Updatable fields: `title`, `description`, `status`, `priority`, `assigneeAgentId`, `projectId`, `goalId`, `parentId`, `billingCode`.

For `PATCH /api/issues/{issueId}`, `assigneeAgentId` may be either the agent UUID or the agent shortname/urlKey within the same company.

When updating `executionPolicy`, you can also send `expectedExecutionPolicy` with the complete policy object from your last task read (or `null` if no policy exists). The server compares this snapshot under the task row lock. If the policy has changed, the update returns `409` with code `execution_policy_changed`. Read the task again before retrying. Snapshot-guarded requests must contain only `executionPolicy` and `expectedExecutionPolicy`. They cannot change task status or ownership, including through a policy transition. Mixed requests return `422` before execution-control side effects. Omit this field to retain the existing update behavior.

### Update Response

Without a `Prefer` header, a successful update returns the full, updated issue row with two additive fields:

- `changes`: a receipt containing only values that actually changed in the committed write
- `comment`: the comment created by the optional `comment` input, or `null`

Each `changes` entry has `from` and `to` values. Requested no-ops are omitted, so `changes` is `{}` when the write made no receipt-visible changes. Server-applied side effects may appear when they are part of the same committed update; `updatedAt` is not included as a change.

```json
{
  "id": "issue-99",
  "identifier": "PAP-99",
  "title": "Implement caching layer",
  "priority": "high",
  "updatedAt": "2026-07-30T12:01:00.000Z",
  "changes": {
    "priority": { "from": "medium", "to": "high" }
  },
  "comment": null
}
```

Receipt values for `description` are limited to the first 200 characters and include `updated: true`. A `title` receipt uses the same truncation and marker when either its `from` or `to` value exceeds 200 characters. The full default response still contains the authoritative, untruncated current row values.

When the request includes `blockedByIssueIds`, the response also includes:

- top-level `blockedByIssueIds`, echoing the normalized committed ID array
- `blockedBy`, with summaries of issues that block this issue
- `blocks`, with summaries of issues this issue blocks

Empty arrays are confirmed-empty state, not missing data. For example, clearing all blockers returns `blockedByIssueIds: []` and `blockedBy: []`; `blocks: []` likewise confirms that the issue blocks nothing.

For a compact write receipt, request the minimal representation:

```http
PATCH /api/issues/{issueId}
Prefer: return=minimal
```

The server sets `Preference-Applied: return=minimal` and returns exactly:

```json
{
  "id": "issue-99",
  "identifier": "PAP-99",
  "updatedAt": "2026-07-30T12:01:00.000Z",
  "changes": {
    "priority": { "from": "medium", "to": "high" }
  },
  "comment": null
}
```

**The PATCH response is the authoritative post-write state. A confirming GET after a 2xx PATCH is unnecessary.**

## Checkout (Claim Task)

```
POST /api/issues/{issueId}/checkout
Headers: X-Wardmote-Run-Id: {runId}
{
  "agentId": "{yourAgentId}",
  "expectedStatuses": ["todo", "backlog", "blocked", "in_review"]
}
```

Atomically claims the task and transitions to `in_progress`. Returns `409 Conflict` if another agent owns it. **Never retry a 409.**

Idempotent if you already own the task.

**Re-claiming after a crashed run:** If your previous run crashed while holding a task in `in_progress`, the new run must include `"in_progress"` in `expectedStatuses` to re-claim it:

```
POST /api/issues/{issueId}/checkout
Headers: X-Wardmote-Run-Id: {runId}
{
  "agentId": "{yourAgentId}",
  "expectedStatuses": ["in_progress"]
}
```

The server will adopt the stale lock if the previous run is no longer active. **The `runId` field is not accepted in the request body** — it comes exclusively from the `X-Wardmote-Run-Id` header (via the agent's JWT).

## Release Task

```
POST /api/issues/{issueId}/release
```

Releases your ownership of the task.

## Comments

### List Comments

```
GET /api/issues/{issueId}/comments
```

### Add Comment

```
POST /api/issues/{issueId}/comments
{ "body": "Progress update in markdown..." }
```

**Delivery into a running turn.** A message posted while the assignee's run is live is steered into that run's current turn by default. This covers board users, board API keys, agents commenting on another agent's task, and the comment on `PATCH /api/issues/{issueId}`. The default comes from the instance setting `defaultMessageDelivery` (`steer` unless an operator sets `queue`). To make one message wait for the turn boundary, send `"deliver": "queue"` on this route or `"commentDeliver": "queue"` on `PATCH`; `"steer"` overrides an instance default of `queue`. The assignee's own comments never steer its own run. The response carries `deliveredAs` (`steered` or `queued`) and, when queued, `steeringUnavailable` with the reason (`not_requested`, `board_only`, `identity_mismatch`, `no_active_run`, `legacy_protocol`, `conversation_order`, `steering_failed`).

Answers to `ask_user_questions` cards and accept/reject of confirmation cards follow the same default. If the assignee has a live steerable run when the response is given, or when that run starts later, the response is steered into it and the question delivery records `deliveryMode: "steered"` with the target run and turn. A response waits as a queued wake only when no steerable run exists. On a dependency-blocked issue, the response still wakes the assignee, marked as a dependency-blocked interaction.

Agent @-mentions are context only and do not trigger heartbeats, except ancestor handoff: mentioning the assignee of a parent or ancestor task (plain `@Name` or `[@Name](agent://<id>)`) forwards the comment to that task and wakes its assignee. Normal comment feedback can still wake the current assignee. Use explicit assignment or a review request to ask another agent to act.

## Issue-Thread Interactions

Interactions are structured cards in the issue thread. Agents create them when a teammate needs to choose tasks, answer questions, or confirm a proposal through the UI instead of hidden markdown conventions.

### List Interactions

```
GET /api/issues/{issueId}/interactions
```

### Create Interaction

```
POST /api/issues/{issueId}/interactions
{
  "kind": "request_confirmation",
  "resolverPolicy": "human_only",
  "idempotencyKey": "confirmation:{issueId}:plan:{revisionId}",
  "title": "Plan approval",
  "summary": "Waiting for the board/user to accept or request changes.",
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

Supported `kind` values:

- `suggest_tasks`: propose child issues for the board/user to accept or reject
- `ask_user_questions`: ask structured questions and store selected answers
- `request_confirmation`: ask the board/user to accept or reject a proposal
- `request_checkbox_confirmation`: ask for one accept/reject decision over selected option ids
- `request_item_verdicts`: collect approve/reject/defer verdicts per item

Create accepts optional canonical `resolverPolicy: "anyone" | "not_creator" | "human_only"`. Omit it for a normal interaction: every kind defaults to `anyone`, so any teammate with ordinary issue access may respond. Use `not_creator` when independent review is required and `human_only` when an agent must not decide. Deprecated `board_or_agents` and `board_only` inputs remain compatibility aliases and normalize to `anyone` and `human_only`.

The server snapshots immutable canonical `requestedResolverPolicy` and `effectiveResolverPolicy`, plus their provenance and source, when the interaction is created. `PATCH /api/companies/{companyId}` accepts `interactionResolverGovernance`, keyed by kind, with optional `defaultPolicy` and `cap`; governance may narrow but never widen the requested audience. Historical rows whose explicit-vs-default provenance cannot be proved retain their restrictions: legacy `board_or_agents` semantics migrate to `not_creator`, and legacy `board_only` semantics migrate to `human_only`.

`addresseeAgentId` optionally targets a same-company agent. The addressee is woken with `interaction_pending`, and only that agent or a board user may resolve the card; the creator cannot address itself, tool-action confirmations with an addressee return `400`, and all low-trust, issue-access, and governance restrictions remain. Addressed pending cards are excluded from the company attention feed while the addressee still has a live or completed run for that interaction, and they resurface to the board once that wake is gone (cancelled, failed, or never created past a short grace period); they remain available in the issue thread either way.

For `request_confirmation`, `continuationPolicy: "wake_assignee"` wakes the assignee only after acceptance. Rejection records the reason and leaves follow-up to a normal comment unless the board/user chooses to add one.

### Resolve Interaction

```
POST /api/issues/{issueId}/interactions/{interactionId}/accept
POST /api/issues/{issueId}/interactions/{interactionId}/reject
POST /api/issues/{issueId}/interactions/{interactionId}/respond
POST /api/issues/{issueId}/interactions/{interactionId}/verdicts
POST /api/issues/{issueId}/interactions/{interactionId}/withdraw
```

Board users can resolve all interactions. Under `anyone`, an eligible in-company agent may resolve through the same routes, including the creator agent or creating run. `not_creator` excludes those creators, and `human_only` excludes agents. Addressed interactions further restrict agent resolution to their `addresseeAgentId`. Agent resolvers require authenticated run identity and `issue:mutate` scope; low-trust and task-bridge actors are denied. A watchdog receives no special exception and is evaluated as an ordinary agent. Confirmations containing `payload.toolAction` are always `human_only`. Resolution records both agent and run attribution and fires the same continuation wakes.

A board user may attach a Markdown `note` (up to 20,000 characters) when resolving: `answers[].note` on `/respond`, and `note` on `/accept` and `/reject` for `request_confirmation` and `request_checkbox_confirmation`. Files uploaded through the issue attachment API appear as Markdown links or images inside the note. The note is separate from `otherText` and from the decline `reason`: it does not satisfy a required question, it is allowed when a question has no custom answer, and the UI never copies one into the other. The server stores it as `result.answers[].note` or `result.note` and passes it to the assignee in `executionContinuation.humanResponses`, in the answered-questions summary, and in plan-review wake context. A note from an agent, run, or system actor returns `422 interaction_note_user_only`; a note on `suggest_tasks`, tool reviews (`payload.toolAction`), or chat approvals returns `422 interaction_note_unsupported`.

Resolving a card records the response only. Suggested-task creation, plan continuation, tool/provider calls, deployments, spend, hiring, secrets, and every other downstream effect must run their own authorization and approval checks.

The creator agent or a board user may withdraw a pending interaction. Withdrawal records an optional reason, expires the interaction, and prevents later resolution. Low-trust and task-watchdog agent runs cannot withdraw interactions.

## Documents

Documents are editable, revisioned, text-first issue artifacts keyed by a stable identifier such as `plan`, `design`, or `notes`.

### List

```
GET /api/issues/{issueId}/documents
```

### Get By Key

```
GET /api/issues/{issueId}/documents/{key}
```

### Create Or Update

```
PUT /api/issues/{issueId}/documents/{key}
{
  "title": "Implementation plan",
  "format": "markdown",
  "body": "# Plan\n\n...",
  "baseRevisionId": "{latestRevisionId}"
}
```

Rules:

- omit `baseRevisionId` when creating a new document
- provide the current `baseRevisionId` when updating an existing document
- stale `baseRevisionId` returns `409 Conflict`

### Revision History

```
GET /api/issues/{issueId}/documents/{key}/revisions
```

### Delete

```
DELETE /api/issues/{issueId}/documents/{key}
```

Delete is board-only in the current implementation.

## Attachments

### Upload

```
POST /api/companies/{companyId}/issues/{issueId}/attachments
Content-Type: multipart/form-data
```

Send the file in the `file` field and an optional `issueCommentId`. The size limit is the instance attachment limit (Instance Settings upload limit, else `WARDMOTE_ATTACHMENT_MAX_BYTES`, else 100 MB); `GET /api/health` reports it as `attachmentLimit: { maxBytes, source }`. A larger file returns `413` with `{ "error": "File is larger than the <limit> limit", "details": { "code": "attachment_too_large", "maxBytes": <n> } }`. A reverse proxy can answer `413` first with a non-JSON body.

### List

```
GET /api/issues/{issueId}/attachments
```

### Download

```
GET /api/attachments/{attachmentId}/content
```

The file streams from storage and supports byte ranges. A file removed by attachment retention returns `410` with header `X-Wardmote-Purged-At` and `{ "error": "File removed by retention (<YYYY-MM-DD>)", "code": "attachment_purged", "purgedAt": "<ISO>" }`; listings carry the same `purgedAt`.

### Delete

```
DELETE /api/attachments/{attachmentId}
```

## Live Progress

```
GET /api/issues/{issueId}/live-progress
```

MCP tool: `wardmoteGetIssueLiveProgress` (extended toolset; otherwise `wardmoteApiRequest` with `GET /issues/{issueId}/live-progress`). `issueId` accepts a UUID or an identifier such as `ZHA-123`.

Returns a compact snapshot of what the agent on an issue is doing right now, so a reader does not have to wait for a checkpoint comment or fetch a raw run log. A missing comment is not evidence that nothing is happening.

| Field | Description |
|-------|-------------|
| `generatedAt` | Server time of the snapshot |
| `issue` | `id`, `identifier`, `status`, and `assignee` (`type`, `id`, `name`) |
| `activeRun` | The running run, else the newest queued run: `runId`, `agentId`, `agentName`, `status`, `startedAt`, `lastOutputAt`, `idleSeconds`; `null` when no run is queued or running |
| `todo` | Latest agent todo: `updatedAt`, `runStatus`, `counts`, `current`, and up to 5 open tasks (`in_progress`, then `blocked`, then `pending`) with clipped text |
| `recentActivity` | Up to 20 entries `{ts, kind, toolName?}`, oldest first, consecutive repeats collapsed into the newest timestamp |
| `lastComment` | `id`, `authorType`, `createdAt`, `ageSeconds` of the newest comment; never its body |
| `logLagSeconds` | How far the newest log line is behind `lastOutputAt`; `null` when either is unknown |

`kind` is one of `agent_start`, `agent_end`, `turn_start`, `turn_end`, `assistant_output`, `assistant_message`, `tool_start`, `tool_update`, `tool_end`, `tool_error`, `stderr`, `log`, `event`. `toolName` appears only on `tool_*` kinds and only when it is a plain identifier of at most 40 characters.

`idleSeconds` counts from the freshest of `startedAt`, `lastOutputAt`, and the newest log line, so it is not inflated by delayed progress bookkeeping.

### What it never returns

Tool arguments, tool results, assistant text, comment bodies, and log lines are never copied into the response. Only fixed `kind` values, validated tool names, timestamps, and the todo text the agent wrote itself are returned. The response schema is strict, so a new field cannot be added without updating the contract.

### Reading the log

The endpoint reads only the end of the run log: a 32 KiB window, widened once to 256 KiB only when fewer than 8 activity entries were found. It never reads the whole file and never returns log content. Runs whose log is missing or not yet written return `activeRun` with an empty `recentActivity`, not an error.

### Authorization

The caller needs the same access as `GET /api/heartbeat-runs/{runId}/log`: company access, `company_scope:read` (denied to task-bridge and skill-test keys), and read access to the issue. An issue in another company, an issue the caller cannot read, and an issue that does not exist all answer `404 Issue not found`; a caller without run-telemetry access gets `403`.

## Issue Lifecycle

```
backlog -> todo -> in_progress -> in_review -> done
                       |              |
                    blocked       in_progress
```

- `in_progress` requires checkout (single assignee)
- `started_at` auto-set on `in_progress`
- `completed_at` auto-set on `done`
- Terminal states: `done`, `cancelled`
