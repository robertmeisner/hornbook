# Hornbook guide: Pushing to origin on a private route

When a project keeps its plans and unfinished work on a private remote, Hornbook turns off pushes to the public `origin` in each clone, so a hasty `git push` publishes nothing. This page says what is set, how the owner publishes and how to undo it.

**What hb sets.** In a clone whose project names a [private workflow remote](getting-started.md#a-private-workflow-remote) that the clone has, hb gives `origin` a push address that leads nowhere: the Git setting `remote.origin.pushurl`, in the clone's own `.git/config`, which its linked worktrees share. `git push origin main`, and a plain `git push` on a branch that tracks `origin`, then stop with an error, and Git shows hb's address in it: `https://only-the-owner-publishes-to-origin.invalid/...`. `git fetch origin` and `git pull` work as before.

`hb apply`, `hb sync` and `hb upgrade` set it, so an existing project gets it with the next of them. The command that sets it says so in one line on stderr. Nothing changes when:

- `hornbook.json` is missing or cannot be read;
- the clone lacks the private remote, or hb cannot use it;
- `origin` already has a push address somebody else set; hb never replaces it;
- hb may not write Git settings, for example in a sandbox. The command goes on.

**Pushing your own work.** A push of your branch can leave integration unchanged. For setup and activation, [deliver only the reviewed changes to the private integration branch](getting-started.md#commit-and-push). Keep working branches on the private remote. With `-u` the branch tracks it, and from then on a plain `git push` goes there:

```bash
git push -u hb-private <branch>
```

**How the owner publishes.** The owner names the address of `origin` instead of its name, in Bash or PowerShell:

```bash
git push "$(git remote get-url origin)" <commit>:refs/heads/<branch>
git fetch origin      # a push to an address does not move origin/<branch> here
```

[What may reach origin](getting-started.md#a-private-workflow-remote) says what may be published. [hb cut](cut.md) prints its tag push in the same form while hb's address is set.

**Whether it is on.** On a private route the `origin:` line of `hb doctor --all` says for this clone whether pushing to `origin` is off and, when it is not, why and what to do. `hb doctor --json` holds the same as `originPush` (`state`, `alias`), which is null on the default route.

| State | Meaning |
|---|---|
| `off` | A push to `origin` by name goes nowhere. |
| `unset` | `origin` has no push address of its own, so a push publishes. Run `hb sync`. |
| `unresolved` | The private remote is missing here or cannot be used. Add or correct it, then run `hb sync`. |
| `other` | The clone has a push address or URL rewrite of its own for `origin`, which hb leaves as it is. |

**Undoing it.** hb takes away only its own address:

- when `workflowRemote` is no longer in a readable `hornbook.json`, at the next `hb sync`, `hb apply` or `hb upgrade`;
- at `hb uninstall` in the main checkout. In a linked worktree `hb uninstall` leaves it, since the other worktrees still use it.

By hand, `git config --unset remote.origin.pushurl` removes it until the next of those commands. To keep pushes to `origin` open in one clone, set a push address of your own: `git remote set-url --push origin "$(git remote get-url origin)"`.

**What it does not stop.** It guards against haste, not intent: a push to the full address still publishes. It neither finds nor removes private work that is already public.
