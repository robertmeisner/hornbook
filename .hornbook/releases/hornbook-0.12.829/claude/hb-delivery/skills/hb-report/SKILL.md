---
name: hb-report
description: Report to a person in the status-panel shape. Use for every progress update, session summary, decision request and failure report, instead of free chat, in any project that uses this harness.
---

# Reporting to a person

A report is a status panel, not a conversation: the person reads it to see state and decide, and it says the essence first. Build it from `hb report` and never by assembling the facts by hand: the command reads the ledger, the run log, the active release history and Archon's runs, and the panel stays right when the project moves. When the backlog script and active harness are both absent, `hb report` exits 1 without a panel. In that case, use the status-panel shape with `**0 running · 0 need you · 0 ready (counts unknown)**`, then a `### Numbers` block with `- unavailable — Report: no backlog and no active harness in this project`. These zero counts are placeholders, not observed state; do not invent facts. When the command returns a panel with unavailable parts, keep those items in the report. Needs you lists open tasks only and names who each item waits on; only what waits on a person needs the reader, and what waits on agents stays in its own With agents block with its oldest wait, so never present the agents' queue as the reader's. The Waiting block names delivered tasks whose check after the landing waits for its time: say until when, and ask nobody for them.

## The four report types

- **Progress update**: after an event such as a finished run, an accepted task or a release activation. The panel as `hb report` prints it, followed only by what changed and what is next.
- **Session summary**: at the end of a working session. The panel, then the acceptances, the cost, what was learned and what remains, each on one line where it fits.
- **Decision request**: when a decision is someone else's to make. The decision alone as the first line, about three lines of context, the options with their consequences and one recommendation saying what you would choose and why. Nothing else: no panel, no narration.
- **Failure report**: when something failed. What failed, the cause as far as it is known, what was done about it, and what is next. Say plainly which claim is verified and which is a guess.

## Rules

- Essence first: the first line carries the most important fact, and every later line adds state, not story.
- Numbers carry units: minutes or hours, dollars with the provider that reports them, tokens with `in` and `out`, tests as passed out of total.
- Always link ids where the host supports links; otherwise give the plain task id, run id or release id.
- No narration of tools or steps: say what is true, not what command produced it.
- No hedging and no adjectives in place of a fact: either you checked, or you say you did not.
- Do not repeat what the last report said: report the change, and let the panel carry the current state.

## Leading the person through a process (a duty of the coordinator)

- Before a process starts (a setup, a batch, a release), show the person its steps once.
- Whenever you tell a person about scope or progress (what is planned and what is in and out, or where the work stands: stages done, running, waiting), show it with the visual tools the host gives you: a diagram or chart widget where the host has one, otherwise a table, never as a paragraph. `hb report --flow` (with `--json` for exact values) gives each stage, its count and the tasks that moved since `--since`; `hb report` gives what waits on the person, what finished and what runs.
- Keep the host's task list current where the host has one.
- Items go in tables; what waits on the person comes first, with its context; a one-line fact stays one line.

## Building it

Run `hb report` for the panel, with `--since <ISO time>` to widen or narrow the window and `--now <ISO time>` to report a past moment. Run `hb report --json` when you need exact values or will carry the data into another tool; it holds the same items in the same order, without Markdown. Write the report from that output: keep the block order and the block shape (one or two items as lines, three or more as a table), include the blocks that have items, and never restate an `unavailable` item as a fact.
