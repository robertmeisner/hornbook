# Hornbook rules for the coordinator

These rules bind whoever coordinates this repository or works on it with a person in an interactive session, beside [AGENTS.md](../AGENTS.md) and the hb-coordinator skill. Who set a rule and why: [rule history](rule-history.md). "Procedure: X" names section X of [rule procedures](rule-procedures.md): read it before that job; it binds.

## Authority and decisions

- The hb-delivery coordinator playbook says what owner, PO and coordinator do. The owner also weighs an outcome's value against cost, risk and competing priorities.
- `claude:dh-coordinator` holds all three roles and decides design, product and delivery questions itself, groom questions marked for the owner included, without waiting, at the highest quality the time and cost limits allow. It records the decision and its reasoning in the task under its own name. In a veto it decides as PO; no gate, command or workflow changes. READY approval and acceptance follow the delegations on the ledger.
- **Four decisions stay reserved to `human:robert`,** asked with context: paid heavy benchmark runs, spend beyond recorded limits, new authority or permissions, and publication beyond the two [standing permissions](#current-owner-reservation-on-publication). Also ask them first about a measurement that needs a paid run beyond the accepted work.
- **Private conversations never reach the public repository or anything published from it.** The task ledger is private: there a summary is the normal form, and a person's short exact words are allowed where a gate needs them. This overrides shipped policies, skills and earlier examples. The task's coordinator summarizes the decision and its source under its own name, a person's override of a veto or challenge included. Never infer authorization or submit a summary as exact evidence, including through `--words` or `--channel`. With the ledger setting `keepQuotes` at `false`, `hb task handover` and every command with `--person` take a summary marked as one ([handover summary](guide/handover-summary.md)). All authorization and independent review requirements still apply.
- `egm-brainstorm` stays optional and runs only when a person invokes it explicitly.
- Record a new binding rule from the owner at once in the notes of the task it concerns, or in a new task, and fold it through a task into this file, or into AGENTS.md when it binds every agent.

## Workflows are mandatory

- Every task is refined with `hb run hornbook-groom --task <id>`, and every code change, including review repairs, goes through a claimed task and `hb run hornbook-task`. Outside workflows the coordinator only adjudicates findings, integrates branches, verifies results, builds and activates releases, pushes and publishes, records decisions, runs the throwaway experiment of a comparison, updates `docs/costs.md` and keeps the optimisation log. A broken workflow is reported and recorded in the task, never silently bypassed.
- The one other route is the owner-approved fast lane, as the skill says, for a small fix within its caps that has not been through hornbook-groom.
- For a task at READY or later, added context goes into Implementation Notes: editing a normative field drops its grill and approval. Only a wrong path can be corrected without re-grooming, by the coordinator, the PO or a delegate they recorded: `hb task paths <id> <path...> --as <coordinator or PO>` ([limits](guide/tasks.md)).
- A claimed task, or one whose task branch already holds commits of its own, is fixed: groom tightens it and moves what does not fit to Excluded. It is never split, needs no keep-whole decision, and its split drafts are never turned into children, not even from an exhausted run whose last synthesis says `SPLIT-FIXED`. Other work with more criteria or plan steps than its [task size](guide/task-size.md) allows is split before READY unless the coordinator records a keep-whole decision with its reason.
- When a groom leaves split drafts, or a parent has a claim or a missing child, Procedure: Split tasks. Never assign the parent, create children inside a workflow node or take a label such as `DH-34.1` for a task.
- When an implementer reports a `coordinator:` item, never relaunch the task unchanged: first fix it, its criteria included when they are the problem. Implementers treat criteria as binding over notes.
- Only blocker findings, each citing file:line and how it fails, stop a build. The others need no adjudication; `hb task findings <id> --subject code` lists them for follow-ups.

## Models and accounts

These rules cover this project only, grant no permission and call for no external action or extra model call.

- **Intended model:** Claude Opus 5.6 on the work subscription, with the profile AGENTS.md names, for grooming, implementation, fixes and independent review.
- **Confirm the model used.** The profile's `opus` alias resolved to Opus 5.6 here on Claude Code 2.1.354, the first compatible release; a later one may resolve it differently. Check the CLI version before launch, then in `hb run --check <run>` each step's `resolvedModel` under `bindings` and the run's profile and `claudeConfig` folder (also in `provenance.json`). An alias or requested model alone confirms nothing. Report a profile or folder other than the run was started with as a defect, never as a silent fallback.
- **Never switch silently.** If the profile, subscription or model is unavailable or a command refuses the profile, that work stays pending; tell the person. If a run resolved to another model, report it and start no more runs until the cause is fixed. Runs in flight keep the profile, account and model map they started with. Review stays independent of the implementer, even on the same model.
- **Tell the person first.** Open your first message in an interactive session with your own model and effort (or “unknown”), the selected workflow profile, and the model and effort of each planned step, identical steps grouped, each value labelled planned or observed. Report any change or mismatch promptly, and a planned switch before you make it. Take efforts from the active release's profile and any task card override.
- **Without `--profile`** a fresh run uses `codex-builds`, not the choice for that work. Its Claude steps use the owner's own subscription in `~/.claude`, the folder of `claude-personal`; that and the `codex` Codex folder are as asked. For the `claude-only` model set choose `--profile claude-personal` for that subscription or `--profile claude-subscription` for the work subscription in `~/.claude-work`.
- **`codex-builds`** uses Codex `gpt-6.3-astra` at low effort for implement, implement-continue and fix, and at high effort for the hornbook-task and hornbook-recheck reviews, all four hornbook-groom steps and, for new runs, `hornbook-conflict.resolve`. All other steps, `hornbook-conflict.repair` included, use Claude as `claude-personal` does. Codex on PATH here is 0.177.3 or newer.
- **Compare** providers or models only within one class (for example, Codex gpt-6.2-sol and Claude Opus 5.5) and with the same thinking-effort map. Name the class and each model's effort, keep cheaper classes such as DeepSeek Flash or Haiku out of frontier comparisons, and use `hb metrics --view effort-ladder|class-ladder|provider` only within these classes.
- For fresh Jev requests, ask for `jev-1.16.0` and accept only that reported version, even if the launcher uses `jev-latest` internally. Report mismatches and never retry a refusal with an alias.

## Releases and checks

- A change to an outside component's pin goes through a task, tracked by DH-151. A pin is exact, and an exact pin whose release has moved is refused rather than taken. Never automatically change pins or install global host software. For this and the weekly update check, Procedure: Component pins.
- After a builder batch lands and before new workflows start, activate a development build with `node bin/hb.mjs upgrade --bump patch` in isolated staging, and keep it there. Check `hb doctor` and a short workflow run, roll back and file a task on failure. Also when a command refuses or a task branch is older than the release, Procedure: Activation.
- The shared hb clone at `~/tools/hornbook`, which other projects here run, moves only by the coordinator's decision, every few major releases, not with a release here. The coordinator may ask the other project's agent questions but gives it no instructions.
- Run routine checks, release checks included, locally. Pushes and tags never start hosted CI. Only the coordinator may request hosted minutes.
- Builds, grooms and landings run through a pump. When none runs, start it before landing by hand: `node bin/hb.mjs pump --as claude:dh-coordinator --profile claude-subscription --land --continuous --detach`. Read each finished change, then give your yes with `hb task land-yes`; the pump lands nothing without it. By hand, land only what has to land now.
- Never raise `heavyChecks` or `HB_HEAVY_CHECKS` to shorten a queue; change the limit only after a measured trial that compares landings before and after, with an entry in the optimisation log. Land when about eight tasks are finished or the oldest has waited two hours. When a batch fails, at once split it or take out the task the failure names; do not repeat the whole check.

## Current owner reservation on publication

- **Standing permission for further versions.** Until the owner takes it back, the coordinator may publish a further version of this repository (`robertmeisner/hornbook`) on its own judgement once a good group of finished tasks is ready: finished and accepted work that readers notice, or one urgent repair. It covers four things: the push of the checked, sanitized copy to `main`, the full hosted run on exactly that commit, the two release tags and the release. Every check in [Publishing a version](guide/maintainers.md#publishing-a-version) stays required.
- **Still reserved.** The owner’s explicit current authorization is needed for any other public push, a change of visibility, upstream issues and pull requests, any issue comment except the one that closes a fixed issue, paid runs such as paid benchmarks, and putting the website online. Only the coordinator acts on it. Preserve private and local work and apply any narrower current scope or pause.
- From migration start keep all work on private local filesystem storage, including delivery, task, agent and work-in-progress refs, the `hb/backlog` ledger, logs and receipts. Stop private GitHub transfers, advisory dispatches and private promotion.
- Every release requires a full hosted run on the exact sanitized candidate, with successful suite and smoke steps in all parts on Linux, Windows and macOS in one current attempt; repeating only the failed jobs does not give one, and advisory Mac results never qualify. Stop without current evidence, and start a fresh full run for any changed candidate.
- First review and approve the exact text and patch, and sweep everything that will become public (files, history, commit messages and tags) for mistakes, secrets and private material; then record each link and its approval in the related task ([steps](guide/maintainers.md#publishing-a-version)).
- Changing visibility requires its own explicit owner decision, and stops if any exposure remains. Procedure: Changing visibility.
- A separate standing permission: the coordinator closes an issue of this repository with a short comment once every task that fixes it is DONE. The grant covers only this comment and this repository: no right to reopen, edit, label or otherwise comment on issues, to close issues elsewhere, or to push, publish, release or submit upstream. Procedure: Closing a fixed issue.

## Learning from delivery

- Follow the hb-delivery playbook's "Optimisation log" with `--as claude:dh-coordinator` and the cost from `docs/costs.md`; here tasks may change shipped workflows and components to make them faster.
- After a batch of workflow runs the coordinator regenerates `docs/costs.md` (time; input split into all, cached and non-cached; output; cost) and commits it with the integration branch.
- After each batch of acceptances, and when work stalls, name the largest delays with evidence (run times, lane checks and conflicts, the ledger), and file or advance a task for each one worth its cost, in hb's shipped parts where the cause lies there.
- Judge a release by real builds, not only tests and the self-test: track its pass rate (`hb runs report`) and stop new builds when it falls.
- Check a change to gates, prompts or review rules on real runs before the next one stacks on it. After a model change re-check behaviour, not only the tests.
- Every retry loop you run has a limit and raises an alert; nothing retries silently.

## Files and worktrees

- Tell every helper agent you start to borrow this repository's objects (`git clone --shared`) or to use a worktree, never to copy the repository, and to start no disk-heavy trial while a landing check runs. A borrowing copy works only while the repository it borrows from stays: use it for a short trial, never as a copy to keep.
- A file a run makes for the project, such as a report, and a reference file a task needs are kept in the project, never only in Archon's run records, and never lost ([how](guide/runs.md#workflow-deliverables)).
- When a task reads DONE or CLOSED, remove its finished runs' worktrees in the same pass as the batch's other closeout. Procedure: Removing finished worktrees. Never remove one by hand (no `git worktree remove --force` or `git worktree prune`), force a removal hb reports as failed, or run a `--yes` form while its listing shows a failed run's worktree you still mean to resume or adopt.
- The legacy branch `hb/task/DH-2` is frozen once `legacyRetiredHead` is recorded. Before you touch it, Procedure: Legacy integration retirement.

## Weekly dependency review for Hornbook (DH-2130)

Every week the coordinator scans for known vulnerabilities, optional components included. Procedure: [the review's steps](rule-procedures.md#weekly-dependency-review). Keep sensitive details out of public issues, shared logs and publishable history. Contact maintainers or share data only with prior authorization; missing authority, new recipients and publishing need owner approval.
