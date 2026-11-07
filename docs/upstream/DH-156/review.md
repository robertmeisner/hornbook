# DH-156 pre-publication checks

Run on 2026-11-07 (Windows 11, Git Bash). Body checked: `texts/issue.md`, sha256 `9e1f053b9a144d144f3016b4c45b9c58bf133fbccf990e5e6f7311c488d60eaf`. Searches and permalinks are in evidence.md.

Verdict: not ready to file. Blocking items are listed at the end. The text passed the self-containment, private-detail, template and permalink checks.

## Checks and results

| Check | Command (run from the worktree root) | Result |
|---|---|---|
| Self-containment (task rule) | `rg -n -i "dev-harness\|\bhb\b\|rober\|catchit\|DH-" docs/upstream/DH-156/texts/issue.md` | no hits, exit 1 |
| DH-9 self-containment pattern | `rg -n -i 'dev-harness\|\bhb\b\|harness\|backlog\|workaround\|DH-[0-9]+\|[0-9a-f]{8}-[0-9a-f]{4}-\|robert\|meisner\|claude\|codex\|coordinator\|owner' docs/upstream/DH-156/texts/issue.md` | one hit, line 73: "owner SIDs" (Git's Windows ownership check). Allowed |
| Private-detail (DH-9 pattern) | `rg -n -i 'rober\|C:\\\|C:/\|/c/\|users[\\/]\|appdata\|scratch\|\.archon[\\/]\|@[a-z0-9.-]+\.[a-z]{2,}\|catchit\|3090\|token\|password\|secret\|api[_-]?key\|workstation\|192\.168\|10\.[0-9]+\.[0-9]+\.' docs/upstream/DH-156/texts/issue.md` | hits only: `$SCRATCH` variable names in the reproduction (lines 26-46, a placeholder for a new folder) and `.archon/workflows` (Archon's own folder); `repro@example.invalid` (reserved domain). Allowed |
| Account, machine and user names | read of the body | none. No login, host, user folder or e-mail address |
| Headings against the shipped template | `diff <(git show b8d01782…:.github/ISSUE_TEMPLATE/bug_report.md \| rg '^#+ ') <(rg '^#+ ' texts/issue.md)` | identical, exit 0 |
| Template comment and placeholder lines | read of the body | none left. Unused lines removed (Logs or screenshots kept as a short note) |
| Reproduction syntax | extract the `bash` block (22 lines) to an empty folder under `%TEMP%`, `bash -n` | syntax ok |
| Reproduction run as written | not run | **open**: needs the v0.13.2 Windows binary, see blocking item 1 |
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

1. **Replay not run.** The reproduction is drafted from the source. Replay it on Windows with the v0.13.2 release binary, in a fresh folder and fresh `ARCHON_HOME` and `GIT_CONFIG_GLOBAL`, as DH-9 did. Confirm the three points listed in evidence.md "Reproduction status". If the replay differs, change the body and repeat these checks.
2. **"Permission denied" is one report.** The body reports it as observed. Its mechanism (a `rename` onto a file another process has open) is a hint and not verified. Attach the log line from the Windows run or drop the sentence before filing.
3. **Cited lines at `dev`.** The cause was read at `v0.13.2` only. Re-check the cited lines at the current `dev` head before filing.
4. **gitleaks.** Install gitleaks and run the DH-9 scan on `docs/upstream/DH-156` before filing.
5. **Coordinator approval.** The exact text and links need the coordinator's approval and a sweep of the public text, as the project's publishing rule requires. No filing was done.

## Replay of the core claim (2026-11-07, implementer)

Blocking item 1 is partly met. The core claim, that a worktree run writes its `safe.directory` entry to the global Git file, was replayed with the pinned Archon 0.13.2 Windows binary. Setup: a fresh `ARCHON_HOME`, a scratch `HOME`, `USERPROFILE`, `HOMEDRIVE`, `HOMEPATH` and `HB_HOME`, each with a copy of the global file, a local bare remote, and a one-node bash workflow with no model call, run as `archon workflow run noop --cwd <repo> --base main --branch <name> <message>`.

| Run | Environment | Result |
|---|---|---|
| Control | `GIT_CONFIG_GLOBAL` unset | exit 0. The copy of the global file gained the worktree entry, and its SHA-256 changed. |
| Harness | `GIT_CONFIG_GLOBAL` set to the harness file | exit 0. The entry went to the harness file, and the copy's SHA-256 did not change. |
| Adoption | the copy lists the same worktree path once, the same branch runs again | exit 0. The copy's SHA-256 did not change. |

The body's own reproduction is still not replayed as written: it uses `git config` commands as well as Archon commands, and the body asks for Archon commands only. Blocking items 2 to 5 stand.
