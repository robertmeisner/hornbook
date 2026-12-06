# Hornbook guide: Project events

Several chats can work on one project. Each one needs to learn what happened while it was closed, without taking those updates away from the other chats. The project event feed keeps what happened, and every chat reads it from a bookmark of its own.

## Event feed

The feed is `monitor/events.jsonl` in the state folder (`.hornbook/`) of the project's primary checkout, so every linked checkout of the project (`git worktree`) shares one feed and no other project sees it. hb finds the primary checkout as it does for a private workflow route, including a repository made with `--separate-git-dir` (see [Private workflow remote](tasks.md#private-workflow-remote)), and checks that it owns the repository's Git directory; when it cannot, the command is refused rather than guessing. Each line is one event: its `seq` number, its time `at` and only the fields `kind`, `state`, `previous`, `run`, `workflow`, `task`, `verdict`, `route`, `reset`, `cycle` and `detail`, each a short string (at most 200 characters), a number, `true`, `false` or `null`. Any other field, and any nested value, is dropped when the event is written, so the feed never carries a prompt, an environment value or a command line. The project's monitor writes the feed; there is no command that appends to it.

Each chat names itself as a consumer, `<host>:<name>` of letters, digits, `_` and `-` (for example `claude:chat-2`), and hb keeps its bookmark in `monitor/cursors/<host>%3A<name>.json`: the last event it saw and the byte offset after it. A read takes only the feed's bytes after that offset, and moves only that consumer's own bookmark, so one chat reading never hides an event from another. The bookmark moves only after the page has been written out, so a chat closed or a command stopped before the output arrives sees the same page again on its next read. `monitor/.gitignore` holds `*`, so the feed and the bookmarks never show in `git status` and never stop `hb release`.

```bash
hb events read --consumer claude:chat-2
hb events wait --consumer claude:chat-2
```

- `hb events read --consumer <host>:<name> [--json]` prints the events this consumer has not seen, oldest first and at most 50, one line each (`<seq> <at> <kind> <field>=<value> ...`), then `MORE: <n> unread` when more wait; read again for the next page. A consumer with no bookmark gets the last 20 events, so a new chat starts with recent context and never pages through old history. `--json` prints the events, the count still unread and the new bookmark.
- `hb events wait --consumer <host>:<name> [--max <minutes>] [--every <seconds>]` waits for new output. With a bookmark and unread events it prints them at once, as read does. A consumer with no bookmark first sets its bookmark at the feed's end and prints nothing older, so it wakes only on new output. It then checks the feed's size every `--every` seconds (10) until events arrive or `--max` minutes (30) pass, never sleeping past `--max`; an event that arrives once `--max` has passed stays unread for the next read or wait, and always ends with one `RESULT: <n> new` or `RESULT: none` line and exit 0. Run it in the background on a host that wakes you when a command ends; when it ends, act on what it printed and start it again.

A malformed consumer name, or a project whose Git common directory cannot be found (for example a folder outside Git), is refused with exit 1 and nothing written. A missing feed reads as empty, and a bookmark past the feed's end counts as none.
