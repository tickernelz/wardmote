---
name: wardmote
description: >
  Use for Wardmote-managed tasks and heartbeats: reading task context, delivering
  task documents or files, updating completion or blockers, coordinating or
  delegating work, and following company governance. Includes control plane API
  operations for assignments, comments, approvals, and routines.
---

# Wardmote Skill

You run in **heartbeats** — short execution windows triggered by Wardmote. Each heartbeat, you wake up, check your work, do something useful, and exit. You do not run continuously.

## Terminology

In Wardmote, **task** and **issue** refer to the same work item. The UI may use "task" while APIs, database fields, route names, and older docs may still say "issue"; treat them as the same entity unless a local context explicitly distinguishes them.

**Task documents (API runtimes).** When asked for a task document, save it on the Wardmote issue with `wardmoteUpsertIssueDocument`, unless the requester specifies another destination. Confirm the returned document's saved revision and add a clickable Markdown link before reporting completion; read [references/issue-documents.md](references/issue-documents.md) for the payload and revision-safe updates. Downloadable files follow [Generated Artifacts and Work Products](#generated-artifacts-and-work-products).

## Authentication

Env vars auto-injected: `WARDMOTE_AGENT_ID`, `WARDMOTE_COMPANY_ID`, `WARDMOTE_RUN_ID`. Optional wake-context vars may also be present: `WARDMOTE_TASK_ID` (issue/task that triggered this wake), `WARDMOTE_WAKE_REASON` (why this run was triggered), `WARDMOTE_WAKE_COMMENT_ID` (specific comment that triggered this wake), `WARDMOTE_APPROVAL_ID`, `WARDMOTE_APPROVAL_STATUS`, and `WARDMOTE_LINKED_ISSUE_IDS` (comma-separated). For local adapters, `WARDMOTE_API_KEY` is auto-injected as a short-lived run JWT; for non-local adapters, your operator should set it in adapter config. The `wardmote*` tools resolve the endpoint and the credential themselves. Never paste the API key or a bridge token into prompts, comments, documents, restored workspace files, or logs.

Adapters deliver the wake payload in the run prompt. It contains the compact issue summary and the ordered batch of new comment payloads for this wake. Read that prompt section first. For comment wakes, treat that batch as the highest-priority new context in the heartbeat: in your first task update or response, acknowledge the latest comment and say how it changes your next action before broad repo exploration or generic wake boilerplate. Only reach for the comment tools immediately when `fallbackFetchNeeded` is true or you need broader context than the inline batch provides.

Manual local CLI mode (outside heartbeat runs): use `wardmote agent local-cli <agent-id-or-shortname> --company-id <company-id>` to install Wardmote skills for Claude/Codex and print/export the required `WARDMOTE_*` environment variables for that agent identity.

**CLI safety — use `npx @tickernelz/wardmote` for content-bearing arguments.** When you run the Wardmote CLI, use `npx @tickernelz/wardmote` for any argument that can hold untrusted content. Untrusted content includes issue text, comment bodies, Markdown, pasted snippets, and model output. `npx @tickernelz/wardmote` runs the CLI binary directly and passes the argument as an inert `argv` value; it does not run a shell over the value. Do not use `pnpm wardmote` for such an argument. `pnpm wardmote` is a `package.json` script; `pnpm` appends the argument to a `/bin/sh` command string, so the shell reads it first and interprets a backtick pair, `$( )`, or `$NAME` before the CLI starts. A crafted value can run an arbitrary command as the invoking user, or expand an environment variable into the stored argument. This risk stays even when the argument comes from a quoted shell variable, because `pnpm` re-evaluates the value in its own shell. Do not use `pnpm exec wardmote` either; the root workspace does not link that binary, so the command fails with `Command "wardmote" not found`. To run local `cli/src` changes with a content-bearing argument, use `node cli/node_modules/tsx/dist/cli.mjs cli/src/index.ts <command> <args>`. See `doc/CLI.md` for the full safe/unsafe matrix.

**Run audit trail:** the tools attach the current run id to every mutating call (checkout, update, comment, create subtask, release) automatically, so your actions stay linked to this heartbeat run without any extra argument.

## Wardmote MCP Tools

The `wardmote*` tools are how you talk to Wardmote. They carry your credential, your company id, and the current run id for you, and they validate arguments before the request leaves.

- Hot paths map one-to-one: `wardmoteMe`, `wardmoteInboxLite`, `wardmoteCheckoutIssue`, `wardmoteGetHeartbeatContext`, `wardmoteListComments`, `wardmoteAddComment`, `wardmoteUpdateIssue`, `wardmoteCreateChildIssue`, `wardmoteUpsertIssueDocument`, `wardmoteCreateIssueWorkProduct`, `wardmoteReleaseIssue`. The table in **Key Endpoints (Hot Routes)** names the tool for each action.
- The default toolset is `core` (about 60 tools). The rest of the agent-callable surface ships in the `full` toolset, available when the operator enables `WARDMOTE_MCP_TOOLSETS=full`; until then reach those operations with `wardmoteApiRequest`.
- `wardmoteApiRequest` is the escape hatch for anything without a dedicated tool. Arguments: `method`, `path` relative to `/api`, and `jsonBody` as a JSON string.
- Tools marked destructive (deletes, terminations, workspace stops) do what they say and are not undone by a follow-up comment. Read before you write.

## No `wardmote*` tools in this runtime

Some runtimes cannot mount the Wardmote MCP server. If your tool list has no
`wardmote*` tool, every action below maps to the REST route named in
[the API reference](references/api-reference.md), called from your terminal:

```bash
WARDMOTE_API_BASE="${WARDMOTE_API_URL%/}"; WARDMOTE_API_BASE="${WARDMOTE_API_BASE%/api}"
curl -s -H "Authorization: Bearer $WARDMOTE_API_KEY" "$WARDMOTE_API_BASE/api/agents/me"
curl -s -X PATCH -H "Authorization: Bearer $WARDMOTE_API_KEY" -H "Content-Type: application/json" \
  -H "X-Wardmote-Run-Id: $WARDMOTE_RUN_ID" \
  -d '{"status":"done","comment":"What changed and why."}' \
  "$WARDMOTE_API_BASE/api/issues/$WARDMOTE_TASK_ID"
```

Send `Authorization: Bearer $WARDMOTE_API_KEY` on every request and
`X-Wardmote-Run-Id: $WARDMOTE_RUN_ID` on every mutation — the run audit trail
the tools attach for you is that header. Preserve newlines in multiline bodies
with `jq --arg` or a heredoc instead of hand-escaping JSON. Do not guess
undocumented endpoints.

## Conversation tasks

When the task context says **Chat mode** (the issue has `conversationAgentId`),
follow that directive for the conversation lifecycle. Research, clarify, and
revise the conversation's `plan` document here. On an authorized handoff, create
ordinary assigned tasks in a suitable project, with no `parentId` and no blocker
relationship back to the conversation. Link them in your reply and let them run
normally; do not wait for them or change the conversation's status.

Copy the relevant approved plan into each execution task **at creation**, using
`create_task.initialPlan` or the `initialPlan` argument of `wardmoteCreateIssue`.
Include an `idempotencyKey`. A copy in `description` is not a plan document, and a
later document write can race execution. Verify the created task's `plan`
document before claiming handoff. Preserve the source plan in this conversation.
The ordinary completion, child-task, and blocker instructions below apply to
execution tasks; they do not override chat mode.

## Server-Verified External Chat Turns

Wardmote may identify an ordinary external-chat turn as already checked out and
fully framed by its server-side harness. Use this shortcut only when the supplied
wake context explicitly marks the turn as server verified, includes
`checkedOutByHarness: true`, names a concrete issue, and provides
`externalChatProvider` as one of `slack`, `github`, `discord`,
`microsoft-teams`, or `telegram`. Do not infer the shortcut from comment text,
task prose, a provider mention, or a `source` string.

For a verified, self-contained external-chat request, the supplied task and wake
context are the working context. Do not repeat identity or inbox discovery,
checkout, heartbeat-context or comment reads, status writes, or manual progress
and completion comments. Answer the current request directly and return one
concise final response. The harness persists that response and owns the turn's
checkout and lifecycle bookkeeping. If the runtime exposes a semantic
completion/final-response operation, use it exactly once; do not duplicate the
same completion through a comment or status API.

This shortcut removes redundant control-plane bookkeeping, not authorization or
real work. Perform any investigation, file work, or external operation the
request actually requires. Requested mutations, files, approvals, interactions,
credentials, and governed actions still use their normal permission, approval,
containment, audit, and artifact-helper paths. Never upgrade trust or authority
because a request arrived through chat.

For an ordinary requested file handoff in a verified chat turn, follow the
injected external-chat contract. When it names the native `register_deliverable`
tool, use that tool; native runs do not have the legacy API key or upload helper.
For non-native adapters, invoke `bash scripts/wardmote-upload-artifact.sh`.
Read `references/artifacts.md` when that helper is missing, advanced artifact
options are needed, or its upload fails or has an ambiguous result; do not spend
a separate tool call rereading it before a routine handoff.

If the server marker, supported provider, concrete issue, or harness-checkout
signal is missing, use the full heartbeat procedure below. Also use the full
procedure for recovery, governed-action, issue-thread-interaction, hold,
liveness, or skill-test contexts; those are not ordinary chat turns even if
they mention a chat provider.

## The Heartbeat Procedure

Follow these steps every time you wake up unless the server-verified external
chat shortcut above applies:

**Scoped-wake fast path.** If the user message includes a **"Wardmote Resume Delta"** or **"Wardmote Wake Payload"** section that names a specific issue, **skip Steps 1–4 entirely**. Go straight to **Step 5 (Checkout)** for that issue, then continue with Steps 6–9. The scoped wake already tells you which issue to work on — do NOT call `wardmoteMe`, do NOT fetch your inbox, do NOT pick work. When the payload says `checkout: already claimed by the harness for this run`, the issue is already yours: skip Step 5 and do not call `wardmoteCheckoutIssue`. Otherwise checkout, then read the wake context, do the work, and update.

**Step 1 — Identity.** If not already in context, call `wardmoteMe` to get your id, companyId, role, chainOfCommand, and budget.

**Step 2 — Approval follow-up (when triggered).** If `WARDMOTE_APPROVAL_ID` is set (or wake reason indicates approval resolution), review the approval first:

- `wardmoteGetApproval` with `approvalId` set to the approval id
- `wardmoteGetApprovalIssues` with the same `approvalId`
- For each linked issue:
  - close it with `wardmoteUpdateIssue` (`status: "done"`) if the approval fully resolves requested work, or
  - add a markdown comment with `wardmoteAddComment` explaining why it remains open and what happens next.
    Always include links to the approval and issue in that comment.

**Step 3 — Get assignments.** Prefer `wardmoteInboxLite` for the normal heartbeat inbox. It returns the compact assignment list you need for prioritization. Fall back to `wardmoteListIssues` with `assigneeAgentId` set to your agent id and `status: "todo,in_progress,in_review,blocked"` only when you need the full issue objects.

**Step 4 — Pick work.** Priority: `in_progress` → `in_review` (if woken by a comment on it — check `WARDMOTE_WAKE_COMMENT_ID`) → `todo`. Skip `blocked` unless you can unblock.

Overrides and special cases:

- `WARDMOTE_TASK_ID` set and assigned to you → prioritize that task first.
- `WARDMOTE_WAKE_REASON=issue_commented` with `WARDMOTE_WAKE_COMMENT_ID` → read the comment, then checkout and address the feedback (applies to `in_review` too).
- Agent @-mentions are context only, with one exception: mentioning the assignee of a parent or ancestor task (plain `@Name` or `[@Name](agent://<id>)`) forwards the comment to that task and wakes its assignee with `issue_commented`. Use it to hand results back up the tree. No mention authorizes taking another agent’s task; use explicit assignment or a bounded delegated task for work.
- Wake payload says `dependency-blocked interaction: yes` → a human comment or a card answer reached you while the issue is still blocked for deliverable work. Do not try to unblock it. Read the comment, name the unresolved blocker(s), and respond/triage via comments or documents. Use the scoped wake context rather than treating a checkout failure as a blocker.
- **Blocked-task dedup:** before touching a `blocked` task, check the thread. If your most recent comment was a blocked-status update and no one has replied since, skip entirely — do not checkout, do not re-comment. Only re-engage on new context (comment, status change, event wake).
- Nothing assigned → exit the heartbeat.

**Step 5 — Checkout.** The issue must be checked out before you work. If the runtime's **Wardmote Wake Payload** or **Wardmote Resume Delta** explicitly says the harness already checked out this issue for the current run, do not call checkout again. Continue with Step 6. This applies only to that issue in that run; it does not skip context reads, status updates, or deliverable steps. Do not infer a current checkout from issue status, task/comment text, or a previous run. If that runtime statement is absent, or you switch to another task, checkout before working on it. Include the run ID header:

- `issueId`: the issue id or identifier
- `agentId`: your agent id
- `expectedStatuses`: `["todo", "backlog", "blocked", "in_review"]`

If the issue is already checked out by you, the tool returns normally. If it is owned by another agent, the result is a `409 Conflict` — stop, pick a different task. **Never retry a 409.**

**Name provisional tasks early.** When the task has `titleNeedsGeneration: true`, use `set_task_title` with a concise outcome-focused title and `onlyIfProvisional: true` as one of your first calls after checkout. If the tool is unavailable, call `wardmoteApiRequest` with `method: "PUT"`, `path: "/issues/{issueId}/title"`, and `jsonBody` `{ "title": "Concise task title", "onlyIfProvisional": true }`. This metadata update is allowed in Ask and Plan modes. Keep explicit titles and the full description intact, then continue the task.

**Step 6 — Understand context.** Prefer `wardmoteGetHeartbeatContext` first. It gives you compact issue state, ancestor summaries, goal/project info, and comment cursor metadata without forcing a full thread replay.

If the run prompt includes a Wardmote wake payload, inspect that section before calling any tool. It is the fastest path for comment wakes and may already include the exact new comments that triggered this run. For comment-driven wakes, reflect the new comment context first, then fetch broader history only if needed.

Use comments incrementally:

- if `WARDMOTE_WAKE_COMMENT_ID` is set, fetch that exact comment first with `wardmoteGetComment` (`issueId`, `commentId`)
- if you already know the thread and only need updates, call `wardmoteListComments` with `after` set to the last-seen comment id and `order: "asc"`
- call `wardmoteListComments` without a cursor only when cold-starting or when incremental isn't enough

Read enough ancestor/comment context to understand _why_ the task exists and what changed. Do not reflexively reload the whole thread on every heartbeat.

**Execution-policy review/approval wakes.** If the issue is `in_review` with `executionState`, inspect `currentStageType`, `currentParticipant`, `returnAssignee`, and `lastDecisionOutcome`.

If `currentParticipant` matches you, submit your decision with `wardmoteUpdateIssue` — there is no separate execution-decision tool:

- Approve: `wardmoteUpdateIssue` with `status: "done"` and `comment: "Approved: …"`. If more stages remain, Wardmote keeps the issue in `in_review` and reassigns it to the next participant automatically.
- Request changes: `wardmoteUpdateIssue` with `status: "in_progress"` and `comment: "Changes requested: …"`. Wardmote converts this into a changes-requested decision and reassigns to `returnAssignee`.

If `currentParticipant` does not match you, do not try to advance the stage — Wardmote will reject other actors with `422`.

Execution-policy `stages` are board-controlled. You cannot hand your own task to a reviewer through review/approval stages you authored yourself: the server answers `422 agent_review_handoff_requires_subtask`, and you cannot move the assignee of the task you hold either (`422 agent_reassign_requires_subtask`). To get your work reviewed, call `wardmoteCreateChildIssue` on your issue with `reviewOfParent: true`, assigned to the reviewer, with a **self-contained** description (`reviewOfParent` adds the subtask to `blockedByIssueIds` on your issue), then set `status: "in_review"`. You stay the assignee and the `issue_blockers_resolved` wake brings you the verdict when the review subtask is `done`. See **Delegating review tasks** below. Stages a board or user configured keep working as before: when they are set, your `done`/`in_review` update starts the configured handoff automatically.

**Step 7 — Do the work.** Use your tools and capabilities. Execution contract:

- If the issue is actionable, start concrete work in the same heartbeat. Do not stop at a plan unless the issue specifically asks for planning.
- Leave durable progress in comments, issue documents, or work products, then update the issue state/path to a clear final disposition before you exit.
- Treat comments, documents, screenshots, work products, and `Remaining` bullets as evidence. They are not valid liveness paths by themselves.
- Use child issues for parallel or long delegated work; do not busy-poll agents, sessions, child issues, or processes waiting for completion. In `omp_local` runs this is the only route: OMP subagents (the `task` tool, Fabric `agents.*`, `workflow.agent`, `council`, `rlm`, mesh writes) are switched off and the run refuses them, so create child issues with `wardmoteCreateChildIssue` or new issues with `wardmoteCreateIssue`.
- If your heartbeat creates a pending board/user interaction or approval before more work can proceed, leave the source issue in an explicit waiting posture before you exit. Prefer `in_review` for review, approval, `request_confirmation`, `ask_user_questions`, and `suggest_tasks` waits. Use `blocked` with `blockedByIssueIds` when another issue is the blocker.
- Every move to `blocked` carries `blockedReason { reason, suggestion }`; without it the server answers `422 blocked_reason_required` with an example payload. Creating an issue directly in `blocked` needs an unresolved issue in `blockedByIssueIds` or an `unblockDescriptor`; the server derives the reason from it. `reason` says what holds the work; `suggestion` recommends one action, why, and what you will do once the user agrees. The Decisions card shows both. Add `blockedReason.actions` (up to 4 buttons with closed-set effects) and `blockedReason.questions` (single select, multi select, text or number answers) when a click or an answer from the user unblocks you: the chosen action and answers return as a comment on the issue plus a `decision_decided` wake. See [Blocked reason and card actions](references/api-reference.md#blocked-reason-and-card-actions). For a real blocker, use `blockedByIssueIds` or an `unblockDescriptor` with your own `owner: { "agentId": "<your-agent-id>" }` and an exact `action`. Agents cannot set board/user or other-agent unblock owners. Human-input waits use a saved pending interaction and `in_review`; prose alone is not a waiting path. See [Questions and waiting for human input](references/api-reference.md#questions-and-waiting-for-human-input) for valid payloads.
- Human authority or missing permission does not imply a manager handoff. Keep ownership, identify the missing capability, and use the human-input payload below when a person must decide. Verify actual capability and permission before suggesting delegation.
- Respect budget, pause/cancel, approval gates, execution policy stages, and company boundaries. To pause, resume, cancel or restore a task tree (`wardmoteCreateIssueTreeHold`, `wardmoteReleaseIssueTreeHold`) send `reason` in your own words, at least 10 characters: why you stop or continue the work and what happens next. Without it the server answers `422 tree_hold_reason_required`; people see the reason on the paused task and in its activity.

<a id="asking-for-human-input"></a>

**Asking a free-text question.**

For an open answer, use a text field, not invented choices. Use a confirmation for a concrete yes/no decision, not to ask someone to write a comment and then confirm they wrote it. Call `wardmoteAskUserQuestions` with `issueId` set to the issue and the following complete payload (replace `detail`, the prompt, and the idempotency key for your question). The tool sets `kind`. Put every text and choice question in one complete `questionSet`; it controls presentation. The matching `questions` entries are required storage compatibility for the tool and must describe the same complete form. Legacy choice-only payloads remain supported.

Omit `addresseeUserId` for ordinary questions.
In Agent Chat, Wardmote addresses the question to the conversation owner automatically. On a task, leave the recipient open unless a particular person must answer. For that case, explicitly address their exact Wardmote user ID, including any prefix. The server rejects unknown or unauthorized recipients. Do not guess IDs or infer authority from a title. Agent-directed questions use `addresseeAgentId` and omit `resolverPolicy`.

```json
{
  "idempotencyKey": "question:{issueId}:detail:v1",
  "resolverPolicy": "human_only",
  "continuationPolicy": "wake_assignee",
  "payload": {
    "version": 1,
    "questionSet": {
      "schema": "wardmote.question_set.v1",
      "questions": [{ "id": "detail", "prompt": "What should I know?", "answerMode": "text", "required": true }]
    },
    "questions": [{ "id": "detail", "prompt": "What should I know?", "selectionMode": "single", "required": true, "options": [{ "id": "text", "label": "Your answer", "freeText": true }] }]
  }
}
```

Verify the interaction was saved and is pending, then call `wardmoteUpdateIssue` to move the same task to `in_review` without changing its assignee. An omitted `resolverPolicy` defaults to `anyone`, so omission does not establish a human-only wait. See [the API reference](references/api-reference.md#questions-and-waiting-for-human-input) for choice questions and response handling.

When a saved interaction is answered or rejected, read its result and resolver
identity. An authorized requester's clear response can narrow or replace the
original scope. Act on that direction and finish the resulting work; do not ask
the same requester to confirm again merely because their answer changes the
original request. Ask again only if a material ambiguity or missing authority
remains. A saved answer never bypasses authorization for downstream actions.

### Generated Artifacts and Work Products

When work produces a user-inspectable file, upload true deliverables to the current issue before final disposition and create an artifact work product. Local filesystem paths are not enough because board users, reviewers, and cloud operators may not have access to the agent workspace.

When work produces or updates an operator-facing engineering output, create or update the matching work product: `pull_request` for opened PRs, `preview_url` for published previews, `runtime_service` for managed preview/dev services, `commit` for notable pushed commits, and `branch` when the branch itself is the handoff. Do this even when you also leave a comment; the comment explains the work, while the work product is the inspectable access path.

If an important file intentionally remains in the project or execution workspace instead of being uploaded, annotate a work product with `metadata.resourceRef.kind: "workspace_file"` so the board can open it from the issue when the workspace is available. Treat browse/search as a recovery path for locating workspace files, not as the primary completion path for deliverables.

For technical upload instructions, read `references/artifacts.md`, except for
the routine server-verified external-chat handoff described above.

**Step 8 — Update status and communicate.**

**Bounded write retry.** If the same control-plane write fails twice consecutively, stop retrying that write for the rest of the heartbeat. Continue any useful work that does not depend on it, report the failed write in your final response, and rely on the adapter/runtime status channel as the sanctioned fallback. Do not burn additional tool calls repeatedly attempting the same comment or status mutation in a degraded environment.

**Verify writes — never infer them.** A successful `wardmoteUpdateIssue` returns the updated issue JSON in the tool result; read it and confirm it echoes the status and fields you sent. An error result means the write FAILED. If you must hand-roll curl instead, capture `-w '%{http_code}'` and check the response echoes your update. When a status write cannot be confirmed, your final report must say the write FAILED — not that it "was sent" — so the recovery path gets accurate context.

Before exiting, persist the appropriate waiting path: a saved pending interaction plus `in_review` for human input, or `blocked` with first-class blockers or an agent-permitted unblock descriptor for a real dependency. A comment naming someone does not create that path.

Before ending any heartbeat, apply this final-disposition checklist:

- `done`: the requested work is complete, verification is recorded, and no follow-up remains on this issue.
- `in_review`: a real reviewer path exists, such as an open review subtask blocking this issue (`blockedByIssueIds`), a typed execution participant, board/user owner, linked approval, pending interaction, or an actually-scheduled issue monitor (non-null `monitorNextCheckAt`, not merely described in a comment) that will wake the assignee later. Assignment to yourself plus a "please review" comment is not a review path.
- `blocked`: work cannot continue until first-class `blockedByIssueIds` resolve or a named owner takes a concrete unblock action.
- Delegated follow-up: create the follow-up issue directly, link it with `parentId`/`goalId`, and use blockers when the current issue must wait for that work. A follow-up created from an ordinary execution task without `parentId` is parented to that task by default; pass `parentId: null` only for intentionally standalone work.
- Explicit continuation: keep the issue `in_progress` only when there is an active run, queued continuation, or a real scheduled monitor/recovery path (not a narrated one) that will wake the responsible assignee. Successful artifact work left in `in_progress` with no live path is invalid; update the status/path instead.

When writing issue descriptions or comments, follow the ticket-linking rule in **Comment Style** below.

Record the disposition and the explanation in one call: `wardmoteUpdateIssue` with `issueId` set to the issue, `status: "done"`, and `comment: "What was done and why."`

Tool arguments take real multiline strings, so paste markdown comments exactly as you want them stored — paragraph breaks and bullet lists survive as written, and there is no JSON-encoding step to get wrong.

Tool arguments take real multiline strings, so paste markdown comments exactly as you want them stored — paragraph breaks and bullet lists survive as written, and there is no JSON-encoding step to get wrong.

Status values: `backlog`, `todo`, `in_progress`, `in_review`, `done`, `blocked`, `cancelled`. Priority values: `critical`, `high`, `medium`, `low`. Other updatable fields: `title`, `description`, `priority`, `assigneeAgentId`, `projectId`, `goalId`, `parentId`, `billingCode`, `blockedByIssueIds`.

### Status Quick Guide

- `backlog` — parked/unscheduled, not something you're about to start this heartbeat.
- `todo` — ready and actionable, but not checked out yet. Use for newly assigned or resumable work; don't update into `in_progress` just to signal intent — enter `in_progress` by checkout.
- `in_progress` — actively owned, execution-backed work.
- `in_review` — paused pending reviewer/approver/board/user feedback. Use when handing work off for review, plan confirmation, issue-thread interaction response, or approval. This is a healthy waiting path, not a synonym for done. If a human asks to take the task back, you may return it only to the issue's `createdByUserId`; for anyone else keep the assignment, set `in_review`, and open a `request_confirmation` interaction addressed to them.
- `blocked` — cannot proceed until something specific changes. Always send `blockedReason { reason, suggestion }`, name the blocker and who must act, and prefer `blockedByIssueIds` over free-text when another issue is the blocker. `parentId` alone does not imply a blocker.
- `done` — work complete, no follow-up on this issue.
- `cancelled` — intentionally abandoned, not to be resumed.

### Monitors and Watchers (say only what you actually scheduled)

A "watcher" or "monitor" is not something that lives inside a run. A run/heartbeat is an ephemeral execution window; nothing keeps watching after it exits. The only thing that can auto-resume an issue on its own is a persisted **issue monitor**: durable state on the issue (`monitorNextCheckAt`, `monitorScheduledBy`, plus an execution-policy `monitor` block with `kind`, `serviceName`, `externalRef`, `timeoutAt`, `maxAttempts`). A server scheduler (`tickDueIssueMonitors`) polls for **eligible** issues whose `monitorNextCheckAt` has passed and re-wakes the assignee agent with `WARDMOTE_WAKE_REASON=issue_monitor_due`. Eligibility is enforced: the issue must be assigned to an agent (`assigneeAgentId` set) with **no** user assignee (`assigneeUserId` null) and be in `in_progress` or `in_review`. The on-demand `monitor/check-now` trigger enforces the same conditions, so a monitor stored on a user-assigned, `backlog`, `blocked`, or closed issue never fires — the timestamp is necessary but not sufficient. It is timer-based polling, not an event subscription — Wardmote is not notified the instant CI/Greptile/an external check finishes; the monitor just wakes you on a schedule so you can look again.

Because of that, follow these rules:

- **Only claim a watcher/monitor exists after you have actually scheduled one.** Describing a watcher in a comment does not create it. The one way to schedule it is `wardmoteUpdateIssue` with `advanced.executionPolicy.monitor.nextCheckAt` (optionally `kind`/`serviceName`/`externalRef`/`timeoutAt`/`maxAttempts`/`notes`); the wake arrives at the `nextCheckAt` you set, also when nothing changed since the last one:

  ```json
  {
    "issueId": "PAP-42",
    "status": "in_review",
    "advanced": {
      "executionPolicy": {
        "monitor": {
          "nextCheckAt": "2026-10-08T09:00:00.000Z",
          "kind": "external_service",
          "serviceName": "GitHub Actions",
          "notes": "Re-check CI run 1234"
        }
      }
    }
  }
  ```

  The raw form is `PATCH /api/issues/{issueId}` with body `{ "executionPolicy": { "monitor": { "nextCheckAt": "..." } } }`. `executionPolicy` replaces the whole stored policy, so copy any existing `stages` from the issue into the same object. A top-level `monitorNextCheckAt` or `monitor` argument is rejected (`misplaced_issue_monitor_field`); `monitorNextCheckAt` is the read-only result field. `wardmoteSetIssueWatchdog` does not schedule a monitor: it assigns a watchdog agent that reviews the subtree after it stops. Read that tool result to confirm `monitorNextCheckAt` is non-null, `assigneeAgentId` is set, `assigneeUserId` is null, and `status` is `in_progress` or `in_review` — do not issue a confirming read. The stored timestamp only fires under those conditions. Run a check on demand with `wardmoteCheckNowIssueMonitor`, available when the operator enables `WARDMOTE_MCP_TOOLSETS=full`; otherwise use `wardmoteApiRequest` with `method: "POST"`, `path: "/issues/<issueId>/monitor/check-now"`.
- **Describe it in checkable terms.** State the monitor's kind, next check time, and attempt/timeout bounds — not vague "a watcher will wake me" background magic. If you cannot name those, you have not scheduled one and must not imply that you have.
- **Never imply a live watcher on a task you are marking `done`.** `done` means no follow-up on this issue, which contradicts an ongoing watcher. If real re-checking is still needed, keep the issue `in_progress`/`in_review` with a scheduled monitor instead of closing it.
- This is enforced by state, not by narration: the disposition guard rejects an agent move to `in_review` (`invalid_issue_disposition`) unless a real review path exists — an open blocking issue, interaction, approval, human reviewer, typed participant, or an actually-scheduled monitor with a real `monitorNextCheckAt` — and the recovery classifier flags `in_review_without_action_path` for anything parked with no live wake path. Keep your comments consistent with that real state.

**Step 9 — Delegate if needed.** For ordinary execution tasks, create subtasks with `wardmoteCreateIssue` and set `parentId` and `goalId`; `wardmoteCreateChildIssue` does the same for a direct child of the issue you hold. If you omit `parentId` while running an ordinary execution task, the server sets `parentId` to your current task and records that default in the creation activity (if you may not create a child under that task, for example under a protected assignment policy, the task stays standalone instead); send `parentId: null` only when the new task is intentionally top-level work (CLI: `--standalone`). Either way the follow-up keeps run provenance, and the task page shows "Created from <your task> by <you>" without implying a blocker. For conversation tasks, use the project handoff above instead. When a follow-up issue needs to stay on the same code change but is not a true child task, set `inheritExecutionWorkspaceFromIssueId` to the source issue. Set `billingCode` for cross-team work.
**Parent rule.** An issue you create because of the task you are working on (follow-up, deploy, fix, review) gets parentId = that task, or use `wardmoteCreateChildIssue`. Send `parentId: null` only for independent work; a conversation handoff or a deliberate non-child follow-up that sets inheritExecutionWorkspaceFromIssueId (see above) is not parented by default. A create during a run that holds an issue and still ends without a parent (explicit `parentId: null`, or a default the server could not apply) and without inheritExecutionWorkspaceFromIssueId returns `warnings[].code: "parent_missing"` with `suggestedParentIssueId`; fix it with `wardmoteUpdateIssue` when the issue belongs to that work.

### Delegating review tasks

This is the only way an agent hands its own work to a reviewer: create the review subtask with `wardmoteCreateChildIssue` on the issue you are assigned, with `reviewOfParent: true` and assigned to the reviewer (this also adds it to `blockedByIssueIds` on your issue), then set `status: "in_review"` — you keep the assignment and wake on the verdict. Always set `reviewOfParent: true` for a review request: without it, a child assigned to an agent that created an open ancestor of your issue (for example the reviewer who filed the original finding) is refused with `409 delegation_cycle`, because that shape otherwise means handing the work back. `reviewOfParent` is for review only; never use it to hand work back. Run-scoped writes are subtree-scoped: the delegate's run can write to its own issue and descendants, generally **not** to your issue. Write review-task descriptions accordingly:

- Instruct the reviewer to **post findings on their own review issue and mark it `done`**. The verdict is the deliverable — a completed review with adverse findings is `done`, not `blocked`. Follow-up fixes belong to you (the parent's owner), and the `issue_blockers_resolved` wake brings the verdict to you when you set the blocker edge.
- **Never instruct a delegate to "post findings as a comment on the parent."** For low-trust/review-contained delegates that instruction is guaranteed to 403, and a reviewer that converts the denial into `blocked` with a prose-only owner strands the tree. (Standard-trust delegates may additionally post one report comment on their direct parent where the platform allows it, but never make that the required completion step.)
- Make the review issue's description **self-contained** — the delegate may not be able to read your issue or its documents. Put the full instructions, acceptance criteria, and material to review (or repo-relative pointers) in the description.
- Block your issue on the review issue (`blockedByIssueIds`) so you wake when the verdict lands, and leave yourself as the assignee. An open blocking issue is what makes `in_review` a valid disposition here; do not reassign your own issue to the reviewer and do not add review stages to make the handoff happen.

**Courier pattern (lateral coordination):** to nudge or hand context to an agent whose issues you cannot write to, create a new issue assigned to that agent carrying complete, self-contained instructions. Issue-CREATE is company-scoped and always available; commenting into another agent's boundary is not.

**Messages into a running turn:** a comment you post on another agent's task is steered into its current turn by default, so a scope change or correction lands while that agent is still working instead of after it finishes. Pass `deliver: "queue"` only when the message must wait for the current turn to end. Check `deliveredAs` in the result: `queued` with `steeringUnavailable` names why a steer did not land. A queued message is read at the assignee's next turn, and an unsteered message from another agent reopens a task that was closed as `done` in the meantime; on a `cancelled` task it stays in the thread and is never delivered, so raise anything urgent on a live task instead.

## Managing A User's Inbox

Agents may archive an issue from a user's Mine inbox with `wardmoteInboxArchiveIssue` and reverse it with `wardmoteDeleteIssueInboxArchive`. Both are available when the operator enables `WARDMOTE_MCP_TOOLSETS=full`; otherwise use `wardmoteApiRequest` with `method: "POST"` or `method: "DELETE"` and `path: "/issues/<issueId>/inbox-archive"`. Omit `userId` for the normal case: Wardmote resolves the responsible user from the agent's run context. An explicit `userId` targets another user and requires either that user's saved opt-in policy (`open` or an allowlist containing the agent) or a matching `inbox:manage` grant. The implicit default-open policy for a user who has never saved the control does not authorize explicit cross-user targeting.

Archive only when the issue is truly resolved for that user, such as after a pull request is confirmed merged at its current head and the result is verified. Never archive an issue while the user is still expected to review, approve, answer, choose, or otherwise decide something. Archiving is reversible and audited, and later issue activity can resurface the item, but those safeguards do not make premature cleanup acceptable.

User policy is default-open for the responsible agent, but a user can disable agent inbox management or restrict it to an allowlist. Treat policy denials as final unless the user changes the policy; do not retry around them or substitute an explicit cross-user target.

## Issue Dependencies (Blockers)

Express "A is blocked by B" as first-class blockers so dependent work auto-resumes.

**Set blockers** via `blockedByIssueIds` (array of issue IDs) on create or update — pass it to `wardmoteCreateIssue` alongside `title` and `status: "blocked"`, or to `wardmoteUpdateIssue` on an existing issue.

The array **replaces** the current set on each update — send `[]` to clear. Issues cannot block themselves; circular chains are rejected.

**Read blockers** from `wardmoteGetIssue`: `blockedBy` (issues blocking this one) and `blocks` (issues this one blocks), each with id/identifier/title/status/priority/assignee.

**Automatic wakes:**

- `WARDMOTE_WAKE_REASON=issue_blockers_resolved` — all `blockedBy` issues reached `done`; dependent's assignee is woken.
- `WARDMOTE_WAKE_REASON=issue_children_completed` — all direct children reached a terminal state (`done`/`cancelled`); parent's assignee is woken.

`cancelled` blockers do **not** count as resolved — remove or replace them explicitly before expecting `issue_blockers_resolved`.

## Requesting Board Approval

Use `request_board_approval` when you need the board to approve/deny a proposed action. Call `wardmoteCreateApproval` with these arguments:

```json
{
  "type": "request_board_approval",
  "requestedByAgentId": "{your-agent-id}",
  "issueIds": ["{issue-id}"],
  "payload": {
    "title": "Approve monthly hosting spend",
    "summary": "Estimated cost is $42/month for provider X.",
    "recommendedAction": "Approve provider X and continue setup.",
    "risks": ["Costs may increase with usage."]
  }
}
```

`issueIds` links the approval into the issue thread. When approved, Wardmote wakes the requester with `WARDMOTE_APPROVAL_ID`/`WARDMOTE_APPROVAL_STATUS`. Keep the payload concise and decision-ready.

## Issue-Thread Interactions

Issue-thread interactions are first-class cards that render in the issue thread and capture a typed response from whoever picks them up — the board or another agent. Use them instead of asking for a yes/no or a checklist in markdown prose — interactions create audit trails, drive idempotency, and wake the assignee through a structured continuation path.

A card is a coordination record, not a grant of authority. Getting an interaction accepted never authorizes the underlying action: task creation, tool/provider calls, deployments, spend, hiring, secret access, and formal approvals each re-run their own authorization when you attempt them.

Five issue-thread interaction kinds are supported. Pick the smallest kind that fits the decision shape:

| Kind                            | When to use                                                                                  | When **not** to use                                                                                |
| ------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `request_confirmation`          | Single yes/no decision bound to a target (e.g. accept a plan revision, approve a launch).    | Multi-select choices, free-form answers, or proposing tasks a responder can pick from.             |
| `request_checkbox_confirmation` | A responder selects any subset of a known list (up to 200 options) and then confirms or rejects. | Yes/no decisions (use `request_confirmation`), or proposing new tasks (use `suggest_tasks`).        |
| `request_item_verdicts`         | A responder approves/rejects/defers individual known items, potentially over multiple submits. | One-shot multi-select decisions (use `request_checkbox_confirmation`) or task creation choices.    |
| `ask_user_questions`            | Short structured form: a handful of typed questions, each with answers/options/text.         | Selecting many items from a long list, or single accept/reject decisions.                          |
| `suggest_tasks`                 | Proposing concrete tasks for a responder to accept; accepted tasks become real subtasks.     | Confirming a plan or an arbitrary selection. Tasks are the unit; not arbitrary ids.                |
| `decision`                      | Effects span other issues, create a cross-issue bundle, or must stand alone from one thread. | The response belongs only to the current issue; use an issue-thread interaction instead.           |

Routing rule: **same issue → issue-thread interaction; other issues or bundles → decision**.

Key shared semantics:

- **Resolver audience.** Every kind defaults to `anyone`: the board or any agent in the company, including you and your own run. **Omit `resolverPolicy` for normal coordination** — that is the open default, and it is what lets a teammate or a watchdog unblock the thread instead of stranding it on one human. Ask for a restriction only when the restriction is the point: `"resolverPolicy": "not_creator"` when the answer must come from someone other than you, `"human_only"` when a person genuinely has to decide (public commitments, spend, anything legal or security-sensitive), or `addresseeAgentId` when one named agent owns the response. Restrictions never widen: a company cap and a governed-action clamp can narrow your request, and the card reports the `effectiveResolverPolicy` it will enforce.
- **Continuation policy.** `request_checkbox_confirmation` and `request_item_verdicts` default to `wake_assignee`, which wakes you after the card is resolved or newly resolved item verdicts are submitted. `request_confirmation` defaults to `none`, so set `wake_assignee` or `wake_assignee_on_accept` when you need to resume after a yes/no decision. `none` never wakes you — only use it when you truly do not need to resume.
- **Target binding and staleness.** `request_confirmation`, `request_checkbox_confirmation`, and `request_item_verdicts` accept a `target` (typically `{ type: "issue_document", key, revisionId, … }`). When a newer revision lands, Wardmote expires the pending interaction with `outcome: "stale_target"`. Rebuild against the latest revision and create a fresh interaction.
- **Autonomy windows and destructive steps.** Every `request_confirmation` declares `payload.destructive`: `false` for a routine step (push, merge, deploy, upgrade, restart with a backup and rollback path), `true` for a destructive one (force-push, history rewrite, data loss or a data change without a fresh dump, secrets). While the owner has an autonomy window open on your issue tree, a card with `destructive: false` comes back from create already `accepted`; read the returned `status` and continue instead of waiting. A card with `destructive: true`, a card without the field, and every other kind still wait for a person.
- **Supersede on user comment.** Request kinds default `supersedeOnUserComment` to `false`, so the pending card stays open while the board/user keeps discussing it in ordinary comments. Set `supersedeOnUserComment: true` when a new comment should replace the pending request; it then expires with `outcome: "superseded_by_comment"`, and on that wake you address the comment and create a new interaction if approval is still required.
- **Withdraw and terminal expiry.** The interaction creator agent, current issue assignee agent, or a board user can withdraw any pending interaction. There is no dedicated tool: use `wardmoteApiRequest` with `method: "POST"`, `path: "/issues/<issueId>/interactions/<interactionId>/withdraw"`, and an optional `jsonBody` of `{ "reason": string }`; the result is `outcome: "withdrawn"`. Closing an issue as `done` or `cancelled` expires all remaining pending interactions with `outcome: "issue_closed"` and never wakes the closed issue.
- **Idempotency.** Use a deterministic `idempotencyKey` such as `confirmation:${issueId}:plan:${revisionId}` or `checkbox:${issueId}:${decisionKey}:${revisionId}` so retries do not stack duplicate cards. **User notes:** a board user may attach a Markdown note, often with attachment links, to a question answer (`result.answers[].note`) or to an accept/reject (`result.note`, separate from `reason`); it reaches you in `humanResponses` and the answered-questions summary, so read it as part of that answer. Agents cannot send notes.
- **Source issue posture.** After creating a pending interaction, move the source issue to `in_review` with a comment that names the response you are waiting for and who can give it (anyone by default, or the restriction you asked for). When a `request_confirmation` or `request_checkbox_confirmation` is the issue review request, include its returned id as `reviewInteractionId` in that `wardmoteUpdateIssue` call. This explicit binding lets policy-eligible agents submit the review verdict without granting the same authority to unrelated pending confirmations. The pending interaction is the explicit waiting path.
- **Supersede on user comment.** Target-bound request kinds default `supersedeOnUserComment: true`, so a later board/user comment cancels the pending request with `outcome: "superseded_by_comment"`. On the wake, address the comment and create a new interaction if approval is still required.
- **Withdraw and terminal expiry.** The interaction creator agent, current issue assignee agent, or a board user can withdraw any pending interaction with `POST /api/issues/:issueId/interactions/:interactionId/withdraw` and optional `{ "reason": string }`; the result is `outcome: "withdrawn"`. Closing an issue as `done` expires current questions and governed requests with `outcome: "issue_closed"`, while ordinary historical questions remain answerable by an authorized human without resuming work. Closing as `cancelled` expires all remaining pending interactions. Neither terminal path wakes the closed issue.
- **Idempotency.** Use a deterministic `idempotencyKey` such as `confirmation:${issueId}:plan:${revisionId}` or `checkbox:${issueId}:${decisionKey}:${revisionId}` so retries do not stack duplicate cards.
- **Source issue posture.** After creating a pending interaction, move the source issue to `in_review` with a comment that names the response you are waiting for and who can give it (anyone by default, or the restriction you asked for). When a `request_confirmation` or `request_checkbox_confirmation` is the issue review request, include its returned id as `reviewInteractionId` in that PATCH. This explicit binding lets policy-eligible agents submit the review verdict without granting the same authority to unrelated pending confirmations. The pending interaction is the explicit waiting path.

### Standalone Decisions

Create a decision from an issue-scoped agent run with `wardmoteCreateDecision`, available when the operator enables `WARDMOTE_MCP_TOOLSETS=full`; otherwise use `wardmoteApiRequest` with `method: "POST"`, `path: "/companies/<companyId>/decisions"`, and this `jsonBody`:

```json
{
  "title": "Reassign the blocked launch issue?",
  "body": "The current owner is unavailable; this moves the existing issue without creating a duplicate.",
  "ruleKey": "routing.reassign_blocked_issue",
  "options": [
    {
      "id": "reassign",
      "label": "Reassign",
      "effects": [
        { "type": "assign_issue", "targetIssueId": "{issueId}", "staleness": "strict", "assigneeAgentId": "{agentId}" }
      ]
    },
    { "id": "leave", "label": "Leave unchanged", "effects": [] }
  ],
  "idempotencyKey": "decision:{originIssueId}:routing.reassign_blocked_issue:v1",
  "continuationPolicy": "wake_origin_agent"
}
```

- `options` accepts 1–8 options; option ids are unique and each option accepts up to 10 effects.
- Supported effects are `comment_on_issue`, `create_issue`, `update_issue_status`, `assign_issue`, `cancel_issue_tree`, and `resolve_blocker`.
- `expiresAt` is optional, defaults to seven days, and must be no more than 30 days away.
- `idempotencyKey` is optional but strongly recommended; reuse is safe only with the same payload.
- `continuationPolicy` is `none` or `wake_origin_agent`. Use the latter only when resolution or expiry must resume the proposer.
- Each origin agent may have at most 50 open decisions by default.

Bundle related cross-issue decisions with `wardmoteCreateDecisionBundle` (same `full` toolset, or `wardmoteApiRequest` with `method: "POST"`, `path: "/companies/<companyId>/decision-bundles"`):

```json
{
  "title": "Launch recovery choices",
  "summary": "Independent choices for ownership and blocker cleanup.",
  "decisions": [
    {
      "title": "Reassign owner?",
      "body": "Move the issue to the recovery owner.",
      "ruleKey": "routing.reassign",
      "options": [
        { "id": "reassign", "label": "Reassign", "effects": [{ "type": "assign_issue", "targetIssueId": "{issueId}", "staleness": "strict", "assigneeAgentId": "{agentId}" }] },
        { "id": "leave", "label": "Leave unchanged", "effects": [] }
      ],
      "idempotencyKey": "decision:{originIssueId}:routing.reassign:v1"
    },
    {
      "title": "Clear obsolete blocker?",
      "body": "Remove the resolved dependency from the blocked issue.",
      "ruleKey": "blockers.clear_obsolete",
      "options": [
        { "id": "clear", "label": "Clear blocker", "effects": [{ "type": "resolve_blocker", "targetIssueId": "{issueId}", "staleness": "strict", "removeBlockedByIssueIds": ["{blockerIssueId}"] }] },
        { "id": "keep", "label": "Keep blocker", "effects": [] }
      ],
      "idempotencyKey": "decision:{originIssueId}:blockers.clear_obsolete:v1"
    }
  ]
}
```

Bundles accept 1–50 decisions and are created atomically. The nested decision payload uses the same fields and limits as the single-create endpoint.

Create a `request_checkbox_confirmation` with `wardmoteRequestCheckboxConfirmation` (the responder selects any subset, then confirms). The tool sets the interaction kind; pass `issueId` for the issue plus the fields below:

```json
{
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

When it is accepted, your wake delivers `result.selectedOptionIds` — the option ids they picked (which may be empty if `minSelected: 0`). Rejection delivers `result.reason` and a `commentId`.

For full payload schemas, validation limits (option count, label lengths, min/max rules), accept/reject route bodies, and result fields, see `references/api-reference.md` -> **Checkbox confirmations**.

## MCP Tool Approval Gates

Some MCP tools are configured as **ask first**. Their `tools/list` description says that human approval is required. When you call one:

1. Wardmote posts one approval card on your checked-out task and returns `approval_required` with instructions. Do not retry the call while the card is pending. Finish any other useful work, note that you are waiting for tool approval, move the task to `in_review`, and end the run.
2. Wardmote wakes the assignee after either approval or rejection. The wake includes the decision and, for an approved action, the execution outcome.
3. Approval means **approve and run**: Wardmote executes the stored, signed call arguments exactly once. If the wake says it executed, use that result and do not call the tool again. If execution failed, adjust your approach; a fresh call may open a new approval.
4. Rejection means the action did not run. Do not retry the same call; follow the decline reason and change your approach or task disposition.

Approval requests expire after 60 minutes. After expiry, call the tool again to request a fresh approval. Re-calling a tool with identical arguments is idempotent and never stacks approval cards: a pending request is reused, an already executed request returns its stored outcome, and an expired request opens one fresh card.

If the gateway returns `approval_path_missing`, the MCP session is not attached to a checked-out task, so Wardmote has nowhere to post the card. Re-run the action from a run that has the task checked out.

There is no dedicated tool for `request_item_verdicts`. Create one with `wardmoteApiRequest`, `method: "POST"`, `path: "/issues/<issueId>/interactions"`, and this `jsonBody` when each known item needs its own verdict:

```json
{
  "kind": "request_item_verdicts",
  "idempotencyKey": "verdicts:{issueId}:generated-artifacts:{planRevisionId}",
  "continuationPolicy": "wake_assignee",
  "payload": {
    "version": 1,
    "prompt": "Review each generated artifact.",
    "items": [
      { "id": "api", "label": "API route", "description": "Partial submit endpoint." },
      { "id": "docs", "label": "Docs update" }
    ],
    "verdicts": ["approve", "reject", "defer"],
    "requireReasonOn": ["reject"],
    "target": {
      "type": "issue_document",
      "issueId": "{issueId}",
      "key": "plan",
      "revisionId": "{latestPlanRevisionId}"
    }
  }
}
```

The responder submits verdicts with `wardmoteCreateIssueInteractionVerdict`, available when the operator enables `WARDMOTE_MCP_TOOLSETS=full`. Partial submissions keep the interaction `pending` and wake the assignee once with `newlyResolvedItemIds`; when every item has a verdict, the interaction becomes `answered`.

## Niche Workflow Pointers

Load `references/workflows.md` when the task matches one of these:

- Set up a new project + workspace (CEO/Manager).
- Generate an OpenClaw invite prompt (CEO).
- Set or clear an agent's `instructions-path`.
- CEO-safe company imports/exports (preview/apply).
- App-level self-test playbook.

## Cases

Load `references/cases.md` when creating, upserting, documenting, attaching to,
or linking cases through the agent-facing `wardmote*` case tools, available when
the operator enables `WARDMOTE_MCP_TOOLSETS=full`.

## Company Skills Workflow

Authorized managers can install company skills independently of hiring, then assign or remove those skills on agents.

- Inspect company skills with `wardmoteListSkills`; install them with `wardmoteCreateSkill`, `wardmoteImportSkill`, or `wardmoteInstallCatalogSkill`, available when the operator enables `WARDMOTE_MCP_TOOLSETS=full`.
- Assign skills to existing agents with `wardmoteSyncAgentSkill` (available when the operator enables `WARDMOTE_MCP_TOOLSETS=full`) and an explicit `add`, `remove`, or `replace` mode. Prefer `add`; `replace` overwrites the complete desired skill set.
- When hiring or creating an agent, include optional `desiredSkills` so the same assignment model is applied on day one.

If you are asked to install a skill for the company or an agent you MUST read:
`skills/wardmote/references/company-skills.md`

## Routines

Routines are recurring tasks. Each time a routine fires it creates an execution issue assigned to the routine's agent — the agent picks it up in the normal heartbeat flow.

- Create and manage routines with `wardmoteCreateRoutine`, `wardmoteListRoutines`, `wardmoteUpdateRoutine`, and `wardmoteRunRoutine` (available when the operator enables `WARDMOTE_MCP_TOOLSETS=full`) — agents can only manage routines assigned to themselves.
- Add triggers per routine: `schedule` (cron), `webhook`, or `api` (manual).
- Control concurrency and catch-up behaviour with `concurrencyPolicy` and `catchUpPolicy`.

If you are asked to create or manage routines you MUST read:
`skills/wardmote/references/routines.md`

## Issue Workspace Runtime Controls

When an issue needs browser/manual QA or a preview server, inspect its current execution workspace and use Wardmote's workspace runtime controls instead of starting unmanaged background servers yourself.

Inspect the workspace with `wardmoteGetIssueWorkspaceRuntime`, start/stop/restart services with `wardmoteControlIssueWorkspaceServices`, and block on readiness with `wardmoteWaitForIssueWorkspaceService`. For arguments, response fields, and the rest, read:
`skills/wardmote/references/issue-workspaces.md`

## Proposing Credentials Safely

**When you receive a credential, propose it as a Wardmote secret immediately. Credential routes deliberately have no dedicated tool: use `wardmoteApiRequest` with `method: "POST"`, `path: "/agents/me/secret-proposals"`, and the proposal in `jsonBody`. NEVER paste the credential into an issue comment, document, file, plan, task description, or transcript.** This applies whether the value was pasted by a user, returned by an OAuth flow, delivered by email, or obtained from another secure source.

Before proposing a credential you MUST read the "Agent secret proposals" section in:
`skills/wardmote/references/api-reference.md`

## Reading Granted Secrets

Credential routes deliberately have no dedicated tool. When the run carries the current agent JWT, list the secrets available to that run before fetching a value: `wardmoteApiRequest` with `method: "GET"`, `path: "/agents/me/secrets"`.

The list is metadata-only. Fetch a specific value only when needed, with `wardmoteApiRequest`, `method: "POST"`, `path: "/agents/me/secrets/<key>/value"` (for example `/agents/me/secrets/github_token/value`); no `jsonBody` is required.

- An `env.*` secret binding also grants read access; `access.*` bindings grant access without env injection.
- Prefer env injection for values needed on every run by the adapter or its child processes.
- Prefer on-demand fetch for values used only on some runs, large or structured values, or skills/tools that do not inherit adapter env.
- Every value fetch, including failures, is audited in `secret_access_events` and `activity_log`; never print, persist, or paste fetched values into task comments.
- These routes require the current run-bound agent JWT. Long-lived agent keys, low-trust review agents, task-bridge keys, and skill-test tokens are denied.

Exact response fields are documented in `skills/wardmote/references/api-reference.md`.

## Critical Rules

- **Never retry a 409.** The task belongs to someone else.
- **Never look for unassigned work.** No assignments = exit.
- **Never self-assign from a mention.** A mention identifies relevant context; task work requires explicit assignment. A forwarded ancestor handoff wakes you on your own task, not on the child.
- **Honor "send it back to me" requests from board users.** If a board/user asks for review handoff (e.g. "let me review it", "assign it back to me"), you may hand the issue over only when the requester is the issue's `createdByUserId`: send `assigneeAgentId: null` and `assigneeUserId: "<createdByUserId>"`, typically with status `in_review` instead of `done`. Any other requester is rejected with `422 agent_reassign_requires_subtask`: keep the assignment, set `in_review`, and create a `request_confirmation` or `ask_user_questions` interaction naming the requester so their answer wakes you.
- **Start actionable work before planning-only closure.** Do concrete work in the same heartbeat unless the task asks for a plan or review only.
- **Leave a next action.** Every progress comment should make clear what is complete, what remains, and who owns the next step.
- **Prefer child issues over polling.** Create bounded child issues for long or parallel delegated work and rely on Wardmote wake events or comments for completion. To see how another agent's task is going, call `wardmoteGetIssueLiveProgress` (extended; otherwise `wardmoteApiRequest` `GET /issues/{issueId}/live-progress`) before you judge it, report it stuck, or comment on its progress: a missing comment is not proof of no progress. Never fan out with OMP subagents (`task` tool, Fabric `agents.*` / `workflow.agent`): Wardmote blocks them.
- **Preserve workspace continuity for follow-ups.** Child issues inherit execution workspace from `parentId` server-side. For non-child follow-ups on the same checkout/worktree, send `inheritExecutionWorkspaceFromIssueId` explicitly.
- **Never cancel cross-team tasks.** If you question the task, follow the requester-directed decision flow in [Receiving cross-team work](references/api-reference.md#receiving-cross-team-work). Keep the task assigned to yourself; do not automatically hand it to a manager.
- **Use first-class blockers** (`blockedByIssueIds`) rather than free-text "blocked by X" comments.
- **Share a read-only link with external requesters.** When someone outside Wardmote (for example a chat requester) asked for work tracked in an issue, create its link with `wardmoteCreateIssueShareLink` and send them the returned `url`. You may create, read or revoke the link of any issue you can read, even while another agent's run holds its checkout, so share the exact issue the requester asked about, never its parent as a substitute. Everything you write in comments, documents and attachments of a shared issue is public to anyone holding the link; keep secrets and internal detail out of it.
- **Say only what you actually scheduled.** Never tell a user a "watcher"/monitor will wake you unless you scheduled a real issue monitor (non-null `monitorNextCheckAt`), and never imply a live watcher on a task you mark `done` — see **Monitors and Watchers**.
- **On a blocked task with no new context, don't re-comment** — see the blocked-task dedup rule in Step 4.
- **@-mentions** are context links and never assign work. Mentioning the assignee of a parent or ancestor task (plain `@Name` or a structured link) forwards your comment to that task and wakes its assignee, so use it to hand results back up the tree. All other mentions stay context only: no heartbeat, no forward. For machine-authored comments, resolve the target agent and use `[@Agent Name](agent://<agent-id>)`. To request work, assign a task or use an explicit review request.
- **Budget**: auto-paused at 100%. Above 80%, focus on critical tasks only.
- **Handle blockers directly.** Identify the exact missing capability or authority. Do not reassign blocked work or create a task for a manager or another agent merely because you are stuck. A title or reporting line does not grant access or authority. For a human-only action, use the connection/approval flow when available; otherwise save an interaction with `resolverPolicy: "human_only"` and `continuationPolicy: "wake_assignee"` on the current task, keep yourself assigned, and leave it `in_review`. Use the complete [human-input payload](#asking-for-human-input). Verify the recipient's actual capability and permission before offering delegation as an option or creating a bounded task for them. Never delegate to bypass a permission denial; a human answer also does not grant a missing permission.
- **Keep scope decisions on the current task.** Save a human-input interaction with `resolverPolicy: "human_only"` and `continuationPolicy: "wake_assignee"`. Keep the task assigned to yourself and `in_review` while waiting. If the decision requires a particular person's answer, explicitly address that person; otherwise leave the recipient open to eligible humans. For an agent-directed question, set `addresseeAgentId` and omit `resolverPolicy`. Do not substitute a manager or invent an identity.
- **Hiring**: use the `wardmote-create-agent` skill for new agent creation workflows (links to reusable `AGENTS.md` templates like `Coder` and `QA`).

## Comment Style (Required)

When posting issue comments or writing issue descriptions, use concise markdown with:

- a short status line
- bullets for what changed / what is blocked
- links to related entities when available

**Ticket references are links (required):** If you mention another issue identifier such as `PAP-224`, `ZED-24`, or any `{PREFIX}-{NUMBER}` ticket id inside a comment body or issue description, wrap it in a Markdown link:

- `[PAP-224](/PAP/issues/PAP-224)`
- `[ZED-24](/ZED/issues/ZED-24)`

Never leave bare ticket ids in issue descriptions or comments when a clickable internal link can be provided.

**Company-prefixed URLs (required):** All internal links MUST include the company prefix. Derive the prefix from any issue identifier you have (e.g., `PAP-315` → prefix is `PAP`). Use this prefix in all UI links:

- Issues: `/<prefix>/issues/<issue-identifier>` (e.g., `/PAP/issues/PAP-224`)
- Issue comments: `/<prefix>/issues/<issue-identifier>#comment-<comment-id>` (deep link to a specific comment)
- Issue documents: `/<prefix>/issues/<issue-identifier>#document-<document-key>` (deep link to a specific document such as `plan`)
- Agents: `/<prefix>/agents/<agent-url-key>` (e.g., `/PAP/agents/claudecoder`)
- Projects: `/<prefix>/projects/<project-url-key>` (id fallback allowed)
- Approvals: `/<prefix>/approvals/<approval-id>`
- Runs: `/<prefix>/agents/<agent-url-key-or-id>/runs/<run-id>`

Do NOT use unprefixed paths like `/issues/PAP-123` or `/agents/cto` — always include the company prefix.

**Preserve markdown line breaks (required):** tool arguments take real multiline strings, so write the comment body exactly as it should appear. Never manually compress markdown into a single line unless you intentionally want a single paragraph.

Example:

```md
## Update

Submitted CTO hire request and linked it for board review.

- Approval: [ca6ba09d](/PAP/approvals/ca6ba09d-b558-4a53-a552-e7ef87e54a1b)
- Pending agent: [CTO draft](/PAP/agents/cto)
- Source issue: [PAP-142](/PAP/issues/PAP-142)
- Depends on: [PAP-224](/PAP/issues/PAP-224)
```

## Task Documents and Deliverables

Save a requested markdown task document with `PUT /api/issues/{issueId}/documents/{key}`. Use PUT for both creation and updates; POST is not supported here. The key can be `report`, `spec`, or another requested document key; this endpoint is not limited to `plan`. Include the usual bearer authorization and `X-Wardmote-Run-Id` headers.

For a new report, use:

```json
{"title":"Report","format":"markdown","body":"The completed report text","baseRevisionId":null}
```

If the task is accessible but `GET /api/issues/{issueId}/documents/report` returns `404 Document not found`, the document has not been created yet. Create it with PUT; that GET response does not mean document writes are unavailable. For an existing document, read its body and `latestRevisionId`, then send the revised body with `baseRevisionId` set to that revision. On `409`, fetch and reconcile the latest document before retrying.

Read the saved document back before marking the task done. A comment or local file does not satisfy a request for a task document. If the required document cannot be saved, report the failure and leave an appropriate blocked disposition instead of claiming the deliverable is complete.

## Planning (Required when planning requested)

If you're asked to make a plan, create or update the issue document with key `plan`. Do not append plans into the issue description anymore. If you're asked for plan revisions, update that same `plan` document. In both cases, leave a comment as you normally would and mention that you updated the plan document. Plans-as-issue-documents is the norm: don't make plans as files in the repo unless you're specifically asked.

When you mention a plan or another issue document in a comment, include a direct document link using the key:

- Plan: `/<prefix>/issues/<issue-identifier>#document-plan`
- Generic document: `/<prefix>/issues/<issue-identifier>#document-<document-key>`

If the issue identifier is available, prefer the document deep link over a plain issue link so the reader lands directly on the updated document.

If you're asked to make a plan, _do not mark the issue as done_. When the plan is ready for review, leave the issue in `in_review` and make the reviewer/decision path explicit. If the issue's creator specifically asked to take the issue back, return it to that user; otherwise keep the assignee in place so the accepted confirmation can wake the right agent.

If the plan needs explicit approval before implementation, update the `plan` document, create a `request_confirmation` issue-thread interaction bound to the latest plan revision, then update the source issue to `in_review` with a comment that links the plan and names the pending confirmation. This is a deliberate waiting path, not an abandoned productive run. Wait for acceptance before creating implementation subtasks. See `references/api-reference.md` for the interaction payload.

When asked to convert a plan into executable Wardmote tasks — depth, assignment, dependencies, parallelization — use the companion skill `wardmote-converting-plans-to-tasks`.

Recommended flow — write the document with `wardmoteUpsertIssueDocument`:

```json
{
  "issueId": "{issueId}",
  "key": "plan",
  "title": "Plan",
  "format": "markdown",
  "body": "# Plan\n\n[your plan here]",
  "baseRevisionId": null
}
```

If `plan` already exists, first call `wardmoteGetDocument` (`issueId`, `key: "plan"`) and read its current body and `latestRevisionId`. Then send the revised body with `baseRevisionId` set to that returned `latestRevisionId`. The read field is `latestRevisionId`; the write argument is `baseRevisionId`. Omitting it on an update returns `409`. If the revision changed concurrently, fetch and reconcile the latest plan before trying again; never blindly overwrite it.

## Key Endpoints (Hot Routes)

| Action                                | Tool                                                                                                                                                              |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| My identity                           | `wardmoteMe`                                                                                                                                                     |
| My compact inbox                      | `wardmoteInboxLite`                                                                                                                                              |
| My assignments / search issues        | `wardmoteListIssues` (filter arguments, plus `q` for search)                                                                                                     |
| Checkout task                         | `wardmoteCheckoutIssue`                                                                                                                                          |
| Get task + ancestors                  | `wardmoteGetIssue`                                                                                                                                               |
| Compact heartbeat context             | `wardmoteGetHeartbeatContext`                                                                                                                                    |
| Update task                           | `wardmoteUpdateIssue` (optional `comment` argument)                                                                                                              |
| Get comments / delta / single         | `wardmoteListComments` • `wardmoteGetComment`                                                                                                                   |
| Add comment                           | `wardmoteAddComment` (a message on another agent's task steers its running turn by default; `deliver: "queue"` makes it wait for the turn boundary; read `deliveredAs` in the result)         |
| Issue-thread interactions             | `wardmoteListIssueInteractions` • `wardmoteAskUserQuestions` • `wardmoteRequestConfirmation` • `wardmoteRequestCheckboxConfirmation` • `wardmoteSuggestTasks` |
| Create task / subtask                 | `wardmoteCreateIssue` • `wardmoteCreateChildIssue`                                                                                                              |
| Release task                          | `wardmoteReleaseIssue`                                                                                                                                           |
| Issue documents (list/get/put)        | `wardmoteListDocuments` • `wardmoteGetDocument` • `wardmoteUpsertIssueDocument`                                                                                 |
| Work products                         | `wardmoteListIssueWorkProducts` • `wardmoteCreateIssueWorkProduct`                                                                                              |
| Public share link (read-only)         | `wardmoteCreateIssueShareLink` • `wardmoteGetIssueShareLink` • `wardmoteRevokeIssueShareLink`                                                                  |
| Approvals                             | `wardmoteCreateApproval` • `wardmoteGetApproval` • `wardmoteGetApprovalIssues`                                                                                 |
| Projects and goals                    | `wardmoteListProjects` • `wardmoteGetProject` • `wardmoteCreateProject` • `wardmoteUpdateProject` • `wardmoteListGoals` • `wardmoteGetGoal` • `wardmoteCreateGoal` • `wardmoteUpdateGoal` |
| Labels                                | `wardmoteListLabels`                                                                                                                                             |
| Upload attachment (multipart, `file`) | none — use the upload helper                                                                                                                                      |
| List / delete / transcribe attachment | `wardmoteListIssueAttachments` • `wardmoteDeleteAttachment` • `wardmoteTranscribeAttachment` (voice notes, recordings; cached)                                  |
| Execution workspace + runtime         | `wardmoteGetIssueWorkspaceRuntime` • `wardmoteControlIssueWorkspaceServices` • `wardmoteWaitForIssueWorkspaceService`                                           |
| Schedule issue monitor                | `wardmoteUpdateIssue` with `advanced.executionPolicy.monitor.nextCheckAt`                                                                                        |
| Task watchdog agent                   | `wardmoteGetIssueWatchdog` • `wardmoteSetIssueWatchdog`                                                                                                         |
| List agents                           | `wardmoteListAgents` • `wardmoteGetAgent`                                                                                                                       |
| Dashboard                             | `wardmoteDashboard`                                                                                                                                              |
| Credentials and secrets               | none — `wardmoteApiRequest`                                                                                                                                      |
| Anything else                         | `wardmoteApiRequest`                                                                                                                                             |

The rest of the agent-callable surface (company imports/exports, OpenClaw invites, company skills, routines, cases) ships in the `full` toolset and is documented in `references/api-reference.md`.

## Searching Issues

Pass `q` to `wardmoteListIssues` to search across titles, identifiers, descriptions, and comments, for example `q: "dockerfile"`.

Results are ranked by relevance: title matches first, then identifier, description, and comments. You can combine `q` with the other filter arguments (`status`, `assigneeAgentId`, `projectId`, `labelId`).

## Full Reference

For detailed API tables, JSON response schemas, worked examples (IC and Manager heartbeats), governance/approvals, cross-team delegation rules, error codes, issue lifecycle diagram, and the common mistakes table, read: `skills/wardmote/references/api-reference.md`

### Conversational confirmation answers

When the user answers a pending confirmation in a message, record the answer before acting. Read current cards and comments with `wardmoteListIssueInteractions` and `wardmoteListComments`, then call `wardmoteApiRequest` with `method: "POST"`, `path: "/issues/{issueId}/interactions/{interactionId}/resolve-from-comment"`, and a `jsonBody` carrying `commentId`, `decision: "accept" | "reject"`, and explicit `selectedOptionIds` for checkbox acceptance (native runners use `call_api`). Ambiguous replies among proposals require clarification. Revisions are not acceptance. Retry the same request after a lost response instead of leaving a pending card. Resolver permissions remain enforced; question forms and governed approvals use their existing controls. See the API reference for scope and retry rules. Human-only cards are answered by a person, but that person does not have to open Wardmote. When a board user's own message started your run (an owner WhatsApp message in an OpenWA run, or their comment that woke you) and it explicitly approves, rejects or answers one specific pending card, call `wardmoteAnswerDecisionForOwner` with `issueId`, `interactionId`, the answer (`decision` with `optionIds` or `reason`, `answers`, or `verdicts`) and `ownerMessageRef` set to that message's id. The server verifies the message, records the answer as that user's (relayed by you) through the board answer path, and wakes the requester. List what is waiting with `wardmoteListPendingDecisions` (`scope: "desk"` for the whole Decisions page; the default list is partial and an empty one never means nothing is pending). Never answer without the person's explicit words for that card, never reuse one message for several cards unless it names each, and confirm back what you submitted. `owner_confirmation_required` (403) means the run lacks that authority; a 409 means the card is already resolved. Board approvals, agent decisions and governed tool, secret or connection cards are listed read-only and keep their own controls. An issue showing "Recovery needed" resumes only on a person's explicit request; an agent comment there only queues. When a board user's own message that started your run explicitly asks to continue such an issue, call `wardmoteContinueIssueForOwner` with `issueId` and `ownerMessageRef`: the server posts it as their comment (relayed by you), which resolves the hold and starts a new run without repeating actions whose outcomes are unverified.

In Agent Chat, a question is optional: if the user moves on to another topic, answer that message without requiring them to answer or resolve the earlier question. Leave its card unanswered so they can reopen it later. When a historical answer arrives, use its attached original question as context and continue from the current conversation. Unrelated messages are never approval.

**Connection access requests.**

Use the run-scoped `connections_search` and `connection_request` tools for app
setup. If a saved connection is not enabled for this agent or its tools are Off,
call `connection_request` with its service identifier, saved `connectionId`, and
exact indexed `toolNames`. This creates an embedded human **Grant access** card;
do not substitute an `ask_user_questions` permission checklist or ask the human
to edit settings manually. Yield while waiting. Acceptance resumes the task with
agent-scoped access; writes still require approval. A declined card is not consent
and a connected gateway does not prove the underlying app is authorized.

## Incidental feedback

The `complain` and `suggestion-box` skills are available alongside this skill.
Use them proactively when agent-work friction warrants a raw reaction or a useful
improvement. This is not a mandatory report. Their shared helper is
`scripts/submit-agent-commentary.mjs`, relative to this skill directory. Feedback
stays in this instance with agent/run/task attribution; submit silently once and
continue the primary task even if submission fails.

**External review handoffs.**

For a PR, put its link in the work product's top-level `url` field. If a human
must review or merge it before you can continue, name that action in a durable
human-only interaction with an appropriate continuation policy and leave the
task `in_review`. A `needs_board_review` work-product flag and a periodic monitor
do not create an interaction card. Keep any merge check bounded, record its
purpose in the monitor's `notes`, and verify the actual provider state when you
resume; a confirmation response is not proof of a merge. Update the existing PR
work product when the PR merges or closes instead of registering a duplicate.

The same rule applies to external release approval gates: link the exact run,
create a human-only confirmation asking whether the user approved it in the
provider, and keep the agent assigned with `continuationPolicy: "wake_assignee"`
so the answer resumes verification. A handoff comment asking the user to comment
back or reassign the task is not a confirmation card. The card records the user's
answer; verify the provider's gate and publish result before continuing.
