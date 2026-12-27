# Hornbook guide: Small or large tasks

One word, `taskSize`, says whether a project's tasks are small or large; it sets how much work hb puts into one task and how much the fast lane lets through, and a project can change every number.

A small task is quick to review, but every task pays the same price for its start, its checks, its review and its landing. Where a strong model builds, a larger task can be the better bargain. A project that says nothing gets the size that fits the model that builds.

The **fast lane** in this page is the shorter route for a change that needs no refinement first: it is built, checked and reviewed, but not groomed.

## What each word sets

| Name | What it means | `small` | `large` |
| --- | --- | --- | --- |
| `criteria` | Acceptance criteria a draft aims at. A split is advised above it, and the fast lane takes at most this many. | 5 (split above 6, fast lane 3) | 8 |
| `checks` | Separate checks in the criteria a draft aims at; a split is advised above it | 10 | 40 |
| `planSteps` | Steps of the plan above which a split is advised | 6 | 12 |
| `sourceFiles` | Fast lane: changed source files | 3 | 20 |
| `sourceLines` | Fast lane: changed source lines, added plus deleted | 300 | 900 |
| `supportFiles` | Fast lane: changed test and guide files | 6 | 40 |
| `supportLines` | Fast lane: changed test and guide lines | 600 | 1800 |
| `characters` | Length of a task's text above which it is refused; a shorter text is advised above half of it | 40,000 (advised above 20,000) | 80,000 (advised above 40,000) |

Two commands change them, for the whole project:

- `hb task set taskSize large` picks the column.
- `hb task set taskLimits '{"large":{"supportFiles":60}}'` changes single numbers of a column.

The size changes only these numbers. The independent review, the look at the exact change before a fast-lane task lands and the owner's acceptance stay as they are. So do the paths the fast lane refuses and the size classes S to XL, which `hb task sizes` and the cost record use.

**The number of paths never brings advice for a large task**; only its criteria, checks, plan steps and characters do. A small task keeps the older advice, which also counts paths (`oversized`, for class XL), until the project sets `criteria`, `planSteps` or `characters` for `small`; own numbers for files or lines alone change no advice.

## Where the size comes from

The first of these that says something counts:

1. The word on the task's card.
2. The project's setting `taskSize`.
3. The model that builds by default: the first allowed provider profile, or the release's own mapping where it has no profiles. A model of the class `frontier` gives `large`. A model of the class `mid` or `light`, a model hb does not know, and a release built before hb recorded the model give `small`. The [class of the model itself](models.md#model-classes) decides, with the project's own `modelClasses`, not the label on a profile.

So **an update of hb, or a change of the model, can change the size of a project that set nothing**. `hb task set taskSize small` keeps it small.

`hb brief`, `hb start` (for the coordinator and the PO) and the Setup view of `hb ui` show the size, where it comes from and every number in force, also while the fast lane is off; the Setup view folds the numbers, one per line. A number the project set is marked `own`, one that the setting `fastLane` lowers is marked `fastLane`:

```text
task size: large (from claude-opus-5-5, the model that builds, class frontier); criteria 8, checks 40, planSteps 12, sourceFiles 20, sourceLines 900, supportFiles 60 (own), supportLines 1800, characters 80000 (advice above 40000)
```

`hb task show <id> --json` shows what counts for one task under `aims`. The groom's drafter and reviewers read their numbers there.

When a task sized large is built by a model of the class `mid` or `light`, for example under another profile, the start prints one sentence that names the task, the model and its class. The build goes on.

## Setting it for the project

```bash
hb task set taskSize large --as human:<name>
hb task set taskLimits '{"large":{"supportFiles":60,"criteria":10}}' --as human:<name>
```

Whoever may set `fastLane` may set both: a person, the owner when it is an agent, or an agent to whom a person delegated a role for the whole ledger. An agent adds `--channel "<why>"`. Any other size word is refused with `taskSize must be small or large`.

- `taskLimits` holds `small`, `large` or both, each with any of the names in the table and a positive whole number, higher or lower than hb's own. Anything else is refused with the list of names.
- The command replaces the whole setting. A name you leave out has hb's own number again, and `{}` removes all of the project's numbers.
- Your own `criteria` is one number for all three uses: the aim, the split and the fast lane.

## Setting it for one task

A task's card may hold the line `taskSize: small` or `taskSize: large` between the two `---` lines at its top. It wins over the project's word and picks the column of numbers, the project's own included. Save it with `hb task save <id>`.

- Only the task's coordinator or PO, or a delegate they recorded, may add, change or remove it. Anyone else's save is refused.
- Like `effort`, it does not change the task's version, so the reviews and the READY approval stay.
- A drafting model cannot choose it. A groom keeps the word the card has, and a child made by `hb task split` takes its parent's word.
- A word written into the ledger by other means that is neither of the two counts as `small`.

## When a task is already in the fast lane

Selecting the fast lane records the size and the lane's numbers of that moment, and the task keeps them. A later change of `taskSize`, `taskLimits`, the card or the model neither widens nor narrows a change that is on its way. The project's `fastLane` setting still applies on top. To use new numbers, select the lane again before the task is claimed. A selection made by an older release recorded no numbers: it gets hb's own numbers of its word, and one without a word counts as `small`.

The builder is told the numbers. More test or guide files or lines than the limit are no reason to stop: the builder goes on and names them and the reason in its report, and the coordinator can allow them with a reason (`hb task fast-lane-diff <id> --attest eligible --digest <sha256> --reason "<why>"`). Only a change that needs more source files or lines stops, because it goes back to the full route.

## With the project's older limits

- **`fastLane`.** The numbers `maxFiles`, `maxLines`, `maxSupportFiles` and `maxSupportLines` only make the lane stricter. The highest number each may name is hb's own of `small`, and a number set there also holds under `large`: with `"maxFiles": 2` a large task may change two source files. Of `taskLimits` and `fastLane` the lower number counts.
- **`maxTaskCriteria` and `maxTaskChecks`.** They win over the size for the advice of `hb task groom` and for the advice or refusal of `hb task ready`. For the draft they can only lower the aim: with `maxTaskCriteria` 5 a large task aims at 5 criteria, and with 12 it still aims at 8. `null` turns the advice off and leaves the aim. The split numbers of a draft always come from the size.
- **`maxRunChars`.** It moves the length above which a text is refused, for both sizes, unless the project gives `characters` for the size. Exactly 40000 counts as hb's old default and not as a choice, because every new ledger used to store it. To keep that limit for large tasks, run `hb task set taskLimits '{"large":{"characters":40000}}' --as human:<name>`.

## In a project that also runs an older release

A release that does not know `taskLimits` keeps the setting when it writes, reads the ledger without an error and uses its own numbers for the word. That covers a recorded selection too: it reads the word and passes over the numbers. So a change that was selected under higher numbers may be refused there; land it from a checkout on a newer release. A release that does not know `taskSize` either treats every task as `small`.
