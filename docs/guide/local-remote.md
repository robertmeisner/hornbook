# Hornbook guide: local remotes

This page says where the local remote that `hb init --local-remote` makes lives, how to move a checkout and re-adopt its bare, and which copies share Git LFS data.

## Where the local remote lives

A project with no hosting service can keep its shared copy in a bare repository that `hb init --local-remote --as <host>:<name>` makes on the same machine ([Install and initialise](getting-started.md#install-and-initialise)). The folder is `remotes/<folder name>-<first 8 hex of the sha256 of the absolute checkout path>.git` under the user store ([User store](overview.md#user-store)), for example `~/.hornbook/remotes/game-5431288f.git` for a checkout at `/srv/game`. The name follows the checkout path, not the repository: the same repository checked out at another path, or reached through a symlinked spelling of its path, gets another name.

On Windows, Hornbook checks the project root during local setup and the checkout when choosing the workflow remote. It accepts differences in drive letter case, folder case or slash direction only when Windows confirms that both paths identify the same directory. The primary checkout chooses the workflow remote for linked worktrees. If Hornbook cannot verify which repository owns the checkout, it refuses to choose a route. By the time `hb init --local-remote` reports a routing warning, it may already have created `origin`.

`hb doctor --all` prints one `origin:` line beside the `remotes` line, and `hb doctor --json` the same data as `localRemote` (`status`, `actual`, `canonical`). On a private workflow route the text line says instead whether a push to `origin` is off in this clone ([Pushing to origin on a private route](origin-push.md)), and `localRemote` stays as described here:

| Status | Meaning |
|---|---|
| `managed` | Every fetch and push URL of origin is exactly the folder `hb init --local-remote` makes for this checkout path. |
| `other-path` | Origin is one bare repository under the store's `remotes/` made for another checkout path: this checkout was moved or renamed, or it is a clone of another project's local remote. |
| `unmanaged` | Origin is one URL elsewhere: a bare outside the store, another folder or a hosted URL. |
| `ambiguous` | Origin has several URLs, a push URL that differs, a matching `insteadOf` or `pushInsteadOf` rule or a remote helper, or cannot be read. |
| `none` | The project has no origin. |

`actual` is origin's folder, or nothing for a hosted URL, so a URL's credentials never reach the line; `canonical` is the folder `hb init --local-remote` makes for this checkout path. The line puts a colon after the status word, and for a hosted URL it names neither origin's folder nor the canonical folder: it reads `origin: unmanaged: a hosted URL, not a local remote made by hb init --local-remote; ...`. Doctor prints no size or LFS object count, to stay quick; the commands in [Git LFS data](#git-lfs-data-checkouts-worktrees-clones-and-bares) measure them.

## Moving or renaming a checkout

Moving or renaming the checkout folder keeps:

- the origin URL, which still names the old bare folder;
- the bare's branches, tags and commits;
- the bare's Git LFS objects, and the checkout's own `.git/lfs/objects`, which moves with it.

It changes:

- `hb doctor --all` reads `origin: other-path`, naming the old bare and the new canonical folder and pointing here;
- `hb upgrade` no longer pushes the activation: it prints `origin push: <old folder> is not the local bare repository hb init --local-remote makes; nothing was pushed` and the [steps to reach integration](updating.md#upgrade-readiness).
- `hb uninstall --all` treats origin as another origin: it keeps the folder and prints `git push origin --delete <branch>` lines instead ([Taking it out again](uninstall.md#taking-it-out-again));
- `hb clean` still treats any folder under the store's `remotes/` as the local remote, so it still removes merged `hb/` branches there.

hb never moves, renames or deletes a bare repository and never changes a remote URL itself.

## Re-adopting a moved local remote

hb keeps no record of which checkout made a bare folder. The only ownership proof it has is that origin is exactly the canonical folder, and a clone of another project's local remote looks the same as a moved checkout. To make a moved checkout's bare its own again, give the bare the canonical path:

1. Check that no other checkout's origin names the old folder. For each other checkout of this repository on the machine, run `git -C <checkout> remote get-url --all origin`. If one names the folder, it belongs to that checkout: stop and leave it as it is.
2. Check that the canonical folder `hb doctor --all` names does not exist yet: `ls <canonical folder>` fails.
3. If the project has [notes with other projects](coordinator-note.md#notes-to-another-project), run `hb start` in it now, while origin still works: hb finds them by the folder or by origin, and this saves the new folder before origin changes too.
4. Move the bare there: `mv <old folder> <canonical folder>`.
5. Point origin at it: `git remote set-url origin <canonical folder>`.
6. Run `hb doctor --all`: it reads `origin: managed`, and `hb upgrade` and `hb uninstall --all` treat the folder as this project's local remote again.

Any other checkout that cloned the old folder keeps naming it; point it at the new folder with the same `git remote set-url` in that checkout.

## A bare outside the store

A bare kept on another disk, or anywhere outside the store's `remotes/`, reads `unmanaged`. hb treats it as any other origin: `hb upgrade` never pushes its activation there, `hb uninstall --all` never deletes the folder, and `hb clean` keeps its `hb/` branches (`origin is not the local remote`). Moving the bare into the store by hand under another name does not make it managed either; only the canonical folder does.

`hb init` does not warn that such an origin could be public. When every push URL of origin reaches a bare repository on this machine, it prints one line naming the folder instead: `origin is a bare repository on this machine: <folder>. Hornbook keeps the hb/backlog ledger and hb/task/* branches there, as on any origin.` A hosted URL, a network share (a path starting with `//` or `\\`, or a `file://` URL with a host), a checkout that is not bare, a push URL hb cannot read, or one such target beside the local bare keeps the warning `warn: origin could be public`. A network drive mounted as a local path, such as an NFS mount or a mapped drive letter, reads as local, so `hb init` names it with the neutral line; check who can reach such a folder yourself.

## Git LFS data: checkouts, worktrees, clones and bares

Which copies share the large media and which hold a second full copy:

- **The checkout and all its Git worktrees share one LFS store**, the checkout's `.git/lfs/objects`. That includes every run's worktree and the checkouts hb makes for baseline checks and integration ([Projects that use Git LFS](getting-started.md#projects-that-use-git-lfs)). `git lfs env` in any of them names that folder as `LocalMediaDir`.
- **The bare has its own LFS folder**, `<bare>/lfs/objects`, filled by the Git LFS pre-push hook on every push, `hb init --local-remote` included, unless `GIT_LFS_SKIP_PUSH=1` is set for that push. On the same disk as the checkout, where that disk allows hard links, Git LFS links the files instead of copying them: both folders name the same data, and it takes the space once. On another disk, or on one without hard links, such as exFAT, the bare holds a second full copy.
- **A clone of the bare has its own LFS store** in its own `.git/lfs/objects`, filled from the bare when it checks out LFS files or runs `git lfs fetch`. The same rule holds: shared with the bare on one disk with hard links, a full copy otherwise.

So a project with a local remote on its own disk normally keeps its LFS objects once, and one with the remote on another disk keeps them twice, plus once more per clone there. Deleting one of two folders that share their files frees almost nothing, and the other keeps every file. `du` counts a shared file once when one command names both folders, and in each of them when you ask for them one by one. Measure with:

```
du -sh .git/lfs/objects                        # the checkout's LFS store, shared by its worktrees
find .git/lfs/objects -type f | wc -l          # its object count
du -sh <bare folder>/lfs/objects               # the bare's LFS folder, shared files counted in full
du -sh .git/lfs/objects <bare folder>/lfs/objects # both: a small second figure means the files are shared
du -sh <bare folder>                           # the bare in total
find <bare folder>/lfs/objects -type f | wc -l # the bare's object count
git count-objects -vH                          # the checkout's Git objects, without LFS
```
