// The parts of the page that Live took the place of (DH-3004), by the names their addresses still carry after `#`. Only a
// browser knows that part of an address, so Live asks here where it leads now. Without the document.
import { page } from './draw.mjs';

const PARTS = { 'needs-you': 'part-first', 'running-now': 'part-agents', done: 'part-done' };

/**
 * `name` is what stands after `#`, `project` the key of the page's project (null for all), `first` the first named
 * project's key and `drawn(id)` whether Live draws that part now. Answers { part } for a part of Live, { to } for
 * another page, { top: true } for a part that is not drawn while nothing stands in it, or null for no part of Live.
 */
export function placeOf(name, { project, first, drawn }) {
  if (name === 'quality') return { to: page(project ?? first, 'metrics?projects=1') };
  if (name === 'failed-attempts' && project !== null) return { to: page(project, 'workflows?ended=failed') };
  const part = name.startsWith('part-') ? name
    : name === 'failed-attempts' ? 'part-first'
      : name === 'tasks-per-stage' ? (project === null && drawn('part-projects') ? 'part-projects' : 'part-way')
        : Object.hasOwn(PARTS, name) ? PARTS[name] : null;
  if (part === null) return null;
  return drawn(part) ? { part } : { top: true };
}
