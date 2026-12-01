// DH-1256: the views `hb ui` registers, in nav order. A view is a descriptor its own module exports:
//   id        the path segment `/p/<project>/<id>` and the nav marker (letters, digits, `.`, `_`, `-`)
//   label     the nav text (plain; the page escapes it)
//   icon      inline SVG for the nav link (trusted markup)
//   help      the sentence for Help's "What each view shows" (trusted markup)
//   style     optional CSS added to the page style (trusted)
//   load      optional `(project)` run once per project at page start, outside the ledger read's failure handling; it
//             records what it read on the project
//   keepOnSwitch  optional: the project switcher stays on this view
//   route     `({ project, parts, query, metrics })` -> the view's HTML body (or a promise of it), or null when it does not
//             own the path; `parts` is the decoded path (`['p', key, id, ...]`), `query` the URLSearchParams and `metrics`
//             the page's `hb metrics --json` reader (a test injects its own)
// To add a view: export its descriptor from its own module and add it to REGISTERED below.
import { DOCUMENTS_VIEW } from './ui-documents.mjs';
import { METRICS_VIEW } from './ui-metrics.mjs';

export const REGISTERED = [DOCUMENTS_VIEW, METRICS_VIEW];

// Returns the registered views followed by `extra` (a caller's own, as a test passes), refusing a bad or repeated
// descriptor by id before any server starts. `reserved` holds the ids the page itself uses.
export function buildViews(extra = [], reserved = []) {
  if (!Array.isArray(extra)) throw new Error('hb ui: views must be a list of view descriptors');
  const seen = new Set(reserved);
  const views = [...REGISTERED, ...extra];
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
