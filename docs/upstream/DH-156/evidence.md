# DH-156 evidence

Checked on 2026-11-07 (UTC 03:32 at the first search). Read-only throughout: no comment, label or change on any upstream item, and no script from the upstream source was run.

## Setup

- Source: shallow clone of `https://github.com/coleam00/Archon` at tag `v0.13.2`, into an empty folder outside this repository (`<scratch>`). `git ls-remote --tags` shows `refs/tags/v0.13.2` = `b8d01782fac602231a95685dabf42cc0edb0f1c1`, and `git rev-parse HEAD` in the clone gives the same full SHA, so the tag exists and the permalinks below use that SHA.
- The `dev` branch was not checked for this draft (DH-9 used `dev` at `755cfad79ac8`). The cause has to be re-read at `dev` before filing.
- Searched upstream source for `safe.directory`, `geteuid`, `fixed-value` and `GIT_CONFIG_GLOBAL` with `git grep` in the clone.

## Code path (permalinks at `b8d01782fac602231a95685dabf42cc0edb0f1c1`)

| Claim | Permalink | What the lines say |
|---|---|---|
| Worktree setup grants the path before `git worktree add` | [setup-lock.ts#L58](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/isolation/src/providers/worktree/setup-lock.ts#L58) | `await addSafeDirectory(toRepoPath(worktreePath));` inside `addLockedWorktree` (defined at setup-lock.ts line 45) |
| Entry point of the grant | [repo.ts#L754-L785](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/git/src/repo.ts#L754-L785) | `addSafeDirectory` returns early only if `newPathOwnedByCurrentUser` says so; otherwise it reads the global entries |
| Direct write for a new path | [repo.ts#L761-L768](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/git/src/repo.ts#L761-L768) | when there is no entry for the path and no empty reset line, runs `git config --global --fixed-value --replace-all safe.directory <path> <path>` |
| Rewrite of the whole global file | [repo.ts#L769-L779](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/git/src/repo.ts#L769-L779) and [repo.ts#L619-L681](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/git/src/repo.ts#L619-L681) | otherwise the target is `GIT_CONFIG_GLOBAL` (or `~/.gitconfig`, or XDG config) and `editSafeDirectory` writes `${config}.lock`, then `rename(lockPath, config)` at [repo.ts#L663](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/git/src/repo.ts#L663) |
| The ownership check cannot answer on Windows | [repo.ts#L693-L697](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/git/src/repo.ts#L693-L697) | `const euid = process.geteuid?.();` and `if (euid === undefined || euid === 0 || ...) return false;` so an undefined `geteuid` gives "not owned" and the grant is written |
| The Windows grant is intended | [repo.ts#L683-L692](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/git/src/repo.ts#L683-L692) | doc comment: "Root and Windows always keep the grant: git judges sudo callers by SUDO_UID, and compares owner SIDs on Windows." |
| Nothing removes grants | [docker.md#L282](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/docs-web/src/content/docs/deployment/docker.md#L282) and [security.md#L58](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/docs-web/src/content/docs/reference/security.md#L58) | docker.md: "`safe.directory` entries added at runtime stay in the home volume, even after the checkout is gone. Archon never removes them, because concurrent setup may rely on the same entry." security.md: "Repeated setup removes duplicate exact entries from the global config files" (duplicates only) |

Searched the clone for any other removal of `safe.directory` (`--unset-all`): the only hits are `packages/git/src/repo.ts` (duplicate removal for an exact path, inside `editSafeDirectory`) and `docker-entrypoint.sh` line 91 (Docker). No worktree removal code touches the global config. The `--unset-all` call at repo.ts line 639 runs only for an exact path during `editSafeDirectory`.

Each permalink above returned HTTP 200 (curl, 2026-11-07).

## Related upstream items (read-only, `gh issue view` / `gh pr view`)

| Item | State | What it decided or fixed | Bearing on DH-156 |
|---|---|---|---|
| #4166 `/worktree create and clone append duplicate safe.directory lines to ~/.gitconfig` | closed, completed 2026-10-15 | asked that both core sites use the idempotent `addSafeDirectory`; its Invariants section says the path is still added before the first git command | Duplicate lines are fixed. Persistence after checkout removal was accepted here (per #4184) |
| #4184 `fix: stop duplicate Git safe.directory entries` | merged 2026-10-15 | "Setup removes duplicate exact grants from global config files ... Grants persist after failed setup or checkout removal, as accepted in #4166." | Accepted design: grants stay after deletion. Not asked by DH-156 |
| #4373 `Two runs creating worktrees at the same time can fail one on the global git config lock` | closed, completed 2026-10-17 | macOS report: `could not lock config file ~/.gitconfig: File exists` | The race itself |
| #4390 `Concurrent worktree setups no longer fail on git's global config lock` | merged 2026-10-17 | skip the write for a new path the user will own, "on POSIX"; invariant: "existing paths, root, and Windows keep the base behavior" | Windows is excluded on purpose, so the #4373 race is not closed for Windows by reading the code (hint, not run) |
| #4661 `A local git repo owned by another user now registers as a repo` | merged 2026-10-19 | registering a foreign-owned repo grants its path (source: `trustRegisteredPath` in `packages/git/src/registration-trust.ts`) | Context only |

## Searches (upstream issues and PRs, 2026-11-07)

All searches were run on 2026-11-07 with the GitHub CLI, read-only. `--include-prs` returns issues and pull requests together. Hit counts are the number of results returned; "15 (limit)" means the search returned the requested 15, so more may exist.

| # | Exact command (`--json number,title,state,url` added to each) | Hits | Hit list (number, state, title) |
|---|---|---|---|
| 1 | `gh search issues --repo coleam00/Archon "safe.directory" --include-prs --limit 15` | 15 (limit) | #4184 merged PR; #4166 closed; #5348 merged PR; #4661 merged PR; #4373 closed; #4390 merged PR; #1319 closed; #3400 closed; #4194 merged PR; #4790 closed PR; #3845 merged PR; #3401 merged PR; #3742 merged PR; #1307 merged PR; #1279 closed |
| 2 | `gh search issues --repo coleam00/Archon "geteuid" --include-prs --limit 15` | 1 | #4390 merged PR |
| 3 | `gh search issues --repo coleam00/Archon "worktree global gitconfig" --include-prs --limit 15` | 0 | no hits |
| 4 | `gh search issues --repo coleam00/Archon "global gitconfig worktree" --include-prs --limit 15` | 0 | no hits |
| 5 | `gh search prs --repo coleam00/Archon "safe.directory" --limit 15` | 15 (limit) | #4184, #5348, #4661, #4390, #4194, #4790, #3845, #3401, #3742, #1307, #1518, #1981, #1537, #1475, #1488 (all PRs) |
| 6 | `gh search issues --repo coleam00/Archon "dubious ownership" --include-prs --limit 15` | 6 | #4661 merged PR; #1319 closed; #1279 closed; #1307 merged PR; #4390 merged PR; #2861 merged PR |
| 7 | `gh search issues --repo coleam00/Archon "git config --global" --include-prs --limit 15` | 15 (limit) | #5348, #3956, #4373, #4390, #4166, #4694, #3400, #4661, #1319, #3845, #3401, #5375 (open PR), #2924 (open), #4712, #2261 |
| 8 | `gh search issues --repo coleam00/Archon "Permission denied gitconfig" --include-prs --limit 15` | 0 | no hits |
| 9 | `gh search issues --repo coleam00/Archon "safe.directory windows" --include-prs --limit 15` | 1 | #1518 merged PR (Docker persistence) |
| 10 | `gh search issues --repo coleam00/Archon "safe.directory accumulate" --include-prs --limit 15` | 0 | no hits |
| 11 | `gh search issues --repo coleam00/Archon "config.lock permission denied" --include-prs --limit 15` | 0 | no hits |
| 12 | `gh search issues --repo coleam00/Archon "deleted worktree safe.directory" --include-prs --limit 15` | 0 | no hits |
| 13 | `gh search issues --repo coleam00/Archon "gitconfig grows" --include-prs --limit 15` | 0 | no hits |
| 14 | `gh search issues --repo coleam00/Archon "process.geteuid Windows" --include-prs --limit 15` | 0 | no hits |

Searches 8 to 14 found no report of the "Permission denied" rewrite failure. The closest items are #4373 (macOS lock) and #4390 (POSIX-only fix), listed above.

## Reproduction status

The reproduction in `texts/issue.md` uses `git` commands as well as Archon commands, and it has not been run as written. Its core claim was replayed on 2026-11-07 with the pinned Archon 0.13.2 Windows binary, in scratch folders, with no model call: the harness gains the worktree entry and the person's file keeps its hash, and the control without the harness writes the entry to the scratch copy. The steps and hashes are in `review.md`. The publication gate in `review.md` still requires a replay of the body as written on Windows before the body can be filed.

Points the replay must confirm before filing (checked on 2026-11-07: the first, for a workflow with no `provider:` line, and the `--branch` worktree under `ARCHON_HOME`; the second and third were not checked):
- `archon workflow run` with a bash-only workflow starts without a provider configured, and the `--branch` run creates the worktree under `ARCHON_HOME`;
- the global count rises by one per new path, and the line stays after `git worktree remove --force`;
- the empty `safe.directory` reset line takes the rewrite path in the same run.

## Open points for the coordinator

1. The accumulation after deletion is an accepted decision (#4166, #4184). The body does not ask to reverse it; it is in "Additional notes" only.
2. Windows keeps the grant on purpose (repo.ts lines 683-692, #4390 invariant). The body does not ask to drop the grant.
3. The "Permission denied" failure is the owner's report. Its mechanism (a `rename` onto a file another process has open) is a hint from the source, not verified. The exact error text and log line are not in the body.
4. The `dev` branch was not checked. Re-check the cited lines at `dev` before filing.
