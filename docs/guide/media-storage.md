# Hornbook guide: Storing media

Work such as video production, audio or image generation produces large files and many attempts at each one. This page says how to store and restore such media with what hb offers today, and how to keep each attempt citable as evidence.

## When to use Git LFS or plain Git

Plain Git keeps every version of every file in every clone. That suits text, scripts, settings and small media, such as icons or short samples of a few megabytes, that change rarely.

Large binary media belongs in Git LFS: video, audio masters, high-resolution images and model files, and any media that is regenerated often. Git then holds a short pointer text for each file, the content sits in the LFS store, and a checkout fetches only the versions it needs. Choose the file types for LFS in `.gitattributes` before the first large file is committed: files committed earlier stay in the plain Git history, and moving them out means rewriting that history, which every clone must then follow.

hb works with either. In a project whose files carry the `filter=lfs` attribute, `hb doctor --all` prints how many there are, how large they are together, and whether each workflow run gets a full copy of them or only their pointers.

## Restoring only the media a check needs

Every workflow run works in a worktree of its own, and by default each one checks out the content of every LFS file. With gigabytes of media that is slow, and it can take longer than a worktree is allowed to take to create. Instead, name the files the checks read in `hornbook.json`, for example `"lfs": { "needs": ["clips/checks/*.mp4"] }`: runs then get pointer files, and hb fills only the named ones before the checks. Agents in a run are told that LFS files are pointers, and which command gives the place of one they need to look at, without a copy.

How to write the list, what happens when a name or its content is missing, and the `hb doctor --all` line that shows what the setup cost are in [Restoring only the LFS files checks need](checks.md#restoring-only-the-lfs-files-checks-need). hb fetches nothing itself: the media must already be in the LFS store of the person's own checkout (`git lfs pull` there), and the runs restore it from that store offline.

## Keeping evidence citable

A generated attempt, such as a rendered clip, a voice take or an image, is evidence that a reviewer or the owner judges. A file path alone does not say which bytes were judged, because the file can be replaced by the next attempt.

So for each attempt, commit a small receipt beside the media, in the same commit: a text file that names the media path and the SHA-256 of its content, with a line on what produced it. For example, `renders/intro/attempt-03.receipt.txt`:

```text
media: renders/intro/attempt-03.mp4
sha256: 3f5a9c0e7b2d41a8c6e9f0b1d2a3c4e5f60718293a4b5c6d7e8f90a1b2c3d4e5
made by: storyboard v2, voice take 1
```

`sha256sum` (Linux), `shasum -a 256` (macOS) or `Get-FileHash` (Windows) prints the hash. For a file in Git LFS it is the same value as the `oid sha256:` line of the file's pointer, so a reviewer can match a receipt to its media without downloading the content. Give each attempt a new file name rather than overwriting the last one, so earlier attempts stay citable, and cite an attempt in task notes and findings by its receipt and the commit that holds it.

## Sparse run worktrees

A run worktree is a full copy of the project, so a run that reviews three clips still carries every other media file. A domain workflow of the project's own can narrow its run worktree to the paths it reads, with a bash node before its other steps:

```sh
node .archon/workflows/hornbook/.shared/sparse.mjs 'renders/intro/**' 'scripts/intro.md'
```

Each argument is a gitignore-style pattern, and Archon's own variables may fill them. The worktree then keeps the files those patterns match and, so that hb and the run's steps still work, every file at the project root (such as `hornbook.json`, `AGENTS.md`, `package.json` and `.gitattributes`), the `.archon/`, `.claude/` and `.agents/` folders, the whole project state folder (normally `.hornbook/`) and every file the release ledger lists. It leaves out every other tracked file, gives the kept LFS files their content from the machine's own LFS store without a download (an object missing from the store stays a pointer), and prints each pattern and how many tracked files it left out. The person's own checkout and other worktrees keep every file. No shipped workflow calls it, and a workflow that does not call it works as before.

The script refuses and changes nothing in two cases. In the project's main worktree, such as a `--no-worktree` run, it refuses, because it narrows only a linked run worktree, never the person's own checkout. And when the repository lacks `extensions.worktreeConfig = true` it refuses, because without that setting Git would write the sparse checkout into the whole repository's config; hb never sets it, so the person runs `git config extensions.worktreeConfig true` once in the project checkout.

Pair it with `lfs.needs`, or `"lfs": { "runs": "pointers" }`, in `hornbook.json` (see [Git LFS content in run worktrees](checks.md#git-lfs-content-in-run-worktrees)): the run worktree then starts with pointers, and only the media the workflow declares gets its content.

## Artifact store

Keeping every generated attempt in the repository makes every clone heavier. The artifact store keeps a large file once, under its SHA-256, beside the repository instead, so the repository needs only to hold that hash, for example in an attempt's receipt (see [Keeping evidence citable](#keeping-evidence-citable)). To review, accept and hand over a finished result that stays outside Git, follow [Results that stay outside Git](results-outside-git.md).

- `hb store put <file>` copies the file into the store and prints `sha256:<hex>`, its hash, alone on standard output. Putting the same content again keeps the one copy and marks it as freshly used; a stored copy that is damaged is replaced by the good file.
- `hb store get <hash> <dest>` writes the stored file to `<dest>`. It checks the content against the hash first and refuses a damaged copy, leaving `<dest>` as it was.
- `hb store verify [<hash>...]` checks the named files, or every stored file, against their hashes and exits non-zero naming each one that does not match.
- `hb store sources <list>` only reads: it tells which files needed to change a finished result later are still there ([Checking that you can still change it](results-outside-git.md#checking-that-you-can-still-change-it)).

A hash is written `sha256:` and 64 hex characters, or the 64 hex characters alone, in either case. A malformed or unknown hash is refused with its value named.

The store sits in the clone's Git folder, at `<git common dir>/hb-store/sha256/<first two hex>/<hex>` (`.git/hb-store/` in an ordinary clone). Every worktree of the clone, run worktrees included, shares it, and Git never commits it. It belongs to this clone on this machine: another clone or machine has a store of its own. It is not the user store under `HB_HOME` (see [the user store](overview.md)), and `hb clean` and `hb uninstall` leave it alone.

## Pruning the store

The store grows with every attempt you put into it. `hb store prune` removes only the stored files that nothing in Git names, never a file only because it is old.

- `hb store prune` lists every stored file on a line of its own and removes nothing: `keep <hash> cited by <ref>:<path>` names one branch or tag and file that mentions its hash, `keep <hash> recent` marks a file nothing mentions that was put in the last 7 days, and `remove <hash> <bytes>` marks one it would remove.
- `hb store prune --yes` works out the same list and removes exactly its `remove` files, printing `removed <hash>` for each. A file put again while it runs is kept.

A file counts as mentioned when its 64 hex characters appear, in any case and with or without `sha256:`, in a tracked text file at the tip of a ref under `refs/heads` (the backlog ledger branch and its receipts included), `refs/remotes`, `refs/tags` or `refs/hb/workflow` (a private workflow route's copies of the ledger and task branches). Only the tips count: a hash named only in earlier history, in a stash, under another ref namespace such as `refs/notes`, in a binary file or outside Git (in run artifacts, say) does not keep its file. The 7-day window keeps a file put but not yet committed; putting a file again restarts its window. A broken ref, one Git cannot read, stops the prune, naming the ref, and nothing is removed.
