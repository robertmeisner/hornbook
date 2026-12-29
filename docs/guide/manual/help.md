# Help

Help is a short guide to the dashboard. It explains each view and what to do when something looks wrong. For a project opened by its address, one part says what is shown, what is not known here and how often hb reads again.

- The page: `/p/<project>/help`, reached from the sidebar footer

## The Help view

### What it shows

- One card per view: a sentence on what the view is for, then its help text. A long help text stands under More.
- How project selection and stable links work.
- How to read the backlog's [stages](glossary.md#stage) and who decides what.
- What to do when something looks stale, and the commands to run from a project checkout.

### The rule

Help is written from the views the page has: each view gives its own help text, so the cards always match the page you run. The page only reads: it reads each project's ledger revision in the background and answers from memory, and decisions happen in the chat, never on the page.

### How to use it

Read Help for a quick tour, and this manual for what a panel means and the rule behind it. When a local view looks stale or wrong, run `hb doctor` to check the setup, or stop `hb ui` and run it again to read everything afresh.

If a remote read fails, check your Git access in a separate terminal. The dashboard retries while you look. When restarting by hand, replace each `<URL>` in the command with the original repository address.
