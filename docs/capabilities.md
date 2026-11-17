# Capabilities

Environments tested: Windows 11 (win32-x64), Node 24, Claude Code 2.1.312, Codex CLI 0.165.0, Archon 0.13.2, RTK 1.1.0 (`rtk-oss`, pinned download, and a WinGet build of 1.1.0 on PATH, which the user's Claude hook runs); and Linux x64 (WSL2), Node v24.22.2, where this repository's own runs and `npm test` go.

## Supported platforms

hb supports `win32-x64`, `linux-x64` and `darwin-arm64`: the platforms every pinned tool (Archon, RTK) has a download for. The list comes from the `assets` of the pinned tools in `profiles/default/harness.json`, not from a second list. On any other platform `hb init` prints the list and refuses before it writes `hornbook.json` or adds a remote; `hb apply` refuses after the build and before the release is activated (the build has already written `harness.lock.json`, `.harness/.gitignore` and the build folder); `hb doctor` prints a platform line, warns and gives one next step in place of the `hb tools` steps. Every refusal names this machine's platform, the list and the options: use a machine, VM or container of a supported platform (for example a linux/amd64 container), or ask for the platform to be pinned.

| Platform | State | Evidence or reason |
|---|---|---|
| `win32-x64` | Tested and supported | The Windows rows below: `docs/evidence.md` run ids and `npm test` |
| `linux-x64` | Tested and supported | This repository's own workflow runs and `npm test` run on Linux x64; the guide's [Checked on](guide.md#checked-on) section (2026-11-11, Node v24.22.2, Linux x64 under WSL2) ran every guide command live |
| `darwin-arm64` | Supported, untested | The assets are pinned; nothing has run on macOS |
| `darwin-x64` | Unsupported | The pinned tools have no download for it (an Intel Mac) |
| `linux-arm64` | Unsupported | The pinned tools have no download for it (an ARM Linux machine) |
| `win32-arm64` | Unsupported | The pinned tools have no download for it |

## Support matrix

The rows below are for Windows with the Windows-side evidence; platform rows are in [Supported platforms](#supported-platforms).

| Combination | State | Evidence or reason |
|---|---|---|
| Windows + Codex + Archon worktree runs | Tested and supported | `docs/evidence.md` run ids |
| Windows + Claude Code interactive, `hb-*` skills-directory plugins | Tested for loading with an isolated config; `hb validate` repeats it | Needs the workspace trust dialog in each folder; not yet accepted in this repository |
| Fresh `git clone` + `hb sync` + selftest, Windows default `autocrlf=true` | Tested and supported | Run `867a39cd`, own `ARCHON_HOME` |
| Archon Web UI on Windows | Tested | `hb ui`, port 3090 |
| Build, install, activate, rollback, uninstall in temp projects | Tested | `npm test`, acceptance run |
| Archon + Claude provider | Blocked | `claude auth status` is logged out. Run `claude auth login`, set `archon.provider` to `claude`, rebuild |
| Interactive Codex policy block | Untested in a session | Needs the project trusted in Codex |
| Project `.codex/hooks.json` RTK hook | Untested in a session | Needs `/hooks` trust per hash; Archon has no bypass |
| Portal CLI with AiKA (original Shunt) | Blocked | No Spotify Portal instance, no `portal-cli`, no `jq` |
| Codex plugin-scoped installs | Unsupported | `codex plugin` has no project scope; would change `~/.codex/config.toml` |
| EGM skills on Codex | Unsupported | Upstream forbids skill-only installs; Codex workflow nodes use its persona files |

## Behavior map

| Behavior | Class | Mechanism | Verification |
|---|---|---|---|
| Failed mandatory check blocks later stages | Enforced | Archon bash node failure, `depends_on` | Selftest run with `FAIL` |
| Final gate cannot be skipped by a conditional stage | Enforced | `hb build` gate rules, `trigger_rule: all_done` | `gate rules reject skippable gates` test |
| Harness pinned during development | Enforced | Materialized copies, `hb activate` is the only writer | `candidates and component edits leave the active harness pinned` test |
| Drift detected, including stray files and changed reused skills | Enforced | `hb doctor`, in-run `gate.mjs verify`, `hb run` host check | Drift tests |
| Pin integrity | Enforced | Tamper check on rebuild and update; release tree hash on activate | Lock and release tests |
| Tamper resistance against an agent in a run | Guided | Tamper-evident only: agents have full access; the host check is the verdict | Design decision |
| User files never overwritten | Enforced | Ledger ownership, preflight collision refusal | `install preserves user content`, `a collision refuses` tests |
| A component that supplies a workflow skill cannot be disabled | Enforced | `setComponent` refuses `enabled: false` for a component whose skill is in the release's `archon.workflowSkills`, before writing, naming the component and skill and printing the route; a collision on a project's own workflow skill prints the same route | `test/dh-509-workflow-skill-component.test.mjs` |
| Retry limits | Enforced | Archon `max_iterations: 5`; one fix pass | Runs `b00ec8b6`, `7c1dedf6` stopped at the limit |
| Implementer must produce work | Enforced | `gate.mjs commits` in the loop condition, before every review round, and in verify and final gate | Run `7c1dedf6`; `test/check-reuse.test.mjs` |
| Builds never merge other branches | Enforced | `gate.mjs commits` reads `HB_INTEGRATION_BRANCH`, which `hb run` takes from the task's `integration` field, and refuses a merge, a rebase or fast-forward pull from `origin/<integration>`, a cherry-pick of one of its commits, and a run with no integration branch | `test/gate-commits.test.mjs` |
| A build's own push cannot fail the commit check | Enforced | `gate.mjs commits` counts the commits since the run started, from the start commit in `provenance.json`, not from origin's task branch | `test/gate-commits.test.mjs` |
| A run whose start commit differs from Archon's record is blocked | Enforced | `verifyRun` compares `provenance.json` with Archon's checkout baseline, and blocks a paused run too; the run's start must equal Archon's checkout baseline | `test/run-start-commit.test.mjs` |
| Long run messages reach the workflow intact | Enforced | On a release whose workflow reads the message from a file, hb writes the full UTF-8 message to a temporary file and Archon's recorded message holds its first line cut to 200 characters plus a sha256 pointer; the provenance gate copies and verifies it into `message.md`, and the host check (`verifyRun`) re-reads the recorded pointer and the artifacts copy | `test/run-message.test.mjs`; the live `harness-selftest` with a 100,000-character message from AC #11 |
| A build never pushes; a terminal run is published for a claimed task | Enforced publish, Guided no-push rule | `hb run` publishes a terminal run for a claimed task, a run started without `--task` is never published; a refused publish is retried with `hb run --check <run-id>` once its cause is fixed; explicit `--branch` and `--no-worktree` runs are refused; the implement and fix prompts say never to push | `test/harness-task-no-push.test.mjs`, `test/deliver.test.mjs` |
| No nested orchestrators in workflows | Enforced at build | `archon.workflowSkills` allowlist | `build rejects a skill` test |
| Nested orchestration inside a model's own turn | Guided | Policy text | None; models can ignore it |
| Effective policy in workflow nodes | Guided compliance | Generated `systemPrompt`; the Archon 0.13.2 Codex provider prepends it to the turn input (a static reading of the provider, not a run, not re-checked on the pinned 0.14.0, so `hb doctor` calls the Codex-step cell `unmeasured` there when a Codex step exists, and `absent` when none does), and loop nodes read `.shared/policy.md` | PoC token test; run transcripts; docs/evidence.md (DH-8, DH-93) |
| Effective policy in interactive Claude | Enforced delivery, Guided compliance | `hb-core` `SessionStart` hook delivers the policy core and `policy.append` within Claude Code's 10,000-character limit and names the rest; the build stops over an 8,500-byte budget | PoC; hook fired in worktree and main; `test/dh-777-session-start-size.test.mjs` |
| Effective policy in interactive Codex | Guided | `.codex/config.toml` block; needs trust | Not exercised |
| Lean code | Guided | Ponytail skill and hooks; review node | Review findings |
| Quiet tools | Guided, partly Enforced | Policy; `read-guard` on Claude, in interactive sessions and, for a project that lists it in `archon.workflowPlugins` (the default profile lists it), in Claude workflow steps other than the `implement` loop step and `harness-recheck`'s `review` step, which have none; gate logs to artifacts | `read-guard` test; `test/workflow-plugins.test.mjs`; DH-81 probe runs `bf4d1541` and `8d059c66` |
| `read-guard` in loop steps | Unavailable | Archon ignores `plugins` on a loop step and warns: "'plugins' is not supported on this node type (loop) — it is ignored at run time" (`archon validate workflows`, Archon 0.14.0). `implement` is a loop step, so it carries no `plugins:` line and the guard does not run there; it reaches draft, grill, synthesize, fix and `harness-task` review steps. `harness-recheck`'s `review` step is not a loop step, but it carries no `plugins:` line either, so the guard does not run there. No loop-step run was made | Archon 0.14.0 validate output |
| `read-guard` in a worktree Claude Code does not trust | Gap | Claude Code lists a project's plugins only after a person accepted the workspace trust dialog for the main checkout, under the Claude config folder the runs use; without it a listed plugin fails the step (`Claude plugin not installed: read-guard@skills-dir. Installed: (suppressed)@skills-dir`) instead of running unguarded. The default profile lists `read-guard` because `hb run` and `hb run --preflight` (DH-831) refuse before any model call when the plugin is not enabled or its folder is not pushed | Probe run `b0ddc359`, 2026-11-13 (earlier evidence); `claude plugin list --json`, 2026-11-14 |
| Unsafe commands by agents | Guided | Policy, delivery skill and guides describe safer calls | Documentation |
| RTK command rewriting, Claude | Enforced | User-level `rtk hook claude`, fails open | Existing hook; `rtk gain` |
| RTK rewrites of piped shell calls, Claude steps | Measured, not enforced | `hb doctor` step lines count rewritten calls and piped calls with a rewritten part from each step's own transcript. Run 51e898c4 (DH-14), recounted 2026-11-07: implement had 80 piped calls, 1 with a rewritten part (partly); fix-r1 had 37, 1 with a rewritten part (partly); a source call copied into its own rows is not counted (45 and 39 under the plain row rule, decision record). The RTK row names the version the user's hook runs, 1.1.0 on PATH here; the builds differ (decision record) | `hb doctor` step lines and RTK row; `doctor-evidence` tests |
| Skill rules in prompts | Enforced for inlined steps | `{{skill-rules:NAME}}` inlines the rules of implement, fix and review; plan and groom draft keep their `skills` lists | `skill-text` tests; release build fails on a missing or unlisted skill |
| RTK command rewriting, Codex through Archon | Unavailable | Hooks need per-hash trust that Archon cannot grant | Decision record |
| Design review, fresh context | Enforced | `context: fresh`, `mutates_checkout: false` | Run transcripts |
| Independent review before merge | Enforced in `harness-task` | Review node plus final gate on verdict | Run nodes |
| Spend limits per step, run and day | Enforced, with documented gaps | `limits` in `harness.json`, copied into the release as `.shared/limits.json`. `hb build` gives Claude prompt steps `maxBudgetUsd`; `hb run` refuses a start at the daily limit, cancels a run at its run or daily limit, and blocks a run whose final spend reaches its run limit. Codex and loop steps are not capped inside the step, and runs started outside `hb run` are counted but not stopped | `test/spend-limits.test.mjs`; live probes in the DH-41 run evidence |
| Token and cost visibility | Partly available | Archon token totals; Codex reports no cost or resolved model | `run-record.json`, labelled unknown |
| Shunt I/O delegation | Unavailable | Blocked prerequisites; `read-guard` is a separate substitute | `hb doctor` shows blocked |
| Unsafe shell commands on Claude Code | Opt-in enforcement for listed forms, Guided otherwise | shell-guard | test/shell-guard.test.mjs |
| One authoritative backlog, written by many agents | Enforced | Ledger branch `hb/backlog`; every write is a compare-and-swap push from the pinned task script | `backlog-claims` race test; spike with 4 processes |
| Delivery gates: READY, claim, review, verify, acceptance | Enforced on derived state, tamper-evident | Gates derived from receipts; independence compared by actor id and session; human decisions need a channel | `backlog-ready` and `backlog-flow` tests |
| Identity of who took what | Guided, tamper-evident | `--as` is self-declared; every receipt and ledger commit records it. Rejects, scope changes, releases, resumes and delegations count only from the role that may make them. PO decisions are never recorded from a workflow run | `who` and `history` tests; authority tests |
| Workflow runs cannot write the backlog | Enforced for the task script, tamper-evident otherwise | `hb run` sets `HB_READONLY`, and the task script refuses writes under it. `hb run` also lists any ledger commit made during the run | Read-only test |
| Exclusive task claims and leases | Enforced | Atomic claim push of the receipt and task branch; path-overlap refusal; leases reported, never silently freed | `backlog-claims` tests |
| Grooming report | Enforced, deterministic | Built-in rules plus `backlog-rules` components | `backlog-flow` grooming test |
| Bounded refinement and review loops, visible as rounds | Enforced | `hb_rounds` is unrolled at build time into round nodes, a check after each round and a final node that fails at the limit; all are ordinary Archon nodes. Later rounds also depend on the loop's own dependencies, so a failure before a loop skips every round. Optional `guard_bash` and `continue_after` (set only together, and only in `harness-task`) put `rounds-ok` at the start of each check and the final node, so a failed round stops the loop at once, and make later rounds depend on the previous round's `fix-check` | `hb_rounds` tests, including the real task and groom workflows; probe runs on 2026-11-03 (settling in round 2 skips round 3; reaching the limit fails). The guard path is covered by simulator tests (`test/round-wiring.test.mjs`) and the real gate commands, not by a probe run |
| Run preflight: actor, claim, task-branch release and integration branch checked before Archon starts | Enforced | `preflightRun` in `hb run`: a `--task` run needs a `<host>:<name>` actor (not `harness-adjudicate`); `harness-task` needs the claim, refreshes `origin/<integration>` and refuses when origin lacks it, passes the branch to the run as `HB_INTEGRATION_BRANCH`, and in a worktree origin's `hb/task/<ID>` must hold the active release, else it prints a merge or restart route | `test/run-preflight.test.mjs`, including the printed merge route run for real and the stand-in Archon's recorded child environment |
| Same backlog results on Claude Code and Codex | Tested, with limits | Same script and skill on both hosts. Claude Code output was byte-identical; Codex output was identical in content, but PowerShell re-encoded the redirect, so `--out` now writes the bytes. Sessions used the normal user configs, not isolated homes | Parity check in `docs/evidence.md` |
| Backlog.md compatibility | Tested with 1.55.3 | Same file format; extra fields and sections survive its edits | Fixture test |
| hb stops only the process objects it spawned, within the named limits | Enforced for numbers and objects | `endTree` in both `process-tree.mjs` copies ends a `ChildProcess` and its tree; a number returns false and signals nothing. After a root has exited on Linux it signals only the root's group, while that group exists, never the root pid. `runTimed` ends its own child and, on Linux, that child's group after a timeout or a signal. The test-only `endRecordedPid` in `test/started-pid.mjs` ends a numbered process only with the start time that process wrote about itself, and only while that time still matches | `test/process-tree.test.mjs` cases `a stopped child ends the grandchild it started`, `a number is refused and signals nothing`, the exited-root cases and `the backlog and workflow copies of process-tree.mjs are byte-identical`; `test/gate-stop.test.mjs`; the cleanup of `test/run-cancel.test.mjs` and `test/run-detach.test.mjs`. Limits: on Linux the group id of an exited root, and the one a timed call kills, can be reused once the group is empty; on Windows the descendants of a timed call are not ended |
