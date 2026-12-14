# Hornbook guide: Open GitHub issues in hb brief

`hb brief` has an `issues` section that lists the open issues of the project's GitHub repository that no task covers yet, so an issue someone opens reaches the coordinator at the next brief without anyone passing it on.

The section only reads: it files, links, labels, comments on and closes nothing. `hb intake github` stays the way to file labelled issues as idea tasks.

**What it shows.** Right after the backlog lines, for example:

```
issues
  open issues no task links: 2 of 14
  #233 Pump stops after a refused landing (opened 3h 10m)
  #231 Brief text cut on a narrow terminal (opened 26h 05m)
```

- The first line counts the uncovered issues against all open ones (`none of 14` when every one is covered).
- Then the uncovered issues, newest first, at most five, each with its number, title and age. More than five end with `and <m> more: gh issue list`.
- A title is shown on one line: control characters and line breaks become a space, and a title longer than 80 characters is cut with `…`.
- Under `--json` the part is `issues`: `{ open, unlinked: [{ number, title, url, createdAt }] }` with every uncovered issue, or `{ unavailable }`.

**When an issue counts as covered.** A task of any stage, DONE and CLOSED included, covers an issue when its file on the backlog ledger (at the brief's ledger commit) holds the issue's URL, as `hb task intake` records it in `Source:`, or when its title names the issue as `#<n>` or `issue <n>` (a whole number, any case).

**The read.** `hb brief` runs `gh issue list --repo <owner/name> --state open --limit 100 --json number,title,url,createdAt` in the project folder, where `<owner/name>` comes from the `origin` remote. The read starts before the rest of the brief and runs beside it, and gh is ended after 5 seconds, so a slow or hung GitHub delays the brief by at most that. A project with more than 100 open issues sees the newest 100.

**Quiet cases.** The brief shows no `issues` section, and its JSON has no `issues` key, when:

- the `origin` remote is not a github.com address: an `https://github.com/` address counts, and so does an SSH address of github.com, in its short `git` user form or its `ssh://` form; gh is then never started;
- the gh program is not installed;
- the brief runs with `--no-fetch`, which reads nothing from the network.

**When it cannot be read.** When gh runs but fails (for example it is not signed in), does not finish within 5 seconds or prints no list of issues, the section is one line `unavailable: <reason>`. When the brief cannot read the backlog ledger or the task titles, it says `unavailable: task ledger: <reason>`. The rest of the brief still prints.
