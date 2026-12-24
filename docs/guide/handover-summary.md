# Hornbook guide: Hand a project to another agent without storing the chat

A project can hand its tasks to another agent, and move its default roles, without keeping what the owner wrote in a chat. The new agent records its own summary of the decision, with who decided and when. By default the backlog keeps the owner's exact words, as before.

Choose this when your chats are private or your backlog may be read by others. The backlog history is permanent, so a quotation in it is hard to take back.

## Taking a project over, step by step

`hb start --as <the new agent>` prints these commands ready to fill in for an agent that holds none of the three roles (coordinator, product owner, owner), a builder included. The new agent records your decision itself, under its own name. You tell it in the chat; you type nothing.

1. **Existing tasks.** The new agent runs `hb task handover '*'` with a file that holds your decision ([Handing over tasks](#handing-over-tasks)). It names only the roles you gave.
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

| `keepQuotes` | `hb task handover` takes | `hb task role-default --person` takes |
|---|---|---|
| `true`, or unset | the owner's exact `words` | `--words` |
| `false` | your `summary` | `--summary` |

The other form is refused, and so is a request with both or neither. A refusal writes nothing. When the setting is the reason, the refusal names it and who may change it.

The setting applies to new records only. Handovers already recorded, in either form, keep counting, and the same request may be run again without changing anything. Words already on the backlog are not rewritten.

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

## Moving the default roles

New tasks take their roles from the defaults, which a handover does not change. The coordinator records the owner's decision to move them:

```sh
hb task role-default owner=codex:coordinator po=codex:coordinator --person human:pat --summary "<your account of the decision>" --source "<who decided, when and where>" --as <the coordinator>
```

The limits are unchanged: the recorder is the coordinator default or the coordinator the latest `*` handover names, and the person is the project's human owner. The backlog commit marks the text as the recorder's summary, not as something the person said.

`--channel` is free text that hb does not check. In a project with `keepQuotes` off, write a summary there too, not a quotation.

With `keepQuotes` off, the refusals of `hb task role-default`, `hb task new` and `hb task save` about the owner ask for a summary and print the command above. They never ask for the person's words.

Other commands that record a person's exact words, such as `hb task ready` or `hb task accept` with `--words`, do not take a summary, and `keepQuotes` does not change them.

With `keepQuotes` off, `hb start` and `hb task start` also tell every agent in one line, before the first command, to write a person's decision down as a summary with who decided, when and where.

## Reading it back

`hb task history <id>` prints a summary handover with the owner's id, the text marked as a summary, and its source:

```text
2026-12-21T10:00:00.000Z APP-7    handover-summary codex:coordinator summary of human:pat's decision: "The owner appointed ..." (owner decision of 2026-12-21 in the project chat) caller ...
```

With `--json` the row has the type `handover-summary` and a `summary` object with `owner`, `text` and `source`. A handover on the owner's words prints as before, without the words.

## Upgrading and going back

Upgrade every computer that works on the project before you record the first summary. An older hb does not know this kind of record: `hb task verify` warns that it was written by a newer hb and is not counted. Until that computer is upgraded, its hb names the earlier holders of the roles and does not count what the new holders decided. Nothing is lost, and everything counts again after the upgrade.
