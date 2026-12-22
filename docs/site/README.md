# The website of Hornbook

One page for GitHub Pages, for a person who already gives work to an AI coding agent and has not heard of Hornbook. Plain HTML and CSS, no build step, no request to another server. Once published, its address is https://robertmeisner.github.io/hornbook/.

| File | Place in the repository | What it is |
|---|---|---|
| `site/` | `site/` | The website: `index.html`, `style.css`, `img/`, `favicon.svg`, `share.png`, `404.html`, `.nojekyll`. |
| `pages.yml` | `.github/workflows/pages.yml` | The GitHub Actions workflow that checks `site/` and publishes it. |
| `check.py` | `docs/site/check.py` | Stops with an error when something is missing or does not belong on the page. |
| `sources.md` | `docs/site/sources.md` | Each statement of the page with the file and line that proves it. |
| `share.html` | `docs/site/share.html` | The source of `share.png`, the preview picture for links. |
| `README.md` | `docs/site/README.md` | This file. |

## Look at it

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Run it in the folder that holds `site/` and open `http://127.0.0.1:8000/site/`. The page follows the light or dark setting of your system.

## Check it

In the top folder of the repository:

```sh
python3 docs/site/check.py --site site   # must print "check: nothing found"
python3 docs/site/check.py --self-test   # shows that the checks find broken pages
```

It also names what it did not check. It does not open links to GitHub and does not read words inside pictures. It looks for private words only with `--private` and a program for that. This program is not part of the repository. The name of the account may stand only in the public addresses of the repository and of this website. It stays in the `og:` lines too, because the website's own address shows it anyway.

## Publish it

Only a person who may publish the repository does this.

1. Put the files in the places named above.
2. In the repository's settings, under Pages, set the source to "GitHub Actions". The other choice, "Deploy from a branch", would publish on every merge. As soon as the settings list the environment `github-pages`, look under Environments whether it accepts only the branch `main`.
3. Bring the files to `main` on GitHub. This does not put the website online, but the repository is public: from then on everybody can read the files there.
4. To publish, open the Actions tab, choose the workflow "pages", then "Run workflow" on `main`. It runs the check first and stops if the check finds something. Each later version of the page needs this step again.

The first job may only read the repository. The second may only write to Pages. The three actions are pinned to a commit.

## What to update when

| When this changes | Update this |
|---|---|
| The start message or the commands in the README's Quickstart | "Start with one message", word for word |
| What `hb init` or `hb apply` writes, downloads or prints | "What it changes" (number of files, the files in `.codex`, the entry in Codex's own settings), "Start with one message" (how to commit the files), the list "Know four things before you start" in the README's Quickstart and "What it needs" (Archon, RTK, the disk space and the time of the first setup) |
| The platforms, Node.js or the coding tools it needs | "What it needs" and the small line under the first button |
| A new test run on a Mac | "What it needs", the number of failed tests and its link |
| Who approves, reviews or accepts after a normal setup | The first paragraph, "Your part", "The agents' part" and the limit about the merge |
| `hb component`, `hb upgrade`, `hb rollback`, `hb clean` or `hb uninstall` | "Add your own rules, skills and workflows", "What it needs" and "What it changes" (Taking it out) |
| Whether `hb pump` or `hb monitor` goes on by itself, or which rules hb gives every chat | "What it changes" (Every chat, Taking it out), the limit about closing the chat, and the second point of the README's list |
| What the agents of a workflow may do, or whether they ask before a command | The limit about the agents' rights, the sentences above the start message, and the second point of the README's list |
| Spending limits, or how work on a subscription or on Codex counts | The limit about tokens and the third point of the README's list |
| Whether `hb upgrade` needs Claude Code | "What it needs" (Agent) and the fourth point of the README's list |
| A heading of the guide that a link points to | The link. `check.py` does not open links to GitHub |
| The look of `hb ui`, or the steps of `hornbook-task` | The pictures in `img/`, from demo projects only, light and dark, each at most 250 kB |
| The title or the first sentences of the page | The `og:` lines at the top of `index.html`, `share.html` and `share.png` |
| The address of the repository or of the website | All links, the start message, the clone command, the `og:` lines, `404.html`, and `SITE` and `PUBLIC` in `check.py` |

After each change, correct the line in `sources.md` and run `check.py`.

## The look, in five lines

- Purpose: read, understand in a minute, start with one message.
- The page is a register: pale green ledger paper, ruled lines, the lettering of printed forms for headings, a book face for sentences.
- Red ink is the reader's. Links, buttons and the lines that are theirs are red. What agents do is black.
- The thing to remember is one real task, line by line, with the last line open for the reader.
- Fonts come from the reader's system, so headings look a little different on Windows, macOS and Linux.
