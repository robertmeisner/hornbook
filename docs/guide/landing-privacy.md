# Hornbook guide: Landing privacy

A landing can stop work that would publish a private e-mail address, a home-folder path or the machine's name. This page says how a project turns the check on, what it stops and what to do next.

**Turning it on.** Two settings in `hornbook.json` decide it, read at origin's tip of the integration branch, as `integration.allow` is, so a task branch cannot change them for its own landing:

- `integration.commitEmails`: the addresses commits may be made under, for example a GitHub no-reply address. An entry `@<domain>`, such as `@company.com`, allows every address of exactly that domain, not of its subdomains; an entry that is only `@`, or holds a space or a second `@`, is malformed. Absent or empty, nothing is checked and landings work as before. Addresses compare regardless of case, and hb's own identities (`hb-integrate@localhost`, `hb-conflict@localhost`, `hb@localhost`) are always allowed. The scan of added lines below skips every address this setting allows, exactly or by its domain, so a domain entry names a domain the team itself controls, never a public mail provider, whose other users' private addresses the scan would then skip too. An hb release before domain entries reads `@<domain>` as an ordinary address and stops commits under that domain, which errs on the safe side.
- `integration.commitEmailsSince`: an ISO 8601 UTC time such as `2026-12-18T18:00:00Z`. A commit whose committer time is earlier is not checked for its address or its message, so commits made before a project switched addresses still land.

A value that is not a list of non-empty strings, or not a UTC time, stops the landing naming the setting.

**What is checked.** `hb lane land` (also under `hb pump --land`) checks the lane before it pushes, and the hornbook-integrate finish checks its candidate before its push intent, both after the `integration.allow` read:

- each new commit's author and committer address, against `integration.commitEmails`, and its whole message, subject and body, for the same three kinds of private value as the added lines below. In a message every address `integration.commitEmails` allows passes, and so does a no-reply address (`noreply` or `no-reply` before the `@`), such as the one on the co-author line of an AI agent; a co-author named by a private address does not;
- each line the landing adds (`git diff -U0`) for a private e-mail address or a home-folder path, by the rules of `scripts/scan-private-material.mjs` (shipped in `src/private-material.mjs`), and for the landing machine's host name: its first label as a whole word regardless of case, never `localhost`. The check skips `docs/costs.md` and binary files outside the saved releases. It reads every file under `.hornbook/releases/` or `.harness/releases/` as text, even when Git attributes hide its diff. Lines already on the integration branch are not checked.

**When it stops.** Nothing is pushed or recorded. The lane prints, and the finish refuses with `private-material`, one line per finding: `commit <short hash>: its author address is not in integration.commitEmails`, `commit <short hash>: its message holds private material: <rule>` with each rule it breaks named once, or `<file>:<line>: <rule>` with the line number in the new file and the rule `email`, `home-path` or `host-name`. The private value is never printed. The last lines say what to do next:

- for a commit's address, the coordinator decides how the commit is made again under a listed address on its task branch (for example a rebase with `--reset-author`, after which the changed head is reviewed again), or adds the address to `integration.commitEmails` through a task; for a commit's message, the coordinator decides how it is written again on the task branch (for example a rebase that rewords it), after which the changed head is reviewed again;
- for a line, remove the value from it on the task branch.

A landing that passes prints one line: `privacy check: <n> commit(s) and <m> changed file(s) checked; no unlisted address or private material`.

**Reading the result later.** The lane keeps what `hb lane land` found. Under `hb pump --land` the pump's log (`.hornbook/monitor/pump.log` for a detached pump) repeats the pass line right after its `landed ...` line. `hb lane status` with no open lane prints the last closed lane's pass line after its `last closed lane` line, and its `--json` carries it in `last.privacy`. After a refused landing, `hb lane status` on the open lane prints the refusal lines under `privacy check refused the lane on <short head>:`, as long as the lane head is the one checked. Lanes closed before this was added, and projects that list no address, show nothing.

**hb doctor.** When `hornbook.json` at the local `origin/<integration>` ref (as last fetched; doctor does not fetch) sets `integration.commitEmails`, `hb doctor` warns once when the main checkout's git `user.email` is unset or not listed, naming the folder and the setting but not the address. Archon's workspace `source` folder links to the main checkout, so runs commit under that checkout's setting.
