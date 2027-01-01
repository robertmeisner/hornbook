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

## Codex provider and `systemPrompt` (DH-8, DH-93, DH-910, DH-1144)

The method on each version read is a static reading of the Archon Codex provider: it reads a node's `systemPrompt` and prepends it, followed by a blank line, to the turn's input text. It is a reading of the provider, not a run: no Codex step was started to see the policy act, and no model's compliance was measured. The result is data per Archon version read, not a rule for every version; a version nobody has read stays `unmeasured` in `hb doctor --all`.

**Archon 0.13.2: `prepends`.** Recorded on DH-8 (groom run `93cf95d4`, 2026-11-04) and again on DH-93, from `~/.archon/plugins/archon-provider-codex.exe`, the one Archon 0.13.2 used. The same reading found that Archon runs no hooks for Codex steps and that loop nodes ignore `systemPrompt`.

**Archon 0.14.0: `prepends`.** Read on 2026-11-19 by DH-910, on this Linux x64 (WSL2) machine, read-only: the provider was never run and nothing was copied but the short lines below. In `~/.archon/plugins` (81,581,536 bytes, dated 2026-11-16 06:43):

_Recorded terminal output omitted from the public copy._

They print `let r=t?.systemPrompt??t?.nodeConfig?.systemPrompt??t?.appendSystemPrompt;if(r===void 0)return e;`, then the end of the same function `Tg(e,t)`: it returns the template `${n}`, a blank line, `---`, a blank line and `${e}`, where `n` is the system prompt, an array joined by blank lines, and `e` is the prompt; and the call `turnParams:{input:[{type:"text",text:Tg(e,r),text_elements:[]}]`, which makes that text the turn's input. So the provider prepends the node's `systemPrompt` (or its `appendSystemPrompt`) to the turn input, followed by a blank line and `---`.

What ties the file to 0.14.0: the date does not (the file is from 2026-11-16, later than the 0.14.0 binary of 2026-11-09 17:31, 85,743,072 bytes in `~/.dev-harness/tools/archon/0.14.0`, from `ls -la --time-style=long-iso` of the two folders), but its install record does. `~/.archon/plugins/installed/coleam00/Archon/plugins/provider-codex/receipt.json` (read-only; the coordinator allowed that one read on 2026-11-19) records `tag` `v0.14.0`, commit `8def159a6b2c23e832a5283b4131cfffd9af9344`, descriptor `version` `0.14.0`, installation at 2026-11-16T05:43:27Z, and the sha256 `40813c6ba7d8960f9dd9e8a5d0b38467aff789497f4090071817a94f4b661adb` for `archon-provider-codex`, which `sha256sum archon-provider-codex` also prints. The limit: this reads the provider only. That Archon passes a node's `systemPrompt` to it on a non-loop step, that Archon runs no Codex hooks and that loop nodes ignore `systemPrompt` are the 0.13.2 readings, not re-read on 0.14.0.

**Archon 0.17.1: `prepends`.** Read on 2026-11-30 by DH-1144 from the tagged provider source at commit `4bc397da7dd503be5de8822a6d868f394cacc205`, read-only and with no model call. [`buildEffectivePrompt`](https://github.com/coleam00/Archon/blob/4bc397da7dd503be5de8822a6d868f394cacc205/packages/providers/src/codex/turn-params.ts#L275-L302) returns `` `${systemText}\n\n---\n\n${prompt}` ``, taking `systemPrompt`, then the node's own value, then `appendSystemPrompt`, joining an array with blank lines and ignoring an empty value; [`turnRequestOf`](https://github.com/coleam00/Archon/blob/4bc397da7dd503be5de8822a6d868f394cacc205/packages/providers/src/codex/provider.ts#L763-L766) puts that text in `turnParams.input`. So the node's `systemPrompt` is prepended to the turn input, followed by a blank line and `---`, the same reading as 0.13.2 and 0.14.0. The protected-recheck offline proof checks the checked 0.17.1 provider binary's bytes against its receipt; its earlier Linux confinement run is [DH-264](upstream/DH-264/evidence.md). The limit is the same: this reads the provider only, not a Codex step.

**Archon 0.17.2: `prepends`.** Read on 2026-12-01 by DH-1252 from the tagged provider source at commit `a6086a0e04f6be0bd73d596cb7923611f1cdea91`, read-only and with no model call. The `v0.17.1...v0.17.2` compare (`gh api repos/coleam00/Archon/compare/v0.17.1...v0.17.2`) lists no file under `packages/providers/src/codex/` or `plugins/`; only the version fields of `packages/providers/package.json` and `packages/provider-contract/package.json` change. So [`buildEffectivePrompt`](https://github.com/coleam00/Archon/blob/a6086a0e04f6be0bd73d596cb7923611f1cdea91/packages/providers/src/codex/turn-params.ts#L288-L301) still returns `` `${systemText}\n\n---\n\n${prompt}` `` and [`turnRequestOf`](https://github.com/coleam00/Archon/blob/a6086a0e04f6be0bd73d596cb7923611f1cdea91/packages/providers/src/codex/provider.ts#L763-L766) puts that text in `turnParams.input`. The staged same-tag `archon-provider-codex` (sha256 `ae0fe1b1ca6dc77052e8206cee8c423be2d98b6b9b3e8229546755ae35a64919`) prints the same three byte patterns as the 0.14.0 check above (the `systemPrompt` reading, the `${n}`, `---`, `${e}` template and the `turnParams` input, whose minified helper is now named `Jg`), so the node's `systemPrompt` is prepended to the turn input, followed by a blank line and `---`. The limit is the same: this reads the provider only, not a Codex step.

**Archon 0.18.0: `prepends`.** Read on 2026-12-10 by DH-1802 from the tagged provider source at commit `92f03ef6db1817fd582d862fd78bbd1dafaacc3d`, read-only and with no model call. The `v0.17.2...v0.18.0` diff of the two shallow-fetched tags (`git diff --stat v0.17.2 v0.18.0 -- packages/providers/src/codex plugins packages/provider-contract`) changes only `app-server.test.ts`, `provider.test.ts` and `scope.boundary.test.ts` under `packages/providers/src/codex/`, and the version field of `packages/provider-contract/package.json`. So [`buildEffectivePrompt`](https://github.com/coleam00/Archon/blob/92f03ef6db1817fd582d862fd78bbd1dafaacc3d/packages/providers/src/codex/turn-params.ts#L288-L301) still returns `` `${systemText}\n\n---\n\n${prompt}` `` and [`turnRequestOf`](https://github.com/coleam00/Archon/blob/92f03ef6db1817fd582d862fd78bbd1dafaacc3d/packages/providers/src/codex/provider.ts#L718-L766) puts that text in `turnParams.input`. The staged same-tag `archon-provider-codex` (sha256 `bad1c6417dfe94c1f99b25545ad304878d603d3f5acd0942c21edf3e70dadb9e`, equal to the release's `checksums.txt`) prints the same three byte patterns as the 0.14.0 check above, its minified helper still named `Jg`, so the node's `systemPrompt` is prepended to the turn input, followed by a blank line and `---`. The limit is the same: this reads the provider only, not a Codex step.

**Archon 0.19.0: `prepends`.** DH-1995 read the [tagged Codex provider](https://github.com/coleam00/Archon/blob/f94d0e8e400abdd44dd9cbfdc1fe65e7faf582fc/packages/providers/src/codex/turn-params.ts#L277-L287) on 2026-12-12 without a model call. In protocol 6, `buildEffectivePrompt` extracts the text of the request's `systemPrompt`, falling back to `appendSystemPrompt` when absent. Nonblank text precedes the user prompt with a Markdown rule between them.

**Archon 0.20.2: `prepends`.** DH-2447 read the [Codex turn builder](https://github.com/coleam00/Archon/blob/ab9e3062a45bc5dc77533fbad55538b1cc0ed251/packages/providers/src/codex/provider.ts#L777) and [buildEffectivePrompt](https://github.com/coleam00/Archon/blob/ab9e3062a45bc5dc77533fbad55538b1cc0ed251/packages/providers/src/codex/turn-params.ts#L277-L286) on 2026-12-20. The provider puts nonblank system text before the user prompt on every turn, including resumed turns. This is a source reading without a model call.

**Archon 0.21.2: `prepends`.** DH-3107 read the [Codex turn builder](https://github.com/coleam00/Archon/blob/05950b0a5c40e67683e5a5b04683ba4daac3a98b/packages/providers/src/codex/provider.ts#L777) and [buildEffectivePrompt](https://github.com/coleam00/Archon/blob/05950b0a5c40e67683e5a5b04683ba4daac3a98b/packages/providers/src/codex/turn-params.ts#L277-L286) on 2026-12-30. Both files are byte for byte those of 0.20.2, so the reading is the same: nonblank system text goes before the user prompt on every turn. This is a source reading without a model call.

`hb doctor --all`'s `rules by context` block follows this table (`CODEX_SYSTEM_PROMPT_READ` in `src/rule-contexts.mjs`: 0.13.2 `prepends`, 0.14.0 `prepends`, 0.17.1 `prepends`, 0.17.2 `prepends`, 0.18.0 `prepends`, 0.19.0 `prepends`, 0.20.2 `prepends`, 0.21.2 `prepends`): its Codex-step policy cell is `advisory` when the release pins a version whose result is `prepends` and every Codex AI node carries the policy (`partial` or `absent` when some or none does), and `unmeasured`, with a reason that names the versions read, on any other pinned version or none while a Codex AI node exists; with no Codex AI node it is `absent`. The RTK cell for a Codex step follows it. A later Archon version adds its row only after its provider is read the same way.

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
  - a run Archon reports ended or paused with no readable provenance.json is refused at once, with nothing recorded; since DH-1128 this refusal applies to every run except a landing before its update intent, which since DH-3159 is checked from its journal and refused for good as `run-failed` or `release-changed` when its run failed or was cancelled, also when its release or target commit is gone, and finished by the hb of its own release when its run completed; since DH-3170 the refusal of a completed one whose release or target commit is gone names the command that closes it (`test/integrate-late-record.test.mjs`), and one Archon marks failed at launch (`launch_failed`), which `hb run --check` and `--wait` record once as `launch-failed` with Archon's cause and report with its incomplete workspace and removal command, deleting nothing (`test/launch-failed-workspace.test.mjs`)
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
- `test/orientation.test.mjs` (18)
  - a project behind this hb keeps working on its active release
  - a project behind this hb: gate 1 refuses no command
  - a project behind this hb is told once that a newer hb is available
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

## DH-1092: a Bun-compiled hb that starts, measured against Node (spike 2)

Measured on 2026-11-26 on Linux 6.18 (WSL2) x86_64 with Node v24.22.2 and 20 cores, on hornbook 0.12.245 (claim baseline `8bd1b8e19`). Evidence only: the patch below was made and committed on a scratch branch of a throwaway clone, never in this repository, and this section is the task branch's only change; nothing here switches the shipped runtime. The machine ran other work throughout (load average 20 to 34), so every time below is a time at that ambient load. The Windows executable was cross-built and not started; macOS was not built.

**Result in short.** Nine source files changed by 23 lines, of the three kinds the task allows, give a binary that answers `--version`, `--help`, `task status DH-1 --no-fetch` and `run --check <paused run>` with the same exit status, stdout and stderr as `node bin/hb.mjs` of the same clone. In the ten DH-982 test files it passes 252 of 277 tests (Node: 277); the 25 that fail only under the binary come from `process.execPath` starts this patch left alone and one Bun gap in `child_process`. The binary is faster: medians 135 against 290 ms for `--version`, 258 against 515 ms for `task status` and 2067 against 3004 ms for `run --check` without added load. The recommendation, at the end, is to keep Node for now.

**Isolation.** As in the DH-982 section's Isolation block, with the folder `<tmp>/hb-dh1092-<random>` (`$T` below) and `HB_TEST_REAL_HOME` set to `~`. As in DH-982, the Bun fetch, the one-line program and the probe ran with the cache and `TMPDIR` variables of the first block and the real `HOME`; the clone was made with the real `HOME` too, and one command ran before the variables were in place: a first `node bin/hb.mjs --version` in the clone after the patch, with the real `HOME` and no `HB_HOME`, which may have refreshed hb's identity cache in `~/.dev-harness`. Other hb work on this machine writes there all the time, so a `find -newermt` check cannot attribute that write. From then on both blocks were in one file sourced before every command (the builds, the fixture, the test runs, the timings). The session that ran the spike was an agent session (`CLAUDECODE` set), so hb printed its "this agent session does not know this project's harness" notice on stderr; it did so in both arms alike.

**Bun.** Fetched with the four commands of the DH-982 section's Bun paragraph, `hb-dh982` read as `hb-dh1092`: the same tarball (37,119,594 bytes, `bin/bun` 79,500,640 bytes, shasum `d1dfbee8a003d6d202c86bfd6c0d728474ad10a8`, integrity `sha512-9/E/UXOTpSo3YsV5g+FhtTd/qTpiWoKuxS12cqtuYA1ssu9fRAoPQnipFgGyck3tWO63iUdxBiygq+kELFawng==`, which the registry gave and `openssl dgst -sha512 -binary | base64` of the file reproduced), `--version` `1.4.2`, `--revision` `1.4.2+744846f84`. The compiled one-line program (`console.log("hello from one line");`, `"$BUN" build --compile one.js --outfile "$T/out/one-linux-x64"`) printed its line and exited 0, so 1.4.2 is the only Bun used.

**What a compiled bundle sees.** A probe compiled with the same Bun (an entry `entry.mjs` importing `sub/mod.mjs`, run as `probe-bin a b`) printed, for the imported module, `import.meta.url` `file:///$bunfs/root/probe-bin`, `import.meta.dirname` `/$bunfs/root` and `import.meta.main` false; `process.argv` `["bun","/$bunfs/root/probe-bin","a","b"]` and `process.execPath` the binary's real path. With `BUN_BE_BUN=1` the same binary given a script path ran the script as Bun does. The patch rests on those facts.

**The patch (criterion 1).** Made in a clone of this checkout:

```sh
git clone -q --no-hardlinks <this checkout> "$T/src" && cd "$T/src"
git checkout -q -b spike/dh-1092 8bd1b8e196786869c70b839ed7380f4ccb56691a      # scratch branch, never pushed
# edit, then: git commit -qam "spike DH-1092: let a Bun-compiled hb start"   (and a second commit, see below)
echo hb-linux-x64 >> .git/info/exclude      # the binary sits at the clone's root, untracked
```

Its three kinds of change: the two run-as-script guards skip in a compiled hb (`src/licences.mjs:85`, `src/trial.mjs:513`); hb's own files are read from the folder that holds the binary instead of from `import.meta` paths (`src/identity.mjs`, whose `builderRoot` `src/licences.mjs` already used, and `src/manifest.mjs`, `src/guide.mjs`, `src/models.mjs`, `src/tools.mjs`, which computed their own); and the `process.execPath` script starts the measured commands reach pass `BUN_BE_BUN=1`, so the binary runs the script with its own Bun rather than running itself: `task <command>` (`bin/hb.mjs:330`), the hand-off of `run --check` to the run's recorded host (`bin/hb.mjs:658`) and the task-script calls of the run-record path (`src/archon.mjs:858`, `:3759`). The task's grill advice named two ways to start scripts, `node` from PATH or the binary under `BUN_BE_BUN=1`; the spike took the second, because only it answers whether a binary can do without Node (it can, for these commands; see Sizes). Placing the binary at the clone's root makes the clone the folder of hb's files for both arms, so only the runtime differs; the binary is outside every path hb's identity hashes (`bin`, `src`, `package.json` and the rest of `SOURCE` in `src/identity.mjs`), so both arms report the same hb identity. `git diff 8bd1b8e19` of the clone, whole (9 files, 23 insertions, 14 deletions). One character differs from the clone's text: in the comment the patch adds to `src/identity.mjs`, Bun's Windows prefix is written `B:\/~BUN`, as the code line below it writes it, because the backlog documents refresh refuses a line holding a drive path; the comment there reads `B:` followed directly by `/~BUN`.

```diff
diff --git a/bin/hb.mjs b/bin/hb.mjs
index 224c2a953..2ec4cc903 100755
--- a/bin/hb.mjs
+++ b/bin/hb.mjs
@@ -45,6 +45,7 @@ import { trustReport } from '../src/trust.mjs';
 import { report as buildReport, render as renderReport, flowOf, flowText } from '../src/report.mjs';
 import { assertStoreSeparate, MANIFEST_NAMES, manifestName, oldNamesNotice, STATE_DIRS, stateName, statePath, stateRel, currentWorkflow, workflowFile } from '../src/names.mjs';
 import { exists, run, userHome } from '../src/util.mjs';
+import { scriptOpts } from '../src/identity.mjs';
 import { formatRelease, release as releaseProject } from '../src/release.mjs';
 import { formatUpgrade, updateReport, upgrade } from '../src/upgrade.mjs';
 import { validateRelease } from '../src/validate.mjs';
@@ -327,7 +328,7 @@ if (taskAt > 1 && process.argv.slice(2, taskAt).every((a, i, all) => a === '--pr
     await new Promise((resolve) => process.stdout.write('', () => process.stderr.write('', resolve)));
     process.exit(res.status);
   }
-  const res = spawnSync(process.execPath, [script, ...process.argv.slice(taskAt + 1)], { stdio: 'inherit', cwd: projectDir, env, windowsHide: true });
+  const res = spawnSync(process.execPath, [script, ...process.argv.slice(taskAt + 1)], scriptOpts({ stdio: 'inherit', cwd: projectDir, env, windowsHide: true }));
   process.exit(res.status ?? 1);
 }
 
@@ -655,7 +656,7 @@ function requireWorkflowPushGuard(snapshot, config = workflowConfig(project, rou
 }
 
 async function runHost(snapshot) {
-  const child = spawn(process.execPath, [path.join(snapshot, 'bin/hb.mjs'), ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true });
+  const child = spawn(process.execPath, [path.join(snapshot, 'bin/hb.mjs'), ...process.argv.slice(2)], scriptOpts({ stdio: 'inherit', windowsHide: true }));
   const handlers = new Map();
   for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', ...(process.platform === 'win32' ? ['SIGBREAK'] : [])]) {
     const forward = () => { if (!child.killed) child.kill(signal); };
diff --git a/src/archon.mjs b/src/archon.mjs
index 32e0ba99d..29cebc001 100644
--- a/src/archon.mjs
+++ b/src/archon.mjs
@@ -27,6 +27,7 @@ import { INTEGRATE, Refusal, bindLaunch, cancelLaunch, closeIntegrate, finishInt
 import { installTool, pinnedRtk, toolDownload, toolInstalled, toolPath, toolSize } from './tools.mjs';
 import { agentCliProblem, stepEnv, stepPath } from './node-env.mjs';
 import { exists, git, hashFile, readJson, run, writeJson, writeJsonAtomic } from './util.mjs';
+import { scriptOpts } from './identity.mjs';
 import { showState, STATE_DIRS, statePath, stateRel, currentWorkflow, workflowFile, sharedWorkflowFile, workflowLayout, WORKFLOW_LAYOUT, workflowMigration, manifestName } from './names.mjs';
 import { stillWorking, withProgress } from './progress.mjs';
 import { boundaryAdmission, boundaryExec, boundaryLine, boundaryStatus, boundaryDotenv, safeBoundaryFile, stageBoundary } from './step-boundary.mjs';
@@ -855,9 +856,9 @@ export const taskScript = (project, args, { exec = run, script, ...opts } = {})
     guardWorkflowRemote(config.alias, 'task');
   }
   stillWorking(`task ${args[0]}`);
-  const res = exec(process.execPath, [script ?? statePath(project, 'bin/task.mjs'), ...args], {
+  const res = exec(process.execPath, [script ?? statePath(project, 'bin/task.mjs'), ...args], scriptOpts({
     cwd: project, allowFail: true, ...opts, ...(script && { env: { ...(opts.env ?? process.env), HB_PROJECT: project } }),
-  });
+  }));
   if (!res.ok) throw new Error(`task ${args[0]}: ${res.stderr.trim() || (res.status === null ? 'stopped before it finished' : `exited ${res.status}`)}`);
   return args.includes('--json') ? JSON.parse(res.stdout) : res.stdout;
 };
@@ -3756,7 +3757,7 @@ const COSTS_END = /^<!-- hb:costs:end -->\r?$/m;
 function taskSizes(project) {
   const script = statePath(project, 'bin/task.mjs');
   if (!fs.existsSync(script)) return null;
-  const res = run(process.execPath, [script, 'sizes', '--json'], { cwd: project, allowFail: true });
+  const res = run(process.execPath, [script, 'sizes', '--json'], scriptOpts({ cwd: project, allowFail: true }));
   if (res.status === 1 && res.stdout.startsWith('usage: task.mjs')) return null;
   if (!res.ok) throw new Error(res.stderr.trim() || `task sizes exited ${res.status}`);
   try { return JSON.parse(res.stdout); } catch (e) { throw new Error(`task sizes printed no readable JSON: ${e.message}`); }
diff --git a/src/guide.mjs b/src/guide.mjs
index f4ba420f5..d9c9e3642 100644
--- a/src/guide.mjs
+++ b/src/guide.mjs
@@ -1,14 +1,13 @@
 import fs from 'node:fs';
 import path from 'node:path';
-import { fileURLToPath } from 'node:url';
 import { exists, treeHash } from './util.mjs';
+import { builderRoot } from './identity.mjs';
 
 // The agent guide ships as one built-in skill in every release. Its files sit under this folder, which the
 // release content hash leaves out, so a rebuilt guide does not change what a release is. That also means the
 // content hash does not authenticate the guide: `hb guide` prints the copy in the release folder unchecked.
 export const GUIDE_DIR = 'skills/hb-guide/';
 
-const builderRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
 const SOURCES = { agent: 'docs/agent-guide.md', guide: 'docs/guide.md' };
 const TOPICS = 'docs/guide';
 
diff --git a/src/identity.mjs b/src/identity.mjs
index 5c45150d6..393d23df8 100644
--- a/src/identity.mjs
+++ b/src/identity.mjs
@@ -7,7 +7,12 @@ import path from 'node:path';
 import { fileURLToPath } from 'node:url';
 import { git, readJson, sha256, storeDir, treeHash, walk, writeJsonAtomic } from './util.mjs';
 
-export const builderRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
+// spike DH-1092: in a Bun-compiled hb every module's import.meta.url is the binary's entry under /$bunfs (B:\/~BUN on
+// Windows), so hb's own files are read from the folder that holds the binary, and a script it starts with itself runs as
+// Bun only with BUN_BE_BUN=1.
+export const compiled = /^file:\/\/\/(\$bunfs|B:\/~BUN)\//.test(import.meta.url);
+export const builderRoot = compiled ? path.dirname(process.execPath) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
+export const scriptOpts = (opts) => (compiled ? { ...opts, env: { ...(opts.env ?? process.env), BUN_BE_BUN: '1' } } : opts);
 
 // Everything a release takes from this hb: its code, the components and profiles a release installs from, the model
 // sets its workflows take models from, the guide's sources (docs/guide.md and the topic files in docs/guide/) and the
diff --git a/src/licences.mjs b/src/licences.mjs
index a04d6934b..c70319608 100644
--- a/src/licences.mjs
+++ b/src/licences.mjs
@@ -4,7 +4,7 @@ import { fileURLToPath } from 'node:url';
 import { loadManifest } from './manifest.mjs';
 import { lockPath } from './names.mjs';
 import { repoUrl, snapshotGit } from './resolve.mjs';
-import { builderRoot } from './identity.mjs';
+import { builderRoot, compiled } from './identity.mjs';
 import { readJson } from './util.mjs';
 
 export const ALLOWED_LICENCES = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC'];
@@ -82,7 +82,7 @@ export function renderNotices(manifest, lock) {
 
 export const renderCommittedNotices = (root = builderRoot) => renderNotices(loadManifest(root, { offline: true }), readJson(lockPath(root)));
 
-if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
+if (!compiled && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
   fs.writeFileSync(path.join(builderRoot, NOTICES), renderCommittedNotices());
   console.log(`wrote ${NOTICES}`);
 }
diff --git a/src/manifest.mjs b/src/manifest.mjs
index d0d466251..3603b62f6 100644
--- a/src/manifest.mjs
+++ b/src/manifest.mjs
@@ -6,12 +6,12 @@ import { ALLOWED } from './retrospect.mjs';
 import { COMMIT, EXACT, pinRemote, snapshotComplete, snapshotDir, snapshotGit } from './resolve.mjs';
 import { baseManifestPath, lockPath, manifestName, manifestPath } from './names.mjs';
 import { bareFileName, exists, readJson, writeJson } from './util.mjs';
+import { builderRoot } from './identity.mjs';
 
 const KINDS = new Set(['plugin', 'skills', 'workflows', 'policy', 'tool', 'backlog', 'backlog-rules']);
 const GIT = 'git:';
 const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;
 const SHA = /^[0-9a-f]{40}$/;
-const builderRoot = path.resolve(import.meta.dirname, '..');
 const PROFILES = path.join(builderRoot, 'profiles');
 
 function absolutize(components, baseDir) {
diff --git a/src/models.mjs b/src/models.mjs
index 8a964a83f..a3961bf9c 100644
--- a/src/models.mjs
+++ b/src/models.mjs
@@ -3,6 +3,7 @@ import fs from 'node:fs';
 import path from 'node:path';
 import { EFFORTS } from '../components/backlog/lib/format.mjs';
 import { exists } from './util.mjs';
+import { builderRoot } from './identity.mjs';
 
 // The levels a mapping value or a task card may name; one list, shared with the task script (DH-1032).
 export { EFFORTS };
@@ -62,7 +63,7 @@ export function keyNeeds(models, modelSource) {
   return needs;
 }
 
-export const SETS_DIR = path.resolve(import.meta.dirname, '../model-sets');
+export const SETS_DIR = path.join(builderRoot, 'model-sets');
 export const modelSets = () => fs.readdirSync(SETS_DIR).filter((f) => f.endsWith('.yaml')).map((f) => f.slice(0, -5)).sort();
 
 export function readModels(dir, table) {
diff --git a/src/tools.mjs b/src/tools.mjs
index ee7f9727f..a45755747 100644
--- a/src/tools.mjs
+++ b/src/tools.mjs
@@ -2,6 +2,7 @@ import fs from 'node:fs';
 import path from 'node:path';
 import { baseManifestPath } from './names.mjs';
 import { bareFileName, exists, readJson, run, sha256, storeDir } from './util.mjs';
+import { builderRoot } from './identity.mjs';
 
 const platform = () => `${process.platform}-${process.arch}`;
 export const hostPlatform = platform;
@@ -15,7 +16,7 @@ export const supportedPlatforms = (tools) => {
 
 // The tools a project with no release yet will pin: the builder's own default profile.
 export const builderTools = () => {
-  const profile = readJson(baseManifestPath(path.join(import.meta.dirname, '..', 'profiles/default')));
+  const profile = readJson(baseManifestPath(path.join(builderRoot, 'profiles/default')));
   return Object.fromEntries(Object.entries(profile.components).filter(([, c]) => c.kind === 'tool'));
 };
 
diff --git a/src/trial.mjs b/src/trial.mjs
index c06913072..121c668f6 100644
--- a/src/trial.mjs
+++ b/src/trial.mjs
@@ -5,6 +5,7 @@ import { execFileSync } from 'node:child_process';
 import { pathToFileURL, fileURLToPath } from 'node:url';
 import { setupSandbox, cleanupSandbox } from './trial-sandbox.mjs';
 import { STATE_DIRS } from './names.mjs';
+import { compiled } from './identity.mjs';
 
 export function parseOptions(args, data) {
   const names = ['candidate', 'source', 'scenarios', 'arms', 'output', 'max-usd', 'max-turns'];
@@ -510,7 +511,7 @@ export async function runSandboxedOfflineTrial(options, data, fixtures) {
   return handoff;
 }
 
-if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
+if (!compiled && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
   try {
     const data = JSON.parse(fs.readFileSync(new URL('../fixtures/shop-api/scenarios.json', import.meta.url), 'utf8'));
     parseOptions(process.argv.slice(2), data);
```

The first commit held everything but the `bin/hb.mjs:658` line. Its binary answered `--version`, `--help` and `task status` as Node did, but `run --check` exited 2 with `hb: unknown command '<fixture home>/.dev-harness/hosts/<hash>/bin/hb.mjs'; run: hb --help` (`<fixture home>` the fixture's `home` folder under `<tmp>/test-tmp/hb-backlog-<random>`): hb hands `run --check` to the hb snapshot the run recorded, started as `process.execPath <snapshot>/bin/hb.mjs`, and the binary took the script path for a command. The second commit (`spike DH-1092: start the run host's hb as Bun`) passes `BUN_BE_BUN=1` there too; after it the fixture project was made again, and the test runs, timings and sizes below all use that one final binary.

**Builds.** From the clone, `BUN="$T/tool/bun142/bin/bun"`:

```sh
"$BUN" build --compile bin/hb.mjs --outfile "$T/src/hb-linux-x64"
timeout 300 "$BUN" build --compile --target=bun-windows-x64 bin/hb.mjs --outfile "$T/out/hb-windows-x64.exe"
file "$T/out/hb-windows-x64.exe"
```

The Linux build exited 0 (`[86ms] bundle 80 modules`, `[212ms] compile`). The Windows build exited 0 in 3.03 s, including Bun's download of the Windows runtime into `$T/bun-cache/bun-windows-x64-v1.4.2` (the last `Downloading` progress line `40253722`; the URL was not recorded), then `[2.758s] compile <tmp>/out/hb-windows-x64.exe bun-windows-x64-v1.4.2`; `file` printed `PE32+ executable (console) x86-64, for MS Windows, 13 sections`. It was not started: this PC's WSL interop would have run it on the Windows side.

**The start commands (criterion 1).** The release fixture project was made from the clone exactly as the DH-982 section's Timing paragraph makes it (the same `sed` lines, `mkfixture.mjs` and driver), with `REPO` the clone. Each command ran there once from `node <clone>/bin/hb.mjs` and once from the binary, with this script (run as `bash compare.sh "$T/env.sh"`, the env file holding the Isolation variables):

```sh
# Runs each command from node bin/hb.mjs of the clone and from the binary, in the fixture project, and keeps exit, stdout and stderr.
. "$1"; FX=$T/work/fixture.json; P=$(node -p "require('$FX').project"); H=$(node -p "require('$FX').home"); SHIM=$(node -p "require('$FX').shim"); RUN=$(node -p "require('$FX').run")
O=$T/out/compare; mkdir -p $O; cd "$P"
i=0
for c in "--version" "--help" "task status DH-1 --no-fetch" "run --check $RUN --as claude:coord --project $P"; do
  i=$((i+1)); extra=""; case "$c" in run*) extra="--require=\"$SHIM\"";; esac
  HB_HOME=$H HB_ACTOR= NODE_OPTIONS="$extra" node $T/src/bin/hb.mjs $c > $O/$i.node.out 2> $O/$i.node.err; echo "$c | node exit $?"
  HB_HOME=$H HB_ACTOR= NODE_OPTIONS="$extra" $T/src/hb-linux-x64 $c > $O/$i.bin.out 2> $O/$i.bin.err; echo "$c | binary exit $?"
  cmp -s $O/$i.node.out $O/$i.bin.out && echo "  stdout same" || { echo "  stdout differs:"; diff $O/$i.node.out $O/$i.bin.out | head -20; }
  cmp -s $O/$i.node.err $O/$i.bin.err && echo "  stderr same" || { echo "  stderr differs:"; diff $O/$i.node.err $O/$i.bin.err | head -20; }
done
```

| Command | `node bin/hb.mjs` exit | binary exit | stdout (bytes, sha256) | stderr (bytes, sha256) |
|---|---|---|---|---|
| `--version` | 0 | 0 | same in both: 62, `fb5b98b45b84` | same in both: 122, `dc9db4b207c0` |
| `--help` | 0 | 0 | same in both: 11,507, `c2e25956d68d` | same in both: 0 |
| `task status DH-1 --no-fetch` | 0 | 0 | same in both: 117, `253470b9c091` | same in both: 583, `8be1247d285c` |
| `run --check <paused run> --as claude:coord` | 0 | 0 | same in both: 971, `f3b79d1c97e8` | same in both: 1,181, `944398547cab` |

There is no difference to quote: `cmp` found stdout and stderr byte-identical for all four, and no command still fails. The stdout of `--version` in both is `hb 0.12.245 revision e431c3fa7d8f003662868f98f3f736b062b626e5` (the clone's head), and of `task status`:

_Recorded terminal output omitted from the public copy._

`--help` prints hb's usage, starting `hb <command> [--project dir] [--help]`; `run --check` prints the JSON summary of the paused run (`"status": "paused"`, `"verdict": "paused"`, `"recorded": null`). Under the binary, `task status` and `run --check` ran the project's task script and the host snapshot's `bin/hb.mjs` with the binary's own Bun; run with `PATH=/usr/bin:/bin`, where there is no `node`, the binary gave the same exit status and the same stdout hash for both (the fake Archon of the fixture is a copy of the Node binary at its own path, as in DH-982).

**The ten test files (criterion 2).** The ten files of the DH-982 section, run in the clone with no test file edited (the patch touches none), once under Node and once with the DH-982 preload standing the binary in for `node bin/hb.mjs`. The preload is the DH-982 section's text unchanged (`diff` against that code block printed nothing), kept in `$T/work/spike/hb-bin-preload.mjs`. The per-file counts come from this reporter beside it:

```js
// Counts the passed and failed tests of each file from node:test events (suites left out) and writes them as one JSON object.
export default async function* counts(source) {
  const files = {};
  for await (const { type, data } of source) {
    if ((type !== 'test:pass' && type !== 'test:fail') || data.details?.type === 'suite' || !data.file) continue;
    const f = (files[data.file.split('/').pop()] ??= { passed: 0, failed: 0, failedNames: [] });
    if (type === 'test:pass') f.passed += 1;
    else { f.failed += 1; f.failedNames.push(data.name); }
  }
  yield JSON.stringify(files, null, 1);
}
```

```sh
FILES="test/cli-help.test.mjs test/diff.test.mjs test/dh-51-brief.test.mjs test/deliver-check.test.mjs test/run-cancel.test.mjs test/run-detach.test.mjs test/run-wait.test.mjs test/run-resume.test.mjs test/clean.test.mjs test/orientation.test.mjs"
REP="--test-reporter=$T/work/spike/count-reporter.mjs --test-reporter-destination=$T/out/counts-<arm>.json --test-reporter=spec --test-reporter-destination=stdout"
NODE_OPTIONS="$REP" timeout 1200 npm test -- $FILES                                                     # Node
HB_SPIKE_BIN="$T/src/hb-linux-x64" HB_SPIKE_LOG="$T/out/rewrites.log" \
  NODE_OPTIONS="--import=$T/work/spike/hb-bin-preload.mjs $REP" timeout 1200 npm test -- $FILES        # binary
```

Under Node the run exited 0 in 224 s: 277 tests, 277 passed (11 more than DH-982's 266: `cli-help` and `run-wait` gained tests since). With the binary it exited 1 in 136 s: 277 tests, 252 passed, 25 failed. No file reached the 1200 s limit, so there is no hang. Each failing file was then run once alone under the binary inside `timeout 600` (`npm test -- test/<file>`): the same counts and the same failing test names in all six. `HB_TEST_TMP` being private, the suite applied no concurrency cap (`# hb-test-concurrency {"value":null,"runningSuites":1,"cores":20}`) in either arm. The preload rewrote 161 hb starts (157 `spawnSync`, 4 `spawn`): 50 exited 0, 105 exited 1, 3 exited 2, 2 exited 130 (`run --wait` interrupted by the test, which then passed) and one was ended by SIGKILL (the `run-cancel` launch below); unlike DH-982, the exits 1 and 2 are mostly refusals the tests expect. What the preload leaves on Node is as the DH-982 section lists.

| Test file | Tests | Node: passed / failed | Binary: passed / failed | hb starts rewritten |
|---|---|---|---|---|
| `test/cli-help.test.mjs` | 7 | 7 / 0 | 7 / 0 | 14 (10 exit 0) |
| `test/diff.test.mjs` | 6 | 6 / 0 | 6 / 0 | 2 (1 exit 0) |
| `test/dh-51-brief.test.mjs` | 47 | 47 / 0 | 46 / 1 | 1 (1 exit 0) |
| `test/deliver-check.test.mjs` | 4 | 4 / 0 | 3 / 1 | 22 (5 exit 0) |
| `test/run-cancel.test.mjs` | 33 | 33 / 0 | 31 / 2 | 2 (0 exit 0) |
| `test/run-detach.test.mjs` | 35 | 35 / 0 | 35 / 0 | 1 (0 exit 0) |
| `test/run-wait.test.mjs` | 44 | 44 / 0 | 44 / 0 | 36 (10 exit 0) |
| `test/run-resume.test.mjs` | 31 | 31 / 0 | 30 / 1 | 1 (0 exit 0) |
| `test/clean.test.mjs` | 37 | 37 / 0 | 27 / 10 | 27 (9 exit 0) |
| `test/orientation.test.mjs` | 33 | 33 / 0 | 23 / 10 | 55 (14 exit 0) |
| Total | 277 | 277 / 0 | 252 / 25 | 161 (50 exit 0) |

**Failures by cause (criterion 2).** All 25 tests pass under Node. Nothing goes under process groups and signals, `/proc` scanning, fs, `node:test` or a hang.

*child_process: a `process.execPath` script start this patch did not change (21 tests).* Outside the measured commands hb still starts its scripts as `process.execPath <script> ...`; in the binary that runs hb itself with the script path as its first argument. Three such starts account for these tests:

- `src/clean.mjs:255` (`<task script> list --json --ref ...`): hb clean stops with `hb: task list failed: hb: unknown option '--ref'; run: hb --help`. `test/clean.test.mjs` (10): (a) branches: merged run branches go; every task branch, DONE included, is kept with its stage; (c) without --yes nothing changes but the fetch; the listing has one line per item and a total; (h) --json carries every field; (y) a finished integration goes with its journal, its receipt and a merged candidate, and keeps its records; (d) removes the listed items, keeps the rest and every run record; (j) a derived DONE task keeps its merged task branch and every receipt-named branch on both sides; (l) a malformed receipt fails before any removal; (o) a lock held by another process fails the CLI before any removal (exit 1 as expected, but no `failed branch` line: the listing stops first); (q) --yes removes the listed run branches and worktrees, with a backlog; (t) a null head names no branch; another non-string head still stops the plan.
- `bin/hb.mjs:1220` (`hb start`, `<task script> start ...`): all 13 `start --as claude:coord` starts exited 1 (`hb: this session was NOT marked as knowing release fx-1.0.0: the start screen failed (exit 1, above)`). `test/orientation.test.mjs` (10): a project behind this hb: a ledger command and hb run refuse in three lines, at once, and write nothing; the way out runs; the decisions pass only the behind state of gate 1: ahead and branch refuse them, and an agent session needs hb start first; the way out of a project behind, with a run in progress: every command until the first write passes; through the CLI: a write refuses with nothing written, hb start orients the session, the hook of a summarised context clears it; an agent behind the WSL relay is kept per project: one hb start, then its background commands under the relay write too; an agent inside WSL: its hb start also marks the relay session, so its background command the relay adopts writes; legacy start guidance permits a decision, and another activation requires it again; after a rollback to a release the session marked before, it is asked again: it learnt newer rules since; a background agent command orphaned to the top of the tree after a foreground hb start passes: no session, no question; hb start --json marks the session and keeps stdout JSON; a failed start says the session was NOT marked.
- `src/brief.mjs:48` (`<task script> ...` for the backlog): hb brief exits 0 without its backlog part (`Cannot read properties of undefined (reading 'READY')` in the test). `test/dh-51-brief.test.mjs` (1): CLI succeeds with Archon absent.

*child_process: the detached launch (3 tests).* `src/detach.mjs` starts the supervisor as `process.execPath <its own module> --supervise` (`:112`, `:241`), which in the binary is `/$bunfs/root/hb-linux-x64`, and then calls `child.stdin.unref()` (`:136`, `:258`), which Bun 1.4.2's child process lacks: `hb: child.stdin.unref is not a function. (In 'child.stdin.unref()', 'child.stdin.unref' is undefined)`. `test/deliver-check.test.mjs` (1): --check delivers; a mismatched task, a non-passing run and a released claim leave the branch alone (prints that error). `test/run-resume.test.mjs` (1): --resume continues the same run through the CLI, keeps the worktree and its uncommitted file, and records the actor and attempt (prints that error). `test/run-cancel.test.mjs` (1): a normal launch returns while the run continues and cancellation by ID stops it (the launcher printed nothing and had not exited at the test's own 60 s limit, `timed out waiting for the launcher to exit`; the test then ended it).

*Another cause: a knock-on in the same file (1 test).* `test/run-cancel.test.mjs`: a signal before the run id is printed saves the generated task branch proof (`actual: null`). It starts no hb (the preload logged no start for it) and calls hb's code in the test process; run alone under the binary (`node --test --test-name-pattern="a signal before the run id is printed" test/run-cancel.test.mjs` with the preload) it passed, so it fails only after the failed launch test before it.

After each binary run (the whole run, the six solo runs and the single test) a scan of `/proc/*/exe` and `/proc/*/cwd` for paths under `$T` found no process, so none was ended.

**Timing (criterion 3).** In the same fixture project, with this script, run as `node time-hb.mjs 9 0` (no added load) and `node time-hb.mjs 9 1` (8 busy loops) with `T`, `SPIKE_REPO` (the clone) and `SPIKE_BIN` (the binary) set; 9 interleaved runs per cell, every call exit 0:

```js
// Times three hb commands in the release fixture project, `node <clone>/bin/hb.mjs` against the binary, interleaved
// (Node, binary, Node, ...). Usage: node time-hb.mjs <runs per cell> <0 | 1 for 8 added busy loops>, with T, SPIKE_REPO
// (the clone) and SPIKE_BIN (the binary) in the environment. Prints one JSON object.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const runs = Number(process.argv[2]);
const loaded = process.argv[3] === '1';
const { T, SPIKE_REPO: REPO, SPIKE_BIN: BIN } = process.env;
const fx = JSON.parse(fs.readFileSync(path.join(T, 'work/fixture.json'), 'utf8'));
const env = { ...process.env, HB_HOME: fx.home, HB_ACTOR: '' };
const COMMANDS = [
  { name: 'hb --version', args: ['--version'], env },
  { name: 'hb task status DH-1 --no-fetch', args: ['task', 'status', 'DH-1', '--no-fetch'], env },
  { name: 'hb run --check <paused run> --as claude:coord', args: ['run', '--check', fx.run, '--as', 'claude:coord', '--project', fx.project], env: { ...env, NODE_OPTIONS: `--require="${fx.shim}"` } },
];
const load = () => fs.readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).join(' ');
const state = () => spawnSync('sh', ['-c', 'git for-each-ref; git status --short'], { cwd: fx.project, encoding: 'utf8' }).stdout;
const one = (arm, c) => {
  const [file, args] = arm === 'node' ? [process.execPath, [path.join(REPO, 'bin/hb.mjs'), ...c.args]] : [BIN, c.args];
  const t0 = performance.now();
  const r = spawnSync(file, args, { cwd: fx.project, env: c.env, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  return { ms: performance.now() - t0, status: r.status };
};
const stats = (xs) => {
  const s = xs.map((x) => x.ms).sort((a, b) => a - b);
  return { median: Math.round(s[(s.length - 1) >> 1]), min: Math.round(s[0]), max: Math.round(s.at(-1)), statuses: [...new Set(xs.map((x) => x.status))] };
};
const loops = [];
if (loaded) {
  for (let i = 0; i < 8; i++) loops.push(spawn('timeout', ['600', 'sh', '-c', 'while :; do :; done'], { stdio: 'ignore' }));
  await new Promise((resolve) => setTimeout(resolve, 3000));
}
const shells = loops.map((l) => fs.readFileSync(`/proc/${l.pid}/task/${l.pid}/children`, 'utf8').trim());
const stateBefore = state();
const rows = [];
for (const c of COMMANDS) {
  const before = load();
  const node = [];
  const binary = [];
  for (let i = 0; i < runs; i++) { node.push(one('node', c)); binary.push(one('binary', c)); }
  rows.push({ command: c.name, node: stats(node), binary: stats(binary), before, after: load() });
}
const unchanged = state() === stateBefore;
for (const l of loops) process.kill(l.pid, 'SIGTERM');
await new Promise((resolve) => setTimeout(resolve, 500));
const gone = (pid) => !fs.existsSync(`/proc/${pid}`) || /^\S+ \S+ Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/\(.*\)/, 'x'));
const pids = loops.map((l, i) => ({ timeout: l.pid, shell: Number(shells[i]), ended: gone(l.pid) && gone(Number(shells[i])) }));
console.log(JSON.stringify({ runs, loaded, rows, projectUnchanged: unchanged, loops: pids }, null, 1));
```

| Command | Node: median / min / max (ms) | Binary: median / min / max (ms) | Load average before → after the series |
|---|---|---|---|
| **Without added load** | | | |
| `hb --version` | 290 / 213 / 667 | 135 / 110 / 384 | 21.60 22.01 21.29 → 21.95 22.08 21.31 |
| `hb task status DH-1 --no-fetch` | 515 / 481 / 791 | 258 / 236 / 348 | 21.95 22.08 21.31 → 22.36 22.16 21.35 |
| `hb run --check <paused run> --as claude:coord` | 3004 / 2629 / 3900 | 2067 / 1703 / 3234 | 22.36 22.16 21.35 → 23.68 22.61 21.55 |
| **With 8 added busy loops** | | | |
| `hb --version` | 483 / 349 / 749 | 193 / 143 / 395 | 23.14 22.53 21.53 → 23.93 22.70 21.59 |
| `hb task status DH-1 --no-fetch` | 938 / 558 / 1738 | 684 / 281 / 855 | 23.93 22.70 21.59 → 26.66 23.36 21.82 |
| `hb run --check <paused run> --as claude:coord` | 5521 / 4376 / 6682 | 3780 / 2920 / 5629 | 26.66 23.36 21.82 → 33.96 26.42 23.03 |

`git for-each-ref` and `git status --short` of the fixture project were the same before and after each script run (`projectUnchanged: true`), so the paused `run --check` recorded nothing. The loaded series show in the medians (Node 1.7 to 1.8 times, the binary 1.4 to 2.7 times) more than in the one-minute load average, which lags series of 4 to 85 s. The binary saves 155 ms on `--version`, 257 ms on `task status` and 937 ms on `run --check` without added load (median against median), and 290, 254 and 1741 ms with the loops. Part of what `run --check` saves is that the binary hands off to the recorded host's `bin/hb.mjs` running under Bun, where Node starts a second Node. These are the medians of one machine at its ambient load of the day; Node's times are about twice DH-982's for the same commands at a lower load average, so compare the two columns, not the two sections.

**Sizes and what the binary needs beside it (criterion 4), for this release (0.12.245).**

| What | Bytes | Build |
|---|---|---|
| hb, Linux x64 binary | 82,675,168 | exit 0 |
| compiled one-line program, Linux x64, same Bun | 81,315,296 | exit 0 |
| hb's own share (difference of the two) | 1,359,872 | |
| hb, Windows x64 executable (`PE32+ executable (console) x86-64, for MS Windows, 13 sections`) | 87,450,112 | exit 0, 3.03 s with the runtime download; not started |
| for comparison: the `bin/bun` of Bun 1.4.2 | 79,500,640 | |

The patched binary reads hb's own files from the folder that holds it. To see which, the binary was copied with these into a separate folder, `$T/dist`, and run from the fixture project (`du -sb`): `components/` 1,360,529, `src/` 1,537,586, `docs/` (`guide.md`, `guide/`, `agent-guide.md`, `model-guidance.json`) 665,692, `bin/` 105,587, `hornbook.lock.json` 5,941, `profiles/` 3,483, `model-sets/` 2,734, `hornbook.json` 2,537 and `package.json` 703: 3,684,792 bytes beside the binary. From there `--version`, `--help` and `task status` exit 0 with the clone's stdout, except that `--version` says `revision unknown` (no git there) and the hb identity in the stderr notice differs (`40c086613249` against `702bcfd87dec`). With `bin/` and `src/` moved away they still exit 0, but `task status` adds `hb: this project's release test was built by hb 0.12.245 (702bcfd87dec) and this hb is 0.12.245 (33228a276177): the same version 0.12.245 with other content`: the code is in the bundle, yet hb's identity, which the release gate compares, is still a hash of the source files beside it. So the binary needs about 3.7 MB of hb's files beside it, `bin/` and `src/` included, and it is no single file. The scripts it starts run on the binary's own Bun (`BUN_BE_BUN=1`): the project's task script (`.harness/bin/task.mjs` here) and the recorded host's `bin/hb.mjs`, which is why `task status` and `run --check` gave the same result without `node` on PATH. The other script starts (the 21 tests above, the supervisor, the task script's own `process.execPath` starts) still run the binary as hb.

**`/proc` on Windows and macOS (criterion 5), read at `8bd1b8e19`.** Under Node and a binary alike:

- `src/archon.mjs`: `cleanupResult` (`:2310`, the check at `:2313`) returns "process cleanup unconfirmed" before reading `/proc` when `process.platform !== 'linux'`. Skipped.
- `src/deliver.mjs`: `lockProcess` (`:130`, the check at `:132`) returns before `processStart` and the `/proc/self` namespace reads when the platform is not Linux. Skipped.
- `src/retrospect.mjs`: `processStart` (`:216`, the branch at `:217`) reads `/proc` only in its `process.platform === 'linux'` branch; other platforms take the other branch. Skipped.
- `src/session.mjs`: `agentSession` (`:275`) returns `{ unknown: true }` when `/proc/self` does not exist, and `sweep` (`:341`) returns when `/proc` does not exist: an existence check, not a platform check, with the same effect on Windows and macOS, which have no `/proc`. Skipped.
- `src/step-boundary.mjs`: `boundaryAdmission` (`:286`) refuses with `only Linux x64 is supported` on any other platform, so the `/proc` uses inside the boundary are never reached there; the step boundary is unavailable on Windows and macOS. Skipped, and the feature with it.
- `components/backlog/lib/heavy-check-run.mjs`: `groupMembers` (`:74`) returns null on win32, reads `/proc` only on Linux and uses `ps -A -o pid= -o pgid=` elsewhere (macOS). Skipped.
- `components/backlog/lib/heavy-checks.mjs`: `processStart` (`:59`, the check at `:60`) returns null when the platform is not Linux, and the custody token whose `/proc` scan `custodyState` (`:109`) runs is written only on Linux (`:432`). Skipped.

**Recommendation: keep Node.** It rests on these numbers. Made to start with 23 changed lines, the binary is a faster hb where it works: medians 135 against 290 ms for `hb --version`, 258 against 515 ms for `task status` and 2067 against 3004 ms for `run --check` without added load, and 193 against 483, 684 against 938 and 3780 against 5521 ms with 8 busy loops; and it runs the project's task script without Node. But it is not yet an hb a user could be given: 25 of 277 tests in ten files fail under it and pass under Node, and behind them `hb run` launches (the supervisor start and Bun's missing `child.stdin.unref`), `hb start`, `hb clean` and `hb brief` do not work, because the other `process.execPath` starts (28 of the 33 lines naming it in `src`, `bin` and `components/backlog/lib` at the baseline, most of them script starts) still run the binary as hb; it needs 3,684,792 bytes of hb's own files, `bin/` and `src/` included, beside an 82,675,168-byte binary (87,450,112 bytes for Windows), so it saves the Node install and not the file layout; and the release identity still hashes source files, which a binary-only install would change. "Ship the binary only as an installer convenience" needs that same working binary first, so it is not recommended yet either; "switch" is further still. If the owner wants the speed, the next step is a task that routes every script start through one helper like `scriptOpts`, replaces `child.stdin.unref()`, gives the identity a source for a compiled hb, and reruns these ten files and the whole suite under the binary; then a Windows run, with the owner's yes. What this leaves unmeasured: the Windows executable, built and not started on any Windows host (so the Windows branch of the compiled check in the patch, `B:\/~BUN`, is untested); macOS, not built; every hb command beyond the four compared and the ten files; the whole suite under the binary; any Bun other than 1.4.2; and a second machine or more than 9 runs per cell.

## DH-1082: one subscription benchmark pair on SWE-bench Verified (2026-11-28)

Run on 2026-11-28 by the coordinator, outside workflow nodes, with the setup proven on 2026-11-26, after the owner chose "Simplify, then run (Recommended)" that day. Evidence only: no code, test or other document was changed, and nothing here decides anything.

**Setup.** One instance, `astropy__astropy-12907`, from SWE-bench Verified at dataset revision `78f471bf655a3137b2e8a75af1501690ec009ec3`, base commit `d16bfe05a744909de4b27f5875fe0d4ed41ce607`. Both arms used `claude-haiku-5-5` at medium effort through Claude Code on the owner's designated Claude Code subscription login: the plain arm through `CLAUDE_CONFIG_DIR` and hb's AI steps through `HB_CLAUDE_CONFIG_DIR` (which hb hands to Claude Code as `CLAUDE_CONFIG_DIR`, and which every recorded run of the harness project names as its Claude config source), both set to `~/.claude`, the default folder that holds that designated subscription login. Both patches were graded with the official SWE-bench harness, `swebench.harness.run_evaluation` with dataset `SWE-bench/SWE-bench_Verified`, in the image `swebench/sweb.eval.x86_64.astropy_1776_astropy-12907@sha256:7485c1e3c8861efd0c6a4a78b952857592e541031039000d25e9481f045dc4a3`.

| Arm | How it ran | Graded | Tokens | List price | Patch |
|---|---|---|---|---|---|
| Plain | one `claude -p` session (`bench/arm-a-haiku.sh`), 12 turns | resolved | 516,218 input (484,321 of them cache reads), 4,651 output | 0.0135 USD | 1,724 bytes |
| Harness | a fresh hb 0.12.254 project, every AI step on the same model, `workflowPlugins` `[]`: groom, READY, deliver (`bench/arm-b-haiku.sh`); 4 recorded runs | resolved | 3,729,818 in total | 0.1627 USD | 1,229 bytes |

The harness arm cost about 12 times the plain arm at list price (0.1627 against 0.0135 USD). Its delivery stopped at acceptance, because the disposable project has no owner to accept it; the patch was already on its task branch, and that patch is the one graded. The subscription bills none of these list prices: they are the price the same tokens would have at list rates.

**No time or load figures.** Only solve outcome, tokens and cost were compared. No wall time, throughput or load figure was recorded or compared, by the owner's rule of 2026-11-27 ("no time or stress analysis"), because the machine was heavily loaded and any time read on it would measure the other work as much as either arm.

**Beside the earlier runs.** The 2026-11-26 Haiku run resolved 2 of 5 instances in both arms, with the harness at 9.4 times the plain arm's list price; the 2026-11-23 DeepSeek run resolved 4 of 5 in both arms, with the harness at 2.2 times. This pair, both arms resolved and the harness at about 12 times, agrees with them on cost: the harness spends several times the plain arm's tokens on the same instances. One pair says nothing about a difference in success between the arms, and none of the three runs shows one.

## DH-1112: a Bun-compiled hb that passes the ten files and the whole suite but for listed causes

Measured on 2026-11-28 on Linux 6.18 (WSL2) x86_64 with Node v24.22.2 and 20 cores (claim baseline `c54a52a7e`). The runs were made first on hornbook 0.12.254 with the binary built from source commit `178bf284a`, and repeated after the review repairs (R1 and R2 below) on hornbook 0.12.255 with the binary built from `2794451fc`, the last commit before this section's update; the numbers below are the repeat's unless named otherwise, and this section changes no file the binary or its identity reads. The machine ran other work (load average 9 to 27 in the first runs, higher in the repeat), and the Windows executable was built and never started; macOS was not built (owner decision of 2026-11-28 in the task).

**What changed.** Before this task, `scripts/build-hb-binary.mjs` did not exist and `package.json` had no `test:bin` script, so criteria 1, 2, 3 and 5 failed at their first command (`git cat-file -e c54a52a7e:scripts/build-hb-binary.mjs`: no such path), and 33 lines in `bin/`, `src/` and `components/backlog/lib/` started a process with `process.execPath`. Now: DH-1092's startup changes are made again (the guards of `src/licences.mjs` and `src/trial.mjs` skip in a bundle, and `builderRoot` in `src/identity.mjs` is the binary's folder there, used by `src/guide.mjs`, `src/manifest.mjs`, `src/models.mjs`, `src/tools.mjs`, and for the paths of hb's scripts and CLI in `src/detach.mjs`, `src/integrate.mjs`, `src/node-env.mjs`, `src/archon.mjs`, `src/pump.mjs`, `src/probe.mjs` and `src/trial-sandbox.mjs`); every one of those starts but the step boundary's runtime copy goes through `startEnv` (`src/identity.mjs`), spread before `windowsHide: true`, which adds nothing under Node and under Bun gives a started script `BUN_BE_BUN=1` and removes it for hb started as a command; under Bun hb drops an inherited switch from its own environment, so the switch reaches only the script started; the step shim runs a compiled hb as `unset BUN_BE_BUN; exec <binary> "$@"` and an hb run from source under Bun with the switch; the task script's own starts (`components/backlog/lib/jev.mjs`, and the test seam of `runTimed` in both copies of `process-tree.mjs`) add the switch through `scriptEnv`; `src/detach.mjs` starts its supervisor at the binary's `src/detach.mjs` through the helper and calls `child.stdin.unref?.()`, which Bun 1.4.2 lacks; and a compiled hb returns the identity the build recorded with `--define HB_BUILT_IDENTITY=<builderIdentity() under Node>`. After review (R1), the check and setup supervisors (`components/backlog/lib/heavy-check-run.mjs`, `src/setup-supervisor.mjs`), which do not load `src/identity.mjs`, delete `BUN_BE_BUN` before they start the project's command, so a Bun-compiled program a check or setup starts (Archon here: `BUN_BE_BUN=1 archon-linux-x64 --version` prints `1.4.2`) runs as itself; `test/compiled-hb.test.mjs` checks both with the switch set (it fails without the change: `switch=1`). After review (R2), the stand-in gives every rewritten start `HTTPS_PROXY`, `HTTP_PROXY` and their lowercase forms at `http://127.0.0.1:9`, with `NO_PROXY` naming only this machine, so the binary reaches no network (docs/testing.md); a probe with a local listener as the proxy showed Bun 1.4.2's `fetch` sending `CONNECT hb-probe.invalid:443` and `HEAD http://hb-probe.invalid/b` to it, and git, which the binary starts, reports `Failed to connect to 127.0.0.1 port 9`. After review (R3), the stand-in's `execFile` patch moves a callback out of the options slot only for an hb start, so Node's `exec` (which calls `execFile(file, options, callback)`) and the three-argument `execFile` keep their callback under `npm run test:bin`; `test/compiled-hb.test.mjs` checks the forwarded arguments (with the R2 order the first assertion gets `[ '/bin/sh', options, undefined, cb ]`). No file the recorded runs start uses those forms, so the counts below stand.

**Build (criteria 1 and 5).** From the checkout:

```sh
node scripts/build-hb-binary.mjs                        # exit 0
node scripts/build-hb-binary.mjs --target windows-x64   # exit 0
file hb-windows-x64.exe
```

Each build printed its folder (`temporary folder: /tmp/hb-bun-<random>`), then `@oven/bun-linux-x64@1.4.2: 37119594 bytes, sha512-9/E/UXOTpSo3YsV5g+FhtTd/qTpiWoKuxS12cqtuYA1ssu9fRAoPQnipFgGyck3tWO63iUdxBiygq+kELFawng==`, the integrity the registry gave (`npm view ... dist.integrity`) and the sha512 of the downloaded tarball reproduced, the same tarball as DH-982 and DH-1092; `bun --version` printed `1.4.2`. The Linux build: `[28ms] bundle 82 modules`, `[199ms] compile`, `hb-linux-x64: 82736608 bytes`, 3.5 s with the download (4.5 s in the first run). The Windows build: `[1.99s] compile .../hb-windows-x64.exe bun-windows-x64-v1.4.2` after Bun's download of its Windows runtime into the build's folder, `hb-windows-x64.exe: 87508480 bytes` (12.3 s in the first run); `file` printed `PE32+ executable (console) x86-64, for MS Windows, 13 sections`; it was not started. After the builds `ls -d /tmp/hb-bun-*` found no folder, and `find ~/.bun -newer scripts/build-hb-binary.mjs` printed nothing. `./hb-linux-x64 --version` and `node bin/hb.mjs --version` both print `hb 0.12.255 revision 2794451fcf7671e665532115999e6f34a3c82de8` (`cmp` of the two stdouts: same; `hb 0.12.254 revision 178bf284a...` in the first run); a binary of the baseline exits 1 at startup (section DH-982).

| What | Bytes |
|---|---|
| `hb-linux-x64` | 82,736,608 |
| `hb-windows-x64.exe` (not started) | 87,508,480 |
| the `@oven/bun-linux-x64` 1.4.2 tarball | 37,119,594 |

**Identity (criterion 4).** The fixture project of the DH-982 Timing paragraph (`project()` of `test/deliver-check.test.mjs`, release `test` with `builderIdentity()` of `node` at `2794451fc` as its builder, `178bf284a` in the first run), with the binary copied into a new folder with `components/`, `profiles/`, `model-sets/`, `docs/` (`guide.md`, `guide/`, `agent-guide.md`, `model-guidance.json`), `hornbook.json`, `hornbook.lock.json` and `package.json`, and no `bin/`, `src/` or `.git`. There `HB_HOME=<fixture home> HB_ACTOR= <copy>/hb-linux-x64 task status DH-1 --no-fetch` exits 0 and prints `DH-1 IMPLEMENTING`, with no `with other content` line (`grep -c`: 0, also in the repeat); its stdout and stderr are byte-identical to `node bin/hb.mjs` of the checkout (`cmp`). The copy's `--version` names the same revision. DH-1092's patch added that line for the same layout. A compiled hb does not hash the files beside it, so after an update of those files it must be rebuilt (docs/guide/maintainers.md). Under Bun from source (`BUN_BE_BUN=1 ./hb-linux-x64 --input-type=module -e ...`, importing `src/archon.mjs`, `src/node-env.mjs` and `src/identity.mjs`), `BUN_BE_BUN` was absent from the process's own environment, from `archonEnv()` and from `stepEnv(...)`, and `startEnv().env.BUN_BE_BUN` was `1`: the Archon and agent CLI starts do not inherit the switch.

**The ten files (criterion 2).** The FILES= line of section DH-1092, with the counting reporter of that section:

```sh
HB_TEST_BIN=$PWD/hb-linux-x64 HB_TEST_BIN_LOG=<log> NODE_OPTIONS="--test-reporter=<count-reporter.mjs> --test-reporter-destination=<counts.json> --test-reporter=spec --test-reporter-destination=stdout" \
  timeout 1200 npm run test:bin -- $FILES
```

Exit 0 in 155 s: 279 tests, 279 passed, 0 failed. The stand-in rewrote 205 hb starts (199 `spawnSync`, of which 94 exit 0, 103 exit 1, 3 exit 2 and 1 exit 3, mostly refusals the tests expect; 4 `spawn`, 2 exit 0 and 2 exit 130, `run --wait` interrupted by its test). The runs on `4ba158084`, `178bf284a` (129 s) and `819ed2e5d` gave the same counts.

| Test file | Binary: passed / failed |
|---|---|
| `test/cli-help.test.mjs` | 7 / 0 |
| `test/diff.test.mjs` | 6 / 0 |
| `test/dh-51-brief.test.mjs` | 48 / 0 |
| `test/deliver-check.test.mjs` | 4 / 0 |
| `test/run-cancel.test.mjs` | 33 / 0 |
| `test/run-detach.test.mjs` | 35 / 0 |
| `test/run-wait.test.mjs` | 44 / 0 |
| `test/run-resume.test.mjs` | 32 / 0 |
| `test/clean.test.mjs` | 37 / 0 |
| `test/orientation.test.mjs` | 33 / 0 |
| Total | 279 / 0 |

**The whole suite (criterion 3).** The same command with no file named and `HB_ALLOW_FULL_SUITE=1` (the run-suite refusal of a model step's own whole-suite run; this run is the task's measurement, which the checks gate does not make): exit 1 in 1480 s, node:test summary `tests 4252, pass 4226, fail 17, skipped 9`; the counting reporter, which leaves suites out, counts 368 files, 4235 tests passed and 17 failed, every file below. The ten files above pass there with the same counts. 358 files have no failed test and 10 have; the stand-in rewrote 1,177 hb starts. The first run, on `178bf284a` before the network guard, gave exit 1 in 890 s, `tests 4242, pass 4219, fail 14`, 367 files: the same failures but three of `test/shipped-pins.test.mjs`, which passed there only because the binary ran `git ls-remote --tags https://github.com/coleam00/Archon` against github.com (inferred from the repeat's first error, below), and the same rows otherwise. A run made before that one, while this branch's documentation was uncommitted, failed 26 tests in 19 files: these and 12 more, which all pass in the recorded runs; most of the 12 printed `the same version 0.12.254 with other content`, because Node computed the release builder's identity from the uncommitted files while the binary reported the commit it was built from. That run is not counted.

<details><summary>Passed and failed tests of each of the 368 files under the binary (repeat on <code>2794451fc</code>)</summary>

| Test file | Binary: passed / failed |
|---|---|
| `test/adjudicate-confirmation.test.mjs` | 4 / 0 |
| `test/adjudicate-deferred.test.mjs` | 1 / 0 |
| `test/adjudicate-stale-gate.test.mjs` | 7 / 0 |
| `test/adjudicate-task-file-citation.test.mjs` | 1 / 0 |
| `test/adjudicate.test.mjs` | 5 / 0 |
| `test/agent-guide-commands.test.mjs` | 5 / 0 |
| `test/apply-check-proof.test.mjs` | 7 / 0 |
| `test/archon-gitconfig-detach.test.mjs` | 4 / 0 |
| `test/archon-gitconfig-stale.test.mjs` | 14 / 0 |
| `test/archon-gitconfig.test.mjs` | 25 / 0 |
| `test/archon-projects.test.mjs` | 9 / 0 |
| `test/archon-stand-in-state.test.mjs` | 4 / 0 |
| `test/backlog-acceptance.test.mjs` | 26 / 0 |
| `test/backlog-accepted-findings.test.mjs` | 21 / 0 |
| `test/backlog-additive.test.mjs` | 4 / 0 |
| `test/backlog-authority-agents.test.mjs` | 3 / 0 |
| `test/backlog-authority-claimed.test.mjs` | 4 / 0 |
| `test/backlog-authority.test.mjs` | 14 / 0 |
| `test/backlog-batch-contention.test.mjs` | 7 / 0 |
| `test/backlog-batch-coverage.test.mjs` | 2 / 0 |
| `test/backlog-branch-defaults.test.mjs` | 17 / 0 |
| `test/backlog-builder.test.mjs` | 18 / 0 |
| `test/backlog-cache.test.mjs` | 16 / 0 |
| `test/backlog-candidate-recheck.test.mjs` | 2 / 0 |
| `test/backlog-claim-restart.test.mjs` | 3 / 0 |
| `test/backlog-claimed-groom.test.mjs` | 6 / 0 |
| `test/backlog-claims-takeover.test.mjs` | 5 / 0 |
| `test/backlog-claims.test.mjs` | 1 / 0 |
| `test/backlog-close.test.mjs` | 7 / 0 |
| `test/backlog-decision.test.mjs` | 10 / 0 |
| `test/backlog-decisions.test.mjs` | 7 / 0 |
| `test/backlog-delegation-guard.test.mjs` | 2 / 0 |
| `test/backlog-direct.test.mjs` | 14 / 0 |
| `test/backlog-documents.test.mjs` | 8 / 0 |
| `test/backlog-exhausted-batch.test.mjs` | 13 / 0 |
| `test/backlog-fetch-race.test.mjs` | 7 / 0 |
| `test/backlog-fetch-window.test.mjs` | 1 / 0 |
| `test/backlog-flow.test.mjs` | 8 / 0 |
| `test/backlog-goal-fit.test.mjs` | 9 / 0 |
| `test/backlog-guard-checkout.test.mjs` | 3 / 0 |
| `test/backlog-guard-dry-run.test.mjs` | 2 / 0 |
| `test/backlog-guard-reopen.test.mjs` | 1 / 0 |
| `test/backlog-guard.test.mjs` | 1 / 0 |
| `test/backlog-handover.test.mjs` | 20 / 0 |
| `test/backlog-history-scale.test.mjs` | 9 / 0 |
| `test/backlog-history-upgrade.test.mjs` | 1 / 0 |
| `test/backlog-identity.test.mjs` | 6 / 0 |
| `test/backlog-improvement.test.mjs` | 12 / 0 |
| `test/backlog-invariants.test.mjs` | 6 / 0 |
| `test/backlog-landed.test.mjs` | 13 / 0 |
| `test/backlog-manifest.test.mjs` | 5 / 0 |
| `test/backlog-newer-receipt.test.mjs` | 2 / 0 |
| `test/backlog-next-order.test.mjs` | 6 / 0 |
| `test/backlog-optimisation-race.test.mjs` | 3 / 0 |
| `test/backlog-optimisation-release.test.mjs` | 6 / 0 |
| `test/backlog-optimisation.test.mjs` | 13 / 0 |
| `test/backlog-overlap-active.test.mjs` | 1 / 0 |
| `test/backlog-overlap.test.mjs` | 2 / 0 |
| `test/backlog-parallel.test.mjs` | 11 / 0 |
| `test/backlog-parents.test.mjs` | 17 / 0 |
| `test/backlog-path-change.test.mjs` | 15 / 0 |
| `test/backlog-path-ownership.test.mjs` | 4 / 0 |
| `test/backlog-priority.test.mjs` | 2 / 0 |
| `test/backlog-readjudicate.test.mjs` | 5 / 0 |
| `test/backlog-ready-rechecks.test.mjs` | 29 / 0 |
| `test/backlog-ready.test.mjs` | 3 / 0 |
| `test/backlog-record-evidence.test.mjs` | 2 / 0 |
| `test/backlog-record-example.test.mjs` | 2 / 0 |
| `test/backlog-refresh.test.mjs` | 18 / 0 |
| `test/backlog-refusals.test.mjs` | 14 / 0 |
| `test/backlog-related.test.mjs` | 4 / 0 |
| `test/backlog-release-reopen.test.mjs` | 1 / 0 |
| `test/backlog-release-restart.test.mjs` | 3 / 0 |
| `test/backlog-release-verify.test.mjs` | 3 / 0 |
| `test/backlog-release.test.mjs` | 2 / 0 |
| `test/backlog-roles.test.mjs` | 30 / 0 |
| `test/backlog-run.test.mjs` | 11 / 0 |
| `test/backlog-settings-owner.test.mjs` | 16 / 0 |
| `test/backlog-skeleton.test.mjs` | 42 / 0 |
| `test/backlog-split-parent.test.mjs` | 1 / 0 |
| `test/backlog-split.test.mjs` | 6 / 0 |
| `test/backlog-workflow-remote.test.mjs` | 40 / 0 |
| `test/backlog-write.test.mjs` | 7 / 0 |
| `test/backlog.test.mjs` | 17 / 0 |
| `test/bench-runner.test.mjs` | 11 / 0 |
| `test/build-flow.test.mjs` | 21 / 0 |
| `test/check-concurrency.test.mjs` | 7 / 0 |
| `test/check-limit.test.mjs` | 37 / 0 |
| `test/check-reuse-verify.test.mjs` | 7 / 0 |
| `test/check-reuse.test.mjs` | 26 / 0 |
| `test/check-setup.test.mjs` | 13 / 0 |
| `test/check-tier-quick.test.mjs` | 18 / 0 |
| `test/check-tiers.test.mjs` | 8 / 0 |
| `test/check-times.test.mjs` | 7 / 0 |
| `test/checks-cannot-start.test.mjs` | 8 / 0 |
| `test/checks-none.test.mjs` | 9 / 0 |
| `test/ci-workflow.test.mjs` | 7 / 0 |
| `test/claude-config-dir.test.mjs` | 30 / 0 |
| `test/claude-config-readers.test.mjs` | 19 / 0 |
| `test/clean-baseline.test.mjs` | 3 / 0 |
| `test/clean-retire.test.mjs` | 1 / 0 |
| `test/clean.test.mjs` | 37 / 0 |
| `test/cli-help.test.mjs` | 7 / 0 |
| `test/compiled-hb.test.mjs` | 8 / 0 |
| `test/continuation.test.mjs` | 7 / 0 |
| `test/costs.test.mjs` | 29 / 0 |
| `test/deepseek.test.mjs` | 7 / 0 |
| `test/deliver-build-lock.test.mjs` | 7 / 0 |
| `test/deliver-check.test.mjs` | 4 / 0 |
| `test/deliver-stop.test.mjs` | 7 / 0 |
| `test/deliver.test.mjs` | 8 / 0 |
| `test/delivery-entry.test.mjs` | 186 / 0 |
| `test/dh-1014-ui-line.test.mjs` | 5 / 0 |
| `test/dh-1019-policy-vision.test.mjs` | 3 / 0 |
| `test/dh-1021-resume-handover.test.mjs` | 5 / 0 |
| `test/dh-1023-retired-drain.test.mjs` | 2 / 0 |
| `test/dh-1029-security-md.test.mjs` | 4 / 0 |
| `test/dh-1032-task-effort.test.mjs` | 7 / 0 |
| `test/dh-1048-gitignore-keys.test.mjs` | 2 / 0 |
| `test/dh-109-doctor-next-steps.test.mjs` | 11 / 0 |
| `test/dh-1090-extract.test.mjs` | 4 / 0 |
| `test/dh-1091-extend-guidance.test.mjs` | 2 / 0 |
| `test/dh-1093-disabled-tool.test.mjs` | 6 / 0 |
| `test/dh-1094-release-tag.test.mjs` | 2 / 0 |
| `test/dh-1109-resume-refusal-wording.test.mjs` | 1 / 0 |
| `test/dh-1110-owner-in-force.test.mjs` | 1 / 0 |
| `test/dh-161-coordinator-playbook.test.mjs` | 3 / 0 |
| `test/dh-17-git-start-retry.test.mjs` | 9 / 0 |
| `test/dh-208-codex-hook-trust.test.mjs` | 8 / 0 |
| `test/dh-227-guide-discovery.test.mjs` | 3 / 0 |
| `test/dh-249-delegation.test.mjs` | 10 / 0 |
| `test/dh-256-hb-on-path.test.mjs` | 5 / 0 |
| `test/dh-29-guide.test.mjs` | 113 / 0 |
| `test/dh-31-apply.test.mjs` | 15 / 0 |
| `test/dh-358-status-failure-not-clean.test.mjs` | 1 / 0 |
| `test/dh-383-claims-and-capacity.test.mjs` | 4 / 0 |
| `test/dh-432-ui-update.test.mjs` | 8 / 0 |
| `test/dh-455-cli-identity.test.mjs` | 5 / 0 |
| `test/dh-455-doctor-hb.test.mjs` | 12 / 0 |
| `test/dh-46-project-instructions.test.mjs` | 10 / 0 |
| `test/dh-508-apply-fails-honestly.test.mjs` | 7 / 0 |
| `test/dh-509-workflow-skill-component.test.mjs` | 8 / 0 |
| `test/dh-51-brief.test.mjs` | 48 / 0 |
| `test/dh-622-init-package-manager.test.mjs` | 9 / 0 |
| `test/dh-624-policy-documentation.test.mjs` | 1 / 0 |
| `test/dh-627-tracked-codex-hook.test.mjs` | 1 / 0 |
| `test/dh-655-cache-weight.test.mjs` | 3 / 0 |
| `test/dh-663-activation-blockers.test.mjs` | 8 / 0 |
| `test/dh-669-init-backlog-conflict.test.mjs` | 7 / 0 |
| `test/dh-704-apply-backlog-conflict.test.mjs` | 7 / 0 |
| `test/dh-705-init-prefix.test.mjs` | 4 / 0 |
| `test/dh-712-validation-cause.test.mjs` | 5 / 0 |
| `test/dh-74-backlog-skill.test.mjs` | 11 / 0 |
| `test/dh-776-node-policy.test.mjs` | 22 / 0 |
| `test/dh-777-session-start-size.test.mjs` | 13 / 0 |
| `test/dh-778-step-rtk.test.mjs` | 3 / 0 |
| `test/dh-782-integration-branch.test.mjs` | 8 / 0 |
| `test/dh-783-init-local-remote.test.mjs` | 6 / 0 |
| `test/dh-785-doctor-model-source.test.mjs` | 6 / 0 |
| `test/dh-785-init-limits.test.mjs` | 5 / 0 |
| `test/dh-785-init-model-set.test.mjs` | 5 / 0 |
| `test/dh-785-run-estimate.test.mjs` | 7 / 0 |
| `test/dh-787-cli-first-run.test.mjs` | 7 / 0 |
| `test/dh-787-doctor-first-run.test.mjs` | 8 / 0 |
| `test/dh-787-required-fields.test.mjs` | 6 / 0 |
| `test/dh-787-setup-messages.test.mjs` | 3 / 0 |
| `test/dh-829-untracked-release-files.test.mjs` | 7 / 0 |
| `test/dh-837-integration-main.test.mjs` | 4 / 0 |
| `test/dh-849-cli-usage.test.mjs` | 1 / 0 |
| `test/dh-849-projects-lock.test.mjs` | 4 / 0 |
| `test/dh-898-release-followups.test.mjs` | 5 / 0 |
| `test/dh-965-personal-instructions.test.mjs` | 6 / 0 |
| `test/dh-996-backlog-thinning.test.mjs` | 7 / 0 |
| `test/diff.test.mjs` | 6 / 0 |
| `test/doctor-backlog.test.mjs` | 7 / 0 |
| `test/doctor-evidence.test.mjs` | 21 / 0 |
| `test/doctor-stale-claims.test.mjs` | 2 / 0 |
| `test/doctor-tool-state.test.mjs` | 5 / 0 |
| `test/effort-hint.test.mjs` | 3 / 0 |
| `test/extends-git.test.mjs` | 19 / 0 |
| `test/failed-check-report.test.mjs` | 5 / 0 |
| `test/fast-lane-visible.test.mjs` | 2 / 0 |
| `test/fast-lane.test.mjs` | 22 / 0 |
| `test/fixtures-build.test.mjs` | 4 / 0 |
| `test/gate-commits.test.mjs` | 23 / 0 |
| `test/gate-core-digest.test.mjs` | 3 / 0 |
| `test/gate-fetch-race.test.mjs` | 5 / 0 |
| `test/gate-rounds.test.mjs` | 19 / 0 |
| `test/gate-stop.test.mjs` | 9 / 0 |
| `test/gate-timeout.test.mjs` | 10 / 0 |
| `test/genuine-historical-recovery.test.mjs` | 2 / 0 |
| `test/groom-baseline.test.mjs` | 29 / 0 |
| `test/groom-budget.test.mjs` | 2 / 0 |
| `test/groom-context-pack.test.mjs` | 5 / 0 |
| `test/groom-criteria-rule.test.mjs` | 3 / 0 |
| `test/groom-exhausted.test.mjs` | 7 / 0 |
| `test/groom-facts.test.mjs` | 6 / 0 |
| `test/groom-refusal-repaired.test.mjs` | 2 / 0 |
| `test/groom-restart.test.mjs` | 15 / 0 |
| `test/groom-rounds.test.mjs` | 50 / 0 |
| `test/groom-settle.test.mjs` | 6 / 0 |
| `test/groom-split-state.test.mjs` | 6 / 0 |
| `test/guide-architecture.test.mjs` | 7 / 0 |
| `test/guide-links.test.mjs` | 5 / 0 |
| `test/guide-text.test.mjs` | 5 / 0 |
| `test/guide-topics.test.mjs` | 3 / 0 |
| `test/harness.test.mjs` | 50 / 1 |
| `test/hb-archon.test.mjs` | 11 / 0 |
| `test/hb-coordinator.test.mjs` | 4 / 0 |
| `test/heavy-benchmark.test.mjs` | 36 / 0 |
| `test/historical-recovery.test.mjs` | 1 / 0 |
| `test/hornbook-move.test.mjs` | 8 / 0 |
| `test/hornbook-names.test.mjs` | 8 / 0 |
| `test/hornbook-state-folder.test.mjs` | 14 / 0 |
| `test/hornbook-store.test.mjs` | 24 / 0 |
| `test/hornbook-task-no-push.test.mjs` | 8 / 0 |
| `test/hornbook-text.test.mjs` | 2 / 0 |
| `test/hornbook-workflow-names.test.mjs` | 6 / 0 |
| `test/host-release.test.mjs` | 6 / 0 |
| `test/host.test.mjs` | 6 / 0 |
| `test/implement-complete.test.mjs` | 16 / 0 |
| `test/implement-config.test.mjs` | 1 / 0 |
| `test/implement-exhaustion.test.mjs` | 10 / 0 |
| `test/implement-fix-prompts.test.mjs` | 7 / 0 |
| `test/init-local-remote.test.mjs` | 15 / 0 |
| `test/instruction-pointer.test.mjs` | 9 / 0 |
| `test/intake.test.mjs` | 6 / 0 |
| `test/integrate-backlog.test.mjs` | 11 / 0 |
| `test/integrate-candidates.test.mjs` | 5 / 0 |
| `test/integrate-final-status.test.mjs` | 1 / 0 |
| `test/integrate-finish.test.mjs` | 14 / 0 |
| `test/integrate-fixture-publication.test.mjs` | 2 / 0 |
| `test/integrate-launch.test.mjs` | 9 / 0 |
| `test/integrate-ledger-race.test.mjs` | 4 / 0 |
| `test/integrate-ordinary-reuse.test.mjs` | 2 / 2 |
| `test/integrate-pins.test.mjs` | 9 / 0 |
| `test/integrate-provenance.test.mjs` | 2 / 0 |
| `test/integrate-real-archon.test.mjs` | 1 / 0 |
| `test/integrate-recovery-2.test.mjs` | 9 / 0 |
| `test/integrate-recovery.test.mjs` | 8 / 0 |
| `test/integrate-runs.test.mjs` | 7 / 0 |
| `test/integrate-tier-reuse-quick.test.mjs` | 1 / 0 |
| `test/integrate-tier-reuse.test.mjs` | 1 / 1 |
| `test/integrate-workflow-remote.test.mjs` | 3 / 0 |
| `test/integrate-workflow.test.mjs` | 7 / 0 |
| `test/integrate.test.mjs` | 2 / 0 |
| `test/integration-branch.test.mjs` | 26 / 0 |
| `test/isolation.test.mjs` | 3 / 0 |
| `test/jev-build.test.mjs` | 4 / 0 |
| `test/jev-evidence.test.mjs` | 15 / 0 |
| `test/jev-requests.test.mjs` | 10 / 0 |
| `test/jev.test.mjs` | 54 / 0 |
| `test/lane-appointment.test.mjs` | 2 / 0 |
| `test/lane-rerun.test.mjs` | 11 / 0 |
| `test/lane-shared-host.test.mjs` | 4 / 3 |
| `test/lane.test.mjs` | 31 / 0 |
| `test/legacy-integration-sync.test.mjs` | 19 / 0 |
| `test/legacy-names.test.mjs` | 4 / 1 |
| `test/legacy-retired-reads.test.mjs` | 4 / 0 |
| `test/model-set-sonnet.test.mjs` | 5 / 0 |
| `test/model-sets.test.mjs` | 16 / 0 |
| `test/models-run.test.mjs` | 4 / 0 |
| `test/models.test.mjs` | 10 / 0 |
| `test/next-step.test.mjs` | 91 / 0 |
| `test/no-harness-guidance.test.mjs` | 8 / 0 |
| `test/npm-test-script.test.mjs` | 1 / 0 |
| `test/orientation.test.mjs` | 33 / 0 |
| `test/outdated.test.mjs` | 10 / 0 |
| `test/package-licence.test.mjs` | 6 / 0 |
| `test/person-name.test.mjs` | 5 / 0 |
| `test/platform-support.test.mjs` | 6 / 0 |
| `test/plugin-prefix.test.mjs` | 6 / 0 |
| `test/policy-planted-instructions.test.mjs` | 1 / 0 |
| `test/private-workflow-project.test.mjs` | 2 / 0 |
| `test/probe-trigger.test.mjs` | 11 / 0 |
| `test/probe.test.mjs` | 30 / 0 |
| `test/process-leaks-start-time.test.mjs` | 5 / 0 |
| `test/process-leaks.test.mjs` | 6 / 0 |
| `test/process-tree.test.mjs` | 18 / 0 |
| `test/profile-backlog.test.mjs` | 3 / 0 |
| `test/promote.test.mjs` | 14 / 0 |
| `test/protected-integration.test.mjs` | 7 / 0 |
| `test/providers.test.mjs` | 17 / 0 |
| `test/public-export.test.mjs` | 9 / 0 |
| `test/pump-confirm.test.mjs` | 6 / 0 |
| `test/pump.test.mjs` | 41 / 0 |
| `test/readme-quickstart.test.mjs` | 2 / 0 |
| `test/readme-start.test.mjs` | 2 / 0 |
| `test/recheck.test.mjs` | 28 / 0 |
| `test/release-after.test.mjs` | 8 / 0 |
| `test/release-command.test.mjs` | 19 / 1 |
| `test/release-plan.test.mjs` | 5 / 0 |
| `test/report.test.mjs` | 42 / 0 |
| `test/resolve-source.test.mjs` | 12 / 0 |
| `test/retrospect.test.mjs` | 57 / 0 |
| `test/review-contract.test.mjs` | 4 / 0 |
| `test/review-range.test.mjs` | 9 / 0 |
| `test/round-wiring.test.mjs` | 19 / 0 |
| `test/rule-contexts.test.mjs` | 28 / 0 |
| `test/run-builder.test.mjs` | 2 / 0 |
| `test/run-cancel.test.mjs` | 33 / 0 |
| `test/run-cli-fallback.test.mjs` | 2 / 0 |
| `test/run-detach.test.mjs` | 35 / 0 |
| `test/run-message.test.mjs` | 13 / 0 |
| `test/run-network-steps.test.mjs` | 9 / 0 |
| `test/run-preflight-readiness.test.mjs` | 33 / 0 |
| `test/run-preflight.test.mjs` | 32 / 0 |
| `test/run-release.test.mjs` | 21 / 0 |
| `test/run-resume.test.mjs` | 32 / 0 |
| `test/run-retrospective-2.test.mjs` | 10 / 0 |
| `test/run-retrospective.test.mjs` | 21 / 1 |
| `test/run-reused-skills.test.mjs` | 6 / 0 |
| `test/run-settled-check.test.mjs` | 10 / 0 |
| `test/run-start-commit.test.mjs` | 7 / 0 |
| `test/run-suggestions.test.mjs` | 21 / 0 |
| `test/run-task-prefix.test.mjs` | 2 / 0 |
| `test/run-wait.test.mjs` | 44 / 0 |
| `test/run-workflow-remote.test.mjs` | 5 / 0 |
| `test/running-suites.test.mjs` | 11 / 0 |
| `test/runs-cache-share.test.mjs` | 2 / 0 |
| `test/runs-recent.test.mjs` | 2 / 0 |
| `test/runs-report.test.mjs` | 8 / 0 |
| `test/security-manifest-data.test.mjs` | 5 / 0 |
| `test/security-rule-ids.test.mjs` | 2 / 0 |
| `test/sessions.test.mjs` | 13 / 0 |
| `test/shell-guard.test.mjs` | 11 / 0 |
| `test/shipped-pins.test.mjs` | 15 / 5 |
| `test/shipped-text.test.mjs` | 7 / 0 |
| `test/situation-skills.test.mjs` | 15 / 0 |
| `test/skill-text.test.mjs` | 12 / 0 |
| `test/snapshot.test.mjs` | 11 / 0 |
| `test/source-release.test.mjs` | 13 / 0 |
| `test/spend-limits.test.mjs` | 34 / 0 |
| `test/split-drafts-reach-steps.test.mjs` | 3 / 0 |
| `test/stale-run-checkpoint.test.mjs` | 24 / 0 |
| `test/stall-dump.test.mjs` | 10 / 0 |
| `test/start-changes.test.mjs` | 13 / 0 |
| `test/step-boundary.test.mjs` | 6 / 0 |
| `test/step-cap-samples.test.mjs` | 5 / 0 |
| `test/step-cap.test.mjs` | 17 / 0 |
| `test/suggestions-split.test.mjs` | 10 / 0 |
| `test/suggestions.test.mjs` | 18 / 0 |
| `test/suite-agent-guard.test.mjs` | 7 / 0 |
| `test/suite-files.test.mjs` | 8 / 0 |
| `test/task-size.test.mjs` | 34 / 0 |
| `test/test-concurrency.test.mjs` | 3 / 0 |
| `test/test-durations-reporter.test.mjs` | 6 / 0 |
| `test/test-proof.test.mjs` | 7 / 0 |
| `test/test-timeout.test.mjs` | 4 / 0 |
| `test/tool-checksum-digest.test.mjs` | 8 / 0 |
| `test/tools-announce.test.mjs` | 1 / 1 |
| `test/trial-driver.test.mjs` | 47 / 0 |
| `test/trial-fixture.test.mjs` | 6 / 0 |
| `test/trial-sandbox.test.mjs` | 22 / 0 |
| `test/trust.test.mjs` | 7 / 0 |
| `test/ui-page.test.mjs` | 24 / 0 |
| `test/uninstall-all-local.test.mjs` | 23 / 0 |
| `test/uninstall-all.test.mjs` | 39 / 0 |
| `test/uninstall-records.test.mjs` | 8 / 0 |
| `test/upgrade-readiness.test.mjs` | 10 / 0 |
| `test/validate.test.mjs` | 4 / 0 |
| `test/windows-hidden.test.mjs` | 70 / 0 |
| `test/wordmerge.test.mjs` | 4 / 0 |
| `test/workflow-plugins-preflight.test.mjs` | 18 / 1 |
| `test/workflow-plugins.test.mjs` | 15 / 0 |
| `test/workflow-routing.test.mjs` | 3 / 0 |
| `test/workflow-schema-validation.test.mjs` | 1 / 0 |
| `test/workflows-doc.test.mjs` | 4 / 0 |
| Total (368 files) | 4,235 / 17 |

</details>

**Failures by cause.** All 17 pass under Node. None comes from Scope items 1 to 5 (the startup reads, the script starts, the hb started as a command, the supervisor launch or the identity), so none was fixed here; each is for a later task.

*The test starts another hb, and the stand-in runs this checkout's binary in its place (11 tests).* The test copies hb's files, changes them (another version, another profile, a lane module without an export) or clones an older commit, and starts that copy's `bin/hb.mjs`; the stand-in rewrites every start of a path ending in `bin/hb.mjs`, so the binary built from this checkout, with its own files and identity, answers instead. A stand-in limit, not a binary defect:

- `test/harness.test.mjs`: own release prepares one version and remains current after its inputs are committed. First error: `The input did not match the regular expression /^hb 1\.2\.3 /` (the copy's version; the binary prints `hb 0.12.255 revision 2794451f...`).
- `test/lane-shared-host.test.mjs` (3; the copy of `newerCli`, version 99.0.0): a newer CLI lands the checked lane through the active release host without rerunning checks (`lane prep DH-1`, exit 0 where 1 was expected); an oriented agent lands through the newer CLI and the verified release host (`did not match the regular expression /hb changed from 99\.0\.0/`); a verified host without the supported lane export refuses without using the newer builder (`did not match ... /active release host does not support verified lane landing/`: not newer than the release, the binary hands the command to the host, whose `bin/hb.mjs` stops on `SyntaxError: Export named 'laneLand' not found`).
- `test/legacy-names.test.mjs`: baseline release remains installed, activates, rolls back and verifies run provenance. First error: `Command failed: .../hb-linux-x64 build` with `hb: harness.json: ds: unknown kind undefined` (a clone at commit `97fe0b6bf`).
- `test/release-command.test.mjs`: the command reads the ledger through the task script, prints the report and exits 1 on a failed step. First error: `did not match the regular expression /^preflight: failed - HEAD is on other, not main, .../m` (empty stdout; the copy is the project itself).
- `test/shipped-pins.test.mjs` (5; copies with changed profiles): hb build, build --bump, update and upgrade refuse each bad shipped pin, name it, and change no file (`build with a range`: `hb: JSON Parse error: Unexpected identifier "sentinel"` where the pin refusal was expected); and four tests whose copy pins only local fixtures but whose binary reads this checkout's profile, which pins Archon on GitHub: a range in a project harness.json builds through the command line, and the lock records the version it picked; an exact pin stays at its version under update and upgrade when a newer release exists; a moved release is refused by update and upgrade, and a build without refresh keeps the locked commit; a commit pin keeps its commit under update, and an edit to another commit is taken and recorded. First error of each: `hb: git ls-remote --tags https://github.com/coleam00/Archon exited 128: fatal: unable to access 'https://github.com/coleam00/Archon/': Failed to connect to 127.0.0.1 port 9` (`build`, exit 1): the network guard stopped the request. In the first run, without the guard, the last three passed by reaching github.com and the exact-pin test failed later (`Expected values to be strictly deep-equal`).

*The test fakes a process hb starts with a Node `--require` preload, which a Bun binary does not load (2 tests).* Bun ignores the `NODE_OPTIONS` preload, so hb under the binary meets the real process:

- `test/run-retrospective.test.mjs`: a stopped task script ends the filing in the CLI too: the passed run keeps its verdict and exit status 0, and the stop is printed. First error: `Expected values to be strictly equal` (`retrospective: 1 finding(s): ... filed DH-9 ...` against the expected `... task improvement: stopped before it finished`: the shim that stops the filing call never ran).
- `test/tools-announce.test.mjs`: AC 5, AC 6: hb tools announces each missing tool on stderr before downloading, leaves JSON on stdout, and is silent about installed ones. First error: `hb: fetching rtk 0.48.0: rtk, size unknown, from https://github.com/rtk-ai/rtk/releases/download/v0.48.0/rtk ...`, then `hb: Unable to connect. Is the computer able to access the url?`: the fake download shim never ran, and the network guard stopped the binary's request, so it exited 1. In the first run, without the guard, the binary made the real requests (one per run, to a missing asset, `HTTP 404`).

*The check reuse key names the runtime's `process.version` (3 tests).* hb records a check's execution as `{ node: process.version, ... }` (`src/integrate.mjs:431`); Bun 1.4.2 reports `v26.3.0` where the Node that recorded the run reports `v24.22.2`, so integration under the binary does not reuse the run's pass and runs the host checks:

- `test/integrate-ordinary-reuse.test.mjs` (2): an ordinary task integrates a fresh full-tier final-gate pass without host checks; an ordinary task integrates a final-gate pass the run itself reused without host checks. First error: the journal's check records with `actual: false, expected: true` (not reused).
- `test/integrate-tier-reuse.test.mjs`: tiered fast lane reuses full checks. First error: `Expected values to be strictly equal` (`2 !== 1` host check runs; the same helper, `ordinaryReuse`).

*The step folder is named by the runtime's path (1 test).* `hbShimDir` names the step PATH folder by the runtime and CLI it runs, so the folder the test computes under Node is not the binary's:

- `test/workflow-plugins-preflight.test.mjs`: plugin listing uses the pinned-release step PATH without writing shims or starting Archon. First error: `preflight demo` (`status: 1`, and the plugin list came from the fixture's own `claude`, not from the planted `run-bin/<folder>/claude`).

After the runs a scan of `/proc/*/exe` found no process left running from the binary, and `ls -d /tmp/hb-bun-*` no build folder.

**What this leaves unmeasured.** The Windows binary, built and not started; macOS, not built; real Archon and agent CLI runs launched by the binary (the suite's fake Archon is a copy of Node); any Bun other than 1.4.2; the step boundary's runtime copy (`src/step-boundary.mjs:322`, excluded); a binary with no hb files beside it; and a hand-off to a host built before DH-1112, which no run here made. Read from the code, not run: `runHost` (`bin/hb.mjs`) starts a host snapshot's `bin/hb.mjs` with the switch, and a host whose `src/identity.mjs` predates this change (every release built before DH-1112 is integrated, 0.12.258 included) does not drop it, so its `archonEnv()` copies it to Archon, which then starts as the Bun command line (`BUN_BE_BUN=1 archon-linux-x64 --version` printed `1.4.2`). docs/guide/maintainers.md therefore limits the binary to releases and run hosts built from this change or later.

## DH-1119: the 17 tests that failed only under the Bun-compiled hb pass under it too

Measured on 2026-11-28 on Linux 6.18 (WSL2) x86_64 with Node v24.22.2 and 20 cores (claim baseline `2d02b55ec`, hornbook 0.12.259; load average about 4 to 11 at the end). "Before" is a binary built at the claim baseline in a separate worktree; "after" is a binary built from `9e5d9dee1`, the last commit before this section, which changes no file the binary or its identity reads. Criterion 2's "after" was also run on `4504dff91` (before the documentation commit) with the same counts.

**Build.** `node scripts/build-hb-binary.mjs`, exit 0 each time: `temporary folder: /tmp/hb-bun-<random>`, `@oven/bun-linux-x64@1.4.2: 37119594 bytes, sha512-9/E/UXOTpSo3YsV5g+FhtTd/qTpiWoKuxS12cqtuYA1ssu9fRAoPQnipFgGyck3tWO63iUdxBiygq+kELFawng==`, `bundle 82 modules`, `hb-linux-x64: 82736608 bytes`. `./hb-linux-x64 --version` printed `hb 0.12.259 revision 2d02b55ec15c560beded9d28012d66c5e709cb35` before and `hb 0.12.259 revision 9e5d9dee1ebc8c688023ec8f887f5b948da5c3a3` after, the same line as `node bin/hb.mjs --version`. After the builds `ls -d /tmp/hb-bun-*` found no folder; no binary, tarball or cache is committed (`/hb-linux-x64` is in `.gitignore`).

**What changed.** `test/hb-bin-stand-in.mjs` rewrites a start only when its `bin/hb.mjs`, resolved against the start's `cwd` and compared by real path, is this checkout's own; a start of another `bin/hb.mjs` runs under Node and is logged with `"node":true`. Under Bun, `checkExecution` (`src/integrate.mjs`) records as `node` the version the `node` on PATH prints, read once per process, and keeps `process.version` when that cannot be read. `test/workflow-plugins-preflight.test.mjs` names the CLI's step folder by the binary's runtime under `test:bin` (and keeps the Node folder for the in-process `prepareFixture`). The two preload tests are skipped while `HB_TEST_BIN` is set. `test/compiled-hb.test.mjs` gains the two tests of criterion 1; both fail on the baseline source (`npm test -- test/compiled-hb.test.mjs` with the new test file: `pass 9, fail 2`) and pass after (`tests 11, pass 11`).

**Criterion 2.** `HB_TEST_BIN=$PWD/hb-linux-x64 npm run test:bin -- test/harness.test.mjs test/lane-shared-host.test.mjs test/legacy-names.test.mjs test/release-command.test.mjs test/shipped-pins.test.mjs test/integrate-ordinary-reuse.test.mjs test/integrate-tier-reuse.test.mjs test/workflow-plugins-preflight.test.mjs`:

| | exit | node:test summary |
|---|---|---|
| before | 1 | `tests 128, pass 113, fail 15, skipped 0` (the 15 tests section DH-1112 lists) |
| after | 0 | `tests 128, pass 128, fail 0, skipped 0` |
| `npm test` on the same files | 0 | `tests 128, pass 128, fail 0, skipped 0` |

**Criterion 3.** `HB_TEST_BIN=$PWD/hb-linux-x64 npm run test:bin -- test/run-retrospective.test.mjs test/tools-announce.test.mjs`: before exit 1, `tests 24, pass 22, fail 2, skipped 0`; after exit 0, `tests 24, pass 22, fail 0, skipped 2`, the two skipped with the reason `fakes a process through a Node --require preload, which a compiled hb does not load`:

- `test/run-retrospective.test.mjs:125`: a stopped task script ends the filing in the CLI too: the passed run keeps its verdict and exit status 0, and the stop is printed.
- `test/tools-announce.test.mjs:62`: AC 5, AC 6: hb tools announces each missing tool on stderr before downloading, leaves JSON on stdout, and is silent about installed ones.

**Criterion 4.** `npm test --` with the ten files and `test/compiled-hb.test.mjs`: before exit 0, `tests 161, pass 161, skipped 0`; after exit 0, `tests 163, pass 163, skipped 0` (the two new tests).

**Criterion 5.** `HB_TEST_BIN=$PWD/hb-linux-x64 HB_TEST_BIN_LOG=<log> HB_ALLOW_FULL_SUITE=1 npm run test:bin`: exit 0 in 467 s, `tests 4269, suites 171, pass 4258, fail 0, cancelled 0, skipped 11, todo 0` (section DH-1112: exit 1, `tests 4252, pass 4226, fail 17, skipped 9`). The 11 skipped are the nine of section DH-1112's run (Windows-only tests and others whose own condition skips them) and the two preload tests above. The stand-in rewrote 1,134 hb starts (1,121 `spawnSync`, 13 `spawn`) against DH-1112's 1,177, and left 82 starts of another `bin/hb.mjs` to Node: `test/shipped-pins.test.mjs` 30, `test/lane-shared-host.test.mjs` 29, `test/release-command.test.mjs` 6, `test/run-cli-fallback.test.mjs` 6, `test/run-builder.test.mjs` 4, `test/harness.test.mjs` 2, `test/legacy-names.test.mjs` 2, `test/run-retrospective.test.mjs` 2 and `test/package-licence.test.mjs` 1.

**What this leaves unmeasured.** The Windows and macOS binaries (not built or started here), and a real run integrated by the binary: the execution contract's `node` was checked through the suite's integration tests and a fake `node` on PATH, not on a live landing.
