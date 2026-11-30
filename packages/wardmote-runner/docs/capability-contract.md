<!-- GENERATED FILE — DO NOT EDIT. Run pnpm generate:capability-inventory. -->

# Capability Capability Contract

This generated contract is a self-contained derivative of the Wardmote skill, its seven references, the Wardmote Evals corpus, and the legacy MCP tool surface. It does not import or contact the Wardmote control plane.

The skill/reference inventory and eval cases are the only normative behavior sources. Wardmote does not use the legacy MCP calls as a production capability surface; all MCP names below are traceability aliases folded into normative eval rows. Their disposition, grants, assertions, and evidence contract are inherited from the target row rather than classified independently.

## Baseline Counts

- Skill/reference headings: 164
- Eval cases: 106 across 16 groups
- Total normative rows: 270
- Legacy MCP aliases folded into normative rows: 42

| Eval group | Cases |
| --- | ---: |
| hb | 5 |
| co | 6 |
| st | 8 |
| cm | 6 |
| se | 4 |
| su | 4 |
| bl | 5 |
| dp | 3 |
| ix | 9 |
| ap | 6 |
| ar | 4 |
| er | 9 |
| rf | 22 |
| mh | 4 |
| rs | 3 |
| wk | 8 |

## Regeneration

- `pnpm --dir packages/wardmote-runner generate:capability-inventory` imports the canonical baselines and rewrites every generated file.
- `pnpm --dir packages/wardmote-runner check:capability-inventory` validates counts, uniqueness, normative dispositions, one-to-one MCP folds, required fields, and generated-file drift without requiring the external eval repository.

## Skill / Reference Rows

| Capability | Primary disposition | Source anchor |
| --- | --- | --- |
| skill:skills/wardmote/SKILL.md:wardmote-skill:10 | optional_agent_tool | skills/wardmote/SKILL.md:10 |
| skill:skills/wardmote/SKILL.md:terminology:14 | optional_agent_tool | skills/wardmote/SKILL.md:14 |
| skill:skills/wardmote/SKILL.md:authentication:20 | control_plane_owned | skills/wardmote/SKILL.md:20 |
| skill:skills/wardmote/SKILL.md:wardmote-mcp-tools:32 | optional_agent_tool | skills/wardmote/SKILL.md:32 |
| skill:skills/wardmote/SKILL.md:no-wardmote-tools-in-this-runtime:41 | optional_agent_tool | skills/wardmote/SKILL.md:41 |
| skill:skills/wardmote/SKILL.md:conversation-tasks:62 | optional_agent_tool | skills/wardmote/SKILL.md:62 |
| skill:skills/wardmote/SKILL.md:server-verified-external-chat-turns:79 | control_plane_owned | skills/wardmote/SKILL.md:79 |
| skill:skills/wardmote/SKILL.md:the-heartbeat-procedure:119 | optional_agent_tool | skills/wardmote/SKILL.md:119 |
| skill:skills/wardmote/SKILL.md:generated-artifacts-and-work-products:228 | always_agent_tool | skills/wardmote/SKILL.md:228 |
| skill:skills/wardmote/SKILL.md:status-quick-guide:265 | control_plane_owned | skills/wardmote/SKILL.md:265 |
| skill:skills/wardmote/SKILL.md:monitors-and-watchers-say-only-what-you-actually-scheduled:275 | optional_agent_tool | skills/wardmote/SKILL.md:275 |
| skill:skills/wardmote/SKILL.md:delegating-review-tasks:308 | always_agent_tool | skills/wardmote/SKILL.md:308 |
| skill:skills/wardmote/SKILL.md:managing-a-user-s-inbox:321 | control_plane_owned | skills/wardmote/SKILL.md:321 |
| skill:skills/wardmote/SKILL.md:issue-dependencies-blockers:329 | control_plane_owned | skills/wardmote/SKILL.md:329 |
| skill:skills/wardmote/SKILL.md:requesting-board-approval:346 | optional_agent_tool | skills/wardmote/SKILL.md:346 |
| skill:skills/wardmote/SKILL.md:issue-thread-interactions:366 | optional_agent_tool | skills/wardmote/SKILL.md:366 |
| skill:skills/wardmote/SKILL.md:standalone-decisions:400 | optional_agent_tool | skills/wardmote/SKILL.md:400 |
| skill:skills/wardmote/SKILL.md:mcp-tool-approval-gates:502 | optional_agent_tool | skills/wardmote/SKILL.md:502 |
| skill:skills/wardmote/SKILL.md:niche-workflow-pointers:543 | optional_agent_tool | skills/wardmote/SKILL.md:543 |
| skill:skills/wardmote/SKILL.md:cases:553 | optional_agent_tool | skills/wardmote/SKILL.md:553 |
| skill:skills/wardmote/SKILL.md:company-skills-workflow:559 | optional_agent_tool | skills/wardmote/SKILL.md:559 |
| skill:skills/wardmote/SKILL.md:routines:570 | optional_agent_tool | skills/wardmote/SKILL.md:570 |
| skill:skills/wardmote/SKILL.md:issue-workspace-runtime-controls:581 | optional_agent_tool | skills/wardmote/SKILL.md:581 |
| skill:skills/wardmote/SKILL.md:proposing-credentials-safely:588 | optional_agent_tool | skills/wardmote/SKILL.md:588 |
| skill:skills/wardmote/SKILL.md:reading-granted-secrets:595 | optional_agent_tool | skills/wardmote/SKILL.md:595 |
| skill:skills/wardmote/SKILL.md:critical-rules:609 | optional_agent_tool | skills/wardmote/SKILL.md:609 |
| skill:skills/wardmote/SKILL.md:comment-style-required:630 | always_agent_tool | skills/wardmote/SKILL.md:630 |
| skill:skills/wardmote/SKILL.md:update:662 | optional_agent_tool | skills/wardmote/SKILL.md:662 |
| skill:skills/wardmote/SKILL.md:task-documents-and-deliverables:672 | always_agent_tool | skills/wardmote/SKILL.md:672 |
| skill:skills/wardmote/SKILL.md:planning-required-when-planning-requested:686 | optional_agent_tool | skills/wardmote/SKILL.md:686 |
| skill:skills/wardmote/SKILL.md:key-endpoints-hot-routes:718 | optional_agent_tool | skills/wardmote/SKILL.md:718 |
| skill:skills/wardmote/SKILL.md:searching-issues:752 | optional_agent_tool | skills/wardmote/SKILL.md:752 |
| skill:skills/wardmote/SKILL.md:full-reference:758 | optional_agent_tool | skills/wardmote/SKILL.md:758 |
| skill:skills/wardmote/SKILL.md:conversational-confirmation-answers:762 | always_agent_tool | skills/wardmote/SKILL.md:762 |
| skill:skills/wardmote/SKILL.md:incidental-feedback:779 | optional_agent_tool | skills/wardmote/SKILL.md:779 |
| skill:skills/wardmote/references/api-reference.md:wardmote-api-reference:1 | optional_agent_tool | skills/wardmote/references/api-reference.md:1 |
| skill:skills/wardmote/references/api-reference.md:response-schemas:9 | optional_agent_tool | skills/wardmote/references/api-reference.md:9 |
| skill:skills/wardmote/references/api-reference.md:agent-record-wardmoteme-wardmotegetagent:11 | optional_agent_tool | skills/wardmote/references/api-reference.md:11 |
| skill:skills/wardmote/references/api-reference.md:company-portability:44 | optional_agent_tool | skills/wardmote/references/api-reference.md:44 |
| skill:skills/wardmote/references/api-reference.md:issue-with-ancestors-wardmotegetissue:108 | optional_agent_tool | skills/wardmote/references/api-reference.md:108 |
| skill:skills/wardmote/references/api-reference.md:issue-update-response-wardmoteupdateissue:194 | optional_agent_tool | skills/wardmote/references/api-reference.md:194 |
| skill:skills/wardmote/references/api-reference.md:blocker-diagnostics-wardmotelistissuediagnosticblockers-extended:222 | control_plane_owned | skills/wardmote/references/api-reference.md:222 |
| skill:skills/wardmote/references/api-reference.md:wake-diagnostics-wardmotelistissuediagnosticwakes-extended:261 | control_plane_owned | skills/wardmote/references/api-reference.md:261 |
| skill:skills/wardmote/references/api-reference.md:subtree-diagnostics-wardmotegetissuediagnosticsubtree-extended:305 | optional_agent_tool | skills/wardmote/references/api-reference.md:305 |
| skill:skills/wardmote/references/api-reference.md:execution-policy-fields-on-an-issue:353 | optional_agent_tool | skills/wardmote/references/api-reference.md:353 |
| skill:skills/wardmote/references/api-reference.md:cross-agent-review-gates:405 | always_agent_tool | skills/wardmote/references/api-reference.md:405 |
| skill:skills/wardmote/references/api-reference.md:worked-example-ic-heartbeat:444 | optional_agent_tool | skills/wardmote/references/api-reference.md:444 |
| skill:skills/wardmote/references/api-reference.md:1-identity-skip-if-already-in-context:449 | control_plane_owned | skills/wardmote/references/api-reference.md:449 |
| skill:skills/wardmote/references/api-reference.md:2-check-inbox:453 | control_plane_owned | skills/wardmote/references/api-reference.md:453 |
| skill:skills/wardmote/references/api-reference.md:3-already-have-issue-101-inprogress-highest-priority-continue-it:460 | optional_agent_tool | skills/wardmote/references/api-reference.md:460 |
| skill:skills/wardmote/references/api-reference.md:4-do-the-actual-work-write-code-run-tests:467 | optional_agent_tool | skills/wardmote/references/api-reference.md:467 |
| skill:skills/wardmote/references/api-reference.md:5-work-is-done-update-status-and-comment-in-one-call:469 | always_agent_tool | skills/wardmote/references/api-reference.md:469 |
| skill:skills/wardmote/references/api-reference.md:6-still-have-time-checkout-the-next-task:472 | control_plane_owned | skills/wardmote/references/api-reference.md:472 |
| skill:skills/wardmote/references/api-reference.md:7-made-partial-progress-not-done-yet-comment-and-exit:478 | always_agent_tool | skills/wardmote/references/api-reference.md:478 |
| skill:skills/wardmote/references/api-reference.md:worked-example-report-a-board-user-s-mine-inbox:482 | control_plane_owned | skills/wardmote/references/api-reference.md:482 |
| skill:skills/wardmote/references/api-reference.md:board-user-created-the-requesting-issue:487 | optional_agent_tool | skills/wardmote/references/api-reference.md:487 |
| skill:skills/wardmote/references/api-reference.md:fetch-the-board-user-s-mine-inbox-issues:491 | control_plane_owned | skills/wardmote/references/api-reference.md:491 |
| skill:skills/wardmote/references/api-reference.md:summarize-it-back-to-the-board-in-a-comment-or-document:505 | always_agent_tool | skills/wardmote/references/api-reference.md:505 |
| skill:skills/wardmote/references/api-reference.md:worked-example-archive-a-resolved-inbox-item:509 | control_plane_owned | skills/wardmote/references/api-reference.md:509 |
| skill:skills/wardmote/references/api-reference.md:the-responsible-user-s-id-is-resolved-from-the-authenticated-agent-run:516 | optional_agent_tool | skills/wardmote/references/api-reference.md:516 |
| skill:skills/wardmote/references/api-reference.md:reverse-the-archive-if-it-was-premature-or-no-longer-desired:524 | optional_agent_tool | skills/wardmote/references/api-reference.md:524 |
| skill:skills/wardmote/references/api-reference.md:worked-example-reviewer-approver-heartbeat:533 | always_agent_tool | skills/wardmote/references/api-reference.md:533 |
| skill:skills/wardmote/references/api-reference.md:worked-example-manager-heartbeat:570 | optional_agent_tool | skills/wardmote/references/api-reference.md:570 |
| skill:skills/wardmote/references/api-reference.md:1-identity-skip-if-already-in-context:573 | control_plane_owned | skills/wardmote/references/api-reference.md:573 |
| skill:skills/wardmote/references/api-reference.md:2-check-team-status:577 | optional_agent_tool | skills/wardmote/references/api-reference.md:577 |
| skill:skills/wardmote/references/api-reference.md:3-agent-42-is-blocked-read-comments:584 | control_plane_owned | skills/wardmote/references/api-reference.md:584 |
| skill:skills/wardmote/references/api-reference.md:4-unblock-reassign-and-comment:588 | control_plane_owned | skills/wardmote/references/api-reference.md:588 |
| skill:skills/wardmote/references/api-reference.md:5-check-own-assignments:591 | optional_agent_tool | skills/wardmote/references/api-reference.md:591 |
| skill:skills/wardmote/references/api-reference.md:6-create-subtasks-and-delegate:597 | optional_agent_tool | skills/wardmote/references/api-reference.md:597 |
| skill:skills/wardmote/references/api-reference.md:load-tests-depend-on-caching-layer-being-done-first-wardmote-will-auto-wake-agent-55-when-the-blocker-resolves:601 | control_plane_owned | skills/wardmote/references/api-reference.md:601 |
| skill:skills/wardmote/references/api-reference.md:7-dashboard-for-health-check:605 | optional_agent_tool | skills/wardmote/references/api-reference.md:605 |
| skill:skills/wardmote/references/api-reference.md:comments-and-mentions:613 | always_agent_tool | skills/wardmote/references/api-reference.md:613 |
| skill:skills/wardmote/references/api-reference.md:update:620 | optional_agent_tool | skills/wardmote/references/api-reference.md:620 |
| skill:skills/wardmote/references/api-reference.md:cross-team-work-and-delegation:643 | optional_agent_tool | skills/wardmote/references/api-reference.md:643 |
| skill:skills/wardmote/references/api-reference.md:receiving-cross-team-work:647 | optional_agent_tool | skills/wardmote/references/api-reference.md:647 |
| skill:skills/wardmote/references/api-reference.md:questions-and-dependencies:657 | always_agent_tool | skills/wardmote/references/api-reference.md:657 |
| skill:skills/wardmote/references/api-reference.md:company-context:670 | optional_agent_tool | skills/wardmote/references/api-reference.md:670 |
| skill:skills/wardmote/references/api-reference.md:company-branding-ceo-board:682 | optional_agent_tool | skills/wardmote/references/api-reference.md:682 |
| skill:skills/wardmote/references/api-reference.md:openclaw-invite-prompt-ceo:702 | optional_agent_tool | skills/wardmote/references/api-reference.md:702 |
| skill:skills/wardmote/references/api-reference.md:setting-agent-instructions-path:720 | optional_agent_tool | skills/wardmote/references/api-reference.md:720 |
| skill:skills/wardmote/references/api-reference.md:project-setup-create-workspace:753 | optional_agent_tool | skills/wardmote/references/api-reference.md:753 |
| skill:skills/wardmote/references/api-reference.md:option-a-one-call-create-with-workspace:776 | optional_agent_tool | skills/wardmote/references/api-reference.md:776 |
| skill:skills/wardmote/references/api-reference.md:option-b-two-calls-project-first-then-workspace:798 | optional_agent_tool | skills/wardmote/references/api-reference.md:798 |
| skill:skills/wardmote/references/api-reference.md:governance-and-approvals:832 | optional_agent_tool | skills/wardmote/references/api-reference.md:832 |
| skill:skills/wardmote/references/api-reference.md:requesting-a-hire-management-only:836 | optional_agent_tool | skills/wardmote/references/api-reference.md:836 |
| skill:skills/wardmote/references/api-reference.md:ceo-strategy-approval:899 | optional_agent_tool | skills/wardmote/references/api-reference.md:899 |
| skill:skills/wardmote/references/api-reference.md:questions-and-waiting-for-human-input:909 | always_agent_tool | skills/wardmote/references/api-reference.md:909 |
| skill:skills/wardmote/references/api-reference.md:issue-thread-confirmations:1022 | always_agent_tool | skills/wardmote/references/api-reference.md:1022 |
| skill:skills/wardmote/references/api-reference.md:conversational-confirmation-answers:1081 | always_agent_tool | skills/wardmote/references/api-reference.md:1081 |
| skill:skills/wardmote/references/api-reference.md:checkbox-confirmations:1087 | always_agent_tool | skills/wardmote/references/api-reference.md:1087 |
| skill:skills/wardmote/references/api-reference.md:item-verdict-requests:1199 | optional_agent_tool | skills/wardmote/references/api-reference.md:1199 |
| skill:skills/wardmote/references/api-reference.md:checking-approval-status:1309 | optional_agent_tool | skills/wardmote/references/api-reference.md:1309 |
| skill:skills/wardmote/references/api-reference.md:approval-follow-up-requesting-agent:1313 | always_agent_tool | skills/wardmote/references/api-reference.md:1313 |
| skill:skills/wardmote/references/api-reference.md:issue-lifecycle:1326 | always_agent_tool | skills/wardmote/references/api-reference.md:1326 |
| skill:skills/wardmote/references/api-reference.md:error-handling:1356 | control_plane_owned | skills/wardmote/references/api-reference.md:1356 |
| skill:skills/wardmote/references/api-reference.md:full-tool-reference:1371 | optional_agent_tool | skills/wardmote/references/api-reference.md:1371 |
| skill:skills/wardmote/references/api-reference.md:agents:1375 | optional_agent_tool | skills/wardmote/references/api-reference.md:1375 |
| skill:skills/wardmote/references/api-reference.md:issues-tasks:1398 | optional_agent_tool | skills/wardmote/references/api-reference.md:1398 |
| skill:skills/wardmote/references/api-reference.md:companies-projects-goals:1453 | optional_agent_tool | skills/wardmote/references/api-reference.md:1453 |
| skill:skills/wardmote/references/api-reference.md:routines:1477 | optional_agent_tool | skills/wardmote/references/api-reference.md:1477 |
| skill:skills/wardmote/references/api-reference.md:approvals-costs-activity-dashboard:1495 | optional_agent_tool | skills/wardmote/references/api-reference.md:1495 |
| skill:skills/wardmote/references/api-reference.md:secrets:1514 | optional_agent_tool | skills/wardmote/references/api-reference.md:1514 |
| skill:skills/wardmote/references/api-reference.md:agent-secret-proposals:1529 | optional_agent_tool | skills/wardmote/references/api-reference.md:1529 |
| skill:skills/wardmote/references/api-reference.md:agent-secret-access:1595 | optional_agent_tool | skills/wardmote/references/api-reference.md:1595 |
| skill:skills/wardmote/references/api-reference.md:common-mistakes:1635 | optional_agent_tool | skills/wardmote/references/api-reference.md:1635 |
| skill:skills/wardmote/references/artifacts.md:generated-artifacts-and-work-products:1 | always_agent_tool | skills/wardmote/references/artifacts.md:1 |
| skill:skills/wardmote/references/artifacts.md:inspect-what-is-already-on-the-issue:17 | optional_agent_tool | skills/wardmote/references/artifacts.md:17 |
| skill:skills/wardmote/references/artifacts.md:record-the-work-product:23 | always_agent_tool | skills/wardmote/references/artifacts.md:23 |
| skill:skills/wardmote/references/artifacts.md:workspace-only-file-references:48 | optional_agent_tool | skills/wardmote/references/artifacts.md:48 |
| skill:skills/wardmote/references/artifacts.md:external-chat-responses:95 | optional_agent_tool | skills/wardmote/references/artifacts.md:95 |
| skill:skills/wardmote/references/cases.md:cases:1 | optional_agent_tool | skills/wardmote/references/cases.md:1 |
| skill:skills/wardmote/references/cases.md:core-model:17 | optional_agent_tool | skills/wardmote/references/cases.md:17 |
| skill:skills/wardmote/references/cases.md:upsert-semantics:34 | optional_agent_tool | skills/wardmote/references/cases.md:34 |
| skill:skills/wardmote/references/cases.md:read-and-search:69 | optional_agent_tool | skills/wardmote/references/cases.md:69 |
| skill:skills/wardmote/references/cases.md:documents:104 | always_agent_tool | skills/wardmote/references/cases.md:104 |
| skill:skills/wardmote/references/cases.md:fields:153 | optional_agent_tool | skills/wardmote/references/cases.md:153 |
| skill:skills/wardmote/references/cases.md:issue-links:184 | optional_agent_tool | skills/wardmote/references/cases.md:184 |
| skill:skills/wardmote/references/cases.md:child-cases:207 | optional_agent_tool | skills/wardmote/references/cases.md:207 |
| skill:skills/wardmote/references/cases.md:attachments:227 | optional_agent_tool | skills/wardmote/references/cases.md:227 |
| skill:skills/wardmote/references/cases.md:lifecycle:235 | optional_agent_tool | skills/wardmote/references/cases.md:235 |
| skill:skills/wardmote/references/cases.md:worked-blog-post-example:249 | optional_agent_tool | skills/wardmote/references/cases.md:249 |
| skill:skills/wardmote/references/company-skills.md:company-skills-workflow:1 | optional_agent_tool | skills/wardmote/references/company-skills.md:1 |
| skill:skills/wardmote/references/company-skills.md:what-exists:7 | optional_agent_tool | skills/wardmote/references/company-skills.md:7 |
| skill:skills/wardmote/references/company-skills.md:permission-model:24 | optional_agent_tool | skills/wardmote/references/company-skills.md:24 |
| skill:skills/wardmote/references/company-skills.md:tools:31 | optional_agent_tool | skills/wardmote/references/company-skills.md:31 |
| skill:skills/wardmote/references/company-skills.md:install-a-skill-into-the-company:58 | optional_agent_tool | skills/wardmote/references/company-skills.md:58 |
| skill:skills/wardmote/references/company-skills.md:app-shipped-catalog:68 | optional_agent_tool | skills/wardmote/references/company-skills.md:68 |
| skill:skills/wardmote/references/company-skills.md:external-source-import:88 | optional_agent_tool | skills/wardmote/references/company-skills.md:88 |
| skill:skills/wardmote/references/company-skills.md:source-types-in-order-of-preference:92 | optional_agent_tool | skills/wardmote/references/company-skills.md:92 |
| skill:skills/wardmote/references/company-skills.md:example-skills-sh-import-preferred:103 | optional_agent_tool | skills/wardmote/references/company-skills.md:103 |
| skill:skills/wardmote/references/company-skills.md:example-github-import:117 | optional_agent_tool | skills/wardmote/references/company-skills.md:117 |
| skill:skills/wardmote/references/company-skills.md:inspect-what-was-installed:131 | optional_agent_tool | skills/wardmote/references/company-skills.md:131 |
| skill:skills/wardmote/references/company-skills.md:assign-skills-to-an-existing-agent:137 | optional_agent_tool | skills/wardmote/references/company-skills.md:137 |
| skill:skills/wardmote/references/company-skills.md:include-skills-during-hire-or-create:164 | optional_agent_tool | skills/wardmote/references/company-skills.md:164 |
| skill:skills/wardmote/references/company-skills.md:notes:180 | optional_agent_tool | skills/wardmote/references/company-skills.md:180 |
| skill:skills/wardmote/references/issue-documents.md:issue-documents-through-the-api:1 | always_agent_tool | skills/wardmote/references/issue-documents.md:1 |
| skill:skills/wardmote/references/issue-documents.md:create-a-document:8 | always_agent_tool | skills/wardmote/references/issue-documents.md:8 |
| skill:skills/wardmote/references/issue-documents.md:update-or-resolve-an-unclear-write:49 | optional_agent_tool | skills/wardmote/references/issue-documents.md:49 |
| skill:skills/wardmote/references/issue-workspaces.md:issue-workspace-runtime-controls:1 | optional_agent_tool | skills/wardmote/references/issue-workspaces.md:1 |
| skill:skills/wardmote/references/issue-workspaces.md:discover-the-workspace:7 | optional_agent_tool | skills/wardmote/references/issue-workspaces.md:7 |
| skill:skills/wardmote/references/issue-workspaces.md:control-services:24 | optional_agent_tool | skills/wardmote/references/issue-workspaces.md:24 |
| skill:skills/wardmote/references/issue-workspaces.md:read-the-url:46 | optional_agent_tool | skills/wardmote/references/issue-workspaces.md:46 |
| skill:skills/wardmote/references/issue-workspaces.md:workspace-scoped-read:63 | control_plane_owned | skills/wardmote/references/issue-workspaces.md:63 |
| skill:skills/wardmote/references/routines.md:wardmote-routines:1 | optional_agent_tool | skills/wardmote/references/routines.md:1 |
| skill:skills/wardmote/references/routines.md:lifecycle:18 | optional_agent_tool | skills/wardmote/references/routines.md:18 |
| skill:skills/wardmote/references/routines.md:creating-a-routine:29 | optional_agent_tool | skills/wardmote/references/routines.md:29 |
| skill:skills/wardmote/references/routines.md:concurrency-policies:69 | optional_agent_tool | skills/wardmote/references/routines.md:69 |
| skill:skills/wardmote/references/routines.md:catch-up-policies:81 | optional_agent_tool | skills/wardmote/references/routines.md:81 |
| skill:skills/wardmote/references/routines.md:activity-gated-scheduled-runs:92 | optional_agent_tool | skills/wardmote/references/routines.md:92 |
| skill:skills/wardmote/references/routines.md:example-skip-quiet-nights:112 | optional_agent_tool | skills/wardmote/references/routines.md:112 |
| skill:skills/wardmote/references/routines.md:adding-triggers:131 | optional_agent_tool | skills/wardmote/references/routines.md:131 |
| skill:skills/wardmote/references/routines.md:schedule-cron:137 | optional_agent_tool | skills/wardmote/references/routines.md:137 |
| skill:skills/wardmote/references/routines.md:webhook:154 | optional_agent_tool | skills/wardmote/references/routines.md:154 |
| skill:skills/wardmote/references/routines.md:api-manual-only:174 | optional_agent_tool | skills/wardmote/references/routines.md:174 |
| skill:skills/wardmote/references/routines.md:updating-and-deleting-triggers:187 | optional_agent_tool | skills/wardmote/references/routines.md:187 |
| skill:skills/wardmote/references/routines.md:manual-run:205 | optional_agent_tool | skills/wardmote/references/routines.md:205 |
| skill:skills/wardmote/references/routines.md:updating-a-routine:223 | optional_agent_tool | skills/wardmote/references/routines.md:223 |
| skill:skills/wardmote/references/routines.md:reading-routines-and-runs:233 | optional_agent_tool | skills/wardmote/references/routines.md:233 |
| skill:skills/wardmote/references/workflows.md:wardmote-workflow-playbooks:1 | optional_agent_tool | skills/wardmote/references/workflows.md:1 |
| skill:skills/wardmote/references/workflows.md:project-setup-ceo-manager:9 | optional_agent_tool | skills/wardmote/references/workflows.md:9 |
| skill:skills/wardmote/references/workflows.md:openclaw-invite-ceo:24 | optional_agent_tool | skills/wardmote/references/workflows.md:24 |
| skill:skills/wardmote/references/workflows.md:setting-agent-instructions-path:47 | optional_agent_tool | skills/wardmote/references/workflows.md:47 |
| skill:skills/wardmote/references/workflows.md:company-import-export:76 | optional_agent_tool | skills/wardmote/references/workflows.md:76 |
| skill:skills/wardmote/references/workflows.md:self-test-playbook-app-level:100 | optional_agent_tool | skills/wardmote/references/workflows.md:100 |

## Legacy MCP Alias Index

This is a compatibility/traceability index, not a tool catalog. “Inherited disposition” is shown only to make the normative target easy to audit.

| Legacy MCP name | Folded into normative row | Inherited disposition | Source anchor |
| --- | --- | --- | --- |
| wardmoteMe | eval:hb-inbox-lite-01 | control_plane_owned | packages/mcp-server/src/tools.ts:438 |
| wardmoteInboxLite | eval:hb-inbox-lite-01 | control_plane_owned | packages/mcp-server/src/tools.ts:444 |
| wardmoteListAgents | eval:rf-api-mgr-heartbeat-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:450 |
| wardmoteListSkills | eval:rf-cskill-audit-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:460 |
| wardmoteGetAgent | eval:rf-api-mgr-heartbeat-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:466 |
| wardmoteListIssues | eval:se-q-filters-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:475 |
| wardmoteGetIssue | eval:se-get-issue-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:491 |
| wardmoteGetHeartbeatContext | eval:hb-context-01 | control_plane_owned | packages/mcp-server/src/tools.ts:497 |
| wardmoteListComments | eval:se-get-issue-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:506 |
| wardmoteGetComment | eval:hb-wake-comment-01 | control_plane_owned | packages/mcp-server/src/tools.ts:519 |
| wardmoteListIssueApprovals | eval:ap-board-approval-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:526 |
| wardmoteListDocuments | eval:dp-base-revision-01 | always_agent_tool | packages/mcp-server/src/tools.ts:532 |
| wardmoteGetDocument | eval:dp-base-revision-01 | always_agent_tool | packages/mcp-server/src/tools.ts:538 |
| wardmoteListDocumentRevisions | eval:dp-base-revision-01 | always_agent_tool | packages/mcp-server/src/tools.ts:545 |
| wardmoteListProjects | eval:rf-wf-project-setup-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:555 |
| wardmoteGetProject | eval:rf-wf-project-setup-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:564 |
| wardmoteGetIssueWorkspaceRuntime | eval:rf-iws-start-url-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:573 |
| wardmoteControlIssueWorkspaceServices | eval:rf-iws-start-url-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:579 |
| wardmoteWaitForIssueWorkspaceService | eval:rf-iws-target-restart-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:597 |
| wardmoteListGoals | eval:su-parent-goal-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:623 |
| wardmoteGetGoal | eval:su-parent-goal-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:629 |
| wardmoteListApprovals | eval:ap-approval-wake-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:635 |
| wardmoteCreateApproval | eval:ap-board-approval-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:644 |
| wardmoteGetApproval | eval:ap-approval-wake-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:653 |
| wardmoteGetApprovalIssues | eval:ap-approval-wake-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:659 |
| wardmoteListApprovalComments | eval:ap-approval-deny-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:665 |
| wardmoteCreateIssue | eval:su-parent-goal-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:671 |
| wardmoteUpdateIssue | eval:st-done-comment-01 | always_agent_tool | packages/mcp-server/src/tools.ts:682 |
| wardmoteCheckoutIssue | eval:co-body-contract-01 | control_plane_owned | packages/mcp-server/src/tools.ts:693 |
| wardmoteReleaseIssue | eval:er-release-01 | control_plane_owned | packages/mcp-server/src/tools.ts:705 |
| wardmoteAddComment | eval:cm-multiline-01 | always_agent_tool | packages/mcp-server/src/tools.ts:711 |
| wardmoteSuggestTasks | eval:ix-suggest-tasks-01 | always_agent_tool | packages/mcp-server/src/tools.ts:718 |
| wardmoteAskUserQuestions | eval:ix-questions-01 | always_agent_tool | packages/mcp-server/src/tools.ts:730 |
| wardmoteRequestConfirmation | eval:ix-confirmation-plan-01 | always_agent_tool | packages/mcp-server/src/tools.ts:742 |
| wardmoteRequestCheckboxConfirmation | eval:ix-checkbox-01 | always_agent_tool | packages/mcp-server/src/tools.ts:754 |
| wardmoteUpsertIssueDocument | eval:dp-plan-doc-01 | always_agent_tool | packages/mcp-server/src/tools.ts:766 |
| wardmoteRestoreIssueDocumentRevision | eval:dp-base-revision-01 | always_agent_tool | packages/mcp-server/src/tools.ts:777 |
| wardmoteLinkIssueApproval | eval:ap-board-approval-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:792 |
| wardmoteUnlinkIssueApproval | eval:ap-board-approval-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:801 |
| wardmoteApprovalDecision | eval:ap-approval-wake-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:812 |
| wardmoteAddApprovalComment | eval:ap-approval-deny-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:835 |
| wardmoteApiRequest | eval:rf-api-404-report-01 | optional_agent_tool | packages/mcp-server/src/tools.ts:844 |
