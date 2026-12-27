# Rule history

Who set each rule of this repository, when, where and why. The rules themselves are in [AGENTS.md](../AGENTS.md), [the coordinator rules](coordinator-rules.md) and [the rule procedures](rule-procedures.md); this page binds nobody and grants nothing. The receipts on the backlog ledger stay the authority for roles and delegations. `human:robert` is the owner.

Until December 2026 these origins stood beside each rule. DH-2971 moved them here, so that an agent reads only what it has to do before it starts. When you add or change a rule, write its origin here, in your own words and without chat quotations.

## Rules for everyone (AGENTS.md)

### Working on hb itself

- **Outside contributors use GitHub Issues; only collaborators open pull requests.** An owner rule, tracked by DH-2561.
- **An agent chooses the files and methods an authorized task needs.** An owner rule on ordinary local implementation, recorded without a date or task.

### Backlog thinning

- **Every agent helps thin the backlog.** Set by `human:robert` in the coordinator session on 2026-11-19, after a merge of overlapping tasks. Overlapping tasks had collided in lanes on 2026-11-18 (DH-972/973, DH-974/983 and DH-959/805). Tracked by DH-996.
- **Small repairs go together until they fill one build.** The owner gave this direction on 2026-12-24. Every task pays the same price for its start, checks, review and landing, however small it is. Tracked by DH-2819.
- **Where the shipped text states it:** the policy's `Friction` rule, `Keep the backlog worth working from` in the hb-coordinator skill, and `backlog.md` and `coordinator-playbook.md` of the hb-delivery skill.

### What you write

- **Private details stay out of the backlog.** An owner rule. Hornbook keeps its workflow ledger private and publishes reviewed source.
- **An account is named by its profile or role.** Set by `human:robert` in the Claude Code desktop coordinator session on 2026-12-15, after both subscription addresses were found in this project's task records. Tracked by DH-2186; the check that refuses such addresses is DH-2187, and the removal of those already recorded is DH-2188. The shipped policy, the hb-coordinator skill and the hb-po skill state the same rule.
- **Commits use a listed address and a landing checks for private details.** `human:robert` asked for it in the Claude Code desktop coordinator session on 2026-12-18, after a private address of theirs was found on most of main's commits, so that it does not happen again. The listed address is the owner's GitHub no-reply address. Tracked by DH-2383.
- **Tasks are written for people.** Set by `human:robert` on 2026-12-08: titles and criteria were not written for people, and the first sentences of a task should let a person understand its scope. Tracked by DH-1690.
- **A visible change updates its topic page; the topic list is generated.** Tracked by DH-624, DH-1536 and DH-1783.
- **Every skill says when to use it.** Set by `human:robert` in the Claude Code desktop coordinator session on 2026-12-19: a description names the condition under which the skill is used. Tracked by DH-2402 and DH-2472.

### Test files and shipped workflows

- **Which files run as tests, and where the shipped workflows are changed.** Tracked by DH-879. `npm test` skips every file not named `*.test.mjs`.

### Generalise harness and test-practice fixes

- **A fix found here is made in the shipped components.** Set by `human:robert` in the coordinator session on 2026-11-30, so that every project gets it and not only this repository's own tests. Tracked by DH-1243.
- **Shipped guidance serves every kind of project.** Writing, research, design, planning and data work are kept in git too. The policy's Lean code line, the hb-engineering and hb-testing skills and the Kind-of-work paragraph of the hornbook-task prompts show how a rule says that it holds only for code or tests. Set by `human:robert` in the Claude Code desktop coordinator session on 2026-12-03. Tracked by DH-1436.
- **Every role knows the rules that make hb work best.** Set by `human:robert` in the Claude Code desktop coordinator session on 2026-12-18: product owners, implementers and reviewers should know the rules on splitting code and structuring tests. Tracked by DH-2365.
- **Apply `hb-testing` here and in the shipped skills.** Set by `human:robert` in the Hornbook Codex coordination chat on 2026-12-20, as delivery speeds up. Tracked by DH-2485.
- **Each behaviour is tested once, and tests are joined only with proof.** Set by `human:robert` in the coordinator's chat on 2026-12-26: tests are designed so that they cover the behaviour without many runs of the same thing, and every failure caught before is still caught. Almost every change added tests and almost none joined any, about 240 new test files a week. The rule took the place of an example and a few sentences that DH-2485 had put into hb-testing. Tracked by DH-3003.

### Judgement

- **A blocker's cause may lie in the harness.** Recorded without an origin.
- **A gate must be worth its cost.** Set by `human:robert` in the Claude Code desktop session on 2026-11-17: language model mistakes make a perfect process impossible, so checks are balanced against speed. Tracked by DH-922.
- **A finding only a rare case reaches is a follow-up idea.** Set by `human:robert` in the coordinator session on 2026-11-29: implementation is quick and lowers the chance of defects without trying to remove every one (80/20). Tracked by DH-1185.
- **`hb ui` views are a pleasure to use.** Set by `human:robert` in the coordinator session on 2026-12-03, tracked by DH-1468. They added the eighth point, elegance, in the Claude Code desktop coordinator session on 2026-12-10, tracked by DH-1828.

### Standing facts

- **The list** holds what no file the groom generates can show, and is tracked by DH-929. `facts.json` in a groom's artifacts folder carries the others: providers per workflow step, core count, the integration branch and its newest activation.
- **The landing times** were measured on 20 to 22 December 2026.

## Rules for the coordinator (docs/coordinator-rules.md)

### Authority and decisions

- **What the owner, the PO and the coordinator do.** `human:robert` decided in the Hornbook Codex project chat on 2026-12-13 that the owner owns and represents the business side of the product. Tracked by DH-2117. The hb-delivery coordinator playbook states the roles under `Authority and identity`.
- **The coordinator holds all three roles, and four decisions stay reserved.** Set by `human:robert` in the Claude Code desktop coordinator session on 2026-12-01. Tracked by DH-38 and DH-1292.
- **A measurement that needs a paid run is asked first.** Tracked by DH-145, with the optimisation log.
- **Private conversations never reach the public repository.** Tracked by DH-2585, first as a ban on chat words in every new record. `human:robert` made clear in the project chat on 2026-12-25 that the rule protects the public repository and what is published from it, and that the private task ledger may hold a person's short exact words where a gate needs them. Tracked by DH-2979, which also gave every command that records a person's decision a summary form.
- **A command only the person may run stays pending.** Tracked by DH-1116. The shipped policy's `Project rules` line says it to every session.
- **In a veto the coordinator decides as PO; `egm-brainstorm` stays optional; a new binding rule is recorded at once.** Recorded without an origin.

The hb-coordinator skill states these duties with their steps and limits:

| Duty in the skill | Set by, where and when | Task |
| --- | --- | --- |
| Offer useful disabled components; Check how components help the work | the owner | DH-2126, DH-2456 |
| When only a person can decide or act (READY approval, acceptance or rejection, resume and delegation too) | `human:robert`, coordinator session, 2026-11-27; what still needs the person's own command, 2026-11-28 | DH-1114, DH-1115; DH-1116 |
| Listen for project events | the owner | DH-2453 |
| Inform the person: offer the Hornbook UI (`hb ui`) | the owner, Hornbook Codex project chat, 2026-12-05 | DH-1545 |
| Inform the person: show scope and progress visually (hb-report too) | the owner, Claude Code desktop coordinator session, 2026-12-17 | DH-2306 |
| Keep every change in line with the goals | `human:robert`, ZCode coordinator session, 2026-12-19 | DH-2425 |
| Compare independent solutions | the owner, 2026-12-22 | DH-2617 |
| Keep watching every build until it settles (`hb watch --all --as <you>` or the pump) | `human:robert`, Hornbook Codex coordinator chat, 2026-12-05 | DH-1585 |

### Workflows are mandatory

- **Every task goes through the workflows.** Tracked by DH-18 and DH-19.
- **The fast lane is the one other route.** Set by `human:robert` in the coordinator session on 2026-11-26. Tracked by DH-1087.
- **A READY task is not edited.** An edit to a normative field changes the task's version (DH-2); correcting a wrong path without a new groom came with DH-642.
- **Split tasks.** The carried grills came with DH-1660.
- **A `coordinator:` item stops a relaunch, only blockers stop a build, tasks have a useful size.** Lessons of 2026-11-08, below.

### Models and accounts

- **Opus 5.6 on the work subscription, confirmed, never switched silently, told first.** Set by the owner in the project chat on 2026-12-21. Tracked by DH-2612; see also DH-2011 and DH-2608.
- **What a run without `--profile` uses, and reading each run's profile and account folder.** Set by `human:robert` in the Claude Code desktop coordinator session on 2026-12-09. Tracked by DH-1543 and DH-1772; `codex-builds` became the fallback with DH-2011.
- **Codex builds and reviews in `codex-builds`.** Set by `human:robert` in the coordinator chat on 2026-12-12, for building and code review. Tracked by DH-1998; the four groom steps (draft, grill-structure, grill-risk and synthesize) came with DH-2019 and `hornbook-conflict.resolve` with DH-2111. The build's preflight and launch show the profile's loop effort, or the task card's with the task as its source ([models](guide/models.md)).
- **Compare only within one class.** Set by `human:robert` in the coordinator session on 2026-11-28 (optimisation entry O58). Tracked by DH-1150. `hb metrics` reports every measure per model cohort (provider, model, class and effort of each step) and never pools cohorts; its cross-cohort views came with DH-1176.
- **Jev requests ask for one version.** Tracked by DH-2455.

### Releases and checks

- **A component's pin changes through a task.** Tracked by DH-151; the weekly update check by DH-151 and DH-177.
- **Activation.** Each run finishes on the release it started on (DH-100, DH-730), and a build works only from its claim baseline (DH-103). When the commands refuse: DH-663. Restarting a task branch without own commits: DH-102. Updating one with own commits: DH-27, DH-53, DH-55, DH-56 and DH-746.
- **The shared hb clone moves by the coordinator's decision.** Set by `human:robert` in the Claude Code desktop coordinator session on 2026-12-01. Tracked by DH-1333. The coordinator, the pump and the lane runner run hb from this checkout.
- **Routine checks stay local.** Tracked by DH-2440.
- **The check queue.** With three places, 42 landing checks took 22.6 minutes on average on 20 to 22 December 2026 (18.6 alone, 26.9 beside others); with four to six, 44 to 80 on 23 December. A replay showed longer waits with two. Tracked by DH-2805.

### Current owner reservation on publication

- **The reservation** supersedes DH-2380 for the existing `robertmeisner/hornbook` repository. The full hosted run for each release came with DH-2440.
- **Reviewing and sweeping what becomes public, and upstream proposals.** Tracked by DH-9 and DH-15.
- **The coordinator publishes further versions by itself.** Set by `human:robert` in the coordinator's chat on 2026-12-26, as a standing permission they can take back at any time, so that finished work reaches the people who use Hornbook sooner and no version waits for a separate answer. Every check before a version stays. Tracked by DH-2989, which also added the comparison of the code: the first public copy of 0.12.818 had replaced technical placeholder addresses in shipped code (DH-2988).
- **The coordinator closes fixed issues.** Set by `human:robert` in the Claude Code desktop coordinator session on 2026-12-08. Tracked by DH-1664.

### Learning from delivery

- **Costs.** The coordinator regenerates `docs/costs.md` until DH-23 automates it.
- **The optimisation log.** Tracked by DH-145.
- **Naming the largest delays.** Set by `human:robert` in the Claude Code desktop coordinator session on 2026-12-10. Tracked by DH-1780.
- **Lessons from the incident of 2026-11-08.** `human:robert` made them project rules on that day. The [incident report](incidents/2026-11-08-builds-stopped-finishing.md) tracks the follow-up work (DH-260 for the implement loop and task sizing). The seven lessons, now each in the section where it applies: measure outcomes (DH-789; the owner deferred the stop-builds alarm and the canary build on 2026-11-09), an agent that cannot finish stops the line, gate on defects and not opinions (DH-1282; should, nit and advice findings stay on their receipt), tasks of a useful size, one change at a time and measured, automation reports failure, and re-check behaviour after a model change.

### Files and worktrees

- **Helper agents borrow the repository.** Set by the coordinator on 2026-12-26 after the speed study the owner asked for: an abandoned lock file had stopped Git's own packing for a week, 82,058 loose objects (2.4 GB) had piled up, and every copy of the repository made landings wait for the disk. Tracked by DH-3000.
- **Project deliverables are kept in the project.** Set by `human:robert` in the Hornbook Codex coordinator chat on 2026-12-05. Tracked by DH-1586.
- **Finished worktrees are removed.** Set by `human:robert` in the Hornbook Codex project chat on 2026-12-05. Tracked by DH-1568.
- **The retirement of the legacy integration branch.** Tracked by DH-185; the helper came with DH-888 and its `--unless-retired` behaviour with DH-890.

### Weekly dependency review

- **The review.** Tracked by DH-2130.
