# Hornbook guide: a stale link in hb ui

For a [remote backlog](ui-remote.md), a task missing from the current revision gets a message in the List. An unsupported view returns 404 with **Back to Tasks**.

For local projects, a stale link to a missing run, task, decision, workflow, project or page shows a 404 inside the hb ui frame that names what is missing and links back to its view.

A link to a run, task, decision, workflow, project or page that hb ui cannot find, such as an old bookmark or a link to a run older than the newest 50 journal rows, opens inside hb ui's usual frame, in the chosen theme. The page still answers 404 (not found), so a script that reads it sees the same status as before.

The page holds a `Not found` heading, one sentence `hb ui cannot find <what>.` and one link `Back to <view>`:

- `<what>` names what the address asked for: `task <id>`, `decision <id>`, `workflow <name>`, `run <id>` (an address whose fourth part is `run`, as on a Workflows or Improvements run page), `project <key>` for a project the page does not serve, and `this page` for any other address. A name taken from the address is shown as text, never as markup.
- The link leads back to the view that owns the address: Tasks for a task page, Decisions for a decision page, Workflows for a workflow or a Workflows run, Improvements for an Improvements run. Any other address of a project leads to its Live page, and an unknown project or an address outside `/p/<project>/` leads to `/`.

The browser tab says `Not found` too, as `Not found · acme — Hornbook`. An address inside a project keeps that project chosen in the menu. An unknown project, or an address outside `/p/<project>/`, chooses no project: the page shows All projects and its counters cover local projects only.

Errors other than not found keep their own short pages: a read that fails (500), an unrecognised Host (403) and another method than GET or HEAD (405).
