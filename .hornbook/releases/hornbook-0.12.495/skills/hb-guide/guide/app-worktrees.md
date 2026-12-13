# Hornbook guide: App worktrees

This page says which linked app worktrees `hb brief` and `hb doctor` name as behind the project's default branch, and when they suggest an update.

Desktop agent apps often start each session in a linked worktree of the project (a separate copy made with `git worktree add`). Such a copy can fall behind the project's default branch, and a session started there then works on an old tree without noticing. `hb brief` and `hb doctor` name every such copy and suggest an update when they have enough information. The check only reads: it fetches nothing and changes no file, branch, index or worktree.

**Which worktrees are checked.** Every linked worktree of the project counts as an app worktree, on a branch or detached, except these, which are recognised from `git worktree list --porcelain` alone:

- the main worktree (when it is behind, the release gate covers it);
- an entry git marks `prunable`;
- a worktree on a branch under `hb/` (a task, lane or integration branch);
- a worktree inside the Archon base folder (`ARCHON_HOME`, else `~/.archon`), where workflow runs keep theirs (`hb clean` handles them);
- a detached worktree whose own folder, or its parent folder, is named `hb-*` and sits directly under the system temp folder: hb's lane, integrate and baseline checkouts.

Paths are compared as resolved real paths.

**The default it compares with.** The default is read only when at least one app worktree remains, so a project with none reads nothing more and reports nothing. It is the integration branch the backlog ledger's settings name, else the main worktree's branch, compared at its last-fetched remote ref (`origin/<branch>`, or the private workflow remote's), else at the local branch. Nothing is fetched: run `git fetch` first to compare with the remote's newest commits.

**States.** A listed worktree is in one of four states:

- **behind, clean**: the worktree's HEAD is an ancestor of the default and it has no uncommitted changes.
- **behind, with uncommitted changes**: the same, with modified or untracked files.
- **behind, changes unknown** means the optional status check ran out of time. Each check gets up to 500 ms, with two seconds shared across all linked checkouts. Once that time runs out, remaining checks also show changes unknown. Inspect local changes before updating.
- **divergent**: it lacks commits of the default and holds commits of its own.

A worktree at the default or only ahead of it is not listed.

**Guidance.** Each entry names the worktree's path, its branch (or `detached`) and, unless changes are unknown, an update command.

- behind, clean: `git -C "<path>" merge --ff-only <ref>`.
- behind, with uncommitted changes: the same fast-forward. The uncommitted changes stay in place, and git refuses the merge if it would overwrite them; the session can instead start in the main checkout, whose path the line names.
- divergent: `git -C "<path>" merge <ref>`, which keeps the worktree's own commits.

No line suggests a reset, a forced checkout or dropping a stash.

**Where it shows.**

- `hb brief` prints an `app worktrees behind <ref>` section first, only when it has an entry or the check is unavailable (`unavailable: <reason>`, and the rest of the brief still prints). With one to three entries the section lists each entry's line. With more than three it folds into one line, so the rest of the brief stays on the first screen: `app worktrees behind <ref>: <count>; the most recently changed: <path> (<branch>): <command>; ...` with the three most recently changed worktrees, then `all <count> with their state: hb doctor`. The brief replaces the command with `changes unknown` when needed and counts any additional unknown results outside the three shown. A worktree's change time is the time its index last changed (an add, commit, checkout or merge there), else its folder's. The checkout brief runs in is marked `(this checkout)`. `--json` always carries `appWorktrees`: `{ "ref", "entries" }`, the most recently changed first, with each entry's `path`, `branch`, `head`, `state`, `ahead`, `behind`, `dirty` (true or false for checked behind entries, null for unknown changes), `current`, `changed` (ISO time, or null when unreadable) and `line`, or `{ "unavailable" }`.
- `hb doctor` adds one `app worktree: <line>` warning per entry, or one `app worktree check unavailable: <reason>` warning, and an `appWorktrees` report key of the same shape.
