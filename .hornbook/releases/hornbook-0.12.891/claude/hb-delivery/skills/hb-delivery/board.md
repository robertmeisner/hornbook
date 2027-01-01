# Viewing the backlog on a scratch board

Backlog.md 2.1.1 renders the same Markdown task files as a Kanban board in a browser. Serve it from a disposable copy of the ledger's `tasks/` and `config.yml`, never from the `backlog/` checkout: the copy is safe to lose, and nothing done on the board can change the ledger. Version 2 changes the backlog it opens: its first command, even a list or a search, upgrades it without asking (it writes `config.yml`, adds folders and can rewrite task files), so open only a copy. The board is for viewing, searching and exporting. All editing goes through `hb task save` in the [backlog reference](backlog.md).

To follow a backlog without a checkout, run `hb ui --remote <URL>` from any folder with the Git address that holds `refs/heads/hb/backlog`, including a separate private store. Use existing Git access and keep secrets out of the command. Repeat `--remote` or combine it with `--project`. The project gets the same menu and pages as a local one and stands in the same Project list. The page reads the backlog again about every minute while you look and says how old its reading is. If a read fails, check access in Git separately and leave the page open for its next try. What was fetched stays in `.hornbook-remotes` in the home folder after the page is turned off. Fill in each `<URL>` when restarting by hand.

For one or several local projects at once, `hb ui --project <dir> [--project <dir>...]` serves one read-only page on 127.0.0.1 with the tasks of the selected project. It opens on Live (`/p/<project>/live`, or `/live` for All projects when several are named), which follows the work while it is open: one sentence on what goes on, then **Look here first** with failures, runs that stand still and each task that waits for a person, with its project, link, title and one action line (accept result, the check after the landing, answer groom question or approve READY), the stations of a task from idea to done with what moved between them, **Agents at work** with one card per run (task, current step, elapsed time, model and effort), with several projects one row per project under **Projects**, the finished tasks day by day with a search, and the open landing with its progress. The runs of the last 24 hours that failed stand on the Workflows view (`/p/<project>/workflows?ended=failed`), and each project's first-pass build rate, cost per task and six-week trend on the Metrics view under All projects side by side (`/p/<project>/metrics?projects=1`), which is read only once it is opened. Addresses of the former first page, `/overview` and `/p/<project>/overview`, lead on to the view that tells the same now. The Tasks view at `/p/<project>/tasks` opens on its Links layout, which draws each task in its stage column with its parent, dependency and related links; its stage board, one click away at `?layout=board`, has a Needs you column that shows a person only what waits on a person — material questions, tasks waiting only for PO approval and tasks at ACCEPTANCE whose role holder is a person, each naming whom it waits on or the check after the landing it waits for — and the lead says decisions happen in chat; a With agents column shows what waits on an agent; a task whose check after the landing still waits for its time is in neither, and its card says until when; every task follows as a card in its stage column, and `?layout=list` lists the tasks by stage with why each waits. A task's stable address `/p/<project>/task/<id>` (or `?task=<id>`) opens that task on the Links layout, beside the diagram (with `?layout=board`, it marks its card beside the board): its description, open questions, criteria, open findings, review advice, code-review advice and its history as a timeline of stage groups (REFINING, READY, IMPLEMENTING and on) with decisions such as READY approval, acceptance, rejection and a pause marked, each workflow run's receipts folded into one line and relative times, and the raw receipts behind a closed All receipts disclosure; the project key is the manifest name made URL-safe and made unique when two projects share a name, and a name two projects share is shown with its folder, as `<name> (<folder>)`. A Project dropdown in the sidebar lets you switch projects. Archon's console is a sidebar link for run inspection, never embedded; the console starts on the first click of that link, ends when you stop the page with Ctrl+C and keeps running after Turn off. The sidebar's `Backlog.md` link opens the selected project's board in a new tab. The first click starts the pinned board on a scratch copy of the pinned ledger's `tasks/` and `config.yml`, with the head of each task file written validly, served by `backlog browser`, ended and removed when the page stops. It is the console of the first named project's selected engine and home, and `hb ui --legacy-console` opens the legacy `0.14.0` console instead, leaving a live console for the other home running. For each local project the page verifies its task script, fetches `origin/hb/backlog` or the private `workflowRemote` at startup and follows the local ledger tip while you look. It never writes to the ledger. If prompted to sign in, run `hb --project <dir> task list` in a separate terminal. The scratch route below stays the way to open one project's board with Backlog.md's own export and search.

The board shows each task's id, title, the `status` copy, labels, milestone, priority and dependencies, and it shows Description, Acceptance Criteria, Definition of Done, Implementation Plan and Implementation Notes. It does not show Scope, Excluded, Open Questions or the front-matter role fields, and its stage copy is only a snapshot. Read those fields with `hb task show <id>`, and the stage of record with `hb task status <id>`.

## Linux

Run these from the project root, in a shell that can reach the project's remote. On a private workflow remote, fetch the ledger from that remote instead of `origin` and archive what was fetched: replace the fetch and archive lines with `git fetch <alias> hb/backlog &&` and `(set -o pipefail; git archive FETCH_HEAD tasks config.yml | tar -x -C "$scratch/backlog"); then`, where `<alias>` is the manifest's `workflowRemote`.

```bash
if scratch="$(mktemp -d "${TMPDIR:-/tmp}/hb-backlog-board-XXXXXX")" && [ -n "$scratch" ] &&
   mkdir -p "$scratch/backlog" &&
   git fetch origin "+refs/heads/hb/backlog:refs/remotes/origin/hb/backlog" &&
   (set -o pipefail; git archive origin/hb/backlog tasks config.yml | tar -x -C "$scratch/backlog"); then
  echo "scratch: $scratch"
else
  echo "Could not create the scratch board snapshot; do not start the board." >&2
fi
```

The scratch folder now holds `backlog/config.yml` and `backlog/tasks/`, and nothing else. Serve it, from that folder, in the foreground of its own terminal:

```bash
cd "$scratch"
npx -y -p backlog.md@2.1.1 backlog browser --port 6420 --no-open
```

Open <http://127.0.0.1:6420>. The first run downloads Backlog.md 2.1.1 into npm's cache and needs the npm registry; it installs nothing in the project or globally. If the port is busy, use another one with `--port` and open that port. Everything the server keeps stays in the scratch folder. Never add `--host`: whoever reaches the server from another machine can read and change what it serves without a password.

### When it names a file it cannot read

Version 2 opens nothing while the head of one task file (the lines between the two `---` lines) is not valid YAML; old task files can hold such heads. It ends with `Cannot upgrade <file>`, the reason and the line. The board that `hb ui` opens has no such stop, because hb writes the heads of its copy validly first; it is the easier way for a backlog with many old files. By hand, correct the named file in the scratch copy, never in `backlog/`, and run the command again; it names the next file, if there is one:

- `bad indentation of a mapping entry`: the text holds a quotation mark or a colon, or starts with `@`. Put the whole value in single quotes and double each single quote inside it: `title: 'Fast lane: Pat''s board'`.
- `duplicated mapping key`: a field stands there twice. Keep the last one, which is the one hb reads.

### Refresh the copy

The board shows the ledger as of its last extraction. To refresh, press Ctrl+C in the server's terminal, return to the project root and repeat the Linux snapshot commands above. They create a new scratch folder and fetch the current ledger into it. Start the server in that new folder and reload the page.

A fresh folder contains no stale task from the previous snapshot, so a task removed from the ledger disappears. The earlier scratch folder is left in place; do not extract over it or remove an unidentified folder. If snapshot creation or extraction fails, do not start the board.

### Export and search

Run these in the scratch folder. They read the copy and write only inside it.

```bash
npx -y -p backlog.md@2.1.1 backlog board export board.md
npx -y -p backlog.md@2.1.1 backlog search "rate limit" --plain
npx -y -p backlog.md@2.1.1 backlog task list --plain --max-count 100000
npx -y -p backlog.md@2.1.1 backlog task view APP-1
```

`board export` writes a Markdown board to the named file; add `--force` to overwrite an earlier export. `search` takes a query and optional `--status`, `--priority` and `--limit` filters. `search` and `task list` print 50 items as plain text unless `--max-count` names another number, and `--count` prints only how many there are. `task view` prints the parts Backlog.md knows, which still leave out Scope, Excluded, Open Questions and the roles; `hb task show APP-1` prints the whole task.

### Stop it

Press Ctrl+C in the terminal running the server. It prints `Server stopped` and the port closes. Check that the port is free and that no server process of yours remains. If you started it in the background, stop only the process you started when its recorded PID and identity can be verified. If you cannot verify it, leave it and report it; never end a process you did not start.

## Windows Git Bash

The same route works in Git Bash, with the same commands (on a private workflow remote, with the same two lines replaced as on Linux). Node and Git for Windows provide `npx` and `tar`, and the Backlog.md package installs and runs its Windows binary (`backlog.md-windows-x64/backlog.exe` or the arm64 build) through `npx`; Git Bash paths work as arguments to both. Use a scratch folder under the Windows temp folder, for example:

```bash
if scratch="$(mktemp -d "${TMPDIR:-/tmp}/hb-backlog-board-XXXXXX")" && [ -n "$scratch" ] &&
   mkdir -p "$scratch/backlog" &&
   git fetch origin "+refs/heads/hb/backlog:refs/remotes/origin/hb/backlog" &&
   (set -o pipefail; git archive origin/hb/backlog tasks config.yml | tar -x -C "$scratch/backlog"); then
  echo "scratch: $scratch"
  cd "$scratch" && npx -y -p backlog.md@2.1.1 backlog browser --port 6420 --no-open
else
  echo "Could not create the scratch board snapshot; do not start the board." >&2
fi
```

For refresh, stop the server with Ctrl+C, return to the project root and repeat the Windows Git Bash commands above; they start the board from a fresh snapshot. Export and search are the same commands as on Linux. If a background process cannot be identified as one you started, leave it and report it; never end an unknown process or process tree.

## Limits

- Never run the board on the project's `backlog/` checkout, and never use it to write task files. Its browser and its own `backlog task create`, `edit`, `archive`, `delete` and `restore` commands would write to whatever it serves, and the ledger is written only by `hb task save`, `hb task ready` and the other supported writes.
- Do not use `backlog doc` or `backlog decision`; they are outside this route. Version 2 has no `backlog mcp` server and no `backlog task complete` any more.
- The board is a snapshot. A task's stage of record is `hb task status <id>`, and Scope, Excluded, Open Questions and the role fields are read with `hb task show <id>`.
- If the board cannot start, read the backlog with `hb task list`, `hb task show <id>`, `hb task status <id>` and `hb task groom`; the board is a convenience, not the source of truth.
