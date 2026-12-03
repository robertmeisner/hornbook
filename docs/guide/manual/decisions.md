# Decisions

The Decisions view lists the project's recorded decisions, and each decision has a page of its own. The list is at `/p/<project>/decisions` and one decision at `/p/<project>/decision/<id>`. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

## Project decisions

### What it shows

One card per recorded decision: its date, its status, its title as the link to its page, the first sentence of what was decided and its id, with the decisions it supersedes or is superseded by. The first 8 show and the rest fold behind Show N more.

### The rule

A project decision is a record on the backlog ledger, written with `hb task decision record`, with a title, its context, what was decided and its consequences. A later decision can supersede an earlier one, in whole or in part, and its card names the decision it replaces. Decisions about a single task, such as a PO's [READY](glossary.md#ready) approval or an owner's [acceptance](glossary.md#acceptance), are not listed here: they are on that task's page, in its History.

### How to use it

Look here before raising a question that may already be settled, and open a decision to read why it was made. To make a new decision or change one, say so in the chat; the coordinator records it. `hb task decision list` prints the same list from a project checkout.

## A decision

### What it shows

One decision in full: its title, its id and stable link, a record of its status, date, task and the decisions it supersedes or is superseded by, then its context, the decision and its consequences.

### The rule

The page shows the decision as the ledger holds it at the page's revision. A decision links a task only when its own task field names one that the ledger holds, and it links another decision only when that decision is recorded.

### How to use it

Share its stable link when you refer to the decision. Follow a supersedes link to read what it replaced. `hb task decision show <id>` prints the same decision from a project checkout.
