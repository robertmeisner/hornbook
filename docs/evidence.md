# Acceptance evidence

Environment: Windows 11, Node 24, Codex CLI 0.165.0 through Archon 0.13.2. Web UI: `http://localhost:3090/console/r/<run id>`. Run history for this repository: `.harness/runs.jsonl` (ignored) and Archon's database.

## Real runs

| Run | Workflow | Release | Host verdict | What it proves |
|---|---|---|---|---|
| `f0fa5c26` | `harness-selftest` | 0.1.0 | passed | Declared stages and gates, first run |
| `5e1d3230` | `harness-selftest` | 0.1.0 | passed | Repeat from the same baseline, same stages |
| `6c96864b` | `harness-selftest` | 0.1.0 | blocked | Deliberately failing check blocks later stages |
| `d090f386`, `3f54f3bf` | `harness-selftest` | 0.3.0 | passed | Repeat with the verdict gate |
| `e4ad082a` | `harness-selftest` | 0.3.0 | blocked | Failing check under the corrected gates |
| `501a562e` | `harness-selftest` | 0.3.0 | blocked | Reject verdict fails the gate |
| `e30f748f` | `harness-task` | 0.2.0 | blocked | Built `hb diff`. Exposed a shell-quoting gate defect |
| `b00ec8b6` | `harness-task` | 0.3.0 | blocked | Bounded loop stopped at 3 iterations. Exposed a conflict with a global instruction |
| `7c1dedf6` | `harness-task` | 0.4.0 | blocked | Gate refused an implementer that committed nothing |
| `05456783` | `harness-task` | 0.5.0 | blocked | Built `.harness/local.json` and `hb sync`. Reviewers found and repaired a real upgrade bug |
| `d123a3f6` | `harness-task` | 0.6.0 | **passed** | Clean run: doctor skill warnings, no human edits, merged as `0e5b13b` |
| `b730ddb3` | `harness-task` | 0.6.0 | blocked | Review repairs A. Remaining findings were out-of-scope migrations; core commit kept by the coordinator |
| `d00361fb` | `harness-task` | 0.8.0 | **passed** | Review repairs B: 11 defects with tests |
| `8b2d769c` | `harness-task` | 0.9.0 | blocked | Review repairs C. Recheck found one narrow new issue; fixed by the coordinator and covered by a test |
| `867a39cd` | `harness-selftest` | 0.9.0 | passed | Fresh clone with default `autocrlf=true`, `hb sync`, own Archon home (since deleted) |
| `4902382d` | `harness-selftest` | 0.10.1 | passed | Final release, gates pass |
| `c0d3b914`, `29153ff8` | `harness-selftest` | 0.10.1 | blocked | Final release, failing check and reject verdict block |

The blocked `harness-task` runs are the harness doing its job on real defects. Each led to a fix recorded in the commit history. Two branches from blocked runs (`e30f748f`, `05456783`) were merged after inspection because the blocks came from harness defects, not from the work.

## Acceptance criteria

| Criterion | Evidence |
|---|---|
| Composed from remote and local | `harness.lock.json`: 4 pinned git sources, 2 pinned release tools, 4 content-hashed local components. Test `composes remote and local components` |
| Works here and in an unrelated project | This repository; disposable `shop-api` with run `e3fc496d` on `hb apply` |
| Idempotent; reproduces locked versions | Second `hb apply` returned `noop: true`. Tests `install preserves user content`, `a pinned lock survives upstream moving` |
| Component change without rewriting the core | `hb component disable read-guard` then a build in `shop-api`; test `disabling a component only needs a manifest change` |
| Editing or building does not change the active harness | `shop-api` stayed on 0.1.0 after candidate 0.2.0; test `candidates and component edits leave the active harness pinned` |
| Develop under one release while producing another | Builder 0.4.0 under active 0.6.0 produced candidate 0.7.0; builder 0.7.0 under active 0.9.0 produced candidate 0.10.0 |
| Failing check blocks progress | Runs `6c96864b`, `e4ad082a`, `501a562e` |
| Repeated runs follow the same stages | Runs `f0fa5c26`, `5e1d3230`; `d090f386`, `3f54f3bf` |
| Substantive task through the harness, inspectable in Archon | Run `d123a3f6`, log, graph and 5 artifacts in the Web UI |
| Update, activation, rollback, uninstall preserve user content | `shop-api`: SHA-256 of `AGENTS.md`, `CLAUDE.md`, `.claude/settings.json`, user skill and `.gitignore` matched after uninstall. `hb update` reported no changes. History: activate, activate, rollback |

## Candidate validation found real bugs

`hb validate` loads every plugin in a real Claude Code session with an empty config against an ESM host. It failed release 0.2.0 on Ponytail's hooks, which static `claude plugin validate` had passed. Archon's validator also caught `budget:` on a loop node, quoted output references and `systemPrompt` on a loop node; warnings now fail validation.

## Exit status through RTK

The independent reviewer confirmed that pinned RTK preserves failing exit codes for failing `git`, `npm test`, `rtk test` and `rtk err` (128, 3, 4, 5). No automated test in this repository covers this.

## DH-2: backlog management and grooming

Work on branch `hb/task/DH-2`, starting from `4b19073`. Releases 0.11.0 to 0.11.4 were activated in this repository; the batch's last release is built from the final commit. The design and its Grill and recheck dispositions are in `docs/designs/DH-2-backlog.md`.

### Acceptance criteria

Criterion 5 was changed by the owner after the batch review (see `docs/backlog.md`).

| Criterion | Evidence |
|---|---|
| 1 Gates refuse and pass | Tests in `backlog-ready`, `backlog-claims`, `backlog-flow` and `backlog-authority`. They cover: <ul><li>the independent-grill rule, adjudication order and a non-PO approval;</li><li>scope change with and without `regrill`;</li><li>reject to a named stage, and rejects, scope changes and resumes from the wrong actor being ignored;</li><li>release and takeover on the same task branch;</li><li>pause, receipts written while paused being ignored, and resume only by a person in the PO or owner role;</li><li>delegation, including the ledger-wide `*` scope, and delegation by the wrong person being ignored;</li><li>self-review, an uncovered task-branch head, and an integration that differs from the review, needing an integration recheck with its findings adjudicated;</li><li>a superseded duplicate claim, and owner acceptance.</li></ul> |
| 2 Versioning | The `task format` test and the normative-edit test. A CRLF-only or whitespace-only save keeps the version. |
| 3 Ledger integrity | Tests catch a hand-made commit, a duplicate id, a force-push, a modified receipt and clock skew. A push refused by the remote is reported as refused, not as contention. |
| 4 Grooming | The determinism test loads a project rule from `.harness/rules`. The builder refuses duplicate rule ids. The `human-summary` rule is tested. |
| 5 harness-groom (as changed) | <ul><li>Final shape, run `d4b489a7` on DH-7 with 0.11.4: rounds 1 and 2 ran, round 3 was skipped and the final gate passed. `hb run` recorded six receipts: two drafts, the round-1 Grill and the round-2 rechecks. It applied the settled proposal.</li><li>The coordinator then adjudicated the three round-1 findings, and Robert answered the owner question and approved in chat, so DH-7 reached READY.</li><li>Earlier shapes: run `c9859315` on DH-3 and run `3ade9888` on DH-6 stopped at the limit, which led to the converging loop. Run `6df1fe33` on DH-6 used the Web UI approval that the owner later replaced.</li></ul> |
| 6 harness-task | <ul><li>Run `5cbf1762` on DH-6 with 0.11.2: round-1 review asked for changes, the fix ran, and the round-2 fresh review approved. Three receipts were recorded, then the coordinator adjudicated, fast-forwarded the task branch and integrated it into `hb/task/DH-2` (`1e78ee5`, 71 of 71 tests). DH-6 reached ACCEPTANCE: its patch-id matched, and its `hb/ledger-tip` stayed untouched.</li><li>Limit: that run used the loop shape before `hb_rounds` unrolling. The unrolled `harness-task` has passed Archon's validator, its expansion test and the bash probe runs, but no real AI run.</li></ul> |
| 7 Parity | Headless Claude Code and Codex sessions ran `list`, `groom`, `who`, `history` and `status` with `--json`. Claude Code's output was byte-identical to a direct run. Codex's was identical in content, but PowerShell 5.1 re-encoded the redirect as UTF-16 with CRLF, so `--out` now writes the bytes. Both sessions used Robert's normal configs, not isolated homes, because isolated homes would have meant copying login credentials. |
| 8 Store safety | `backlog-builder` test: install, a new release, rollback and uninstall leave `backlog/` and the ledger tip unchanged. |
| 9 Migration | `docs/backlog.md` was migrated to `hb/backlog`. DH-1 derives as legacy DONE. DH-2 derives as a legacy claim, now in REVIEW. `hb task verify` passes on this repository's ledger. |
| 10 Rules fidelity | The integration reviewer checked `hb-delivery` and the policy against managed-delivery. The contradictions found were fixed and rechecked: PO decisions from Archon, an agent lifting a pause, and the review base wording. |
| 11 Backlog.md 1.55.3 | `npx -p backlog.md@1.55.3 backlog task list` listed every task. `task edit DH-6` kept every harness field and left the version unchanged. The result was saved through `save` and kept as test fixtures. |
| 12 Multiple agents | Spike: four processes in four clones, three rounds, exactly one winner each time. Tests cover:<ul><li>a four-clone race and a two-worktree race, where the losers are told who holds the task;</li><li>`next` handing out different tasks and skipping held ones;</li><li>path overlap being refused;</li><li>a heartbeat visible from another clone;</li><li>an expired lease being reported but not freed;</li><li>`who` and `history`.</li></ul> |

### Independent batch review

Two actual subagents with fresh context reviewed `4b19073..81385dd`. The core reviewer found 3 blockers and 7 should-fix issues. The integration reviewer found 7 should-fix issues. All were fixed in `e4c35c9`, and both rechecked it. The rechecks raised three new should-fix issues: an integration recheck with open blockers counted, a forged review file was still recorded, and an agent could lift a pause. Those were fixed in `0735f21` and given a final recheck.

### Added at Robert's request during the batch

- **Visible loop rounds:** `hb_rounds`.
- **Rules:** questions to people carry context; task descriptions open with a plain summary.
- **`hb upgrade`** (DH-13).
- **The user guide** (DH-12), reviewed by a separate fresh reader.
- **New backlog tasks:** DH-7 to DH-13.

### Corrections and limits found during the work

- **Mis-attributed actor:** ledger commit `b1144b9` names `human:robert-via-backlogmd` as its actor. The coordinator ran that Backlog.md edit, not Robert. The ledger is append-only, so the correction is recorded in DH-6's notes.
- **Concurrent runs:** two `harness-groom` runs at once were attributed to the wrong run. `hb run` now takes its run id from its own Archon output, waits for a final status, and writes its own log file.
- **Tamper-evident only:** identities are self-declared, as in DH-1. A forged receipt naming a fake Archon run is still accepted, but its ledger commit names the real writer.
- **Cost:** the groom runs used about 1.2 to 2.2 million Codex input tokens each, and the `harness-task` run about 2.8 million.

## RTK measurement

`rtk gain` on this machine, global scope, RTK's own estimate: 233.6M of 2,329M tokens saved (10.0%). This measures command output compression. It is not a measurement of total model tokens or cost.

## Decision records and Backlog.md 1.55.3 (DH-182)

The task branch at the commit that adds this section (code in `143c7d3af`). On a new temporary ledger (the test helpers' `setup`, with a local bare remote) one task, DH-1, was created and a chain recorded with `hb task decision record --now 2026-11-12T08:00:00.000Z --consequences <file> --as claude:coord`: decision-1 (`--task DH-1`), decision-2 (`--task DH-1 --partly-supersedes decision-1 --replaces "the runtime version"`) and decision-3 (`--supersedes decision-2`). The three files were copied to `backlog/decisions/` of a scratch Backlog.md project (a `config.yml` and no other file) in a temporary folder, and Backlog.md 1.55.3 was run on that copy:

_Recorded terminal output omitted from the public copy._

`diff` of each file before and after the edit shows one changed line, `status: accepted -> rejected` (decision-1 and decision-3) and `status: superseded -> rejected` (decision-2). Every other line is byte-identical: the `task`, `partly_superseded_by`, `partly_supersedes`, `replaces`, `superseded_by` and `supersedes` fields and the Context, Decision and Consequences text. The three rewritten files are the inline samples of `test/backlog-decisions.test.mjs`, which asserts each equals the recorded file with only its status line changed and that `hb task decision list` and `show` read them. `hb task decision list` on the recorded chain prints each decision with its id, status, task and title, and `hb task verify` passes on it (the first test of that file).

## Plugins in Claude workflow steps (DH-81 probe)

2026-11-15, Linux (WSL), Claude Code 2.1.325, Archon CLI 0.14.0 (the one pinned in `harness.lock.json`) with its 0.14.0 Claude provider, the work Claude config folder (set as `CLAUDE_CONFIG_DIR`, the folder the runs use) and the existing Archon home, on the existing Claude Code subscription. Single-run observations, no threshold.

Setup. In the implementer's task worktree, whose main checkout a person trusted on 2026-11-14, `claude plugin list --json` listed `read-guard@skills-dir` with `"enabled": true` (with `hb-core`, `hb-delivery`, `egm` and `ponytail`, each `@skills-dir`). The probe file `probe.txt` (lines `line 1` to `line 600` joined by `\n`, no trailing newline, so the guard counts 600) was in a system temp folder and was read by its absolute path. The two probe workflows (`hb-probe-1`, no `plugins:`; `hb-probe-2`, `plugins: ["read-guard@skills-dir"]`; one Claude node `context: fresh`, `mutates_checkout: false`) were untracked files under `.archon/workflows/` in that worktree and were deleted after the runs; `archon validate workflows` found both there, so Archon discovers an untracked workflow. The prompt tells the model to Read the file once with no offset or limit and to reply with only the last line of the tool result, or with the refusal text verbatim.

Deviation, named: running in place with `--no-worktree` was refused, because the implementer's own `harness-task` run occupies that worktree ("Workflow already active on this path"). That dispatch started no model; Archon lists it as a cancelled `hb-probe-1` run (`61295fbd`), which is not counted. Each probe run was therefore started as `archon workflow run <name> --cwd <worktree> --workflow-source <worktree> --branch hb-probe-dh81-rN`, so Archon read the untracked workflow from the implementer's worktree and made the run's own worktree from `origin/main` (which holds `.claude/skills/hb-read-guard`), the way a real workflow run is made. Both probe worktrees and branches were removed afterwards.

| Run | Workflow | Archon run id | Outcome |
|---|---|---|---|
| 1 | `hb-probe-1`, no `plugins:` | `bf4d1541-1b93-4035-a795-690743159303` | Completed in 3.1 s. Output `line 600`: the unbounded read was allowed, so no guard ran. |
| 2 | `hb-probe-2`, `plugins: ["read-guard@skills-dir"]` | `8d059c66-e435-45d4-ac72-b9b049a539f4` | Completed in 4.4 s, no plugin-scope error. Output: `The Read was refused: PreToolUse:Read hook error: <probe file> has 600 lines (limit 500). Read a range with offset and limit, search with Grep, or delegate to the bulk-reader subagent.` The guard ran in the step. |

The id reported by Claude Code and named in `plugins:` was `read-guard@skills-dir`. No run was repeated: runs used 2 of 3.

Not run, with reasons. The loop-node probe: Archon 0.14.0's validator warns that `plugins` is ignored on a loop node (`'plugins' is not supported on this node type (loop) — it is ignored at run time`), so the build leaves the line off `implement` and no run could show more. The missing-folder probe (run 4 of the earlier plan): the worktree's own `.claude/skills` decides what Claude Code lists, so a folder absent from the base branch fails the node with `Claude plugin not installed: <id>`; `hb doctor` warns about it, and the earlier run below is the nearest evidence.

Earlier evidence, not counted. 2026-11-13, in a fresh temporary repository that no person had trusted: run 1 `096081ac-60f4-4071-84be-2310b7f26074` completed with `600	line 600` (no `plugins:`); run 2 `b0ddc359-db33-4d3a-b388-31a31ebf3592` with `plugins: ["read-guard@skills-dir"]` failed, `failureClass: misconfigured`: `Claude plugin not installed: read-guard@skills-dir. Installed: (suppressed)@skills-dir`, because `claude plugin list --json` there reported only `(suppressed)@skills-dir` ("2 project-scope directories under ./.claude/skills/ that may load as plugins were skipped because this workspace was not trusted when plugins were scanned"). That run is why the default list is `[]`.

## DH-81: post-activation real groom observation

2026-11-16, Linux (WSL), Node v24.22.2, Archon 0.14.0. After qualified Hornbook 0.12.160 activation `88331ad8f9228cab7d94099d2a7b32d1badae05a`, the coordinator ran ordinary `harness-groom` on DH-875, loaded version `da6faeaa6b01ca6973b0b295490362b9aba2e6e2fc0808a336fa3e03db0663f9`. It completed at 21:26:55 UTC with host verdict passed. All five gates (`provenance`, `baseline-check`, `split-state`, `integrity`, `final-gate`) completed; 17 nodes completed and 25 conditional nodes skipped. No failed checks or problems were recorded, including plugin-scope or checkout/surface-mutation failures.

Single-run observations: the tasks and releases differ, so these counts make no performance or savings claim. Both UUIDs have passed terminal entries in the canonical `.harness/runs.jsonl` cost-report input index (lines 3648 and 3658). The protected `docs/costs.md` contents and literal rows were not inspected for this append.

| Observation | Task | Run | Release / baseline | Input, all | Cached input | Output |
|---|---|---|---|---:|---:|---:|
| Earlier groom | DH-863 | `318a46c5-408f-4f03-9792-ee5634cd208d` | 0.12.155 / `8dbb67da368e1c2b5cbe9d13f497c31e621afb36` | 1123781 | 929536 | 9840 |
| Post-activation groom | DH-875 | `97a320f7-c3b6-4ba0-bd1c-b7284e014837` | 0.12.160 / `88331ad8f9228cab7d94099d2a7b32d1badae05a` | 922321 | 754688 | 9292 |

These are exact `run-record.json` fields `tokens.run.input`, `tokens.run.cacheRead` and `tokens.run.output`; cached input is included in all input. Each run matches its three reported node totals, with zero unknown nodes. Both used Codex: draft requested `gpt-6.1-terra`, risk and structure Grill requested `gpt-6.1-sol`, all at `xhigh`; resolved model fields were null.

Raw evidence is under `artifacts/runs/<UUID>/` in the project Archon workspace. SHA256 receipts:

| Run | `run-record.json` | `provenance.json` |
|---|---|---|
| `318a46c5-408f-4f03-9792-ee5634cd208d` | `297b366098c4febda8019c72765efd035d20dfcab738a02b8f46b14c0e99ccef` | `eb62f08bd2935e599f5a9b772ec47216ef04544b86f85e5beaef2b2865d85b5d` |
| `97a320f7-c3b6-4ba0-bd1c-b7284e014837` | `f7a255b2018d08a487922b4c0986d9c405c9cb27e754842c9b1618e561eea523` | `98ea32ac5254918e371c9344777a19d78be49162128c6e4f97eea43da5bb3f9d` |

The new provenance binds the activation baseline above, release content `629edffe5713e0f9bc857654388faa1f5ea5eba452a8e83215e7585a94c495f4`, builder sourceContent `937cf8c043477e075c86cf08b0d4a69885b93d8a73f9c740746d15abca4cc514`, lock fingerprint `0fdd8177c529859badb35cb8a9d85ae02555174be727626c63db1250ba132589` and groom digest `261bc4a88cde735d4870039b6de0cddd0a96236c3736e4dee3ef22da4405d904`. This Codex observation is separate from the Claude hook proof in probes `bf4d1541-1b93-4035-a795-690743159303` and `8d059c66-e435-45d4-ac72-b9b049a539f4` above. Their two-of-three allowance and the loop/missing-folder cases not run remain as recorded. This post-activation documentation append makes no new full-suite claim for its successor Git tree.

## Codex provider and `systemPrompt` (DH-8, DH-93, DH-910)

The method on both versions is a static reading of the installed Archon Codex provider, a file under `~/.archon/plugins`: it reads a node's `systemPrompt` and prepends it, followed by a blank line, to the turn's input text. It is a reading of the provider, not a run: no Codex step was started to see the policy act, and no model's compliance was measured. The result is data per Archon version read, not a rule for every version; a version nobody has read stays `unmeasured` in `hb doctor`.

**Archon 0.13.2: `prepends`.** Recorded on DH-8 (groom run `93cf95d4`, 2026-11-04) and again on DH-93, from `~/.archon/plugins/archon-provider-codex.exe`, the one Archon 0.13.2 used. The same reading found that Archon runs no hooks for Codex steps and that loop nodes ignore `systemPrompt`.

**Archon 0.14.0: `prepends`.** Read on 2026-11-19 by DH-910, on this Linux x64 (WSL2) machine, read-only: the provider was never run and nothing was copied but the short lines below. In `~/.archon/plugins` (81,581,536 bytes, dated 2026-11-16 06:43):

_Recorded terminal output omitted from the public copy._

They print `let r=t?.systemPrompt??t?.nodeConfig?.systemPrompt??t?.appendSystemPrompt;if(r===void 0)return e;`, then the end of the same function `Tg(e,t)`: it returns the template `${n}`, a blank line, `---`, a blank line and `${e}`, where `n` is the system prompt, an array joined by blank lines, and `e` is the prompt; and the call `turnParams:{input:[{type:"text",text:Tg(e,r),text_elements:[]}]`, which makes that text the turn's input. So the provider prepends the node's `systemPrompt` (or its `appendSystemPrompt`) to the turn input, followed by a blank line and `---`.

What ties the file to 0.14.0: the date does not (the file is from 2026-11-16, later than the 0.14.0 binary of 2026-11-09 17:31, 85,743,072 bytes in `~/.dev-harness/tools/archon/0.14.0`, from `ls -la --time-style=long-iso` of the two folders), but its install record does. `~/.archon/plugins/installed/coleam00/Archon/plugins/provider-codex/receipt.json` (read-only; the coordinator allowed that one read on 2026-11-19) records `tag` `v0.14.0`, commit `8def159a6b2c23e832a5283b4131cfffd9af9344`, descriptor `version` `0.14.0`, installation at 2026-11-16T05:43:27Z, and the sha256 `40813c6ba7d8960f9dd9e8a5d0b38467aff789497f4090071817a94f4b661adb` for `archon-provider-codex`, which `sha256sum archon-provider-codex` also prints. The limit: this reads the provider only. That Archon passes a node's `systemPrompt` to it on a non-loop step, that Archon runs no Codex hooks and that loop nodes ignore `systemPrompt` are the 0.13.2 readings, not re-read on 0.14.0.

`hb doctor`'s `rules by context` block follows this table (`CODEX_SYSTEM_PROMPT_READ` in `src/rule-contexts.mjs`: 0.13.2 `prepends`, 0.14.0 `prepends`): its Codex-step policy cell is `advisory` when the release pins a version whose result is `prepends` and every Codex AI node carries the policy (`partial` or `absent` when some or none does), and `unmeasured`, with a reason that names the versions read, on any other pinned version or none while a Codex AI node exists; with no Codex AI node it is `absent`. The RTK cell for a Codex step follows it. A later Archon version adds its row only after its provider is read the same way.

## DH-948: offline Claude plugin-list locations

2026-11-18 UTC; Linux 6.18.33.2-microsoft-standard-WSL2 x86_64; Git 2.56.0; Claude Code 2.1.325. This is a plugin-list experiment, not a live Archon provider step. No prompt, sign-in, model call or network request was made. The dialog-written entry was **not** measured; seeded entries do not establish what a person's dialog writes.

**Isolation and fixtures.** All paths below are real paths under the task-created `/tmp/hb-dh948-8gFeeh` (`T` below); none is a person's configuration. The probe ran in `unshare --user --map-root-user --net`: `/proc/net/dev` showed only `lo`, its interface flags showed it down, `/proc/net/route` had no routes, and a socket connect to `192.0.2.1:443` returned 101 (network unreachable). The first isolation check inspected host-mounted `/sys/class/net` and stopped before any list because it showed host interfaces; the successful check used namespace-aware `/proc/net/dev` and the interface ioctl. The namespace remained in force for every command below. Each list had a fresh HOME, XDG config and cache and CLAUDE_CONFIG_DIR, no inherited environment or credentials, and stdin was `/dev/null`. System Git config was disabled and global Git config set to `/dev/null`.

The source had a committed minimal `.claude/skills/probe/.claude-plugin/plugin.json` (`{"name":"probe","version":"1.0.0","description":"Offline fixture"}`) and `.claude/skills/probe/skills/hello/SKILL.md` (front matter `name: hello`, `description: Offline fixture skill`, body `Hello.`). `git ls-files .claude/skills/probe` showed both files in each linked worktree. The table gives absolute real paths relative to `T`:

| Layout | Main working tree | Common Git directory | Parent / preflight folder | Linked worktree | Superproject |
|---|---|---|---|---|---|
| ordinary clone | `checkouts/ordinary` | `checkouts/ordinary/.git` | `checkouts/ordinary` | `worktrees/ordinary` | — |
| separate git dir | `checkouts/separate` | `gitdata/separate.git` | `gitdata` | `worktrees/separate` | — |
| submodule | `checkouts/super/module` | `checkouts/super/.git/modules/module` | `checkouts/super/.git/modules` | `worktrees/submodule` | `checkouts/super` |

The ordinary main and parent candidates coincide; all other candidates within each layout are distinct and accessible. In each layout the worktree is outside every non-self candidate's tree. In the ordinary clone, common is inside main; in the separate layout common is inside its parent; in the submodule, main, parent and common are inside superproject and common is inside parent. The preflight folder equals the main checkout only in the ordinary clone. The plugin files are present in every linked worktree and in the ordinary preflight folder; they are absent at both special-layout preflight folders.

**Commands.** The sanitized command templates use `T=/tmp/hb-dh948-8gFeeh`, `M` for the named main tree and `W` for its linked worktree. `CLAUDE_BIN` replaces the installed Claude executable's home-directory path, and `FIXTURE_EMAIL` replaces the non-personal fixture commit address; the other arguments and the fixture content above are unchanged:

```sh
unshare --user --map-root-user --net -- /usr/bin/env -i PATH="/usr/bin:/bin:$CLAUDE_BIN" HOME="$T/basehome" /usr/bin/python3 "$T/probe.py"
# Inside that namespace the script used only this environment for Git:
PATH="/usr/bin:/bin:$CLAUDE_BIN" HOME="$T/basehome" XDG_CONFIG_HOME="$T/basehome/xdg" XDG_CACHE_HOME="$T/basehome/cache" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 LANG=C.UTF-8
claude --version
git -C "$T/source" init -q -b main
git -C "$T/source" config user.name Fixture
git -C "$T/source" config user.email "$FIXTURE_EMAIL"
git -C "$T/source" add .claude
git -C "$T/source" commit -qm fixture
git clone -q "$T/source" "$T/checkouts/ordinary"
git clone -q --separate-git-dir "$T/gitdata/separate.git" "$T/source" "$T/checkouts/separate"
git -C "$T/checkouts/super" init -q -b main
git -C "$T/checkouts/super" config user.name Fixture
git -C "$T/checkouts/super" config user.email "$FIXTURE_EMAIL"
git -C "$T/checkouts/super" -c protocol.file.allow=always submodule add -q "$T/source" module
git -C "$T/checkouts/super" commit -qam submodule
git -C "$M" worktree add -q --detach "$W" HEAD
git -C "$M" rev-parse --path-format=absolute --git-common-dir
git -C "$W" ls-files .claude/skills/probe
```

The last three commands ran for each row. All setup commands and `claude --version` exited 0. For each table cell below the script made a new `$T/trials/<n>/{home,xdg,cache,config}` and used the same Git environment above, replacing HOME and XDG with those fresh folders and adding `CLAUDE_CONFIG_DIR=$T/trials/<n>/config`. It wrote `config/.claude.json` as `{"projects":{}}` for no seed, or `{"projects":{"<absolute real seed path>":{"hasTrustDialogAccepted":true}}}` for exactly one seed, checked those trust entries before and after, then used Python `subprocess.run(['claude','plugin','list','--json'], cwd=<listing location>, env=<fresh environment>, stdin=DEVNULL, capture_output=True, text=True, timeout=30)`. Every trial exited 0, stderr was empty, no timeout occurred, JSON was a readable array and the trust entries were unchanged. Each paired list used separate fresh configs. The criterion is the unchanged `src/workflow-plugins.mjs` list predicate: exact `probe@skills-dir`, enabled `true`, no errors. This does not test the separate `origin/<base>` base-tree check.

**Results.** Each cell gives trial number and result: `S` is a suppressed row (predicate fails), `P` is the enabled probe row (passes), `E` is `[]` (fails). All exits were 0 as above; no unreadable list was counted as a negative. Full relevant JSON shapes (the only variable is the absolute listing directory in `<cwd>`):

```json
S: [{"id":"(suppressed)@skills-dir","version":"unknown","scope":"project","enabled":false,"installPath":"","notes":["1 project-scope directory under ./.claude/skills/ that may load as a plugin was skipped because this workspace was not trusted when plugins were scanned. After accepting the trust dialog, run /reload-plugins (or relaunch) to load what qualifies."],"noteDetails":[{"type":"project-scope-suppressed-untrusted"}]}]
P: [{"id":"probe@skills-dir","version":"1.0.0","scope":"project","enabled":true,"installPath":"<cwd>/.claude/skills/probe"}]
E: []
```

| Layout | Single seed (`none` is the untrusted control) | Worktree list | Preflight-folder list |
|---|---|---|---|
| ordinary | none | 1 S | 5 S |
| ordinary | main = parent | 4 P | 6 P |
| ordinary | common | 7 S | 8 S |
| ordinary | worktree | 9 S | 10 S |
| separate | none | 2 S | 11 E |
| separate | main | 12 S | 13 E |
| separate | common | 14 P | 15 E |
| separate | parent | 16 S | 17 E |
| separate | worktree | 18 S | 19 E |
| submodule | none | 3 S | 20 E |
| submodule | main | 21 S | 22 E |
| submodule | common | 23 P | 24 E |
| submodule | parent | 25 S | 26 E |
| submodule | worktree | 27 S | 28 E |
| submodule | superproject | 29 S | 30 E |

The ordinary main entry was sufficient for both lists; in each special fixture only the common-Git-directory entry was sufficient for the linked-worktree list. No tested entry made the special preflight-folder list pass, where the fixture plugin was absent; the absence itself can explain those failures independently of trust. These observations do not identify Claude's internal lookup, prove a trust fix or generalize to other layouts or versions. Hornbook's unchanged preflight lists from the parent of the common Git directory; its base-tree check is separate. No dialog acceptance, live provider step, Windows or macOS trial was measured.

## DH-982: can hb ship as a single Bun-compiled binary? (spike)

Measured on 2026-11-19 on Linux 6.18 (WSL2) x86_64 with Node v24.22.2 and 20 cores, on hornbook 0.12.197 (commit `ab224a963`; the task text says 0.12.196, the release when it was groomed). Evidence only: no source, test, package, README or guide file was changed, and nothing here decides a switch. The machine ran other work throughout, so its load average read 30 to 35 and every time below is a time at that ambient load. The Windows executable was cross-built and not run; macOS was not built.

**Result in short.** `bun build --compile bin/hb.mjs` with Bun 1.4.2 succeeds for Linux x64 and for Windows x64, but the Linux binary exits 1 at startup on every command, `--version` included, so nothing after startup could be measured. All 79 spawns of it by ten test files ended the same way; 74 of their 266 tests fail under the binary and pass under Node, and all 74 have that one cause. The recommendation, at the end, is to keep Node.

**Isolation.** Every command wrote only under one folder made for the spike, `<tmp>/hb-dh982-<random>` (`$T` below), through these variables, as `isolatedEnv` in `test/run-suite.mjs` does for the tests. The second block was set after the Bun fetch and the three builds, which ran with the first block and the real `HOME`; `find ~/.bun ~/.npm ~/.dev-harness/test-tmp -maxdepth 4 -newermt <the minute the folder was made>` printed nothing after the last measurement.

```sh
T=$(mktemp -d /tmp/hb-dh982-XXXXXX); mkdir -p "$T"/{npm-cache,bun-cache,test-tmp,hb-home,archon-home,tool,work,out,home}
export npm_config_cache="$T/npm-cache" BUN_INSTALL_CACHE_DIR="$T/bun-cache" HB_TEST_TMP="$T/test-tmp" HB_HOME="$T/hb-home" \
  ARCHON_HOME="$T/archon-home" TMPDIR="$T/work" HB_NO_UPDATE_CHECK=1 HB_OLD_NAMES_NOTICED=1
export HOME="$T/home" USERPROFILE="$T/home" XDG_CONFIG_HOME="$T/home/xdg" GIT_CONFIG_GLOBAL="$T/home/gitconfig" GIT_CONFIG_NOSYSTEM=1 \
  HB_STILL_WORKING_MS=86400000 HB_TEST_REAL_HOME="<the account's own home>"
# and the four GIT_AUTHOR_* and GIT_COMMITTER_* variables, with the values of IDENTITY in test/run-suite.mjs
```

**Bun (criterion 1).** Standalone Bun came from the npm registry (registry.npmjs.org), package `@oven/bun-linux-x64` 1.4.2, the version the task names as the one inside Archon 0.14.0 (not re-read here). One tarball was fetched:

```sh
npm view @oven/bun-linux-x64@1.4.2 version dist.integrity dist.tarball dist.shasum     # metadata only
npm pack @oven/bun-linux-x64@1.4.2 --pack-destination "$T/tool" --json
mkdir "$T/tool/bun142" && tar -xzf "$T/tool/oven-bun-linux-x64-1.4.2.tgz" -C "$T/tool/bun142" --strip-components=1
"$T/tool/bun142/bin/bun" --version; "$T/tool/bun142/bin/bun" --revision
```

The tarball is 37,119,594 bytes, `bin/bun` in it 79,500,640 bytes, shasum `d1dfbee8a003d6d202c86bfd6c0d728474ad10a8`, integrity `sha512-9/E/UXOTpSo3YsV5g+FhtTd/qTpiWoKuxS12cqtuYA1ssu9fRAoPQnipFgGyck3tWO63iUdxBiygq+kELFawng==`, which the registry gave and a sha512 of the downloaded file reproduced. `--version` printed `1.4.2` and `--revision` `1.4.2+744846f84`. A one-line program (`console.log("hello from one line");`) compiled with it ran and exited 0, so the newest-release fallback was not needed and 1.4.2 is the only Bun used.

**Linux x64 build (criterion 1).** From the checkout, `BUN="$T/tool/bun142/bin/bun"`:

```sh
"$BUN" build --compile bin/hb.mjs --outfile "$T/out/hb-linux-x64"
```

Exit status 0 in 0.16 s (`date` before and after); output `[29ms] bundle 70 modules` and `[117ms] compile <tmp>/out/hb-linux-x64`; the checkout stayed clean (`git status --short` empty). Run from a plain `setup(2)` project (made as `setup(2)` in `test/backlog-helpers.mjs` does, with no active release), the binary gave, for `hb-linux-x64 --version`, `--help` and `task status DH-1 --no-fetch`, exit status 1 each, empty stdout and the same stderr, after the source excerpt of the failing line:

_Recorded terminal output omitted from the public copy._

The same three commands under Node: `--version` and `--help` exit 0; `task status DH-1 --no-fetch` exits 1 on that plain project too ("the task script differs from the active release", no release is active), so `task status` was also run on the release fixture project below, where Node prints `DH-1 IMPLEMENTING` and exits 0 and the binary again exits 1 with the ENOENT above.

**Cause of the startup failure.** `src/licences.mjs:85` is an "am I the main script" guard (`path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)`). A probe compiled with the same Bun (an entry that imports a module holding that guard) printed, for the imported module, `import.meta.url` naming the entry `/$bunfs/root/guard-entry` and the guard true: in a compiled bundle every module's `import.meta.url` and `process.argv[1]` are the entry's, so every bundled guard fires. In the hb bundle that runs `renderCommittedNotices()` at startup, which reads `hornbook.json` beside the builder root, `/$bunfs`, where there is none. Static readings, not runs, of what lies behind that first failure: a plain `bun build bin/hb.mjs --target=bun` bundle (22,844 lines) holds that one guard and twelve more uses of `import.meta.url` or `import.meta.dirname`, most to find files beside the code (`model-sets/`, the builder root three times, `profiles/default`, `setup-supervisor.mjs`, `components/backlog/lib/heavy-check-run.mjs`, `bin/hb.mjs` itself three times, `test/fixtures/probe`, and one module's own path), and the data hb reads there (`components/` 1,246,556 bytes, `docs/guide/` 536,727, `profiles/` 3,769 and `model-sets/` 1,698 bytes by `du -sb`) is not in the binary; `src` and `components/backlog` have 26 lines naming `process.execPath`, most to start a script with it, and a compiled one-line program given a script path runs its own program and ignores the path (with `BUN_BE_BUN=1` it runs the script as Bun does); `/proc` is read in `src/archon.mjs`, `src/deliver.mjs`, `src/retrospect.mjs`, `src/session.mjs`, `components/backlog/lib/heavy-check-run.mjs` and `components/backlog/lib/heavy-checks.mjs`. None of that was reached.

**Windows x64 build (criterion 5).**

```sh
timeout 300 "$BUN" build --compile --target=bun-windows-x64 bin/hb.mjs --outfile "$T/out/hb-windows-x64.exe"
file "$T/out/hb-windows-x64.exe"
```

Exit status 0 in 1.46 s, including Bun's download of the Windows runtime into `$T/bun-cache/bun-windows-x64-v1.4.2` (eight `Downloading [bytes]` progress lines, the last `37882783`; the URL was not recorded); `[1407ms] compile <tmp>/out/hb-windows-x64.exe bun-windows-x64-v1.4.2`. `file` printed `PE32+ executable (console) x86-64, for MS Windows, 13 sections`. It was not run.

**The ten test files (criterion 2).** `test/cli-help.test.mjs`, `test/diff.test.mjs`, `test/dh-51-brief.test.mjs`, `test/deliver-check.test.mjs`, `test/run-cancel.test.mjs`, `test/run-detach.test.mjs`, `test/run-wait.test.mjs`, `test/run-resume.test.mjs`, `test/clean.test.mjs` and `test/orientation.test.mjs`, run once under Node and once with the binary standing in for `node bin/hb.mjs`, with no test file edited. The stand-in is a preload on `NODE_OPTIONS`, kept in `$T/work/spike` outside the repository: it wraps `spawn`, `spawnSync`, `execFile` and `execFileSync` of `node:child_process` and, for a call whose file is `process.execPath` and whose first argument is a path ending in `bin/hb.mjs`, runs the binary named by `HB_SPIKE_BIN` with the remaining arguments instead; every other call is untouched. Its text, which also logs each rewritten spawn (and, for `spawnSync`, the exit status and the first error line of stderr):

```js
// Stands the compiled hb in for `node bin/hb.mjs`: a spawn of process.execPath whose first argument is a path ending in
// bin/hb.mjs becomes a spawn of the binary named by HB_SPIKE_BIN with the other arguments. Every other spawn is untouched.
// With HB_SPIKE_LOG set, each rewritten spawn and its exit status (and, for spawnSync, the first error line of stderr) is logged.
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';

const BIN = process.env.HB_SPIKE_BIN;
const LOG = process.env.HB_SPIKE_LOG;
const isHb = (file, args) => file === process.execPath && Array.isArray(args) && typeof args[0] === 'string' && /(^|\W)bin\Whb\.mjs$/.test(args[0]);
const log = (o) => LOG && appendFileSync(LOG, JSON.stringify({ in: (process.argv[1] ?? '-e').split(/[\\/]/).pop(), ...o }) + '\n');
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
  const real = cp[name];
  cp[name] = function (file, args, ...rest) {
    if (!isHb(file, args)) return real.apply(this, arguments);
    const hbArgs = args.slice(1);
    const r = real.call(this, BIN, hbArgs, ...rest);
    if (name === 'spawnSync') log({ fn: name, args: hbArgs.slice(0, 3).join(' '), status: r.status, signal: r.signal, err: String(r.stderr ?? '').split('\n').find((l) => /ENOENT|Error|hb:/.test(l)) ?? '' });
    else if (name === 'spawn') r.on('close', (code, signal) => log({ fn: name, args: hbArgs.slice(0, 3).join(' '), status: code, signal }));
    return r;
  };
}
syncBuiltinESMExports();
```

Both arms ran from the checkout, with one `npm test` naming the ten files and the per-file counts read from a small Node test reporter kept beside the preload (the spec output of each file run alone gives the same counts):

```sh
FILES="test/cli-help.test.mjs test/diff.test.mjs test/dh-51-brief.test.mjs test/deliver-check.test.mjs test/run-cancel.test.mjs test/run-detach.test.mjs test/run-wait.test.mjs test/run-resume.test.mjs test/clean.test.mjs test/orientation.test.mjs"
REP="--test-reporter=$T/work/spike/count-reporter.mjs --test-reporter-destination=$T/out/counts.json --test-reporter=spec --test-reporter-destination=stdout"
NODE_OPTIONS="$REP" timeout 1200 npm test -- $FILES                                          # Node
HB_SPIKE_BIN="$T/out/hb-linux-x64" HB_SPIKE_LOG="$T/out/rewrites.log" \
  NODE_OPTIONS="--import=$T/work/spike/hb-bin-preload.mjs $REP" timeout 1200 npm test -- $FILES   # binary
```

Under Node the run exited 0 in 116 s (an earlier run took 95 s): 266 tests, 266 passed. With the binary it exited 1 in 78 s (two earlier runs took 81 s and 82 s, the first with a preload that did not log exit statuses, and gave the same counts and failing tests): 266 tests, 192 passed, 74 failed. No file reached the 1200 s limit, so there is no hang. `HB_TEST_TMP` being private to the spike, the suite's running-suites count was 1 and it applied no concurrency cap (`# hb-test-concurrency {"value":null,"runningSuites":1,"cores":20}`). Each file was also run once alone under the binary: the same counts and the same failing test names in all ten. A scan of `/proc/*/exe` after the runs found no process left running from the binary, so none was ended. The preload rewrote 79 spawns, 77 `spawnSync` and 2 `spawn`; every one exited 1 and each of the 77 whose stderr it read printed the ENOENT above, so no `hb` ever started, and the 192 tests that pass do so because they do not need hb to run or expect a refusal: a pass under the binary is not evidence that it works.

| Test file | Tests | Node: passed / failed | Binary: passed / failed | hb spawns rewritten (all exit 1) |
|---|---|---|---|---|
| `test/cli-help.test.mjs` | 5 | 5 / 0 | 0 / 5 | 5 |
| `test/diff.test.mjs` | 6 | 6 / 0 | 4 / 2 | 2 |
| `test/dh-51-brief.test.mjs` | 47 | 47 / 0 | 46 / 1 | 1 |
| `test/deliver-check.test.mjs` | 4 | 4 / 0 | 0 / 4 | 5 |
| `test/run-cancel.test.mjs` | 33 | 33 / 0 | 31 / 2 | 2 |
| `test/run-detach.test.mjs` | 35 | 35 / 0 | 34 / 1 | 1 |
| `test/run-wait.test.mjs` | 35 | 35 / 0 | 17 / 18 | 21 |
| `test/run-resume.test.mjs` | 31 | 31 / 0 | 30 / 1 | 1 |
| `test/clean.test.mjs` | 37 | 37 / 0 | 14 / 23 | 23 |
| `test/orientation.test.mjs` | 33 | 33 / 0 | 16 / 17 | 18 |
| Total | 266 | 266 / 0 | 192 / 74 | 79 |

Not exercised, because the preload leaves these on Node: the `-e` wrapper at `test/run-detach.test.mjs:297` (and `:290`), whose inner spawn the preload would rewrite but never sees, because that file sets `NODE_OPTIONS` to its own `--require` shim for its process (`:64`) and the wrapper does not load the preload, so the launch in that test ran under Node; the `-e` one-liners at `test/run-detach.test.mjs:405` and `test/clean.test.mjs:119`, the hook scripts at `test/dh-51-brief.test.mjs:615` and `test/orientation.test.mjs:442` and `:445`, and the `--input-type=module -e` at `test/orientation.test.mjs:648`; any start of the project's own `.harness/bin/task.mjs`; and the fake Archon, a copy of the Node binary in every file that has one, by design. No file failed to start under either runtime.

**Failures (criterion 3).** One cause heading covers all of them; the others the criterion names have no entry because no test got as far.

*Another cause: the bundle's run-as-script guard (`src/licences.mjs:85`) fires at startup and its file read fails with ENOENT on `/$bunfs/hornbook.json`, so hb exits 1 before any command.* It is an fs error in its text, but not a difference in a file API: the same read works under Node. Nothing is listed under child_process, process groups and signals, /proc scanning, fs, node:test or a hang: no hb got past startup, so no spawn, signal, `/proc` read or file lookup behind it was reached, and no file reached the time limit. The 74 tests, each passing under Node; the 53 without a mark print the ENOENT line in their own output, and the 21 marked † print only the symptom of an hb call that exited 1 with empty stdout (`1 !== 0`, `Unexpected end of JSON input`, `Cannot read properties of null`, an empty `Input: ''`), because the test does not print the child's stderr; they go under the same heading because the preload log shows every hb spawn of their file ended exit 1 with the ENOENT line:

- `test/cli-help.test.mjs` (5)
  - † hb --help exits 0 and prints the command list without a stack trace
  - † hb `<command>` --help exits 0 and names that command
  - † an unknown option exits 2 with one hb: line naming hb --help, and no stack trace
  - a usage error exits 1 with one hb: line and no stack trace
  - † an unknown command with --help exits 2 with one line
- `test/diff.test.mjs` (2)
  - hb diff emits recorded versioned guidance and retains existing diff data
  - missing release directory gives a useful fallback
- `test/dh-51-brief.test.mjs` (1)
  - CLI succeeds with Archon absent
- `test/deliver-check.test.mjs` (4)
  - † --check delivers; a mismatched task, a non-passing run and a released claim leave the branch alone
  - † hb run --check binds only a corroborated interrupted source intent
  - --check checkpoints and records an existing stopped run with an invalid admission setting
  - † --check commits the uncommitted work of a stopped run as a checkpoint and delivers it (DH-656)
- `test/run-cancel.test.mjs` (2)
  - a normal launch returns while the run continues and cancellation by ID stops it
  - cancellation refuses a stale supervisor identity without signalling its reused PID
- `test/run-detach.test.mjs` (1)
  - † a default CLI launch survives its session and a later check records completion
- `test/run-wait.test.mjs` (18)
  - finished groom checks and waits use the recorded release after activation
  - checking a running run as JSON gives one actionable object
  - † paused and blocked checks report their recorded state without inventing an artifact
  - † checking a running run as JSON prints the folder its launch recorded
  - † checking a running run as text prints the folder its launch recorded
  - † checking a failed run as JSON prints the folder its launch recorded
  - † checking a failed run as text prints the folder its launch recorded
  - a waited harness-adjudicate run prints only its proposal bytes on stdout, with the digest of inspection on stderr, and records nothing
  - a running run without provenance.json is waited for with one still-starting line, then recorded once the file is readable
  - a run Archon reports ended or paused with no readable provenance.json is refused at once, with nothing recorded
  - --check on a running run without provenance.json keeps refusing at once
  - records one retirement line and writes no verdict or run record
  - refuses a run that is not settled, writing nothing
  - refuses a readable provenance, naming hb run --check, writing nothing
  - † a readable provenance keeps the hb run --check route
  - refuses without an actor or a nonblank reason, writing nothing
  - refuses an unknown run id, writing nothing
  - refuses a recorded run but retires one whose only line is a paused verdict, and refuses a second retirement
- `test/run-resume.test.mjs` (1)
  - --resume continues the same run through the CLI, keeps the worktree and its uncommitted file, and records the actor and attempt
- `test/clean.test.mjs` (23)
  - (a) branches: merged run branches go; every task branch, DONE included, is kept with its stage
  - (b) worktrees: finished, checked and merged ones go, as does a blocked failed run; the rest keep their reason
  - (b2) a launch line, a stop line and a paused verdict do not check a run: its worktree stays
  - (c) without --yes nothing changes but the fetch; the listing has one line per item and a total
  - (h) --json carries every field
  - (i) an incomplete or unscoped Archon run list stops hb clean
  - (w) --yes abandons blocked failed runs, removes their merged branches, keeps an unmerged one and their records
  - (w2) a failed groom recorded passed after a repaired refusal retires like a blocked one; a plain pass on a failed run does not
  - † (x) a refused or unconfirmed abandon is reported failed and keeps the worktree and its branch
  - (y) a finished integration goes with its journal, its receipt and a merged candidate, and keeps its records
  - (ad) a retired worktree leaves always-kept and non-run branches; only an evidence-matched integration branch passes the gate
  - (d) removes the listed items, keeps the rest and every run record
  - † (e) an item that moved or changed checkout after the listing is reported failed and kept
  - (g) --yes refuses to run inside a workflow run
  - (j) a derived DONE task keeps its merged task branch and every receipt-named branch on both sides
  - (k) a fetched backlog without the task script fails before any removal
  - (l) a malformed receipt fails before any removal
  - † (o) a lock held by another process fails the CLI before any removal
  - † (u) a reftable local origin still refuses before any removal
  - (q) --yes removes the listed run branches and worktrees, without a backlog
  - (q) --yes removes the listed run branches and worktrees, with a backlog
  - (t) a null head names no branch; another non-string head still stops the plan
  - (p) task branches stay with the no-backlog reason and merged run branches still go
- `test/orientation.test.mjs` (17)
  - a project behind this hb: a ledger command and hb run refuse in three lines, at once, and write nothing; the way out runs
  - a project behind this hb: the 16 ledger decisions and the reads pass gate 1 and reach the task script; runs, lane, deliver, pump and the other task commands that write still refuse
  - the decisions pass only the behind state of gate 1: ahead and branch refuse them, and an agent session needs hb start first
  - the way out of a project behind, with a run in progress: every command until the first write passes
  - after a rollback by this hb, the older release counts as current: the command that files the failure works
  - a workflow step passes with the value its run sets, and only with it
  - HB_PASS_OLD_RELEASE: exactly 1, a person's at a terminal, recorded or refused; never for an agent, a command without a terminal or one that starts a run
  - an unknown builder gives a notice only; an older hb against a newer release refuses with its own message
  - the integration branch is the main worktree's: a worktree behind it is told to merge it when this hb made its release
  - when the long-lived branch is behind this hb too, the worktree is told where the upgrade runs, not to merge
  - through the CLI: a write refuses with nothing written, hb start orients the session, the hook of a summarised context clears it
  - an agent behind the WSL relay is kept per project: one hb start, then its background commands under the relay write too
  - † an agent inside WSL: its hb start also marks the relay session, so its background command the relay adopts writes
  - legacy start guidance permits a decision, and another activation requires it again
  - † after a rollback to a release the session marked before, it is asked again: it learnt newer rules since
  - † a background agent command orphaned to the top of the tree after a foreground hb start passes: no session, no question
  - hb start --json marks the session and keeps stdout JSON; a failed start says the session was NOT marked

**Timing (criterion 4).** The timed commands ran in a release fixture project: a copy, kept in `$T/work/spike`, of `project()` and `runCase({ status: 'paused' })` from `test/deliver-check.test.mjs` (lines 18 to 106), with `setup(2)` (DH-1 and DH-2 claimed), release `test` active and a fake Archon that is a copy of the Node binary, reached through `HB_HOME` and a `NODE_OPTIONS --require` shim, in both arms, so only hb differs. The helper modules were copied too, with their imports pointed at the checkout and `TEST_TMP` replaced by `process.env.HB_TEST_TMP` (the real `test/temp-root.mjs` deletes its folder at exit):

```sh
REPO=<the checkout>; S="$T/work/spike"; mkdir -p "$S"
printf 'export const TEST_TMP = process.env.HB_TEST_TMP;\n' > "$S/temp-stub.mjs"
sed -e "s#'./temp-root.mjs'#'./temp-stub.mjs'#" -e "s#from '\.\./components/#from '$REPO/components/#" -e "s#from '\.\./src/#from '$REPO/src/#" \
    -e "s#path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../components/backlog')#path.join('$REPO', 'components/backlog')#" test/backlog-helpers.mjs > "$S/backlog-helpers.mjs"
sed -e "s#from '\.\./src/#from '$REPO/src/#" -e "s#path.resolve(import.meta.dirname, '..')#'$REPO'#" test/release-fixture.mjs > "$S/release-fixture.mjs"
{ sed -n 1,13p test/deliver-check.test.mjs | grep -v 'node:test\|node:assert' | sed -e "s#from '\.\./src/#from '$REPO/src/#"; echo "const ROOT = '$REPO';"
  sed -n 15,106p test/deliver-check.test.mjs; cat "$S/driver.mjs"; } > "$S/mkfixture.mjs"     # driver.mjs is the text below
( cd "$S" && node mkfixture.mjs )
```

```js
const f = project();
const r = f.runCase({ status: 'paused' });
const plain = setup(2);
const out = { project: f.p, root: f.root, home: path.join(f.root, 'home'), shim: path.join(f.root, 'archon-shim.cjs'), run: r.run, plain: plain.project };
fs.writeFileSync(path.join(process.env.T, 'work/fixture.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out));
```

The three commands, run with the fixture project as the working folder, `HB_HOME` its home and `HB_ACTOR` empty (the third also with the shim on `NODE_OPTIONS`), once as `node <repo>/bin/hb.mjs <args>` and once as `<binary> <args>`:

_Recorded terminal output omitted from the public copy._

The run is paused, so `--check` records nothing: the ledger refs and `git status --short` hashed the same before and after each of the two runs of the script (`834e3854537f`, 2 lines). One call is the wall time of `spawnSync` read with `performance.now()`. Each command's series is 9 pairs, Node then binary, Node then binary, and so on; `/proc/loadavg` (1, 5 and 15 minutes) was read before and after each command's series. The loaded runs started 8 loops, `timeout 600 sh -c 'while :; do :; done'`, 3 s before the first call and ended them by their exact PIDs after the last; the longest loaded series took 30 s, inside the 600 s window, and each of the 8 `timeout` and 8 shell PIDs was gone afterwards.

```js
const one = (arm, c) => {
  const [file, args] = arm === 'node' ? [process.execPath, [path.join(REPO, 'bin/hb.mjs'), ...c.args]] : [BIN, c.args];
  const t0 = performance.now();
  const r = spawnSync(file, args, { cwd: fx.project, env: c.env, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  return { ms: performance.now() - t0, status: r.status };
};
for (const c of COMMANDS) for (let i = 0; i < 9; i++) { node.push(one('node', c)); binary.push(one('binary', c)); }
```

Run as `node time-hb.mjs 9 0` (no added load) and `node time-hb.mjs 9 1` (8 busy loops), with `T` and `SPIKE_REPO` (the checkout) in the environment. The **binary columns are not timings of the commands**: the binary exited 1 at startup in all 54 calls, so each of those cells cannot be measured, and the figure is only how long Bun took from start to that exit (it loads the bundle and stops at the guard, which sits at line 5349 of the bundle's 22,844). Nothing about a working hb's start time follows from it.

| Command | Node: median / min / max (ms) | Binary: time to exit 1 (ms), median / min / max | Load average before → after the series |
|---|---|---|---|
| **Without added load** | | | |
| `hb --version` | 132 / 121 / 143 | 57 / 54 / 62 | 30.15 30.78 31.38 → 30.15 30.78 31.38 |
| `hb task status DH-1 --no-fetch` | 228 / 222 / 234 | 56 / 53 / 62 | 30.15 30.78 31.38 → 30.13 30.77 31.38 |
| `hb run --check <paused run> --as claude:coord` | 1343 / 1307 / 1468 | 60 / 48 / 66 | 30.13 30.77 31.38 → 30.27 30.78 31.37 |
| **With 8 added busy loops** | | | |
| `hb --version` | 269 / 192 / 334 | 105 / 83 / 123 | 30.97 30.91 31.41 → 32.01 31.13 31.48 |
| `hb task status DH-1 --no-fetch` | 455 / 379 / 571 | 112 / 79 / 136 | 32.01 31.13 31.48 → 32.65 31.28 31.53 |
| `hb run --check <paused run> --as claude:coord` | 2327 / 2066 / 2460 | 90 / 73 / 116 | 32.65 31.28 31.53 → 34.78 31.86 31.71 |

The one-minute average lags a 17 to 30 s series, so the added loops show in the Node medians (about twice as long) rather than in the load readings. To see what a binary could save at best, the bare runtime start was timed the same way (9 interleaved runs, `node -e 0` against the compiled one-line program of the Bun step, loads read before and after: 33.78 31.78 31.69 and 34.04 31.87 31.72): without added load Node 27 / 24 / 34 ms and the compiled program 5 / 4 / 6 ms, with 8 busy loops Node 38 / 33 / 50 ms and the compiled program 9 / 7 / 13 ms (median / min / max). So a runtime start is about 22 to 29 ms cheaper, against 132 ms for `hb --version`, 228 ms for `task status` and 1343 ms for `run --check` under Node; whether module loading in a bundle is also faster is not known, because the binary never got past it.

**Sizes (criterion 5), for this release (0.12.197).**

| What | Bytes | Build |
|---|---|---|
| hb, Linux x64 binary | 82,458,080 | exit 0, 0.16 s |
| compiled one-line program, Linux x64, same Bun | 81,315,296 | exit 0, 0.13 s |
| hb's own share (difference of the two) | 1,142,784 | |
| hb, Windows x64 executable (`PE32+ executable (console) x86-64, for MS Windows, 13 sections`) | 87,230,976 | exit 0, 1.46 s with the runtime download |
| for comparison: the `bin/bun` of Bun 1.4.2 | 79,500,640 | |

The binary is almost all Bun's runtime; hb's 70 bundled modules are 1.1 MB. Bun 1.4.2 itself is only used here to build; a user of a binary would not need it.

**Recommendation: keep Node.** It rests on these numbers. The unmodified `bun build --compile bin/hb.mjs` gives a binary that does not start (exit 1 on `--version`, `--help` and `task status`, 79 of 79 hb spawns in ten test files, 74 of 266 tests failing with one cause), so today no hb command works as a binary; making it work needs changes to hb's source (the run-as-script guards, the files beside the code that are not in the bundle, the 26 `process.execPath` lines that start scripts), which this spike excludes and did not size. The speed argument is thin on the numbers that exist: a runtime start is 22 to 29 ms cheaper (compiled one-line program 5 ms against 27 ms for `node -e 0`), against 132 ms for `hb --version`, 228 ms for `task status` and 1343 ms for `run --check` under Node, and the size cost is about 82 MB per platform against about 1.4 MB of source (`bin/` and `src/`) plus 1.8 MB of components, profiles, model sets and guide files beside it. "Ship the binary only as an installer convenience" is not recommended yet either, since it needs the same working binary first. What this leaves unmeasured: everything behind startup under the binary (spawning `process.execPath`, process groups and signals, `/proc` scanning, file lookups beside the code, `node:test` against it), `hb task status` and `hb run --check` as binary timings, the module-loading time of a working bundle, and the Windows executable, which was built and not run on any Windows host; also macOS, any Bun other than 1.4.2, and a second machine or more than 9 runs per cell. If the owner wants this pursued, the first follow-up is to get `--version` to exit 0 from a binary built from a patched copy and rerun the ten files, which would show the next cause behind the first.

## DH-951: Windows npm-installed `claude.cmd` in the plugin preflight

2026-11-20 UTC; Windows 11 x64, `Microsoft Windows [Version 10.0.26300.9974]`, reached from WSL2 through `cmd.exe` interop on the owner-authorized host; Node v26.13.0 (`%ProgramFiles%\nodejs\node.exe`); Git 2.56.0.windows.1; npm 11.20.0; global npm package `@anthropic-ai/claude-code` 2.1.329, whose `claude.cmd` (`%APPDATA%\npm\claude.cmd`, sha256 `7999fba95dbffe167d9e0a043f29057979a0518ebe89b60c4fcfc6401ea8c424`) runs `%dp0%\node_modules\@anthropic-ai\claude-code\bin\claude.exe`. The claimed Hornbook baseline is `13242f4ba413c85ef51e19e73b43387be60b5443` (the 0.12.206 activation), and the Linux checkout was clean at it (`git status --porcelain` empty). Ambient `where claude` resolved `%USERPROFILE%\.local\bin\claude.exe` (native installer, 2.1.317) first, then `%APPDATA%\npm\claude` and `%APPDATA%\npm\claude.cmd`; the probe's PATH left the native folder out, so the npm shim was the only `claude` its search path offered. This is one offline probe of the timed shell-free launch path and the default preflight: no model call, no Archon process, no installation and no personal config.

**Setup.** `<T>` is a new disposable folder under the Windows `%TEMP%`, with fresh `<T>\home`, `<T>\config`, `<T>\tmp` and a disposable Git project `<T>\project` (`git init -b main`; only `.git` inside). The launch source is a `git archive` of the claimed commit from the clean Linux checkout, extracted to `<T>\baseline`; the two files the probe imports matched `git show <commit>:<file>` byte for byte, and the probe checked those hashes in-script before using them:

_Recorded terminal output omitted from the public copy._

The probe imported `<T>\baseline\src\util.mjs` (`run`) and `<T>\baseline\src\workflow-plugins.mjs` (`workflowPluginsProblem`) with `pathToFileURL`. Every child got this constructed environment, not the person's:

_Recorded terminal output omitted from the public copy._

(`SystemRoot` is set explicitly because the `cmd.exe` interop launch did not carry it.) Under this PATH `where claude` listed only `%APPDATA%\npm\claude` and `%APPDATA%\npm\claude.cmd`, and `<T>\project` held only `.git`, so no competing `claude` executable was reachable from the working directory or the search path. The proxy variables are a best-effort offline guard, not kernel-level isolation. No installation, personal config, credentials, trust change or publication was involved.

**Control through the command processor (criterion 2).** The exact npm shim, invoked by absolute path through `cmd.exe`, exits 0 with a JSON array in 1,200 ms:

_Recorded terminal output omitted from the public copy._

`cmd.exe /d /s /c ""%APPDATA%\npm\claude.cmd" --version"` printed `2.1.329 (Claude Code)` and exited 0 in 1,092 ms. The genuine shim and its target work on this host, so the result below is not a missing package.

**The actual shell-free path (criterion 3).** The baseline's `run` with the same cwd, environment and 30-second timeout fails with a spawn error, not a timeout, a nonzero exit or invalid JSON:

_Recorded terminal output omitted from the public copy._

The default `workflowPluginsProblem` (no `list` option, so the real `listPlugins`) returned this diagnostic in 39 ms. It is a string, not null, so no check was skipped:

_Recorded terminal output omitted from the public copy._

It was called as `workflowPluginsProblem(<T>\project, <release with archon.provider "claude", archon.workflowPlugins ["probe-guard"], and plugins [{id "probe-guard", name "probe-guard", dir "probe-dir"}]>, [{provider: "claude"}], { base: 'main', noWorktree: true, env: <probe env>, timeoutMs: 30000 })`. It reports the unreadable list, so criterion 3 classifies the path as **not working**. The same message also names the synthetic plugin as missing, which is the "failure mistaken for a missing plugin" case the task describes; the `spawnSync claude ENOENT` text in the same refusal identifies the launch failure.

**Supported cause (supplemental mechanism probe).** Node's shell-free `spawnSync` searches the PATH in the environment it is given and starts `.exe` files, but it does not run a `.cmd` batch shim: named `claude.cmd` it fails with `EINVAL`, and as bare `claude` it finds no `claude.exe` in the npm folder and fails `ENOENT`. The npm package's own `bin\claude.exe` runs when its folder is on PATH or when it is named by its full path. Each line is the same `spawnSync(cmd, args, { env, cwd: '<T>\project', timeout: 30000 })` with the disposable environment above:

| Call | PATH seen by the search | Result |
|---|---|---|
| `node --version`, with Node's own folder left out of the env PATH | `%APPDATA%\npm;%SystemRoot%\System32;%SystemRoot%` | 1 ms, status null, `ENOENT`: the search uses the PATH in the given environment |
| `claude --version` | `%APPDATA%\npm` first | 0 ms, status null, `ENOENT` |
| `claude --version` | `%USERPROFILE%\.local\bin` first | 39 ms, exit 0, `2.1.317 (Claude Code)` |
| `claude.cmd --version` | `%APPDATA%\npm` first | 0 ms, status null, `EINVAL` |
| `claude.exe --version` | `%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin` first | 40 ms, exit 0, `2.1.329 (Claude Code)` |
| full path `...\@anthropic-ai\claude-code\bin\claude.exe --version` | `%APPDATA%\npm` first | 36 ms, exit 0, `2.1.329 (Claude Code)` |

So the failure is in the launch name and its extension handling, not in the npm package, the JSON output or the 30-second limit. The npm install puts only the extensionless `claude` shell script and `claude.cmd` in `%APPDATA%\npm`; its real executable is under `node_modules`, which is not on PATH.

**Outcome and limits.** With an npm-installed Claude Code as the only `claude` on PATH, hb's plugin preflight cannot list plugins on Windows: `run('claude', ...)` returns `spawnSync claude ENOENT`, and the default `workflowPluginsProblem` returns the unreadable-list refusal (with the synthetic plugin also named missing). The command-processor control passes on the same shim, so this is a launch-path defect, not a missing plugin or a missing installation; a Windows user with this install sees the `workflow-plugins` refusal before any Archon process or model call. Per this task's Excluded section no fix is made here: the repair belongs to a separate task, and this observation is not evidence of readiness for a Windows-targeted release. The probe is function-level: it did not run `hb run --preflight` or a workflow on Windows, and with `noWorktree: true` it did not exercise the separate `origin/<base>` folder check. A `claude.exe` earlier on PATH (the native installer on this host, 2.1.317) was only mechanism-probed, not preflighted; the interactive native install, Codex on Windows, other Windows builds, other Node, npm and Claude Code versions, WSL, a PATH without the npm shim, and the workspace trust dialog remain untested. The proxy variables are a best-effort offline guard, not kernel-level isolation. `test/workflow-plugins-preflight.test.mjs` uses a Windows stub and is not evidence for the real npm shim.
