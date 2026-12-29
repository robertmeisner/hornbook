// What a project still lacks before hb apply can build and activate a release: a work tree, the origin remote and a check.
// hb apply refuses with `line`; hb doctor names the same line before the first apply (DH-3084). `line` holds `step`.
import path from 'node:path';
import { CANNOT_LAND, ONE_CHECK } from '../components/backlog/lib/no-checks.mjs';
import { loadManifest } from './manifest.mjs';
import { manifestName } from './names.mjs';
import { git, readJson } from './util.mjs';

const refusal = (what, step, more = '') => ({ step, line: `${what}${step}${more}` });

// What is missing, the way on, and the monorepo's own case.
function noChecks(project) {
  let workspaces = false;
  try { workspaces = Boolean(readJson(path.join(project, 'package.json'), {}).workspaces); } catch { /* an unreadable package.json is no workspace */ }
  return refusal(`no checks were found at the project root, and ${CANNOT_LAND}: `,
    `add a check to "checks" in ${manifestName(project)} (${ONE_CHECK}), for example "checks": { "test": "<command>" }, then run hb apply again`,
    `. Only a project that is judged elsewhere writes "checks": "none" (guide: Checks judged outside the harness)${workspaces ? '. This project has a workspaces field in package.json: hb does not detect the checks of workspace packages, so write the root command that runs them yourself' : ''}`);
}

// Each missing part in the order hb apply meets it; a manifest that cannot be read throws its own message after the first two.
export function* missingBeforeApply(project, load = () => loadManifest(project)) {
  const workTree = git(project, 'rev-parse', '--is-inside-work-tree');
  if (!workTree.ok || workTree.stdout.trim() !== 'true') return yield refusal('not a git work tree; ', 'run git init, then hb init --local-remote');
  if (!git(project, 'remote', 'get-url', 'origin').ok) yield refusal('no origin remote; ', 'run hb init --local-remote or git remote add origin');
  const { checks } = load();
  // `checks: none` is the project's declaration that no internal check runs; an empty map with no declaration stays refused.
  if (checks !== 'none' && !Object.keys(checks ?? {}).length) yield noChecks(project);
}
