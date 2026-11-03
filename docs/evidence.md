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

## RTK measurement

`rtk gain` on this machine, global scope, RTK's own estimate: 233.6M of 2,329M tokens saved (10.0%). This measures command output compression. It is not a measurement of total model tokens or cost.
