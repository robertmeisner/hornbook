# Hornbook guide: Evidence behind a decision

`hb task evidence` keeps the files a decision cites with the task on the ledger, under `evidence/<id>/<sha256>`.

When the coordinator, the product owner or the owner approves or accepts work, they often point to files they made while checking it, such as a rerun's output. Such files usually sit in a scratch folder that cleanup later removes. `hb task evidence` keeps chosen text files with the task on the backlog ledger, so a decision can cite them and anyone can read them later.

## Keeping a file

```
hb task evidence APP-3 --file rerun.log [--file more.txt ...] --as claude:coordinator
```

Each file is stored once per distinct content at `evidence/<id>/<sha256>` on the ledger, and one `evidence` receipt names each file's base name, byte count and sha256. The command prints one reference per file, `evidence/<id>/<sha256>` with the full lowercase digest. Cite that reference in the decision's `--channel` text, never a scratch path:

```
hb task accept APP-3 --channel "chat 2026-12-09: accepted; rerun output evidence/APP-3/<sha256>" --as claude:coordinator
```

Only the task's coordinator, PO or owner, or a delegate recorded for one of those roles, may add evidence. `hb task record <id> evidence` is refused; this command is the only way to write the receipt. The receipt counts for no gate and changes no stage. Retained evidence is never deleted or replaced, and the ledger is as public as wherever it is pushed.

## Reading it back

- `hb task evidence <id>` lists the retained files; with `--json` each entry has `reference`, `name`, `bytes`, `sha256`, `actor` and `date`.
- `hb task evidence <id> --show <sha256>` prints one file's exact bytes after checking them against the digest. A digest the task has not retained exits 1.

Both are read-only.

## Limits and refusals

A file is at most 256 KiB, and one call at most 1 MiB. Every file is checked before anything is written, and a refusal names the file and writes nothing. These are refused:

- a missing path, or anything but a regular file (a directory or a symlink);
- content that is not valid UTF-8 text (binary files are not kept);
- a file over 256 KiB, or a call whose files come to more than 1 MiB;
- content that the evidence scrub would change: a credential, an absolute path or an e-mail address. The refusal names the file, the line where the first such text starts and its kind, and never prints the text itself. Remove it from the file and add the file again.

Every add makes the ledger larger, and every cold ledger read loads the retained files, so keep only what a decision needs.
