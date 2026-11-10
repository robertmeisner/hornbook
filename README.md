# Hornbook

<img src="docs/assets/logo.png" alt="Hornbook hb monogram inspired by a handled hornbook" width="96">

![Hornbook delivery flow: groom, build, review, integrate, verify, accept](docs/assets/hero.png)

`hb` builds versioned AI coding harnesses from remote and local components and installs them into any project. It adds files beside your own and never overwrites `AGENTS.md`, `CLAUDE.md`, your settings or your skills.

Three things are versioned separately:

- **Builder:** this repository, the `hb` CLI (`package.json`).
- **Harness release:** an immutable build, such as `hornbook-0.2.0`.
- **Active harness:** the release a project has activated, in `.harness/active.json`.

Building a candidate or editing a component never changes the active harness. Only `hb activate` and `hb rollback` do.

New here? Start with the [guide](docs/guide.md). Design: [docs/decision-record.md](docs/decision-record.md). What works and what is blocked: [docs/capabilities.md](docs/capabilities.md). Working on this repository's tests: [docs/testing.md](docs/testing.md). Its `npm test` runs only the files named `*.test.mjs` under `test/`; helpers and fixtures may live there too, and each test may run for at most 40 minutes. Its `npm test` fails on detected leaked test processes, naming the responsible file; [process cleanup and guard limits](docs/testing.md#leaked-test-processes) describes the coverage. It also shares the cores among the test runs going at once: each run prints a `# hb-test-concurrency` record line with its cap and the number of runs going, and the gate records that line as `testConcurrency` in `checks.json`. [docs/testing.md](docs/testing.md#several-builds-at-once) explains the rule.

## Requirements

Node 22+, Git and Git Bash on Windows. The programs Hornbook starts run without a command window on Windows. Agent CLIs are optional per surface: Claude Code, Codex. Archon and RTK are pinned downloads handled by `hb apply`.

Install `hb` once on a machine:

```bash
npm install -g <path-to-dev-harness>
```

Or call it directly as `node <path>/bin/hb.mjs`.

## Add it to a project

```bash
cd your-project
hb init --local-remote
hb apply
git add -A
git commit -m "Add Hornbook"
git push
```

`--local-remote` is only for repositories with no remote; Archon worktrees need one. Skip it if you have `origin`.

`hb apply` writes `harness.json`, which you own, and detects your test commands into `checks`. If no checks are detected, set them in `harness.json` and run `hb apply` again. Commit the generated paths: Archon worktrees contain tracked files only. `.codex/config.toml` and `.codex/hooks.json` are machine-local and stay out of git.

A failed `hb apply` prints one `hb: <message>` line on stderr and exits 1, so a script or an agent can stop instead of carrying on as if the harness were active. A refusal before activation writes nothing outside `.harness/` except the generated `harness.lock.json`; a failure after activation, such as a tool download, can leave the project files it already wrote. A component `overlay` must be `null` (no overlay) or an object of JSON patches, and any other value is refused with a message naming `harness.json`, the component and `overlay`. Running `hb apply` again after a failure rebuilds a release that was never activated at the same version, prints `Replaced never-activated <id>.` and needs no version bump; a release any recorded state names is never removed this way.

If the project keeps its own Markdown task list in a non-empty `backlog/` folder, move that folder aside before `hb apply`: it is not imported. After activation, import the task list once with `hb task migrate <file> --stage <ID>=<status> ... --po <po> --coordinator <name> --as <host:name>`.

A project with no harness at all—no `harness.json`, no `.harness/active.json` and no `.harness/bin/task.mjs`—says so: `hb brief` prints one `no harness yet` block naming that route, and every `hb task` command exits 1 with the same route on one `hb:` line. `hb brief --json` gives one object, `{ "noHarness": true, "text": "<the block>" }`.

Teammates install `hb`, clone, and run `hb sync`. It rebuilds the release that matches the clone's commit, installs the tools and adds the machine-local entries. Plugins load after they accept the Claude Code workspace trust dialog, because Claude Code skips repository plugins in folders it does not trust. Codex needs the project trusted, and `/hooks` review for the RTK hook.

On one machine, Archon registers one clone per remote, and a run hb starts keeps its worktree entries out of your own Git config: it reads a harness file that includes your files. A second clone needs its own `ARCHON_HOME`. A probe, scratch or test run that starts Archon sets its own `ARCHON_HOME` too, because the project it registers would otherwise show in your Archon Web UI. `hb run` never treats another job's project registration as this run's, and `hb doctor` lists the projects left behind; [Archon projects and probes](docs/guide.md#archon-projects-and-probes) has the details.

## Extend it

Your own skills, rules and instructions keep working as they are, so anything in `.claude/`, `.agents/`, `AGENTS.md` or `CLAUDE.md` stays yours. To add something to the harness itself:

```bash
hb component add my-rules skills --local ./harness/my-skills
hb component add their-plugin plugin --git owner/repo
hb component disable read-guard
hb component remove shunt
hb component set ponytail source '{"type":"git","repo":"DietrichGebert/ponytail","constraint":"5.3.3"}'
```

Then build, validate and activate. A component that supplies a skill listed in `archon.workflowSkills` cannot be disabled: `hb component disable` and `hb component set <id> enabled false` refuse it, and [Your own version of a workflow skill](docs/guide.md#your-own-version-of-a-workflow-skill) shows how to keep your project's own copy. In `harness.json` you can also set `checks`, `archon` (provider, model, effort) and project policy lines:

```json
{
  "name": "shop-api",
  "version": "0.1.0",
  "extends": "hb:default",
  "checks": { "test": "npm test", "lint": "npm run lint" },
  "testBudget": { "fileSeconds": 60 },
  "policy": { "append": ["Database migrations need a rollback script."] }
}
```

By default the policy tells every agent to write task text, reviews, records, commit messages and documents in the language of the task and repository, not one it remembers from other projects. To use another language, say so in the project's `AGENTS.md` or `CLAUDE.md`, which take precedence over the policy.

Short rules that every agent and workflow step must receive go in `policy.append` in `harness.json`. The project's own working instructions go in a committed `AGENTS.md`, with a `CLAUDE.md` that imports it (`@AGENTS.md`); `hb doctor` warns when no `AGENTS.md` or `CLAUDE.md` is committed, because workflow worktrees and other machines only see committed files. `hb` never writes either file.

To build on a shared harness kept in git, name it in `extends` as `git:owner/repo@1.2` (or `git:<URL>@1.2`, or `git:<absolute path>@1.2` for a local repository). `@1.2` is the newest stable 1.2.x tag, as git components read a version; with no version it is the newest stable tag, or HEAD when there is none. A `//<folder>` after the version reads that folder's harness.json, as in `git:owner/repo@0.12//profiles/default`. Each pin is written under `bases` in `harness.lock.json` at its exact commit, so every machine gets the same version. A relative path, a range such as `^1.2`, and a URL with a token, password, query string or fragment are refused; sign in through git's credential helper or an SSH key. See [Making it yours](docs/guide.md#making-it-yours).

Projects can opt into quick and full checks with `checkTiers`; see [check tiers](docs/guide.md#check-tiers) for the result format and failure evidence. Without it, `checks` retains its existing behavior.

`checkLimitSeconds` is the limit that fails a check on time: a check that runs past it (60 minutes by default, or 15 times `suiteSeconds` when that is larger) is ended and recorded as failed; on Linux only the check's own process is ended, and its child processes keep running until they finish or the run stops. `testBudget` sets time budgets that are only reported, never enforced: `suiteSeconds` for each check (240 by default) and `fileSeconds` for each Node test file (off by default, `null`; for Node's built-in test runner without its own `--test-reporter`). The verify step prints `slow check <name>: <s> s, budget <b> s` and `slow test file <path>: <s> s, budget <b> s` for each one over its budget.

To run some workflow steps on another provider, model or effort, add an optional `workflow-models.yaml` next to `harness.json`, with one `key: value` per line:

```yaml
default: claude/opus high
harness-task.review: codex/gpt-6.1-sol high
review*: codex/gpt-6.1-sol medium
```

`default` is required and covers every AI step that no other key selects. A key is a step (the node id in the workflow source, such as `review`, never `review-r2`) or `<workflow>.<step>`, and `*` in the step matches any run of letters, digits, `_` or `-`. A workflow-qualified key wins over a plain key, and an exact key wins over a wildcard. Two matching wildcards with no exact key fail the build. A value is `<claude|codex>/<model>`, optionally followed by an effort (`low` to `max`). The effort is a request that Archon moves to the nearest level the provider offers, and loop steps keep `archon.effort`. `hb build` writes each step's provider, model and effort into the generated workflow files, so a changed mapping gives a new release content hash. It also lists the mapping in `release.json`. `hb tools` registers every provider the release uses. `hb run` records the provider and model Archon actually bound to each step under `bindings`, and blocks a run with `node <id> ran on <p>/<m>; the release maps it to <p>/<m>` when they differ. Codex steps run with full file access, no approval prompts and no hooks; `mutates_checkout: false` is what stops them changing the worktree. A UTF-8 byte-order mark at the start of the file is ignored. Without the file nothing changes.

Set `"jev": true` in `harness.json` to let Jev, a typed decision service installed on the machine, answer the adjudication proposal and the coordinator's two reading checks; it is off by default and inherited from an `extends` profile. The `propose-jev` step asks Jev for every open finding and converts its answers into the agent's proposal shape. A code finding that names a path absent at its reviewed commit, as a whole token in a backtick code span or a Markdown link label, gets a verified absence record instead: the path is checked against that exact commit's tree and cited as `evidence/absence/<sha256>.json`, holding the full commit ID, the path and `"absent": true`. A run whose findings fit sends a single request, and a larger run sends consecutive requests; each request is at most 96,000 characters, an estimate of Jev's documented 32,000-token limit and not a token count, and image data is not counted. If the launcher is missing or fails, an answer needs review, a code finding names no file and has no verified absence, a reviewed commit is unavailable or invalid, a finding is too large for a request on its own, or the conversion breaks a limit, the agent's `propose` runs as before, and `hb run --check` prints `proposed by: jev <model>` or `proposed by: agent (<cause>)`. `jev/route.json` counts the Jev calls started in its `requests` field. `hb task jev-check <id> --for adjudication|acceptance` prints Jev's answer and cited reference per finding or criterion without writing anything, and `--image` sends PNG or JPEG acceptance screenshots through the launcher's image route. Sent to Jev: the task file text, finding texts, the receipts they came from, the files a code finding names at its head or their verified absence records, the acceptance criteria, the valid verify, review and recheck receipts, and any image you name. The shared launcher holds the key; the harness never reads or stores it. See [Jev mode](docs/guide.md#jev-mode). Hornbook itself sets `"jev": true` from this release on, and DH-101 measures the result against the agent steps.

Instead of the file, `"modelSet": "<name>"` in `harness.json` picks one of four ready-made sets: `claude-only` (every AI step on `claude/opus`), `openai-only` (every AI step on `codex/gpt-6.1-sol`, so no step runs with the Claude plugins), `deepseek-only` (every AI step on `claude/deepseek-flash`, DeepSeek V4.1 Flash) or `mix` (Codex reviews, grills and rechecks, Claude builds). `mix` names the default workflows. A set without an effort uses `archon.effort`. A project's workflow-models.yaml wins over `modelSet`, and `hb build` reports which one it used as `modelSource`. `deepseek-only` needs your DeepSeek key as `DEEPSEEK_API_KEY` in your environment, not in a file; `hb run` stops without it. `hb run` points the whole Archon process at `https://api.deepseek.com/anthropic`, so a release cannot mix DeepSeek with other steps, and runs started from `hb serve` are not covered. Claude plugins, hooks and skills still load. See [Choosing the model for each step](docs/guide.md#choosing-the-model-for-each-step).

To build your own harness for another field, such as 2D games or video, keep a repository of your own whose `harness.json` extends this builder at a version, for example `"extends": "git:owner/repo@0.12//profiles/default"`, and add its skills, plugins, checks and policy text. Tag it, and others install it by that git reference and take builder updates with `hb update`. See [Building a domain harness](docs/guide.md#building-a-domain-harness).

## Everyday commands

Start a session with `hb brief`. In a project with a harness it is a read-only summary of project state that saves a snapshot for the next brief, and by default it fetches origin and the backlog ledger; use `--no-fetch` to avoid those fetches. It prints the active release and its drift, the runs in progress and the finished runs not yet recorded, task branches of unfinished tasks that hold another release, the backlog's stage counts, claims, next actions, what to claim, run in parallel and refine next, decisions waiting for people and delegations, what changed since the previous brief, spend from `docs/costs.md`, and where the rules are recorded. A part it cannot read says `unavailable: <reason>` and the rest still prints. `--json` gives those parts as JSON, `--no-fetch` avoids the network, and `--now <iso>` sets the time leases are measured at. In a project with no harness at all—no `harness.json`, no `.harness/active.json` and no `.harness/bin/task.mjs`—`hb brief` reads nothing, fetches nothing and saves no snapshot: it prints one `no harness yet` block naming `hb init` (add `--local-remote` if there is no origin), then `hb apply`, the moved-aside `backlog/` folder and the one-time `hb task migrate <file> --stage <ID>=<status> ... --po <po> --coordinator <name> --as <host:name>` import. There, `--json` gives `{ "noHarness": true, "text": "<the block>" }`, and every `hb task` command exits 1 with the same route on one `hb:` line.

```bash
hb brief
hb brief --json
```

`hb report [--since <ISO time>] [--json] [--now <ISO time>]` prints the status panel: the running, needing-you and ready counts on the first line, then Needs you, Done, Running, Next and Numbers. `--since` sets the window (24 hours before `--now` by default) and `--now` the moment it reports; both are ISO 8601 times. `--json` gives the same data without Markdown. An unreadable part appears as an `unavailable` item instead of failing the command. Spend is provider-native: Anthropic's own reported dollars, Codex as tokens, and DeepSeek's balance with its change since the previous report when `DEEPSEEK_API_KEY` is set (one read-only request, the snapshot kept at `<git common dir>/hb/report-balance.json`). A report to a person uses this command through the `hb-report` skill, in the panel shape rather than free chat.

To re-resolve each component to its pin, build, validate and activate in one step (activation only if valid; a moved release is refused):

```bash
hb upgrade
```

Before installing a candidate, `hb upgrade` compares every task and its derived stage in one frozen backlog snapshot using both releases’ readers. A missing or incompatible reader, unreadable task, or changed stage refuses the upgrade and restores the manifest and lock; an existing ledger requires an active reader. A project without a ledger can install its first release.

`hb upgrade` and `hb update` report the active release and pinned Archon CLI separately from the console they observe. `hb upgrade` carries them in text and `--json` output, including the unchanged-release early return; a live console serving an older Archon is `restart-required` even when the release is up to date. `hb update` refreshes only the lock, so a different Archon pin is `planned` with `activated: false`, never active or running. An unrecorded, exited or unreadable console is `unconfigured`, `unavailable` or `unknown` and is advisory, not a build gate. A foreground `hb ui` start records the project, release, pin, host, pid and start time; see the `hb ui` entry.

`hb update` and `hb upgrade` download each tool's checksum file on every refresh, even when its pin is unchanged, so a re-uploaded asset is still refused. A transient failure (HTTP 408, 429, 500, 502, 503 or 504, a network or body-read failure, or a 5-second timeout) is retried, at most three attempts in total, after 200 ms and then 400 ms; `Retry-After` does not extend those waits. Any other HTTP error fails at once, and a failure after the last attempt names the component and the last error. A sustained outage still blocks a full refresh, while `hb upgrade --locked` reuses the lock without downloading checksums.

The same steps one by one:

```bash
hb build --bump minor
hb validate .harness/build/my-project-0.2.0
hb install .harness/build/my-project-0.2.0 --no-activate
hb activate my-project-0.2.0
git add -A
git commit -m "Activate harness 0.2.0"
git push
```

`hb validate` fails a release that pins no Archon tool and names the missing tool: "the release pins no Archon tool".

For a tool (Archon or RTK) after a pin change, the check comes after activation, because the new binary must be installed first:

```bash
hb build --bump patch
hb install .harness/build/my-project-0.2.1 --no-activate
hb activate my-project-0.2.1
hb sync
hb doctor
hb validate .harness/build/my-project-0.2.1
```

`hb sync`, not `hb tools`, because it also writes the machine-local entries such as the Codex RTK hook. The full order, with the release-notes step and the run check, is in [Keeping the harness up to date](docs/guide.md#keeping-the-harness-up-to-date).

Run `hb outdated` explicitly to check current outside component pins. It makes no automatic changes, and `HB_NO_UPDATE_CHECK` suppresses remote lookups. The weekly tracked update route is in [Keeping the harness up to date](docs/guide.md#keeping-the-harness-up-to-date).

A release can be activated while runs are in flight: each run is checked against the release it started on, so the switch does not fail it.

```bash
hb update
hb diff .harness/build/my-project-0.1.0 .harness/build/my-project-0.2.0
hb rollback
hb doctor
hb uninstall
```

`hb update` re-resolves each component to its pin, refuses a moved release for an exact pin, and re-resolves the pins of any `git:` bases, and prints the lock diff, with `~ <reference> <old> -> <new>` for a base that moved; `hb update <component>` leaves the bases at their pins. A source without release tags takes an exact `commit`; a range in your own `harness.json` still moves within that range. `hb uninstall` removes harness-owned content, keeps files you edited and reports them, and leaves `harness.json` and the lock.

`hb doctor` also reports, for the latest passed `harness-task` and `harness-groom` runs, one line per Claude step: its shell calls, the calls RTK rewrote, its piped calls with a rewritten part, and the skills it called. The RTK row names the version the user's Claude hook runs. The guide lists each count.

`hb doctor` also lists the Archon projects whose folder is missing or lies in a temporary folder, the leftovers of probe and scratch runs, with the action for each: remove it in the Archon Web UI, and give the run that registered it its own `ARCHON_HOME`. These warnings describe each folder, never a run's registration time, and they do not change a run's verdict. It also counts the Archon worktree entries in your Git settings whose folder is gone, per file; hb never edits those files. A run gives Archon a harness Git config that includes your own files and takes the new entries itself, so a run hb starts never adds to your files; see [Archon worktree entries](docs/guide.md#archon-worktree-entries-in-your-git-settings). It warns on Git 2.43, which a historical Linux run observed leaving a copied backlog fixture worktree pointing at the original, and names Git 2.56 as observed to pass; no other release was measured, so it states no minimum.

`hb doctor` also reports a skill the release reuses from your own folder (`~/.agents/skills` or `~/.claude/skills`) whose copy changed or went missing, with the line `reused skill <folder>: your own copy changed or is missing; run hb apply`, one for each copy. A workflow run is blocked with the same line. Run `hb apply`, commit what it writes and run again.

`hb rollback` needs the earlier release in `.harness/releases`. In a fresh clone, go back through git history instead.

`hb doctor` and `hb init` end with a `Next steps` list when the project is missing something it needs. Each item says what is missing, why the project needs it, who does it (`you` for a person at the machine, `agent` for an agent), the exact command, and how to check it worked. `hb doctor --json` carries the list as `nextSteps` with a `nextStepsNote` string or `null`; `hb init` prints the list on stderr and adds the two fields to its JSON. `hb apply` ends with the manual steps and includes them in its JSON output.

`hb guide` prints the agent guide of the active release: its map of this installation (release, components, workflows, checks, commands and roles), the route for improving the harness, and the recovery steps for a refused gate or a blocked run. Every build also ships that guide as the generated `hb-guide` skill for Claude Code and Codex, so agents load it before they work. `hb guide` exits 1 and names the missing step when no release is active or the release has no guide.

Agents choose safer calls as described in [Unsafe commands](docs/guide.md#unsafe-commands).

If skill discovery omits `hb-guide`, read the installed `SKILL.md` for the surface you run on: Claude Code uses `.claude/skills/hb-guide/SKILL.md` and Codex uses `.agents/skills/hb-guide/SKILL.md`. Only your own surface's path applies, and a project that does not configure that surface need not have it. A workflow node that cannot find its guide stops its assignment and reports the missing guide to its coordinator, without starting a workflow or silently skipping it.

Every workflow run leaves a branch and a worktree behind. To see what can go, and then remove it:

```bash
hb clean          # lists only; it fetches origin and changes nothing else
hb clean --yes    # removes exactly what the listing shows for removal
```

Agents may list candidates but leave removal of others' worktrees and branches to the person.

`hb clean` lists, each with its reason, the merged run branches (`hb/<workflow>-<digits>`) and the worktrees of finished runs that hb has checked, with their sizes. It also lists every branch and run worktree it keeps. It always keeps every task branch (`hb/task/<id>`) at every stage, DONE included, and any branch a receipt on the fetched ledger names (a claim's top-level `branch`, a migrated claim's `claim.branch`, a non-commit string `head`, or a verify's `integration`; a null `head` names no branch), as well as run records and logs (Archon's artifacts, logs and workflow sources, `.harness/runs.jsonl`, `.harness/last-run-*.log`), branches with commits no kept branch holds, and worktrees of unfinished or unchecked runs or with uncommitted changes. With a fetched `hb/backlog`, a missing `.harness/bin/task.mjs`, an unreadable ledger or a malformed receipt stops it before removal. Before the first removal it verifies that origin's `hb/backlog` still holds the commit the listing was made from, or still has none: on a directly accessible local origin whose refs use Git's files backend it takes that ref's lock and holds it until the last deletion, so a concurrent update cannot land in between; on a URL origin it re-reads the ref once with `git ls-remote`, so an update landing after that re-read is not prevented. A changed or unreadable ledger, or a lock it cannot take, fails every planned removal. Without a fetched backlog it keeps task branches as before. Origin branches are removed only when origin is the local remote that `hb init --local-remote` made and its refs use Git's files backend. A failed run keeps its worktree until `archon workflow abandon <run-id>` finishes it. `--json` gives the same result as JSON, and `--yes` cannot run inside a workflow run. `hb run --check` of a run whose worktree was removed reports the worktree as gone.

## Backlog

The backlog lives on its own branch, `hb/backlog`, shared through the project's remote, and is checked out at `backlog/` (excluded from your code branches). Each task is one Markdown file in the Backlog.md format, so you can also view it on a Backlog.md board. Every change is one pushed commit, so several agents can work at once without overwriting each other.

To view the backlog in a browser, serve Backlog.md 1.55.3 from a disposable copy of the ledger's `tasks/` and `config.yml`; the `hb-delivery` skill's board reference has the Linux and Windows Git Bash steps: `git fetch` and `git archive origin/hb/backlog tasks config.yml` into a temporary folder, then `npx -y -p backlog.md@1.55.3 backlog browser --port 6420 --no-open` and open <http://127.0.0.1:6420>. Nothing is installed in the project or globally. The board is for viewing, search (`backlog search --plain`) and export (`backlog board export`); it shows a snapshot, so replace the copy to refresh it, read a task's stage with `hb task status`, and read Scope, Excluded, Open Questions and the roles with `hb task show`. Task edits always go through `hb task save`; the board never writes the ledger. Stop the server with Ctrl+C.


The coordinator sets priority at creation and reviews it before each batch and at least daily with `hb runs report` (DH-191). High means work the owner wants now, work blocking delivery or another task, a safety rule, or a response to measured speed or quality loss; medium means planned improvements; low means branding, long-term research, or work waiting on upstream. The groom proposes a priority with a reason in Implementation Notes; correct an existing priority by editing and saving the task. `hb task status` shows a missing priority as `none`, and `hb task groom` reports it as `no-priority` for every unfinished task, including parents. A READY task without acceptance criteria cannot be claimed and goes back to grooming.

```bash
hb task init --prefix APP --as claude:me
hb task new "Rate-limit the export endpoint" --priority high --as claude:me
hb task save APP-1 --as claude:me
hb task groom
hb task status APP-1
hb task ready APP-1 --channel "chat: approved" --as human:pat
hb task next --as codex:worker-1
hb task next --parallel 3
hb task set parallel.max 3 --as human:pat
hb task optimise add --option "Batch two builds" --effect "wall time falls" --evidence "APP-9 run r1: 40 min against 55 min" --status works --as claude:me
hb task optimise confirm O1 --evidence "APP-12 run r4: same" --as claude:me
hb task optimise list
hb task who
hb task history --task APP-1
hb task lesson "The claim refused after a release" --task APP-1 --as claude:me
hb task backfill-acceptance --as claude:me
```

`hb task new` writes the full form: every section from Description to Implementation Notes, each with a one-line hint under its heading and the marker lines to type the text between. The hint lines are not read. `--description "<text>"` fills the Description section instead. Trailing spaces and blank lines at its ends are dropped, as in every section. `hb task save` names each section whose heading lacks a marker line, or has only one of its two, and prints no such note for a complete file. The meaning of each field is in [docs/guide.md](docs/guide.md#the-fields-of-a-task).

For a claimed task whose claimant is also its coordinator or PO, `hb deliver APP-1 --as codex:worker-1` runs the existing task workflow and waits for host integration. It stops on a pause, open findings, an unfinished journal it cannot identify or missing authority. Running it again after such a stop resumes the one identified source run or integration from its journals and run records instead of launching a duplicate, and an ambiguous identity is reported with the exact `hb run --check` or `hb run --recover-launch` action. A successful return is `acceptance-required`, with a packet naming the task and version, release, reviewed and integrated heads, verify receipt and checks, reviews, open findings, criteria, owner and any current delegation: the owner or an existing authorized delegate assesses the integrated result and records their own bound decision with `--expect-version`, `--expect-verify` and `--expect-integrated`, which refuses without writing if the task, verify, head or current authority moved. The driver does not adjudicate findings, handle multiple actors, or accept on their behalf. The claimant must also satisfy implementer and integration authority. The candidate is remote: verify its exact revision, then before local operator or release work fetch and fast-forward only a clean checkout on the correct branch whose HEAD is an ancestor; preserve dirty or diverged work. Run operator checks against that revision. A different claimant uses the advanced manual route; never relaunch an unchanged coordinator-blocked task.

An accepted task's page shows its acceptance: its acceptance criteria and Definition of Done items are ticked, and its Final Summary holds one `hb-acceptance` record that names the accepting actor (and the delegation, when it was not the owner), the decision, the version, the verify receipt with its checks, and the reviews recorded before the decision. A reject, a scope change, a new version or a reopened child clears the ticks and removes the record in the same commit. `save` keeps the ticks and record only as the receipts decide, and says so when it changes them. `hb task backfill-acceptance --as <actor>` applies the rule to every task in one commit and prints the ids it changed and the DONE tasks no owner decision binds; a second run changes nothing.

`hb runs report [--days <n>] [--end <date>] [--json]` reports runs by UTC day and workflow: runs, passes, first-time passes, median wall time and rounds, USD and input, cached, non-cached and output tokens. A passed task or groom run is first time when it has one completed review or draft round; without a round count it is not first time. Other workflows count all passes. A dash means unavailable; partial sums and medians show their covered run count.

At least daily and after each batch of acceptances, the coordinator runs `hb runs report`, compares it with the previous period, records changes worth acting on and measures adjustments before keeping them. The optimisation log records the choices the coordinator makes about how the work runs (a model, how many builds run at once, a test rule), each with its measured effect, its evidence and a status (`works`, `fails` or `unclear`). `optimise list` shows the entries by weight: an entry's weight halves for every half-life since it was last confirmed (7 days, or `optimisation.halfLifeDays` in `harness.json`), and an entry below 0.25 is marked `re-test or archive`. `optimise archive` takes an entry out of the list and keeps its reason; archived entries stay in `optimisation.jsonl` at the root of the ledger. The half-life is release content: `hb build` writes the `optimisation.halfLifeDays` value from `harness.json` into the release, and `optimise list` reads the copy the active release installed. So an edit to `harness.json` changes the list only after a new version is built and activated with `hb upgrade`, and rebuilding the same version with a different value is refused. See [docs/guide.md](docs/guide.md#the-optimisation-log).

Edit a task's file in `backlog/tasks/`, then `save` it. State is derived from receipts, such as Grill findings, adjudications, PO and owner decisions, claims, runs, reviews and verification, and never from the `status` field. `status` shows every gate and what it still needs. `claim` and `next` are exclusive across clones: the first push wins, and the others are told who holds the task. `next` and `next --parallel <n>` propose READY tasks in one order: first the tasks that unblock the most others (the not-DONE tasks that depend on them, directly or through a chain of not-DONE tasks), then higher `priority` (`high`, then `medium`, then `low`; a missing or other value counts as medium), then the smaller run text, then the id, with numbers compared as numbers, so `DH-9` comes before `DH-10`. Each `next --parallel` line reads `DH-12 Title (unblocks 2, high, 6.1k)`: what the task unblocks, its priority as written (or `no priority`), and its run text in thousands of characters. A task's `paths` lists known files it changes and adds, one per entry; a folder is named only when the task creates it, with a trailing `/`. Paths and the implementation plan guide planning, not an exhaustive file or method restriction. Ordinary authorized local work may choose related files, helpers and proportionate improvements for the outcome; Scope, Excluded, explicit restrictions and role boundaries bind. Notes grant no authority. Before editing newly identified paths, batch them in `hb task path-ownership <task> <path...> --json`; stop for blocked or unavailable evidence. The result is an advisory snapshot, not a reservation or permission; integrate shared ordinary files serially. A task is *in flight* while its claim holds its paths: its derived stage is before VERIFY. Claims are kept after review, but from VERIFY on they no longer hold their paths; a task that goes back to an earlier stage holds them again. Overlap is graded on the path strings alone. The root (`.`), a folder (an entry with a trailing `/`, or whose last part has no `.` after its first character, such as `src`, `.github` or `Makefile`), a folder that contains the other entry, an entry with `*` (it stands for the folder that holds its first `*`, so `*.md` is the root), or the same file on the exclusive list blocks: the claim is refused as `<id> paths overlap <holder>, claimed by <actor>: <own path> (<id>) and <holder path> (<holder>)`, with one pair per blocking path joined by `; `. The same exact file anywhere else is shared: both tasks may run, `claim` names the shared files on stderr, and integration lands them one at a time. Two backlog-wide settings in the ledger's `hb.json` govern parallel work: `parallel.max` (tasks in flight, default 3) and `parallel.exclusive` (default `package.json`, `package-lock.json`, `harness.json` and `harness.lock.json`). Only a person changes them, with `hb task set <key> <json> --as human:<name>`. `hb task next --parallel <n>` writes nothing and needs no actor: it proposes up to `n` READY tasks that can run at once, capped by `parallel.max` minus the tasks in flight, names each one's shared files and says why every other READY task was skipped. When nothing is proposed it gives the reason and one line for each unfinished task, and `hb task next` says the same when it claims nothing (it exits 1). `hb task ready` refuses, with exit 1 and nothing written, a decision by someone other than the PO or a recorded delegate (a task whose `po` field is empty says so and tells you to set it and run `hb task save`), a paused task, a parent task (its children are decided instead), and an approval that would leave the task short of READY, naming the missing requirement; a decline is recorded whatever the requirements state, except on a paused or parent task. Coordinators claim the whole set under separate `--as` names, run each task in its own worktree, and integrate them one at a time; `groom` reports a task that names a whole folder under the rule `coarse-paths`. `who` and `history` show who took what. Every write names its actor with `--as <host>:<name>`. A malformed argument, for example `--as` with no value, prints `task: <message>` on stderr and exits 1.

An accepted code blocker or should remains open for repair. An independent review or recheck must explicitly mark each source receipt and finding resolved on a newer descendant head; the recorder checks Git ancestry. An empty recheck does not establish that any finding was repaired. Later unresolved integration coverage blocks acceptance even if branch coverage resolved the finding. The task can return to REVIEW without owner rejection, and verification and owner acceptance must follow the repair evidence. Older receipts can be supplemented by a new recheck. See [Weighing findings](docs/guide.md#weighing-findings).

Releasing a claim on finished work keeps the work. If the task was at VERIFY, ACCEPTANCE or DONE by the receipts recorded before the release, it keeps its stage and every review, verify and acceptance; only the claim ends. Releasing unfinished work returns the task to the pool, and it needs a new PO decision before it is claimed again. That new claim restarts a stale task branch: when origin's `hb/task/<ID>` has no commits of its own (none outside `origin/<integration>`), it is moved to the current integration head, which becomes the claim baseline, and a `note:` on stderr names both heads; a branch with commits of its own is left where it is and keeps the first claim's baseline. No write may quietly move a task back: a write that would is refused, naming the task and both stages, unless it records new code review evidence, is an owner `reject`, a `scope-change`, a new task version, or a release of unfinished work, or the task depends on a reopened task (`dependency reopened`), is a parent whose children changed (`children changed`, subject to the accepted-parent link protection below) or is a parent of a reopened child (`child reopened`). Those print a note on stderr instead. Add `--dry-run` to any write to see the files, receipts, refs and stage changes it would make, without writing to the backlog or pushing anything; with `--json` it prints `{ dryRun, command, ledger, unchanged, files, receipts, refs, stages }`, described in [docs/guide.md](docs/guide.md). After each write, `backlog/` moves to the ledger tip and keeps your other unsaved edits. If an unsaved file also changed on the ledger, the checkout stays put and a note names the file. To update it, copy your edit of the file aside, run `git -C backlog checkout -- <file>` and `git -C backlog merge --ff-only refs/remotes/origin/hb/backlog`, then reapply the edit and save.

The run message includes the title line, Description, Scope, Excluded, paths, permissions, environment, dependencies, Acceptance Criteria, Definition of Done and Implementation Plan with labels and list numbering; other fields, Open Questions and Notes do not count.

A task's run text, the message `hb run` hands a workflow, has a size budget of 20,000 characters, or `maxRunChars` in the ledger's `hb.json` (a new ledger writes `"maxRunChars": 20000`). `hb task show <id> --json` reports the task's `size`, `hb task ready` refuses to approve a task over the budget and names its three largest sections, and `hb task groom` lists each unfinished task over it under the rule `over-budget`. `harness-groom` adds a `SIZE` blocker to an over-budget draft, so the round does not settle. A task that cannot fit is split: the drafter writes a short parent and complete child drafts, and the coordinator creates each child with `hb task new`, sets its `parent_task_id` and grooms it.

Each task also has a size class, S, M, L or XL, from its run-text characters, acceptance criteria, plan steps and paths (S up to 6000 characters, 5 criteria, 5 steps and 4 paths; M up to 12000, 10, 10 and 8; L up to 20000, 15, 20 and 15; XL above L). `hb task groom` reports each unfinished XL task under `oversized` with `consider splitting`. The grooming round shows the class of its proposal and adds `SPLIT` and `GROWTH` nits. `hb task sizes` (read only) lists, for each finished task, its estimate and its delivered size: files, and lines of code, tests and docs of its last verified range, with its groom and review rounds. The cost record `docs/costs.md` shows these figures in a size-per-task table and a size-per-class table.

`hb task save` refuses a newly effective parent link to an accepted task, or one that would invalidate an accepted ancestor. Use a dependency or a separate follow-up task instead. This also applies when unlinking breaks a cycle and makes another link effective.

A task whose front matter has `parent_task_id: <id>` is a child of that task, and a task with children is a parent. Linking or unlinking never changes a task's version. A parent's stage is the earliest stage of its children, so it closes by itself once every child is DONE; its own receipts and `dependencies` are ignored. A parent cannot be claimed (`<id> is a parent task; claim one of its children: <ids>`), `next` skips it, and `hb doctor` counts only leaf tasks, printing the parents as `parents <n>`. `list` shows each parent with its children indented beneath it and `(parent, <done>/<n> children DONE)`; `list --status <stage>` lists leaf tasks only. `groom` applies its work rules to leaf tasks only and adds `parent-link` (a missing parent, a parent loop, a dependency that loops through parent links and is treated as a cycle, a parent's own dependencies, a claim kept from before the split) and `parent-coverage` (each acceptance criterion of a parent that names none of its children). A parent's `status` copy follows its children; when it is out of date on an unchanged file, `hb task save <id>` writes only that copy and prints `saved <id>`. See "Splitting a task" in [docs/guide.md](docs/guide.md).

Reads reuse a fetch of the backlog made in the last 30 seconds: set `HB_FETCH_WINDOW` to change that (`0` fetches every time), or add `--no-fetch` to skip the fetch. Writes always fetch. A backlog fetch or ref update that collides with another git process in the same repository is tried again, up to five times within about two seconds; a workflow gate's fetch of the backlog or of origin's branches is retried the same way. A person may delete the cache under `.git/hb/cache`, for example after a git upgrade; agents leave caches intact unless the owner asks.

`hb task lesson <text> --task <id>` adds a dated line to that task's Implementation Notes without changing its version or stage; without `--task` it creates an IDEA labelled `improvement`. Use it to record friction instead of working around it. `hb task improvement --title T --body FILE --cause C --run IDS --as A [--judge] [--json]` is how the retrospective files an improvement idea: it creates an IDEA labelled `improvement` whose Description ends with `Cause: C`, and files nothing when an open `improvement` task has the same cause line or title (`{ filed: false, reason: 'duplicate', task }`).

Agents load the generated `hb-guide` skill before they work, follow the `hb-delivery` skill, which ships to Claude Code and Codex and covers backlog management (finding, creating, editing and splitting tasks, grooming, decline records and backlog health) as well as delivery from READY to acceptance, with its scratch-board reference for showing the backlog, the `hb-archon` skill, which ships the same way, when they create, change or validate the project's Archon workflows, and the `hb-testing` skill when they write or review tests. Without `hb` installed, run `node .harness/bin/task.mjs <command>`. Inside a run started by `hb run`, `HB_CLI` names the absolute entry point of the CLI that started it, so a node whose shell cannot find `hb` on `PATH` runs `node "$HB_CLI" <command>` under the same read-only backlog access; [Run workflows](#run-workflows) has the details.

`hb task status APP-1 --json` and `hb run --check <run-id> --as claude:me --json` include `actionable`, with `blockers` (objects with `message` and `references`), `next_action` (string or null), and `references`. A reference is `{ "kind": "ledger", "value": "<commit>:<ledger-relative receipt path>" }` or `{ "kind": "run", "value": "<run-id>:<artifact-relative path>" }`; a run ID alone identifies the run when no artifact is available. Empty arrays mean none are known, and null means no action is needed or can be determined. Missing evidence is reported without an invented path. For example, a running check has an empty blocker array and an action to check later. A JSON adjudication inspection includes the proposal text and digest; confirmation verifies the original bytes.

A run check can record receipts, deliver a passing claimed task branch, file suggestions and update the cost record; checking a running run records nothing. JSON keeps the same exit codes and side effects as the ordinary check. See [task and run status](docs/guide.md#a-task-from-idea-to-done).

The ledger's integration default is `main` when absent; set it with `hb task set integration '"hb/task/DH-2"' --as human:<name>`. New tasks and standalone improvement ideas use it for baseline and integration. Run filings can copy both fields independently from `--source-task`; run IDs are evidence only. Claim, next, brief and doctor warn about differences without blocking an approved alternative. The approved task target remains binding: if wrong, the PO or delegate uses `hb task scope-change <id> --reason <reason> --regrill`, changes and saves the task, then runs grooming and obtains READY approval again. Notes cannot authorize a target change, and existing tasks are not migrated.

## Run workflows

`hb run`, `hb deliver`, `hb run --check` and `hb run --wait` use the verified host recorded for the workflow release. Development source may advance independently. The host is retained under `$HB_HOME/.dev-harness/hosts` (or `~/.dev-harness/hosts`); keep it while any run may need it. For local bootstrap and recovery, use `hb host import --path <local-builder-source>`; for an older run use `hb host import --check <run-id> --path <local-builder-repository>`. See [host snapshots and recovery](docs/guide.md#host-snapshots-and-recovery).


```bash
hb run harness-groom --task APP-1 --as claude:me
hb run --check <run-id> --as claude:me
hb run harness-task --task APP-1 --as codex:worker-1
hb run harness-adjudicate --task APP-1 [--subject task|code] --as claude:me
hb run harness-recheck --task APP-1 --subject task|code [--head <sha>] --as claude:me
hb run --check <run-id> --as claude:me --digest <sha256>
hb run harness-integrate --task APP-1 --as claude:me
hb run --check <run-id> --as claude:me [--reconcile | --close]
hb run --recover-launch <launch-id> --as claude:me
hb run harness-selftest "check the gates"
hb ui
```

A run that takes longer than the command that starts it, such as a `harness-task` run, starts in the background: `hb run harness-task --task APP-1 --as codex:worker-1` confirms that Archon has named the run, prints its JSON summary with `run`, `log` and a `wait` command, and exits while the run goes on. Later, `hb run --wait <run-id> --as <you>` prints a progress line at least every 25 seconds until the run pauses or ends, then records its receipts as `--check` does; a pause or a stop ends the wait and records nothing for a pause. `hb run --check <run-id> --as <you>` on a run still going prints verdict `running` and records nothing. Interrupting a wait cancels nothing. A run is recorded only when a wait or a check reads its completed outcome. If a launch cannot be confirmed, it exits nonzero with its log and recovery information; it is never retried automatically. `--detach` remains supported. `--detach` goes with neither `--check`, `--wait` nor `--digest`; `--wait` goes with none of `--check`, `--digest`, `--subject`, `--task`, `--branch` or `--no-worktree`. The guide's [Starting a run in the background](docs/guide.md#starting-a-run-in-the-background-and-waiting-for-it) section explains the failure cases.

`hb ui [--project <dir>] [--port <n>]` serves Archon's Web UI at <http://localhost:3090> in the foreground, resolving the active release's pinned Archon CLI on every start and recording the project, release, expected pin, host, pid and start time in `.harness/ui.json`. For autostart, use your own configuration with an explicit `--project` path and the stable `hb` command rather than a version-specific Archon binary. After an update, `hb upgrade` reports a live older console as `restart-required` even when the release is up to date; inspect the configured startup target and `/api/health`, then restart manually. Unknown or unconfigured console state is advisory and adds no build gate, and `hb ui` never edits, restarts or stops a service. `hb run` prints its own verdict from Archon's event log and a host-side check of the harness files, and writes `run-record.json` into the run's artifacts. With `--task`, it also records the run's receipts on the backlog.
After the summary it prints, on stderr, a table of the tokens each step used: input (all), which includes the cached input, cached, non-cached and output, and USD only where the provider reports it, since token counts are not a price. An unreported value shows as `unknown` and makes the total partial. The run record keeps these numbers in `tokens`; a `harness-task` run receipt keeps them as first recorded, while `hb run --check` shows the current ones. When `docs/costs.md` has `hb:costs` marker lines, hb regenerates the tables between them after each run that prints a summary and leaves the file for the coordinator to commit. See [What each step used](docs/workflows.md#what-each-step-used).
After each run `hb run` and `hb run --check` also run a retrospective, set by `improvement` in `harness.json` (default `{ "retrospective": "blocked-only", "file_to": "project" }`; Hornbook uses `always`). It looks for a failed final gate, a review cycle at its round limit, a Jev fallback and an unusually slow or heavy step, writes `retrospective.json` into the run's artifacts, keeps a local record in `.harness/friction.jsonl` and files a cause seen in two runs as an `improvement` idea through `hb task improvement --as hb:retrospective`. The summary's `retrospective` field says what it found and filed; it never changes the verdict or the exit code. Its text is scrubbed of secrets, absolute paths and e-mail addresses before it is written or sent to Jev, and a run whose starting release cannot be read gets no retrospective. With `file_to` `upstream` or `both` it writes a draft report to `.harness/upstream/<cause>.md` for the owner and never publishes it. See [Learning from its own runs](docs/guide.md#learning-from-its-own-runs).
A step can also report friction, a stale or wrong instruction or a better way as a suggestion: after its assignment it may write at most 3 items to `$ARTIFACTS_DIR/suggestions/<node-id>.json`, each of kind `harness`, `process`, `project` or `task` and at most 600 characters serialized. After a run reaches `completed` or `failed`, `hb run` and `hb run --check` file each valid item as an open `improvement` idea for the PO to triage, and a `task` item also leaves a dated note on the run's task. The summary gains `suggestions`, and when the run left suggestions `suggestions: <line>` is printed once on stdout; a collection failure prints `suggestions: failed: <cause>` on stderr, and neither changes the verdict or the exit code. See [Suggestions from steps](docs/workflows.md#suggestions-from-steps).
Every kind of project work has a workflow; [Which workflow for which job](docs/guide.md#which-workflow-for-which-job) says which one to run and what needs none.

Before any Archon process starts, `hb run` refuses a run that would fail late, such as a `--task` run without an actor of the form `<host>:<name>`, or a `harness-task` run whose task is not claimed by `--as`. A task branch made with an older harness release is refused too, with the commands that fix it, and so is a `harness-task` task whose `integration` branch origin does not have; `hb run` never changes branches itself. When that older task branch has no commits of its own, the refusal offers release-and-claim-again first, which needs the PO's approval again and moves the branch to `origin/<integration>`, before the merge it also prints; a merge keeps the old claim baseline, and the commits it brings in are left out of the review.

To cancel a run, run `hb run --cancel <run-id>`. Interrupting the launcher or a wait does not cancel the run.

### Spend limits

Every run stops at a spending limit, and a project stops starting new runs once a day's spending reaches its daily limit, so a mistake costs a known amount. Set them under `limits` in `harness.json`; a key you leave out keeps its default, and limits merge key by key, base profile first:

| Key | Default |
|---|---|
| `runUsd` | 30 |
| `runTokens` | 60000000 |
| `stepUsd` | 10 (at most `runUsd`) |
| `dayUsd` | 1000 |
| `dayTokens` | 1500000000 |

The defaults come from Archon's record of the dev-harness runs on 2026-11-04: the largest run cost $16.59 (b9676e43), the most tokens in one run were 29.3M (14842127), the largest capped (non-loop) step cost $3.17 (18c1d83c, draft-r1), and the heaviest day used at least $272.68 and 348.6M tokens across 84 runs. The run limits sit about twice above the largest run, `stepUsd` about three times above the largest capped step, and the day limits three to four times above the heaviest day.

- **What counts:** tokens are input (including prompt-cache reads and writes) plus output, as Archon reports them per step; USD is the cost the provider reports, which on a subscription is the API-equivalent price, not a charge. Codex reports tokens only, so on Codex steps only the token limits apply. Only AI steps (Archon kind `agent` or `loop`) count; a finished AI step without usage is printed as `unmetered steps: <steps>`.
- **How:** `hb build` gives each Claude prompt step `maxBudgetUsd: <stepUsd>`, so Claude stops it and the run reports `spend limit: step <step> reached its $<cap> cap`. While a run goes, `hb run` reads its finished steps' spend every 15 s and, at `runUsd`, `runTokens`, or today's spend plus the run's at `dayUsd` or `dayTokens`, prints `stopped: <reason>`, ends the run's Archon process tree and cancels the run in Archon; it checks the final spend against the run limits once more when the run ends. The verdict is then `blocked` with `spend limit: <reason>`.
- **The day:** `hb run` refuses any workflow once today's spend for this project reaches `dayUsd` or `dayTokens`. Today is the local calendar day, counted per machine from Archon's record of this project's runs that started today, including runs still going and runs started outside `hb run`. New runs start again after local midnight. `hb doctor` prints `spend today $<usd> of $<dayUsd>, <tokens> of <dayTokens> tokens, <n> runs`.
- **Raising a limit:** edit `harness.json`, then `hb build --bump patch` and `hb apply`. No flag or environment variable skips a limit. A release built before spend limits runs on the defaults.
- **Known limits:** a step that does not enforce its own cap (every Codex step and every loop step, today harness-task's `implement`, bounded by 3 iterations, the largest recorded $9.33 and 25.7M tokens in 962bc708) finishes before hb can stop the run, so it can go past the run limit. Runs that start together each check the daily limit at their own start, so together they can pass it by up to one run limit each. A run whose last step crosses the daily limit is not blocked for it; the next start is. Runs started from `hb ui` or the Archon command line are counted, but only `hb run` stops them.

[Spend limits in the guide](docs/guide.md#spend-limits) has the details.

### The workflows

- **`harness-groom`:** repeats a draft, two parallel fresh-context Grill reviewers and a synthesis until nothing material remains, three rounds at most. The end of `hb run --task`, or `hb run --check`, records only the rounds whose files match what the workflow's own bash nodes printed, and a run with a round mismatch is reported as blocked and leaves the task text unchanged. A run that reaches its round limit with a blocker or should finding still open keeps its final proposal on the task instead, with one note saying the task is unsettled and the final findings as a task recheck, when every round matched and the release, baseline and worktree checks passed. It still fails at its limit, and the task cannot reach READY until the coordinator adjudicates those findings and the PO decides. A groom run refuses a proposal whose sections do not read back, naming each problem, so a misspelled marker cannot drop a section. Its checks cover the outcome; the path list guides planning and work with more than 6 acceptance criteria or plan steps is split unless the coordinator keeps it whole. The coordinator then adjudicates the findings; the PO or recorded PO delegate records their own decision with `hb task ready`.
- **`harness-task`:** implements the approved task until the checks pass. It then repeats review, fix and re-review until the reviewer approves the current head, three rounds at most, and ends with a final gate. Drafts, fixes and re-reviews continue an earlier session (the drafter its previous round, the fix the implementer, the re-review the previous review), while the Grill reviewers and the first review start fresh. The review covers the task's own change, `origin/<integration>...HEAD` (three dots), not the integrated code the task was built on; its first review also reads each merge the task branch made since the batch baseline with `git show --remerge-diff`, so a conflict resolution that drops the task's work is reviewed. `hb build` reports a continuation it starts fresh because the model mapping puts it on another model than its source. After each valid review fix, the configured checks run on the committed tree before the next review. Their results and logs are in `post-fix/<round>/checks.json` and `post-fix/<round>/check-<name>.log`; a completed failing check goes to the next review and fix, even if the reviewer approves. Missing or malformed evidence, a timeout or a check that cannot start blocks the run, as does reaching the round limit with failures. The final gate still requires passing checks for the final tree; a complete passing result is reused only when the clean HEAD, tree, check configuration, release, runtime and check limit match, including a fix's post-fix result, and the checks run otherwise. The stop check likewise runs the configured checks only for a complete report on a clean committed candidate; any other state records `checks: not-run` and starts no suite. Implement and fix run only the checks closest to their change, one at a time, never the full project checks unless the project's own instructions require them, and a time finding never justifies weakening a test. When a round's fix commits nothing, the workflow stops at that round: `fix-check-r<n>` fails with `GATE FAILED: round <n>: fix-r<n> committed nothing; HEAD is still <commit>; findings in reviews/<nn>.json`, and that failed node's error is where the message appears in hb ui and in Archon's run log (quoted in `workflow_error`, and in an `exec_output` event's `stderr_tail`); `run-record.json` keeps only node states, not output. The full findings stay in `reviews/<nn>.json`: read them, fix why the fix committed nothing, and run again. A build works only from the claim baseline: the task's integration branch reaches the run as `HB_INTEGRATION_BRANCH`, and the commit checks refuse a merge, rebase, pull or cherry-pick of another branch into the task branch and count the commits since the run started, from the start commit in `provenance.json`, which must be Archon's checkout baseline for the run; the coordinator integrates finished work afterwards. The host, for a claimed task, tries delivery when a terminal `hb run --task` ends, before recording its run and eligible reviews. A completed, failed or cancelled run fast-forwards `hb/task/<ID>` on origin to the run's head: `hb run` tries it, and a refused publish is retried with `hb run --check <run-id>` once its cause is fixed. A branch that already contains the run is left alone; a passed run then exits 0. The implementer commits and never pushes. A run started without `--task` is never published. Only a `harness-task` message beginning `Backlog task <ID>` or a `harness-groom` message beginning with a backlog ID names a task; other messages are task-less. Wait and check report the verdict and record applicable run evidence without task receipts for task-less runs. A mismatched task id, a missing claim or a non-fast-forward is refused with `task branch not delivered: <reason>` and exit code 1, never force-pushed. A paused run is not delivered. A passed `--no-worktree` run and an explicit `--branch` run are refused; missing launch proof is refused too. A refusal defers reviews and records a null-headed run receipt; absent artifacts or provenance records no receipt.
- **`harness-adjudicate`:** proposes `accepted`, `rejected` or `deferred`, with a reason and evidence, for each open blocker and should finding of one task (`--subject task` or `code`). The proposal is not a decision: `hb run --check` prints it with its sha256, and only the coordinator's `hb run --check <run-id> --as <coordinator> --digest <sha256>` records it. Before it reports a proposal, its final gate fetches the ledger again and reloads the task and subject's open findings; a finding added, removed or changed in its source receipt, a changed task version or a paused task fails the run and names what changed, and you run the workflow again. Confirmation reads the ledger once more and stays the authority for a change after that gate. See [Weighing findings](docs/guide.md#weighing-findings).
- **`harness-recheck`:** rechecks one captured target, the task's current version (`--subject task`) or a full code commit (`--subject code`, the task branch head unless `--head <sha>` names another), as one fresh, read-only reviewer whose provider, model and effort come from the model file or model set. It proposes one recheck: for each still-open accepted finding, whether it remains unresolved, plus any new blocker or should finding with an id and severity. The workflow never writes the ledger; `hb run --check` prints the proposal and its sha256, and only the coordinator's `--digest <sha256>` confirmation records one recheck receipt naming the reviewer node and the coordinator. Its final gate fetches the ledger again and refuses a changed task version, disposition or selected finding, and confirmation refuses a target or selection that moved after the run. Use it after a task repair, a code repair or conflict resolution, and for the integration recheck; a broken recheck is recorded in the task and fixed through a task, never replaced by a host subagent. See [Rechecking a repaired version](docs/guide.md#rechecking-a-repaired-version).
- **`harness-integrate`:** runs no model. For a task at VERIFY, started only by its coordinator or PO, it merges the reviewed head into the pinned target with `git merge --no-ff` in an isolated worktree. `hb run` on the host then accepts only that exact two-parent merge, re-runs the release checks itself in a clean worktree, re-reads the task facts, the target and the `integration.allow` permission in `harness.json`, updates the integration branch by compare-and-swap, and records one verify receipt. A project whose CI runs on every push can set `"integration": {"allow": [...], "mergeMessageSuffix": "[skip ci]"}` in `harness.json` at the target commit: off by default, it is read and pinned at launch into the run message as a percent-encoded `suffix=` field, and the merge subject becomes `Integrate <task> (<reviewed 12>) <suffix>` (with no setting, `null` or an empty string the message and subject stay as they were). The value is opaque text of at most 200 characters with no control character, and a malformed or unencodable value refuses the launch with `bad-merge-suffix`; to keep CI from triggering at all, integrate into a branch that does not trigger it and advance the triggering branch separately. A refusal exits 1 with `integrate refused [<code>]`; `hb run --check <run-id>` retries the causes outside the code, and `--reconcile` lets the launch actor settle an ambiguous update once, after revalidating the pins and checks; it does not prove who pushed. The candidate and a content-preserving ledger fence are sent in an atomic push with leases on both refs. An interrupted unbound launch can be recovered by its launch actor when exactly one run has its recorded message; zero or multiple matches leave the journal pending. A code fix or an allow entry on the target needs a new launch. Tests prove this flow only against local fixture repositories, not real provider execution or authority over a real target. See [harness-integrate](docs/workflows.md#harness-integrate-merge-and-verify-finished-work).

Integration checks the run's release against the pinned target before merging; the reviewed task head may hold an older activation. If the target activation is stale, bring the target to the active release or bring the checkout to the release held by the target before launching again.
- **`harness-selftest`:** runs no model and proves that the gates block: a message containing `FAIL` must fail the required check, and one containing `REJECT` must fail the verdict gate. It records nothing on the backlog.

The builder unrolls each loop into visible rounds in Archon's graph, and a failure before a loop or an unsettled review-round limit blocks the run. Archon 0.14.0 may complete an exhausted native implement loop; the implement-result and verify gates still require a complete status and passing checks. Workflow nodes may only read the backlog, because `hb run` sets `HB_READONLY` for the whole run. Both launch paths set `HB_CLI` to the absolute path of the CLI entry point that started the run — the foreground run `hb deliver` starts and the supervisor `hb run` starts — and replace any inherited value; a node whose shell cannot find `hb` on `PATH` then runs `node "$HB_CLI" task show <ID>` and `node "$HB_CLI" report`. Quote the variable, because an installation path may contain spaces (`"%HB_CLI%"` in cmd.exe, `"$env:HB_CLI"` in PowerShell). The fallback is that same CLI under the same `HB_READONLY`: it grants no additional authority, and the read-only guard refuses a backlog write such as `hb task claim`. A node still never starts a workflow run, and the harness does not check which workflow was chosen. Work lands on a branch in a worktree and is yours to merge.

[docs/workflows.md](docs/workflows.md) explains each workflow step by step: its nodes, the checks before it starts, what it records and when, every way it can end with the next action, and a worked example.

## Shared prerequisites

Outside the project, the harness uses these locations:

| Path | Contents |
|---|---|
| `~/.dev-harness/tools` | SHA-256-verified Archon and RTK |
| `~/.dev-harness/cache` | Upstream snapshots |
| `~/.dev-harness/remotes` | Local bare remotes from `--local-remote` |
| `~/.archon` | Archon's database, providers and run artifacts |

Archon's Codex provider also adds a `trust_level` entry for each project to `~/.codex/config.toml`. The harness does not change any other agent settings.

For harness-task reviews, `hb run` and `hb run --check` compare each review file with the completed node’s full recorded output. A different verdict blocks the run; missing, incomplete or ambiguous evidence blocks it as unable to confirm and suppresses review receipts. A short output preview or an event response marked as truncated or paginated cannot confirm a review. Evidence at or above 32 KiB, spilled output, and multiple completion events for the same review cannot establish a verdict.

`hb doctor` reports `codex: no hook` when the recorded RTK command is absent from the project hook file. A `hook state unknown` result means the file could not be read or interpreted, so installation cannot be determined. An installed hook reports `project hook (trusted)` when its recorded approval matches, or `project hook (needs /hooks trust)` when approval is absent or outdated. `project hook (trust state unknown)` means approval could not be determined; it does not establish whether the hook was approved. Doctor reads approval from `~/.codex/config.toml` (or `config.toml` under `CODEX_HOME` when set), without changing it or displaying its contents. Reading approval requires Python 3.11 or later with its standard TOML parser; if it is unavailable, the trust state is unknown. Trust the project and review and approve its hooks with `/hooks` in Codex. Trust describes approval of the current hook, not whether the hook is enabled.

Code adjudications recorded before the repair-evidence rule, without its rule indicator, are legacy: their accepted findings do not require repair evidence. New adjudications apply the rule even to older findings; the last counted disposition controls. Before the next activation, the coordinator must record all DONE task stages, compare them immediately after activation, and record the comparison and result in the task. If any task leaves DONE, stop the release and roll back.

The plan ends with a `## Commit sequence` JSON fence listing numbered items with files, a one- or two-sentence change, and a proving test; design review checks that the first item is one small behavior, and the design gate validates the structure. The implementer starts at the first unfinished item and records its commit and passing test in `progress.md`; a partial checkpoint leaves it unfinished. The first empty try (HEAD unchanged from the run start or preceding try) receives a directive with commit 1’s files and change. This recovery is available once per run; a later empty try stops if neither criteria nor comparable checks improve. Invalid Git baselines or Git failures fail closed. Coordinator blocks and the configured retry limit take precedence.

Before planning, `harness-task` records the claimed task identity, version and numbered acceptance criteria in provenance. The plan creates `criteria.json` from that snapshot, and the implementer maintains it with evidence for each implementation requirement and any pending coordinator verification, alongside `progress.md`. Verification-only criteria remain pending for the coordinator. Completion requires a valid checklist, a fresh `implement-status.json`, a task commit and passing configured checks. After each incomplete unblocked try, checks run and their results are saved. The first valid try establishes a baseline; later tries must change the tree in a descendant commit, meet a previously unmet criterion with evidence, or reduce failing commands across comparable check results; otherwise they stop. The implementer writes a fresh `implement-status.json` after each try with boolean `complete` and nonempty `remaining` strings prefixed `run:`, `coordinator:`, or `verify:`; a complete report may contain only `verify:` items. Coordinator decisions stop retries; the final diagnostic reports the stop or the configured `implementMaxTries` limit (default 5).

Task front matter accepts inline lists or indented block lists of scalar values. Plain scalars may continue on equally indented nonblank lines; `>` folds such lines with a trailing newline, and `>-` omits it. These multiline scalars reject blank or more-indented lines, comments, a colon followed by whitespace, and whitespace followed by `#`; other folded indicators are unsupported. Existing `|` and `|-` literal blocks remain supported. Serialization writes lists in block form and quotes scalar values as needed, preserving trailing newlines.

`hb doctor` compares active claims with the active release using local origin-tracking refs. Refresh before relying on it with `git fetch --prune origin "+refs/heads/hb/*:refs/remotes/origin/hb/*"`; this updates and prunes cached hb refs, including deleted task branches, regardless of configured fetch refspecs. A failed fetch leaves the comparison unverified. Missing data is reported as unavailable. Run preflight remains authoritative; follow its recovery instructions or the stale-branch routes in the guide.

Refresh browser documents with `hb task docs refresh --as <actor>`.

Grooming proposes a parent and complete inline-list child drafts when criteria or plan steps exceed 10 (L or XL by that measure), independent of characters and paths, unless Implementation Notes record a coordinator decision to keep the task whole. Smaller tasks retain the split decision and budget rules.

The trial driver in `src/trial.mjs` validates scenario and arm selections and
positive trial-wide USD and turn limits. Live provider and Archon trial launches
are refused: descendant observation and enforcement have not been established.
The offline simulator retains redacted partial accounting evidence; it does not
establish live coverage or approval for spending. A fixture without `tasks.json`
is refused with an error naming the missing file, and the partial sandbox root
is removed.

Offline stubs use declarative observations; executable callbacks are refused.

Offline evidence represents unverified checkout paths, branch text and other free-form strings by length and SHA-256; launch and record links encode those facts. Provider session IDs and receipt fields must match their declared formats. Prompt text is retained only as length and SHA-256.

If a backlog task file is malformed, `hb task list`, `status`, and `next` refuse to use the incomplete ledger, and `hb doctor` reports the file. Repair the named `backlog/tasks/*.md` file and save it with `hb task save <id> --as <actor>`, then run the command again.

For a task-less run, `hb run --wait` and `hb run --check` report the run verdict and record applicable run evidence without looking up a backlog task or writing task receipts. Failed or cancelled runs exit nonzero; run gates still apply.

Grooming can repair a refused proposal in a remaining round: the drafter sees the refusal reason, and the first valid reviews are recorded as grills. Repeated refusals exhaust the existing round limit and fail the gate.

To release local source changes using existing external pins, run `hb upgrade --locked --bump patch`. This reuses the matching lock and caches; it does not attest that upstream releases remain unchanged. Run ordinary `hb upgrade` to refresh and verify pins deliberately. Missing or stale locks require an update first.

When an integration candidate differs from the reviewed range, an independent code recheck must cover the candidate before verify; run it through `hb run harness-recheck --task <id> --subject code --head <sha>` and confirm the proposal with `--digest`. A new-policy blocker without a disposition is resolved by later applicable independent coverage of that exact finding on a proven newer descendant; otherwise it requires adjudication. A later applicable unresolved result reopens it. New should and nit advice stays visible without blocking. Legacy should findings remain binding. Run `hb run harness-adjudicate --task <id> --subject code --as <coordinator>` to decide open findings. Rejected findings resolve; accepted findings require a repair and independent recheck with resolved coverage on a newer head before verify.

Task-bound `hb run harness-groom` and `hb run harness-task` accept a run-local message as context. It reaches the drafter or the implementer, reviewer and fixer; accepted repairs follow it in order. It does not change the ledger task or grant authority: current task requirements, exclusions, permissions and explicit restrictions prevail. Conflicts with binding requirements go to the coordinator; old Implementation Notes alone do not bind the run.

For coordinator delivery and recovery, see the [coordinator playbook](components/delivery/skills/hb-delivery/coordinator-playbook.md).
