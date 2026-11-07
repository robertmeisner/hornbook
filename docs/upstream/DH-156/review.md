# DH-156 pre-publication checks

Run on 2026-11-07 (Windows 11, Git Bash). Body checked: `texts/issue.md`, sha256 `9e1f053b9a144d144f3016b4c45b9c58bf133fbccf990e5e6f7311c488d60eaf`. Searches and permalinks are in evidence.md.

Verdict: not ready to file. Blocking items are listed at the end. The text passed the self-containment, private-detail, template and permalink checks.

## Checks and results

| Check | Command (run from the worktree root) | Result |
|---|---|---|
| Self-containment (task rule) | `rg -n -i "dev-harness\|\bhb\b\|rober\|catchit\|DH-" docs/upstream/DH-156/texts/issue.md` | no hits, exit 1 |
| DH-9 self-containment pattern | `rg -n -i 'dev-harness\|\bhb\b\|harness\|backlog\|workaround\|DH-[0-9]+\|[0-9a-f]{8}-[0-9a-f]{4}-\|robert\|meisner\|claude\|codex\|coordinator\|owner' docs/upstream/DH-156/texts/issue.md` | one hit, line 73: "owner SIDs" (Git's Windows ownership check). Allowed |
| Private-detail (DH-9 pattern) | `rg -n -i 'rober\|C:\\\|C:/\|/c/\|users[\\/]\|appdata\|scratch\|\.archon[\\/]\|@[a-z0-9.-]+\.[a-z]{2,}\|catchit\|3090\|token\|password\|secret\|api[_-]?key\|workstation\|192\.168\|10\.[0-9]+\.[0-9]+\.' docs/upstream/DH-156/texts/issue.md` | hits only: `$SCRATCH` variable names in the reproduction (lines 26-46, a placeholder for a new folder) and `.archon/workflows` (Archon's own folder); `repro@example.invalid` (reserved domain). Allowed |
| Account, machine and user names (rechecked 2026-11-07) | `rg -n -i -e "$USERNAME" -e "$COMPUTERNAME" -e rober -e workstation -e catchit texts/issue.md` | no hits, exit 1 |
| Headings against the shipped template | `diff <(git show b8d01782…:.github/ISSUE_TEMPLATE/bug_report.md \| rg '^#+ ') <(rg '^#+ ' texts/issue.md)` | identical, exit 0 |
| Template comment and placeholder lines | read of the body | none left. Unused lines removed (Logs or screenshots kept as a short note) |
| Reproduction syntax | extract the `bash` block (22 lines) to an empty folder under `%TEMP%`, `bash -n` | syntax ok |
| Reproduction uses only Archon commands | `rg -n "git " texts/issue.md` (2026-11-07) | **open**: lines 31, 32, 36, 40, 41 and 47 run `git` (setup, the worktree lookup and the count). See blocking item 1 |
| Reproduction run as written | not run | **open**: see blocking item 1 |
| Permalinks (HTTP) | `curl -s -o /dev/null -w '%{http_code}'` for each permalink in the body and in evidence.md | all 200: setup-lock.ts#L58; repo.ts#L619-L681, #L663, #L683-L692, #L690-L714, #L693-L697, #L754-L785, #L761-L768, #L769-L779; docker.md#L282; security.md#L58 |
| Cited lines hold the cited text | `git show b8d01782…:<path> \| sed -n '<a>,<b>p'` | matched the claims in evidence.md. setup-lock.ts line 45 is `export async function addLockedWorktree(` |
| Issue numbers and states | `gh issue view` / `gh pr view` for #4166, #4373, #4184, #4390, #4661 (read-only) | matched evidence.md |
| Search claims | searches 1-14 in evidence.md | "no hits" claims verified by the recorded command output on 2026-11-07 |
| Secret-shaped strings | `rg -n -i -e 'ghp_\|github_pat_\|AKIA\|-----BEGIN\|sk-[A-Za-z0-9]{10,}' docs/upstream/DH-156/` | no hits, exit 1 |
| Emoji and CR | `rg -n -P '[\x{1F300}-\x{1FAFF}\x{2600}-\x{27BF}]' docs/upstream/DH-156/`; `rg -c $'\r' texts/issue.md` | no hits, exit 1 both |
| Trailing whitespace | `rg -n ' +$' texts/issue.md` | no hits, exit 1 |
| Length | `wc -w texts/issue.md` | 652 words, including the reproduction block |
| Secret scan (gitleaks, DH-9 standard) | `gitleaks dir docs/upstream/DH-156 --no-banner --redact` | **not run**: gitleaks is not installed in this environment. The grep above is the substitute |
| Pull request, commit, push | none | not applicable: no branch, patch or push in this task |

## Reputation review

- Plain English, no blame, no request for a person to act. Causes are labelled as hints and named as code paths with permalinks at the release commit, as the template asks.
- The body does not ask to change two decisions that are on record: grants persisting after checkout removal (#4166, #4184) and the Windows grant (source comment, #4390 invariant). It says so in "Additional notes".
- No promises of follow-up work.

## Blocking items before filing

1. **The body's reproduction is not replayed as written, and it uses `git` commands.** The core claim was replayed on 2026-11-07 with the probes below, not the body's steps. The body asks for Archon commands only, and six of its lines run `git`. Either replay the body with its `git` lines reworded or removed, on Windows with the v0.13.2 release binary, in a fresh folder and fresh `ARCHON_HOME`, as DH-9 did, or record a decision that the `git` setup lines are allowed. If the replay differs, change the body and repeat these checks.
2. **"Permission denied" is one report.** The body reports it as observed. Its mechanism (a `rename` onto a file another process has open) is a hint and not verified. Attach the log line from the Windows run or drop the sentence before filing.
3. **Cited lines at `dev`.** The cause was read at `v0.13.2` only. Re-check the cited lines at the current `dev` head before filing.
4. **gitleaks.** Install gitleaks and run the DH-9 scan on `docs/upstream/DH-156` before filing.
5. **Coordinator approval.** The exact text and links need the coordinator's approval and a sweep of the public text, as the project's publishing rule requires. No filing was done.

## Replay of the core claim (2026-11-07, implementer)

The core claim, that a worktree run writes its `safe.directory` entry to the global Git file and that a harness file keeps it out, was replayed with the pinned Archon 0.13.2 Windows binary. One set of probes ran, from one script (stamp 20261107T075721); its earlier attempts failed in the setup and are not cited. All Archon runs were made from the repository's scratch folder with no model call, and each had its own `ARCHON_HOME`. The scratch folder was removed after the hashes were recorded.

Setup: `home/` holds a copy of the person's global Git file, and `HOME`, `USERPROFILE`, `HOMEDRIVE` and `HOMEPATH` point there. `home-control/` is the same for the control, `xdg/` is an empty `XDG_CONFIG_HOME`, `hb/` is `HB_HOME`, and `archon-home-1` and `archon-home-2` are the `ARCHON_HOME`s. A bare `remote.git` is the origin of `repo`, which has one commit on `main` and the workflow `noop.yaml`: one bash node (`echo hello`) and no `provider:` line. `p0-snapshot` is a third copy, the start point for P5. The person's file is read, never written.

Steps (run from `repo`; the working folder is set by `cd`, not by `--cwd`):

```
P0  sha256sum <person's file>; copies to home, home-control and p0-snapshot
P2  node --input-type=module -e "import { harnessGitConfig } from '<worktree>/src/archon-gitconfig.mjs'; ..."
P3  GIT_CONFIG_GLOBAL=<harness> archon workflow run noop --branch probe-1 --base main "probe one"      (AC 11)
P4  HOME=home-control ARCHON_HOME=archon-home-2, GIT_CONFIG_GLOBAL unset:
    archon workflow run noop --branch probe-2 --base main "probe two"                                  (AC 12, control)
P5  home := p0-snapshot + one line: [safe] / directory = <probe-1 path, backslashes doubled>
    node: harnessGitConfig again (AC 9)
    GIT_CONFIG_GLOBAL=<harness> ARCHON_HOME=archon-home-1: archon workflow run noop --branch probe-1 --base main "probe one"   (AC 10)
P6  sha256sum <person's file> again
```

Results (SHA-256 of the file named; `entries` counts `safe.directory` values):

| Step | Archon exit | Result | SHA-256 after |
|---|---|---|---|
| P0: person's file and the three copies | - | all equal | 65b6fbe86203888d351795fa0f198f10d4038cc7b2ce2483c963820b852b0eb5 |
| P2: harness built | - | 0 entries | harness is not hashed |
| P3, AC 11 | 0 | the harness gained one entry, the probe-1 worktree; the copy did not change | 65b6fbe86203888d351795fa0f198f10d4038cc7b2ce2483c963820b852b0eb5 (copy) |
| P4, AC 12 control | 0 | the copy gained the probe-2 worktree entry: 116 to 117 entries | 0355d0f4a59995683fb31bb84ff1b98c7efeed19672c0d1f9fa8efcbc4443e8f (control copy) |
| P5 set up, AC 10 | - | the copy lists the probe-1 path once | ec689fb4bdf6fb8f0d622ec3d990b32cdc58e9783f65a49af2fd693f663f1106 (copy) |
| P5 rebuild, AC 9 | - | the harness entry that the copy lists was removed: 1 to 0 entries | - |
| P5 run, AC 10 | 0 | adopted: no write to the copy and no harness entry added | ec689fb4bdf6fb8f0d622ec3d990b32cdc58e9783f65a49af2fd693f663f1106 (copy, unchanged) |
| P6: person's file | - | equal to P0 | 65b6fbe86203888d351795fa0f198f10d4038cc7b2ce2483c963820b852b0eb5 |

The person's file was not the same at every reading during the session. Its hash was `e7607abf…` at the start, and at 07:55:29 it changed to `65b6fbe8…`; it had changed to `a0457440…` by 07:58. None of the probes writes to it, and P0 and P6 of the set above match. An `archon workflow run harness-task` for another task was running on the real profile during the session (started 06:28, the unpatched Archon path). The writer of the changes was not identified; the rewrite is the defect this task fixes.

## Stale-entry count (AC 18, 2026-11-07)

| Check | Command | Result |
|---|---|---|
| Independent script (no hb code: Git gives each origin and value with `--includes`; the script filters and counts per origin) | `node independent-count.mjs`, kept outside the repository | 57 stale of 118 `safe.directory` entries, in the one file read; total 57 |
| hb doctor | `node bin/hb.mjs doctor` | one `warn` line: 57 stale Archon worktree entries in the file; hb never edits this file |
| Person's file SHA-256, before and after both counts | `sha256sum` on the person's file | `a0457440c3f665420f89acbdcd6454105e9c4a5020bea3434e642a969374fe90` before and after |

The file has no `[include]` sections, so the count is a direct read of it.

## Git minimum (AC 20)

Git 2.35.2 is the minimum recorded in the guide. The evidence is Git's own documentation at tag v2.35.2: `Documentation/git-config.txt` has `--[no-]includes`, `--fixed-value` and `--show-origin`, and `Documentation/config/safe.txt` says the `safe.directory` setting is respected in a system or global config. Releases older than 2.35.2 were not tested. hb was tested with Git 2.56.0.
