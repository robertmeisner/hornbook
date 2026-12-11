# Documents

The Documents view lists the project's committed Markdown, searches it and opens one document at a time. The index is at `/p/<project>/docs`, a search at `/p/<project>/docs?q=<words>` and a document at `/p/<project>/docs/<path>`. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

## The index

### What it shows

The project's committed Markdown, read-only. The project's reference documents in five groups: Start here (the README and the guide), Guide topics, Manual, Other documents in docs/ and Root documents. Each group lists its documents by title, in the order of those titles; words that several titles of a group start with, such as "Hornbook guide: ", are left out. Each row shows the document's title, the first sentence under it and its path; the badge counts the listed documents.

### The rule

A document is a Markdown file at the project's root or anywhere under `docs/`, read from the commit that was checked out when the page started, so uncommitted edits are not shown; the Source toggle names that commit. Documents bound to one task or issue (under `docs/upstream/`, `docs/investigations/`, `docs/incidents/` and `docs/designs/`, and files named for a task or issue) are left out of the index, and very large documents are left out of everything; the lead says how many.

### How to use it

Start with the Start here group, then open a row to read it. To see an edit you committed after the page started, stop `hb ui` and run it again.

## Search

### What it shows

The documents whose path or text holds the words you typed, each with its title and path, the heading of the section where the words were found and a short extract of that section's text with the match marked. The first 50 matches show.

### The rule

The search matches the words as plain text, upper and lower case alike, in every document of the pinned commit, including the task- and issue-bound ones the index leaves out. A search is at most 200 characters long.

### How to use it

Type a word or a phrase in the search box and press Search, then open a result: it opens the document at the matching section. A shorter, more particular phrase finds the right document faster than a long one.

## A document

### What it shows

One document rendered from its Markdown, beside a list of the other documents in its group by title, with its stable link and commit behind the Link and commit toggle. A long document opens with its Contents, and the project's own images and note boxes show. On a phone the list is folded into one line above the document.

### The rule

The page renders Markdown as text only: raw HTML is shown as text, a link to another committed document opens it on this page, and a link outside the project is not followed. An image shows only when it is a committed file of the project; any other image shows as its description. The document is the one at the pinned commit.

### How to use it

Follow links between documents on the page, and share the stable link to point someone at the same document. To change a document, change it in the repository through a task.
