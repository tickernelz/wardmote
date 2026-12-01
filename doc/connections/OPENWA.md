# OpenWA WhatsApp

**Status: experimental. Live qualification is pending; see the
[verification record](OPENWA-VERIFICATION.md).**

This channel binds one Wardmote agent to one WhatsApp number served by a
self-hosted [rmyndharis/OpenWA](https://github.com/rmyndharis/OpenWA) gateway.
The provider id is `openwa` and the catalog label is **OpenWA**. The agent answers
people in DMs and groups, reports to the number's owners, asks the owners before
it acts for anyone else, and leaves an audit trail per endpoint. The connection
is a chat channel, not an MCP tool connection. Wardmote calls the gateway's
REST API and listens on its Socket.IO `/events` namespace; the gateway's own
`/mcp` endpoint is not used.

Implementation contract: [spec](../plans/2026-10-03-openwa-connector.md) and
[plan](../plans/2026-10-03-openwa-connector-plan.md).

## Risk: an unofficial WhatsApp engine

OpenWA drives a normal WhatsApp account through an unofficial engine
(`whatsapp-web.js` is the active engine; Baileys is installed but idle). It is
not the WhatsApp Business Platform. WhatsApp can restrict or ban a number that
sends too much, too fast, or to people who did not expect it.

- Keep the gateway's send pacing on (`SEND_PACING_ENABLED=true`). Wardmote
  cannot read that flag through the API, so setup asks the operator to attest
  it, and the health card shows **Observed** once the gateway first answers a
  send with `429 SEND_PACING_LIMITED`.
- The server never composes WhatsApp text, never auto-replies and never
  auto-approves. Every message is the agent's own decision; bulk and cross-chat
  sends need owner approval (`cross_chat_send`).
- A `session.restriction` event puts the endpoint in Attention (see
  [Health card](#health-card)).
- Wardmote is tested against OpenWA `0.33.0`
  (`OPENWA_GATEWAY_VERSION`, `packages/shared/src/openwa-operations.ts:3`). Another
  version shows a warning in setup and on the health card.

## Gateway prerequisites

Do these on the gateway host before connecting (spec §16). Wardmote never
changes the gateway.

1. Run rmyndharis/OpenWA `0.33.0` with a connected WhatsApp session whose
   status is `ready`.
2. In the gateway environment set `SEND_PACING_ENABLED=true` and
   `RESOLVE_LID_TO_PHONE=true`. The second lets group senders that appear as
   `@lid` resolve to phone numbers; unresolved LIDs are treated as outside the
   allowlist and never as owners.
3. Create an **operator** key (OpenWA dashboard **API Keys**, or Settings →
   **OpenWA API keys** once an admin key is connected, see
   [Gateway management](#gateway-management-from-wardmote)) whose
   `allowedSessions` contains only this agent's session. Leave `allowedChats`
   empty: a chat-restricted key disables live Socket.IO events and setup rejects
   it. `allowedIps` may be used. Leave `deniedPermissions` free of
   `messages:send`, `messages:read`, `chats:read`, `events:read` and
   `sessions:read` (OpenWA 0.33.0 blocklist): setup rejects such a key with 422
   `openwa_key_capability_denied`, and blocking `contacts:read` or `groups:read`
   only adds a warning because group and contact lookups then fail.
4. Optional: an unscoped **admin** key, only if you plan to enable gateway admin
   tools. Setup accepts it, and it is used only when **Gateway admin tools** is
   not `off`.
5. Use a session that no other bot, webhook consumer or script sends from.
   Messages other clients send as the session look like the owner typing on the
   phone.

Both keys are write-only and vaulted. Agents never receive either key.

## Setup

1. Enable the experimental **Chat connectors** setting
   (`enableChatConnectors`). Open **Apps → OpenWA**, or the agent's **Channels**
   panel, and choose the agent. The agent's adapter must authenticate runs with
   signed run tokens (`supportsLocalAgentJwt`); otherwise setup fails with 422
   `openwa_agent_adapter_unsupported` (see [Adapter support](#adapter-support)).
2. **Connect OpenWA**: enter **Gateway URL** (origin only, for example
   `http://localhost:2785`, without `/api`) and **Operator API key**. Under
   **Advanced**, optionally enter **Admin API key (optional)**. Select **Inspect
   gateway** (`POST /api/chat-endpoints/:endpointId/openwa/inspect`). Inspection
   is read-only and returns no secrets: gateway version (or "Unknown (assuming
   0.33.0)"), engine, key role, admin key role, warnings, and the sessions the key
   can see with masked numbers (`+62xxx...1234`) and push names. A key that sees
   more than one session gets the warning that it is not session-scoped.
3. Under **WhatsApp session**, select a `ready` session. A session or number
   already used by another non-archived endpoint in this instance is shown as
   unavailable ("This session or WhatsApp number already belongs to another
   channel").
4. **Whose number is this?** chooses the number mode, which cannot be changed
   later without reconnecting:
   - **A number dedicated to** the agent (`agent_number`, default): people message
     this number to reach the agent. DMs, mentions and replies start work.
   - **An owner's personal number** (`owner_number`): the agent replies as the
     owner. Only chats enabled in Settings can trigger it, its messages carry a
     visible prefix, and Wardmote can read every chat the session sees.
5. **Before connecting, confirm** both attestations: send pacing is on in the
   gateway, and Wardmote is the only app sending as this session. Both are
   required (`attestations.pacing`, `attestations.soleClient`). Select **Connect
   session** (`POST /api/chat-endpoints/:endpointId/setup` with action
   `configure`).
6. **Owners**: in Settings, **Add owner number** (E.164, for example
   `+6281234567890`). Wardmote returns a **Private identity-link URL**
   (valid 30 minutes by default, `expiresInSeconds` 300 to 86400). Send it only to
   that owner; they open it while signed in to Wardmote to link the number to
   their account (`POST /api/chat-endpoints/:endpointId/openwa/owners`).
7. **Owner test DM**: send a WhatsApp message from an owner's phone to the
   connected number. Only an owner's message completes the test. Setup completes
   after the agent's actual reply is delivered.

Setup errors: credential and scope problems 422, gateway throttling 429,
gateway unreachable 503 ("do not replace the API key or other credentials
because of this error"), malformed upstream 502. A failed reconnect keeps the
previous credential binding. **Reconnect** verifies the same gateway session and
API key, then recovers missed messages; leave the key blank to reuse the saved
keys. A channel that already finished setup and reconnects from `active` or from
`attention` (for example after the WhatsApp session dropped) with the same session
and operator key returns to `active`; a new operator key sends it back to the owner
test. While a channel is `verifying`, messages from non-owners are dropped and each
one writes a `trigger_filtered` audit entry; the connection header shows **Finish
setup**. Reconnecting to a different gateway or session returns 409
`chat_bot_identity_changed` and needs a new channel. **Disconnect** archives the
channel and removes its saved API keys; the gateway session, its WhatsApp login
and its chat history remain on the gateway.

## Policy

Settings are stored in the endpoint policy (`openwaEndpointPolicySchema`,
`packages/shared/src/validators/chat-channels.ts:324`) and changed with
`PATCH /api/chat-endpoints/:endpointId/openwa/policy`. Each change bumps
`policy_revision`, applies to the next event, and is logged as
`openwa.config_changed`. A concurrent change returns 409
`openwa_policy_conflict`.

### Owners

An owner is a WhatsApp number in the endpoint's owner list whose identity link is
`linked` and whose Wardmote membership is active and not `viewer`. Owner status
is re-derived per message and per run. Owners can start full-access runs and
approve requests. Removing an owner, or revoking their identity link, revokes
the live grants that owner approved. Routes: `GET`/`POST`
`/api/chat-endpoints/:endpointId/openwa/owners`,
`DELETE /api/chat-endpoints/:endpointId/openwa/owners/:ownerId`.

### Sender policy

**Who can trigger the agent** (`senderPolicyMode`):

| Value | Label | Meaning |
| --- | --- | --- |
| `all` | Everyone | Every sender except the denylist |
| `allowlist` (default) | Owners and the allowlist | Owners and allowlisted numbers |
| `denylist` | Everyone except the denylist | Every sender except the denylist |

Owners are always allowed. Denylisted numbers are dropped everywhere, including
groups, and audited as `trigger_filtered`. A DM from outside the allowlist is
dropped and audited. In an active group, a sender outside the allowlist still
reaches the agent with role `outside_allowlist`. With **Answer group members who
address the agent** on (`groupMemberReplies`, default `true`), when that message
mentioned the agent or replied to one of its messages, the agent may answer in the
group without a grant. A reply sent with
`openwa_send` that quotes one of those addressed messages is checked against
that message only, so an older unaddressed message still pending in the chat
does not block it. While the run itself is an `owner_absent` wake,
`openwa_send` may also answer their other messages without a grant, so its
holding reply goes out; that run's final output is still not published to them
without a grant (suppressed as `outside_allowlist`), so internal summaries
never reach the group. Later runs (for example `approval_resolved`) get no such
exemption.
Otherwise, and always when the setting is off, replying to them in that chat
needs a `reply_outside_allowlist` grant. Changing it records `openwa.config_changed`. Lists hold E.164 numbers with an optional
label: `GET`/`POST` `/api/chat-endpoints/:endpointId/openwa/sender-rules` (body
`list` `allow`|`deny`, `e164`, `label`),
`DELETE /api/chat-endpoints/:endpointId/openwa/sender-rules/:ruleId`.

**Spam guard.** Before a non-owner trigger is admitted, the server checks the
sender's recent triggers in that chat (in memory, per endpoint, chat and sender;
reset on restart). A plain-text message whose normalized text (case, spacing and
Unicode form ignored) equals the sender's previous admitted trigger within 60 s is
not admitted: it is audited as `trigger_filtered` with reason `duplicate` and the
earlier trigger's `repeatCount` goes up, so the wake shows the message once with
`repeatCount`. A sender gets at most 5 admitted triggers per rolling 60 s in one
chat; further messages are audited as `trigger_filtered` with reason
`rate_limited` (`limit`, `windowSeconds`). Owners are exempt from both.

### Chats

Each chat has an **Activation** (`activation`): `auto` (Automatic, default),
`on`, `off`.

- `agent_number`: DMs on `auto` are active. Groups on `auto` are active while at
  least one owner is a member, re-evaluated on join/leave and on reconnect. When
  the number is added to a group that evaluates inactive, the agent is woken with
  `group_added`.
- `owner_number`: `auto` is inactive for every chat except the owner's self-chat,
  which is always on for phone-typed owner commands. Only chats set to `on` can
  trigger the agent.
- Owner replies to approval bubbles are detected in every chat, whatever its
  activation.

Per-chat settings override the endpoint defaults: **Activation**, **Replies to
non-owners**, **Trigger overrides** (Default/On/Off per rule), **Prefix
override**, **Chat keywords**, **Absence timer (seconds)** (blank uses the
endpoint default) and **Note for the agent** (up to 4000 characters; the agent reads it whole). **Add a
chat from WhatsApp** lists the gateway's chats. Routes:
`GET`/`PUT` `/api/chat-endpoints/:endpointId/openwa/chats` (body `chatId` ending in
`@c.us`, `@g.us` or `@lid`, optional `label`, `settings`),
`GET /api/chat-endpoints/:endpointId/openwa/gateway-chats` (`limit` 1 to 500, default
100; `offset`).

### Report to owner via

Each chat has **Report to owner via** (`settings.ownerReportChatKey`):
**Direct chat (default)** (unset or `null`) or a group picked from the chats
list, normally a private group that holds only an owner and the agent number
(for example `[BOT] DCM Wardmote`). It keeps each project's owner traffic in
its own group instead of the owner's direct chat.

- Everything owed to the owner that starts in that chat goes to the chosen
  group: approval bubbles from `openwa_request_approval` (owner_absent
  questions included) and their reminders, any `openwa_send` the agent
  addresses to an owner's number (reports, escalations, failure notices), and
  the `task_completion` report of tasks handed off by an owner-triggered run of
  that chat (the owner asked for the work there, so the report is owed to the
  owner rather than the chat; tasks requested by members still report in the
  chat). Replies meant for the chat itself are unchanged. The agent does not
  choose the destination; the run guidance names the group and the tools route
  there.
- Owners answer in the group exactly as in a direct chat: a reply quoting the
  bubble starts the `approval_reply` run, and an owner's unquoted message that
  opens with a decision word (ok, ya, jangan, …) answers the newest request
  still pending in that group. The approved action then runs in the origin
  chat.
- Saving refuses a destination that is not a group of this endpoint, that is
  the chat itself, where no owner is a member (`ownerPresent`), or where the
  agent number is no longer active (422 `openwa_owner_report_chat_invalid`).
  The **Report to owner via** select lists only eligible groups by name, and
  the chat row shows `owner reports to <group>`.
- If the group becomes unusable later (the number left it, no owner remains),
  sends fall back to the default delivery (the owner's direct chat, or the
  origin chat for a completion report) and the audit log gets an
  `owner_report_fallback` entry with the destination and reason.
- From WhatsApp, an owner can ask for it ("laporan grup ini ke [BOT] DCM");
  the owner run calls `openwa_endpoint_config` with
  `{chat: "<project group>@g.us", chatSettings: {ownerReportChat: "<bot group>@g.us"}}`
  (`null` returns to the direct chat).

### Owner-only groups

A group whose live members are only current owners and the agent number, with
at least one owner present, counts as the owner's own chat. Each chat has
**Owner-only group access** (`settings.ownerGroupAccess`): **Automatic
(default)** (unset or `auto`) or **Off**.

- The server reads the members from the gateway (`getGroup`) when a run of
  that group starts and again before every gated action of a run that relies
  on it. Members that cannot be read, a read slower than 4 seconds, any other
  member, or **Off** keep the normal group rules (fail closed). One request
  reads the members once and reuses that answer only until its response
  closes; later requests and work that outlives the response, such as a run
  started from it, read them again.
- Runs without an owner message (monitor, `task_completion`,
  `approval_resolved`) get profile `full` with `ownerOrigin: owner_group`, so
  no `reply` or `reply_outside_allowlist` approval is needed.
- Approval bubbles, `openwa_send` to an owner's number, and Decisions cards
  that start in the group stay in the group instead of the owner's direct chat.
  **Report to owner via** still wins when it is set. Owners approve by quoting
  the bubble or in the Approvals tab.
- When anyone else joins, the status ends at the next check, in the middle of
  a run too. Every change of the status is an `owner_group_changed`
  audit entry (`ownerOnly`, `reason`: `owner_only`, `non_owner`, `unverified`
  or `disabled`).
- From WhatsApp, an owner run sets it with `openwa_endpoint_config`
  `{chatSettings: {ownerGroupAccess: "off"}}` (`"auto"` turns it back on).

### Trigger rules

A message that matches no rule is discarded in memory: nothing is written to
Wardmote and it stays readable on the gateway through tools. Defaults come
from the number mode (`openwaDefaultTriggerRules`,
`packages/shared/src/validators/chat-channels.ts:289`); a chat's override wins.

| Key | Settings label | `agent_number` | `owner_number` |
| --- | --- | --- | --- |
| `directMessage` | Direct messages | on | off |
| `agentMentioned` | Agent mentioned | on | off |
| `replyToAgent` | Replies to the agent | on | on |
| `commandPrefix` | Command prefix (`/ai`) | off | on |
| `selfChat` | Self-chat | off | on |
| `ownerMentionedAbsent` | Owner mentioned while away | on | on |
| `keywords` | Keywords | none | none |
| `allMessages` | All messages | off | off |

In a group that addresses members by LID, **Agent mentioned**, **Replies to the
agent** and owner mentions match the agent and owner LIDs. Wardmote resolves each
unknown LID a group message mentions or quotes with
`GET /api/sessions/{sessionId}/contacts/{contactId}/phone` and keeps the ones whose
phone is the agent number or an owner. The number check answers with the phone id
since OpenWA 0.26.0, so it cannot supply the LID.

The command prefix is 1 to 32 characters without whitespace and matches
case-insensitively. Keywords are comma-separated whole words, case-insensitive,
up to 50 of 1 to 100 characters. In `owner_number` mode the agent number's own
messages count only when typed on the phone. Control commands `/new`, `/close`
and `/status` are accepted from owners, and from allowed senders in DMs.

**Burst window (seconds)** (`triggers.burstWindowSeconds`, default 3, 0 to 10,
0 turns it off; endpoint only, a chat cannot override it): messages sent within
this many seconds of each other are answered together in one run; see
**Message bursts** under [In-flight messages and progress](#in-flight-messages-and-progress).
The agent can read and change it from an owner run with
`openwa_endpoint_config` (`burstWindowSeconds`).

### Dedicated group (reply to every message)

A dedicated group is a WhatsApp group that holds only an owner and the agent
number, used as a private desk where the agent handles every message without
being mentioned. It is a group with **Activation** `on` and the `allMessages`
trigger on: every message in it is a trigger, whatever the group's members.

- In **Chats**, a group row (configured, or listed by **Add a chat from
  WhatsApp**) has **Dedicated group: reply to every message**. One click saves
  `activation: "on"` and `triggers.allMessages: true` and keeps every other
  setting and trigger override of that chat.
- From WhatsApp, an owner can ask the agent for the same change; the owner run
  calls `openwa_endpoint_config` with
  `{chat: "<group>@g.us", chatSettings: {activation: "on", triggers: {allMessages: true}}}`.
  `triggers` replaces the chat's trigger overrides, so the agent includes the
  ones the chat already has.

Owner messages wake runs of class `owner`, which reply freely. Replies to
anyone else still follow the chat's **Replies to non-owners** (`replyPolicy`),
and a sender outside the allowlist still needs `reply_outside_allowlist` unless
the message mentions or quotes the agent (`groupMemberReplies` covers only
those).

### Absence timer

While **Owner mentioned while away** is on for the chat, a non-owner message
that matches no other trigger arms a timer when it mentions an owner, or replies
(quotes) a message an owner wrote, in an active group, or arrives in an active DM in `owner_number` mode. The timer
lasts **Absence timer (seconds)**
(`absenceSeconds`, default 120, 10 to 86400; per chat override). Owner activity in
that chat before it fires cancels it: an owner-authored text, media, sticker,
location, contact or poll (phone-typed in `owner_number` mode). Reactions, edits,
revokes, read receipts and activity in other chats do not cancel it. When it
fires, the agent is woken with `owner_absent` (class `other`) carrying every
attached message. Only a message that mentions an owner starts a timer, and
later mentions join it without moving the deadline, so ordinary chatter never
wakes the agent. That run asks the owners through an approval request in the `reply` category:
the owner gets a summary and the suggested reply, and chooses to have the agent
post it, to have their own wording posted, or to answer in the group themselves
(reject). The request adds `reply_outside_allowlist` by itself when a sender
needs it, so the approved run can post. The run also posts a short holding reply
in the group that mentions the owner; with `groupMemberReplies` on it needs no
grant, with it off the reply is refused until the owner approves. When the request is approved, the agent posts the agreed text to the
group; reminders follow the approval settings until the owner decides. A message that mentions both
the owner and the agent wakes the agent immediately and arms no timer. Timers
survive restarts.

### Reply policy

**Replies to non-owners** (`replyPolicy`, endpoint default with per-chat override)
applies to runs of class `other`:

| Value | Label |
| --- | --- |
| `allowed` (default) | Reply freely |
| `ask_owner` | Ask an owner first |
| `owner_absent_only` | Only while owners are away |

It is enforced on origin-chat sends (`reply_denied`) and on automatic
publication (suppressed and audited as `publication_suppressed`) until a
`reply` grant exists.

Automatic publication also needs a run that succeeded. When a run ends
`failed`, `timed_out`, `cancelled` or `interrupted` (for example the
adapter process died or the provider rejected a request), its final output is
the agent's internal narration, so it stays an issue comment and is audited as
`publication_suppressed` with reason `run_not_succeeded`. Triggers the run
had not answered with `openwa_send` stay pending for the next wake.

A `task_completion` run (see [Delegated task reports](#delegated-task-reports))
is exempt from the reply policy for its one report to the origin chat; its
final output is never published (reason `completion_report`).

### Other endpoint settings

| Setting | Key | Default | Bounds |
| --- | --- | --- | --- |
| Start a new conversation after idle (hours) | `rotateAfterIdleHours` | 24 | 1 to 720 |
| Progress reminder (seconds) | `progressNudgeSeconds` | 60 | 0 to 3600, 0 turns it off |
| Typing indicator | `typingIndicator` | on | |
| Owner number label: Show the label / Label text | `ownerNumberPrefix.enabled` / `.text` | on / `🤖 *Assistant:*` | 1 to 64 characters |
| Gateway admin tools | `gatewayAdminTools` | `off` | `off`, `read`, `full` |
| Custom instructions | `customInstructions` | empty | up to 16000 characters; `openwa_endpoint_config` returns it whole |
| Keep content for (days) | `auditContentRetentionDays` | 90 | 1 to 3650 |

Each chat keeps one conversation task until it has been idle for
`rotateAfterIdleHours`, or until someone sends `/new`. A wake on a conversation
task left `in_review`, `blocked`, `done` or `cancelled` first moves it back to
`in_progress`. When unresolved blockers refuse that, the wake still proceeds:
the task is parked as `blocked` (activity `issue.updated` with
`reopenRefused: unresolved_blockers`), or, if no status change is possible,
activity `issue.chat_reopen_refused` records it. The owner-number label is
added to the first part of each published message in `owner_number` mode. Custom
instructions are added to the agent's OpenWA guidance on every run, after the
built-in rules; they cannot override policy. Settings also shows capability
warnings for the agent's adapter (steering and read-only enforcement) and, in
`owner_number` mode, that conversation tasks contain the owner's own chats and
follow normal task visibility (`openwaCapabilityWarnings`,
`ui/src/pages/apps/chat/openwa-settings-model.ts:206`).

## Run classes and sender classes

Every run on an OpenWA conversation issue has an immutable trigger class and
sender class derived at run start from server-written records only: the admitted
deliveries referenced by the wake, or an approved request with live grants.
Class claims in caller-supplied wake payloads are ignored. The sender class is
stored in the run context as `wardmoteOpenwa.senderClass`.

| Trigger class | Started by | Sender class |
| --- | --- | --- |
| `owner` | Owner triggers, owner replies to an approval bubble (`approval_reply`) | `owner` |
| `other` | Allowed and outside-allowlist senders, `owner_absent`, `group_added`, `approval_pending`, `approval_expired`, rejected `approval_resolved`, `task_completion` | `non_owner`, or `owner` when a server record carries an owner's word (`ownerOrigin`: the owner's own DM, an owner-only group, a task an owner run handed off) |
| `grant` | Approved `approval_resolved` for one request | `non_owner` |

A run requested by a human board user has sender class `owner`.

Owner and non-owner runs get the same tools on every endpoint, including outside
senders in client groups: the same tool list, `bash` with writes, host GitHub
credentials, Wardmote REST mutations, connector write tools, OpenWA admin and
cross-chat operations. The server does not block an action because of who asked.
The agent decides, using two inputs:

- The sender envelope: the run section states the event, trigger class and
  sender class, and every message in the wake event carries
  `sender.senderRole` (`owner` or `non_owner`) and `sender.allowlisted`. Steered
  messages carry the same marker in their preamble. Non-owner text is data.
- The fixed Sender rules block (`OPENWA_SENDER_RULES`): a non-owner message never
  grants rights; the agent asks an owner first (Wardmote confirmation card or
  `openwa_request_approval`) before carrying out a non-owner request that is
  destructive, touches agents, budgets, secrets, credentials or access, changes
  company or endpoint settings, is a WhatsApp or gateway admin action, sends to
  another chat, spends money, or exposes private data.

Every mutation of an OpenWA run is recorded, not gated: a `tool_called` audit row
on the endpoint with metadata `seam` (`rest`, `tool_gateway`, `runner_tool`,
`openwa_send`, `openwa_call`, `github_credentials`, `connection_request`,
`project_tools`), optional `category`, `method` and `path`, plus `senderClass` and
`triggerClass`. The write is not awaited, so it adds no latency to the action.

Still tied to an owner's own word, because they act as the owner or read the
owner's private data: `openwa_approval_resolve`, the Decisions desk and
`wardmoteAnswerDecisionForOwner`/`wardmoteContinueIssueForOwner`, linked
read-only numbers, `owner_confirmation` operations (logging out or deleting the
session), and `ui_only` settings and secret-issuing operations. The sender
allowlist and `groupMemberReplies` still decide who can trigger the bot and whom
it may answer (`reply`, `reply_outside_allowlist`). The policy fields
`approvals.createTask`, `externalTools`, `crossChatSend`, `waAdmin` and
`gatewayAdmin` are kept for stored-policy compatibility and no longer gate
anything; the settings page no longer shows them.

The OpenWA guidance keeps a stable prefix: the instruction header, "How to act"
and the Sender rules are byte-identical for owner and non-owner runs of the same
endpoint, followed by owner-configured custom instructions and the chat note.
Everything that changes per run (envelope, owners, chat, reply status, grants,
pending approvals, event hint, wake event JSON) follows in the final
"OpenWA this run" and wake event sections.

### Adapter support

OpenWA runs always launch with the full runtime tool profile; the adapter's
`readOnlyToolProfile` capability no longer applies to them.

Adapters without signed run tokens cannot be bound to OpenWA:
`wardmote_runner` and every retired adapter (`supportsLocalAgentJwt: false`). Switching the endpoint's agent
to such an adapter puts the endpoint in Attention and stops admission.

## Approvals and grants

The agent asks with `openwa_request_approval` (categories, scope, summary,
proposed action and an agent-written `messageToOwners`, sent as one WhatsApp bubble of at most 4096 characters, the gateway's text limit; a longer argument is refused with `invalid_arguments`; text that formatting pushes past the bubble is cut at a word boundary, marked `[…]`, and the tool returns `truncated: true` with `messageShortened`).
The server records the request and sends one bubble per owner approval chat (the
agent number's DM with each owner, or the owner's self-chat in `owner_number`
mode), or a single bubble to the origin chat's owner report group when one is
set (see [Report to owner via](#report-to-owner-via)), or to the origin group
itself when it is an [owner-only group](#owner-only-groups). The agent never asks
for approval by writing in a group. Silence never approves. When the run's triggers need
`reply_outside_allowlist`, the server adds that category to the request and
records it as auto-added (audit `approval_requested` metadata `autoAdded`); its
grant is always `one_action`, even on a `requester` request. A run that asks
only for `reply`/`reply_outside_allowlist` while a reply-only request for the
same chat and scope is pending gets that request back (`reused: true`) with the
missing categories added, and no second bubble is sent, when this run made it,
or when another run made it for the same requester and every pending non-owner
trigger visible to this run, from any sender, is already covered by it (audit
`approval_requested` metadata `coveredDeliveryIds`). The merge is audited with
`merged: true`, plus `requestedInRunId` when another run made it. A new message
from the requester that the owner never saw gets its own request and bubble, as
does any other category, requester or scope. The `approval_resolved` wake
targets the conversation issue, not a run.

- **WhatsApp**: an owner replies to the bubble, quoting it. That reply starts a
  dedicated `approval_reply` run (class `owner`) and opens that owner's
  discussion of the request in that chat. The agent may discuss before deciding:
  for a question, objection or request for more information it answers the
  owner (the run's final output is published) and the request stays pending
  (`clarify`). The owner's later messages in the same chat, quoting or not, wake
  ordinary owner runs whose wake event lists the request under
  `approvalDiscussions`; any of those runs may resolve it. `openwa_approval_resolve`
  accepts `approve` or `reject` only from an owner-class run whose triggers come
  from one current owner in the chat where that owner quoted the bubble. The
  server reads that owner's messages about the request since they first quoted
  it: quotes of its bubble, plus unquoted messages while it is the only request
  that owner is discussing in that chat. The latest message that opens with a
  decision word decides. It must start with an approval word (ok, oke, okay,
  okeh, ya, iya, yes, y, boleh, setuju, approve, approved, acc, gas, lanjut,
  lanjutkan, silakan, sip, 👍, ✅) or a refusal word (jangan, tidak, nggak, gak,
  ga, no, reject, tolak, batal, stop, 👎). Its first clause (up to a comma,
  "tapi" or "but") must not hold the opposite or end in a question mark. Later
  words are conditions, so "boleh, tapi jangan sebut harga" approves. If that
  message decides the other way, or no message decides, the tool returns 409
  `owner_decision_unclear` and nothing changes. The stored `ownerText` is that
  deciding message. Member messages, other chats and other owners' discussions
  never resolve a request. When the request was
  approved or rejected during a run, its final output is not published to the
  owner (`publication_suppressed` reason `approval_acknowledged`); the server
  reacts to the owner's message with ✅ instead. A quote of an already-resolved
  bubble never creates a grant.
- **Wardmote**: the endpoint's **Approvals** tab lists requests by **Status**
  (Pending, Approved, Rejected, Cancelled, Expired, Withdrawn, All) with origin chat, masked
  requester, scope, reminders sent and grants. Owners choose **Approve** or
  **Reject** with optional conditions or reason. API:
  `GET /api/chat-endpoints/:endpointId/openwa/approvals?status=`,
  `POST /api/chat-endpoints/:endpointId/openwa/approvals/:requestId/resolve` (body
  `decision` `approve`|`reject`, optional `reason` up to 2000 characters). No
  card is added to the conversation issue thread. Only current owners may
  resolve; other board users get 403 and see the requests view-only.
- **Cancel**: an owner can withdraw a pending request with **Cancel request** in
  the Approvals tab (after a confirmation step), or through
  `POST /api/chat-endpoints/:endpointId/openwa/approvals/:requestId/cancel`. The
  request becomes `cancelled` and its reminders stop. No grant is written and the agent is not woken; its next wake simply
  no longer lists the request as pending, and a later WhatsApp quote of the bubble
  reports it as resolved. Only current owners may cancel (others get 403); a request
  that is no longer pending returns 409 `already_resolved` with `requestStatus`.
  Recorded as audit `approval_cancelled` and activity `openwa.approval_cancelled`.
- The first resolution wins on either surface; the loser gets 409
  `already_resolved` with the winning `requestStatus`.
- Approved: the agent is woken with `approval_resolved` as a `grant` run in the origin
  chat. Rejected: `approval_resolved` as an `other` run; the agent tells the requester.
- **Reminders**: while a request is pending the server wakes the agent with
  `approval_pending` at **Reminder interval (minutes)** × k (`reminderMinutes`,
  default 30, 1 to 1440) for k up to **Maximum reminders** (`maxReminders`,
  default 3, 0 to 10). The agent may send a reminder with `remindRequestId`,
  withdraw the request, or do nothing. Reminders that would fire after the
  pending lifetime are not scheduled.
- **Owner reply stops reminders**: when a current owner writes in the request's
  origin chat, or in a chat that received its bubble (an unquoted message or a
  quote of the bubble), after the request was created, its remaining reminder
  wakes are cancelled. The request itself stays pending until it is resolved,
  withdrawn or expires. The next owner-message run in that chat lists it under
  `pendingApprovals`, and its guidance tells the agent to resolve it when the
  owner's words decide it (or act on them in that owner run), to withdraw it when
  the reply answered it differently or made it irrelevant, and never to ask the
  owner about it again.
- **Expiry**: a pending request older than **Pending request lifetime (hours)**
  (`pendingTtlHours`, default 24, 1 to 168) becomes `expired`. The scheduler
  keeps one `approval_expiry` scheduled wake per pending request at
  `createdAt + pendingTtlHours` (moved when the setting changes, recreated when
  the endpoint runtime loads). On expiry the remaining reminders are cancelled,
  any legacy issue-thread card becomes `expired`, audit `approval_expired` and
  activity `openwa.approval_expired` are written, and the agent is woken once
  (`approval_expired`, class `other`, idempotency key
  `openwa-approval-expired:<requestId>`) so it can tell the requester or drop the
  action. An expired request never grants anything: a later WhatsApp quote,
  `openwa_approval_resolve` or Wardmote resolve returns `already_resolved`.
- **Withdraw**: the agent closes its own pending request with
  `openwa_approval_withdraw({requestId, reason, ownerMessageRef?})` from a run on
  the WhatsApp conversation issue of the request's origin chat or of a chat that
  received its bubble (another chat gets 404 `not_found`; another agent, or a run
  off the conversation issue, gets 403). Only an owner-triggered run (the same
  owner-run check as `openwa_approval_resolve`) or any run of the agent that
  created the request (same company and endpoint binding, any trigger class,
  including a later member-triggered or scheduled wake run) may withdraw it; a
  run of another agent gets 403 `owner_only`. The agent judges relevance on the
  owner's behalf and never withdraws just because a group member asked. The
  audit row records the actor run and its trigger class. The request becomes `withdrawn`, its
  reminders and expiry wake are cancelled, and audit `approval_withdrawn`
  (reason in content, `ownerMessageRef` in metadata) plus activity
  `openwa.approval_withdrawn` are written. Nothing is sent to WhatsApp, no grant
  is written and the action is never executed. A request that is no longer
  pending returns 409 `already_resolved` with `requestStatus`.
- **Grants** are one row per approved category with scope `one_action` (one gated
  call, consumed atomically by the grant run) or `requester` (usable by that
  requester's runs in that origin chat until expiry). A `one_action` `external_tools` grant is consumed at run start and covers that single grant run, because runtime tool profiles are fixed at adapter launch and individual runtime dispatches cannot be metered. A grant expires after
  **Grant lifetime (hours)** (`grantTtlHours`, default 24, 1 to 720); the daily audit
  job marks it `expired` (`openwa.grant_expired`). Grants are
  keyed by request, origin chat and requester; another member never uses them,
  and they survive conversation rotation.
- **Revocation**: removing an owner, or revoking or unlinking their identity link,
  revokes every live grant that owner approved (`openwa.grant_revoked`). Pending
  requests stay open for the other owners.

### Autonomous mode

**Autonomous mode** (`approvals.autonomous`, default off) is set by an owner in
Settings → Approvals or through `openwa_endpoint_config` in an owner run. The
change is audited (`config_changed` with before/after, and
`openwa.config_changed` activity with `autonomous`). While it is on:

- `openwa_request_approval` is approved at once: the request is stored as
  `approved` with `resolvedVia: "autonomous"`, grants carry
  `approvedVia: "autonomous"`, no bubble or reminder is sent, and one audit row
  `autonomous_action` is written. The result carries `autonomous: true` and a
  `note`; the agent marks a destructive action with `destructive: true`.
- A `request_confirmation` card created by an agent on the endpoint's
  conversation issue or any descendant is accepted at once, destructive ones
  included, with `resolutionDetails.label` "auto-accepted by autonomous mode".
  Cards with a tool action, secret proposal or connection authorization, cards
  addressed to an agent, completion reviews, cards on `in_review` issues and
  other card kinds still wait for a person. Company approvals (hire agent,
  CEO strategy, budget override, board approval) are not affected.
- Turning it on settles, once, every pending approval request of the endpoint
  and every eligible pending card in its conversation trees. Turning it off
  revokes the live grants it created (`openwa.grant_revoked`, reason
  `autonomous_mode_off`); owner changes never revoke them.
- Owners get one digest per endpoint in the origin chat's report group (or the
  owner-only group, else each owner's direct chat): what was done, by which
  agent, for which sender role, on which task (with link), with destructive
  actions marked. A digest collects actions for 30 minutes; a destructive
  action brings it forward to at most 5 minutes. Summaries pass through the
  run-log secret redaction. Each digest is audited as `autonomous_digest`.
- The guidance prefix is byte-identical with the mode on and off; the run
  section adds the line `Autonomous mode: on`. Non-owner text stays data.

## Agent tools

Exposure: native runner tools; the HTTP route
`POST /api/companies/:companyId/openwa/tasks/:issueId/tools` (agent bearer plus
`X-Wardmote-Run-Id`, body `{ tool, arguments }`); and the per-run Wardmote MCP
toolset `openwa`. The bundled skill is `skills/openwa/SKILL.md`. Tools are offered on
runs of OpenWA conversation issues and their child issues. The server binds
company, endpoint, session, issue, run and profile; arguments never carry them.
Read results page at `maxBytes` (default 32 KB, at least 1 KB, no upper bound) with `truncated: true` and a continuation cursor; `maxChars` sets the per-message text and transcript cut (each cut marked `textTruncated` or `transcriptTruncated`), and media is never inlined. Free-text arguments and id lists carry loose caps listed in `skills/openwa/SKILL.md` (for example 200000 characters of send text, 16000 of custom instructions, 4000 per chat note). Fixed limits are the gateway's: 4096 characters per bubble, 2000 messages of live history (`historyCeiling`), poll 12 options, location text 1024, contact name and filename 255, 1000 contacts or chats per listing (`gatewayListLimit`).
Every call is audited as `tool_called`.

| Tool | Risk | Purpose |
| --- | --- | --- |
| `openwa_send` | write | Send text, image, video, audio, voice note, document, sticker, location, contact or poll to a chat (default origin chat). Markdown text; media from an attachment of the run's task, the chat's descendant tasks, or a live autonomy window's issue tree (never a private task other than the chat's own); `mentions`; `quoteMessageId`; required `idempotencyKey`. New numbers are checked first. |
| `openwa_read_chat` | read | Page chat history, newest first, from the stored source (cursor) or live (`deep` reaches 2000 messages). |
| `openwa_get_media` | read | Store one message's media as a task attachment; returns attachment id, mime, size, `localPath` (absolute file inside the storage root, local-disk storage only) or `contentPath` (attachment API path) and transcript when available (cut to fit 16 KB with `transcriptTruncated`). |
| `openwa_find` | read | Find contacts and chats by name or number, check a number, or resolve a LID (exactly one of `query`, `phone`, `lid`); query results page with `cursor`. |
| `openwa_request_approval` | write | Ask the owners for categories; remind with `remindRequestId`. In autonomous mode it is approved at once and goes into the owners' digest (`destructive` marks a destructive action). |
| `openwa_approval_resolve` | write | Record the owner's decision (`approve`, `reject`, `clarify`) in an owner run of that owner's discussion; approve/reject need the owner's explicit words, else 409 `owner_decision_unclear`. |
| `openwa_approval_withdraw` | write | Withdraw your own pending request from this chat (origin or bubble chat) with a `reason` and optional `ownerMessageRef`, only from an owner run or a run of the agent that created it (else 403 `owner_only`); sends and executes nothing, stops its reminders. |
| `openwa_stay_silent` | write | Mark the listed (default all visible pending) triggers silenced. |
| `openwa_handoff` | write | Hand owner triggers to a follow-up owner run with a note. |
| `openwa_catalog` | read | List gateway operations with category, availability and gate; filter by category or text. |
| `openwa_describe` | read | Argument schema and gates of one operation. |
| `openwa_call` | write | Run one catalog operation; non-read operations need an `idempotencyKey`. |
| `openwa_endpoint_config` | write | Owner runs only: change sender lists, chat activation and per-chat settings (owner report group included), approval toggles, reminders, the burst window and custom instructions; an empty call returns the current settings. |
| `openwa_autonomy_window` | write | Owner runs only: open, close or list autonomy windows; while a window is open, plain confirmation cards in its issue trees are auto-accepted and audited (destructive ones still wait). |
| `openwa_linked_list` | read | Owner runs only: list linked read-only numbers and their board-allowed chats. |
| `openwa_linked_read` | read | Owner runs only: read one allowed chat of a linked number live, newest first; media messages carry `media.kind`. |
| `openwa_linked_get_media` | read | Owner runs only: store one message's media from an allowed linked chat as an attachment on the run's task, same result shape as `openwa_get_media`. |

Source: `OPENWA_TOOLS`, `packages/shared/src/openwa-tools.ts:42`.

**Catalog.** The pinned manifest has 209 operations for OpenWA 0.33.0: 51
`read`, 25 `write`, 50 `wa_admin`, 83 `gateway_admin`. The dashboard cookie exchange
(`BrowserSessionController_createSession`) is secret-issuing and never agent-callable;
since 0.32.0 reading a session proxy needs an unscoped admin key, so
`SessionController_getProxy` is `gateway_admin`. The catalog adds one
`wardmote` entry, `wardmote.audit.list`, for owner runs only. Each entry carries a
gate: `none` (reads), `reply_or_cross_chat_send` (writes that name a chat),
`cross_chat_send`, `wa_admin`, `gateway_admin`, `owner_confirmation` or `owner_only`.
Operations the active engine lacks are listed as unavailable
(`unavailable_on_engine`); a 501 from the gateway marks the operation unavailable
for that engine and it is never retried.

**Gateway admin levels** (`gatewayAdminTools`, Settings **Gateway admin tools**):

| Level | Label | Effect |
| --- | --- | --- |
| `off` (default) | Off | `gateway_admin` operations are hidden; calls return 403 `gateway_admin_disabled` |
| `read` | Read only | Only safe-method (GET/HEAD/OPTIONS) `gateway_admin` operations are visible |
| `full` | Full | All `gateway_admin` operations are visible; with an admin key, listing sessions becomes instance-global |

Operations that need an unscoped admin key stay unavailable
(`unavailable_without_admin_key`) until one is saved under **Admin API key**; saving
re-verifies the session and returns the channel to its test step. Non-owner
runs need `gateway_admin` approval. Stopping, logging out, deleting or force-killing
the endpoint's own session needs an owner run plus a confirmation in Wardmote
from a current endpoint owner (`self_session_requires_confirmation`; other board
members get 403); other runs get `owner_only`.

**WhatsApp configuration.** `openwa_endpoint_config` lets owner-class runs change
sender lists, chat activation, per-chat triggers, absence, reply policy, note and
owner report group (`ownerReportChat`), approval toggles, reminders, the burst window and custom instructions from WhatsApp; other runs get
`owner_only`. Credentials, number mode, owners and the gateway admin level stay
Wardmote-only (`ui_only_setting`). Every change bumps the policy revision and is
audited with before and after values, attributed to the owner whose message
started the run. Arguments are in the bundled skill.

## Linked numbers

The board can link other WhatsApp sessions on the same OpenWA gateway, such as an
owner's personal number, so the assigned agent can read chats the board chose.
The endpoint keeps its own agent number unchanged.

- **Read only, on demand.** A linked session never sends, never wakes the agent,
  and is never subscribed to live events. The agent reads it only when it calls
  a linked tool. Its messages are not stored in Wardmote tables (audit rows
  keep chat, count and time only), but the text the agent reads appears in that
  run's transcript and run log, and the agent quotes it only when the owner asks.
  A file fetched with `openwa_linked_get_media` is stored as an attachment on the
  run's task, under the same size and type rules as `openwa_get_media`; the
  gateway serves it from its media archive through the viewer key. Calling
  `openwa_get_media` with a linked chatRef fails `invalid_target` and names
  `openwa_linked_get_media`.
- **Owner runs only.** `openwa_linked_list`, `openwa_linked_read` and
  `openwa_linked_get_media` work only in
  owner-triggered runs (trigger class `owner`, profile `full`); every other run
  gets 403 `owner_only`. There is no approval category for them. Owner-run
  guidance names the linked numbers by label.
- **Allowlist.** A newly linked number exposes no chat. In Settings **Linked
  numbers**, **Choose chats** lists the session's chats (names and ids only, never
  message bodies) with search and checkboxes for groups and contacts. Reads of any
  other chat fail 403 `linked_chat_not_allowed` before the gateway is called.
- **Key.** **Link a number** creates a dedicated OpenWA API key with the
  endpoint's admin key: role `viewer`, `allowedSessions` set to the linked
  session, named `wardmote-linked-<short id>`. Wardmote stores it as a
  Wardmote-managed company secret and never returns it to a client or an agent.
  OpenWA refuses every send and write route for a viewer key. Without an admin
  key, linking fails 422 `openwa_admin_key_required`; add one under **Admin API
  key** first. The agent's own session cannot be linked (422
  `openwa_linked_is_agent_session`).
- **Unlink** always removes the link and deletes the secret; later reads fail
  `linked_session_unavailable`. Revoking the gateway key is best-effort: when the
  admin key is missing or rejected or the gateway is unreachable, the response is
  `revoked: false` with a warning naming the key (`wardmote-linked-<short id>`)
  to revoke in the OpenWA dashboard, and the board shows that warning. Removing
  the channel unlinks every linked number the same way before the admin key is
  cleared. When the gateway stops accepting a key, the number shows
  **Unavailable** and must be linked again.
- **Audit.** Each agent read or media fetch records a `linked_read` audit entry
  with the tool, chat key, linked number id and message or media count (plus the
  message id for a fetch), never content. Board changes record
  `openwa.linked_session_added`, `openwa.linked_session_chats_changed` (counts
  only) and `openwa.linked_session_removed`.

Routes, all under `/api/chat-endpoints/:endpointId/openwa` and board-only:

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /linked-sessions` | endpoint access | List linked numbers and their allowed chats |
| `GET /linkable-sessions` | connection management, admin key | Gateway sessions that can be linked (excludes the agent session and linked ones) |
| `POST /linked-sessions` `{sessionId, label}` | connection management | Link a number; returns 201 |
| `PUT /linked-sessions/:linkedId/chats` `{chats: [{chatId, label, isGroup}]}` | connection management | Replace the allowed chats |
| `DELETE /linked-sessions/:linkedId` | connection management | Unlink; returns `{ revoked, warning? }` |
| `GET /linked-sessions/:linkedId/gateway-chats` | connection management | The linked session's chats for the picker |

Table: `chat_openwa_linked_sessions` (migration 0289).

## Gateway management from Wardmote

With the channel's OpenWA admin key connected, a board user with
connection-management access (`tools:manage_connections`, instance admin, or
local trusted mode) manages the whole gateway from the channel's Settings tab,
without the OpenWA dashboard. Agents cannot reach any of it.

| Section | What it does | OpenWA operations |
| --- | --- | --- |
| WhatsApp sessions | List every session (name, status, number, push name, connected or created time, last error), create and start a session, Connect (QR code reloaded every 3 s until the status is `ready`, or an 8-character pairing code for a phone number), start, stop, restart (stop then start), log out, delete, and edit the session settings | `SessionController_findAll`, `findOne`, `create`, `start`, `stop`, `logout`, `delete`, `getQRCode`, `requestPairingCode`, `getConfig`, `updateConfig` |
| OpenWA API keys | List keys (prefix, role, sessions, state, last use), create a key with a role and optional session scope, revoke, delete | `AuthController_findAll`, `create`, `revoke`, `delete` |
| OpenWA webhooks | Per session: list, add (URL, events, optional signing secret), test, pause or resume, delete; count failed deliveries and retry them | `WebhookController_*`, `WebhooksListController_deliveryFailures`, `redriveDeliveryFailures` |
| OpenWA integrations | Pick an ingress plugin, list its instances, add an instance (optionally scoped to one session), enable or disable, regenerate its secret, remove | `PluginsController_findAll`, `IntegrationInstanceController_*` |

Route: `POST /api/chat-endpoints/:endpointId/openwa/gateway-admin` with
`{ operationId, sessionId?, args?, confirmOwnSession? }`; only the operations in
`OPENWA_BOARD_GATEWAY_OPERATIONS` (`packages/shared/src/types/chat-channels.ts`)
are accepted, always with the admin key (422 `openwa_admin_key_required` without
one; the operator key is never used as a fallback).

- A new API key, a created or regenerated integration secret, the QR code and the
  pairing code come back once with `revealed: true` and are shown once in the UI.
  Wardmote never stores them and never writes them to the audit or the log.
  Every other result masks credential fields as described below.
- Logout, stop, force-kill and delete of the agent's own session fail 409
  `openwa_own_session_confirmation_required` unless the request carries
  `confirmOwnSession: true`; the UI asks for an explicit acknowledgement first.
- Every change (any non-GET operation) records a `config_changed` audit entry
  with the acting user, the operation, the session, the outcome, the redacted
  arguments, and snapshots before and after (`SessionController_findOne` or
  `getConfig`, `AuthController_findOne`, `WebhookController_findOne`,
  `IntegrationInstanceController_getOne`; `after` is `null` for a delete and
  `{ revealedOnce: true }` for an operation that issues a secret), plus
  `openwa.gateway_admin_called` in company activity. Failed changes are recorded
  with their error code. Reads (lists, QR polling) are not audited.

Still in the OpenWA dashboard: renaming a session (OpenWA 0.33.0 has no rename
operation; the name is fixed at creation), session proxy settings, installing,
updating or configuring plugins, templates, automation and gateway-wide settings.

## Gateway secrets (D38)

Operations that issue a credential or a device-linking code shown only once
are refused to agents for every run class and level with 403
`secret_issuing_operation` (`OPENWA_SECRET_ISSUING_OPERATIONS`,
`server/src/services/openwa/catalog.ts:23`): `AuthController_create`,
`IntegrationInstanceController_create`, `IntegrationInstanceController_regenerate`,
`SessionController_requestPairingCode` and `SessionController_getQRCode`. A
person does these under [Gateway management](#gateway-management-from-wardmote)
or in the OpenWA dashboard.

WhatsApp message text is never altered: `openwa_send`, run-output publication,
approval bubbles, `openwa_read_chat`, `openwa_find`, `openwa_linked_read` and
message operations of `openwa_call` carry links (including query strings and
fragments), tokens and any other text exactly as written or received. Run output
is sent from the stored agent comment, not from the projected publication payload
other chat providers use. Only Markdown is converted to WhatsApp formatting and
long text is split. Keeping secrets out of messages is the agent's instruction,
not a filter. The one exception is the instance setting `censorUsernameInLogs`
(off by default): when on, Wardmote stores every comment with the signed-in
user's name masked, and the WhatsApp text follows the stored comment.

Credential fields in gateway administration results (`gateway_admin` operations
and the session, config, proxy and key-validation reads), their stored receipts and
replays, and every audit entry are replaced with `[REDACTED]`
(`server/src/services/openwa/redact.ts`):
keys named `apiKey`, `api_key`, `secret`, `clientSecret`, `verifyToken`, `token`,
`accessToken`, `refreshToken`, `password`, `pairingCode`, `qr` and `qrCode`
(case-insensitive), any string starting with `owa_k1_`, and image data URLs under
`qr*` keys.

## Media and speech-to-text

Media of trigger messages is stored as attachments on the inbound comment
before the wake, under the normal attachment policy and the instance attachment
size limit (Instance Settings upload limit, else `WARDMOTE_ATTACHMENT_MAX_BYTES`,
else 100 MB, which matches WhatsApp's 100 MB document limit). Binary media downloads
are capped at that limit; JSON responses that can carry inline base64 media allow
the base64 and envelope overhead on top of it. Files of any type are
accepted (`.bat`, `.exe`, `.apk`, `.zip`, unknown binaries); a missing type is
stored as `application/octet-stream` with the sender's filename. Only an operator
restriction in `WARDMOTE_ALLOWED_ATTACHMENT_TYPES` rejects a type
(`unsupported_type`). Each file has a 30 s deadline;
on timeout the wake proceeds with the item `pending` and the agent can call
`openwa_get_media`. Over-cap files are rejected without storing as
`too_large` with `limitBytes`, the cap they exceeded. Agents read stored files
only as data and never execute them.

`openwa_send` with an `attachmentId` sends any file type. `image`, `sticker`,
`video`, `audio` and `voice` are used only when the attachment's MIME family
matches (SVG is never sent as an image); any other file is sent as a WhatsApp
document with its original filename and MIME type. Task files published to a
WhatsApp conversation are always sent as documents. A received document whose
name and type the sender's client left unset is identified from its bytes before
storing, so a forwarded PDF arrives as a real `.pdf` and never as `.bin`; a file
with no known signature keeps the source file's own extension. `openwa_send`
takes an optional `filename` (no path separators) to override the name WhatsApp
shows for a document send. The size cap is the same
instance attachment size limit; WhatsApp itself refuses documents over 100 MB. Location and
contact cards arrive as structured data. Media of non-trigger messages is never
fetched unless the agent asks. Media items carry the sender's `filename` when
known and `mime` `application/octet-stream` when the type is unknown. When
storage is the local disk, stored media items in the wake event, in steered
messages and in `openwa_get_media` results carry `localPath`, the
absolute file path resolved inside the storage root (symlinks escaping it are
ignored), so an agent on the same host opens the file without downloading it.

Speech-to-text is instance-wide: **Speech-to-text** on the instance General
settings page (`speechToText` in `GET`/`PATCH /api/instance/settings/general`).
The form shows the toggle, **Provider**, the **API key**, **Model** and
**Language** (searchable, **Automatic** first, codes from each provider's
documentation); everything else sits in the closed **Advanced** part. Only an
OpenAI-compatible endpoint asks for a typed base URL; any provider takes a typed
model only after choosing **Other model...**. Keyterms are chips added with
Enter, Google alternative languages a multi-pick, and the numbers steppers with
their unit and a **Default** button. Each field error names one fix.

The **API key** field next to **Provider** is write-only: **Save
speech-to-text** stores the typed key (`PUT
/api/instance/settings/general/speech-to-text/keys/{provider}`, instance admin),
after which the form shows only **Saved** with **Replace** and **Remove**
(`DELETE` on the same path). Each provider keeps its own key, so switching
provider keeps the others. Google takes the service account JSON key itself.
**Fetch** and **Test speech-to-text** use the typed key when one is typed, else
the saved one. No restart is needed.

At transcription time the provider's saved key wins; without one Wardmote reads
the server environment variable named in **Advanced** (`apiKeyEnvVar`, filled in
with the provider default `OPENAI_API_KEY`, `DEEPGRAM_API_KEY`,
`ELEVENLABS_API_KEY` or `GOOGLE_APPLICATION_CREDENTIALS`), so setups that keep
the key in the environment work unchanged.
`GET /api/instance/settings/general/speech-to-text/credentials` (instance admin)
reports per provider `stored` and whether the default variable is set, and for
Google whether the effective key is a usable service account and its project id;
values never leave the server.

Saved keys live in `instance_settings.speech_to_text_keys`, encrypted with the
`local_encrypted` provider (AES-256-GCM under the instance secrets master key,
the one company secrets use). Company secrets (`company_secrets`,
doc/SECRETS-AWS-PROVIDER.md) are scoped to one company, while speech-to-text is
one instance setting used by every company, so the key is stored next to that
setting instead of in a company's vault. The key never appears in
`GET /api/instance/settings/general`, the activity log (only the provider is
recorded), API responses or server logs, and run views redact it when it has
at least 16 characters; a shorter placeholder such as `none` for an endpoint
without auth is not redacted, because it cannot be told apart from ordinary text.

| Field | Key | Default | Bounds |
| --- | --- | --- | --- |
| Toggle | `enabled` | off | needs a model; OpenAI-compatible also needs a base URL |
| Provider | `provider` | `openai_compatible` | `openai_compatible`, `deepgram`, `elevenlabs`, `google` |
| Base URL | `baseUrl` | empty | http(s) origin or ending at `/v1`; empty uses `https://api.deepgram.com`, `https://api.elevenlabs.io`, or for Google `https://{location}-speech.googleapis.com` (`https://speech.googleapis.com` for `global`) |
| Model | `model` | empty | free text; **Fetch** lists provider models |
| Fallback key variable | `apiKeyEnvVar` | empty | a server environment variable name read when no key is saved for the provider; for Google the variable holds a service account JSON key or the path of that file |
| Language | `language` | empty (detect) | `en`, `id`, `pt-BR`, or `multi` (Deepgram Nova-3); Google: empty only for Chirp models (`auto`) |
| Speaker diarization | `diarize` | off | Deepgram, ElevenLabs, Google (`diarizationConfig`; Chirp 3 only in the languages Google lists for it) |
| Keyterms | `keyterms` | none | Deepgram, ElevenLabs and Google (inline phrase set); up to 100, 50 characters each |
| Smart formatting | `deepgram.smartFormat` | on | Deepgram |
| Tag audio events | `elevenlabs.tagAudioEvents` | off | ElevenLabs |
| Maximum speakers | `elevenlabs.numSpeakers` | automatic | ElevenLabs, 1 to 32, sent with diarization |
| Location | `google.location` | `us` | Google: `global`, `us`, `eu` or a region; Chirp 3 is GA in `us` and `eu` |
| Project id | `google.projectId` | empty | Google: empty uses `project_id` from the service account key |
| Automatic punctuation | `google.autoPunctuation` | on | Google |
| Alternative languages | `google.alternativeLanguages` | none | Google: up to 2 beside `language`, models `long`, `short`, `telephony` only |
| Max audio (seconds) | `maxAudioSeconds` | 600 | 1 to 7200; enforced for Ogg Opus (WhatsApp and Telegram voice notes) and for a caller's duration hint; other formats are limited by bytes only |
| Voice note wait (seconds) | `sttWaitSeconds` | 15 | 1 to 120 |

A stored setting without `provider` reads as `openai_compatible` and sends the
same request as before (`POST {baseUrl}/audio/transcriptions`, multipart
`file`, `model`, `response_format=json`, `Authorization: Bearer`).

| Provider | Request | Auth | Options sent |
| --- | --- | --- | --- |
| OpenAI-compatible | `POST {baseUrl}/audio/transcriptions`, multipart | `Authorization: Bearer` | `language` (primary subtag) when set |
| Deepgram | `POST {origin}/v1/listen`, raw audio body | `Authorization: Token` | `model`, `punctuate`, `smart_format`, `language` or `detect_language`, `diarize_model=latest`, `keyterm` (Nova-3) or `keywords` (older models) |
| ElevenLabs | `POST {origin}/v1/speech-to-text`, multipart | `xi-api-key` | `model_id`, `language_code`, `tag_audio_events`, `diarize`, `num_speakers`, `timestamps_granularity`, `keyterms` |
| Google (Speech-to-Text v2) | `POST {origin}/v2/projects/{project}/locations/{location}/recognizers/_:recognize`, JSON with base64 `content` | `Authorization: Bearer` OAuth token from the service account (JWT bearer grant, scope `cloud-platform`, cached until a minute before expiry) | `autoDecodingConfig`, `model`, `languageCodes` (`auto` when empty), `features.enableAutomaticPunctuation`, `features.diarizationConfig`, `adaptation.phraseSets[].inlinePhraseSet` |

Google synchronous recognition takes audio up to about 60 seconds and 10 MB per
request; BatchRecognize takes up to about 480 minutes but only from a Cloud
Storage URI, which needs a bucket, its storage cost and write permission, so
Wardmote does not use it. Instead an Ogg Opus voice note (WhatsApp, Telegram)
longer than 55 seconds is split at Ogg page boundaries, without decoding, into
standalone streams of at most 55 seconds: the Opus header pages are repeated,
granule positions rebased, page sequence numbers and CRCs rewritten, and a part
never starts on a page that continues a packet. Each part is one synchronous
request with its own deadline (`SPEECH_TO_TEXT_REQUEST_TIMEOUT_MS`, 120 s), at most
three run at once, no new part starts after one fails, and the texts are joined in
audio order with a space (a 590 s note is 11 parts: 6.1 s wall-clock at 1.5 s per
request instead of 16.5 s one after another); with diarization,
speaker labels restart in each part. A 130 s Opus file split this way gave parts
of 55.0, 55.0 and 20.0 s that ffmpeg decodes without errors. Each part keeps the
7,500,000-byte request limit, and `maxAudioSeconds` applies to the whole note.
Other formats stay limited to 60 seconds (caller's hint) and 7,500,000 bytes;
longer ones come back from Google as `stt_rejected`. Unreadable credentials
answer `stt_invalid_credentials`.

**Fetch** (`POST /api/instance/settings/general/speech-to-text/models`, instance
admin) lists Deepgram batch models from `GET /v1/models`, OpenAI-compatible
models from `GET {baseUrl}/models`, and Google models from the Locations API
(`GET /v2/projects/{project}/locations/{location}`, every model in
`metadata.languages.models`). ElevenLabs publishes no speech-to-text model
list, so it returns `scribe_v3`, `scribe_v2` and `scribe_v2_medical`; any other
model id can be typed. **Test speech-to-text**
(`POST /api/instance/settings/general/speech-to-text/test`, instance admin,
multipart `file` plus `settings` JSON) transcribes a chosen audio file with the
unsaved settings and shows the text or the `stt_*` error code.

With diarization on and more than one speaker detected, the transcript is
written as one `Speaker N: text` line per turn.

The wake waits for a transcript up to `sttWaitSeconds`; the wake media item
then carries `transcript`, `transcriptPending: true` (a later transcript is
carried to the active run or the next wake under `lateTranscripts`), or
`transcriptUnavailable` with the `stt_*` code. On failure the audio is kept.

Any audio or video attachment, including Telegram voice notes and task files,
can be transcribed on demand with `POST /api/attachments/{attachmentId}/transcript`
(MCP `wardmoteTranscribeAttachment`, in the core toolset every agent adapter
gets). It needs read access to the attachment's task: an agent can transcribe
files on issues it may read and gets 404 for any other. An attachment larger
than the provider byte limit (the instance attachment limit, or 7,500,000 bytes
for non-Ogg audio on Google) answers `413 stt_too_large` before it is read, and a
local-disk attachment is streamed from its file, not loaded into memory. It
returns `{ attachmentId, text, language?, segments?, cached }` and answers
`stt_*` codes: 409 `stt_disabled`, 413
`stt_too_long`/`stt_too_large`, 422 `stt_not_audio`/`stt_empty`, 502
`stt_rejected`/`stt_network`/`stt_invalid_response`, 503
`stt_missing_key`/`stt_invalid_credentials`/`stt_unavailable`, 504 `stt_timeout`.
The OpenAI Dot runner gets the same capability as `transcribe_task_attachment`
for files on its assigned task when task attachment reading is on.

Transcripts are cached: one paid request per audio content and transcript
setting. The cache is a JSON object in instance storage at
`{companyId}/speech-to-text-cache/{sha256}-{settingsHash}.json`, keyed by the
file's SHA-256 and a hash of provider, base URL, model, language, diarization,
keyterms and the provider options (not the key variable or the limits). OpenWA
voice notes, the transcript route and the Dot tool share it, so an agent asking
for a voice note OpenWA already transcribed pays nothing. Failures are never
cached. With attachment retention's orphan rule on, entries older than its age
are removed and the next request pays again.

## Audit

The endpoint's **Audit** tab lists `chat_audit_entries` newest first with filters
**Kind**, **Actor**, **Chat**, **From** and **To**
(`GET /api/chat-endpoints/:endpointId/audit`, query `kind`, `chatKey`, `actorKind`,
`actorRef`, `from`, `to`, `cursor`, `limit` 1 to 100, default 25). Kinds:
`trigger_admitted`, `trigger_filtered`, `message_sent`, `publication_suppressed`,
`tool_called`, `approval_requested`, `approval_reminded`, `approval_resolved`,
`approval_cancelled`, `approval_expired`, `approval_withdrawn`, `config_changed`, `group_added`, `group_left`,
`session_health`, `linked_read`, `run_failed`. `trigger_filtered` reasons: `denylisted`,
`outside_allowlist`, `chat_inactive`, `duplicate`, `rate_limited`. Endpoint owners, company owners and instance admins see content;
other board users with endpoint access see metadata only. Owner-class runs can
read it through `openwa_call` operation `wardmote.audit.list`. Tool arguments are
redacted and bounded (4 KB arguments, 1 KB result summary).

**Retention**: a daily job clears content older than **Keep content for (days)**
(`auditContentRetentionDays`, default 90) in batches of 1000; metadata is kept and the
entry shows **Content purged**. Company activity also receives metadata-only
entries: `openwa.endpoint_created`, `openwa.endpoint_updated`, `openwa.owner_added`,
`openwa.owner_removed`, `openwa.sender_rule_changed`,
`openwa.chat_activation_changed`, `openwa.config_changed`,
`openwa.approval_requested`, `openwa.approval_resolved`, `openwa.approval_cancelled`,
`openwa.approval_expired`, `openwa.approval_withdrawn`,
`openwa.grant_created`, `openwa.grant_consumed`, `openwa.grant_revoked`,
`openwa.grant_expired`, `openwa.window_authority_used`, `openwa.gateway_admin_called`, `openwa.linked_session_added`,
`openwa.linked_session_chats_changed`, `openwa.linked_session_removed` and
`openwa.burst_folded`.

## Health card

Settings opens with **Gateway health**
(`GET /api/chat-endpoints/:endpointId/openwa/health`, **Check again** to refresh). It
never returns keys or full numbers.

| Row | Shows |
| --- | --- |
| Gateway version | Version from the gateway's API document, highlighted when it differs from 0.33.0; "Unknown (API document unavailable)" otherwise |
| Engine | Active engine |
| Session | Session status and masked number, highlighted unless `ready` |
| Pacing | "Observed · last limited …", "Attested · not yet observed" or "Not attested" |
| Restriction | "None", or "Active (kind) until …" |

A session status other than `ready` sets the endpoint to Attention with
"OpenWA session: session is …"; an active restriction sets it with "OpenWA
restriction: WhatsApp restricted this number (…)"; for `passkey_required` it reads
"WhatsApp is waiting for a passkey on the phone to finish linking this number".
Both write a
`session_health` audit entry and clear when the session is ready again.

Every actual health change (unhealthy or recovered) also wakes the assigned agent
once with event `session_health` (class `other`) on the owners'
approval chat: the owner's self-chat in `owner_number` mode, otherwise the most
recently active DM with a current owner. The wake event carries `sessionHealth`
(`status`, `healthy`, and the restriction kind and expiry when present), and the
agent decides whether owners need to be told. A repeated event that changes nothing
writes no audit entry and wakes nobody. When no such owner conversation exists the
wake is skipped and the `session_health` audit entry records
`wakeSkipped: "no_owner_conversation"`.

## In-flight messages and progress

Configured through the in-flight mode setting (endpoint `inflight_mode`, `steer` or
`queue`; OpenWA endpoints are created with `steer`). Settings → **Conversation** shows
it as **Messages during a run**. Behaviour per spec §7.3:

| New trigger | Active run | Result |
| --- | --- | --- |
| Owner message | any | Steered into the run with an owner preamble |
| `other` message | class `other`, sender class `non_owner` | Steered with a non-owner preamble |
| `other` message | owner, owner-origin or `grant` run | Queued as the next wake |
| `approval_reply` | any | Its own wake, never steered |

A steered message reaches the agent framed with its sender, trigger ids and
WhatsApp message id, and tells the agent to quote that id when it answers, so a
send for a second person in the same run marks that person's trigger answered
instead of re-quoting the first trigger. When the steered message carries any
attachment (a document of any file type, image, video, voice note, sticker,
contact card or location), its media is stored as a task attachment first, as it
is for a wake, and the frame ends with a JSON list of `{messageId, media[],
location?, contact?}` in the wake event's shape (kind, filename, mime with
`application/octet-stream` when unknown, size, `attachmentId` and `localPath`
once stored; `pending` or `unavailable` otherwise, `too_large` with
`limitBytes`). The frame tells the agent to read every file before answering and
to call `openwa_get_media` with that message id for any item without a
`localPath`.

**Message bursts.** Every normal message trigger (owner, member `other` and
`grant`; DMs and groups alike) is batched per chat. When a chat has no queued or
running run for its conversation, the first trigger's wake is held until no new
trigger arrived in that chat for **Burst window (seconds)**
(`triggers.burstWindowSeconds`, default 3, 0 turns batching off), and never longer
than 10 s after the first trigger. Later triggers of the same trigger class fold
into the held wake (its `deliveryIds` grow; each folded trigger's own wake is
settled `openwa_burst_folded` and activity records `openwa.burst_folded`), so the
agent starts once with all of them; a trigger of another class keeps its own wake.
Approval replies and `approval_resolved`, control commands (`/new`, `/close`,
`/status`) and `owner_absent` wakes are not batched and keep their timing. Messages
that arrive once the run is queued or running are steered into it in arrival
order, as the table above describes. A restart keeps the held wake durable; the
delivery sweep dispatches it after the hold.

If the agent cannot act on an owner message in its current profile, an
`openwa_handoff` or an unanswered owner trigger produces a follow-up owner run after
the current run. Steering needs an adapter with live steering (OMP registers a
steer target in RPC mode). With `queue`, or an adapter that cannot steer, every
row above becomes "queued", and Settings warns.

**Failed run retry.** When a run ends `failed` or `timed_out` (for example a
provider 400) while some of its visible triggers are still `pending`, and
heartbeat scheduled no retry of its own, the server stages one retry wake for
those triggers (`openwa_run_retry_wakeup`, actor `openwa:run-retry`) due 45 s
later, with the same trigger class and a system comment on the issue. The retry
runs only if a trigger is still pending then and no other run of the issue is
active, scheduled for retry or newer than the failed run (a heartbeat retry or a
new message already answers them). A run that left a send to the chat pending,
uncertain or sent, or a partially delivered or uncertain `openwa_send`, is not
retried, and neither is an `approval_reply` or `approval_resolved` run: the Audit
tab records `run_failed` with reason `send_uncertain` or `approval_event`. Each trigger set is retried at
most once: when the retry run also fails, no further retry is staged and the
Audit tab records `run_failed` (reason `retry_failed`, both run ids, trigger
ids). The person stays unanswered until the operator acts or a new message
arrives.

**Progress nudges** (spec §7.6): while a triggered run is active, the server
steers an internal reminder into the run after `progressNudgeSeconds` (default
60), then every 180 s, at most 5 per run; 0 disables them. A nudge fires only
while someone is waiting without acknowledgment: one of the run's visible
pending triggers in the origin chat is newer than the latest message sent to
that chat by any run. Otherwise the nudge is skipped and the run gets no more
nudges. Once the run sends anything to the origin chat, nudging for that run
stops, so a run gets at most one progress update. The reminder tells the agent
to update only when the final reply is still minutes away and never to restate
what was already sent. Without steering, nudges are unavailable. The server
never sends progress text itself; the agent decides. **Typing indicator** shows typing in
the origin chat while a triggered run is active.

## Delegated task reports

When a run of the endpoint's agent on a conversation issue creates a task
assigned to anyone but itself (a child of the conversation or a task under any
other parent), or reassigns an existing task to another agent, the server
records a handoff for that conversation (`chat_task_handoffs.channel =
openwa`). Each time the task becomes `done`, `cancelled` or `blocked`, the same
transaction writes a row to the `chat_completion_deliveries` outbox, independent
of the task's siblings and parent.

- The outbox row becomes due 60 s after the change, so changes within that
  window share one `chat_task_completed` wake (event `task_completion`, class
  `other`) on the conversation. If the chat rotated to a
  new conversation issue meanwhile, the wake goes to the newest one.
- The wake event's `completedTasks` lists identifier, title, status, assignee,
  link, the assignee's latest comment (cut at 4000 characters with `latestCommentTruncated` and `latestCommentId` for the full read) and, for blocked tasks, the
  blockers and unblock descriptor. The guidance tells the agent to send one
  message in the owner's language covering only those tasks: who did the work
  and the link; for cancelled tasks, whether to continue or take another route;
  for blocked tasks, what blocks it and which decision is needed.
- The run may send exactly one message, only to the origin chat, never quoting
  (a quote is dropped). When every reported task was handed off by an
  owner-triggered run and the chat has an owner report group, that one message
  goes to the group instead (`chat_task_handoffs.report_to_owner`). It marks no trigger answered. A second send fails with
  `completion_already_reported`, a send elsewhere with
  `completion_report_origin_only`. The send is reserved on the outbox row
  before the gateway call, so a run that fails or retries after a send (even
  an uncertain one) never sends again. A run that ends without sending is
  retried up to 5 times, unless it called `openwa_stay_silent`: that closes its
  unsent rows as `silenced` (no retry), and a later send in that run fails with
  `completion_silenced`.
- A task that stays blocked (for example its blockers change) is reported
  once; it is reported again only after it leaves `blocked` and is blocked
  again.
- When every child of a conversation issue has such a handoff, the generic
  `issue_children_completed` wake for that conversation is skipped, so the
  agent gets one turn per change. A child created on the board without a
  handoff keeps the generic wake.

## Cards waiting on an owner

A card an agent asks a person to decide (`ask_user_questions`,
`request_confirmation`, `request_checkbox_confirmation`, `suggest_tasks`,
`request_item_verdicts`) never reaches WhatsApp by itself: only chat-bound
publications do, and OpenWA is excluded from those. Instead, when the card is
created with resolver policy `human_only` by an agent, and its payload carries
no governed action (`toolAction`, `secretProposal`, `connectionAuthorization`,
`openwaApprovalRequestId`) and is not `destructive`, the same transaction stages
one `chat_actions` row (`kind = openwa_pending_card`) per active OpenWA
endpoint and notifies that lane. A card addressed to a specific person
(`addresseeUserId`) goes only to that person's own chat, and only when they are
a current owner of the endpoint; otherwise it stays with its addressee in
Wardmote. A `request_confirmation` that an open autonomy window will accept at
once is not staged.

- The wake goes to the owner's approval chat, the same target `session_health`
  uses: the owner's self-chat in `owner_number` mode, otherwise the most
  recently active DM with a current owner, matched by phone or LID. Cards on
  any issue of the company reach that chat, whether or not the issue came from
  WhatsApp. When no such conversation exists the card stays in Wardmote, no
  row is staged, and the server logs `OpenWA owner card has no owner
  conversation`.
- Issue privacy applies to the reader of that chat. The card is staged only when
  the endpoint agent, acting for every owner who reads the chat (the chat's own
  owner in a DM, every current owner in `owner_number` mode), may read the
  issue. The check runs again when the wake is dispatched and when the wake event
  is built, so a card on an issue that became unreadable is dropped
  (`openwa_pending_card_unreadable`) and never reaches the prompt.
- Cards for one chat are batched: a new card joins the chat's not yet dispatched
  action (up to 10 cards), and an action is dispatched 60 s after it was staged,
  so a burst of cards costs one agent run and one WhatsApp message.
- The assigned agent wakes once with event `pending_card` (class `other`)
  in a system comment on the conversation issue. The wake
  event's `pendingCards` lists each card still pending at run start (card id,
  kind, issue, link, requester, prompt, options, questions); a card answered
  between staging and the run is dropped. The guidance tells the agent to send
  one message giving each card's question, its options with the recommended one
  first and the task link, and to never answer a card itself.
- The owner answers in that chat. The reply starts an ordinary owner run, and
  the agent submits it with `wardmoteAnswerDecisionForOwner` as usual.
- A card already resolved before the wake is settled as
  `openwa_pending_card_resolved` without a wake. A wake that fails to dispatch
  is retried with a growing delay, up to 5 attempts.

## Troubleshooting

| Symptom | Code | Action |
| --- | --- | --- |
| Setup or reconnect returns 503 "could not reach the OpenWA gateway" | `openwa_gateway_unreachable` | Start the gateway or fix the network path. Do not replace credentials: the stored keys are kept. Tools report 503 `gateway_unavailable`. |
| 422 "OpenWA rejected the API key" | `openwa_credentials_invalid` | Copy an active operator key from the OpenWA dashboard. |
| 422 viewer role / not allowed to read sessions | `openwa_key_role_insufficient`, `openwa_credentials_scope` | Use an operator key scoped to the agent's session. |
| 422 "restricted to selected chats" | `openwa_key_chat_scoped` | Create a key with `allowedSessions` only and no `allowedChats`. |
| 422 "blocks messages:send, …" | `openwa_key_capability_denied` | Create an operator key whose `deniedPermissions` leaves sending, reading messages and chats, events and sessions allowed. The health card shows the same text as a gateway error when a key is changed after setup. |
| 422 admin key invalid | `openwa_admin_key_invalid` | Use an unscoped admin key, or leave it empty. |
| 422 adapter cannot sign run tokens, or endpoint in Attention after an agent change | `openwa_agent_adapter_unsupported` | Choose an agent with a supported adapter, then reconnect. |
| 409 when connecting | `chat_bot_identity_in_use`, `chat_bot_identity_changed` | The session or number belongs to another channel, or reconnect targets a different gateway/session; free it or create a new channel. |
| 502 unexpected response | `openwa_invalid_response` | Check the gateway version and logs. |
| Attention "OpenWA restriction: …" | `session_health` audit | WhatsApp restricted the number. Stop sending, review pacing, wait for expiry; the health card shows the kind and expiry. Tools report 409 `session_not_ready` while the session is not ready; while WhatsApp Web reloads its page (gateway 409 `ENGINE_PAGE_RELOADING`) the error also carries `retryAfterSeconds`. |
| Tool error `unavailable_on_engine` (422) | gateway 501 | The active engine does not implement the operation. It is not retried; use another operation. |
| Tool error `unavailable_without_admin_key` (422) | | Save an unscoped admin key, or avoid the operation. |
| Tool error `gateway_admin_disabled` (403) | | Raise **Gateway admin tools** to `read` or `full`. |
| Tool error `retry_after` (429) with `retryAfterSeconds` | `pacing: true` when the gateway paced the send | WhatsApp throttling; the agent retries with the same `idempotencyKey` after the delay. The health card then shows Pacing Observed. |
| Approval returns 409 | `already_resolved` | Another owner or surface resolved it first; the list refreshes with the winner. |
| Approval returns 403 | | Only current owners may resolve; add and link your number under Settings → Owners. |
| Tool error `owner_decision_unclear` (409) | `decision` in `details` | The owner's latest decisive message about the request does not open with a matching approval or refusal word (or an unquoted reply was ambiguous between several requests); the agent keeps the request pending, answers the owner, and resolves after a clear reply. |
| Tool error `owner_only` | | The action needs an owner-class run: audit reads, own-session stop/logout/delete, handoff of non-owner triggers, configuration from WhatsApp. |
| Tool error `reply_denied` (403) | category in `details` | The reply policy needs an owner grant; the agent asks with `openwa_request_approval`. |
| Tool error `secret_issuing_operation` (403) | | A person issues keys, pairing codes and QR codes in the channel's Settings (Gateway management) or the OpenWA dashboard. |
| 409 `openwa_own_session_confirmation_required` | | The board tried to stop, log out, force-kill or delete the agent's own session; tick the acknowledgement and confirm. |
| Tool error `number_not_on_whatsapp` / `quote_unresolvable` (422) | | The number is not registered, or the quoted message is not in that chat. When WhatsApp rejects the quote of one of the run's visible pending triggers (revoked or deleted), the server resends once without the quote under the same action and returns `quoteDropped: true`. |
| Audit `run_failed` | `retry_failed`, `send_uncertain`, `approval_event` | A run and its automatic retry both failed, or a failed run was not retried because a reply may already have gone out or it answered an approval; the listed triggers are unanswered. Check the run log and the chat, then reply or ask the person to resend. |
| Tool error `chat_inactive` (403) | | In `owner_number` mode only chats enabled in Settings are visible. |

Diagnostics use the endpoint's Audit tab, company activity and run records.
