# Hornbook guide: Removing private text from the ledger history

`hb task redact` removes text that should never have reached the backlog, such as a password, a token or a private address, from every commit of the ledger branch. Each listed string becomes a placeholder, the tasks read exactly as before, and the rewritten ledger replaces the old one on the remote.

Use it when a private string was saved in a task, a receipt or a commit message. It changes only the ledger branch (`hb/backlog`): the project's own branches, the authors, committers and dates of ledger commits, and the receipt file names stay as they were. Hornbook does not decide what is private; the person or agent running the command lists the strings.

## The command

```bash
hb task redact --strings <file> --as <coordinator or PO>
hb task redact --strings <file> --yes --as <coordinator or PO>
```

- The strings file holds one string per line. The string on line n becomes `<private-n>` wherever it appears: in task files and their paths, saved task versions, receipts, stored lists and commit messages.
- Without `--yes` the command only previews: it fetches the ledger and prints how many replacements it would make in how many files and commits. It never prints a listed string.
- With `--yes` it rewrites the head this clone last fetched, the one the preview showed, adds one ledger-wide `redaction` receipt (the actor, the counts, the replaced head and its rewritten counterpart), and pushes it with `--force-with-lease` on the old head. Then this clone's tracking ref, its last-seen ledger tip, its local `hb/backlog` branch and its `backlog/` checkout move to the new head, so `hb task verify` here reports no rewrite.
- Only the project's default coordinator or PO (`role_defaults` in the ledger's `config.yml`) may run it.

Every fingerprint that cited the old text is carried to the new text: a task's version and the name of its saved snapshot (`versions/<version>.json`), its section digests, each receipt's hash where another receipt cites it, the names of content-named stored lists (`handover-selections/` and `evidence/`), and the backlog commit ids a receipt names. After the rewrite, `hb task status <id>` shows every task at the same stage, with the same claim and open findings, and `hb task verify` reports no problem, integration fences included.

## When it refuses

Before changing anything, the command refuses:

- while any task is claimed;
- while any run in the run journal has no recorded end, such as a paused run or a finished run not yet checked with `hb run --check`, or while the journal cannot be read;
- while `backlog/` has unsaved edits;
- an empty strings file, a string shorter than 6 characters, or a string of hex digits only, which would rewrite commit ids and fingerprints;
- an actor other than the default coordinator or PO.

After rewriting and before pushing, with no ref moved, it refuses when two different old task versions, section digests, receipt hashes or paths would become one, and when the rewritten head reads differently from the old head: other ledger errors, or any task whose stage, claim or open findings changed. Listing a word the ledger itself uses, such as `reason`, is refused this way.

When the remote ledger moved after the preview, the push is refused and nothing in this clone moves. Run the preview again and then `--yes`.

## After a redaction

- **Replace a leaked secret.** Old copies may remain in other clones, in backups and on the remote host, which can keep unreachable commits for a while. Removing them there is outside this command, so treat any leaked password or token as known and replace it.
- **Other clones follow the new history.** Upgrade every other clone to a release that includes DH-2192 before running the command, and re-clone one that cannot be upgraded. Such a clone, when its last ledger tip is at or behind the replaced head, then:
  - reports the rewrite in `hb task verify` as a note naming the redaction receipt, not as a problem. A rewrite no redaction receipt records, or a tip outside the replaced history, stays a problem;
  - moves a clean `backlog/` checkout and its last-seen ledger tip to the new history at its next write, before the write reads any card;
  - refuses a write while `backlog/` holds unsaved edits, before anything is pushed, and names the edited files. Copy the edits aside, run `git -C backlog reset --hard refs/remotes/origin/hb/backlog`, reapply them to the new cards and save.

  An older release still reports the rewrite as a problem in `hb task verify`, and its `backlog/` keeps the old text, which a save could bring back: re-clone such a clone before it is used.
