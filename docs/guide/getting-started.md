# Hornbook guide: getting started

This page shows how to install Hornbook in a new project or in one that already has code.

## Getting started

The simplest start is the one prompt in the [README Quickstart](../../README.md#quickstart), pasted into a coding chat that can run commands in your project folder: the agent becomes your coordinator and follows [Start here](../readme-reference.md#start-here), asking you only for decisions and for what only you can do. The steps below are for running hb yourself.

You need:

- Node 22 or later, Git 2.38 or later, and Git Bash on Windows. `hb doctor` warns when your Git is older, because `hb deliver` cannot land a finished task with it. The programs Hornbook starts run without a command window on Windows.
- Behind a company proxy, `HTTPS_PROXY` (or `https_proxy`) set to its address: hb's own downloads then go through it, except for the hosts `NO_PROXY` names. Where Node.js is too old for hb to switch the proxy on by itself, a failed download says so; use Node.js 22.21 or newer and also set `NODE_USE_ENV_PROXY=1`.
- A git repository with at least one commit. Set hb up in its top folder, not in a subfolder.

Using Claude Code or Codex as your editor is optional: the harness installs the same skills and policy into both. Running workflows needs the provider the active mapping names. The shipped default runs its AI steps on Codex, so it needs Codex installed and signed in; a DeepSeek mapping, such as `deepseek-only`, needs `DEEPSEEK_API_KEY` in your environment instead of a Codex login. `hb validate` needs Claude Code, whose `claude` command checks a candidate release. When `claude` cannot be started, `hb upgrade` and `hb validate` name the missing program and the fix (install it, or run `hb` from a shell that has it on the PATH); `hb upgrade` prints that cause once with the failed steps listed under it, while `hb validate` prints JSON with a `cause` field per step. On a handled failure before activation, `hb upgrade` restores its saved manifest, lock and `.hornbook/.gitignore`; incomplete restoration is reported with the original error. An error after the active switch can leave changes. Archon and RTK are pinned downloads handled by `hb apply`, `hb sync` or `hb tools`.

1. Install the builder once per machine, from a new clone at the newest published version (the newest `v<x.y.z>` tag):

   ```bash
   git clone https://github.com/robertmeisner/hornbook hornbook && git -C hornbook checkout "$(git -C hornbook tag --list 'v*' --sort=-v:refname | head -n 1)"
   npm install -g <path-to>/hornbook
   hb --version
   ```

   To keep a version of hb for one project only, with no install for the whole machine, use [a clone of hb for one project](#a-clone-of-hb-for-one-project) instead.

   `hb --version` prints one line on stdout, `hb <builder version> revision <full revision>`, so you can tell two installs apart. On stderr it prints the same version with where that hb comes from: shared, this project's own, this project's own clone run by path, or this repository's own checkout when hb runs inside its own repository; when the `hb` first on PATH does not answer in time, it says `run by path; the hb on the PATH did not answer in time` instead of calling it the project's own clone; it names the project's choice only where one is recorded (a `hornbook` entry in `package.json`, or a harness), so a shell or wrapper that keeps only one stream still shows the version. the revision reads `unknown` while the builder's own files have uncommitted changes or its repository cannot be read. `hb version` keeps its JSON and shows the builder's `version`, `revision` and `fingerprint` beside the project's active release. When the `hb` first on PATH is not the running builder, `hb doctor` warns with the resolved command and both versions and revisions. The shared and per-project routes get one person step, `npm install -g "<path to the running builder>"`, checked with `hb --version`; a clone run by path keeps the warning and leaves that global-install step out, because it updates by tag (see [A clone of hb for one project](#a-clone-of-hb-for-one-project)). Doctor never changes PATH or the global install.

2. In your project, add and activate the harness:

   ```bash
   git init   # only if the folder is not a git repository yet; make a first commit
   hb init --local-remote --as <host>:<name>
   hb build --dry-run   # what setup would add; writes nothing
   # Check who can access origin's push destinations before applying.
   hb apply --as <host>:<name>
   ```

   If `hb init` warns about an existing `origin`, check who can access its push destinations before continuing. That is where the `hb/backlog` ledger and `hb/task/*` branches can go.

   - `hb build --dry-run` shows what `hb apply` would do to the project before it does it; see [See what setup adds first](#see-what-setup-adds-first).
   - `hb init --local-remote` is only needed if the repository has no git remote; it creates a local bare one whose default branch is `main`, publishes the current commit as `main` on it, renames the checkout's only branch to `main` when it is otherwise named, and tracks `origin/main`, so a plain `git push` keeps publishing there. It refuses a detached HEAD before it creates anything, naming `git switch -c main` (or `git switch -c <branch>`) to run first. It refuses outside a git work tree (`not a git work tree; run git init, then hb init --local-remote`) before it writes anything, so run `git init` first; a rerun after `git init` works. In a folder inside another git work tree that is not that tree's root it refuses naming `git init` in the folder, and adds no remote to the outer repository. An origin that already exists is neither re-created nor pushed to.
   - `--as <host>:<name>` records the setup actor in `integration.allow` in the `hornbook.json` that `hb init` creates, so the first integration does not refuse. hb fills in the branch as `target`: the one the new backlog will record, whatever its name (`trunk`, `master`), and `main` in a project without an origin, because `--local-remote` makes `main`. Check that the intended actor may land on the [chosen integration branch](overview.md#where-work-goes-branches-and-releases). The manifest grants permission. The ledger chooses the branch. An existing manifest is left unchanged, and an `--as` that is not `<host>:<name>` is refused before anything is written. An `hb apply --as`, after activation, records an entry for the branch the backlog records when the manifest has no `integration` entry yet, and prints one line saying so before the setup list. It never changes an entry that exists; when that entry lets nobody land on the backlog's branch, the line is a warning with both ways to repair it ([Keeping the harness up to date](updating.md#keeping-the-harness-up-to-date)).
   - `hb init` creates `hornbook.json` for a new project and derives `checks` from the package manager the project uses (`packageManager` in `package.json`, else the first lockfile, else npm) and from `pyproject.toml`, `Cargo.toml` or `go.mod`; it prints one line on stderr asking you to review the derived checks before `hb apply`. An existing manifest is left unchanged. `hb apply` proves before activation that each check it can judge can run here, without running any project test: a `python`/`python3 -m <module>` check proves the module importable (the module is the first word after `-m`; later words are arguments, so `python -m pytest -q` is judged), `npm test` and `npm run test` prove `package.json` declares a `test` script, and `npx <tool>` proves a plain tool name is in `node_modules/.bin` or on PATH. A missing runner refuses with the check name, the command, the missing part and the fix; a shell pipeline, a script path and a tool name with `@` or `/` are left alone. `hb apply` also prints one line with the exact command that accepts the Claude workspace trust for the project folder (`CLAUDE_CONFIG_DIR=<folder> claude`, or `claude` for the default folder) when Claude Code's plugin list for the config folder in force can be read and lacks `hb-core@skills-dir`, and prints none when the plugin is listed or the list cannot be read. `hb apply` activates the release, installs tools and providers into the selected Archon engine's home, and creates the backlog. If the project keeps its own Markdown task list in a non-empty `backlog/` folder, move that folder aside before `hb apply`: it is not imported. After activation, the person imports the task list once, as themselves, since it writes their names into roles (an agent shows them the line): `hb task migrate <file> --stage <ID>=<status> ... --po <po> --coordinator <coordinator> --as human:<name>`.
   - When the selected manifest is absent and neither `active.json` nor `bin/task.mjs` exists in the selected project state folder, `hb brief` prints one `no harness yet` block naming `hb init` (add `--local-remote` if there is no origin), then `hb apply`, the moved-aside `backlog/` folder and the one-time import, and every `hb task` command exits 1 with the same route on one `hb:` line. `hb brief --json` gives `{ "noHarness": true, "text": "<the block>" }`.
   - A failed `hb apply` prints one `hb: <message>` line on stderr and exits 1, so a script or an agent can stop instead of carrying on as if the harness were active. In a downstream project a refusal before activation writes nothing outside `.hornbook/` except the generated `hornbook.lock.json`; a failure after activation, such as a tool download, can leave the project files it already wrote. A setup that broke off during a tool download is finished by running `hb apply --as <host>:<name>` again once the cause the error names, such as a lost connection, is gone: it downloads what is missing and creates or adopts the backlog. A setup that is cut off while it registers the AI providers, which can take several minutes the first time, for example by a closed terminal or by the time limit an agent gives its commands, needs no repair: run the same command again, and it goes on with the providers still missing. When that setup brought new or changed checks, the lines that ask you to run them once stand above the error, because the second `hb apply` knows them already. Until then `hb start` finds no backlog and its last line names that command; `hb tools` alone is refused to an agent session before `hb start`. When the backlog init after activation fails, `hb apply` still prints the "Setup files to save" lines (and `--json` carries them as `setup`), records no first roles, then ends with one `hb: backlog init failed: <reason>; <release id> is active and the setup files listed above are left to save` line and exits 1: the release is already active, so save the listed setup files with it. The source-checkout version-record rules are in [Keeping the harness up to date](updating.md#keeping-the-harness-up-to-date). A component `overlay` must be `null` (no overlay) or an object of JSON patches; any other value is refused with a message naming `hornbook.json`, the component and `overlay`. An overlay file key must be a relative path inside the component's folder: an absolute, drive or UNC path, or any `..` segment, is refused naming the file key, and a patch key named `__proto__`, `constructor` or `prototype` is refused at any depth. Every other patch key is written as an own data property, and a `null` value inside a patch deletes that key.
   - In downstream projects, running `hb apply` again after a failure rebuilds a release that was never activated at the same version, prints `Replaced never-activated <id>.` and needs no version bump. A release any recorded state names—the active release, its history, `pending.json`, the ledger or a `runs.jsonl` record—is never removed this way. `hb upgrade`, in downstream projects and in the Hornbook source checkout, replaces such a never-activated candidate with the same line, while `hb build` and a release that was ever activated keep the refusal; an inconsistent candidate in the source checkout is still refused and preserved; see [Keeping the harness up to date](updating.md#keeping-the-harness-up-to-date).
   - `hb apply` finishes by naming the setup files a fresh worktree or another machine needs saved: the release-owned project files, the project manifest (`hornbook.json` for a fresh project), `hornbook.lock.json`, `.hornbook/.gitignore`, `.hornbook/.gitattributes`, `.hornbook/active.json` and `.hornbook/ledger.json` that Git reports as changed, the paths an earlier activation removed, the activation-owned files a project's own ignore rules hide (such as an ignored `.claude/` or `.agents/`), and the active release folder `.hornbook/releases/<id>`, which `.hornbook/.gitignore` hides and which is the only release folder Git keeps. Ignored paths need `git add -f`. It names the current branch or `detached HEAD`, counts the paths, and prints short ready-to-run commands, each argument quoted for the platform hb runs on (single quotes on Linux and macOS, double quotes on Windows, which PowerShell, Command Prompt and Git Bash all accept): `git add -A --pathspec-from-file=<git dir>/hb-setup-paths --pathspec-file-nul`, whose file in the git folder (machine-local, never staged) lists every path as a literal pathspec, `git add -f -- ':(literal).hornbook/releases/<id>'` (`":(literal).hornbook/releases/<id>"` on Windows) (or, when the project's ignore rules hide some of its files, a second file, `hb-setup-paths-forced`), and, while older release folders are still tracked, one `git rm -r --cached --pathspec-from-file=<git dir>/hb-setup-removals --pathspec-file-nul`, whose file lists them as literal pathspecs, so the commit that saves the setup takes them out of Git and leaves their files on disk for a rollback ([restoring one](updating.md#keeping-the-harness-up-to-date)); `--pathspec-from-file` needs Git 2.26 or later, so with an older or unreadable Git hb apply prints the long commands with every path quoted instead; the set they stage is exactly the listed one: changes the harness does not own, a person's own files in `.claude/` or `.agents/` and machine-local files are left out, and `hb apply` leaves the setup unstaged. Follow its [save and delivery steps](#commit-and-push). In a second working copy of the project (a linked Git worktree) whose ledger branch, `hb/backlog` by default, is already checked out in another worktree, such as the main checkout's `backlog/` folder, `hb apply` skips the backlog init with one `Backlog: backlog init skipped: the ledger branch <branch> is checked out at <path>.` line, makes no `backlog/` folder of its own and still ends with these setup lines; the skipped init counts as an existing backlog, so a second apply with nothing new says `Nothing added or changed`. In a source checkout, an activated upgrade stages the version records it prepared (`package.json`, any `package-lock.json`, `docs/guide.md` and the selected manifest) with the setup, and `hb apply` lists them in its printed commands; a downstream project's own `package.json` and `docs/guide.md` stay unlisted, and `hb release` stages the version records in its one commit. The paths themselves are listed by `hb apply --json`. With nothing outstanding the section says `none` and prints no command. `hb apply --json` carries the same data as `setup`: `branch` (`null` on a detached HEAD), `detached`, `target` (the recorded integration branch, `null` when unknown), `paths`, `removals`, `ignored`, `release`, `olderReleases`, `commands` and `gitArgs`, one Git argument list per printed command, in the same order. `hb upgrade [--as <host:name>]` ends the same way after it activates a release: the same "Setup files to save" section, and `--json` carries it as `setup`; it stages those files itself, running each `gitArgs` list with Git directly and never through a shell, so the staging works the same on Windows, and its section says the setup is staged with its path count and that a plain `git commit` now includes it, while `setup.staged` in `--json` carries `ok`, the `commands` that ran and, when one fails, the failed `command` and its `error`; an up-to-date or `--no-activate` upgrade, and one in a folder that is not a Git work tree, prints and adds none. An activated or up-to-date upgrade also reports [readiness](updating.md#upgrade-readiness) in text and JSON, including the actual result of any local bare push and what still needs to reach integration. `hb apply` also names the release-owned files Git does not track yet (the project's ignored ones too, at most ten names and then the count), because `git add -u` leaves a new file out of a commit; `setup.untracked` lists them before an upgrade stages them. `hb doctor` warns, naming the files and a `git add -f -- ...` line, when the active ledger names a file that the committed tree (HEAD) lacks, because a worktree cut from that commit would fail at its provenance step; the check covers every file the active release owns, under `.hornbook/`, `.archon/`, `.claude/skills/` and `.agents/skills/` alike. A worktree run launch, and `hb run <workflow> --preflight`, refuses with the same list for the tree the run is cut from (the task branch on origin for `hornbook-task`, the task's integration branch on origin for a `--task` `hornbook-groom`, which is cut from it, HEAD for the other workflows); a worktree launch whose checked-out branch origin lacks refuses with `base-missing` instead; integration launches and `--no-worktree` runs are excluded.

3. Open the project manifest and check `checks`, the commands that test your project, such as `pnpm test`. `hb init` derives them from the package manager your project uses and the ecosystems it finds, then prints `checks were derived ...; review them in hornbook.json before hb apply` on stderr; correct them if the derivation is wrong. When it finds none, its first `next:` step says that finished work cannot land without a check and what to add. A project of texts needs a check, not a test suite: [a link check](checks.md#a-link-check-for-texts) you can copy is enough. Every workflow gate runs these checks, and with no checks every gate fails. When a check is new or changed, `hb apply` asks you to run it once yourself, and it names a check script that Git does not hold yet, each time until you save it. Only a project that is judged outside the harness declares `"checks": "none"`, and each gate records that it does not apply; hb then lands nothing there ([Checks judged outside the harness](checks.md#checks-judged-outside-the-harness)).

   Decide here too whether small changes may take the **fast lane**, the short route: it skips the paid refinement and keeps the build, the independent review and every check. In hb's own project a task that is refined first costs about 13 dollars at list prices, and a small one built without refining about 3 ([how this was counted](../site/sources.md#what-a-task-costs)). It also starts about 9 minutes earlier. Your prices differ. In return nobody grills the task text before the build, and your coordinator or product owner reads the finished diff and confirms it. It is off until a person turns it on, after `hb apply`: `hb task set fastLane '{"enabled":true}' --as human:<name>` ([Fast lane for small changes](overview.md#fast-lane-for-small-changes)). For a change that needs neither an independent review nor a record, such as a typo, an agent alone is cheaper than hb on either route.

4. Run the commands under "Setup files to save" in order. [Commit by name and deliver to integration](#commit-and-push). What you had staged yourself stays staged and stays out. Never stage the whole folder. Workflows only see what has been pushed.

5. Check everything:

   ```bash
   hb doctor
   ```

   Doctor answers in a few lines: a verdict, then each warning, each file that has drifted from the release, and what to do next (`you:` for a person, `next:` for an agent). `hb doctor --all` prints every row, with each component and the backlog ([short answers](short-answers.md)); the rows this guide names stand there. A skill the release reuses from your own folder (`~/.agents/skills` or `~/.claude/skills`) drifts when your copy changes or goes missing: doctor then prints `reused skill <folder>: your own copy changed or is missing; run hb apply`, one line for each copy, and a workflow run is blocked with the same line. Run `hb apply`, commit what it writes and run again. It also warns when the project has no committed `AGENTS.md` or `CLAUDE.md`, because workflow worktrees and other machines only see committed files.

   If doctor says that the version of the `hb` on PATH is unknown or that it did not answer in time, see [the version check of the hb on PATH](doctor-version.md).

   Ledger verification and `hb doctor` recognise existing integration fences with the exact `Integration fence <16 lowercase hex digits>` subject, Hornbook author and committer, one parent and an unchanged tree. This checks commit shape, not provenance; Git identities and subjects can be forged.


   A skip recorded at activation is reported only while its cause still holds: `RTK tool not installed; Codex hook not added (run hb tools)` clears once RTK is installed and its Codex RTK hook is recorded, and the tracked-file and invalid-hook skips are recomputed from `.codex/config.toml` and `.codex/hooks.json`. RTK stays optional, so a missing RTK warns without blocking anything. `hb tools` followed by `hb apply` records the hook without building a release; `hb sync` does both in one step.

   With `--all`, doctor selects the latest currently passed run on this release for each of `hornbook-task`, `hornbook-groom` and `hornbook-recheck`. Look under the recorded profile for the provider and guidance of each step. Rechecks use metadata alone. For Claude build and groom steps the counts come from the step's own records in the recorded Claude folder (by default `~/.claude/projects` under the OS home, even with `HB_HOME` set).

   - `shell` counts Bash calls. `explicit hb-rtk` counts each Bash call once when a command starts with the wrapper, including on a later line. Shell comments, quoted examples and here-document bodies give no credit. Counting resumes after the closing delimiter. If the delimiter is missing or unclear, later lines in that call remain uncounted. `rewritten` counts calls changed by Claude's RTK hook. A wrapper call can have zero rewrites.
   - `piped`: calls with a `|` outside quotes. `rewritten part`: piped calls where RTK changed at least one pipeline command; `of which partly`: those where some pipeline commands stayed as written; RTK does not wrap every command (`ps`, `head`), so partly alone does not show a missed rewrite. `raw`: piped calls with no change. `alignment unknown`: RTK changed the shape of the pipeline, so its parts cannot be paired.
   - `unmatched hook`: RTK hook output records whose call is not among the step's own tool calls. Hook output for the step's own calls, Monitor and other tools included, is matched and not counted. `skills`: the skills the step called, by the name it used: a plain name or one namespace (`plugin:name`) is shown; any other Skill input is counted as `other skill calls` and not shown.

   A resumed step counts only the records it wrote itself: rows copied from its source are removed, and a call copied into one of its own rows is removed too, so a call of the source is never counted as the step's. Under the plain row rule (drop only rows whose uuid the source has) fix-r1 of run 51e898c4 would read 45 shell and 39 piped calls against the 43 and 37 counted here; the decision record has the figures. A missing or unreadable source transcript, or a missing or unreadable own transcript, gives `boundary unknown`; the reason is a warning, not an error. A Codex step reads `not measured`, because Codex steps run no Claude hook. A skipped step reads `not run`.

   The `rtk` row names the user's Claude hook version when known and warns about a mismatch with the pin. Its `exercised` field reports Claude rewrites only. A counted rewrite gives `yes`. Otherwise doctor gives the first applicable reason in order, `no run record`, `no transcript`, `boundary unknown`, `unmeasured` when no step could be counted, or `no rewrite` for measured steps. A malformed journal line stops selection because it might change a verdict. Missing records stay visible without falling back to an older run.

   The workflow evidence reader never opens Codex or recheck sessions. Quota reporting is separate. Session IDs, prompts, commands and output stay out of both reports. See `evidence` in `hb doctor --json` and [workflow coverage](#workflow-coverage).

   When the project is missing something it needs, doctor names each step in one line, and `hb doctor --all` ends with a `Next steps` list. Each item of that list says what is missing and why this project needs it, who does it (`you` for a person at the machine, `agent` for an agent), the exact command or setting, and how to check that it worked. The list follows the active release: its providers and their sign-ins, the DeepSeek key when every AI step runs on DeepSeek, the shared Jev launcher when Jev is on, each pinned tool, the Archon providers the release runs on when the Archon home a run uses has not registered them (`archon-providers`, done by an agent with `hb tools`), and the Claude and Codex trust and RTK hook steps. When the `hb` resolved on PATH is not the running builder — a different fingerprint, or a read that failed or gave unreadable output — the warning names the resolved command and its version and revision beside the running builder's. For the shared and per-project routes the first next step, `hb-cli`, gives the person `npm install -g "<running builder root>"`, checked with `hb --version`, and appears whether or not a release is active; a clone run by path keeps the warning and gets no `hb-cli` step, because it updates by tag. An `hb` that did not answer in time gets [a warning of its own](doctor-version.md) and no `hb-cli` step. `hb init` prints only the part that exists before a release: the provider CLI, its sign-in, the DeepSeek key and the Jev launcher, and never `hb-cli`. `hb apply` prints the manual steps; `hb apply --json` carries the list as `nextSteps` with `nextStepsNote`, and the manual steps as `manual`. When no provider CLI is installed, a note says what still works (the backlog commands, `hb build`, `hb install`, `hb activate` and the project's own checks) and that `hb run` fails until one is. `hb doctor --json` carries the list as `nextSteps`, an array of `{id, what, why, actor, step, check}` with `actor` `person` or `agent` in the fixed order above, and the note as `nextStepsNote`, a string or `null`; `hb init --json` carries the same two fields, and `checksNote`, a string or `null`: `checks were derived with <manager>; review them in hornbook.json before hb apply` when `package.json` scripts contributed checks, `checks were derived; review them in hornbook.json before hb apply` when only another ecosystem's check was derived, and `null` when nothing was derived or `hornbook.json` already existed. `hb init` prints it as one line on stderr before the next-steps output.

   `hb doctor --all` also prints a `platform` line naming this platform and the supported list. On an unsupported platform it warns, and one `platform` step (what to do: use a machine, VM or container of a supported platform, or ask for the platform to be pinned) replaces the `hb tools` install steps; this holds without a `hornbook.json` too.

   Some steps depend on what the project and the machine already have. `jev-launcher` appears when Jev is on and no launcher is configured or its file is missing; it asks for `HB_JEV_LAUNCHER`. `claude-rtk-hook` gives the installer of the hook, `rtk init -g --auto-patch` (with the pinned binary's full path when `rtk` is not on `PATH`); `rtk hook claude` is only the command the installed hook then runs. `claude-rtk-version` appears when the Claude hook runs another RTK version than the pinned one, and gives the hook command that names the pinned binary. `codex-rtk-hook` is `hb sync`, unless the project tracks its own `.codex/hooks.json`: `hb sync` never changes a tracked file, so the step is then to add the entry `{"matcher":"Bash","hooks":[{"type":"command","command":"rtk hook codex"}]}` to the file's `hooks.PreToolUse` list and commit it. Once the tracked file holds that entry the step is gone, and so is the warning `.codex/hooks.json is tracked; machine-local RTK hook not added`. Doctor counts Codex as a provider of the release when a mapped step uses it, or when the release's `providers` list names it and it is not the default `provider`; with no model mapping, when `providers` names it or, with no `providers` list, when it is the default `provider`. When Codex does not count, doctor shows no Codex step (`codex-cli`, `codex-login`, `codex-rtk-hook`, `codex-trust`) and no `codex:` part in the `policy` row. Before a release exists, `hb init` counts the mapping's providers, or the default provider with no mapping. A project with a nonempty mapping whose steps use no DeepSeek model gets no `probe deepseek` line and no `probe due:` reminder. With no mapping, the DeepSeek line and reminder remain; Archon and Jev probe lines remain in either case.

Every command explains itself: `hb` alone names a few commands by purpose, `hb help` (or `hb --help`) lists every command, and `hb <command> --help` prints that command's usage without starting anything. Help and `hb --version` answer without loading the dashboard or benchmark tools. Every other command loads the dashboard, the health report and the benchmark tools only when it uses them, so everyday commands such as `hb task` and `hb brief` start sooner, and a fault in one of those parts stops only the commands that need it.

An unknown command exits 2 with the one line `hb: unknown command 'nope'; run: hb --help` on stderr (a near match adds `; did you mean task?`) and no usage text. Other wrong turns, such as a mistyped workflow, task command or guide page, a missing argument or a command run in a subfolder, are answered in at most two lines with the right command ([short answers](short-answers.md#wrong-turns)). An unknown option or malformed command line exits 2 with one `hb: ...; run: hb --help` line on stderr; any other usage error exits 1 with one `hb: ...` line, except a command missing its required folder argument: `hb validate` and `hb install` without a release folder print `hb: usage: <their usage line>` and exit 2, as `hb lane` and `hb promote` do with a missing argument. Neither prints a Node stack trace, and output piped to a program that closes early (`hb task list | head`) ends quietly with the command’s existing status. Other stdout write errors report one line and exit nonzero.

A backlog command (`hb task ...`) reads its own options and exits 1 for a mistake. An option it does not know, such as `--priorty`, a second task given to a command that works on one, or a stray word is refused before anything is written, and the message names that word; for an option it also lists the ones the command takes. An option may be written as `--task=APP-1`. A switch such as `--dry-run` takes no value, so `--dry-run=true` is refused. A separate `--` ends the options: everything after it is text, even when it begins with dashes.

Two one-time steps happen in the tools themselves:

- Accept Claude Code's "trust this folder" prompt, so its plugins load.
- Trust the project in Codex, and approve its hooks with `/hooks`.

`hb trust <folder>...` prints those two steps, and the Claude config folder they apply to, for each named project folder. It prints them and performs none of them.

A teammate who clones the project runs `hb sync`, which sets up their machine to match. In a container that lasts for one session, follow [Cloud sessions and containers](cloud-session.md) instead.

### A clone of hb for one project

A project can keep its own copy of hb in a folder of its own and call it by its path, so it stays on its version while other projects on the machine move on, with no global install and no `package.json` entry:

1. Clone the builder at a version tag into a folder only this project uses, outside the project's repository. Take a published version, a `v<x.y.z>` tag; the first line of `git ls-remote --tags --sort=-v:refname "<hornbook repository URL or folder>" 'v*'` names the newest one. A plain tag without the `v`, such as `0.12.262`, marks a release that need not be published:

   ```bash
   git clone --branch <version tag> "<hornbook repository URL or folder>" "<folder>"
   ```

   There is nothing to install: hb has no npm dependencies.

2. Call it by its path, `node <folder>/bin/hb.mjs <command>`, or give your own shell a short name for it:

   ```bash
   alias hb='node "<folder>/bin/hb.mjs"'
   ```

   ```powershell
   function hb { node "<folder>/bin/hb.mjs" @args }
   ```

   An agent's shell reads no aliases or profile functions, so give it `node "<folder>/bin/hb.mjs" <command>`.

3. Move it to a newer version when the project is ready:

   ```bash
   git -C "<folder>" fetch --tags
   git -C "<folder>" checkout <newer tag>
   node "<folder>/bin/hb.mjs" --version
   ```

   Keep using the same path for the commands in [Keeping the harness up to date](updating.md#keeping-the-harness-up-to-date) and to start the next session with `node "<folder>/bin/hb.mjs" start`.

The example tag `0.12.262` predates by-path reporting and labels the clone as shared. With a builder that includes by-path reporting, `--version` (on stderr), `start` and `doctor` report `hb from <folder> (this project's own clone, run by path)` while the first `hb` on PATH is another builder or PATH has no `hb`. They report the builder as shared if it is also the first `hb` on PATH, and say `run by path; the hb on the PATH did not answer in time` when that `hb` gives no answer within five seconds. When another `hb` on PATH is a different build, `hb doctor` still warns with its resolved command and both versions and revisions, and leaves out the `hb-cli` global-install step: the clone updates by tag, not by a machine-wide install. In a project whose `package.json` pins `hornbook`, a clone run by path still gets the warning to run the project's own (`npx hb <command>`). When the clone is older than the hb that built the project's release, the refusal names the clone and asks whoever keeps it to access its tags and move it there: `git -C "<folder>" fetch --tags`, then `git -C "<folder>" checkout <the builder's plain version tag or a newer one>` (the tag is the version hb reports for that builder, for example `0.12.280`), then check with the clone's own CLI, `node "<folder>/bin/hb.mjs" --version`. It asks for no global install.

On Windows, if the path contains an apostrophe, use the commands the refusal prints for your shell, Git Bash or PowerShell.

## Adding it to a project that already has code

This is the path for a repository that already has code, tests and its own AI settings. It was checked on 2026-11-11 with builder 0.8.0, revision `6ffe7d5f21470b5405265e8caa98c686177c2465`, in disposable copies of small projects; the release names, lock fingerprint, platform and Node version are under [Checked on](#checked-on). In paths, `<project>` is your repository and `<home>` is your home folder.

### Prerequisites

You need:

- Node 22 or later, and Git 2.38 or later. On Windows, Git Bash.
- A repository with at least one commit and a remote. Set hb up in its top folder, not in a subfolder. With no remote, `hb init --local-remote --as <host>:<name>` creates a local bare one whose default branch is `main` and publishes the current commit there as `main`; in a project that uses Git LFS, read [Projects that use Git LFS](#projects-that-use-git-lfs) first.
- Claude Code or Codex, installed and signed in (or, for steps on Pi, an API key such as `OPENAI_API_KEY` set in your environment; see [Choosing the model for each step](models.md#choosing-the-model-for-each-step)). Codex is the default workflow provider: the workflows run their AI steps on Codex. `hb init` picks the model set from the tools signed in and prints a `models:` line saying what it chose: only Claude Code gives `"modelSet": "sonnet-only"` in `hornbook.json`; Codex signed in (alone or with Claude Code), or neither tool, keeps the default Codex profile. On that default the line also names the model and effort that will build and that will review, before any AI step runs, and says that hb classes this model as light. If the list of models that Codex saves in its own folder names `gpt-6.3-astra` with low and medium effort, the line recommends `"modelSet": "codex-astra"`, which builds at low effort and reviews at medium. Otherwise it says that hb cannot tell whether the account offers a newer model, and recommends nothing. hb asks no provider and switches nothing by itself. To change it later, edit `modelSet` in the project manifest, then run `hb build --bump patch` and `hb apply`; a build from the `sonnet-only` file reports `"modelSource": "set:sonnet-only"`. See [Choosing the model for each step](models.md#choosing-the-model-for-each-step).
- hb itself, installed once per machine. It is not published to npm, so clone https://github.com/robertmeisner/hornbook and check out its newest published version, a `v<x.y.z>` tag, with the command in step 1 of [Getting started](#getting-started), then run `npm install -g <path-to>/hornbook`. A project that already has a release needs an hb at least as new as the one that built it. To keep hb for this project only, use [a clone of hb for one project](#a-clone-of-hb-for-one-project) instead.

You do not install Archon or RTK. `hb apply` and `hb sync` download the pinned versions of both before they write the machine-local files, and `hb tools` downloads them and prints their paths. RTK is optional; the RTK effects are under [Install and initialise](#install-and-initialise).

### Before you start

- Check `git status -sb` and the outgoing commits. Keep unrelated work separate. Each push takes the branch's entire outgoing history.
- Commit your `AGENTS.md` or `CLAUDE.md` if you have them. Workflow worktrees and other machines see only committed files.
- If the project has a `backlog/` folder or a Backlog.md board, read [Projects with files of their own](#projects-with-files-of-their-own) before you run `hb apply`.

### Install and initialise

Run these in `<project>`, in this order:

```bash
hb init --as <host>:<name>
# Check who can access origin's push destinations before applying.
hb apply --as <host>:<name>
hb sync
```

Use `hb init --local-remote --as <host>:<name>` instead of `hb init` when the repository has no remote. Run `git init` before it, and make a first commit too if you can: outside a git work tree it refuses with `not a git work tree; run git init, then hb init --local-remote` and writes nothing, and a detached HEAD is refused before anything is made with `detached HEAD; run git switch -c main ... then hb init --local-remote`. It creates a local bare origin whose default branch is `main`, publishes the current commit as `main` there, tracks `origin/main`, and renames a lone branch that is not `main` to `main` first, so a plain `git push` keeps publishing there. In a repository without a commit it publishes nothing yet and names the two steps that follow: the first commit, and `git push -u origin main`, which also sets the upstream branch. An origin that already exists is neither re-created nor pushed to. A store folder for the local remote that holds no valid bare repository is initialised as if absent, and a folder the call made is removed if the bare init fails. A folder that is inside another git work tree but is not that tree's root is refused too, with a sentence that names `git init` in the folder, and the outer repository gets no remote; a store `remotes` folder that existed before keeps its content when the bare init fails. In a project that uses Git LFS the push also copies the LFS objects; see [Projects that use Git LFS](#projects-that-use-git-lfs).

- `hb init` writes `hornbook.json` for a new project. It names the project after its folder, fills in [checks](#checks), and with `--as <host>:<name>` records that actor in `integration.allow` for the branch it expects the new ledger to select. [Check the actual selection](overview.md#where-work-goes-branches-and-releases) after `hb apply`. An existing manifest is left as it is, and hb init then prints only the next steps that still apply (the private-route step when there is one, and `hb apply`), not the steps about the checks or the model set it picked. Its JSON `nextSteps` lists every `next:` step it prints. An `--as` that is not `<host>:<name>` is refused before anything is written.
- On first or repeated setup, `hb init` warns on stderr about possible exposure of `hb/backlog` and `hb/task/*` when an existing `origin` has a push destination other than the Hornbook-managed local bare repository. Git's effective push URLs include applicable rewrites. Check who can access the destinations before ledger setup, including when you run `hb apply` directly.
- `hb apply` builds the first release, writes the files listed under [What hb adds and never touches](#what-hb-adds-and-never-touches) and activates it. Before activation it proves each manifest check it can judge can run here, without running any project test: a `python`/`python3 -m <module>` check proves the module importable, `npm test` and `npm run test` prove `package.json` declares a `test` script, and `npx <tool>` proves a plain tool name is in `node_modules/.bin` or on PATH; a missing runner refuses with the check name, the command, the missing part and the fix, while a pipeline, a script path and a tool name with `@` or `/` are left alone. It prints one line with the exact command that accepts the Claude workspace trust for the project (`CLAUDE_CONFIG_DIR=<folder> claude`, or `claude` for the default folder) when the plugin list for the config folder in force can be read and lacks `hb-core@skills-dir`. It installs the pinned tools, registers providers in the selected Archon engine's home, writes the machine-local `.codex` files and creates the backlog ledger. It prints `Activated <release>.`, the tools and providers it used, the backlog ledger, the manual steps, any machine-local entries it skipped (each with the action to take) and the setup files to save; `hb apply --json` carries the same as fields, including `local.skipped` and `claudeTrust`.
- `hb tools` prints the paths of the pinned Archon and RTK. On a new computer it downloads those the active release pins and this computer lacks, so a run, a delivery or a lane check that stops because the Archon executable is missing here names it. A program appears in its place only when it is whole: a download or unpacking that breaks off leaves nothing that counts as installed, and of two projects set up at the same moment the second uses the program the first has put there. The AI providers are registered by one setup at a time: the second says that it waits, then adds only those still missing. When the first one was cut off, the second says that it has ended and goes on at once. hb takes away the lock folder Archon left only when it is empty and hb's own record proves that the Archon it started on this computer has ended. In every other case the second waits, and after 15 minutes it stops and names the folder; remove it yourself only when no `hb` or `archon` command is registering providers any more, then run the command again. In the test copy `hb apply` had already downloaded them, so the store was 112 MB after `hb apply` and still 112 MB after `hb tools` and `hb sync`.
- `hb sync` sets up a teammate's machine: it installs any missing pinned tools, re-applies the machine-local entries and prints any `skipped` entries. The Codex RTK hook is written by the first `hb apply`, which installs RTK before it writes the hook.

In an interactive session, let the editor rewrite `git status` when it does so automatically. Even a trusted hook can pass a command through. If rewriting is missing or uncertain, the agent should use `rtk git status` for a shorter summary. Here `rtk` means the full path of the installed binary for the enabled version in the active release (see the version in `hb guide` and the path in the matching hook command). A copy on PATH may differ. You decide whether to approve hooks. Agents leave trust settings alone and follow your choice if you opt out.

Run commands as written when RTK is disabled or unavailable. Leave builtins like `cd` and already wrapped commands alone. For exact evidence or input to a parser, use `rtk proxy git status` with the same binary to get Git's original output. Retry plain only if RTK rejected the command before it ran. Never repeat a command that may have had side effects.

**Known issue: RTK can hide a folder you search for by name.** A `find` that names no `-type` leaves folders out under RTK, so `rtk find . -maxdepth 1 -name src` prints nothing although `src` exists (upstream issue [rtk-ai/rtk#3016](https://github.com/rtk-ai/rtk/issues/3016); the pinned RTK 1.4.0 has it). To search for a folder by name, add `-type d` (`rtk find . -maxdepth 1 -type d -name src`) or run `rtk proxy find . -maxdepth 1 -name src`, and never take an empty RTK find as proof that a path is missing. The shipped policy's RTK line says the same. This note and that sentence are removed by the RTK upgrade task whose pinned release prints the folder for the plain `-name` search.

RTK is a pinned tool: `hb apply` and `hb sync` install it before they write the Codex hook, so a normal run never prints the code's skip line `RTK tool not installed; Codex hook not added (run hb tools)`; that line covers a release without the RTK tool. In the test copy `.codex/hooks.json` held the RTK hook after `hb apply`, and git did not list that file. `hb doctor --all` showed `installed=true` and warned that the user's Claude hook on PATH runs `rtk 0.48.0` while the pinned version is `1.1.0`. Deleting the pinned RTK from the store and running `hb sync` downloaded it again and wrote no skip line.

`hb doctor --all` shows whether any allowed profile or the conventional workflow map uses Archon's bundled Pi adapter. Those steps do not need the optional Pi CLI. Its separate component row shows whether it is enabled and installed; `disabled` does not mean workflow support is missing. For subscription warnings, see [how to wait or choose another profile](models.md#subscription-reset).

Pi is an optional pinned tool: the shared profile pins the Pi CLI (earendil-works/pi 1.12.0, each archive checked against the release's `SHA256SUMS`) but ships it off, so a project downloads nothing until it opts in. To turn it on, add `"pi": { "enabled": true }` under `components` in your `hornbook.json`; `hb apply`, `hb sync` and `hb tools` then install it in the tool store like Archon and RTK, with no global install. The Unix archives unpack into a `pi/` folder, so the executable is `pi/pi` there and `pi.exe` on Windows; the installer refuses an archive entry that would land outside the tool's folder. hb does not put this Pi on the PATH, and `hb doctor --all` shows its row apart from the Pi adapter Archon bundles for its Pi provider.

When setting up a project, `hb init` warns if an existing `origin` could expose the `hb/backlog` ledger or `hb/task/*` branches. Check who can access its push destinations before `hb apply` or ledger setup, including when you run `hb apply` directly. The warning also names the way out: to keep the tasks (the ledger and the task branches) off a public `origin`, set up a second, private remote before `hb apply`, as [A private workflow remote](#a-private-workflow-remote) explains; then `hb init` names each remote's role instead.

### Projects that use Git LFS

A project that keeps large files in Git LFS pays for them at setup and in every run:

- **The `hb init --local-remote` push.** When the published commit has files with the `filter=lfs` attribute, init prints an `lfs:` line on stderr before it pushes. The push lets the Git LFS pre-push hook put every LFS object reachable from the published branch into the new local origin. When the project and that origin are on one disk that allows hard links, they share the files and the push takes almost no extra space. On two disks, or on a disk without hard links, it is a second full copy, which for a large repository takes minutes and as much disk again ([which copies share the media](local-remote.md#git-lfs-data-checkouts-worktrees-clones-and-bares)). Run `GIT_LFS_SKIP_PUSH=1 hb init --local-remote --as <host>:<name>` to skip that step. hb's run worktrees take LFS objects from the project's own LFS store, so they need no copy in origin while that store holds them; a clone of the local origin would then lack them.
- **Every run's checkouts.** Each workflow run's worktree (made by Archon) and each baseline check's and integration's checkout (made by hb) is a full checkout of the project's repository. With Git LFS installed, it gets the full content of every LFS file from the LFS store that the repository's worktrees share (`git lfs env` in any of them names the main repository's `.git/lfs/objects`).
- **Keeping runs light.** For runs whose checks do not read LFS content, set `GIT_LFS_SKIP_SMUDGE=1` in the environment of `hb run` or `hb deliver`, for example `GIT_LFS_SKIP_SMUDGE=1 hb deliver <id> --as <host>:<name>`: every checkout of that run then holds Git LFS pointer files instead of the content. To choose this for every run, name the files your checks read in `hornbook.json`, from the next release built: `"lfs": { "needs": ["clips/checks/*.mp4"] }` fills only those and leaves every other file a pointer ([Restoring only the LFS files checks need](checks.md#restoring-only-the-lfs-files-checks-need)). `hb init` writes the empty list, `"needs": []`, in a repository that already has Git LFS files, so no run copies any until you name one. `hb doctor --all` shows how much each run copies.
- **Checks that read LFS content.** With the list, name those files in `lfs.needs`. Without it, start such a run without that variable, so its checkouts hold the real content.

Which checkouts, worktrees, clones and bare repositories share LFS objects, and the commands that measure them: [Local remotes](local-remote.md#git-lfs-data-checkouts-worktrees-clones-and-bares).

### See what setup adds first

Run `hb build --dry-run` before the first `hb apply`, or before any later one. It builds the release in a scratch folder, writes nothing in the project and prints a `setup` list with one line per destination: Claude skills, Codex skills, workflows, hb's own scripts, the release copy, the build copy, and the manifest and state files. For example:

```text
Claude skills (.claude/skills): add 48 files (499,507 bytes); Git saves them
Build copy (.hornbook/build): add 216 files (4,113,844 bytes); they stay on this computer
```

- **What a line says.** It gives the files to add, to change and to remove, with their size: the new size for a file that is added or changed, and the present size for one that goes. A destination where nothing differs has no line.
- **What Git saves.** Git saves the copy of the active release, `.hornbook/releases/<id>`, with the setup, because workflow runs work from the files Git tracks. That copy is a large part of the total. `.hornbook/.gitattributes` marks it as generated, so `git diff` leaves its text out and GitHub folds it in a pull request. The same files under `.hornbook/build/` stay on this computer. In a new project the lines that end in `Git saves them` and `hornbook.json` came to 432 files, counted on 31 December 2026. The pages of this guide are not among them: `hb guide <page>` prints one, from hb itself. The optional reviewer plugin `egm` adds about 150 more when you switch it on.
- **In a project that already runs hb.** The list holds only what differs from the active release, or says `Nothing would change.` Older release copies stay on your disk; when Git still tracks one, `hb apply` lists the command that takes it out of Git, which the preview does not show.
- **What stops setup.** A `refused` list names each file of yours that setup would not overwrite, and a changed release that still needs a new version. `hb apply` leaves your files as they are and does not switch to the release until these are solved, though it may already have written the release copy, the build copy, `.hornbook/.gitignore` and `hornbook.lock.json`. The counts leave the refused files out. When the list itself cannot be made, `setup` says `No list` and `refused` holds the error that would stop `hb apply` too.
- **What the preview does not check.** `hb apply` also stops when the project is not ready for it, for example without checks, without an `origin` remote, with a `backlog/` folder of your own, or while a run works in this checkout. The preview does not look at these.
- **What is not counted.** Tools hb downloads, the `backlog/` checkout and settings only this computer uses, such as `.codex/` and `.hornbook/local.json`. `hb apply --as` also adds an `integration` entry to a `hornbook.json` that has none.

### What hb adds and never touches

For a new project, commit the following paths.

- `hornbook.json` (yours to edit) and `hornbook.lock.json` (the exact pin of each component).
- `.hornbook/`: `active.json`, `ledger.json`, `bin/`, and `.gitignore`, which keeps `build/`, `releases/`, `local.json` and the run log out of git. The active release's copy in `releases/` is saved in Git all the same: the setup command `hb apply` prints adds it by name. Activation adds one rule to `.gitattributes` to mark that copy as generated. It keeps your other lines. `hb build` leaves that file unchanged.
- `.archon/workflows/hornbook/`: the workflows and `.shared/checks.json`.
- `.claude/skills/hb-core/`, `hb-delivery/`, `hb-ponytail/` and `hb-read-guard/`. Claude loads the read guard as `hb-read-guard@skills-dir` and the optional shell guard as `hb-shell-guard@skills-dir`. The optional reviewer plugin `egm` adds `hb-egm/`, with its own commands and skills, once it is on (`hb component enable egm`, then `hb upgrade`). `hb init` writes it as off in a new project; the workflows use its ten reviewer texts either way, from their own copy.
- `.agents/skills/hb-delivery/`, `hb-testing/` and `ponytail/`.
- With the optional `authoring` component on (`hb component enable authoring`, then `hb upgrade`), `hb-archon/` for people who create or change harness workflows, in both `.claude/skills/` and `.agents/skills/`.

Machine-local, kept out of git through `.git/info/exclude`: `.codex/config.toml` (the block at its top, with the policy and the setting that makes Codex show agents when to use each skill) and `.codex/hooks.json` (the RTK hook and any Codex hooks a plugin component ships, see [Codex hooks from a plugin](customising.md#codex-hooks-from-a-plugin)). On a private workflow route hb also sets one Git setting in the clone's `.git/config`, `remote.origin.pushurl`, unless it is already set, so that a push to `origin` by name goes nowhere ([Pushing to origin on a private route](origin-push.md)).

Reused, not copied: a component whose `reuse` is `user-if-identical` writes no project copy of a skill when your home folder already holds an identical one. The default profile sets `ds` to `"reuse": "none"`, so hb wrote all 12 `ds` skills on both surfaces in the test copy and reused none; the doctor row read `installed=12 skills, 0 surface copies reused from user`. When `HB_HOME` is set, hb reads that folder instead of your home folder.

Never touched: `AGENTS.md`, `CLAUDE.md`, `.claude/settings.json`, your code and your tests. In the test copy, `AGENTS.md`, `CLAUDE.md`, `.claude/settings.json`, `sum.mjs` and `test/sum.test.mjs` were byte-identical to the commit before hb was installed. hb writes nothing in your home folder except its selected user store (see [User store](overview.md#user-store)). A personal skill with another name is not touched.

The ownership record in `.hornbook/ledger.json` distinguishes harness-owned `files`, skills `reused` from the user’s home and `preexisting` project files adopted in place. `hb apply --force` can replace modified owned files but does not replace pre-existing files; [Reading hb doctor](#reading-hb-doctor) explains drift and its remedies. The ledger records those categories, not an inventory of all project files. `hb build` creates a release; `hb install` installs it and `hb activate` makes it active in the project. See [Building a domain harness](customising.md#building-a-domain-harness) for the boundary.

### Checks

`checks` in the project manifest (`hornbook.json` for a fresh project) is the list of commands that every workflow gate runs, each with a name. They can run any command, including smoke or end-to-end tests that start the app; no separate run-the-app feature is needed.

`hb init` detects them from the root of the project only:

- `package.json` scripts `lint`, `typecheck` and `test`: each one present becomes `npm run <name>`.
- `pyproject.toml` gives `test` as `python -m pytest -q`; `Cargo.toml` gives `test` as `cargo test --quiet`; `go.mod` gives `test` as `go test ./...`. Each of these sets `test` only when no test was found in `package.json`.

Detection runs once, at `hb init`. An existing manifest keeps its checks.

To change them, edit `checks` in the project manifest, then run:

```bash
hb build --bump patch
hb apply
```

The checks are part of the release, so a change needs a new version; `hb apply` alone refuses changed content under the same version. `hb build --bump patch` also writes the new version into the project manifest. Afterwards `.archon/workflows/hornbook/.shared/checks.json` equals the `checks` in that manifest.

Monorepo example: a root `package.json` with `"workspaces": ["packages/*"]` and no test script, and two packages, `packages/api` and `packages/web`, each with a `test` script. Detection finds nothing at the root, so set the checks by hand:

```json
"checks": {
  "test:api": "npm test --prefix packages/api",
  "test:web": "npm test --prefix packages/web"
}
```

In the test copy, both commands exited 0. After `hb build --bump patch` and `hb apply`, the installed `checks.json` equalled these entries.

**When a check cannot start.** A check can fail before any real check begins, for a cause that has nothing to do with the change: a full disk, a missing tool, a project rule such as a limit on worktrees. A `hornbook-task` run stops at the first gate where that happens and names the cause, instead of handing the failure to the implementer or a reviewer. hb recognises it when starting the check's process fails (the cause names the error, such as `ENOENT` or `ENOSPC`), and when the shell cannot find or run a command of the check (exit code 126 or 127, or 9009 on Windows) that has not yet exited 0 in this run. A command that passed earlier in the run and is missing now was broken by the change, so that is an ordinary failure and goes to the next review. hb reads no other text of a check's output: a failing suite that prints `no space left on device` is an ordinary failure. For any other cause, a full disk included, let your own check say so: print a line `hb-cannot-start: <reason>` and exit with a failing code, for example from a script that runs before your tests:

```bash
[ "$(git worktree list | wc -l)" -le 8 ] || { echo "hb-cannot-start: more than 8 worktrees exist"; exit 1; }
```

The gate then fails with `GATE FAILED: checks cannot start (<check>): <cause>`, runs no later check, and writes `checks-blocked.json` to the run's artifacts; `hb run` reports the problem `checks cannot start at <step> (check <name>): <cause>`. At `verify`, after a fix and at the final gate the run stops at once: no further review round starts, and the final gate runs no check again for that commit. In the implement step a cause your check declares ends the tries at once; a missing command goes back to the implementer once, because its own change may have caused it (a renamed script, for example), and ends the tries when the same cause comes back. A declared reason is repeated only when it is short plain text (letters, digits, spaces and `_ . , : ( ) ' " / -`, at most 160 characters) that names no secret; otherwise the message points to the check's log. Fix the cause, then continue the run with `hb run --resume <run-id> --as <claimant>`: a run stopped in the implement step, at `verify` or after a fix runs that step's checks again and does not build again. You can also start a new run. This is not a coordinator stop, so the next run needs no recorded decision.

### Python and Go fixture checks

The Hornbook repository includes [Python](../../fixtures/python-checks/) and [Go](../../fixtures/go-checks/) examples of native test commands in a project manifest. The canaries build and install a local release for each fixture, then run pytest or `go test` through its required check gate. The Python canary also changes its assertion in a disposable copy to check that a native failure fails the gate.

Run `npm test -- test/fixtures-build.test.mjs` from the Hornbook checkout. The canaries run offline and report missing tools as skips. See [fixture prerequisites and skip output](../testing.md#python-and-go-fixture-checks).

### Commit and push

```bash
# Run the two commands that hb apply printed under "Setup files to save". Then commit by the names they give, so that
# what you had staged yourself stays staged and stays out. Never stage the whole folder.
git commit -m "Add Hornbook" --pathspec-from-file=<the file the first command names> --pathspec-file-nul
git commit -m "Add the Hornbook release" -- <the release folder the second command names>
# When the second command names a file too, end that commit with --pathspec-from-file=<that file> --pathspec-file-nul.
# Any other file you changed for this setup: git add <file>, then git commit -m "<what changed>" -- <file>
# Review git status and the outgoing commits before choosing the delivery route below.
```

Commit the project manifest (`hornbook.json` for a fresh project) and `hornbook.lock.json` with the generated paths. The `.codex` files and `.hornbook/local.json` stay out of git. Review each file for unrelated edits, including edits within setup files. If HEAD is detached, preserve your work on a named branch before committing. Until the setup is on your remote, `hb start`, `hb doctor`, `hb run` and `hb deliver` name the one step that is missing, the commit or the push ([short answers](short-answers.md#until-the-setup-is-pushed)).

**Deliver to the recorded branch.** If your linked worktree selects a private route that differs from the primary checkout's route, keep setup local. Have the coordinator move the primary checkout to the commit that sets the intended `workflowRemote` and run `hb sync` there.

Read `settings.integration` in `hb task list --json`. Check the [branch choice and permissions](overview.md#where-work-goes-branches-and-releases) before pushing. If the ledger or destination is unclear, keep the setup safe and ask the coordinator to verify it first.

- **Same branch.** If the target is `origin/main`, you are on `main`, and every outgoing commit is reviewed and authorized, run `git push origin main`. Use the selected branch name in place of `main`. For a private route use only the private alias below.
- **Different branch.** Suppose `work` holds the setup, `main` is the remote default and the ledger selects `hb/integration`. Give the coordinator the setup commit IDs. An authorized maintainer can apply just those changes to a clean, current `hb/integration` through the team's review process and push that branch. Leave unrelated commits on `work`. Pushing `work` alone leaves integration unchanged.

Refresh the target ref (`hb task list` after the fetch reuse window, or `git fetch origin` on the default route). In `hb doctor --all` or `hb brief`, verify the [target tip and release](release-target.md) before launching tasks. Check the actual base separately for a task with an override.

### A private workflow remote

A public project can keep its plans and unfinished work off its public repository: the backlog ledger, the task branches and the integration branch live on a second, private Git remote, while the public `origin` stays the repository the world sees. Hornbook reads `origin` and never writes to it on this route; the paragraph "What may reach origin" below says who publishes there and what.

**Before you start.** Every clone that works on the project needs a current hb (one whose releases carry the split-routing marker; older binaries ignore the setting and are not supported) and the private remote under the same alias. Check with the repository owner that each person and agent can reach the private repository, that it is private, and which private branch will receive integrations. Only the owner publishes to public origin by hand after review. Hornbook does not create, migrate or reconfigure hosted repositories, and it does not clean up an old ledger or task branches already on `origin`.

**Fresh setup**, in the project checkout at a known code tip:

```bash
hb init --as <host>:<name>
git remote add hb-private <private repository URL>
# add "workflowRemote": "hb-private" to hornbook.json
# For a new ledger, use the agreed writable branch checked out in the primary checkout.
git push -u hb-private <branch>   # from the known code tip; -u makes the branch track the private remote
hb apply --as <host>:<name>
# Run the two commands listed under "Setup files to save". Then commit by the names they give, so that what you had
# staged yourself stays staged and stays out.
git commit -m "Add Hornbook" --pathspec-from-file=<the file the first command names> --pathspec-file-nul
git commit -m "Add the Hornbook release" -- <the release folder the second command names>
# When the second command names a file too, end that commit with --pathspec-from-file=<that file> --pathspec-file-nul.
# Only from that same branch after review and authorization
git push -u hb-private <branch>
```

- With `workflowRemote` in the manifest, `hb init` prints `private workflow route:` and the role of each remote, by alias only, instead of the warning about a public origin. It never prints a URL, which can carry credentials.
- `hb apply` checks the route before it builds anything: the alias needs one fetch and one push destination for the same repository, distinct from `origin`'s, and the ledger is created only on top of the integration branch already on the private remote. An ambiguous, missing or unreadable route refuses before any ref is written anywhere. It prints `Remotes:` with each remote's role and names the private target. On a matching simple branch it prints `git push hb-private <branch>`.
- Push the setup commit, and every later activation commit, to the private integration branch only.
- `hb apply` also turns off pushes to `origin` by name in this clone, and says so in one line, so a hasty `git push` publishes nothing. [Pushing to origin on a private route](origin-push.md) says what it sets, how the owner publishes and how to undo it.
- In another clone, add the same remote (`git remote add hb-private <URL>`), fetch it (`git fetch hb-private`), check out the integration branch so that it tracks the private remote (`git switch -c <branch> --track hb-private/<branch>`; when the branch is already there, as after an ordinary `git clone`, run `git switch <branch>`, `git branch -u hb-private/<branch>` and `git pull --ff-only`, which brings it to the private commits) and run `hb sync`; it adopts the private ledger and turns off pushes to `origin` there too. If the pull stops because the public branch has a history of its own, rename the local branch (`git branch -m <branch> public-<branch>`) and use the `git switch -c` form. Do not run setup again.
- A clone that never had the private remote, such as a contributor's or a cloud session's, starts as a guest's: see [Working as a guest](#working-as-a-guest-without-the-private-remote).
- A clone that has read the private backlog and then lost the remote, or has it under another name, is no guest's. `hb start` exits 1 there, does not mark the session, and its last line names the remote by its alias and the commands that bring it back: `git remote add hb-private <URL>`, then `hb sync`, then `hb start` again. `hb start` also fails where the private remote is there but wrong or unreadable. `--no-fetch` does not help with a missing remote or when there is no backlog yet, so `hb start` offers it only for other failures, such as being offline.

**Upgrades.** Review what `hb upgrade` stages and commit only the setup. [Deliver it](#commit-and-push) to the recorded private integration branch, even if you saved it elsewhere. For a landed pin change use the [locked private activation](updating.md#a-release-task-in-a-consumer-project). Before a release is activated, and before the task script or a retained host runs, hb checks that it carries the split-routing marker; a release or host built before it is refused with `lacks the split-routing marker`, because it could write to `origin`. Build or select a release from a current builder instead.

**What runs on this route.** Setup, `hb task`, `hb run`, `hb deliver`, `hb lane`, `hb sync`, `hb upgrade`, `hb doctor`, `hb brief` and `hb ui` read and write the private remote, and `hb clean` removes the folders of finished landings and nothing else. `hb doctor --all` prints a `remotes` line with each remote's role, reads the private ledger, its claims and task branches, and checks the [release on the private integration branch](release-target.md) after the usual private fetch. A push to a private work branch can leave integration on the previous release. `hb brief` and the `hb ui` page read the private ledger too. Run them from the checkout root: a project below it is refused on this route. The commands that cannot tell the two remotes apart refuse with `is unavailable on the private workflow route` and the reason: `hb uninstall --all` (it deletes Hornbook refs on `origin`), `hb clean` with `--archive`, `--records` or `--completed-worktrees-only`, `hb promote` (it plans a pull request between `origin` branches), `hb release` (it pushes to `origin`), `hb bench`, `hb probe` and `hb task direct`. `hb pump` runs here for a limited number of cycles, held to the one private repository it was started on, and `hb pump --land` and `hb pump --continuous` are refused: you land by hand ([The pump on a private workflow remote](pump-private-route.md)). Remove finished run branches on the private remote by hand. After a landing on this route hb removes the run's folder once the private remote proves the landing; its local `hb/hornbook-integrate-<launch>` branch stays, and the line names the `git branch -D` command. A folder that lacks a proof stays with the reason, and `hb clean --yes` takes it later, when the proof is there ([Runs](runs.md#clean-private-route)).

**What may reach origin.** hb never writes to `origin` on this route, and no agent pushes there. Only the owner publishes there, by hand, after reviewing all of the history that would become public, with `git push "$(git remote get-url origin)" <commit>:refs/heads/<branch>`, since a push to `origin` by name is [off](origin-push.md). What the owner may publish is the private integration branch, and its history includes the Hornbook setup and activation commits. `hb task landed` records such a publication when its commit contains the task's accepted integration commit, and, with `--same-tree`, a release commit with none of that history whose files are exactly those of an accepted private commit, so the owner may keep the review history private by publishing one such commit per release. `hb/backlog`, `hb/task/*` and run branches never go to `origin`. hb offers no way to publish the code without the setup and activation commits, and a release commit that leaves them out has another tree, so an owner who wants the setup files kept private publishes nothing from this route, or publishes another history, whose landing `hb task landed` refuses.

**Publishing and landing.** After the owner publishes, a coordinator or PO records where an accepted task landed with `hb task landed <id> --on <public branch> --commit <commit> --channel "<the owner's words>" --as <you>`: hb fetches the public branch, and the named commit must be on it and contain the task's accepted private integration commit. For a release commit, squashed or otherwise without that history, add `--same-tree`: its whole tree must then equal that of the accepted integration commit or of a later private integration commit that contains it, such as the private head a batch release was made from. The receipt goes to the private ledger and names its test (`contains` or `same-tree`) and the private commit compared; a repeat writes nothing. See [Landing on a private workflow remote](landing.md#landing-on-a-private-workflow-remote).

**Recovery.** A refusal names the remote and the cause and leaves both remotes as they were. Fix the remote (`git remote get-url --all hb-private`, `git remote get-url --push --all hb-private`; keep credentials out of shared logs) and run the command again. To go back to the default route, remove `workflowRemote` from the manifest in a clone whose `origin` may hold Hornbook refs and run `hb sync`, which makes a push to `origin` by name [work again](origin-push.md); moving a live ledger between remotes needs a separate migration. A pump that stopped because the route changed names the affected tasks; put the remote back and start the same pump again, as [its page](pump-private-route.md) says. The remote and worktree requirements are in [Private workflow remote](tasks.md#private-workflow-remote).

#### Working as a guest without the private remote

Whoever copies only the public repository can work on the project, but cannot reach its backlog. `hb start --as <host>:<name>` says so, exits 0 and marks the session, so the other commands stop asking for it. The guest has no role and claims, approves and records nothing. `hb start --json` gives the same with `"backlog": { "reachable": false, "remote": "hb-private" }`.

- **What works.** `hb guide`, `hb changes`, `hb doctor`, and the project's own files, tools and tests.
- **What does not.** `hb task` and everything else that needs the backlog refuses with `workflowRemote routing refused`. Workflows do not run in this clone either, not even after `hb tools`, so spare yourself that large download.
- **The task.** Ask for its text. Somebody with access prints it with `hb task show <id>` and decides whether you may have it.
- **The work.** Commit on a branch of your own and run the project's own checks. Then hand back the commits, as patch files (`git format-patch origin/main`, with the project's branch for `main`) or as a branch, together with the checks you ran and their results.
- **What to leave alone.** Never change `workflowRemote` or create a backlog to get past a refusal: that could put the private backlog on the public remote. Push or publish only what the person asked you to.

If you do have access, run `git remote add hb-private <URL>`, then `hb sync`, then `hb start` again. A new clone cannot tell the two cases apart, so you see the same screen until then.

**Bringing a guest's work in.** This is for somebody with access, in a clone that has the private remote. `APP-1` stands for the task.

1. Before you hand anything out, read the output of `hb task show APP-1` and decide which of it may leave the private backlog.
2. Claim the task: `hb task claim APP-1 --as <you>`. Do not start the `hb deliver` it names yet.
3. Put the guest's commits on the task's branch one by one. Do not merge the guest's branch, because the public history may be a different one.

   ```bash
   git fetch hb-private
   git switch -c hb/task/APP-1 --track hb-private/hb/task/APP-1
   git am <folder of the patches>/*.patch   # for a branch: git cherry-pick origin/main..<guest's branch>
   ```

4. If `hornbook.json` lists `integration.commitEmails`, make the commits again under a listed address, since a landing stops on any other ([Landing privacy](landing-privacy.md)). The guest is then no longer named as their author.

   ```bash
   git config user.email "<a listed address>"
   git rebase --exec "git commit --amend --no-edit --reset-author" hb-private/hb/task/APP-1
   ```

5. Read the commits, then push them to the private remote only: `git push hb-private hb/task/APP-1`.
6. Switch back to the integration branch (`git switch <branch>`) and let the workflow check and review them: `hb run hornbook-task --task APP-1 --as <you>`. From there the task goes on like any other.

### Reading hb doctor

The rows below stand in `hb doctor --all`; plain `hb doctor` prints the verdict, the warnings and the steps ([short answers](short-answers.md)).

The `origin:` line says whether origin is the local remote `hb init --local-remote` made for this checkout path; [Local remotes](local-remote.md#where-the-local-remote-lives) explains each status and how to re-adopt a moved checkout's bare. On a private workflow route the line says instead whether a push to `origin` is off in this clone, and what to do when it is not ([Pushing to origin on a private route](origin-push.md)).

The `step boundary` row reports whether the installed release, Linux host and dedicated Codex sign-in or Claude key can run a protected code recheck. A maintainer selects it explicitly on a fresh recheck. Ordinary launches and console starts use their usual provider access. [Protected code rechecks](runs.md#protected-code-rechecks)

On a profiled release `hb doctor --all` also prints a `Provider profiles (release <id>): <ids>` line, the first id being the default, then one line per account route with `ready`, `unavailable` or `unknown` and its recorded quota reset or `reset unknown`; when the release or its roster fails verification it prints `Provider profiles: unavailable (<reason>)` and runs no probe. The checks are bounded local reads that never sign in or start a run. A release without profiles prints neither. Readiness and [workflow coverage](#workflow-coverage) answer different questions. A route can be unavailable while its profile remains the default.

A `warnings since the last check` line comes before the `warn` lines, and each warning that was absent from the last warning record saved by `hb doctor` is marked `(new)`; [new warnings in hb doctor](doctor-new-warnings.md) explains them.

`hb doctor --all` also prints a `run records` line and one `archon.db` line per engine home, with the disk the project's run records use; [run records](run-records.md) explains them.

Run `hb doctor --all` after the push. The header lines in the test copy:

```
active  copy-a-0.1.0  previous none
spend today $0.00 charged, $0.00 estimate of $1000.00, 0 of 4000000000 tokens, 0 runs
backlog ledger dd08ad41975735a6840de8a9885692c40fe36a16 stages {} parents 0 claims 0
```

`active` names the release in use and the one before it. `spend today` shows today's charged USD and list-price estimate against the `dayUsd` limit in `hornbook.json`, and the token count against `dayTokens`. `backlog` names the ledger `hb apply` created, with a prefix derived from the project name; `hb task init` then prints `ledger <id>; checkout current`, and `hb task init --prefix <P>` first sets the prefix to P while the ledger holds no task. After the spend line come one `probe <service> <time> <version> <result>` line per service, or `probe <service> never`, from the local `.hornbook/probe-history.jsonl`, and a `probe due:` line when no successful DeepSeek observation is recorded or the last one is over 7 days old. A nonempty model mapping that excludes DeepSeek suppresses its line and reminder; with no mapping they remain, and Archon and Jev remain visible in either case. Doctor never calls a service and spends nothing. [Behaviour probes](updating.md#behaviour-probes) describes the command.

With the pinned Archon 0.21.2, `hb doctor` lists a personal step if it detects Claude Code older than 2.1.334. It shows both versions and leaves the update to you: run `claude update`. Archon 0.21 refuses to start a Claude step on Claude Code older than 2.1.327. Doctor checks the shell override first, then absolute paths in the engine home's `.env` and `config.yaml` block settings. It skips the version probe when only the checkout selects the executable. An older CLI can fail when a step tries to resume a missing session.

### Workflow coverage

Start with `coverage` in `hb doctor --json` or the workflow coverage lines in `hb doctor --all`. A fresh run uses the first selectable profile. Doctor checks the active release, roster and rendered variants and lists the provider and guidance for each AI step, including each round. If verification fails, coverage is unavailable. Releases without runtime selection use the installed workflows.

Under `evidence`, a past run keeps its recorded profile. After archival, the journal can still identify the profile even when the step records are gone. Doctor can verify a build with a task-specific effort setting by matching the exact workflow the launcher would produce. Only matching verified workflow and step records establish supplied guidance. A missing or conflicting record leaves guidance unknown. For example, `Ponytail inlined` means the prompt contains the rules, and `Ponytail inherited` means the step resumes a session carrying them. An `EGM reference` directs a reviewer to checklist files. Whether the reviewer opened them or followed the guidance remains unknown.

The `rtk` object separates the enabled workflow pin and its installation from Codex project hook approval and version. Doctor identifies that version only when a matching hook receipt points to an installed version in the tool store. Approval alone leaves use unmeasured. Look under the recorded step for explicit wrapper calls and Claude rewrites.

Each component has one row, with the columns `id version enabled installed auth active exercised`.

```
archon      0.21.2               enabled=true installed=true auth=codex true, claude true active=n/a exercised=false
```

- `id`: the component name.
- `version`: its pinned version.
- `enabled`: whether the release turns it on. `shell-guard` reads `enabled=false` in the test copy.
- `installed`: whether the pinned copy is present; `n/a` where nothing is installed.
- `auth`: the sign-in state that doctor reads from Codex and Claude; `n/a` where no sign-in applies.
- `active`: what the active release does with it, such as `claude: not loaded` until the trust dialog is accepted. The `workflows` row checks the [release a new task would use](release-target.md) on the ledger's integration branch. It reports a verified activation, a difference or what to check when the evidence is incomplete.
- `exercised` shows a recorded Skill call for a matching plugin or skill component, such as `Skill: ponytail`, or `unknown`. A passing build alone gives no credit to Ponytail, EGM or ds. A call leaves compliance unknown.

The `active` column of the `policy` row also says what the Codex project holds: `codex: config block` when hb applied its block to `.codex/config.toml` and Codex trusts the project, `codex: block skipped (<skip text>)` when hb left the block out (a tracked `.codex/config.toml`, or one that already sets `developer_instructions`; trusted or not), `codex: no config block recorded`, `codex: project not trusted` and `codex: project trust unknown (the Codex config file cannot be read)`, which says that `~/.codex/config.toml` exists but doctor cannot read it, so whether Codex trusts the project is not known; doctor then raises no `codex-trust` step. The `codex:` part appears only when doctor counts Codex as a provider of the release: a mapped step uses it, or the release's `providers` list names it and it is not the default `provider`; with no model mapping, `providers` names it or, with no `providers` list, it is the default `provider`. When Codex does not count, doctor also shows none of the Codex steps `codex-cli`, `codex-login`, `codex-rtk-hook` and `codex-trust`.

Below the component rows, `rules by context` says for each rule and each kind of session whether the rule acts there. The five rules are the policy text, the read guard, Ponytail guidance, the shell guard and RTK rewriting; the four contexts are an interactive Claude session, an interactive Codex session, a Claude workflow step and a Codex workflow step. Each cell has one of five states and a one-line reason:

- `enforced`: a hook or refusal acts, such as the read guard's hook or an RTK rewrite.
- `advisory`: text a model may ignore, such as the policy or Ponytail's guidance.
- `absent`: nothing carries the rule there, and the reason says why: a plugin that is not loaded, disabled or errored (`disabled`, `error: ...`), a skipped config block, a guard that is a Claude Code plugin where the session or step is Codex's, or no AI node of that provider in the workflows shown in coverage.
- `partial` (step cells only): some AI nodes of that provider carry the rule; the printed line ends with `without` and the others as `<workflow>.<node>`.
- `unmeasured`: doctor could not read what the cell needs, such as an unreadable plugin list or Claude settings, an unusable Claude config folder, a Codex hook whose trust state cannot be read, a Codex config file that exists but cannot be read (the Codex-session policy cell, when the project records a config block), no installed workflow file (every Claude-step cell, and the Codex-step policy and RTK cells; the Codex-step read-guard and shell-guard cells are `absent` then, because their reasons do not depend on the files), or, for the Codex-step policy cell, no Archon pin or a pinned version whose Codex provider nobody read (0.13.2, 0.14.0, 0.17.1, 0.17.2, 0.18.0, 0.19.0, 0.20.2 and 0.21.2 were, docs/evidence.md), when a Codex step exists (`absent` when none does; see the sentence on `systemPrompt` below).

Session cells come from the plugin list of the Claude config folder in use (a plugin counts as loaded when it is listed, enabled and free of errors) and from the project's Codex settings. Step cells come from the workflow coverage source, read per AI node: its provider, its `plugins:`, `systemPrompt:` and `context: { resume: <node> }` lines and its text. A node has the policy when it has a `systemPrompt:` line or its prompt (outside any `systemPrompt:`) names `.shared/policy.md` or holds the node core, which the implement and fix steps of `hornbook-task` carry as text (found by the core's closing line, which names the file `policy.md` in the `.shared` folder; a base policy without the `## Further rules` line has no closing line, so doctor does not count its steps and its build warns); a loop node's own `systemPrompt:` does not count, because Archon ignores it there. A YAML comment line of a node (`#` first on the line, outside a block scalar's content) is not read for the policy, so a comment that names the file does not give the node the policy; a `#` line inside the content of a `key: |` or `key: >` block scalar is prompt text and counts. A node has Ponytail's rules only when its own prompt (outside `systemPrompt:`) holds the rules heading `# Ponytail` that the build inlines, so a prompt that merely mentions Ponytail does not; a node that resumes a node with the policy or the rules, through the chain, has them too. A node has a plugin guard only when an entry of its own `plugins:` list (inline or block form, comments ignored) is exactly the Claude ID recorded by the active release, such as `hb-read-guard@skills-dir`, and Archon ignores `plugins:` on a loop node. Doctor reads no new `claude` or `codex` output for the block and checks no hook records in step transcripts, so Ponytail's hooks are not checked in steps. The RTK step cells (Claude and Codex) follow the policy cell: `absent` when the release pins no enabled RTK or the pinned file is not installed (`hb tools`), otherwise the state of the policy row's cell for the same provider. A rewrite in a past run does not promote a fresh step to `enforced`. Their reason names `hb-rtk` on the step PATH: hb puts the pinned RTK there under that name, and the policy asks the step to use it. A bare `rtk` in a step is the one the step's shell finds first, not necessarily the pinned one. `hb doctor --json` carries the block as `contexts`.

Drift lines: `drift none` (only with `--all`; plain `hb doctor` prints no `drift` line) when nothing differs from the release. Drift ignores line endings, because Git's own checkout conversion (`core.autocrlf`) must not count as an edit, so a harness file that differs from the release's copy only in line endings is never a drift line. `hb doctor` names such files in one warning instead (their count and the first path), which does not change its exit status, and the next `hb apply` rewrites them with the release's bytes. Each drift line below makes `hb doctor` exit 1:

- `drift modified: <path>`: an owned file was edited. Restore it, or run `hb apply --force`, which replaces it with the release's copy (without `--force`, `hb apply` refuses and names the files). `hb apply` also refuses, before it writes anything, when its actor is empty (`HB_ACTOR` set to nothing), and when it would create the backlog ledger and no actor is given (no `--as`, no `HB_ACTOR`): give `--as <host>:<name>`, an agent its own name and a person at a terminal `human:<their name>`. So the ledger's first commit never falls back to the machine's user. A project whose ledger exists needs no actor. With `--force` it prints each edited file it replaced or removed and keeps your versions under `.hornbook/replaced/<time>/` (machine-local, ignored); a file the project had before the harness is never replaced, and doctor names the other route for it.
- `drift unowned: <path>`: a file hb did not write sits in a folder it owns. Remove it or move it aside.
- `drift missing: <path>`: an owned file was deleted. Restore it.
- `drift reused skill changed: <key>` and `drift interrupted activation: <target>` come from the code and did not occur in the test copies. The first means a reused home copy changed since the release was built; the second means an activation did not finish: in a source checkout, `hb doctor` names the checkout's own `node bin/hb.mjs upgrade --locked --bump patch` when the interrupted activation was of a newer release whose version records were put back, and `hb activate <target>` for every other interrupted activation or rollback.

The three drift lines that did occur were each shown by an edit, an extra file or a deletion, and `drift none` returned after the restore.

Warn lines a new project can meet:

- `warn  set checks in hornbook.json`: `checks` is empty. The code's line covers a release with an undeclared empty map; a new project does not reach it because `hb apply` refuses an empty map first, and a release that declares `"checks": "none"` ships an empty map but prints no such warning ([Checks judged outside the harness](checks.md#checks-judged-outside-the-harness)). See [No tests](#no-tests).
- `warn  project instruction file not committed: AGENTS.md exist only in this checkout; ...`: the project's own `AGENTS.md` or `CLAUDE.md` exists but is not committed, so workflow worktrees and other machines do not see it; doctor's `next:` line names the `git add` that stages it. A project without these files gets no warning.
- `warn  hb-* plugins are not loading: accept the Claude Code workspace trust dialog in this folder`: open the project in Claude Code and accept its trust dialog.
- `warn  .codex/config.toml is tracked; policy not added`, `warn  .codex/config.toml already has a features table; omit_skill_descriptions = false not added` and `warn  .codex/hooks.json is invalid JSON or has invalid shape; hook not added`: the entries `hb sync` prints in its `skipped` array (and `hb apply --json` under `local.skipped`), repeated by doctor. The code's `RTK tool not installed; Codex hook not added (run hb tools)` line covers a release without the RTK tool; a normal apply installs RTK before it writes the hook. See [Projects with files of their own](#projects-with-files-of-their-own).
- `warn  .codex/config.toml has a features table next to hb's omit_skill_descriptions line, and Codex does not start on both; run hb sync to repair it`: a `[features]` table was added after hb wrote its line. Doctor may also say that Codex is not signed in, because Codex cannot read the file. `hb sync` takes hb's line out and leaves the table as it is.
- `warn  Archon project <folder> is in a temporary folder: remove it in the Archon Web UI; agents: find the probe or scratch run that registered it and give it its own ARCHON_HOME`: the code's line covers a project registered in a temporary folder; it appears only after a run has registered the project, so no doctor run taken before the first task printed it. Copy A2's doctor, run after its walkthrough, printed it for its scratch project; every scratch run set its own `ARCHON_HOME`, which kept the registration in the scratch home.

### What your project protects and never does

Agents judge danger better when the project says what could really go wrong. Write two short lists into your `AGENTS.md` or `CLAUDE.md`, at most about ten lines together, and commit the file. Your product owner agent asks you for them once; reviewers weigh findings about security, privacy and protection against them. What you name as no worry then blocks nothing, but lost data, a leaked secret and a broken build always do. Without the lists nothing changes. Copy the example nearer to your work and change it.

For code, such as a small web shop:

```markdown
## What we protect
- Customers' names, addresses and orders, from strangers on the internet.
- No worry: our own staff, who may see every order.
## What we never do
- Store a card number.
- Send a customer an e-mail that no person approved.
```

For other work, such as a research report:

```markdown
## What we protect
- The names of the people we interviewed, from every reader.
- No worry: someone copying our text, which is public anyway.
## What we never do
- Print a figure without its source.
- Change a quotation.
```

### Your first task

Follow [A task from idea to done](tasks.md#a-task-from-idea-to-done). The commands of that test copy, in the order it ran them:

```bash
hb task init --prefix APP --as claude:me
hb task new "Add a shout function" --as claude:me
hb task save APP-1 --as claude:me
hb run hornbook-groom --task APP-1 --as claude:me
```

Today hb names one command in place of the last line, `hb deliver APP-1 --as claude:me`. It refines the task, waits for the result and records it, and later calls build, review and land the task.

`hb apply` already created the ledger with a prefix derived from the project name (`CA` for copy A). While the ledger holds no task, `hb task init --prefix APP` sets the prefix to `APP` and prints `ledger <id>; checkout current` and a line `integration branch recorded: <branch>` (`hb apply` prints `Integration branch recorded: <branch>` when it creates the ledger; both carry `integration` in `--json`), so `hb task new` prints `created APP-1`; `hb apply` passes its derived prefix as `init --initial-prefix`, which applies only when the ledger is created, so a later apply keeps `APP`. Once the ledger holds a task the prefix stays: `hb task init --prefix <other>` changes nothing, exits 0 and says on stderr which prefix it kept. Use the ID `hb task new` prints.

After the grooming run:

1. **Adjudicate.** If `hb task findings APP-1` lists open material findings, the coordinator decides each one and records it, as [Weighing findings](findings.md#weighing-findings) describes.
2. **Ready.** The PO approves: `hb task ready APP-1 --channel "<your words>" --as human:you`. Then run `hb task status APP-1`: a ready command that exits 0 does not by itself prove the task is READY.
3. **Claim and implement.** `hb task claim APP-1 --as codex:worker-1`, then `hb run hornbook-task --task APP-1 --as codex:worker-1`. A passed run delivers the branch `hb/task/APP-1`. On a release compiled from a `providerProfiles` policy, add `--profile <id>` to choose the account and model for this run, or omit it for the first allowed profile, and `hb run hornbook-task --preflight` reports the same choice before anything starts; see [provider profiles](models.md#provider-profiles). A team that sets `failover: true` in that policy continues a build that stopped on its account's usage limit on the next allowed account, as a fresh run under the same claim ([how](runs.md#continuing-a-quota-stopped-run-on-another-account)); otherwise a stopped run keeps its ordinary recovery.
4. **Verify.** The coordinator integrates `hb/task/APP-1` into the task's `integration` branch, runs every command in `checks` on the integrated revision, and records the verify receipt with `hb task record APP-1 verify --file <file> --as claude:me`. The file holds `integrated`, `integration`, `range`, `reviewedHead` and `checks`; hb-delivery stage 9 has the rules.
5. **Accept.** The owner decides: `hb task accept APP-1 --channel "<your words>" --as human:you`, then `hb task status APP-1`.

At the time of this check, the grooming run and the single `hornbook-task` run passed in both copies: copy A's fixture project and the real-project copy each went from `hb task init` to `hb task accept`, and `hb task status CA-1` showed every gate `ok` through `DONE`. The groom opened material findings in both copies; the coordinator adjudicated each before the PO approved, as step 1 says. The coordinator then merged `hb/task/CA-1` into `main`, ran `npm test` on the merge commit (3 tests in copy A, 5 in the real-project copy), recorded the verify receipt, and the owner accepted. [Checked on](#checked-on) names the runs, tokens and costs.

### Projects with files of their own

**Its own `AGENTS.md` or `CLAUDE.md`.** hb never writes or edits them. Commit them, so that worktrees and other machines see them; when they exist but are not committed, doctor prints the warn line above. A project without them is valid and gets no warning. If you keep both, have `CLAUDE.md` import `AGENTS.md`, as the test copy does with `@AGENTS.md`.

When the committed `AGENTS.md` is missing or does not name hb (`hb brief`, `hb start`, `hb guide`, `hb task` or the `hb-guide` skill), or a committed `CLAUDE.md` neither names hb nor imports `@AGENTS.md`, `hb doctor --all` prints one optional `info` line, with no warning and no `next:` line, and `hb brief` says the same in its `rules` part (`--json` of both: `pointerMissing`, in the brief `rules.pointerMissing`, each file that lacks it as `{ file, committed }`). Every host hb supports finds hb through its skills, plugin, session hook or policy, so the lines are needed only by an agent on a host that reads nothing but that file; a project that uses such a host prints them with `hb doctor --pointer` and adds them itself, at the end of `AGENTS.md`. Every agent reads the block, so its first line tells an agent started for one assignment (a workflow step, a subagent, a reviewer) that nothing in the next three lines is for it, which is why it goes at the end, below the project's own rules; the next sends a session a person works with to `hb brief --as <host>:<name>`; the third names the `hb-guide` skill; the last, `Coordinator: <actor name>`, the project fills in. The block holds no duty or rule: those stay in the skills, and the role comes from a person or the ledger. hb writes nothing there.

`hb brief --as <host>:<name>` (or `HB_ACTOR`) adds a `you` part first: the roles the ledger gives that actor (coordinator, product owner, owner, or implementer, from the role fields of open tasks, accepted handovers, its claims and ledger-wide delegations), worded "you are the coordinator of this project" or "you hold no role here", its next step and the skill to load. An agent that took over the building role reads that it is the implementer of those tasks by handover, also while none of them is ready to claim. An agent that no role field, handover, claim, delegation or role default names by its own id reads instead that its role is not settled, who coordinates, decides scope and accepts today, and the question to ask the person ("Which role should I take here: ...?"), skipped when the person or the instruction file already named the role; `hb start --as <host>:<name>` prints the command for each answer. The ledger has no reviewer role, so a reviewer learns it from the person who asks. Without a name it lists the names the backlog gives each role and says a bounded step needs no brief.

`hb doctor` and `hb apply` list as manual steps only what doctor cannot check from the machine, each marked `cannot be checked from here: a person confirms once`; a sign-in, a trust prompt or the instruction files appear as next steps or warnings only while they are unmet, so a healthy project lists none.

**A `backlog/` folder or a Backlog.md board.** When the release has the backlog component and `backlog/` is a non-empty folder that is not the ledger checkout, `hb apply` refuses before it writes anything: it exits 1 with one line,

```
hb: <project>/backlog exists and is not the ledger checkout; move it aside (mv backlog <scratch>/backlog-aside), run hb apply again, then hb task migrate to bring its tasks over
```

so there is no release, no `.hornbook/` state and no `hb/backlog` ledger on origin, and the folder is as it was. An empty `backlog/`, an existing ledger checkout, and a project without the backlog component (or with it disabled) apply as before. `hb task init` refuses the same folder with `task: <project>/backlog exists and is not the ledger checkout` and exit 1, and writes nothing either: it checks the folder before it fetches, writes the ledger or creates the checkout.

A failed run under a release before this fix activated the release first and had already created the `hb/backlog` ledger on origin: `git ls-remote origin` listed it. Such a release can leave that ledger behind when it refuses; this release writes nothing. Move the folder out of the project, then apply (or initialise) again:

```bash
mv backlog <scratch>/backlog-aside
hb task init --prefix APP --as claude:me
```

The second run printed `ledger bd7f29aa191e; checkout current`. Git then shows the old tracked board file as deleted; the new `backlog/` checkout is excluded from git. Commit or discard the deletion yourself.

`hb task migrate` moves a board you have written as Markdown into the ledger. It reads one file whose tasks have `## APP-<n>: <title>` headings, takes `--stage APP-<n>=<STATUS>` for each task, and needs an empty ledger, so run it after `hb task init`. Each old body becomes a note marked `Legacy history, unverified by receipts`. It does not read the Backlog.md config or the board's folder, does not turn old statuses into receipts, and verifies and claims nothing: in the test copy the migrated READY task showed `ok READY (legacy, unverified)` and `todo IMPLEMENTING: no active claim`. hb has no import for a Backlog.md board, so convert the board to that heading format first.

**Its own Claude or Codex hook files.** Plain `hb apply` prints each skipped entry under `Skipped machine-local entries:`, with the same text `hb sync` prints, and one line below it naming the action to take; a skip is a warning, so `hb apply` still succeeds. With a tracked `.codex/config.toml` it prints:

```
Skipped machine-local entries:
  .codex/config.toml is tracked; policy not added
    Untrack .codex/config.toml and run hb sync, or add the hb policy to it yourself and set omit_skill_descriptions = false under [features] so that Codex shows agents when to use each skill.
```

`hb apply --json` carries the entries under `local.skipped`, and `hb sync` prints them in its `skipped` array; `hb doctor` repeats them as warn lines. In the test copy, with a tracked `.codex/config.toml` and an invalid `.codex/hooks.json`, `hb sync` printed:

```json
"skipped": [
  ".codex/hooks.json is invalid JSON or has invalid shape; hook not added",
  ".codex/config.toml is tracked; policy not added"
]
```

- A tracked `.codex/config.toml` is left as it is: hb adds the Codex policy block only to an untracked file. The project's Codex sessions then do not get the hb policy, nor the setting in the next point. If the file already sets `developer_instructions`, the skipped entry is `.codex/config.toml already sets developer_instructions; policy not added` (from the code) and nothing changes. If the file begins with a byte order mark, the invisible mark some Windows programs write, hb keeps it as the first character, because Codex does not start when anything stands before it; `hb sync` also repairs a file in which an earlier hb wrote its lines above the mark.
- Codex (checked on 0.177.3 and 0.179.0) lists skills by name only unless its feature `omit_skill_descriptions` is `false`. hb's block sets that, so agents see when to use each skill.
  - **What it costs.** The list then holds the description of every skill Codex knows, your own ones too, in every session and every subagent: about 80 tokens for each skill, measured as 3,650 to 4,050 tokens in the recorded app sessions of one computer.
  - **How to turn it off.** Change `false` to `true` in hb's line; hb keeps that choice. In a `[features]` table of your own, set `omit_skill_descriptions = true`.
  - **With a `[features]` table of your own.** hb's line counts as a features table, and Codex does not start on two. hb therefore adds only the policy, and the skipped entry is `.codex/config.toml already has a features table; omit_skill_descriptions = false not added`. Add that line to your table, or `omit_skill_descriptions = true` to keep the names only; the entry then clears by itself.
  - **When you add such a table later.** Codex then refuses to start with `duplicate key`, `codex login status` fails too, and `hb doctor` prints `.codex/config.toml has a features table next to hb's omit_skill_descriptions line, and Codex does not start on both; run hb sync to repair it`. While hb's line says `false`, `hb sync` takes it out and leaves your table as it is. A line you turned to `true` is yours and hb does not touch it: move `omit_skill_descriptions = true` into the table and delete the line.
  - **Older Codex.** Codex 0.165.0 and older says at its start that it ignores the setting. That is harmless.
- An invalid `.codex/hooks.json` is left as it is, and the skipped entry says so; no RTK hook is added. Repair the file, then run `hb sync`: the RTK hook is added. In the test copy, the repaired `{"hooks": {}}` gained a Bash hook that runs RTK, and the next `hb sync` printed only the tracked-config entry.
- A tracked `.codex/hooks.json` gives the skipped entry `.codex/hooks.json is tracked; machine-local RTK hook not added` (from the code).

Your `.claude/settings.json` is yours; hb does not touch it.

**Several test commands in a monorepo.** Detection reads only the root `package.json`, so the checks for each package are set by hand, as in [Checks](#checks).

#### Legacy refusal transcripts

<a id="no-tests"></a>

**No tests.** In the test copy, `hb init` detected no checks and `hb apply` exited 1 with `hb: no checks were found at the project root, and finished work cannot land without a check: add a check to "checks" in harness.json (for texts a link check is enough; guide: A link check for texts), for example "checks": { "test": "<command>" }, then run hb apply again. Only a project that is judged elsewhere writes "checks": "none" (guide: Checks judged outside the harness)` (when `package.json` has a `workspaces` field the message says that hb does not detect the checks of workspace packages, so you write the root command yourself). No release was activated, so `hb doctor --all` printed `active  none  previous none` and `spend unavailable: no active harness in this project`; the `warn  set checks in harness.json` line and the `GATE FAILED: set checks in harness.json` failure of each `checks` gate of `hornbook-task` (the implement loop, `verify` and `final-gate`) remain in the code for a release with an undeclared empty `checks`, which a new project cannot activate; only the exact string `"checks": "none"` declares that the checks are judged outside the harness ([Checks judged outside the harness](checks.md#checks-judged-outside-the-harness)). `hornbook-groom` runs no project checks and is not stopped by empty `checks`. Add one check: for code the command that runs your tests, for example `"test": "npm test"`, and for texts [a link check](checks.md#a-link-check-for-texts), not a test suite. Then run `hb apply`; in the test copy that activated `copy-d-0.1.0`.

**A file of yours with a harness name.** If a path hb would write already holds other content, activation is refused. In the test copy, with a committed `.agents/skills/hb-testing/SKILL.md` of the user's own, `hb apply` exited 1 and printed:

```
hb: activation refused, nothing written:
  collision: .agents/skills/hb-testing/SKILL.md exists and is not owned by the harness; component delivery supplies the workflow skill hb-testing. To use the files your project already has, make their folder its source: hb component set delivery kind '"skills"'; hb component set delivery source '{"type":"local","path":".agents/skills"}'; hb component set delivery include '["hb-testing"]'; then hb build --bump patch and hb apply (or hb upgrade). Component delivery is a plugin, so this replaces its Claude plugin hb-delivery; if its hooks or agents are used, add the original plugin as a separate component with codexSkills '[]'.
```

`hb apply --force` printed the same refusal: `--force` does not override a collision. The message covers activation only. Before it, `hb apply` may already have written `harness.json` (only if this run created it), `harness.lock.json`, `.harness/.gitignore`, the `.harness/build/` and `.harness/releases/` entries, and the then-used `.dev-harness` store under `HB_HOME` (or the OS home). Apart from those, the test copy's project did not change.

The fix is to rename your own folder aside, then run `hb apply` again. Rename the whole folder, because hb checks the whole folder it owns: `mv .agents/skills/hb-testing .agents/skills/hb-testing-local`, then `hb apply`. In the test copy the apply printed `Replaced never-activated copy-f-0.1.0.` and `Activated copy-f-0.1.0.`

### Checked on

- Builder: dev-harness 0.8.0, revision `6ffe7d5f21470b5405265e8caa98c686177c2465`, from `hb version`.
- Releases: `copy-a-0.1.0` in copy A; `copy-a2-0.1.0` in the real-project copy; and `copy-b-0.1.0`, `copy-c-0.1.1`, `copy-d-0.1.1`, `copy-e-0.1.0`, `copy-f-0.1.0` and `repo-g-0.1.0` in the other copies and repository G. Copy C and copy D built `0.1.0` before their recorded `0.1.1`.
- Lock fingerprint (`lockFingerprint` in `.harness/active.json`): `0e45aaaf9875560e2d957bc430b879ae0f22932d7d4d3c644c2574dde38d7327`, the same in every copy and repository G.
- Date: 2026-11-11. Node v24.22.2, Linux x64 (WSL2), on the checking machine.
- Run live: every command in the sections above, in copies A, A2 and B to F and repository G; and the first task from `hb task init` to `hb task accept` in copy A and the real-project copy, with one `hornbook-groom` and one `hornbook-task` run in each. Copy A: 7,163,299 tokens and $8.57 for the groom, 729,554 tokens and $1.06 for the task. Copy A2: 4,251,990 tokens and $6.48 for the groom, 684,880 tokens and $1.01 for the task. `hb task status CA-1` showed every gate `ok` through `DONE` in both copies, and copy A then ran `hb uninstall`.
- The real-project copy was a small Node project with its own tests, a committed `AGENTS.md` and `CLAUDE.md` and a `.claude/settings.json`; it ran the same sections and the same first-task walkthrough, with `hb doctor` after the walkthrough rather than before it. Its lock fingerprint is the same as above.
