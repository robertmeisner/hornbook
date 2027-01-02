# Hornbook guide: Cloud sessions and containers

In a container that a service makes for one session, most of hb works without anybody's AI account: a project that already uses Hornbook can read its backlog and land finished work there. Only building and reviewing with an AI model need a login, which a person provides.

| What you want to do | Works without an AI account | What it needs |
|---|---|---|
| Read the backlog | Yes | Git, Node.js and a clone of the project. hb itself is not needed. |
| Land a reviewed task | Yes | hb, a Git name and address, the project's own dependencies, `hb tools --validation-only` (about 120 MB), and Git access that may push to the project's main branch and to `hb/backlog` |
| Run a workflow without a model, such as `hornbook-selftest` | Yes | The same, with plain `hb tools` instead (about 325 MB more on disk) |
| Run a workflow with a model, such as `hornbook-task` | No | All of that, the AI tool the project uses (Claude Code or Codex) and a login to it |

**Before the first run with a model, ask the person.** Such a run uses somebody's account and may cost money. This also holds when the service already put a login into the session. In the project's folder, `node ../hornbook/bin/hb.mjs run <workflow> --task <task> --preflight` lists what is still missing without starting a run. Include the same `--profile <id>` you plan to use. Omitting it selects the first allowed profile on a release with profile selection.

For Codex, read the local login and state directory results separately. A signed-in worker can still have read-only storage. Preflight leaves the network untested, so a proxy can still deny access and the service can still reject the session.

## From an empty folder to a landed task

1. Clone the project, and hb next to it. Take the full history of both, so no `--depth`. hb has nothing to install.

   ```bash
   git clone <your project's repository URL> project
   git clone https://github.com/robertmeisner/hornbook hornbook
   cd project
   ```

   Run every later command in the project's folder. This page writes `node ../hornbook/bin/hb.mjs` in full, because an agent's shell reads no aliases.

   The project holds the index of this guide but not its pages. To read one, call the clone: `node ../hornbook/bin/hb.mjs guide models#spend-limits` prints a section, and `node ../hornbook/bin/hb.mjs guide guide` the index.

2. See which task is ready to land. It stands at `VERIFY`, and `show` names its `coordinator`.

   ```bash
   node .hornbook/bin/task.mjs brief
   node .hornbook/bin/task.mjs show <task>
   ```

3. Give Git a name and an address for the merge commit. Use the address the person or the project gives you for commits. If `hornbook.json` lists `integration.commitEmails`, it must be one from that list ([Landing privacy](landing-privacy.md)).

   ```bash
   git config user.name "Cloud session"
   git config user.email "<address>"
   ```

4. Install the project's own dependencies, as its instructions say. The checks run your project's tests, and hb installs nothing for them. In a Node.js project:

   ```bash
   npm ci
   ```

   Checks run in a worktree of their own. A project whose tests need these files there links them with [`checkSetup`](checks.md#check-setup).

5. Start the session, then fetch the tools. An agent's session runs `hb start` before any other hb command that writes, in the chat itself: from a script cut off from the chat it records nothing. After `--as` goes the name you land under: the task's coordinator or product owner, and one that `integration.allow` in `hornbook.json` lists for the branch. The person or the project gives you that name; do not pick one yourself.

   ```bash
   node ../hornbook/bin/hb.mjs start --as claude:coordinator
   node ../hornbook/bin/hb.mjs tools --validation-only
   ```

6. Merge, check and land the task.

   ```bash
   node ../hornbook/bin/hb.mjs lane prep <task>
   node ../hornbook/bin/hb.mjs lane check
   node ../hornbook/bin/hb.mjs lane land --as claude:coordinator
   ```

   The last command prints `landed <task> at <commit> on main`. The task then waits for its owner to accept it. [Landing several tasks](parallel.md#integrating-several-tasks-in-one-batch) explains the three steps in full.

A project that keeps its backlog on a private remote needs that remote in the new clone first: see [A private workflow remote](getting-started.md#a-private-workflow-remote). A session that cannot have that remote reads no backlog and lands nothing, but it can still do a task and hand the commits back: see [Working as a guest](getting-started.md#working-as-a-guest-without-the-private-remote).

## What hb refuses, and the way out

| hb prints | What to do |
|---|---|
| `git could not merge ... and reports no conflicted file`, with `Please tell me who you are` | Git has no name or address here. Do step 3, then run `node ../hornbook/bin/hb.mjs lane prep <task>` again. |
| The same line, with `refusing to merge unrelated histories` | The project's clone has a short history. Run `git fetch --unshallow`, then `node ../hornbook/bin/hb.mjs lane prep <task>` again. |
| `recorded revision ... is unavailable in ...` | hb's clone has a short history, and your project's release was built by an earlier hb. Run `git -C ../hornbook fetch --unshallow`. |
| `this agent session has not read how the harness works at ...` | Run `node ../hornbook/bin/hb.mjs start --as <who>` and read what it lists. |
| `tools cannot be verified from its pinned lock (archon executable for ... is missing or unreadable)` | The engine is not here yet. Run `node ../hornbook/bin/hb.mjs tools --validation-only`; before a workflow run, `node ../hornbook/bin/hb.mjs tools`. |
| `could not download archon ... nothing of archon was installed` | The network blocks a host. Ask the person to allow the hosts below, then run the same command again. |
| `the checks failed on the lane head ...; nothing is pushed` | Read the lines above it. If a package is missing, do step 4, then run `node ../hornbook/bin/hb.mjs lane check` again. |
| `... is not the coordinator (...) or PO (...) of <task>` or `integration.allow does not name ... for main` | Nothing was pushed. Ask the person which name may land here. |
| `providers: the Archon home ... holds no ... provider for ...` | A workflow run needs more than `--validation-only`. Run `node ../hornbook/bin/hb.mjs tools`. |
| `Claude login is missing; run claude auth login` | Only a person can sign in. Ask them, and ask whether this session may use their account. |
| `local Codex login is missing or unconfirmed` | Ask the operator to confirm the selected Codex home and sign in there with `codex login` before retrying. |
| `Codex state directory: unwritable` | Ask the operator to supply a writable directory for this profile on the worker. Check [which setting selects it](models.md#provider-profiles) before changing a mount. This warning alone leaves preflight successful. |
| `Codex state directory: unknown` | Check that the selected directory exists and its location is unambiguous. Preflight could not establish write access. |
| `signed in, but hb cannot confirm the account` | The CLI reports a login. The profile folder on the execution host lacks a usable account identity. Check the profile and folder on that host. Repeat `hb run <workflow> --profile <id> --preflight` there. Keep credentials on their original host. |
| `its Claude account folder ... does not exist` (for Codex: `its Codex home ... does not exist`) | The project's [provider profile](models.md) names a login folder that this container lacks. Ask the person to sign in to that folder here, or to name another profile for `--profile`. |
| `Codex rejected the session refresh` | A local login check can pass before Codex tries to renew the session. Ask the person who owns the login to set `CODEX_HOME` to the named profile’s folder in this environment and run `codex login` with the same account. Keep credentials out of chat and the repository. The claimant can then [continue the build](runs.md#continuing-a-stopped-task-run). |
| `Workflow plugins are not ready: ...` | The rest of the line names what hb found. `is missing, disabled or reports errors` for a plugin: often Claude Code does not trust this folder yet, so the person starts `claude` in the project's folder and accepts the trust question once. If the person trusts it already, the plugin is switched off or broken: `claude plugin list` shows it. `claude plugin list --json is unreadable` means that Claude Code is missing or gave no usable answer; if the line says that it only timed out, run the same command again. `has no readable files on ...` means that the named folder under `.claude/skills/` is not on the project's main branch: commit and push it there. |

**Hosts the network must allow.** Git and hb's downloads use `github.com` and `release-assets.githubusercontent.com`. `node ../hornbook/bin/hb.mjs tools` without `--validation-only` also uses `raw.githubusercontent.com`. Add the host of your project's repository, the package registry it installs from and, for a run with a model, the hosts of the AI service.

## What goes with the container, and what stays

- **Gone:** the downloaded tools, the records and logs of runs, an open lane, a login made there, and every commit you did not push.
- **Stays:** everything that was pushed. That is the landed work, the task branches and the whole backlog with its reviews and decisions.

After a lost container, start again at step 1. A lane that had not landed changed nothing on the main branch, so prepare it again. A task claimed there stays claimed until its coordinator frees it with `node ../hornbook/bin/hb.mjs task release <task> --reason "<why>" --as <coordinator>`; an unfinished task then needs a new approval before somebody claims it.
