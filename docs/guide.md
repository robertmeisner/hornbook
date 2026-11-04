# dev-harness guide

Applies to builder 0.8.0.

## In one paragraph

dev-harness gives every project the same well-tested setup for AI coding agents, such as Claude Code and Codex. It installs agreed skills, rules and review workflows next to your own files without overwriting them. It keeps one shared task list that many agents can work on at once. Every change to the setup is a numbered release you can inspect, switch to, and undo.

## Why it is worth having

- **The same good setup everywhere.** Without it, each project and each person configures their agents differently, and quality depends on who set things up. With it, one definition is built once and installed everywhere, and an improvement reaches every project with one command.
- **Your files stay yours.** It never overwrites `AGENTS.md`, `CLAUDE.md`, your settings or your own skills. It records exactly which files it added, and removing it deletes only those.
- **Safe to change, easy to undo.** Every setup is a numbered release with pinned versions and checksums. You switch to a new release on purpose and can go back with `hb rollback`.
- **Work that is reviewed before it counts.** Tasks move through clear stages: refined, approved, built, independently reviewed, verified, accepted. The harness checks each stage, so a step cannot be skipped by accident and no agent reviews its own work.
- **Many agents without chaos.** Agents take tasks from one shared task list. Two agents can never take the same task, and you can always see who is doing what.
- **Repeatable workflows you can watch.** Planning, refining and reviewing run as fixed workflows in Archon, an open-source workflow runner that the harness downloads for you. Each step, and each round of a retry loop, is visible in a web page.
- **You stay in charge.** Only the people you name approve tasks and accept results. Agents ask you questions with enough context to answer them without digging.

## How it works

```
components ──► hb build ──► release ──► hb activate ──► your project
(skills, rules,            (numbered,                   (files added beside
 workflows, tools)          checked)                     yours, recorded)
                                                              │
                     backlog branch hb/backlog ◄──────────────┤ agents read and
                     (tasks + receipts)                       │ write tasks
                                                              ▼
                                            Archon runs the workflows
                                            (plan, groom, implement, review)
```

### The pieces

| Piece | What it is |
|---|---|
| **Builder** (`hb`) | The command-line tool that builds, installs and checks harnesses. |
| **Component** | One ingredient: a skill pack, a plugin, the policy, the workflows, the backlog script, or a tool such as Archon. It is either kept locally or fetched from GitHub at a pinned version. |
| **Manifest** (`harness.json`) | Your project's list of components and settings. It builds on a shared default profile. |
| **Release** | A built, numbered harness that never changes once built. It is named after your project and the version in `harness.json`, for example `my-project-0.1.0`. |
| **Active harness** | The release your project currently uses. Only commands that activate a release change it: `hb apply`, `hb install`, `hb activate`, `hb upgrade` and `hb rollback`. |
| **Policy** | The one set of working rules every agent receives, for example "questions to people carry context" and "evidence names the command that was run". |
| **Workflow** | A fixed sequence of steps that Archon runs, for example `harness-task`: plan, design review, implement, review, fix, re-review. |
| **Gate** | A check a workflow or task must pass before it moves on. A failing gate blocks; it is never skipped. |
| **Backlog** | The shared task list. It lives on its own git branch, `hb/backlog`, and appears as the `backlog/` folder in your project. |
| **Receipt** | A small record of one step in a task's life: a review, a decision, a claim, a run. A task's stage is worked out from its receipts. |

### The people on a task

Every task names who does what. These are fields in the task file, filled in with a name such as `human:pat` or `claude:coordinator`.

- **PO (product owner):** the person who decides what the task is and approves it as ready to build.
- **Owner:** the person who accepts or rejects the finished result. Often the same person as the PO.
- **Coordinator:** the person or agent who moves the task along. They record how review findings were handled, merge the work and check it.
- **Implementer:** who may build it. This is a name, or `pool:agents` for any agent.

### Where things run

- **Claude Code and Codex:** the harness installs the same skills and policy into both. You use them as usual.
- **Archon:** runs each workflow in its own git worktree, a separate checkout on its own branch, so a run never disturbs your working copy. Its web page shows every run: run `hb ui`, then open <http://localhost:3090>.
- **Your git remote:** shares the backlog and the task branches between people, machines and agents.

## Getting started

You need:

- Node 22 or later, Git, and Git Bash on Windows.
- Codex, installed and signed in. By default the workflows run their AI steps on Codex.
- Claude Code. Checking a new release uses its `claude` command.
- A git repository with at least one commit.

1. Install the builder once per machine:

   ```bash
   npm install -g <path-to>/dev-harness
   ```

2. In your project, add and activate the harness:

   ```bash
   hb init --local-remote
   hb apply
   hb tools
   hb task init --prefix APP --as claude:me
   ```

   - `hb init --local-remote` is only needed if the repository has no git remote; it creates a local one.
   - `hb apply` creates `harness.json` and activates the first release.
   - `hb tools` downloads the pinned tools, such as Archon.
   - `hb task init` creates the backlog.

3. Open `harness.json` and check `checks`, the commands that test your project, such as `npm test`. `hb apply` fills it in when it can recognise them. Every workflow gate runs these checks, and with no checks every gate fails.

4. Commit and push what was added (`git add -A`, `git commit`, `git push`). Workflows only see what has been pushed.

5. Check everything:

   ```bash
   hb doctor
   ```

   Doctor lists each component, the backlog and anything that has drifted from the release.

Two one-time steps happen in the tools themselves:

- Accept Claude Code's "trust this folder" prompt, so its plugins load.
- Trust the project in Codex, and approve its hooks with `/hooks`.

A teammate who clones the project runs `hb sync`, which sets up their machine to match.

## Everyday use

Every command that changes the backlog names who is making the change, with `--as`. A person uses `human:<name>`, and an agent uses `<tool>:<name>`, such as `claude:me` or `codex:worker-1`.

### A task from idea to done

1. **Idea.** Create the task:

   ```bash
   hb task new "Title" --as claude:me
   ```

2. **Name the people.** Open the new file in `backlog/tasks/`. Fill in at least `po` and `owner`, plus `coordinator` and `implementer`. Save it:

   ```bash
   hb task save APP-1 --as claude:me
   ```

   The task's description must open with two to four plain sentences saying what it achieves and why.

3. **Refine.** Run the grooming workflow:

   ```bash
   hb run harness-groom --task APP-1 --as claude:me
   ```

   It fills in the rest of the task: scope, acceptance criteria, plan, paths and permissions. Two fresh reviewers challenge it in parallel, and it is repaired, for up to three rounds. Each round's draft and reviews are recorded on the task, but only for rounds whose files match what the workflow's own bash nodes printed, as Archon recorded it. If any round does not match, for example because a step saved a round out of turn, the run is reported as blocked with "round mismatch" and leaves the task text unchanged; run it again. The coordinator then records how each finding was handled, as [Weighing findings](#weighing-findings) describes.

4. **Ready.** The PO approves, either in chat to the coordinator, who records their words, or directly:

   ```bash
   hb task ready APP-1 --channel "<your words>" --as human:you
   ```

5. **Implement and review.** An agent that matches `implementer` takes the task with `hb task next --as codex:worker-1` or `hb task claim APP-1 --as codex:worker-1`, and runs:

   ```bash
   hb run harness-task --task APP-1 --as codex:worker-1
   ```

   The workflow plans and implements until the checks pass. It then reviews, fixes and re-reviews with a fresh reviewer, for up to three rounds. The work lands on the task's own branch, `hb/task/APP-1`. If an earlier step fails, such as the provenance check, every review round is skipped.

   Before Archon starts, `hb run` refuses a run that would fail late:

   - Without an actor of the form `<host>:<name>` (from `--as` or `HB_ACTOR`), every `--task` run except `harness-adjudicate` is refused. Name it with `--as <host>:<name>`.
   - If origin's `hb/task/APP-1` was made with another harness release than the active one, the run is refused with the branch and both release ids. When origin's integration branch (`main` unless the task names another) holds the active release, the message lists commands to run in your checkout. They merge that branch into the task branch in a temporary worktree (`hb-fix-APP-1` in your temp folder) and push it; your checkout's branch, files and uncommitted changes stay as they are, and it works even if the task branch is checked out elsewhere. If the merge stops on a conflict, resolve and commit it in the temporary worktree, then push. If the task branch has no commits since its claim, the message also offers a restart: `hb task release`, delete origin's task branch, `hb task claim`. Releasing and claiming alone does not help, because a new claim reuses the branch still on origin.
   - If the integration branch does not hold the active release either, merging would not help. The message names what it holds: commit and push the activation of the active release to it first, or bring your checkout to the release it holds.
   - A project with no active release, a task branch missing on origin, a branch without a readable ledger, or an origin that cannot be read is refused with that cause.

   `hb run` only prints these commands; it never merges, pushes or deletes a branch itself.

6. **Verify.** The coordinator merges the work into its target branch, runs the checks again on the merged result, and records them.

7. **Done.** The owner accepts:

   ```bash
   hb task accept APP-1 --channel "<your words>" --as human:you
   ```

   Or the owner rejects with `hb task reject`, naming the stage to go back to.

`hb task status APP-1` shows every stage and what it still needs. Read it whenever a task is not moving.

### Weighing findings

Every blocker and should finding from a Grill, a review or a recheck needs a decision from the coordinator before the task can move on. A workflow can prepare that decision, but only the coordinator makes it:

```bash
hb run harness-adjudicate --task APP-1 --as claude:me
```

Before IMPLEMENTING, the run picks the task's findings, and from then on its code findings. `--subject task` or `--subject code` chooses explicitly. The run copies the source receipts, checks their hashes, and asks a fresh-context node to propose `accepted`, `rejected` or `deferred` for every finding. Each proposal needs a reason and evidence that exists: a file under the run's `evidence/` folder, or `<commit>:<path>[:<line>]`. The run fails, leaving no proposal, if a finding is missing, duplicated or extra, a reason is empty, or evidence does not resolve. A paused task is refused, and a task with nothing open starts no run.

At the end, the run only shows the proposal. To see it again:

```bash
hb run --check <run-id> --as claude:me
```

This prints the exact proposal on stdout and its sha256 on stderr, and records nothing. If you agree, confirm it with the digest you just read:

```bash
hb run --check <run-id> --as claude:me --digest <sha256>
```

Only a completed passing run can be confirmed, and only by the task's coordinator or a coordinator delegate named by a human coordinator. If the proposal changed after you read it, the digest no longer matches and nothing is recorded, even if a digest file stored beside it was changed too. On every write attempt, the task script checks again that the task is not paused, that you still hold the role, and that the version, the open findings and their receipts are unchanged. If another change landed first, the confirmation is refused as stale; run the workflow again. Repeating the same confirmation returns the receipt already recorded. The same run with another actor or digest is refused.

The adjudication receipt records you, the run, the subject, the task version, the proposal digest, the source receipt hashes, and each finding with its disposition, reason and evidence. A deferred finding stays open. READY, VERIFY and the integration recheck stay blocked until a later adjudication accepts or rejects it, and deferring never counts as a repair or a recheck. Adjudications by anyone other than the coordinator or a delegate do not count, including ones written by hand with `hb task record`. They also stop counting if the coordinator changes.

### Seeing what is going on

```bash
hb task list
hb task who
hb task history --task APP-1
hb task groom
hb ui
hb version
```

- `list` shows each task and its stage.
- `who` shows who has which task, and when their claim expires.
- `history` shows every step, by whom and when.
- `groom` reports tasks that are incomplete, stale, blocked, too big or overlapping. Two claims count as overlapping only while neither task is in VERIFY, ACCEPTANCE or DONE.
- `hb ui` opens the workflow runs. Each loop round shows as its own branch, and rounds that were not needed are marked skipped.
- `hb version` shows the builder version and the project's active release.

### Several agents at once

- **Taking work:** each agent names itself on every change. `hb task next` gives an agent the next task it may take.
- **No double claims:** if two agents try to take the same task at the same moment, exactly one gets it, and the other is told who has it.
- **Quiet agents:** a claim expires if its agent goes quiet. The expiry is reported, but nobody else can take the task until it is released. Only the agent holding it, the coordinator or the PO may release it.
- **Shared files:** a task whose paths overlap another task's claim cannot be taken, and `next` skips it. A claim stops counting here once its task reaches VERIFY, ACCEPTANCE or DONE, because the work is implemented and reviewed. The claim itself stays: `who` and `history` still show it, and nobody else can take that task. If the task goes back to an earlier stage, for example after a new commit, its paths count again at once. Nothing is released automatically.
- **Releasing finished work:** `hb task release` on a task that was at VERIFY, ACCEPTANCE or DONE, judged only by the receipts recorded before the release, is a *finished* release. The task keeps its stage, its PO approval, reviews, verify and acceptance. Only the claim ends: `who` no longer lists it, it holds no paths, it has no lease, and nobody can claim the task. The command says `released DH-6; it stays DONE and its finished work is kept`. Later pushes, deleted branches and other clones cannot change how a release counts. Only a new version of the task can, and that needs a new PO decision anyway. If a new commit lands on the task branch afterwards, the task goes back to REVIEW only, and a review, verify and acceptance bring it back to DONE without a new claim.
- **Releasing unfinished work:** a release before VERIFY returns the task to the pool, as before. It drops the PO approval and everything after it, and the command says the task needs a new PO decision (`ready`) before it can be claimed again.
- **No silent steps back:** every write compares the stages before and after. A write that would move a task to an earlier stage is refused, and nothing is written, for example `refused: this write would move DH-6 from DONE to ACCEPTANCE (verify)`. Only an explicit reopen may move a task back: an owner `reject`, a PO `scope-change`, a saved change to the task's text (a new version), or a release of unfinished work. A task that depends on a reopened task may move back too. Each of these prints a note such as `note: DH-1 moved from DONE to READY (owner reject)` on stderr; stdout and `--json` stay the same. So a late review with open blocker or should findings, a new verify, an acceptance by someone who is not the owner, a PO decline of an approved version, or a material open question on a finished task are refused on a task already past that point. To redo such work, the owner first rejects the task to the stage needed (`hb task reject <id> --to REVIEW ...`), or the PO records a `scope-change`.
- **Previewing a write:** add `--dry-run` to any write command (`init`, `new`, `save`, `record`, `record-batch`, `adjudicate`, `ready`, `claim`, `next`, `heartbeat`, `release`, `pause`, `resume`, `accept`, `reject`, `scope-change`, `delegate`, `override`, `migrate`). It runs the same checks and prints what the write would do, one item per line: `add|change|delete <path>`, `receipt <type> <task> <path>`, `ref <refspec>` for refs it would also push (such as a new task branch) and `stage <task> <from> -> <to>`. It pushes nothing, creates no branch and leaves `backlog/` alone. With `--json`, it prints `{ "dryRun": true, "command", "ledger", "unchanged", "files": [{ "path", "action" }], "receipts": [{ "path", "receipt" }], "refs", "stages": [{ "task", "from", "to", "reason" }] }`. A dry run of a write that would be refused exits 1 with the same message and prints nothing on stdout.
- **Your `backlog/` checkout:** after each write, `backlog/` moves to the ledger tip. Files the write committed take the ledger's content, including the refreshed `status` line, and every other unsaved edit stays as it was. If a file you have not saved also changed on the ledger, the checkout stays where it is and the write still succeeds, with a note naming the file. To update: copy your edit of the file aside, run `git -C backlog checkout -- <file>` and `git -C backlog merge --ff-only refs/remotes/origin/hb/backlog`, then reapply the edit and save.

### Keeping the harness up to date

```bash
hb upgrade
```

`hb upgrade` updates everything in one step:

1. It checks for newer versions of every component, within their pinned limits.
2. It builds a new release.
3. It checks the release in a throwaway project, with real Claude Code and Archon validation.
4. Only if the check passes, it makes the new release active.

Review the changes, then commit and push.

- **Undo:** if something is wrong, `hb rollback` returns to the previous release, as long as that release is still installed in `.harness/releases`. In a fresh clone, go back through git history instead.
- **One component:** `hb upgrade archon` updates only that component.
- **Build without switching:** `hb upgrade --no-activate` builds and checks the new release, but leaves the current one active.

A move to a new major or minor version of an outside tool, such as Archon 0.13 to 0.14, never happens automatically. You raise the component's version limit yourself, for example with `hb component set archon source '<new source with "constraint": "0.14">'`, then run `hb upgrade`.

### Removing it

`hb uninstall` removes exactly the files the harness added. It keeps any you changed, and tells you which.

## Making it yours

- **Your own skills, plugins or workflows:** add them as components, for example `hb component add my-skills skills --local ./harness/my-skills`, then run `hb upgrade`.
- **Project rules:** add them to the policy in `harness.json`, for example `"policy": { "append": ["Database migrations need a rollback script."] }`.
- **Grooming rules:** add your own as a `backlog-rules` component.
- **Your checks:** set them in `harness.json` under `checks`.
- **Planned in dev-harness itself:**
  - choosing the model for each workflow step in one small file;
  - adding other coding tools, such as Gemini CLI, through one adapter per tool.

## What it does not promise

- **Tamper-evident, not tamper-proof.** Agents can edit files, so the harness detects and reports changes to its records but cannot prevent them. Names such as `--as claude:me` are declared by whoever runs the command.
- **Workflows never approve for you.** Archon cannot tell who clicked a button, so approvals come from you directly.
- **Not tested on Linux and macOS.** It is developed and tested on Windows.
- **Same commands, not yet identical protections.** Some protections, such as the large-file read guard, run only in Claude Code today. `docs/capabilities.md` lists, per tool, what is enforced, what is only guidance, and what is unavailable.

## Where to read more

- [README.md](../README.md): every command and option.
- [docs/capabilities.md](capabilities.md): what works where, and how it was checked.
- [docs/decision-record.md](decision-record.md): why it is built this way.
- [docs/designs/DH-2-backlog.md](designs/DH-2-backlog.md): how the backlog and its gates work in detail.
- The tool itself explains what is missing: run `hb task status <id>`, `hb doctor`, or `hb` with no arguments.

## For maintainers of this guide

Any change people can see, such as a command, a behaviour or a default, updates this guide and the README in the same change. A test fails when the builder version in `package.json` changes and the "Applies to builder" line above was not revisited, or when an `hb` command is described nowhere.
