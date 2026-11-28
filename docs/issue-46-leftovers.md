# Issue 46 leftovers: five requests checked against the installed harness

These five dispositions become binding when the owner accepts DH-1027, and the coordinator then files each adopted follow-up with the plain command `hb task new <title>`, which takes the ledger's `main`. Each section below quotes its request, records what an installed project has today with the commands, task ids and files that were checked, and states exactly one disposition: delivered, adopt, decline or defer. The record ends with a draft closing comment for issue 46; it was not posted, and this build posted nothing, closed nothing and wrote nothing to the backlog.

## How this was checked

All checks ran in a local worktree of this repository at the claim baseline `1dba51d86d106a3b2eb57ea6f8340a9e9eb92145` of DH-1027, with release `hornbook-0.12.217` active (`.harness/active.json`).

- The ledger was read with `hb task list --no-fetch` and `hb task show <id> --no-fetch` at ledger commit `2f07fe6af29e8cc32d29ee39dc3f386eab4ff2e4` (`origin/hb/backlog`). That read showed DH-208, DH-511, DH-591, DH-630, DH-631, DH-634, DH-635, DH-636, DH-648, DH-653, DH-688, DH-707, DH-835 and DH-847 DONE, DH-627 and DH-639 CLOSED, and DH-703 REFINING and paused; every stage given for a task below is the stage that read showed, and a later ledger move can change an open task's stage.
- No open task planned the role-only edit of request 5, the command of request 3 or the builder shim of request 1: `git grep -i -E "hb trust|builder pin|role-only|id.mapping file"` over the 26 task files on `hb/backlog` whose tasks were open at the ledger read matched only this task's own file; the other matches are in finished or closed tasks, and DH-703 (open; REFINING and paused) plans release promotion and the install and update documents, not a builder shim.
- Code and document reads used `git grep` over `src`, `bin`, `components`, `docs`, `README.md` and `test` in that worktree; `hb --help` lists every command the build carries.
- The ledger settings (`git show origin/hb/backlog:hb.json`) set `integration` to `main`, keep the retired legacy branch as `legacyIntegration: hb/task/DH-2` with `legacyRetiredHead: afc127ffdc6fca4dc84c8cb59404ab8ccb775506`, and have the fast lane enabled.
- Delivery evidence for a task is its verify or direct receipt under `receipts/<id>/` on `hb/backlog`, which names the release and the integrated commit.

## 1. Per-project builder pin (issue point 3)

**Quoted request:** "resolve the builder per project from `harness.lock.json` (a small `hb` shim that picks the pinned builder), or document a supported side-by-side install."

**Current state.** `harness.lock.json` in this checkout has the keys `lockVersion`, `name`, `fingerprint` and `components` (read with a `node -e` parse of the file): it pins the release's components and tools, not the `hb` program itself. The supported per-project route is documented instead:

- `docs/guide/roles.md:31` says hb runs "either central (one `hb` on the PATH for every project, installed with `npm install -g`) or per project (a `hornbook` development dependency, run as `npx hb`); both were run through `hb init`, `hb apply`, `hb doctor` and `hb start` in throwaway projects", and the `hornbook` entry in `package.json` records the project's choice.
- `docs/readme-reference.md:15` gives the per-project install commands (`npm install --save-dev git+<its URL>#<commit>`, then `npx hb ...`), and `docs/cold-start.md:15` and `docs/cold-start.md:20` put the central-or-per-project question first in setup.
- `src/brief.mjs:28` has the setup ask that question before anything is installed. `src/doctor.mjs:881` prints whether the project chose the central or its own hb, and `src/doctor.mjs:878` warns when the shared hb runs in a project that keeps its own. In this checkout `hb --version` printed `shared: the hb on the PATH` and `this project chose the central hb`.
- A project whose release is older than the running hb is refused new runs and writing task commands until it updates, while its reads and ledger decisions still work (`src/session.mjs:202`), so a shared install keeps the projects working together, and the per-project install above is the route for a project that needs its own pin.

**Delivered by:** DH-707 (DONE; direct receipt `receipts/DH-707/20261111T214736237Z-direct-4c23e11f.json`, release `hornbook-0.12.112`, commit `b3d17ea45a0d003c37421a63fd56c35ff074342e`) added the install-mode question and the per-project install text; DH-635 (DONE; verify receipt `receipts/DH-635/20261113T041613013Z-verify-acf8fa7a.json`, release `hornbook-0.12.127`, commit `309de2b272b60ad55a77cf541bdf90a0cd627e7a`) gave each release a recorded builder version and the refusal for a project that is behind it. **Checked:** claim baseline `1dba51d86d106a3b2eb57ea6f8340a9e9eb92145`, release `hornbook-0.12.217`.

**Disposition: delivered.**

**What remains.** The first variant, a shim that resolves the builder from `harness.lock.json`, is not built: the documented route pins the builder commit in `package.json` and runs `npx hb`, while the lock names the release's components, and DH-703 (open; REFINING and paused at the ledger read) plans the install and update documents naming tagged versions, in a third child that waits for the first tagged version and has no assigned id yet.

## 2. Worktree retirement tied to receipts (issue point 5)

**Quoted request:** "retire a run's worktree when its receipts are recorded, and keep `hb clean` for leftovers."

**Current state.** `docs/guide/runs.md:95` says: "When `hb run --check` or `hb run --wait` records a run's verdict (passed or blocked; an adjudication or recheck once its proposal is confirmed), it retires that run's own worktree, its branch and its baseline checkouts with the same plan, checks and removal as `hb clean --yes`, and touches nothing of any other run." The same paragraph names the four kinds of run left to `hb clean`: a blocked `hornbook-task` run (its worktree serves `hb run --resume` or `--adopt`), a blocked groom, a groom recorded passed after a repaired refusal, and a run whose proposal still waits. `hb clean` itself lists and removes finished run worktrees and baseline checkouts, also when origin is a hosted remote (`docs/guide/runs.md:80-95`). Tests: `test/clean-retire.test.mjs` and `test/clean.test.mjs`.

An unresolved [operator stop](guide/runs.md#operator-stops) is a cleanup exception. Both automatic retirement and `hb clean --yes` preserve its recorded checkout and branch until the exact run is verified to have resumed in place or been explicitly abandoned with its checkout released.

**Delivered by:** DH-688 (DONE; direct receipt `receipts/DH-688/20261111T191818013Z-direct-4245985d.json`, release `hornbook-0.12.111`, commit `f4896feb8a6f92f8b60c3bfc67ffe8ff96035273`) retired a run's own worktree, branch and baseline checkouts when its verdict is recorded and made `hb clean` cover baseline checkouts; DH-653 (DONE; verify receipt `receipts/DH-653/20261111T025108734Z-verify-84b3c86b.json`, release `hornbook-0.12.104`, commit `cfd277f25311e2e435c3be5b51e7f0b1ed31c277`) extended `hb clean` to failed runs and finished integration worktrees; DH-591 (DONE; verify receipt `receipts/DH-591/20261110T164922111Z-verify-ab17d72a.json`, release `hornbook-0.12.93`, commit `bdbc0ba9cb032920aca1e41041ec4df4470a7653`) made `hb clean` work when origin is a hosted remote. **Checked:** claim baseline `1dba51d86d106a3b2eb57ea6f8340a9e9eb92145`, release `hornbook-0.12.217`.

**Disposition: delivered.**

**What remains.** Nothing for the request: the four run kinds named above stay for `hb clean` by design, because their worktree still has a use.

## 3. `hb trust` (issue point 7)

**Quoted request:** "print, not perform, the exact per-project commands, and give doctor a row per project folder."

**Current state.** There is no such command: `git grep -n -F "hb trust" -- src bin components docs README.md test` matched nothing, and `hb --help` lists no `trust` command. `hb doctor` already reports trust for the project it runs in: a `claude-trust` step (`src/doctor.mjs:545`) and a `codex-trust` step (`src/doctor.mjs:570-571`), described in `docs/guide/getting-started.md:69`; the global `--project <dir>` option listed by `hb --help` points a command at another folder, one folder at a time. **Shipped today:** DH-208 (DONE; verify receipts `receipts/DH-208/20261108T045527001Z-verify-d3a53554.json` and `receipts/DH-208/20261108T080143677Z-verify-e765703b.json`, release `dev-harness-0.12.48`, commits `4bbab5b70123fcb8e99dd0d9e5a4e5ba8558bae2` and `47e7e65580b6491ce24eba3f11876c2d01640d10`) delivered the Codex project hook trust report. DH-639 ("hb trust prints the exact per-project steps a person must take") is CLOSED by the backlog consolidation of 2026-11-14 (`receipts/DH-639/20261114T062224551Z-close-af037bb5.json`, whose recorded close kind is `declined`), without delivery: its receipts hold no verify or direct receipt, and its baseline and integration are `hb/task/DH-2`.

**Disposition: adopt.**

**What remains.** No command prints the exact trust steps for several project folders in one place, and doctor's rows cover one project at a time, so the seed below is the remaining work.

**Follow-up seed.**

- **Title:** `hb trust prints the exact trust steps for each project folder`
- **Description:** Before a project works, a person must accept Claude Code's workspace trust prompt and trust the project in Codex with its hooks approved, in every project folder. Today a person works through the folders one at a time, and `hb doctor` shows the steps only for the project it runs in. This task adds `hb trust`, which prints, and never performs, the exact prompts and commands for each named project folder.
- **Acceptance criteria:**
  1. `hb trust <folder>...` prints, for each folder, the exact Claude Code workspace-trust step and the exact Codex trust and `/hooks` step, performs none of them, writes no file, starts no prompt and exits 0; a folder that is not a project is refused by name with nothing printed for it.
  2. With `HB_CLAUDE_CONFIG_DIR` or `CLAUDE_CONFIG_DIR` set, the printed Claude step names that folder, as doctor's `claude-trust` fix does (`docs/guide/models.md:66`); without it, it names the default folder.
  3. The printed steps come from the same source as doctor's `claude-trust` and `codex-trust` steps, so the two cannot drift, and doctor keeps its rows and their tests.
  4. `docs/guide/getting-started.md` and `docs/readme-reference.md` name the command, and the documentation tests still pass.
- **Paths:** `src/trust.mjs` (new), `bin/hb.mjs`, `src/doctor.mjs`, `test/trust.test.mjs` (new), `docs/guide/getting-started.md`, `docs/readme-reference.md`.
- **Route:** `hb task new hb trust prints the exact trust steps for each project folder` — the plain form takes the ledger's `main`; the coordinator runs it after the owner accepts DH-1027.
- **DH-639:** it was closed without delivery and is not reopened, because its baseline and integration are the retired legacy branch `hb/task/DH-2`, which `hb.json` freezes at `legacyRetiredHead`; the seed above is a new task on `main` instead.

## 4. Batch backlog import (issue point 8)

**Quoted request:** "a batch `new` in one commit, with an id-mapping file."

**Current state.** Both a batch creation and a one-time import ship:

- `hb task new --batch tasks.json --as <actor> --json` reads a nonempty JSON array of objects with a nonblank `title` and an optional `description`, validates every entry before writing, creates all tasks in one ledger commit, and returns `{"ids":[...]}` in input order (`docs/guide/tasks.md:23`, `docs/readme-reference.md:364`, `components/backlog/task.mjs:1498` and its usage line at `components/backlog/task.mjs:3711`). That ids array in input order is the id mapping. Tests: `test/backlog-batch-contention.test.mjs`.
- `hb task migrate --manifest manifest.json --as <coordinator>` imports an existing backlog once into an empty ledger, keeping each supplied id, its state, its claim and its pause (`docs/guide/parallel.md:17`, `components/backlog/task.mjs:3816`). Tests: `test/backlog-manifest.test.mjs`.

**Delivered by:** DH-631 (DONE; verify receipt `receipts/DH-631/20261111T064630191Z-verify-07e8e19b.json`, release `hornbook-0.12.106`, commit `19229b54efa83e3feff229f3b4ca620914aaf3cd`), whose first acceptance criterion names batch atomicity and ID mapping; DH-511 (DONE; verify receipt `receipts/DH-511/20261110T183336647Z-verify-ab0ef4d5.json`, release `hornbook-0.12.96`, commit `b016e007c48caaf68ceb86f5e74cdd8f13fd1ffc`) for the structured manifest import. **Checked:** claim baseline `1dba51d86d106a3b2eb57ea6f8340a9e9eb92145`, release `hornbook-0.12.217`.

**Disposition: delivered.**

**What remains.** No id-mapping file is written to disk: `--batch` returns the mapping as the `ids` array in input order, and `migrate --manifest` keeps the ids it is given, so no separate file is needed on that route.

## 5. Role-default invalidation on role change (issue point 2)

**Quoted request:** "apply project defaults for the three roles in `hb task new`, and let a role-only edit keep the grill."

**Current state.** The first half ships: `hb task new` fills `po`, `owner`, `coordinator` and `implementer` from the ledger's role defaults (`docs/guide/tasks.md:25`, `components/backlog/task.mjs:1503` and `components/backlog/task.mjs:1530`), which `hb task role-default` writes into the ledger's `config.yml`. The second half does not: `po`, `owner`, `coordinator` and `implementer` are normative fields (`components/backlog/lib/format.mjs:23`), so a change to one makes a new task version, and `docs/guide/tasks.md:25` says a READY task that changes version goes back to REFINING; only a path-only change through `hb task paths` keeps the grill and approval (`components/backlog/lib/state.mjs:709`, `versionContinues`). The hb-delivery skill states the same rule (`components/delivery/skills/hb-delivery/backlog.md:58`). DH-634's Excluded left "role-only edit review continuity and its proposed READY rule exception" as later work, and the notes of DH-847 (DONE) record the field case: in a consumer project a role-only save moved a task from REVIEW back to REFINING and ignored its earlier receipts. `hb task list --no-fetch` shows no open task that plans this second half.

**Shipped today (first half):** DH-634 (DONE; verify receipt `receipts/DH-634/20261111T115553456Z-verify-11370a61.json`, release `hornbook-0.12.108`, commit `6a6fb7e227c2f99585c936b406ed49a216517b1b`). **Checked:** claim baseline `1dba51d86d106a3b2eb57ea6f8340a9e9eb92145`, release `hornbook-0.12.217`.

**Disposition: adopt.**

**What remains.** A role-only edit still makes a new version that drops the grill, the reviews and the READY approval, so moving a role costs a whole grooming round, and the seed below is the remaining work.

**Follow-up seed.**

- **Title:** `A role-only edit keeps the task's grill, reviews and READY approval`
- **Description:** Changing only a task's `po`, `owner`, `coordinator` or `implementer` makes a new task version today, and a READY task that changes version goes back to REFINING and is grilled again although its text did not change. A project that moves a role, for example when an owner hands a task from one agent to another, pays a whole grooming round and loses valid reviews and an approval that still hold for the unchanged text. This task lets a role-only edit keep the grill, the reviews and the READY approval, while the version and the ledger record the change.
- **Acceptance criteria:**
  1. An edit limited to `po`, `owner`, `coordinator` and `implementer` records a new version and keeps the task's stage, its last grill, its reviews and its READY approval, and `hb task status` and the gates count them.
  2. A change to any other versioned field or to a normative section drops the grill and approval as it does today, and a path-only change through `hb task paths` keeps its current continuity.
  3. Focused tests cover a READY, a claimed and a REVIEW task and fail without the change; an existing test that asserts the old role-change behaviour is updated to this rule and named in the commit.
  4. `docs/guide/tasks.md:25` and `components/delivery/skills/hb-delivery/backlog.md:58` state the role-only exception.
- **Paths:** `components/backlog/task.mjs`, `components/backlog/lib/state.mjs`, `test/backlog-roles.test.mjs` (new), `docs/guide/tasks.md`, `components/delivery/skills/hb-delivery/backlog.md`.
- **Route:** `hb task new A role-only edit keeps the task's grill, reviews and READY approval` — the plain form takes the ledger's `main`; the coordinator runs it after the owner accepts DH-1027.

## Draft closing comment for issue 46

One line for each of the issue's eight points, in its order.

1. **Gates fired on process, never on substance.** Only a blocker finding stops READY and a reviewer's should or nit stays recorded as advice (`components/policy/policy.md:31`); the optional fast lane (DH-648, DONE, release `hornbook-0.12.102`) and full-check reuse on an identical tree (DH-835, DONE, release `hornbook-0.12.155`) shorten small changes, and a release merge no longer forces a recheck (DH-630, DONE, release `hornbook-0.12.96`).
2. **Roles cost a whole grooming round.** `hb task new` fills the role fields from the project's role defaults (DH-634, DONE, release `hornbook-0.12.108`), and a role-only edit keeping its grill and READY approval is adopted as a follow-up in request 5 of `docs/issue-46-leftovers.md`.
3. **One builder install serves projects with different pin policies.** A project takes the shared `hb` or keeps its own, pinned in `package.json` and run as `npx hb`, and `hb doctor` warns when the shared one is used in such a project (`docs/guide/roles.md:31`, DH-707, DONE, release `hornbook-0.12.112`); `harness.lock.json` pins each release's components.
4. **No coordination of heavy checks between sessions.** Full checks from several projects on one machine share numbered slots (`heavyChecks` in `machine.json`, 2 by default) and record the one-minute load beside each check time (`docs/guide/checks.md:27`, DH-636, DONE, release `hornbook-0.12.104`).
5. **Run worktrees are never retired for a hosted origin.** `hb run --check` and `hb run --wait` retire a run's own worktree, branch and baseline checkouts when the verdict is recorded, and `hb clean` handles the leftovers, including when origin is a hosted remote (`docs/guide/runs.md:95`, DH-688, DONE, release `hornbook-0.12.111`; DH-591, DONE, release `hornbook-0.12.93`).
6. **The RTK step in `hb doctor` names the hook, not the installer.** Doctor now gives the installer, `rtk init -g --auto-patch` (with the pinned binary's path when `rtk` is not on `PATH`), and says `rtk hook claude` is only the command the installed hook then runs (`src/doctor.mjs:554-555`, `docs/guide/getting-started.md:69`; DH-627 is CLOSED as obsolete with no delivery).
7. **Trust is a person step with no single command.** Doctor gives a `claude-trust` and a `codex-trust` step for the project it runs in (DH-208, DONE, release `dev-harness-0.12.48`), and one command that prints the steps for several folders is adopted as a follow-up in request 3 (DH-639 is CLOSED without delivery).
8. **Import of an existing backlog.** `hb task new --batch tasks.json --json` creates many tasks in one ledger commit and returns the ids in input order, and `hb task migrate --manifest` imports an existing backlog keeping its ids and state (DH-631, DONE, release `hornbook-0.12.106`; DH-511, DONE, release `hornbook-0.12.96`).

This draft was not posted. Posting it, commenting on or closing issue 46 are the owner's decision under the project's current reservation on publication; this build wrote the text above and nothing else.
