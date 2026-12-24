# Decisions

Here you see what waits for a decision and what the project has already decided. The newest decision stands first. Each one has a page of its own that says why it was made.

- The list: `/p/<project>/decisions`
- One decision: `/p/<project>/decision/<id>`

## Project decisions

### What it shows

What waits for a decision, then what the project has decided; decisions are made in chat, not on this page.

- **Waiting for a decision** has one line per task with an open question: the task link, the question's first sentence and who decides. When nothing waits it is one line, with no heading.
- **Project decisions** has one row per decision in force, newest first: its date, its title and its task, and its status only when it is not accepted. The first 8 show and the rest fold behind Show N more.
- **Earlier decisions** folds those that a later one superseded in whole, newest first too.

A click on a row unfolds its record: the decision, its consequences, the decisions it replaces or is replaced by, the context in a fold and a link to its page.

### The rule

- A project decision is a record on the backlog ledger, written with `hb task decision record`: a title, its context, what was decided and its consequences.
- The record does not say who decided, so the page says that hb does not record it. A decision without a readable date stands last.
- A later decision can supersede an earlier one, in whole or in part. The earlier one's row names the decision that replaced it, and one superseded only in part stays in force.
- Decisions about a single task, such as a PO's [READY](glossary.md#ready) approval or an owner's [acceptance](glossary.md#acceptance), are on that task's page, in its History.

### How to use it

Look here before raising a question that may already be settled, and open a decision to read why it was made. To make a new decision or change one, say so in the chat; the coordinator records it. `hb task decision list` prints the same list from a project checkout.

## A decision

### What it shows

One decision in full: its title, its date, status and task, then the decision, its consequences and the decisions it replaces or is replaced by, with its context in a fold, and its stable link.

### The rule

The page shows the decision as the ledger holds it at the page's revision. A decision links a task only when its own task field names one that the ledger holds, and it links another decision only when that decision is recorded.

### How to use it

Share its stable link when you refer to the decision. Follow a Replaces link to read what it replaced. `hb task decision show <id>` prints the same decision from a project checkout.
