# DH-156 pre-publication checks

Run on 2026-11-07 (Windows 11, Git Bash), in the repair run of DH-156. Body checked: `texts/issue.md`, sha256 `a0017c8b1d9a794b6ae82571dafaa7263b6b4e59def992886f34c75b3907f352`, 686 words. Searches and permalinks are in evidence.md.

Verdict: not ready to file. Blocking items 1 and 2 are resolved by this repair. Items 3 to 5 are still open, and they belong to the filing step, which this task does not do.

## Checks and results

Commands run from the worktree root. The private search terms (the machine's user name, the private mail domain and the computer name) are written as `<user>`, `<mail-domain>` and `<computer>` since DH-1955.

| Check | Command | Result |
|---|---|---|
| Self-containment (task rule) | `rg -n -i "dev-harness\|\bhb\b\|<user>\|<mail-domain>\|DH-" docs/upstream/DH-156/texts/issue.md` | no hits, exit 1 |
| DH-9 self-containment pattern | `rg -n -i 'dev-harness\|\bhb\b\|harness\|backlog\|workaround\|DH-[0-9]+\|[0-9a-f]{8}-[0-9a-f]{4}-\|robert\|meisner\|claude\|codex\|coordinator\|owner' docs/upstream/DH-156/texts/issue.md` | one hit, line 72: "owner SIDs" in "Additional notes" (Git's Windows ownership check). Allowed |
| Private-detail (DH-9 pattern) | `rg -n -i '<user>\|C:\\\|C:/\|/c/\|users[\\/]\|appdata\|scratch\|\.archon[\\/]\|@[a-z0-9.-]+\.[a-z]{2,}\|<mail-domain>\|3090\|token\|password\|secret\|api[_-]?key\|<computer>\|192\.168\|10\.[0-9]+\.[0-9]+\.' docs/upstream/DH-156/texts/issue.md` | hits only: `$SCRATCH` (lines 23, 26 to 34), a placeholder for the new folder. Allowed |
| Account, machine and user names | `rg -n -i -e "$USERNAME" -e "$COMPUTERNAME" -e <user> -e <computer> -e <mail-domain> docs/upstream/DH-156/texts/issue.md` | no hits, exit 1 |
| Headings against the shipped template | `gh api repos/coleam00/Archon/contents/.github/ISSUE_TEMPLATE/bug_report.md?ref=b8d01782fac602231a95685dabf42cc0edb0f1c1` (decoded), then `diff` of `rg '^#+ '` on both | identical, exit 0 |
| Reproduction uses only Archon commands and plain shell | `rg -n "git " docs/upstream/DH-156/texts/issue.md` | lines 15 and 67 only, both outside the block: an acceptance item and the source hint. The block (lines 25 to 47) has no `git` line. The repository it runs in is a stated prerequisite (line 23) |
| Reproduction replayed as written | see "Replay of the reproduction" below | exit 0; results recorded there |
| Permalinks (HTTP) | `curl -s -o /dev/null -w '%{http_code}'` on each unique permalink in the body and in evidence.md (12 links) | all 200 (2026-11-07) |
| Cited lines hold the cited text | `git show b8d01782…:<path>` on the release, as in the first check | unchanged from the first check: the body's code claims were not edited in this repair |
| Issue numbers and states | `gh issue view` / `gh pr view` for #4166, #4373, #4184, #4390, #4661 (read-only) | unchanged from the first check |
| Search claims | searches 1 to 14 in evidence.md | "no hits" claims verified by the recorded command output on 2026-11-07 |
| Secret-shaped strings | `rg -n -i -e 'ghp_\|github_pat_\|AKIA\|-----BEGIN\|sk-[A-Za-z0-9]{10,}' docs/upstream/DH-156/` | no hits in `texts/issue.md`; the only hit in the folder is the line of this table that holds the pattern |
| Emoji and CR | `rg -n -P '[\x{1F300}-\x{1FAFF}\x{2600}-\x{27BF}]' docs/upstream/DH-156/`; `rg -c $'\r' docs/upstream/DH-156/texts/issue.md` | no hits, exit 1 both |
| Trailing whitespace | `rg -n ' +$' docs/upstream/DH-156/texts/issue.md` | no hits, exit 1 |
| Length | `wc -w docs/upstream/DH-156/texts/issue.md` | 686 words, including the reproduction block |
| Secret scan (gitleaks, DH-9 standard) | `gitleaks dir docs/upstream/DH-156 --no-banner --redact` | **not run**: gitleaks is not installed in this environment. The grep above is the substitute |
| Pull request, commit, push | none | not applicable: nothing is filed or pushed |

## Replay of the reproduction (2026-11-07, repair run)

The block in `texts/issue.md` (lines 25 to 47) was extracted as written. The only added lines are five `git` lines for the prerequisite, inserted after its first line (`SCRATCH="$(mktemp -d)"`): a bare `remote.git`, a `main` repository with one empty commit, the `origin` remote, and a push. The block was run from a new empty folder under the OS temp folder, with `archon` on the PATH as a shim for the pinned binary at `~/.dev-harness/tools/archon/0.13.2/archon-windows-x64.exe`. No model call: the workflow is one bash node. The extracted block, with the inserted lines, and the full output are in the run's artifacts folder, outside the repository.

| Line | Output | Meaning |
|---|---|---|
| before | 0 entries, 0 lines | a new global file |
| after repro-1 | 1 entry, 2 lines | one `safe.directory` line for the new worktree |
| after the repro-1 folder is removed | 1 entry | the line stays after the folder is removed |
| after repro-2 | 2 entries | a second line for a second worktree |
| after repro-3 (the empty reset line was appended before this run) | 4 entries, 8 lines | the empty line stays; repro-3's entry is in a new `[safe]` section |

Every Archon run exited 0 ("Workflow completed successfully"). The file's final content, read in the scratch folder (not in the body): `[safe]` with the repro-1 and repro-2 lines, `[safe]` with the empty line, and `[safe]` with the repro-3 line; 8 lines. The body's step 2 is worded to match this result.

## Stale-entry count (AC 18, 2026-11-07, repair run)

One file state, read in this order: SHA-256, independent count, SHA-256, `hb doctor`, SHA-256. The person's global file was not written in between (same hash and modification time throughout).

| Check | Command | Result |
|---|---|---|
| Person's file, before | `sha256sum <home>/.gitconfig` | `b6b6d62da8eee5debd867fd3e29f67f220618fe7bb1c166bb8f32d1598e15b30`, modified 08:34:32 |
| Independent script (no hb code: Git gives each origin and value with `--global --includes --show-origin --null --get-all safe.directory`; the script counts values under a `worktrees` folder of an Archon workspace whose folder is missing) | `node independent-count.mjs`, kept outside the repository | 124 entries read; 58 stale, all in the one file `<home>/.gitconfig` |
| Person's file, between | `sha256sum` | the same hash |
| hb doctor | `node bin/hb.mjs doctor` | exit 0; one line: `warn 58 stale Archon worktree entries in <home>/.gitconfig; hb never edits this file, remove those lines yourself` |
| Person's file, after | `sha256sum` | the same hash |

The file has no `[include]` sections, so the count is a direct read of it. The independent script and `hb doctor` agree: 58 each.

## Probe record for AC 10 to 12 (F5 and R3, repair run)

This record replaces the earlier one. The earlier records (in `review.md` before this repair) took their hashes while another run was writing the person's file, and their hashes disagree with each other, so they are not cited.

Setup. A scratch folder under the test temp root, `~/.dev-harness/test-tmp/dh156-probe-<stamp>` (stamp 20261107T084133), holds: `home/` (a copy of the person's global file, with `HOME`, `USERPROFILE`, `HOMEDRIVE` and `HOMEPATH` set to it), `home-control/` (the same, for the control), `p0-snapshot/` (a third copy), `xdg/` (an empty `XDG_CONFIG_HOME`), `hb/` (`HB_HOME`), `archon-home-1/` and `archon-home-2/` (each a fresh `ARCHON_HOME`), `remote.git` (a bare origin) and `repo/` (one commit on `main`, with `.archon/workflows/noop.yaml`: one bash node `echo hello` and no `provider:` line). The probe script is kept in the run's artifacts folder.

Steps, with the commands as run:

- P0: `sha256sum` on the person's file and on each copy; `stat -c %y` for the modification time.
- P2: hb's own builder, `harnessGitConfig(process.env)`, run from the worktree with `env -u GIT_CONFIG_GLOBAL` and the scratch environment.
- P3, AC 11: `cd repo && archon workflow run noop --branch probe-1 --base main "probe one"` with `GIT_CONFIG_GLOBAL=<harness>` and `ARCHON_HOME=archon-home-1`.
- P4, AC 12 control: `cd repo && archon workflow run noop --branch probe-2 --base main "probe two"` with `GIT_CONFIG_GLOBAL` unset, `HOME=home-control` and `ARCHON_HOME=archon-home-2`.
- P5, AC 10 and AC 9: `home/.gitconfig` is replaced by `p0-snapshot` plus `[safe] directory = "<probe-1 path, backslashes doubled>"`; the harness is rebuilt with `harnessGitConfig`; then the P3 command runs again (same `ARCHON_HOME` and worktree).
- P6: `sha256sum` on the person's file.

Results (SHA-256 after the step; `entries` counts `safe.directory` values):

| Step | Result | Entries | SHA-256 |
|---|---|---|---|
| P0 | person's file and the three copies equal | - | `b6b6d62da8eee5debd867fd3e29f67f220618fe7bb1c166bb8f32d1598e15b30` |
| P2 | harness built | harness 0 | not hashed |
| P3, AC 11 | exit 0; harness gained the probe-1 worktree (`…\archon-home-1\…\worktrees\probe-1`) | harness 1; the copy 124 | copy unchanged: `b6b6d62d…b30` |
| P4, AC 12 control | exit 0; the copy gained the probe-2 worktree | control 124 to 125 | `29a3fa05ed12011eaac0c0a846d253d687fb40db84ab3cd7d74bca36edfda20d` |
| P5 setup | the copy lists the probe-1 path once | copy 125 | `088725b450b4a987e07226e21eb9c2c41b66f5b241db4388c83ef2c63eca597f` |
| P5 rebuild, AC 9 | the harness entry that the copy lists is removed | harness 1 to 0 | harness before the run: `cf206e4e7ff05a810fc2984b42501e17504dce7adaf5b3a75ce639790ba78480` |
| P5 run, AC 10 | exit 0; `Warning: Reusing existing worktree at …\worktrees\probe-1` | harness 0 | copy `088725b4…597f` (equal to the setup value: byte-identical); harness `cf206e4e…8480` (unchanged, no entry added) |
| P6 | person's file equal to P0 | - | `b6b6d62d…b30`, modified 08:34:32 |

Other Archon processes were running during the probes (an `archon serve` for the web page, and a `harness-task` run for another task). None was stopped. The person's file had the same hash and modification time from P0 to P6.

## Git minimum (AC 20)

Git 2.35.2 is the minimum recorded in the guide. The checks are Git's documentation at tags. `Documentation/config/safe.txt` is absent at v2.35.1 and present at v2.35.2, so `safe.directory` is documented from 2.35.2. `GIT_CONFIG_GLOBAL` is documented in `Documentation/git.txt` at v2.32.0. Releases older than 2.35.2 were not tested. hb was tested with Git 2.56.0.

## Blocking items before filing

1. **Resolved.** The reproduction now uses Archon commands and plain shell only. The repository it runs in is a stated prerequisite. It was replayed as written (above), and the body's step 2 matches the replay.
2. **Resolved.** The "Permission denied" sentence is now stated as a suspicion that has not been reproduced. The log section says so, and no log is attached.
3. **Open.** The cited lines were read at `v0.13.2` only. Re-check the cited lines at the current `dev` head before filing.
4. **Open.** Install gitleaks and run the DH-9 scan on `docs/upstream/DH-156` before filing.
5. **Open.** The exact text and links need the coordinator's approval and a sweep of the public text, as the publishing rule requires. Nothing was filed.

## Reputation review

- Plain English, no blame, no request for a person to act. Causes are labelled as hints and named as code paths with permalinks at the release commit. The "Solution steering" paragraph's source path is a hint: the replay did not observe the rewrite it describes.
- The body does not ask to change two decisions that are on record: grants persisting after checkout removal (#4166, #4184) and the Windows grant (source comment, #4390 invariant). It says so in "Additional notes".
- No promises of follow-up work.
