# Hornbook guide: Small or large tasks

One word, `taskSize`, says whether a project's tasks are small or large; it sets how many criteria hb aims at when it refines a task and how much the fast lane lets through.

A small task is quick to review, but every task pays the same price for its start, its checks, its review and its landing. Where a strong model builds, a larger task can be the better bargain. A project that says nothing stays `small` and works as it always did.

## What each word sets

| | `small` (the default) | `large` |
| --- | --- | --- |
| A draft aims at | 5 acceptance criteria, 10 separate checks | 8 acceptance criteria, 20 separate checks |
| A draft is split above | 6 criteria or 6 plan steps | 8 criteria or 8 plan steps |
| The fast lane takes | 1 to 3 criteria | 1 to 8 criteria |
| Fast lane, source files | 3 files, 300 changed lines | 10 files, 900 changed lines |
| Fast lane, tests and docs | 6 files, 600 changed lines | 18 files, 1800 changed lines |

The word changes only these numbers. The independent review, the look at the exact change before a fast-lane task lands and the owner's acceptance stay as they are. So do the paths the fast lane refuses, the limit on a task's text and the size classes S to XL.

## Setting it for the project

```bash
hb task set taskSize large --as human:<name>
```

Whoever may set `fastLane` may set it: a person, the owner when it is an agent, or an agent to whom a person delegated a role for the whole ledger. An agent adds `--channel "<why>"`. Any other word is refused with `taskSize must be small or large`.

`hb brief`, `hb start` (for the coordinator and the PO) and the Setup view of `hb ui` show the word and the fast lane's limits while the lane is enabled. `hb task show <id> --json` shows what counts for one task under `aims`: the word (`taskSize`), `criteria`, `checks` and `splitAbove`. The groom's drafter and reviewers read their numbers there.

## Setting it for one task

A task's card may hold the line `taskSize: small` or `taskSize: large` between the two `---` lines at its top. It wins over the project's word. Save it with `hb task save <id>`.

- Only the task's coordinator or PO, or a delegate they recorded, may add, change or remove it. Anyone else's save is refused.
- Like `effort`, it does not change the task's version, so the reviews and the READY approval stay.
- A drafting model cannot choose it. A groom keeps the word the card has, and a child made by `hb task split` takes its parent's word.
- A word written into the ledger by other means that is neither of the two counts as `small`.

## When a task is already in the fast lane

Selecting the fast lane records the word that counted at that moment, and the task keeps those limits. A later change of the setting or of the card never widens a change that is on its way. To use the new word, select the lane again before the task is claimed. A selection made by an older release recorded no word and counts as `small`.

## With the project's own limits

- **`fastLane`.** The numbers `maxFiles`, `maxLines`, `maxSupportFiles` and `maxSupportLines` stay limits that only make the lane stricter. The highest number each may name is the one of `small`, and a number set there also holds under `large`: with `"maxFiles": 2` a large task may change two source files. Leave a number out to get the word's own.
- **`maxTaskCriteria` and `maxTaskChecks`.** They win over the word for the advice of `hb task groom` and for the advice or refusal of `hb task ready`. For the draft they can only lower the aim: with `maxTaskCriteria` 5 a large task aims at 5 criteria, and with 12 it still aims at 8. `null` turns the advice off and leaves the aim. The split numbers always come from the word.

## In a project that also runs an older release

A release that does not know the word ignores it, keeps it when it writes, and reads the ledger without an error. It treats every task as `small`: a task selected under `large` whose change is above 3 source files or 300 lines cannot land from there. Land it from a checkout on a release that knows the word.
