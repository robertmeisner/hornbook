# Hornbook guide: landing tasks together

`hb pump --land` waits a short while for a task that is almost ready so tasks share one landing, can ask for the coordinator's yes first, and `hb brief` says when landing starts to cost each task more.

Every landing runs the project's checks once, whether it carries one task or five. The more tasks share a landing, the less each one costs. This page covers the three parts that keep that cost small. None of them changes what is checked before a landing, how many checks run at once, or who accepts a task.

## Tasks that finish close together

When tasks are ready to land and another one is close, the pump waits for it and lands them together. This is part of `--land` and needs no setting.

**What close means.** One of these, for a task this pump may land:

- a build that runs and is past its implementation: its checks or its review run, not a fix;
- a recheck of its code that runs;
- with [the yes](#the-coordinators-yes) switched on, a reviewed task that lacks only its yes, for as long after its review as the wait may last.

**How long it waits.** At most as long as the project's last measured landing check took. The time counts from the moment the pump was free and a task was ready: the later of the last landing's end and the first ready task's approval (or its yes). A pump that is started again goes on with the same wait. When the time is over, the ready tasks land and the late one goes with the next landing.

**When it lands at once:**

- the landing is full (`pump.lane` or `--lane`, 5 tasks when nothing is set);
- nothing is close;
- an open task that is not finished lists a ready one in its dependencies, so other work waits for this landing. A high priority alone does not count;
- no landing has measured a check yet, as in a new project;
- it is the pump's last cycle, so `hb pump --once --land` never leaves ready work behind.

**Where you see it.** The pump's log says it once per wait, and the `pump:` line of `hb brief` and the pump line of `hb ui` show it while it lasts:

```
pump: working (1 run in flight: 1a2b); builds 4, grooms 2, landing; landing waits until 2026-12-01 12:15 UTC for APP-3: APP-1 APP-2 are ready
```

To land without waiting, run `hb lane` yourself: landings by hand never wait.

**When no pump runs**, finished tasks wait until somebody lands them. `hb brief` and `hb start` then begin your next step with the command that starts one, `hb pump --as <you> --land --continuous --detach`, and name `hb lane prep` after it, for a task that has to land now. When a lane with the task is already open, they begin with that lane's next step instead, as `hb lane status` prints it. If you [took back your yes](#taking-a-yes-back) and no lane is open, they show how to give it again. Only the other tasks appear in `hb lane prep`. With `pump.landAfterYes` on, the pump waits for your yes to each of those tasks too. The [best next moves](flow.md#best-next-moves) in `hb brief` leave out the task in doubt.

**When a pump runs with `--land`**, that first line says that the pump lands the task, so there is nothing to do by hand. With `"landAfterYes": true` it says that the pump does so after the coordinator's yes. With the setting off, the pump still leaves out a task whose yes was taken back. The line names how to give the yes again or points to the pump's request. When the pump has an open request about a task, for example after a failed landing check or a failed conflict repair, the line says that the pump waits for a repair or a decision before it lands that task, and `hb brief` shows the pump's request under `open requests of the pump`. While the pump lands nothing at all, because a release after a landing failed, a lane it did not prepare is open or it refuses the value of `pump.lane`, the line says so and where to look; when the pump leaves a task to its own coordinator, the line names the landing by hand. While the pump waits after an update to [hand over](pump-continuous.md#hand-over) to the new version, it lands nothing either: the line says so, for which condition and until when, and names no landing by hand. hb reads this setting in the primary checkout, where the pump runs, also when you ask from a linked worktree. On a [private route](pump-private-route.md) no pump lands, so the line names `hb lane prep`. Wherever the line would name a landing by hand, also on a private route, a task whose yes was taken back gets the command that gives the yes again instead.

## The coordinator's yes

Some coordinators want to read every change before it lands. They can still leave the landing to the pump. Switch this on in the project's `hornbook.json`; it is off by default:

```json
"pump": { "landAfterYes": true }
```

The pump then lands a task only after its coordinator said that they read the change:

```bash
hb task land-yes <task>@<commit>... --as <coordinator>
```

- **The commit is the reviewed one**, in full or its first 7 digits or more. `hb brief` lists the tasks that wait for a yes, with the command ready to copy, and the pump asks once per task in a `NEEDS COORDINATOR:` line.
- **Who may say it.** The task's coordinator, or a delegate the coordinator recorded with `hb task delegate`. Only a person who holds the role can delegate it; where an agent holds it, the owner names another with `hb task appoint-coordinator`.
- **When it is refused.** The task is not at VERIFY, it is paused, the commit is not its reviewed commit now, or the actor may not say it. Then nothing is recorded for any task the command names.
- **It counts for that commit only.** When a task is reviewed again at a new commit, it needs a new yes. The pump compares the commit once more with the one that joined the landing.
- **Tasks without a yes never land.** The others land without them. While nothing else can land, the pump already [checks the unread ones](#checked-before-your-yes).
- **It is not an acceptance.** The checks, the review and the owner's acceptance stay as they are. Landings by hand with `hb lane` and `hb deliver` do not ask for it; only a landing the pump prepared before the yes does, also when you run `hb lane land` on it.
- **You can take it back.** When a doubt comes up, [one command](#taking-a-yes-back) stops the landing of that task, and the pump lands the others without it. A new yes lets it land. No pause is needed, which only a person could lift.

The setting is read afresh at each landing, so the pump needs no restart. With any value other than `true` or `false` the pump lands nothing and says so. On [a private workflow remote](pump-private-route.md) you land by hand: a yes can be recorded and the brief lists what waits, but no pump acts on it. An older hb that reads the ledger ignores a yes and warns that its receipt type is `not known to this hb`.

### Taking a yes back

A doubt can come up after your yes, for example from a measurement. Take the yes back:

```bash
hb task land-yes <task> --take-back --reason "<why>" --as <coordinator>
```

The task waits for a new yes. Its entry in `hb brief` and its step in `hb task next-step` and `hb start --json` give your reason and the command for the reviewed commit. If the task has already landed and the clone lacks the history to show it, fetch that history first. The pump leaves the task out of new landings and holds back any push that includes it. This holds with `pump.landAfterYes` off too: the pump then needs no yes, but it leaves out a task whose yes was taken back, asks for the new yes once per take-back in a `NEEDS COORDINATOR:` line, and lands the others. When the doubt is settled, give the yes again with `hb task land-yes <task>@<commit> --as <coordinator>`. Whoever may give the yes may take it back, and the reason stays in the task's record.

**To have a failed landing tried again.** The pump holds a task whose landing check failed. When the cause was outside the task and is repaired, for example a full disk or a service that was down, the commit has nothing to change. A new yes to it then has the pump check it once more. While your earlier yes still stands, take it back first, with the reason, and give it again; without one, just give the yes. The pump's request about the failed check names the commands. One new yes gives one more try: when that fails too, the pump holds the task again and says so again. This works with `pump.landAfterYes` on or off. A yes given while the check still ran is not a new one.

**When a landing already holds the task.** The pump may have prepared the landing after your yes, and its check may still run. Nothing of it is pushed while the yes is missing. A running `hb pump --land` does the rest by itself:

- **The yes is still missing when the check has ended.** The pump drops the lane, says for which task and why, and prepares the other tasks again. The task in doubt lands in a later landing, after its new yes.
- **The task has moved on when the check has ended.** You sent it back to be repaired, or it was reviewed at a new commit. The pump drops the lane in the same way and lands the others. The task itself lands once its new commit is reviewed, with `pump.landAfterYes` only after your yes to that commit.
- **You give the yes again before the lane is dropped.** The pump lands the lane once the check has passed, without a second check. A yes you give just after the landing was refused still counts: the pump tries again at once, or in its next cycle when it could not read the tasks or the drop was refused. When a second attempt is refused too, the pump's request names both reasons. The pump checks the lane again after a refusal. If it cannot read the lane, a push or recording has already taken place, or someone changed the merges, it leaves the lane and the error for you. A lane you extended stays for you whether or not you give the yes again. The pump compares the merges under the lane lock before another attempt. If the branch already held every task, the pump can also see the receipts of this lane without a push.
- **Another task had been left out of that lane.** Even after a rebuild on a newer integration commit, the lane remembers the tasks left out. A task in conflict with a task of the dropped lane can join the next landing. The same holds when the lane was dropped because its check failed. When it conflicts with the integration branch itself, it stays out and gets its one repair.

A pump that was [started again](pump-restart.md) meanwhile drops such a lane too, once its check has ended. When you have given the yes again before that, it leaves the checked lane to you: run `hb lane land --as <coordinator>`.

Where no pump runs, the lane stays open, and `hb lane land` refuses with the task and the reason. Then give the yes again and run `hb lane land --as <coordinator>`, which lands the lane without a second check, or remove the lane with `hb lane drop` once no check runs. If you sent the task back or had a new commit reviewed, the checked lane cannot land. Both `hb lane status` and the refusal of `hb lane land` then name `hb lane drop`. The pump never drops a lane you prepared by hand, or one that already pushed something.

An [early landing](#checked-before-your-yes) is not dropped for this: it waits for each yes anyway and goes on after the new one. A lane you prepared by hand lands without a yes, so a take-back does not stop it; the answer says so.

**When it is refused.** There is no yes to the reviewed commit, the task is not at VERIFY or is paused, the reason is missing, the actor may not say it, or the lane that holds the task is already pushed. Then nothing is recorded.

**Every computer needs a release that knows this.** An older hb reads the backlog without an error, but it still counts a yes that was taken back and does not record a new yes after it. Upgrade hb where you take a yes back, where you give it again, and on the computer whose pump lands.

### Checked before your yes

The checks take minutes, and so does your reading. The pump lets both run at the same time: when no landing is open and no task with a yes is ready, it prepares one landing with the reviewed tasks that lack only their yes, highest priority first, and checks it. This needs no setting of its own, and there is never more than one such landing.

- **It lands with your last yes.** Once every task in it has its yes and the check has passed, it lands without a second check.
- **Give the yes for all named tasks together.** When more than one task still lacks its yes, the request names them all in one command. A yes for only some of them can end this landing, because a task you have read does not wait for one you have not, and the check then runs again.
- **Nothing lands unread.** The landing step reads the backlog itself and pushes nothing unless each task has a yes to exactly the commit that was checked, is still at VERIFY and is not paused. [A yes you took back](#taking-a-yes-back) counts no longer.
- **A check can stop counting.** When the integration branch moves or another hb release becomes active, the pump checks again at once, without waiting for your yes. Only the branch the landing goes to counts, whichever branch your main folder has checked out. After a move the pump first rebuilds the landing on the new branch; if that fails, it drops the landing and prepares it again. A task whose commit that branch already held is not rebuilt: it lands with the next landing.
- **A read task never waits for an unread one.** When a task with a yes would start to land now, and another one in the early landing still lacks its yes, the pump drops the early landing, stops its check if it still runs, and lands what you have read. The [short wait](#tasks-that-finish-close-together) counts as if there had been no early landing.
- **It is also dropped** when one of its tasks leaves VERIFY, is paused or has a new reviewed commit, and on the pump's last cycle while a yes is missing. When the drop is refused, for example because origin cannot be reached for a moment, the pump says so once and tries again in its next cycles.
- **A failed check holds its tasks.** The pump drops the landing and says in a `NEEDS COORDINATOR:` line what frees them, usually a new reviewed commit. It does not check the same commits again by itself, also when that drop is refused at first. A yes you give after the failure, your first one included, has the commit [checked once more](#taking-a-yes-back). A check that was refused, so that it never ran, is tried again in the next cycles.
- **A killed pump can leave its check running.** The next pump ends that check, with every process it started, for the reasons it stops a check of its own: the landing is dropped, the integration branch moved or another hb release is active. Without such a reason the check goes on and its result counts. The pump never ends a check that a person started, or one it cannot prove to be the recorded process: it waits for those.
- **Some tasks wait for the yes first.** A task whose merge differs from its reviewed change needs an independent recheck. It is left out of early landings until its reviewed commit or the integration branch changes, and lands the ordinary way after its yes. A task that conflicts with another one in the early landing stays out of that landing too. Once it is reviewed again at a new commit, the old conflict no longer counts: no repair starts for it, and the task lands after its yes.
- **A task for another branch lands on its own.** One landing goes to one integration branch. A task for another one is left out, and lands in a landing of its own after its yes.
- **An older active release checks after the yes.** When the project's active hb release cannot prepare a landing before the yes, the pump says so. `hb upgrade` installs a release that can; until then tasks are checked after their yes.

While it is open, the pump's log, `hb brief`, `hb lane status`, `hb report` and `hb watch` say that the check runs or has passed and that only the yes is missing, with the tasks and the command:

```
its check has passed and only the yes is missing for APP-3: hb task land-yes APP-3@<commit> --as <coordinator>; a running hb pump --land then lands it
```

To land something by hand meanwhile, or to run `hb release`, first [make room](#when-to-step-in). Do the same before you go back to an older hb release: one from before this feature does not ask for the yes when it pushes.

## When landing costs more than before

`hb brief` prints one line when landing got dearer:

```
landing overhead: 1.7 tasks per landing and 5.7 check minutes per landed task in the last 24 hours, against 4.9 and 3.1 in the 7 days before; no landing of these 24 hours was made by the pump: hb pump --as <you> --land lands ready tasks together; hb guide landing-together
```

**When it appears.** The last 24 hours, against the 7 days before, carried at most half as many tasks per landing, or cost at least one and a half times as many check minutes per landed task. Both periods need at least 5 landings and a landed task; otherwise the brief says nothing.

**What counts as check minutes.** Everything the landings' own checks ran, failed and dropped landings too. A check that was cut off counts until its landing was closed. A landing that reused its build's checks counts 0.

**The cause it names** is the first that holds for the last 24 hours:

| Cause | What helps |
|---|---|
| This project lands by hand, on a private workflow remote | name several tasks in one `hb lane prep <task>...` |
| No landing was made by the pump | `hb pump --as <you> --land` |
| At least half the landings were full | raise [`pump.lane`](parallel.md#keeping-the-places-full) |
| The last check failed in at least a quarter of the landings that ran one | `hb lane status` names the check |
| Few tasks finish close together | `hb task next --parallel <n>` names tasks to run at once |

When a landing record cannot be read, the line says `landing overhead: unknown` and why. In a linked worktree the brief reads the main checkout's records.

**Over the weeks.** `hb metrics --by week --since <date>` gives both figures per week, `landing.tasks_per_landing` and `landing.check_minutes_per_task`, each with its number of landings, and the [Metrics view](manual/metrics.md#the-headline-tiles) shows them as two tiles ([measuring](measuring.md#what-landing-costs-each-task)).

## When to step in

Leave landings to the pump. Step in when:

- a task has to land now: `hb lane prep <task>`, `hb lane check`, `hb lane land --as <you>`;
- an [early landing](#checked-before-your-yes) is in your way: `hb lane prep` then refuses and names it. Make room with `hb lane drop`. While its check still runs, the refusal says since when: wait for the end of that check, then run `hb lane drop`. After that the pump prepares no early landing of the same tasks until the integration branch or the reviewed commit of one of them changes;
- the pump asks, in a `NEEDS COORDINATOR:` line, for a yes, a recheck or a failed check;
- the overhead line appears: do what it names.
