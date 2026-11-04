# DH-9 evidence

Investigated on 2026-11-04. Paths are written as placeholders: `<scratch>` is a scratch folder outside this repository and outside `~/.archon`, `<home>` is the user profile. Run ids below belong to scratch Archon homes and were deleted with them; they appear only to tie outputs to commands.

## Upstream state

| Project | Repository | Default branch head checked | Latest release | Harness version |
|---|---|---|---|---|
| Archon | [coleam00/Archon](https://github.com/coleam00/Archon) | `dev` at `755cfad79ac8c66b03768479fcf7acdcab8691a3` (2026-11-03) | v0.13.2, `b8d01782fac602231a95685dabf42cc0edb0f1c1` (2026-10-29) | 0.13.2 (harness.lock.json), same as latest |
| Backlog.md | [MrLesk/Backlog.md](https://github.com/MrLesk/Backlog.md) | `main` at `3a296c0f6f949b31e458b849b9617702c56c1023` (2026-10-29) | v1.55.3, `0cf4fdbc70020327f4366a29d3f405f83d180301` (2026-10-23) | 1.55.3 (docs/capabilities.md), same as latest |

Archon `dev` is 2913 commits ahead of v0.13.2 (merge base = the v0.13.2 tag commit). For every Archon root cause below, `git diff v0.13.2 755cfad79ac8 -- <causal files>` was run; where it is empty the release binary ran the same code as head, so no source run at head was needed. Backlog.md `main` is 15 commits ahead of v1.55.3; candidate 6 was reproduced on both.

## Setup

- Platform: Windows 11 Pro x64 (10.0.26300), Git Bash (bash 5.3.15), git 2.56.0, curl 8.22.0, gh 2.101.0, node 24.19.0.
- Archon: official release binary v0.13.2 `archon-windows-x64.exe` from <https://github.com/coleam00/Archon/releases/download/v0.13.2/archon-windows-x64.exe>, sha256 `2ff11d7607a7b51df3ab03ced7bb22ff8dbc177db2dd4cb2de86bf7a3b1e91da` (matches the release digest and harness.lock.json). Stored at `<scratch>/bin/archon-0.13.2/` and always called by that absolute path, or by `<scratch>/pathbin/archon`, a two-line script that execs that path (used for replays so text commands run as written). No `archon` is on the user PATH (`which archon` finds nothing).
- Backlog.md: official release binary v1.55.3 `backlog-bun-windows-x64.exe` from <https://github.com/MrLesk/Backlog.md/releases/download/v1.55.3/backlog-bun-windows-x64.exe>, sha256 `bd3d4a43db0d2494c855afc23e340d61ee751a2c27a3bc24a6df7aaa153e427f` (matches the release digest). Head ran from source with Bun 1.4.4.
- Bun 1.4.4 from the release zip <https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/bun-windows-x64.zip>, sha256 `cd2c0fccc78f3ede1f50ca827a15f063eda13d4d150a3d0674f4f6e323d864a5` (matches the release digest). No remote install script was run.
- gitleaks 8.30.1 from <https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_windows_x64.zip>, sha256 `d29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e` (matches the release digest).
- Isolation wrapper `<scratch>/scripts/iso.sh <dir> <command…>`: unsets every `ARCHON_*`, `CLAUDE_*`, `CODEX_*`, `OPENAI_*`, `ANTHROPIC_*` variable and `DATABASE_URL`, `GH_TOKEN`, `GITHUB_TOKEN`; sets `HOME` and `USERPROFILE` to `<dir>/home`, `ARCHON_HOME` to `<dir>/archon-home` and `GIT_CONFIG_GLOBAL` to a scratch gitconfig (user `Example User <user@example.com>`). Every Archon, Backlog.md and Bun command ran through it. Homes used: `ARCHON_HOME=<scratch>/h/v0132/archon-home` (candidates 2–5, 9), `<scratch>/h/v0132-serve/archon-home` (candidate 7), `<scratch>/replay/c<label>/h/archon-home` (text replays), `<scratch>/h/bl-1553`, `<scratch>/h/bl-head` (candidate 6).
- Proof of the active home: every Archon run printed its transcript under the scratch home, for example `[workflow] Transcript: <scratch>\h\v0132\archon-home\workspaces\_local\demo\logs\db0e98f2-….jsonl`; `serve --download-only` wrote to `<scratch>\h\v0132-serve\archon-home\server\0.13.2\`; `provider add codex` installed to `<scratch>\h\v0132-serve\archon-home\plugins\archon-provider-codex.exe`.
- Web UI: `archon serve --port 3191` only. The harness server on port 3090 was not touched (`GET http://127.0.0.1:3090/api/health` answered 200 after all scratch servers were stopped).
- Scratch projects: fresh `git init` repositories under `<scratch>/proj/` and `<scratch>/replay/c<label>/work/`, with a local bare repository as `origin` where worktree isolation needs a remote.
- No model was called: every workflow run was bash-only. Candidate 7's Codex workflow was only parsed, never run.

## Isolation

- Before/after listing of `~/.archon` (entry names to depth 5, excluding `web-dist`, `cache` and plugin internals): 139 entries before (2026-11-04T01:56Z), two added after: `workspaces/_local/dev-harness/logs/4aecfea7-….jsonl` and `…/bc9c4319-….jsonl`, both in the `dev-harness` project of the harness's own live runs. Neither id is a scratch run id.
- The 47 run ids in the two scratch databases (`select id from remote_agent_workflow_runs`) were looked up read-only (`sqlite3 -readonly`) in `~/.archon/archon.db`: 0 matches. `remote_agent_codebases` there has no path under `<scratch>`; its only path containing "scratch" belongs to a codebase created on 2026-11-02, before this task.
- Scratch processes were stopped by executable path (`Get-CimInstance Win32_Process` filtered to `<scratch>`), never by name, so the harness's `archon` and `archon-server` processes were left running.

---

## Candidate 1

- Upstream: coleam00/Archon, v0.13.2 (`b8d01782`) and `dev` `755cfad79ac8`.
- Duplicate search (2026-11-04, `gh search issues --repo coleam00/Archon --include-prs <q>`): "loop iterations graph", "loop node iteration UI". Matches: [#1014](https://github.com/coleam00/Archon/issues/1014) "feat(web): inspect individual loop iteration output and tool activity" (open, 2026-04-09) and [#5343](https://github.com/coleam00/Archon/issues/5343) "Web UI: show a run's live node state in the graph" (open, 2026-11-03, observed on v0.13.2).
- Reproduction: not repeated. #5343 already records the behaviour on v0.13.2: the only graph is the builder's, it takes no run state, and a `loop_group` draws as one box while the events name each body node. #1014 covers inspecting each iteration's output.
- Root cause (from #5343, consistent with the source): the console graph is drawn from the workflow definition, not from run state.
- Harness impact: the harness unrolls its review rounds into visible round nodes (`hb_rounds`, docs/capabilities.md) so the graph shows each round.
- Disposition: **existing report, link only** — complete. The two reports cover the behaviour and the desired outcome; there is no new evidence to add.

## Candidate 2

- Upstream: coleam00/Archon, v0.13.2 and `dev` `755cfad79ac8`.
- Duplicate search (2026-11-04): "approval approver who approved", "approved_by approval identity". No report asks for the approver's identity. Related: #2454, #3651, #2907 (run ownership and authorization).
- Evidence at `dev` `755cfad79ac8` (identical in v0.13.2):
  - [`.archon/direction.md` L32](https://github.com/coleam00/Archon/blob/755cfad79ac8c66b03768479fcf7acdcab8691a3/.archon/direction.md#L32) (§user-owns-policy): the engine "does not decide who answers a pause … the engine records which surface an answer came through (CLI, web, a chat platform, the API) and when, as facts, never as rules, and never judges whether a person or an agent answered".
  - `packages/workflows/src/schemas/record-surface.ts` L3–L8: the recorded surface "never names or classifies who acted".
  - `packages/core/src/operations/workflow/approve.ts` L197–L205, L235–L244, L278–L285: `approval_received` data is `{ via, occurrence, decision, comment }`; the `actor` argument is used only for `ctx.assertMayAct`. A CLI actor is `{ kind: 'operator' }` (`packages/core/src/operations/run-authorization.ts` L4), which has no identity.
  - `packages/docs-web/src/content/docs/guides/approval-nodes.md` L14–L15: "Archon does not route the question or care who answers".
  - `archon workflow approve --help` (v0.13.2): `--comment <text>  Comment to attach to the approval`, which is stored in `approval_received.data.comment`.
- Harness impact: the harness decides approval from its own review files (`components/workflows/.shared/gate.mjs` L135–L142), not from an Archon approver field.
- Disposition: **not filed** — complete. Recording who approved conflicts with Archon's documented product direction (§user-owns-policy), and CONTRIBUTING.md says proposals that conflict with `direction.md` are closed. A CLI caller can already attach its identity with `--comment`.

## Candidate 3

- Upstream: coleam00/Archon, reproduced on v0.13.2 (`b8d01782`); causal files unchanged at `dev` `755cfad79ac8` (`git diff v0.13.2 755cfad79ac8 -- packages/workflows/src/exec-environment.ts packages/workflows/src/workflow-variables.ts` is empty).
- Duplicate search (2026-11-04): "base commit variable bash node", "starting commit variable workflow", "run start commit variable", "checkout_baseline variable". No match. Nearest: #4917 (user-controlled variables), #4716 (large inline references), #3746 (commit attribution) — none about the run's start commit.
- Setup: v0.13.2 binary above, `ARCHON_HOME=<scratch>/h/v0132/archon-home`, worktree isolation with a local bare `origin`, no Web UI.
- Reproduction (first run, then the exact text replayed in `<scratch>/replay/c3/`, see review.md): the workflow in texts/candidate-3.md. Observed in the first run (run `a1ed79e5-…`): run start `0b1989e1…`; `change` output `3798eafc…`; `later` output `node start: "commit":"3798eafc…"` and `no run start commit variable`; `checkout_baseline.commit` `0b1989e1…`.
- Root cause: `buildExecNodeEnvironment` ([`packages/workflows/src/exec-environment.ts` L39–L64](https://github.com/coleam00/Archon/blob/755cfad79ac8c66b03768479fcf7acdcab8691a3/packages/workflows/src/exec-environment.ts#L39-L64)) gives bash and script nodes `ARTIFACTS_DIR`, `STATE_DIR`, `LOG_DIR`, `ADOPTED_RUN_DIR`, `WORKFLOW_ID`, `BASE_BRANCH`, user variables, `TYPED_ARTIFACTS_FILE`, `ARCHON_RUN_ENV_KEYS` and `ARCHON_NODE_EXECUTION`; `substituteWorkflowVariables` ([`packages/workflows/src/workflow-variables.ts` L95](https://github.com/coleam00/Archon/blob/755cfad79ac8c66b03768479fcf7acdcab8691a3/packages/workflows/src/workflow-variables.ts#L95)) has no token for it either. The condition: no input of either function carries the run's `checkout_baseline`; the only commit a node gets is its own `invocation.checkoutStart` inside `ARCHON_NODE_EXECUTION`, which moves once an earlier node commits.
- Harness impact: the harness reads the run's start commit afterwards from `workflow get` (`checkout_baseline.commit`, src/archon.mjs L70) and passes base commits to nodes itself.
- Disposition: **issue published** (feature request) — chosen; pending until the coordinator's approval and publication (plan step 6).

## Candidate 4a

- Upstream: coleam00/Archon, reproduced on v0.13.2; causal file unchanged at `dev` (`git diff v0.13.2 755cfad79ac8 -- packages/cli/src/commands/workflow-run-output.ts` is empty).
- Duplicate search (2026-11-04): "paused exit code", "paused run exit code 0". No match.
- Setup: v0.13.2 binary, `ARCHON_HOME=<scratch>/h/v0132/archon-home`, worktree isolation, no Web UI.
- Reproduction: workflow `pause-demo` (bash node, `wait: { form: approval }`, bash node); `archon workflow run pause-demo; echo "exit=$?"` printed `[first] Completed`, `[review] Started`, `Workflow paused — waiting for approval.` and `exit=0` (run `db0e98f2-…`).
- Root cause: `presentRunResult` ([`packages/cli/src/commands/workflow-run-output.ts` L148–L190](https://github.com/coleam00/Archon/blob/755cfad79ac8c66b03768479fcf7acdcab8691a3/packages/cli/src/commands/workflow-run-output.ts#L148-L190)): when `'paused' in result` and there is no `waitCursor`, it prints the pause and returns; only the failure branch throws `WorkflowRunFailedError`, so a paused run exits like a completed one.
- Documentation: the CLI reference says foreground `workflow run` has an exit code that "follows execution success or failure" (cli.md L645–L646), and for `workflow wait` "Exit codes describe the command, not the run" with `0` for a run that "awaits a response" (cli.md L903–L907). A pause is neither failure nor an error of the command.
- Harness impact: the harness reads the status and maps `paused` explicitly (src/archon.mjs L66).
- Disposition: **not filed** — complete. The behaviour is the documented contract (exit codes describe the command; status is data), and the status is reliably available from `archon workflow get <run-id> --json` straight after the command exits (see 4b). A request to change it would contradict the documented design without new evidence.

## Candidate 4b

- Upstream: coleam00/Archon, checked on v0.13.2.
- Duplicate search (2026-11-04): "status running after completed workflow get". Related but different: #3544 (stage reset on resume shown as completed, fixed by #3611), #3663 (`workflow wait` after a detached resume).
- Setup: v0.13.2 binary, `ARCHON_HOME=<scratch>/h/v0132/archon-home`, no Web UI. Repetition count fixed in advance at 20 per mode.
- Reproduction: `<scratch>/scripts/c4b.sh` runs `archon workflow run quick-demo` (one bash node), takes the run id from its output and immediately runs `archon workflow get <id> --json`, 20 times with `--no-worktree` and 20 times with worktree isolation. Result: 40 of 40 reported `"status": "completed"`, exit code 0 each time.
- Root cause: not identified. The foreground path writes the terminal status before `presentRunResult` reports it; no window was observed.
- Harness impact: the harness polls `workflow get` for up to 60 s while the status is running, pending or queued (`settle()`, src/archon.mjs L163).
- Disposition: **not filed** — complete. Not reproducible on the current release (0 of 40), and the cause was not found.

## Candidate 5

- Upstream: coleam00/Archon, reproduced on v0.13.2; causal file unchanged at `dev` (`git diff v0.13.2 755cfad79ac8 -- packages/cli/src/commands/workflow-node-summaries.ts` is empty).
- Duplicate search (2026-11-04): "workflow get output preview", "outputPreview full output", "outputPreview 200", "node output full json". No match. #2359, #2365, #2414 introduced the verbose node summaries; #2392 covered skip reasons; #4096 removed an unused console preview. None asks for the full output.
- Setup: v0.13.2 binary, `ARCHON_HOME=<scratch>/h/v0132/archon-home`, `--no-worktree`, no Web UI.
- Reproduction (run `1f265b36-…`, then the text replayed): node `big` prints 5000 `x`. `workflow get --json` (not verbose) has no node list; `--json --verbose` gives node `big` with keys `nodeId,state,startedAt,durationMs,outputPreview,execution` and an `outputPreview` of 203 characters (200 `x` and `...`); `--json --verbose --events` gives `node_completed` with `data.node_output` of 5000 characters; the transcript from `workflow logs` holds only a 2000-character `stdout_tail` (2006 `x` in the whole transcript).
- Root cause: `outputPreviewOf` ([`packages/cli/src/commands/workflow-node-summaries.ts` L101–L104](https://github.com/coleam00/Archon/blob/755cfad79ac8c66b03768479fcf7acdcab8691a3/packages/cli/src/commands/workflow-node-summaries.ts#L101-L104)) returns `rawOutput.slice(0, 200)` plus `...` when longer, and both summary builders use it (L215, L274); the `NodeSummary` type has no field for the full output. The CLI reference calls `--events` "not the recommended integration surface" (cli.md L792–L793).
- Harness impact: the harness reads node results from `outputPreview` (src/archon.mjs L69, L229, L245), so a review verdict must appear in the first 200 characters.
- Disposition: **issue published** (feature request) — chosen; pending until the coordinator's approval and publication.

## Candidate 6

- Upstream: MrLesk/Backlog.md, reproduced on v1.55.3 (release binary) and on `main` `3a296c0f` from source. `saveConfig` and `serializeConfig` have no changes between v1.55.3 and `main` (the 15 commits touch other parts of `operations.ts`).
- Duplicate search (2026-11-04, `gh search issues --repo MrLesk/Backlog.md --include-prs <q>`): "config unknown keys dropped", "config.yml custom keys removed", "config preserve unknown", "config set removes key", "config.yml comments removed", "saveConfig". No report about the config file. Related: [#918](https://github.com/MrLesk/Backlog.md/issues/918) (task frontmatter, fixed by BACK-747, PR #1125) and [#1091](https://github.com/MrLesk/Backlog.md/issues/1091) (documents and decisions, BACK-748, PR #1119), both in v1.55.3. The project's own backlog records the config behaviour in archived task BACK-746 ("Today a config key Backlog does not know is itself removed by the next config save"); BACK-747 records the maintainer's decision of 2026-10-18 to preserve all unknown keys instead of configured ones, which superseded BACK-746. No open task or issue covers the config file.
- Setup: Backlog.md 1.55.3 binary, `HOME=<scratch>/h/bl-1553/home`; head: `bun <scratch>/src/backlog-md/src/cli.ts` after `bun install --frozen-lockfile`, `HOME=<scratch>/h/bl-head/home`. No Archon involved.
- Reproduction: the commands in texts/candidate-6.md, in fresh folders. Output on 1.55.3 and on head (version `0.0.0` from source) identical:

  ```text
  Set maxColumnWidth = 25
  6c6
  < max_column_width: 20
  ---
  > max_column_width: 25
  16,17d15
  < # Settings for our release tooling
  < release_channel: "beta"
  ```

- Root cause: `saveConfig` ([`src/file-system/operations.ts` L2277–L2291](https://github.com/MrLesk/Backlog.md/blob/3a296c0f6f949b31e458b849b9617702c56c1023/src/file-system/operations.ts#L2277-L2291)) writes `serializeConfig(normalizedConfig)` ([L2438–L2480](https://github.com/MrLesk/Backlog.md/blob/3a296c0f6f949b31e458b849b9617702c56c1023/src/file-system/operations.ts#L2438-L2480)), which emits one line per known `BacklogConfig` field and nothing else; the existing file content is not read. Callers: `src/cli.ts` L5781 (`config set`), `src/server/index.ts` L1554 (web settings), `src/ui/board.ts` L2034, `src/mcp/tools/definition-of-done/handlers.ts` L54, `src/commands/configure-advanced-settings.ts` L33, `src/core/backlog.ts` L1954 (config migration), `src/core/prefix-migration.ts` L123, `src/core/init.ts` L212/L248.
- Harness impact: the harness keeps its own settings in a separate `hb.json` instead of `backlog/config.yml` (components/backlog/task.mjs L226, components/backlog/lib/state.mjs L63).
- Disposition: **issue published** — chosen; pending until the coordinator's approval and publication.

## Candidate 7

- Upstream: coleam00/Archon, reproduced on v0.13.2 with its downloaded server and web UI. Causal files unchanged at `dev`: `git diff v0.13.2 755cfad79ac8 -- packages/core/src/providers/register-host-providers.ts packages/server/src/index.ts packages/providers/src/registry.ts packages/web/src/experiments/console/skills/workflows.ts` is empty; `packages/workflows/src/loader.ts` changed only to pass pack settings (the `unknownProviderError` check is unchanged).
- Duplicate search (2026-11-04): "provider \"Workflow not found\"", "provider add restart server", "provider installed server restart", "registerHostProviders", "provider plugin hot reload", "unknown provider workflow invalid server", "provider not installed serve", "\"is not installed. Add it with\"". No match. Related: #3903 (install and run provider plugins), #3942 (unify provider host registration), #4421 (source checkout provider change).
- Setup: v0.13.2 binary, `ARCHON_HOME=<scratch>/h/v0132-serve/archon-home` (first run) and `<scratch>/replay/c7/h/archon-home` (replay); `archon serve --port 3191`; Codex provider plugin v0.13.2 installed by `archon provider add codex` (sha256 `e033075003a756d005e785e3d6c33199f2c207a9c52eaa17ce637d76ac0ff406`). Servers stopped afterwards.
- Reproduction: commands in texts/candidate-7.md. Before the restart: `archon workflow list` shows `codex-demo` with `Provider: codex`; `GET /api/workflows/codex-demo?cwd=…` returns `{"error":"Workflow file is invalid: Provider 'codex' is not installed. Add it with: archon provider add codex"}`; `GET /api/workflows?cwd=…` lists `hello` but not `codex-demo`, and its `errors` holds the same message. `provider add` printed only the install line, the plugin path and hash, and "This runs code published by coleam00." After the server restart: both endpoints return `codex-demo`.
- Root cause: `packages/server/src/index.ts` L40 runs `await registerHostProviders()` once at module load. `registerHostProviders` ([`packages/core/src/providers/register-host-providers.ts` L14–L34](https://github.com/coleam00/Archon/blob/755cfad79ac8c66b03768479fcf7acdcab8691a3/packages/core/src/providers/register-host-providers.ts#L14-L34)) reads the plugins folder with `loadProviderPlugins(getPluginsPath(), …)` and fills the module-level `registry` map (`packages/providers/src/registry.ts`). No other server code calls `loadProviderPlugins` or `registerProvider`, so the map is not refreshed. Workflow parsing then fails `unknownProviderError` (`packages/workflows/src/loader.ts` L263) for a provider installed later. The console's `getWorkflowGraph` (`packages/web/src/experiments/console/skills/workflows.ts` L81–L87) looks the name up in the list endpoint and throws `Workflow not found: <name>` when it is missing. The console message is taken from this source, not from a browser session.
- Harness impact: `hb` installs the provider and uses the Web UI on port 3090; a server started before the install shows the harness workflows as not found until restarted.
- Disposition: **issue published** (bug) — chosen; pending until the coordinator's approval and publication. Not a pull request: Archon closes pull requests without a linked issue.

## Candidate 8

- Upstream: coleam00/Archon, v0.13.2 and `dev` `755cfad79ac8` (identical declarations).
- Duplicate search (2026-11-04): "codex hooks skills unsupported", "codex capability hooks". No report about the declaration. Related: #3621 (Codex nodes load only named plugins and MCP servers), #2848 (agent-runtime contract).
- Evidence: [`packages/providers/src/codex/capabilities.ts` L8–L12](https://github.com/coleam00/Archon/blob/755cfad79ac8c66b03768479fcf7acdcab8691a3/packages/providers/src/codex/capabilities.ts#L8-L12) declares `hooks: false` and `skills: false`, with the comment "Codex has native filesystem skills, but does not implement Archon's per-node `skills:` list … authors invoke installed skills explicitly with `$skill-name` in the node body". `guides/hooks.md` defines the `hooks:` node field as Claude Agent SDK hooks, "Claude only — other providers warn and ignore `hooks:`". `reference/provider-capabilities.md` L67–L68 lists `hooks:` and `skills:` as node fields. direction.md L106 (§schema-width) names `capabilities.ts` as the source of truth for these node fields.
- Root cause of the premise: the flags describe Archon's per-node `hooks:` and `skills:` fields, which the Codex provider does not implement; they do not declare whether Codex's own hooks (`.codex/hooks.json`) or skills run. Codex's hook trust prompt is Codex behaviour, not Archon's.
- Harness impact: RTK command rewriting through Codex is unavailable (docs/capabilities.md); the harness side is DH-34.
- Disposition: **not filed** — complete. The declaration is accurate for what it declares; no reproduction without model spend would change that.

## Candidate 9

- Upstream: coleam00/Archon, reproduced on v0.13.2.
- Duplicate search (2026-11-04): "workflow definition base branch worktree", "workflow source capture base branch", and `gh search issues --repo coleam00/Archon --include-prs -- "--base" workflow source` (the first form without `--` was rejected by gh as an unknown flag). Related: #3394 (an isolated run reads `.archon/config.yaml` from the worktree's committed content).
- Setup: v0.13.2 binary, `ARCHON_HOME=<scratch>/h/v0132/archon-home`, worktree isolation with a local bare `origin`, no Web UI.
- Reproduction (`<scratch>/scripts/c9.sh`, run `6f02a3ff-…`): `main` has workflow `which-version` printing "definition: one" and `version.txt` = `one`; branch `next` changes both to `two`. From the `main` checkout, `archon workflow run which-version --base next` printed `definition: one` and `worktree file: two`. `checkout_baseline.commit` and `cutFromCommit` are the `next` head; `metadata.workflow_source` records `origin` (the `--cwd` checkout) and a content `digest`.
- Cause: documented. The CLI reference (L284, L353–L376 at `dev`, same text in v0.13.2) says `--cwd` supplies the workflow source and `--base` the worktree cut-from, that "Every run freezes its workflow source when it starts", stored under `workspaces/<project>/workflow-source/runs/<run-id>/` with a content digest on the run row, and that `--workflow-source <path>` reads the workflow from another checkout. On the `dev` line the capture was added by `5b0112d65` "feat(workflows): runs read their workflow source from a copy they own" (2026-08-21); that commit is not an ancestor of v0.13.2 (`gh api repos/coleam00/Archon/compare/5b0112d65...v0.13.2`: `diverged`, ahead 17, behind 600), because releases are squashed. In the release history the freeze text first appears in v0.10.0 (`c8f439a026` "Release 0.10.0 (#3004)", an ancestor of v0.13.2: compare `ahead`, behind 0; the same `cli.md` at v0.9.0 lacks it). The evidence for v0.13.2 is its own `cli.md` (L363) and the v0.13.2 reproduction above, which recorded `metadata.workflow_source`.
- Harness impact: run ef13e79f (DH-20) loaded its definition from the registered checkout while its worktree came from `--base`, so the two came from different releases.
- Disposition: **not filed** — complete. The proposed directions already exist on the current release: each run records and pins the definition it used (`metadata.workflow_source` with digest and capture), and `--workflow-source` loads the definition from a checkout of the base.
