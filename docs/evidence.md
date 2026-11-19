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

**Archon 0.14.0: `prepends`.** Read on 2026-11-19 by DH-910, on this Linux x64 (WSL2) machine, read-only: the provider was never run and nothing was copied but the short lines below. In `/home/user/.archon/plugins` (81,581,536 bytes, dated 2026-11-16 06:43):

_Recorded terminal output omitted from the public copy._

They print `let r=t?.systemPrompt??t?.nodeConfig?.systemPrompt??t?.appendSystemPrompt;if(r===void 0)return e;`, then the end of the same function `Tg(e,t)`: it returns the template `${n}`, a blank line, `---`, a blank line and `${e}`, where `n` is the system prompt, an array joined by blank lines, and `e` is the prompt; and the call `turnParams:{input:[{type:"text",text:Tg(e,r),text_elements:[]}]`, which makes that text the turn's input. So the provider prepends the node's `systemPrompt` (or its `appendSystemPrompt`) to the turn input, followed by a blank line and `---`.

What ties the file to 0.14.0: the date does not (the file is from 2026-11-16, later than the 0.14.0 binary of 2026-11-09 17:31, 85,743,072 bytes in `/home/user/.dev-harness/tools/archon/0.14.0`, from `ls -la --time-style=long-iso` of the two folders), but its install record does. `/home/user/.archon/plugins/installed/coleam00/Archon/plugins/provider-codex/receipt.json` (read-only; the coordinator allowed that one read on 2026-11-19) records `tag` `v0.14.0`, commit `8def159a6b2c23e832a5283b4131cfffd9af9344`, descriptor `version` `0.14.0`, installation at 2026-11-16T05:43:27Z, and the sha256 `40813c6ba7d8960f9dd9e8a5d0b38467aff789497f4090071817a94f4b661adb` for `archon-provider-codex`, which `sha256sum archon-provider-codex` also prints. The limit: this reads the provider only. That Archon passes a node's `systemPrompt` to it on a non-loop step, that Archon runs no Codex hooks and that loop nodes ignore `systemPrompt` are the 0.13.2 readings, not re-read on 0.14.0.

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
