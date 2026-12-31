# Hornbook guide: When no one can build a task (a build split)

A role handover or a new role default can leave a task with no actor able to build it. `hb task handover` and `hb task role-default` warn about it at once, and `hb brief` says which ready tasks no one starts and why.

`hb pump` and `hb deliver` start a build only as an actor that is the task's coordinator or PO (or a delegate of either) and also an allowed implementer, because a claim checks the implementer role. When the coordinator and PO roles go to one agent and the implementer role stays with another, the pump and `hb deliver` start nothing for that task. Nothing is refused and no role rule changes: hb only names the state where you look first.

## What a build split is

A task has a build split when it names a coordinator or PO and an implementer, and none of the actors holding coordinator or PO on it, recorded delegates included, matches the implementer. The match is the one a claim uses: `pool:agents` matches any agent, `pool:any` anyone, and a list of names matches the actors it names. A person as coordinator with `pool:agents` as implementer is a split too, since the pump and `hb deliver` build as an agent. A separate implementer may still claim such a task itself.

DONE, CLOSED and parent tasks never count. Role defaults follow the same rule, with the default coordinator, PO and implementer, and with ledger-wide delegations and coordinator appointments counted as for a task.

## The warning lines

After a successful `hb task handover`, each role combination among the selected open tasks that has a split gets one line on stderr:

```text
warning: no actor is both coordinator or PO and implementer of DH-1, DH-2 (coordinator claude:lead, PO claude:lead, implementer codex:builder): the pump and hb deliver start no build of them; an implementer may still claim one itself; to let them build, hand the implementer role to the coordinator, or coordinator or PO to the implementer
```

More than ten task ids fold into `and <n> more`. With `--json` the output carries `buildSplit`, a list of `{ tasks, coordinator, po, implementer }`, empty when there is none. The handover is recorded and exits 0 either way.

After a successful `hb task role-default` that sets or clears po, coordinator or implementer, a split in the resulting defaults prints:

```text
warning: no actor is both coordinator or PO and implementer of tasks created from now on (coordinator claude:lead, PO claude:lead, implementer codex:builder): the pump and hb deliver will start no build of them; to let them build, name an implementer the coordinator or PO matches: hb task role-default implementer=<value>
```

The defaults are saved and the command exits 0 either way.

## What the brief shows

`hb task brief`, whose backlog part `hb brief` prints, adds a `builds stopped` section after `plan` with one line per role combination of READY tasks without an active claim that have a split: their ids, roles, and that the pump and `hb deliver` start no build of them. `--short` prints one `builds stopped: <n> — ...` line, and `--json` carries `buildSplit` in the same shape as the handover's. All three are absent when no such task exists.

## The way out

Give one actor both sides again, through the same routes the roles were moved by:

- hand the implementer role to the coordinator, or a pool it matches such as `pool:agents`, with a new `hb task handover` of `implementer` (see [tasks](tasks.md));
- or hand coordinator or PO to the implementer;
- for tasks created from now on, `hb task role-default implementer=<value>` with a value the default coordinator or PO matches.
