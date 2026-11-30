# OMP compatibility

Wardmote runs agents through the `omp_local` adapter, which starts `omp --mode rpc` (or
`--mode json -p`) and layers a per-run settings overlay and a tool-guard extension on top.
The adapter requires OMP 18.1.16 or newer (`OMP_MIN_VERSION`, context management).

## Verified against 19.3.0 (2026-11-30)

Checked on the host that runs Wardmote (`omp 19.3.0`), plus the packed
`@oh-my-pi/pi-coding-agent@19.3.0` source and changelog back to 19.0.0:

- Every `--flag` the adapter passes (`--mode`, `--system-prompt`, `--append-system-prompt`,
  `--approval-mode`, `--config`, `--extension`, `--plugin-dir`, `--hook`, `--tools`,
  `--skills`, `--session-dir`, `--resume`, `--max-time`, `--plan-yolo`, `--no-pty`, and the
  rest) is listed by `omp --help`.
- Every setting key the adapter writes to the overlay (`advisor.enabled`,
  `prewalk.enabled`, `lsp.enabled`, `skills.enabled`, `task.maxRecursionDepth`,
  `compaction.experimentalContextManagement`, `omitThinking`, `retry.modelFallback`,
  `retry.baseDelayMs`, `retry.fallbackRevertPolicy`, `retry.fallbackChains`) exists in
  `omp config list`.
- The subcommands the adapter shells out to still answer: `omp config get modelRoles --json`,
  `omp config list --json`, `omp models --json`, `omp usage --json`, `omp bench`.
- RPC: `omp --mode rpc` answers `ready` with `protocolVersion` 1 and `supportedProtocolVersions` [1, 2]; the adapter negotiates 2 (`RPC_PROTOCOL_VERSION`). The commands the adapter sends (`abort`, `get_state`, `negotiate_protocol`, `prompt`, `steer`) are unchanged between 19.1.1 and 19.3.0; the only RPC addition is `clear_context`.
- None of the 52 saved `omp_local` agent configurations uses a setting that 19.x removed or
  renamed (`tools.speculativeExecution.*`, `tools.xdev*`, `display.hideToolActivity`,
  `providers.fetch: native|trafilatura|lynx`). The five keys they do set
  (`bash.enabled`, `tools.approval`, `browser.enabled`, `retry.maxRetries`,
  `defaultThinkingLevel`) all exist in `omp config list`.

## 19.x changes that reach Wardmote

| OMP change | Effect on Wardmote |
| --- | --- |
| 19.1.0 replaces `xd://` tool devices with tool commands run inside `bash` | A tool command still raises its own `tool_call` event under its own name, so the read-only gate sees it. The `write` carve-out for `xd://` paths stays because the 18.x hosts still dispatch tools through it, but only for a bare device name (`xd://<tool>`): 19.3.0 `write` strips a `<prefix>:` in front of `conflict://` before it checks the target (`recoverConflictUriPrefix`, then `assertWriteTargetAddressable`), so `xd://a:conflict://1` would reach the conflict handler and could rewrite a file that holds conflict markers; the gate rejects any `:`, `/`, `?` or `#` after the device name. |
| 19.1.0 `ask` is one HTML-form `form` request over RPC | The adapter does not answer UI requests. `ask` is interactive-only and no recorded run in the last five days called it. |
| 19.3.0 `bash` and eval `sh` no longer accept `cwd` | Agents start in the session directory and use `cd <path> && …`. Nothing in the adapter passes `cwd`. |
| 19.3.0 stops importing other agents' configuration | Project discovery is limited to MCP servers, skills, commands and `.claude/CLAUDE.md`. Wardmote injects its own skills and instructions, so nothing changes for runs. |
| 19.2.1 `--no-tools` refuses `--extension`, `-e`, `--hook` and `--trusted-extension` ("--no-tools cannot be combined with --extension…") and loads no extensions, MCP, LSP or memory | Wardmote always passes its own MCP and tool-guard extensions, so a run of an agent with **Disable default tools** (`noTools`) does not start on 19.2.1 or newer. The toggle hint says so; limit tools with the tool allowlist (`tools`). The only saved agent with the toggle on is terminated. |
| 19.3.0 adds `gitlab` as a built-in tool | The read-only profile allows its read operations and blocks the rest, like `github`. |

## Subagents are off

`omp_local` never starts OMP subagents. Parallel and delegated work goes through Wardmote child
issues (`wardmoteCreateChildIssue`) or new issues (`wardmoteCreateIssue`). The run's system
prompt says so, and the tool guard refuses the calls below with the same instruction.

| Surface | Closed by | Checked |
| --- | --- | --- |
| `task` tool | The overlay pins `task.maxRecursionDepth: 0`, so OMP never registers it; the guard also refuses it | `task` is listed without the overlay and missing with it on 19.3.0 (PC), 18.20.0 (lab0) and 18.18.6 (integron) |
| `vibe_spawn`, `vibe_send` | Only registered by interactive `/vibe`, never over RPC; the guard refuses them anyway | `createVibeTools` is wired from `activateVibeTools` in `interactive-mode.ts` only (19.3.0) |
| Fabric `agents.run`, `spawn`, `create`, `handoff`, `ask`, `tell`, `steer` and the other agent-risk members, `workflow.agent` (and the bare `agent`), `council.run`, `rlm.query`, `mesh.publish`, `put`, `delete` | The guard refuses a `fabric_exec` program that calls them (strings, comments and template text are ignored, so a local `agents` array or a comment body is fine). The run env also pins `OMP_FABRIC_DEPTH` to `Number.MAX_SAFE_INTEGER`, so `AgentManager.spawn` throws `Fabric agent depth limit reached` even when the program reaches `agents` some way the guard cannot read | Fabric 1.28.1 (PC) and 1.27.2 (lab0): depth unset or 2 reaches the next check, depth 3 and the pinned value are refused. Integron has no Fabric |

Left open on purpose: `agents.list`, `wait`, `status`, `log` and the other read members,
`workflow.phase`, `log`, `item`, `event`, `configure`, and `mesh.read`, `get`, `list`,
`members`, `self` start nothing and only report; `workflow.parallel`, `workflow.pipeline` and
the bare `parallel` and `pipeline` are plain promise pools inside the guest and never reach
`AgentManager`, so a program that only fans out reads or MCP calls keeps working. OMP has no `hub` or `delegate` model tool in
18.18.6, 18.20.2 or 19.3.0 (`hub` is a slash command). A shell command that starts another
`omp` process is not blocked: the overlay reaches only the run's own process through `--config`,
so that child keeps its `task` tool, and only its Fabric agents stay off through the inherited
`OMP_FABRIC_DEPTH`. It stays open because the 49 `omp -p` and `--mode` calls from agent shells
in 7 days were probes and smoke runs of Fabric.

The guard is a policy aid, not a sandbox. Indirect access to `agents` (`agents['run']`, an alias,
destructuring, `tools.call({ ref: 'agents.run' })`) passes the guard and is refused by the pin,
with Fabric's own message. A durable Fabric resident host that was already running before the
pin existed does not carry it ([INFERENCE], not reproduced; no durable agent ran in the last 7
days): stop such hosts when deploying.

Cost of the pin: every command an agent runs inherits `OMP_FABRIC_DEPTH`, and the OMP Fabric
suite constructs `AgentManager` without clearing it. Run that suite as
`env -u OMP_FABRIC_DEPTH bun --bun node_modules/vitest/vitest.mjs run` (measured on Fabric
1.28.1: `agent-cwd` and `actor-manager` pass 74 of 74 without the variable and fail 33 with it,
all with `Fabric agent depth limit reached (3)`).

## Other hosts

Integron runs 18.18.6 and lab0 runs 18.20.2. Both are above the minimum and nothing in this
record requires a change on them. The read-only gate behaves there exactly as before: 18.x
dispatches tools through `write xd://<tool>`, so that carve-out stays (a measured loss of read
tools for `read_only` runs on those hosts would be the price of removing it). Moving the hosts
to 19.x is a host upgrade, not a Wardmote change.
