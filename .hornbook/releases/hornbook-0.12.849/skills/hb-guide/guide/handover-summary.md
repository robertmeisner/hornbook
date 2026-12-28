# Hornbook guide: Record decisions and hand a project over without storing the chat

A project can record what a person decides in a chat, and hand its tasks to another agent, without keeping what that person wrote. The agent records its own summary of the decision, with who decided and when. By default the backlog keeps the person's exact words, as before.

Choose this when your chats are private or your backlog may be read by others. The backlog history is permanent, so a quotation in it is hard to take back.

## Taking a project over, step by step

`hb start --as <the new agent>` prints these commands ready to fill in for an agent that holds none of the three roles (coordinator, product owner, owner), a builder included. The new agent records your decision itself, under its own name. You tell it in the chat; you type nothing.

1. **Existing tasks.** For a full takeover the new agent runs `hb task handover '*'` with a file that holds your decision ([Handing over tasks](#handing-over-tasks)). This includes DONE and CLOSED. If your decision covers only unfinished work, use the [open preview](#preview-unfinished-work) and stop there.
2. **New tasks.** The new agent then runs `hb task role-default ... --person` ([Moving the default roles](#moving-the-default-roles)). hb accepts this only after step 1 has made that agent the coordinator. If you did not give it that role, today's coordinator runs the command. A project with no task yet has nothing to hand over, so today's coordinator runs it there too.
3. **Landing.** Neither command lets anyone land finished work. `hb start` says who may on each branch, from `integration.allow` in `hornbook.json` there. To add the new agent, someone already on that list lands a reviewed change to it. If nobody on the list is available, the project's owner commits the change.
4. **Instruction file.** Where `AGENTS.md` or `CLAUDE.md` names the earlier agent, change it to the new one, so the next session reads the right name.

## Turning quotations off

One setting covers the whole backlog. It is on when unset, and `true` and `false` are its only values.

```sh
hb task set keepQuotes false --channel "<why, in your own words>" --as <owner>
hb task set keepQuotes true --channel "<why, in your own words>" --as <owner>
```

A person, the owner (also an agent that is the owner default) or an owner delegate for the whole backlog may change it, as for `parallel.max`. The coordinator and product owner defaults may not. An agent gives its reason with `--channel`.

| `keepQuotes` | `hb task handover` and an entry of `hb task accept --batch` take | Every command with `--person` takes |
|---|---|---|
| `true`, or unset | the person's exact `words` | `--words` |
| `false` | your `summary` | `--summary` |

The commands with `--person` are `hb task resume`, `ready` (also with `--decline`), `accept`, `reject`, `delegate`, `answer` and `role-default`. The lines hb prints for such a decision already have the form that fits the setting.

The other form is refused, and so is a request with both or neither. A refusal writes nothing. When the setting is the reason, the refusal names it and who may change it.

The setting applies to new records only. Decisions already recorded, in either form, keep counting, and a handover already recorded may be run again without changing anything. So may a recorded acceptance, if it is sent with the same text and the values it was bound to (`--expect-version` and `--expect-verify`, or an entry of `hb task accept --batch`). Words already on the backlog are not rewritten.

## Handing over tasks

The file is the one [a handover](tasks.md#handing-existing-tasks-to-another-agent) always uses, with `summary` in place of `words`:

```json
{
  "owner": "human:pat",
  "delegate": "codex:coordinator",
  "roles": ["po", "coordinator", "owner", "implementer"],
  "tasks": ["*"],
  "summary": "The owner appointed codex:coordinator to all four roles on every current task. Spending limits stay as they are.",
  "source": "owner decision of 2026-12-21 in the project chat"
}
```

```sh
hb task handover '*' --authorization handover.json --as codex:coordinator
```

- `summary` is the new agent's own account of what the owner decided: the roles, the tasks and any limits. Do not quote the owner.
- `source` says who decided, when and where, not what was said.

Everything else stays the same. The new agent records the handover itself, the owner must be the tasks' human owner, the list of tasks is fixed once, and no task changes its stage or version. hb checks the form of a summary, not whether it is true. Recording a decision the owner did not make is unauthorized.

## Preview unfinished work

Choose `open` when the owner wants to hand over only unfinished tasks. Use it alone on the command line and as the only entry in `tasks`. For example, with `keepQuotes` off, save the following as `open.json`, using your own account of the actual decision. With quotations on, replace `summary` with `words` and the owner's exact words.

```json
{
  "owner": "human:pat",
  "delegate": "codex:coordinator",
  "roles": ["po", "coordinator"],
  "tasks": ["open"],
  "summary": "The owner gave codex:coordinator the PO and coordinator roles on unfinished tasks.",
  "source": "project chat with the owner on 2026-12-28"
}
```

The appointed agent previews the batch under its own name.

```sh
hb task handover open --authorization open.json --as codex:coordinator --dry-run
```

Check the IDs and stage totals. Every stage except DONE and CLOSED counts, including paused and claimed tasks. The claimant keeps the work. For each requested role, check the holder, where the role came from (task field, owner default or handover receipt), the proposed holder and who loses authority. The totals count changes of holder. Even when that count is zero, a fresh appointment can end an earlier delegation or coordinator appointment.

The preview writes nothing to the ledger. Neither text nor `--json` shows the decision text. JSON gives `count`, `stages`, `changes` by role and `tasks` with their pauses, claimants and roles. Zero tasks means no transfer. Otherwise copy the preview's `token` in place of `TOKEN` below.

```sh
hb task handover open --authorization open.json --as codex:coordinator --confirm TOKEN
```

hb rechecks the request, ledger revision and reviewed state on every attempt. If confirmation is missing, wrong or stale, run the preview again and review the new result. A successful confirmation records all appointments in one commit. Retrying that request with its token leaves the original batch unchanged, even after more tasks arrive. A new batch needs a new owner decision.

**Open gives no all-task powers.** Neither party gains project-wide authority. The decision can identify the human who may resume a selected task, but cannot establish a project owner or authorize the new coordinator to move defaults. New tasks keep their defaults. For a fixed list use the authorized IDs. For every current task, including DONE and CLOSED, use `'*'` with `"tasks": ["*"]`. Neither of those selections takes `--confirm`.

## Recording a decision

When a person decides in the chat, the task's coordinator records it under its own name:

```sh
hb task ready APP-7 --person human:pat --summary "<your account of the decision>" --source "<who decided, when and where>" --as <the coordinator>
```

Who may decide, and who may record it, is the same as with exact words ([deciding in the chat](tasks.md#everyday-use)). A decision on a summary counts like one in words. Two commands need more care:

- **Delegating every task (`'*'`):** name the new holder in the summary or the source.
- **Declining a version:** the next groom follows your summary, so say what must change ([a declined task's next groom](groom-declines.md)).

## Moving the default roles

New tasks take their roles from the defaults, which a handover does not change. The coordinator records the owner's decision to move them:

```sh
hb task role-default owner=codex:coordinator po=codex:coordinator --person human:pat --summary "<your account of the decision>" --source "<who decided, when and where>" --as <the coordinator>
```

The recorder must be the coordinator default or the coordinator named by the latest accepted `*` handover of that role. The person must be the project's human owner. The owner default names that person first. Otherwise, at least one counted handover of PO or owner by explicit IDs or `*` must exist, and all such handovers must name the same person. The backlog commit marks the text as the recorder's summary.

`--channel` is free text that hb does not check. In a project with `keepQuotes` off, write a summary there too, not a quotation.

With `keepQuotes` off, the refusals of `hb task role-default`, `hb task new` and `hb task save` about the owner ask for a summary and print the command above. They never ask for the person's words. Wherever hb says that no owner is named yet, it asks for a summary too.

With `keepQuotes` off, `hb start` and `hb task start` also tell every agent in one line, before the first command, to write a person's decision down as a summary with who decided, when and where.

## Reading it back

`hb task history APP-7` and `hb task history --task APP-7` both show the task's receipts. A summary handover shows the owner's ID, the text marked as a summary and its source.

```text
2026-12-21T10:00:00.000Z APP-7    handover-summary codex:coordinator summary of human:pat's decision: "The owner appointed ..." (owner decision of 2026-12-21 in the project chat) caller ...
```

In text and `--json`, the type is `handover-summary` for IDs or `'*'` and `handover-open-summary` for `open`. The JSON row has a `summary` object with `owner`, `text` and `source`. For exact words the types are `handover` and `handover-open` respectively. History omits the words and the summary object.

Any other decision on a summary keeps its usual type, such as `po-decision`, and its row has a `summary` object with `person`, `text` and `source`. A decision in words has `said` instead. The summary is also marked as one in the Final Summary of an accepted task, in the line that `hb task answer` writes, in the `declines` of `hb task show <id> --json`, and in what the next groom reads.

## Upgrading and going back

Upgrade every computer that works on the project before recording the first summary or relying on open appointments, even those made with exact words. On a release that predates the receipt type, `hb task verify` warns and skips the appointment. That reader shows the earlier holders and may ignore decisions by the new ones. A reader that predates summaries also ignores approvals, resumes and acceptances on a summary. The records count again after the upgrade.
