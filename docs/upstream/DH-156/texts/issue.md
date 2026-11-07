## Problem

On Windows, creating a worktree adds a `safe.directory` entry for its path to the user's global Git config. Archon does not remove the entry when the worktree is deleted. In one Windows setup the file reached hundreds of entries, most of them for deleted worktree folders. Rewriting that file can also make unrelated Git commands fail with "Permission denied" while they read it.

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

1. In Git Bash on Windows 11, with the Archon v0.13.2 binary:

```bash
SCRATCH="$(mktemp -d)"
export ARCHON_HOME="$SCRATCH/archon-home"
export GIT_CONFIG_GLOBAL="$SCRATCH/gitconfig"
touch "$GIT_CONFIG_GLOBAL"

git init -q -b main "$SCRATCH/repo"
git -C "$SCRATCH/repo" -c user.name=repro -c user.email=repro@example.invalid commit -q --allow-empty -m init
mkdir -p "$SCRATCH/repo/.archon/workflows"
printf 'name: noop\ndescription: One bash node, no model call.\nnodes:\n  - id: say\n    bash: "echo hello"\n' > "$SCRATCH/repo/.archon/workflows/noop.yaml"

count() { git config --global --get-all safe.directory | wc -l; }
echo "before: $(count) entries, $(wc -l < "$GIT_CONFIG_GLOBAL") lines"
archon workflow run noop --cwd "$SCRATCH/repo" --branch repro-1 "first"
echo "after repro-1: $(count) entries, $(wc -l < "$GIT_CONFIG_GLOBAL") lines"
REPRO1="$(git -C "$SCRATCH/repo" worktree list --porcelain | awk '/^worktree /{p=substr($0,10)} /^branch refs\/heads\/repro-1$/{print p}')"
git -C "$SCRATCH/repo" worktree remove --force "$REPRO1"
echo "after the repro-1 folder is removed: $(count) entries"
archon workflow run noop --cwd "$SCRATCH/repo" --branch repro-2 "second"
echo "after repro-2: $(count) entries"
printf '[safe]\n\tdirectory =\n' >> "$GIT_CONFIG_GLOBAL"
archon workflow run noop --cwd "$SCRATCH/repo" --branch repro-3 "third"
git config --global --list > /dev/null && echo "global config still readable"
```

2. Each new worktree path adds one `safe.directory` line, and the line stays after its folder is removed. With the empty reset line added in the last step, the same run rewrites the whole global file.

### Environment

- Archon version or commit: v0.13.2 (`b8d01782fac602231a95685dabf42cc0edb0f1c1`)
- Platform or adapter: CLI on Windows 11
- Database: SQLite (default)
- OS: Windows 11 Pro

### Logs or screenshots

None attached. The "Permission denied" error comes from a Windows run and is not reproduced above.

## Constraints and related work

- Must remain true: on POSIX, the skip for a new path the running user will own (#4390) keeps working. A grant that Git needs is still written before Git runs in that path.
- Known prerequisites or blockers: none known.
- Related issues or PRs: #4373 (closed), #4390 (merged, POSIX only), #4184 (merged), #4166 (closed).
- Solution steering: Hint, from reading the v0.13.2 source, not run. [`newPathOwnedByCurrentUser`](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/git/src/repo.ts#L690-L714) returns false when `process.geteuid` is undefined, as on Windows, so [`addSafeDirectory`](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/git/src/repo.ts#L754-L785) writes each new path with `git config --global --fixed-value --replace-all`. When the path already has an entry, or the file has an empty reset line, the whole file is rewritten through a `config.lock` file and a `rename` ([`editSafeDirectory`](https://github.com/coleam00/Archon/blob/b8d01782fac602231a95685dabf42cc0edb0f1c1/packages/git/src/repo.ts#L619-L681)). A rename onto a file that another process has open may be refused on Windows. This last point is not verified.

## Additional notes

- Not requested here: removing entries after a worktree is deleted. #4166 and #4184 record that as intended, because a concurrent setup may rely on the same entry.
- Not requested here: dropping the Windows grant. The source comment says Windows keeps it on purpose, because Git compares owner SIDs there.
- Not reproduced: the lock failure in #4373 on Windows. #4390 applies its skip on POSIX only, so by reading the code the same failure can occur on Windows.
