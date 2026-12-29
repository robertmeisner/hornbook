// DH-2954: what to do after `hb component` changed the settings: put it into use, check it, see it, and read on.
import { loadManifest, readProjectManifest } from './manifest.mjs';

const SETUP = 'Setup in hb ui, under Components, after a restart of the dashboard';
// Where a person sees a component of a kind, what more they see while it is there, and its page of hb guide; any other kind takes the general line.
const GENERAL = { see: SETUP, guide: 'customising' };
const KINDS = {
  worlds: { see: 'Live in hb ui, under 3D worlds', guide: 'ui-fun-worlds' },
  workflows: { see: SETUP, more: '; its runs stand under Workflows', guide: 'operational-workflows' },
  skills: { see: SETUP, more: ', with each skill; a new agent session loads them', guide: 'customising' },
  plugin: { see: SETUP, more: ', with each skill; a new agent session loads it', guide: 'customising' },
  backlog: { see: 'Tasks in hb ui', guide: 'tasks' },
};
const DONE = { add: 'added', remove: 'removed', enable: 'switched on', disable: 'switched off', set: 'changed' };
const CHECK = { remove: 'which no longer lists it', disable: 'which shows it as disabled' };

/** A component as the project has it, one of its bases included, or {} when the settings cannot tell. */
export function componentOf(project, id) {
  const own = readProjectManifest(project).components?.[id];
  if (own?.kind) return own;
  try { return { ...loadManifest(project, { locked: true, offline: true }).components[id], ...own }; } catch { return own ?? {}; }
}

/** The lines to print; `component` is what componentOf gave, before a removal. */
export function componentNext(action, id, { kind, source }, manifest) {
  const { see, more = '', guide } = Object.hasOwn(KINDS, kind ?? '') ? KINDS[kind] : GENERAL, off = Object.hasOwn(CHECK, action);
  return [
    `${manifest} updated: ${id} is ${DONE[action]}. This takes effect with the next release.`,
    ...(kind === 'worlds' && source?.type === 'git' && !off ? ['next: before the upgrade, clone the world into an empty folder and look at it: hb world look <folder>; once you trust its code: hb world check <folder>'] : []),
    'next: put it into use: hb upgrade',
    `next: check it: hb doctor --all, ${CHECK[action] ?? 'which lists it'}`,
    `next: ${off ? 'see that it is gone or off' : 'see it'}: ${see}${off ? '' : more}`,
    `next: read more: hb guide ${guide}`,
  ];
}
