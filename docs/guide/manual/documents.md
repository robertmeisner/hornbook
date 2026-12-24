# Documents

Here you read and search the documents that belong to the project. A search puts the documents you most likely mean first. Nothing on the page can change a document.

- The index: `/p/<project>/docs`
- A search: `/p/<project>/docs?q=<words>`
- A document: `/p/<project>/docs/<path>`

## The index

### What it shows

The project's committed Markdown, read-only. Its reference documents stand in five groups:

- **Start here**: the README, the project's goals (`docs/goals.md`) and the guide, where the project has them.
- **Guide topics**, **Manual**, **Other documents in docs/** and **Root documents**, each in the order of the titles.

Each row shows the document's title, the first sentence under it and its path. Words that several titles of a group start with, such as "Hornbook guide: ", are left out. The badge counts the listed documents.

### The rule

- A document is a Markdown file at the project's root or anywhere under `docs/`.
- It is read from the commit that was checked out when the page started, so uncommitted edits are not shown; the Source toggle names that commit.
- Documents bound to one task or issue are left out of the index: those under `docs/upstream/`, `docs/investigations/`, `docs/incidents/` and `docs/designs/`, and files named for a task or issue.
- Very large documents are left out of everything. The lead says how many are left out.

### How to use it

Start with the Start here group, then open a row to read it. To see an edit you committed after the page started, stop `hb ui` and run it again.

## Search

### What it shows

The documents that hold the words you typed, in this order:

1. The words are the document's whole title.
2. The words are in its title.
3. The words are in one of its headings.
4. The words are only in its text or its path.

Each result shows the title and path, the heading of the section where the words were found and a short extract of the text under that heading, with the match marked where the extract holds it. The first 50 matches show.

### The rule

The search matches the words as plain text, upper and lower case alike, in every document of the pinned commit, including the task- and issue-bound ones the index leaves out. A search is at most 200 characters long.

### How to use it

Type a word or a phrase in the search box and press Search, then open a result: it opens the document at the matching heading or section. A shorter, more particular phrase finds the right document faster than a long one.

## A document

### What it shows

One document rendered from its Markdown, beside a list of the other documents in its group by title, with its stable link and commit behind the Link and commit toggle. A long document opens with its Contents, and the project's own images and note boxes show. On a phone the list is folded into one line above the document.

### The rule

The page renders Markdown as text only, from the pinned commit:

- Raw HTML is shown as text.
- A link to another committed document opens it on this page, and a link outside the project is not followed.
- An image shows only when it is a committed file of the project; any other image shows as its description.

### How to use it

Follow links between documents on the page, and share the stable link to point someone at the same document. To change a document, change it in the repository through a task.
