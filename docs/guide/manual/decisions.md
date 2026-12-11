# Decisions

The Decisions view shows what waits for a decision and lists the project's recorded decisions, and each decision has a page of its own. The list is at `/p/<project>/decisions` and one decision at `/p/<project>/decision/<id>`. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

## Project decisions

### What it shows

What waits for a decision, then what the project has decided; decisions are made in chat, not on this page. First, Waiting for a decision: one line per task with an open question, with the task link, the question's first sentence and who decides; when nothing waits it is one line, with no heading. Then one row per decision in force: its date, its title and its task, and its status only when it is not accepted. The title says what was decided, so the decision's text shows once, in its record. The first 8 show and the rest fold behind Show N more. A click on a row unfolds its record, formatted like the rest of hb ui: the decision, its consequences, the decisions it replaces or is replaced by, the context in a fold and a link to its page. Decisions that a later one superseded in whole fold under Earlier decisions.

### The rule

A project decision is a record on the backlog ledger, written with `hb task decision record`, with a title, its context, what was decided and its consequences. A later decision can supersede an earlier one, in whole or in part; the earlier one's row names the decision that replaced it, and a decision superseded only in part stays in force. Decisions about a single task, such as a PO's [READY](glossary.md#ready) approval or an owner's [acceptance](glossary.md#acceptance), are not listed here: they are on that task's page, in its History.

### How to use it

Look here before raising a question that may already be settled, and open a decision to read why it was made. To make a new decision or change one, say so in the chat; the coordinator records it. `hb task decision list` prints the same list from a project checkout.

## A decision

### What it shows

One decision in full: its title, its date, status and task, then the decision, its consequences and the decisions it replaces or is replaced by, with its context in a fold, and its stable link.

### The rule

The page shows the decision as the ledger holds it at the page's revision. A decision links a task only when its own task field names one that the ledger holds, and it links another decision only when that decision is recorded.

### How to use it

Share its stable link when you refer to the decision. Follow a Replaces link to read what it replaced. `hb task decision show <id>` prints the same decision from a project checkout.
