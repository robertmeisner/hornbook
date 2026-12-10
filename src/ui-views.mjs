// DH-1256: the views `hb ui` registers. A view is a descriptor its own module exports:
//   id        the path segment `/p/<project>/<id>` and the nav marker (letters, digits, `.`, `_`, `-`)
//   label     the nav text (plain; the page escapes it)
//   icon      inline SVG for the nav link (trusted markup)
//   help      the sentence for Help's "What each view shows" (trusted markup)
//   style     optional CSS added to the page style (trusted)
//   load      optional `(project, { metrics, signal })` run once per project at page start, outside the ledger read's
//             failure handling; it records what it read on the project or starts a background read with `metrics`, the
//             page's reader, ended through `signal`, which the page aborts when it stops
//   keepOnSwitch  optional: the project switcher stays on this view
//   manual    optional: the name of the view's page under docs/guide/manual/ (DH-1462); test/ui-manual.test.mjs checks
//             that every registered view names an existing one
//   on        optional: the path ids that mark this view's nav link (default `[id]`)
//   route     `({ project, parts, query, ctx, read, metrics, signal, setup, named, views, projects })` -> the view's HTML
//             body (or a promise of it), `{ type, bytes }` for a file it serves as itself (a Buffer of the given
//             content type, DH-1736), or null when it does not own the path; `parts` is the decoded path
//             (`['p', key, id, ...]`, or `['overview']` for All projects, where `project` is the first named one),
//             `query` the URLSearchParams, `ctx` the page's console, clock and limits, `read` the page's kept
//             `(project, args)` task-script read (src/ui-reads.mjs), `metrics` the page's `hb metrics --json` reader,
//             `signal` the page's stop signal for the reads it starts, `setup` its Setup readers (a test injects its
//             own), `named` the --project values, `views` every view in order and `projects` every named project
// To add a view: export its descriptor from its own module and add it to REGISTERED below.
import { DECISIONS_VIEW } from './ui-decisions.mjs';
import { DOCUMENTS_VIEW } from './ui-documents.mjs';
import { HELP_VIEW } from './ui-help.mjs';
import { IMPROVEMENTS_VIEW } from './ui-improvements.mjs';
import { MANUAL_VIEW } from './ui-manual.mjs';
import { METRICS_VIEW } from './ui-metrics.mjs';
import { OVERVIEW_VIEW } from './ui-overview.mjs';
import { PIPELINE_VIEW } from './ui-pipeline.mjs';
import { SETUP_VIEW } from './ui-setup.mjs';
import { TASKS_VIEW } from './ui-tasks.mjs';
import { WORKFLOWS_VIEW } from './ui-workflows.mjs';

// The order Help lists their sentences and the page joins their styles; the nav has its own order (src/ui-shell.mjs).
export const REGISTERED = [OVERVIEW_VIEW, TASKS_VIEW, PIPELINE_VIEW, WORKFLOWS_VIEW, DOCUMENTS_VIEW, METRICS_VIEW, DECISIONS_VIEW, IMPROVEMENTS_VIEW, SETUP_VIEW, MANUAL_VIEW, HELP_VIEW];

// Returns the registered views with `extra` (a caller's own, as a test passes) before Help, which stays last, refusing
// a bad or repeated descriptor by id before any server starts. `reserved` holds the other path ids the page answers.
export function buildViews(extra = [], reserved = []) {
  if (!Array.isArray(extra)) throw new Error('hb ui: views must be a list of view descriptors');
  const seen = new Set(reserved);
  const views = [...REGISTERED.slice(0, -1), ...extra, REGISTERED.at(-1)];
  views.forEach((view, n) => {
    const at = `hb ui: view ${n + 1}`;
    if (!view || typeof view !== 'object') throw new Error(`${at} is not a view descriptor`);
    if (typeof view.id !== 'string' || !/^[A-Za-z0-9._-]+$/.test(view.id)) throw new Error(`${at} needs an id of letters, digits, ".", "_" or "-"`);
    const named = `hb ui: view "${view.id}"`;
    if (seen.has(view.id)) throw new Error(`${named} is registered twice, or its id is one the page uses`);
    seen.add(view.id);
    if (typeof view.label !== 'string' || !view.label.trim()) throw new Error(`${named} needs a nonempty label`);
    for (const field of ['icon', 'help']) if (typeof view[field] !== 'string' || !view[field]) throw new Error(`${named} needs ${field} text`);
    if (typeof view.route !== 'function') throw new Error(`${named} needs a route function`);
    if (view.load !== undefined && typeof view.load !== 'function') throw new Error(`${named} load must be a function`);
    if (view.style !== undefined && typeof view.style !== 'string') throw new Error(`${named} style must be text`);
  });
  return views;
}
