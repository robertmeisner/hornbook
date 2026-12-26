# Hornbook guide: Accept several tasks at once

`hb task accept --batch <file>` records your decisions on several finished tasks in one step. Each task keeps its own decision, in its own words, bound to exactly the result that was checked. If one decision does not hold, none is recorded.

Use it when several tasks landed together and you have checked each one. To accept a single task, use [`hb task accept <id>`](tasks.md) as before.

## The command

```bash
hb task accept --batch accept.json --dry-run --as human:pat
hb task accept --batch accept.json --as human:pat
```

The first line shows what would be recorded and writes nothing. The second records it and prints each task with its stage. The file is looked up from the folder you are in.

`--json` prints `{ "tasks": [{ "id", "stage", "recorded" }], "ledger" }`. `recorded` is `false` for a decision that was on the backlog already.

## The file

The file is a JSON array with one object per task. This one, given by the coordinator (`--as claude:coordinator`), holds both kinds of entry:

```json
[
  {
    "task": "APP-3",
    "version": "<task version>",
    "verify": "receipts/APP-3/<verify receipt>.json",
    "integrated": "<full 40-character commit id>",
    "person": "human:pat",
    "words": "The export is quick now, take it.",
    "source": "project chat, 2026-12-24"
  },
  {
    "task": "APP-4",
    "version": "<task version>",
    "verify": "receipts/APP-4/<verify receipt>.json",
    "integrated": "<full 40-character commit id>",
    "channel": "Checked the new menu against each criterion, project chat, 2026-12-24",
    "scope": "the desktop menu",
    "residuals": "the phone menu follows in APP-9"
  }
]
```

- **`task`, `version`, `verify` and `integrated`** are required. They are the task id and the values of `--expect-version`, `--expect-verify` and `--expect-integrated` in the accept command hb prints for a landed task; `hb task next-step <id>` prints it again.
- **The decision's own words** are required, in one of two forms. hb never fills them in.
  - `channel`: the decision of whoever runs the command, as the owner or a delegate the owner recorded, and where it was made.
  - `person`, `words` and `source`: a person's decision from the chat, recorded by the task's coordinator. The person must hold the owner role on that task or a delegation of it. Where the project keeps no quotations (`keepQuotes` is `false`), `summary` takes the place of `words`: the coordinator's own account of the decision ([turning quotations off](handover-summary.md#turning-quotations-off)).
- **`scope` and `residuals`** are optional and mean the same as `--scope` and `--residuals`. Without them the receipt says `as reviewed` and `none`.

In the example APP-3 is accepted by `human:pat`, and APP-4 by `claude:coordinator`, which must therefore be the owner of APP-4 or its delegate.

A task id or an option for one task, such as `--channel` or `--expect-version`, is refused beside `--batch`.

## When it refuses

A refusal exits with 1 and records nothing. It comes in one of two forms:

- **The file itself is wrong:** a value or the decision's words (or summary) are missing, an entry has both `channel` and a person's decision or both `words` and `summary`, a key is unknown, or a task is named twice. The message names each entry by its place and task. No task has been looked at yet.
- **A decision does not hold:** the task, its verify receipt or its commit moved since you checked it, the task is paused, the person may not decide it, the entry has `words` where the project takes a `summary` or the other way round (`keepQuotes` decides), or the acceptance would leave the task short of DONE, such as a parent with an open child. One message lists every such task with its reason:

  ```text
  task: nothing recorded; 2 of 3 acceptances do not hold:
    APP-3: APP-3 is paused; an owner decision counts only after the task is resumed
    APP-5: APP-5 is at REFINING, not DONE: ...
  ```

Check those tasks again, then correct their entries or take them out, and run the command again. These checks are made on the backlog as it is at the moment of writing, so a task that changes while the command runs is caught too.

## Running the same file again

A second run writes nothing and exits with 0. If some decisions of the file are recorded already, only the others are added. So after an interruption, run the same file again.

A decision that is recorded already is recognised even if the project changed `keepQuotes` in between. An entry that is not recorded yet needs the form the project takes now; while one has the other form, nothing of the file is recorded.
