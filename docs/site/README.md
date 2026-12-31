# The website of Hornbook

One page for GitHub Pages, for a person who already gives work to an AI coding agent and has not heard of Hornbook. Plain HTML and CSS, no build step, no request to another server. Once published, its address is https://robertmeisner.github.io/hornbook/.

| File | Place in the repository | What it is |
|---|---|---|
| `site/` | `site/` | The website: `index.html`, `style.css`, `img/`, `favicon.svg`, `share.jpg`, `404.html`, `.nojekyll`. |
| `pages.yml` | `.github/workflows/pages.yml` | The GitHub Actions workflow that checks `site/` and publishes it. |
| `check.py` | `docs/site/check.py` | Stops with an error when something is missing or does not belong on the page. |
| `sources.md` | `docs/site/sources.md` | Each statement of the page with the file and line that proves it. |
| `share.html` | `docs/site/share.html` | The source of `share.jpg`, the preview picture for links. |
| `README.md` | `docs/site/README.md` | This file. |

## Look at it

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Run it in the folder that holds `site/` and open `http://127.0.0.1:8000/site/`. The page is dark for everybody, like the app in its Dark theme.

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
| What `hb init` or `hb apply` writes, downloads or prints | "What it changes" (number of files, the files in `.codex`, the entry in Codex's own settings), "Start with one message" (how to commit the files), the README's point on several hundred files under "The small print, in large print", the closed part "What the agent does next, and what changes in your project" of its Quickstart, and "What it needs" (Archon, RTK, the disk space and the time of the first setup) |
| The platforms, Node.js or the coding tools it needs | "What it needs" and the small line under the first button |
| On which systems the whole test suite must pass before a version is published | "What it needs" (Computer), the small line under the first button, the first sentence of the README's Quickstart, and the line on platforms in the closed part "Run the commands yourself instead" there |
| Who approves, reviews or accepts after a normal setup | The first paragraph, "Your part", "The agents' part", and "Finished work arrives by itself" |
| `hb component`, `hb upgrade`, `hb rollback`, `hb clean` or `hb uninstall` | "Add your own rules, skills and workflows", "What it needs" and "What it changes" (Taking it out) |
| Whether `hb pump` or `hb monitor` goes on by itself, or which rules hb gives every chat | "What it changes" (Every chat, Taking it out), "Work goes on without you", "Your other chats change too" in the README's Quickstart, and its point on several hundred files under "The small print, in large print" |
| What the agents of a workflow may do, or whether they ask before a command | "No clicking “allow” all day", the sentences above the start message, and the README's point "The agents can do what you can do on this computer" under "The small print, in large print" |
| Spending limits, or how work on a subscription or on Codex counts | "You set the budget", the README's point "The spending limit may not cover you" under "The small print, in large print", and step 4 of the closed part "What the agent does next, and what changes in your project" of its Quickstart |
| Whether `hb upgrade` needs Claude Code | "What it needs" (Agent) and "Updates need Claude Code" in the README's Quickstart |
| How a second, private workflow remote is set up, or what goes there | "Your tasks stay in your Git", step 2 and "Run the commands yourself" in "Start with one message", and in the README's Quickstart step 3 of the closed part "What the agent does next, and what changes in your project" and the point on your Git remote below the commands |
| A heading of the guide that a link points to | The link. `check.py` does not open links to GitHub |
| The look of `hb ui`, or the steps of `hornbook-task` | The pictures in `img/`: run `node scripts/product-pictures.mjs`, as the next part says. The README shows the two `live-*` files |
| How a task is checked, what saves tokens, or the share of the cache | "A thorough process that saves tokens". Its row in `sources.md` says how the share was counted |
| The colours of the Dark theme, `DARK` in `src/ui-shell.mjs` | The same names in `:root` of `style.css`, which `test/site.test.mjs` compares, then the values in `404.html` and `share.html`, and `share.jpg` |
| The title or the first sentences of the page | The `og:` lines at the top of `index.html`, `share.html` and `share.jpg` |
| The address of the repository or of the website | All links, the start message, the clone command, the `og:` lines, `404.html`, and `SITE` and `PUBLIC` in `check.py` |

After each change, correct the line in `sources.md` and run `check.py`.

## Take the pictures of the app anew

```sh
node scripts/product-pictures.mjs
```

One call takes every picture of the app for the website and the README, in the Dark theme, each at most 250 kB. It needs the headless browser that the drawn tests use. It starts hb ui over a made-up project, so nobody's name, folder or real work can get into a picture. A folder as argument puts them there instead, to compare first. Open each new picture before you commit it: the text must be readable, no word cut off, and no error message in sight. Then correct the text for people who cannot see it (`alt`) and the caption where the picture now shows something else. `test/site.test.mjs` fails when the script or a page names a view that hb ui no longer has.

## The look, in five lines

- Purpose: read, understand in a minute, start with one message.
- The page wears the Dark theme of `hb ui`: ink ground, three colour fields, glass panels, the photo of the task pages behind the title. It is dark for everybody, so the page and its pictures of the app look like one thing. On paper it is black on white.
- The bar in magenta, violet and cyan is the reader's. It marks the lines, the part and the message that are theirs. Amber marks what waits for them, as in the app. The dots of the agents' lines have the colours that the app gives the stages.
- The thing to remember is one real task, line by line, with the last line open for the reader.
- Letters are larger than in the app, because the page is read and not worked in. Fonts come from the reader's system, so headings look a little different on Windows, macOS and Linux.
