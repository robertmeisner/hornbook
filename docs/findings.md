# Findings about the outside services

`<store>` is the [selected user store](guide/overview.md#user-store).

The harness depends on three services that can change without warning: Jev (the AI decision service), DeepSeek (the
model provider a `deepseek-only` release runs every AI step on) and Archon (the workflow tool). This page records what
the harness learned about each of them, the evidence it learned it from, the probes that re-test it and what a probe
should observe while the fact still holds.

The same rows live in the code registry in `src/probe.mjs`; `test/probe.test.mjs` fails when the two differ on a
finding's id, service, version, evidence, probe ids or expected observation, in either direction, and when a finding
has no probe. A probe result
that differs from its expected observation is reported as **finding changed**: it exits 0, writes no backlog, and
says that it is for the maintainers of Hornbook, who file it there with `hb task new`; any other project has nothing
to do. A probe that cannot answer is an error or a refusal and exits 1. A probe whose own workflow Archon cannot load is such an error, not a changed finding: the
record names Archon's `failed to load` reason, because the probe never reached the behaviour it checks.

Every attempt appends one JSON line to `.hornbook/probe-history.jsonl` in the project. The file is local and
gitignored (`HARNESS_GITIGNORE` in `src/util.mjs`); `hb doctor --all` shows the last attempt per service and, when no
successful DeepSeek observation is recorded or the last is over seven days old, a reminder. A nonempty model mapping
that uses no DeepSeek model suppresses both its probe line and reminder; with no mapping they remain. Archon and Jev
remain visible either way, and doctor never calls a service itself.

## Findings

| Finding | Service | Version | Evidence | Probes | Expected observation | What a change means |
|---|---|---|---|---|---|---|
| F-JEV-1 | jev | jev-1.14.0 | recorded run 88926e75: accepted dispositions at probability 0.93 and 0.86 | jev-adjudication | d0 and d1 are selected accepted with probability at least 0.8 | confident acceptances are no longer dependable; re-read how the harness treats an accepted disposition |
| F-JEV-2 | jev | jev-1.14.0 | recorded run 88926e75: c0 and c1 needs_review false at 0.63 and 0.67; 2026-12-17 probe: c0 needs_review true at 0.75, c1 selected true at 0.85 | jev-adjudication | c0 and c1 each answer true or false, and neither is selected false | Jev confidently denies that a finding's own receipt settles it, or leaves a citation unanswered; check the citation fallback |
| F-JEV-3 | jev | jev-1.14.0 | DH-99 acceptance answer: 1 of 16 criteria selected | jev-acceptance | at most 2 of 16 m questions are selected and at most 2 answer false | acceptance asks far more of a person; check the acceptance screen |
| F-JEV-4 | jev | jev-1.14.0 | recorded run 88926e75 and the DH-98 acceptance answer name their model | jev-adjudication, jev-acceptance | each answer reports a non-empty model | the reported model cannot be recorded or compared between probes |
| F-DS-1 | deepseek | deepseek-flash | run ddb31044: a scratch groom completed with every AI node on deepseek-flash, about US$0.01 | deepseek-groom | hornbook-groom completes and every AI binding is claude/deepseek-flash | a workflow step is no longer on DeepSeek; re-read the model mapping and the price |
| F-DS-2 | deepseek | deepseek-flash | a review on deepseek-flash found a defect planted in the reviewed commit | deepseek-review | a finding in review.json names src/wrong.mjs | DeepSeek review no longer finds a planted defect; re-read review routing and quality |
| F-DS-3 | deepseek | deepseek-flash | run 96080a6c: the Claude CLI reported 54.39 USD for a DeepSeek run whose recorded tokens DeepSeek prices at about 0.46 to 0.93 USD | deepseek-groom, deepseek-review | the run record's costUsd is positive and below its Claude CLI estimate | the run record no longer prices DeepSeek from the CLI's Anthropic rates, or the table price is no longer below that figure; re-read the price table and the run record |
| F-ARCHON-1 | archon | 0.13.2 | a bash step names env, baseUrl and apiKey under workflow run --dry-run --json --exec-code | archon-ignored-keys | the dry run warns env, baseUrl and apiKey are ignored and prints the process ANTHROPIC_BASE_URL only when it is set | Archon now honours a step's own endpoint, key or environment; re-read the DeepSeek run environment |
| F-ARCHON-2 | archon | 0.13.2 | a loop node names context.resume under validate workflows | archon-context-resume | validate workflows exits 1 with 'context.resume' is only supported on command and prompt nodes | context.resume becomes available on loop nodes; re-read the loop workflow guidance |
| F-ARCHON-3 | archon | 0.21.2 | a foreground sleep 60 run under --no-worktree, once listed as running, is cancelled from a second process: 0.21.2 and 0.20.2 stop it, 0.19.0 refuses | archon-cancel | from 0.20 on workflow cancel stops the running run, which is then listed as cancelled; before 0.20 it says cannot be stopped from here and the run goes on | a foreground run can no longer be stopped from another process; re-read run stop and recovery |
| F-ARCHON-4 | archon | 0.13.2 | validate workflows in an empty repository and home | archon-default-assistant | validate workflows exits 1 with No default provider: set 'defaultAssistant' | an empty project validates without a default provider; re-read the project setup checks |

## The recorded requests

The two recorded requests used `jev-latest` and their answers reported `jev-1.14.0`. The hashes below identify those original requests.
Fresh probes change only the outgoing copy's model to `jev-1.16.0`. They send no project backlog and the shared launcher alone holds the key.
If the reported version is missing or differs, check the launcher before relying on a new result.

- `test/fixtures/probe/jev-adjudication.json` replays run 88926e75's adjudication request. SHA-256
  `61b811f99b1ce599a5b40a6bce20a3480b3106b3c54e47d5f1b828c9b4f85165`; questions `d0`, `c0`, `d1`, `c1`.
- `test/fixtures/probe/jev-acceptance.json` was captured with the claim-baseline code (`git archive
  045c356cf6ea829cc0dc4876b44e52076eb3c90e components/backlog`), so a later change to the request builder cannot
  alter it. SHA-256 `93dd6424da8971edfefabd013bce1bc9538e2fb126d555238abf3dc1f01edf2d`; questions `m0`..`m15` and
  `c0`..`c15`, over 16 acceptance criteria. `test/fixtures/probe/jev-fixtures.json` records the baseline commit and
  both hashes.

## The DeepSeek probes

Each runs one workflow in a disposable scratch project under the OS temporary directory at `hb-probe-<id>/deepseek-<probe>/project`,
created with `hb init --local-remote`, `modelSet: deepseek-only`, `jev: false`, `hb apply` and `hb tools`. The project
never holds the project's own backlog. The groom probe adds a REFINING fixture task and runs the real `hornbook-groom`
with `--no-worktree`. The review probe installs the fixture `probe-review` workflow, whose bash node commits
`src/wrong.mjs` marked `PROBE-DEFECT`, has one AI node review it on `claude/deepseek-flash`, and saves the answer to
`$ARTIFACTS_DIR/review.json`.

Before either probe runs anything, it prints `1 workflow run; <n> AI steps; high estimate US$0.05` (groom) or
`US$0.25` (review), and refuses with a named cause when `DEEPSEEK_API_KEY` is unset, the balance reports
`is_available` false, another currency holds a non-zero amount, or the high estimate would take this local calendar
month's recorded DeepSeek spend in this project's history past US$5. Both record the balance before, after and the
difference, and report the cost finding unchanged only when the run record's `costUsd` is positive and, when the record keeps one, below its Claude CLI estimate.

## The Archon probes

The four free probes copy `test/fixtures/probe/archon/` into an isolated project, start the installed Archon with
`ARCHON_HOME`, `HOME` and `USERPROFILE` in a fresh folder under `<store>/probe/<time>/`, with no model key, and
run no model call. The fixture workflows use only Bash and need no provider. Archon 0.19.0 accepts these workflows
even if they name an unavailable provider. For a prompt that needs the provider, Archon warns and exits
with status zero. `hb validate` rejects that warning. The offline stub in `test/fixtures/probe/archon/stub.mjs`
still rejects fixtures that name a provider, keeping the probes independent of installed providers.

## Running them

```
hb probe --list                       every probe, its service, free or paid, findings and expected observation
hb probe                              the free Archon probes
hb probe --only jev-adjudication      exactly the named probes
hb probe --paid                       every paid probe
hb probe --only deepseek-groom,deepseek-review --paid   only the paid ones among the named
hb probe --json                       the run records as JSON; --list --json prints the registry
```

`hb probe --help` shows `--only`, `--paid`, `--json` and `--list`. An unknown `--only` id is refused naming it.
`--paid` with `--only` exits 1 when no named probe is paid.

Two triggers run probes without being asked. After an `hb upgrade` that activates a release (or finds it up to date)
whose lock names an Archon version other than the last successful Archon observation, the four Archon probes run once;
`--no-probe` skips them, and `--no-activate`, a failed validation and an install error never reach them. When a Jev answer reports a model other than the last successful Jev observation, both Jev
probes run once in that invocation, even when `--only` named one. Nothing else runs a paid probe automatically.
