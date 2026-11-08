## Problem

On Windows, creating a worktree adds a `safe.directory` entry for its path to the user's global Git config. Archon does not remove the entry when the worktree is deleted. In one Windows setup the file reached hundreds of entries, most of them for deleted worktree folders. We suspect that rewriting the file can also make unrelated Git commands fail with "Permission denied"; that failure has not been reproduced.

## Why

Every Git command the user runs reads the global config, in every repository. A failure there breaks Git outside Archon, not only Archon's worktree runs.

## Desired outcome

Creating and deleting worktrees on Windows leaves the global Git config readable, and other Git commands keep working.

## Acceptance

- [ ] After a worktree run on Windows, `git config --global --list` and `git status` in an unrelated repository succeed.
- [ ] A global config that already has an empty `safe.directory` line is still readable after a worktree run.
- [ ] Worktree runs started at the same moment on Windows all create their worktrees.

## Evidence

### Reproduction

1. In Git Bash on Windows 11, with the Archon v0.13.2 binary on the PATH as `archon`. Prerequisite, made with Git right after the first line of the block: a Git repository at `$SCRATCH/repo` with one commit on `main` and a remote named `origin` (for example a bare repository in the scratch folder). The rest of the block runs Archon and plain shell commands only.

```bash
SCRATCH="$(mktemp -d)"
export ARCHON_HOME="$SCRATCH/archon-home"
export GIT_CONFIG_GLOBAL="$SCRATCH/gitconfig"
touch "$GIT_CONFIG_GLOBAL"

mkdir -p "$SCRATCH/repo/.archon/workflows"
printf 'name: noop\ndescription: One bash node, no model call.\nnodes:\n  - id: say\n    bash: "echo hello"\n' > "$SCRATCH/repo/.archon/workflows/noop.yaml"

cd "$SCRATCH/repo"
count() { grep -c directory "$GIT_CONFIG_GLOBAL"; }
echo "before: $(count) entries, $(wc -l < "$GIT_CONFIG_GLOBAL") lines"
archon workflow run noop --branch repro-1 --base main "first"
echo "after repro-1: $(count) entries, $(wc -l < "$GIT_CONFIG_GLOBAL") lines"
REPRO1="$(find "$ARCHON_HOME" -type d -path '*/worktrees/repro-1' | head -n 1)"
rm -rf "$REPRO1"
echo "after the repro-1 folder is removed: $(count) entries"
archon workflow run noop --branch repro-2 --base main "second"
echo "after repro-2: $(count) entries"
printf '[safe]\n\tdirectory =\n' >> "$GIT_CONFIG_GLOBAL"
archon workflow run noop --branch repro-3 --base main "third"
echo "after repro-3: $(count) entries, $(wc -l < "$GIT_CONFIG_GLOBAL") lines"
```

2. Each new worktree path adds one `safe.directory` line, and the line stays after its folder is removed. With the empty reset line added in the last step, the next run adds its entry in a new `[safe]` section, and the empty line stays in the file.

### Environment

- Archon version or commit: v0.13.2 (`b8d01782fac602231a95685dabf42cc0edb0f1c1`)
- Platform or adapter: CLI on Windows 11
- Database: SQLite (default)
- OS: Windows 11 Pro

### Logs or screenshots

None attached. The "Permission denied" failure has not been reproduced.

## Constraints and related work

- Must remain true: on POSIX, the skip for a new path the running user will own (#4390) keeps working. A grant that Git needs is still written before Git runs in that path.
- Known prerequisites or blockers: none known.
- Related issues or PRs: #4373 (closed), #4390 (merged, POSIX only), #4184 (merged), #4166 (closed).
- Solution steering: Hint, from reading the v0.13.2 source, not run. [`newPathOwnedByCurrentUser`](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/git/src/repo.ts#L690-L714) returns false when `process.geteuid` is undefined, as on Windows, so [`addSafeDirectory`](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/git/src/repo.ts#L754-L785) writes each new path with `git config --global --fixed-value --replace-all`. When the path already has an entry, or the file has an empty reset line, the whole file is rewritten through a `config.lock` file and a `rename` ([`editSafeDirectory`](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/git/src/repo.ts#L619-L681)). A rename onto a file that another process has open may be refused on Windows. This last point is not verified.

## Additional notes

- Not requested here: removing entries after a worktree is deleted. #4166 and #4184 record that as intended, because a concurrent setup may rely on the same entry.
- Not requested here: dropping the Windows grant. The source comment says Windows keeps it on purpose, because Git compares owner SIDs there.
- Not reproduced: the lock failure in #4373 on Windows. #4390 applies its skip on POSIX only, so by reading the code the same failure can occur on Windows.
