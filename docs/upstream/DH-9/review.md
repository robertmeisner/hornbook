# DH-9 pre-publication checks

Run by the implementer on 2026-11-04, Windows 11 Pro x64 (10.0.26300), Git Bash 5.3.15. Tools: Bun 1.4.4 (`bun --version`), gitleaks 8.30.1 (`gitleaks version`), gh 2.101.0, curl 8.22.0. Setup and isolation are described in evidence.md.

Items checked: candidate 3, 5, 6 and 7 (issues). No pull request is proposed, so there is no patch, patched branch, project test run or `gitleaks git --log-opts="<base>..<branch>"` range to check; those rows are "not applicable" below.

## How commands were replayed

`<scratch>/scripts/replay.sh <body-file> <label>` extracts every ```` ```bash ```` block of the body, in order, into one file and runs it with `bash -e` in a new empty folder `<scratch>/replay/c<label>/work`, through the isolation wrapper with a new home `<scratch>/replay/c<label>/h` (fresh `ARCHON_HOME`, `HOME`, `USERPROFILE`, global gitconfig; Archon, model and GitHub token variables cleared). `PATH` starts with `<scratch>/pathbin`, where `archon` execs the v0.13.2 release binary and `backlog` the v1.55.3 release binary, so the commands run exactly as written. "Fresh clone at the base" means, for an issue, the official release binary of the current upstream release (Archon v0.13.2 at `b8d01782`, Backlog.md v1.55.3), with the root cause confirmed unchanged at the default-branch head (evidence.md). Output is compared after replacing run-specific commit hashes by the letters used in the body.

Candidate 7 has a block that runs in a second terminal (```` ```sh ````, `archon serve --port 3191`) and a "stop the server and start it again" step. Its replay ran blocks 1 and 3 with `bash -e`, block 2 in the background from the project folder, waited for `GET /api/health`, stopped the server by killing the processes whose executable is under `<scratch>`, started block 2 again and ran block 4.

## Candidate 3 — body sha256 `d794d86f13236dc02fdfe3129ef28150964abbb036a7c8e290fead4e6114cf03`

| Check | Where | Result |
|---|---|---|
| Commands run as written | release binary v0.13.2, fresh folder and home `<scratch>/replay/c3` | passed, exit 0 |
| Output matches | same | passed: `run starts at: A`; `"outputPreview": ""`; `"outputPreview": "HEAD now: B\nthis node started at: \"commit\":\"B\"\nno variable holds the run's start commit"`; `"commit": "A",` with A = 2a58cdd5…, B = d17b0e42… |
| Root cause unchanged at head | `git diff v0.13.2 755cfad79ac8 -- packages/workflows/src/exec-environment.ts packages/workflows/src/workflow-variables.ts` | passed, empty |
| Links resolve | `curl -sL` → 200, and the cited lines exist at the commit (raw file line count) | passed: exec-environment.ts#L39-L64 (110 lines), workflow-variables.ts#L95 (296 lines) |
| Claims match evidence | evidence.md Candidate 3 | passed |

## Candidate 5 — body sha256 `a14167a4f6b27dd325aedccdb7a811d41f0fe00232e7b3e5544054e5901d3c8e`

| Check | Where | Result |
|---|---|---|
| Commands run as written | release binary v0.13.2, `<scratch>/replay/c5` | passed, exit 0 |
| Output matches | same | passed: `203`, `5000` |
| Root cause unchanged at head | `git diff v0.13.2 755cfad79ac8 -- packages/cli/src/commands/workflow-node-summaries.ts` | passed, empty |
| Links resolve | as above | passed: workflow-node-summaries.ts#L101-L104, #L215, #L274 (420 lines) |
| Claims match evidence | evidence.md Candidate 5; the transcript claim was checked in the replay folder: `archon workflow logs` output has 2006 `x` in 6370 bytes, with the node's text only in `stdout_tail` | passed, after one correction: a draft said the transcript holds the full output; the check showed it holds only a tail, and the body was corrected and replayed |

## Candidate 6 — body sha256 `bd8697d7b4f85ed991fd89fa0afe6a2edee5833ab42e898bcc15229b2b428b84`

| Check | Where | Result |
|---|---|---|
| Commands run as written | Backlog.md v1.55.3 release binary, `<scratch>/replay/c6` | passed; the last command, `diff`, exits 1 because the files differ, which is what the body shows |
| Output matches | same | passed: identical to the body's Output block |
| Also on head | `main` 3a296c0 from source with Bun 1.4.4 (`<scratch>/h/bl-head`) | passed, identical output |
| Links resolve | as above, plus `gh api repos/MrLesk/Backlog.md/issues/918` and `/1091` | passed: operations.ts#L2277-L2291 and #L2438-L2480 (2583 lines); #918 and #1091 exist (closed, the frontmatter items the body cites) |
| Claims match evidence | evidence.md Candidate 6; BACK-747 (`7b9112cc`) and BACK-748 (`d63c722d`) are ancestors of v1.55.3 (`git merge-base --is-ancestor`); the listed `saveConfig` callers were found with `grep -rn "saveConfig(" src` | passed |

## Candidate 7 — body sha256 `bc2ad627c5f12ea2f49daafdce97c23ca44d52f4e5ee12e5e29e112587a02420`

| Check | Where | Result |
|---|---|---|
| Commands run as written | release binary v0.13.2 with its downloaded server and web UI, `<scratch>/replay/c7`, port 3191 | passed |
| Output matches | same | passed: block 3 printed the three `codex-demo` lines and the `"errors":[…]` line exactly as in the body; block 4 printed `"name":"codex-demo"` |
| `provider add` gives no restart hint | `provider-add.log` in the replay | passed: install line, plugin path and sha256, "This runs code published by coleam00." only |
| Root cause unchanged at head | `git diff v0.13.2 755cfad79ac8 --` register-host-providers.ts, server index.ts, providers registry.ts, console skills/workflows.ts | passed, empty; loader.ts differs only in pack-settings plumbing |
| Links resolve | as above | passed: server index.ts#L40, register-host-providers.ts#L14-L34 (34 lines), loader.ts#L263, skills/workflows.ts#L81-L87 |
| Claims match evidence | evidence.md Candidate 7; the console's "Workflow not found" is stated from `getWorkflowGraph`, as the body says | passed |
| Servers stopped | `curl -m 2 http://localhost:3191/api/health` fails after stopping; port 3090 not used | passed |

## Not applicable (no pull request)

- Project tests and lint on a patched branch, branch secret scan `gitleaks git --log-opts="<base>..<branch>"`, `git patch-id`, author and committer addresses: no branch or patch exists.
- Commit messages, branch names and fork names: none.

## Secret scans

- `gitleaks dir docs/upstream/DH-9/texts --no-banner --redact`: no leaks found, exit 0.
- `gitleaks dir docs/upstream/DH-9 --no-banner --redact` (texts, proposals.md, evidence.md, review.md, README.md): no leaks found, exit 0. Re-run after the last edit, before the commit.
- No upstream history was scanned (no branch), so there are no pre-existing upstream findings to mark.

## Self-containment search

Command, over the four bodies. The private search terms (the machine's user name, the private mail domain and the computer name) are written as `<user>`, `<mail-domain>` and `<computer>` since DH-1955.

```text
grep -n -i -E 'dev-harness|\bhb\b|harness|backlog|workaround|DH-[0-9]+|[0-9a-f]{8}-[0-9a-f]{4}-|ef13e79f|robert|meisner|claude|codex|coordinator' docs/upstream/DH-9/texts/*.md
```

Hits and adjudication:

- candidate-6.md: `backlog` in the `backlog` CLI, the `backlog/config.yml` path and `BacklogConfig` — Backlog.md's own names. Allowed.
- candidate-7.md: `codex` in the provider id, the workflow name `codex-demo` and Archon's error message — Archon's own provider name. Allowed.
- No hit in candidate-3.md or candidate-5.md. No hit refers to this project, its backlog, workarounds, task ids or run ids.

The four titles in proposals.md were searched with the same pattern (without `codex|claude`): no hits. There are no commit messages, branch names or forks.

## Private-detail check

Command, over the four bodies:

```text
grep -n -i -E '<user>|C:\\|C:/|/c/|users[\\/]|appdata|scratch|\.archon[\\/]|@[a-z0-9.-]+\.[a-z]{2,}|<mail-domain>|3090|token|password|secret|api[_-]?key|<computer>|192\.168|10\.[0-9]+\.[0-9]+\.' docs/upstream/DH-9/texts/*.md
```

Only hits: `.archon/workflows` in the reproduction commands, the project folder Archon itself defines. The records (README.md, evidence.md, proposals.md, review.md) were searched for `<user>|C:\Users|C:/Users|/c/Users|AppData|<mail-domain>|<computer>`. Hits: the GitHub login `robertmeisner` and its no-reply address in README.md, which the task requires recording (not a personal e-mail address), and the search patterns themselves in review.md; nothing else. No local path, user name or host name is recorded; captured output is written with `<scratch>` and `<home>` placeholders. Manual read of each body: no tokens, keys, credentials, private hosts, internal URLs, local paths or e-mail addresses. The only host is `localhost:3191`, the scratch server the reproduction starts.

## Line endings

`git ls-files --eol docs/upstream/DH-9` shows `w/lf` for every file, `grep -l $'\r'` finds no CR, and no body line ends in whitespace. Each body is used unchanged as `--body-file`.

## Reputation review

Each body was read in full against the target project's template and tone:

- Plain, factual English in the projects' own terms; no informal or frustrated wording, no filler, no exaggeration ("no hint", "only" and counts are backed by the replays).
- Attribution: causes are named as code paths with permalinks at the checked commit and labelled as hints, as Archon's template asks; nothing is blamed on a person.
- No placeholder text; template lines that do not apply were removed.
- No promises of follow-up work on the author's behalf: a draft sentence offering a pull request for candidate 6 was removed.

Result: all checks passed for candidates 3, 5, 6 and 7.
