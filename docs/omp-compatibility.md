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

## Other hosts

Integron runs 18.18.6 and lab0 runs 18.20.2. Both are above the minimum and nothing in this
record requires a change on them. The read-only gate behaves there exactly as before: 18.x
dispatches tools through `write xd://<tool>`, so that carve-out stays (a measured loss of read
tools for `read_only` runs on those hosts would be the price of removing it). Moving the hosts
to 19.x is a host upgrade, not a Wardmote change.
