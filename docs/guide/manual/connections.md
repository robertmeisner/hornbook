# Links

Links shows how the tasks of the project hang together: which one waits for which, and which belong to one bigger task. Pick a card to light everything it depends on and everything that waits for it.

Local projects open Tasks on Links. Remote backlogs open in [List](tasks.md). Find Links for a local project at `/p/<project>/tasks` (`?links=1` still names it); the Board, List and Links switch comes back to it, and the old Connections address leads there. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

## The links diagram

### What it shows

Each task is a card in a column for its [stage](glossary.md#stage); the column names the stage, so the card does not. A card shows its id, with `run in progress` or `waits on a decision` beside it when a run works on the task, its title on up to two lines, and in muted grey what comes next and who does it; a paused task says since when and as much of the reason as fits. Lines join the cards: parent and child (muted, solid), depends on or blocks (dashed, in the ink text colour, which stands for no state) and related (dotted, in the accent colour), as the legend above the diagram shows. The `depends on` and `blocks` labels sit on a halo of the card colour, so a line passing under one never crosses its letters. Finished tasks are hidden by default, with a line that counts them.

### The rule

The cards and lines come from one read of the backlog ledger at the page's revision: a child names its parent with `parent_task_id`, a task lists what it waits for in `dependencies` and what it relates to in `references`. A link to a task that is not on the ledger is not drawn and is named above the diagram. The run states come from hb's own list of the runs in progress, the one the Workflows view reads, so no console is needed; when that list cannot be read, a warning names it and the cards carry no run text. A selected task lights its whole path, including the finished tasks on it as compact cards labelled `Done` or `Closed` beside their id; `?done=all` draws every task.

### How to use it

Click or tap a card to light its parents, children, dependencies and the tasks that wait for it, then click it again, anywhere on the card, to open its page. A click on the empty ground puts the light out. With the keyboard, Enter on a card opens its page. Drag to pan, zoom with the buttons and use Fit to see everything again. When you come back, the diagram shows the part you moved to, unless it has another size by then or the chosen card is not in that part. Follow a dependency line backwards to find what blocks a task.
