# Links

The Links layout of the Tasks view draws every task of the project and the links the ledger records between them. The Tasks view opens on it at `/p/<project>/tasks` (`?links=1` still names it), and the Board, List and Links switch comes back to it; the old Connections address leads there. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

## The links diagram

### What it shows

Each task is a card in a column for its [stage](glossary.md#stage); the column names the stage, so the card does not. A card shows its id, with `run in progress` or `waits on a decision` beside it when a run works on the task, its title on up to two lines, and its condition in muted grey. Lines join the cards: parent and child (muted, solid), depends on or blocks (dashed, in the ink text colour, which stands for no state) and related (dotted, in the accent colour), as the legend above the diagram shows. The `depends on` and `blocks` labels sit on a halo of the card colour, so a line passing under one never crosses its letters. Finished tasks are hidden by default, with a line that counts them.

### The rule

The cards and lines come from one read of the backlog ledger at the page's revision: a child names its parent with `parent_task_id`, a task lists what it waits for in `dependencies` and what it relates to in `references`. A link to a task that is not on the ledger is not drawn and is named above the diagram. The run states come from hb's own list of the runs in progress, the one the Workflows view reads, so no console is needed; when that list cannot be read, a warning names it and the cards carry no run text. A selected task lights its whole path, including the finished tasks on it as compact cards labelled `Done` or `Closed` beside their id; `?done=all` draws every task.

### How to use it

Click a card to light its parents, children, dependencies and the tasks that wait for it, and use the Open link above the diagram to open its page. Drag to pan, zoom with the buttons and use Fit to see everything again. Follow a dependency line backwards to find what blocks a task.
