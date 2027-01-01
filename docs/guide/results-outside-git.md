# Hornbook guide: Results that stay outside Git

Some results stay outside Git on purpose, such as a film, a render or a private text. This page shows how to review, accept and hand over exactly the file that was finished: hb keeps a copy of it, and a small text file in Git names that copy by its content.

When a run made the file and declared it, `hb deliverables` already keeps it and you need nothing from this page (see [Workflow deliverables](runs.md#workflow-deliverables)). Use this way when the file was made outside a run, or when a tracked text must name it for review and acceptance.

In the examples the finished file is `../finished/intro-film.mp4`, in a folder beside the project, and `<hash>` stands for the whole `sha256:...` text that `hb store put` prints; the 64 characters after `sha256:` alone work too. Run the commands in the project's folder.

## Keeping the file

```sh
hb store put ../finished/intro-film.mp4
```

This copies the file into the project's [artifact store](media-storage.md#artifact-store) and prints one line, its hash: `sha256:` and 64 characters worked out from the content. Another content gives another hash. The original is only read. From here on the stored copy is the result: it is what people review, accept and hand over, whatever happens to the original.

### When the source folder is read-only

Sometimes the folder that holds the results, or the whole source checkout, may not be written to. Then make a small repository of its own in another place, for the text files and the tasks only, and set hb up there: `hb init --local-remote` serves a repository without a hosting service ([Install and initialise](getting-started.md#install-and-initialise), [local remotes](local-remote.md)). Run every command of this page in that repository. The copies then sit in its Git folder, and nothing is written to the source folder.

## Naming it in a tracked text file

Give the result an alias, a short name that says what it is, and write it with the hash into a small text file, here `results/intro-film.txt`:

```text
result: intro-film
sha256: 3f5a9c0e7b2d41a8c6e9f0b1d2a3c4e5f60718293a4b5c6d7e8f90a1b2c3d4e5
made by: final cut, version 3
```

Use the alias and the hash everywhere, also in tasks and commit messages, and never the folder the original lies in: that path can be private, and it does not say which content was meant. This is the [receipt for media kept in Git](media-storage.md#keeping-evidence-citable) with an alias in place of the path.

Commit the text file as part of the task that delivers the result:

```sh
git add results/intro-film.txt
git commit -m "Name the finished intro film by its content"
```

Git then holds the text, never the film. Review, landing and acceptance work on that text as on any other change. A new version of the film gets a new hash in the text file, and so a new review.

## Reviewing it

A review of the change alone sees only the text file. So say in the task that somebody has to open the result, for example as an acceptance criterion:

```text
The intro film plays to its end with sound. Check: fetch the result intro-film with hb store get and the hash in results/intro-film.txt, and open the fetched file, never the original.
```

When only a person can judge the result, such as by watching a film, start the line with `after-landing:`. The build then leaves it to the owner, who makes the check before accepting ([how the marker works](tasks.md#the-fields-of-a-task)):

```text
after-landing: watch the intro film to its end, from a file fetched with hb store get and the hash in results/intro-film.txt.
```

The reviewer takes the hash from the text file, fetches the result into a folder outside the project, so that it is not committed by accident, and opens the fetched file:

```sh
mkdir ../review
hb store get <hash> ../review/intro-film.mp4
```

`hb store get` checks the content first. It writes exactly the bytes that were put in, or refuses and writes nothing. Never review the original: it may have changed since. Fetch to a new file name each time, because an editor or player may have changed the file fetched before. A step of a run writes to its own artifacts folder instead of `../review`.

## Accepting it

The owner also opens a file that `hb store get` wrote with the hash from the text file, never the original. Right before accepting, check that the stored copy is still there and whole:

```sh
hb store verify <hash>
```

It prints `ok` and the hash. This looks only at the stored copy, not at the original: it still says `ok` after the original was changed or deleted.

**Do not accept when it fails.** `damaged` means that the stored copy changed, and `unknown hash` that there is none. The way on is the same for both:

1. Put the same file again with `hb store put`. This also replaces a damaged copy.
2. Compare the hash it prints with the one in the committed text file. The same hash means the same file: run `hb store verify <hash>` again and go on once it prints `ok`.
3. Another hash means another file, such as an original that was edited since. Do not accept it under the old hash. Find the right file, or name the new one in the text file and have it reviewed.

Then record the decision with the alias and the hash in `--channel`. The owner types it:

```sh
hb task accept APP-1 --channel "accepted: intro-film <hash>" --as human:you
```

Or the task's coordinator, an agent, records what the owner said in the chat:

```sh
hb task accept APP-1 --person human:you --words "<their exact words>" --source "<where and when>" --channel "accepted: intro-film <hash>" --as claude:coordinator
```

The text of `--channel` appears in the task's Final Summary, so the task itself shows which file was accepted. In the second form the person's words and their source stand beside it; without `--channel`, only those would. When `hb deliver` printed an accept command with `--expect-version` and other values, keep those and put the same text in its `--channel`. A project that keeps no quotations gives `--summary` in place of `--words` ([turning quotations off](handover-summary.md#turning-quotations-off)). Who may accept is in [A task from idea to done](tasks.md#a-task-from-idea-to-done).

## Handing it over

Hand over a file that `hb store get` wrote with the accepted hash, never the original:

```sh
mkdir ../handover
hb store get <hash> ../handover/intro-film.mp4
```

Send that file in your own way; hb uploads nothing. Give the hash with it, so the person who gets it can compare: `sha256sum` (Linux), `shasum -a 256` (macOS) or `Get-FileHash` (Windows) prints the same 64 characters for the same file.

## Checking that you can still change it

A finished film still opens when a script, a model or a helper it was made with got lost in a move, and you notice only when you want to change it. If you will want to go on editing a result, keep a short list of those files in Git, next to the text file that names the result. After a move one command tells whether they are all still there. hb does not find these files for you: the list is as complete as you make it. Nor does it copy them, so back them up in your own way.

In this example the film was made in the folder `../work`, and the list is `results/intro-film.sources.json`:

```json
{
  "result": { "name": "intro-film", "sha256": "<hash>" },
  "files": [
    { "role": "script", "folder": "work", "path": "scripts/cut.py", "sha256": "<hash of cut.py>" },
    { "role": "helper", "folder": "work", "path": "lib/titles.py", "sha256": "<hash of titles.py>" }
  ],
  "rebuilt": "Kim rebuilt the film from these files; picture and sound were the same."
}
```

- `name` is the alias of the result, and its `sha256` the hash from the text file.
- `role` says in your own words what a file is for.
- `folder` is a short name you choose for the folder the file belongs to. Where that folder lies on a computer is never written down, and the report does not print it either.
- `path` leads to the file inside that folder, always written with `/`. Two entries may not lead to one file; names that differ only in upper and lower case, or in the way a computer stores an accented letter, count as one.
- `sha256` is the file's hash, which the programs named under [Handing it over](#handing-it-over) print. Write `unknown` when you do not have it, never a guess.
- `rebuilt` is optional: one line that says who made the result again from these files and what was tried. Leave it out when nobody did.

Write each field once in its block. hb refuses a list in which one stands twice, because the files under the first would go unreported.

Commit the list. Say the folder was then moved to `../archive/work`. Give each folder name its present place with a `--folder` of its own, as a full or a relative path. Many shells do not replace a `~` after `work=`, and hb then refuses it.

```sh
hb store sources results/intro-film.sources.json --folder work=../archive/work
```

```text
result intro-film: whole
script work/scripts/cut.py: unchanged
helper work/lib/titles.py: unchanged
rebuild: Kim rebuilt the film from these files; picture and sound were the same.
```

The command only reads. It ends with exit code 0 when the result is whole and every file is unchanged, else with 1. Had the helper been lost in the move, its line would read `helper work/lib/titles.py: missing`, and the other lines would stay as they are.

| The report says | What it means | What to do |
|---|---|---|
| `whole` | The stored copy of the result has the content the list names. | Nothing. |
| `damaged`, or `missing` for the result | The stored copy changed, or this clone has none. | Put the file into the store again, as under [Accepting it](#accepting-it). On another computer see [Limits](#limits). |
| `unchanged` | The file is there with the content the list names. | Nothing. |
| `changed` | A file is there with another content. | Find the version the result was made with. Change the hash in the list only when you know that the new content makes the same result. |
| `missing` for a file | No file is there, or only a link that no longer leads to one. | Bring it back from the old place or a backup. |
| `unknown` | The reason stands beside it: the hash was never recorded, the file cannot be read, or its folder got no `--folder`. | Settle the reason. Until then, do not count on the file. |

The rebuild line repeats what the list says, or says that nobody tried. hb rebuilds nothing and cannot tell whether the text is true. A path that leads out of its folder, also through a link, is refused before any of the files is read.

## Limits

- **hb does not stop a wrong acceptance.** `hb task accept` does not look at the file, so it does not refuse when the file has changed or is missing. The check before accepting is yours.
- **Disk space.** The stored copy takes the file's full size on disk, beside the original.
- **One clone on one computer.** The copy belongs to the clone it was put into, with all its worktrees, and goes when that clone is deleted. Git does not carry it along: a push, a fetch or a new clone brings only the text file.
- **Another computer** needs the file itself. Bring it there in your own way, put it into the store of the clone there with `hb store put`, and compare the printed hash with the text file.
- **Pruning.** `hb store prune --yes` may remove a copy when no tracked text file at the tip of a branch or tag names its hash and it was last put more than 7 days ago. So commit the text file within that time, and keep it on a branch or tag for as long as you need the copy. The task counts too once it names the hash, because the backlog is a branch of its own ([Pruning the store](media-storage.md#pruning-the-store)).
