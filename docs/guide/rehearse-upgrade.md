# Hornbook guide: Rehearse an upgrade in a scratch clone

To try an upgrade before doing it for real, run it in a throwaway clone of your project with its own Archon home and its own user store. Your operating checkout, your `~/.archon` and your user store are never written, and the whole rehearsal is removed at the end.

**The layout.** One new `hb-` folder under the system temporary folder holds three sibling folders: `clone` (a clone of the integrated commit, checked out detached), `archon-home` (the scratch `ARCHON_HOME`) and `hb-home` (the scratch `HB_HOME`, the parent of the scratch user store). `ARCHON_HOME` is the base every Archon engine home lives in, and `HB_HOME` is the parent hb puts the user store in; see [Engines and their homes](models.md#engines-and-their-homes) and [User store](overview.md#user-store).

**The recipe.** Run it in a new shell and close that shell at the end, so the two variables do not outlive the rehearsal. `PROJECT` is your operating checkout and `origin/main` stands for your integration branch.

```bash
PROJECT=/path/to/your/checkout
REAL_ARCHON="${ARCHON_HOME:-$HOME/.archon}"     # your own homes, for the isolation check
REAL_STORE="${HB_HOME:-$HOME}/.hornbook"        # or .dev-harness, if that is your store
# 1. One scratch folder with three siblings: the clone and the two homes.
S=$(mktemp -d "${TMPDIR:-/tmp}/hb-rehearse-XXXXXX")
touch "$S/started"
COMMIT=$(git -C "$PROJECT" rev-parse origin/main)
export GIT_LFS_SKIP_SMUDGE=1                    # only for a project that uses Git LFS
git clone --no-checkout "$PROJECT" "$S/clone"
git -C "$S/clone" fetch --no-tags origin "$COMMIT"
git -C "$S/clone" checkout --detach "$COMMIT"
mkdir "$S/archon-home" "$S/hb-home"
# 2. Point both homes at the scratch folders.
export ARCHON_HOME="$S/archon-home" HB_HOME="$S/hb-home"
cd "$S/clone"
# 3. Seed the pinned tools and the active release's providers into the scratch homes.
hb sync
# 4. Rehearse the upgrade and read the result.
hb upgrade <component>
hb doctor
# 5. Check that your own homes were not written: this prints nothing.
find "$REAL_ARCHON" "$REAL_STORE" -newer "$S/started" -print
# 6. Remove the rehearsal.
cd /
rm -rf "$S"
```

In a clone of Hornbook's own source checkout, use the clone's own `node bin/hb.mjs` in place of `hb` (`node bin/hb.mjs sync`, `node bin/hb.mjs upgrade <component>`, `node bin/hb.mjs doctor`): a shared hb refuses those commands in a source checkout. `hb sync` downloads the pinned tools into the scratch user store and registers the providers, so it needs the network once per rehearsal. Do not commit or push in the clone: its `origin` is your operating checkout.

**The isolation check.** Step 5 lists every file in your Archon home and user store changed since the rehearsal started; an empty list shows the rehearsal stayed in its folder. Another project's run on this machine may write there at the same time, so run the rehearsal while your other hb work is idle, or check that each listed file belongs to that other work.

**`--no-probe` and providers.** `hb upgrade <component> --no-probe` skips only the Archon probes that run after an upgrade activates; it does not skip workflow validation, which stays a gate. Validation copies the candidate's providers from the engine home of the candidate's Archon version into the disposable Archon home it validates in, while `hb sync` registers them only in the engine home of the active release's Archon version. The two homes are the same only while the Archon pin stays, so this recipe covers an upgrade that keeps the Archon pin. With an empty or unseeded scratch home, `hb upgrade` leaves out the warnings about the providers it registers after the activation, while `hb validate` fails for every workflow because Archon reports the provider as not installed.

**A change of the Archon pin.** Follow the Archon order in [Keeping the harness up to date](updating.md#keeping-the-harness-up-to-date) (build, install without activating, activate, `hb sync`, `hb doctor`, validate) in the same scratch layout: the same `hb-` folder, clone and two homes, with steps 3 and 4 above replaced by that order, then the isolation check and the clean-up.

**What `hb doctor` shows in a scratch clone.** These lines are expected there and are no fault of the upgrade:

- The workflows row reads `not pushed: <origin branch> has <old release>`: the activation lives only in the clone, and its origin, your checkout, still holds the old release.
- The backlog reads `backlog unavailable: <reason>` when the clone cannot read the backlog ledger.
- The claims then read `claim release comparison unavailable: backlog unavailable`.
