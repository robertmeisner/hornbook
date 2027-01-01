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

When one file backs decisions on several tasks, name them all in one call:

```
hb task evidence APP-3 APP-4 APP-5 --file rerun.log --as claude:coordinator
```

Every named task then keeps the same files and gets its own receipt, all in one ledger commit, and the command prints each task's references in the order you named the tasks. A task named twice counts once. If one of the tasks is refused, because it does not exist or you have no role on it, nothing is written for any of them, and the refusal names that task and the reason. With `--json` the answer for several tasks is the ledger commit and one entry per task with its `id` and its `evidence`; for one task it stays `id`, `ledger` and `evidence`.

Only the task's coordinator, PO or owner, or a delegate recorded for one of those roles, may add evidence. `hb task record <id> evidence` is refused; this command is the only way to write the receipt. The receipt counts for no gate and changes no stage. Retained evidence is never deleted or replaced, and the ledger is as public as wherever it is pushed.

## Reading it back

- `hb task evidence <id>` lists the retained files; with `--json` each entry has `reference`, `name`, `bytes`, `sha256`, `actor` and `date`.
- `hb task evidence <id> --show <sha256>` prints one file's exact bytes after checking them against the digest. A digest the task has not retained exits 1.

Both are read-only and take one task.

## Limits and refusals

A file is at most 256 KiB, and one call at most 1 MiB. That limit counts each file once, however many tasks the call names. Every file is checked before anything is written, and a refusal names the file and writes nothing. These are refused:

- a missing path, or anything but a regular file (a directory or a symlink);
- content that is not valid UTF-8 text, such as a picture (see below);
- a file over 256 KiB, or a call whose files come to more than 1 MiB;
- content that the evidence scrub would change: a credential, an absolute path or an e-mail address. The refusal names the file, the line where the first such text starts and its kind, and never prints the text itself. Remove it from the file and add the file again.

These count as a credential:

- a token that starts as the known services write theirs, the text behind `Bearer`, and a name or password in front of the `@` of a link;
- the value behind `password`, `passwd`, `pwd`, `secret`, `token`, `api_key`, `api-key`, `apikey` or `credential`, also in the plural, and `:` or `=`, up to the next space. The word may also end the name of a variable, as in `GITHUB_TOKEN`;
- the value behind such a name in double quotes, as in JSON. A quoted value counts up to its closing quote, with its spaces.

These do not, and stay:

- `none` and `no`, and a number behind a plural, such as `tokens: 1200` or `max_tokens=500`. Behind a password word a number counts as a credential;
- a reference or a placeholder behind a variable such as `GITHUB_TOKEN`: a value that starts with `$`, `<` or `?`;
- in JSON an empty text, `null`, `true`, `false`, a list and an object;
- a value hb cannot tell from ordinary text: behind a name that goes on after the word, such as `AWS_SECRET_ACCESS_KEY`, behind a name in one piece, such as `githubToken`, behind "api key" written with a space, or behind no such word at all. Take such a value out yourself.

These count as an absolute path:

- a home folder (Linux, macOS or root) or a mounted drive, wherever it stands: also behind an import alias, a template or shell variable, a bracket, a colon in a `PATH` list, `file://` or an escaped line break;
- a Windows path with its drive letter, a network share and a path that starts with `~/`;
- any other path from a root with at least one folder, such as `/srv/client/plan.txt`, the route `/shop/cart` or the link `/docs/guide/tasks`: it cannot be told from a private folder.

A path ends at the first space or quote. Your home folder, the temporary folder and the current project folder are the exception: hb knows their names, so a space in one of them does not end the path. With a user name of two words, `<path>` replaces both words and the rest of the path, and the text after the path stays. That holds with either kind of slash, with doubled backslashes, with `\/` and with a backslash before the space. In any other folder, also a home folder of another computer, only the part before the space counts as the path.

hb finds your home folder in these other spellings too: directly behind a dash or an underscore, and, when it is on a Windows drive, with the drive written as `C:`, as `/c` or as `/mnt/c`, the letter small or capital. It knows only the home folders this computer reports. Your user name by itself, or a home folder written directly behind a letter or a digit, stays in the text.

This ordinary code does not, and the file is kept:

- an import alias (`@/lib/catalog`), and the rest of a path behind a variable or a bracket (`${root}/_shared/file.ts`, `$(pwd)/a/b`, `@/app/[id]/edit/page`);
- a regular expression of one word (`/save/i`);
- a route under `/api`, or with a placeholder as its second part (`/orders/:id/items`);
- a program in a `bin` folder, as in the first line of a script (`#!/usr/bin/env bash`), and `/dev/null`.

An alias, a route or a regular expression that names a home or drive folder, such as `${base}/media/logo.png`, is still refused. Notes, lessons, decision records and every other text you type into a backlog command, such as a reason or a channel, follow the same rules, but are not refused for a credential or a path. They are saved with `<secret>` or `<path>` in its place, and the command shows you a text you typed as it was saved; the texts of a decision record that hb reads from files are cleaned without a message. Only `hb task interpret` refuses an answer it would have to change. [What hb cleans out of a text you type](tasks.md#what-hb-cleans-out-of-a-text-you-type) lists the texts, and what stays as given.

Evidence is UTF-8 text only. For a picture, the task's coordinator or PO runs `hb deliverables protect <file> --task <id> --as <you>` while the task is open. That keeps a copy in the main checkout on this computer, not on the ledger, so other people do not get it with the backlog; see [protected references](runs.md#protected-references).

Every add makes the ledger larger, and every cold ledger read loads the retained files, so keep only what a decision needs.
