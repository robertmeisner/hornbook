# Viewing the backlog on a scratch board

Backlog.md 1.55.3 renders the same Markdown task files as a Kanban board in a browser. Serve it from a disposable copy of the ledger's `tasks/` and `config.yml`, never from the `backlog/` checkout: the copy is safe to lose, and nothing done on the board can change the ledger. The board is for viewing, searching and exporting. All editing goes through `hb task save` in the [backlog reference](backlog.md).

The board shows each task's id, title, the `status` copy, labels, milestone, priority and dependencies, and it shows Description, Acceptance Criteria, Definition of Done, Implementation Plan and Implementation Notes. It does not show Scope, Excluded, Open Questions or the front-matter role fields, and its stage copy is only a snapshot. Read those fields with `hb task show <id>`, and the stage of record with `hb task status <id>`.

## Linux

Run these from the project root, in a shell that can reach the project's remote.

```bash
scratch="$(mktemp -d "${TMPDIR:-/tmp}/hb-backlog-board-XXXXXX")"
echo "scratch: $scratch"
mkdir -p "$scratch/backlog"
git fetch origin "+refs/heads/hb/backlog:refs/remotes/origin/hb/backlog"
git archive origin/hb/backlog tasks config.yml | tar -x -C "$scratch/backlog"
```

The scratch folder now holds `backlog/config.yml` and `backlog/tasks/`, and nothing else. Serve it, from that folder, in the foreground of its own terminal:

```bash
cd "$scratch"
npx -y -p backlog.md@1.55.3 backlog browser --port 6420 --no-open
```

Open <http://127.0.0.1:6420>. The first run downloads Backlog.md 1.55.3 into npm's cache and needs the npm registry; it installs nothing in the project or globally. If the port is busy, use another one with `--port` and open that port. Everything the server keeps stays in the scratch folder.

### Refresh the copy

The board reads the copy, so it only shows the ledger as of the last extraction. To bring it up to date, keep the server running and, in another terminal, replace the copy and reload the page:

```bash
scratch=<the path printed above>
git fetch origin "+refs/heads/hb/backlog:refs/remotes/origin/hb/backlog"
rm -rf "$scratch/backlog"
mkdir -p "$scratch/backlog"
git archive origin/hb/backlog tasks config.yml | tar -x -C "$scratch/backlog"
```

Replacing the whole folder is what makes a task deleted from the ledger disappear; extracting over the old copy would leave it behind. Reload the page after the extraction. If a removed or changed task still shows, stop the server and start it again from the same folder. `rm -rf` removes only the scratch copy that this route created; never point it at the project or its `backlog/` checkout.

### Export and search

Run these in the scratch folder. They read the copy and write only inside it.

```bash
npx -y -p backlog.md@1.55.3 backlog board export board.md
npx -y -p backlog.md@1.55.3 backlog search "rate limit" --plain
npx -y -p backlog.md@1.55.3 backlog task list --plain
npx -y -p backlog.md@1.55.3 backlog task view APP-1
```

`board export` writes a Markdown board to the named file; add `--force` to overwrite an earlier export. `search` takes a query and optional `--status`, `--priority` and `--limit` filters. `task view` prints the parts Backlog.md knows, which still leave out Scope, Excluded, Open Questions and the roles; `hb task show APP-1` prints the whole task.

### Stop it

Press Ctrl+C in the terminal running the server. It prints `Server stopped` and the port closes. If you started it in the background, end only the process you started, by the pid you recorded:

```bash
kill <pid>
```

Check that the port is free and that no server process of yours remains. If you cannot identify the process, leave it and report it; never end a process you did not start.

## Windows Git Bash

The same route works in Git Bash, with the same commands. Node and Git for Windows provide `npx` and `tar`, and the Backlog.md package installs and runs its Windows binary (`backlog.md-windows-x64/backlog.exe` or the arm64 build) through `npx`; Git Bash paths work as arguments to both. Use a scratch folder under the Windows temp folder, for example:

```bash
scratch="$(mktemp -d "${TMPDIR:-/tmp}/hb-backlog-board-XXXXXX")"
mkdir -p "$scratch/backlog"
git fetch origin "+refs/heads/hb/backlog:refs/remotes/origin/hb/backlog"
git archive origin/hb/backlog tasks config.yml | tar -x -C "$scratch/backlog"
cd "$scratch"
npx -y -p backlog.md@1.55.3 backlog browser --port 6420 --no-open
```

Refresh, export and search are the same commands as on Linux. Stop the server with Ctrl+C in its window. If you started it in the background, end the process you started and its children in Git Bash with `taskkill //PID <pid> //T //F` (the doubled slashes stop Git Bash rewriting the option), then check that the port is free.

## Limits

- Never run the board on the project's `backlog/` checkout, and never use it to write task files. Its browser and its own `backlog task create`, `edit`, `archive`, `delete` and `restore` commands would write to whatever it serves, and the ledger is written only by `hb task save`, `hb task ready` and the other supported writes.
- Do not use `backlog mcp`, `backlog doc` or `backlog decision`; they are outside this route.
- The board is a snapshot. A task's stage of record is `hb task status <id>`, and Scope, Excluded, Open Questions and the role fields are read with `hb task show <id>`.
- If the board cannot start, read the backlog with `hb task list`, `hb task show <id>`, `hb task status <id>` and `hb task groom`; the board is a convenience, not the source of truth.
