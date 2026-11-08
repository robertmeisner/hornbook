// Helpers shared by the optimisation log's test files (backlog-optimisation*.test.mjs). Not a test file itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { clone, git, ledgerTip, run, setup, snapshot, task } from './backlog-helpers.mjs';

export const NOW = '2026-11-06T12:00:00Z';
export const repoRoot = path.resolve(import.meta.dirname, '..');

// Throwaway ledgers do not need git's automatic gc or maintenance, which starts several processes per commit and fetch.
Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });

// A ledger with no entries, copied per test from one build.
export const fresh = () => snapshot('optimisation', () => setup(0));
export const second = (p, name) => ({ root: p.root, remote: p.remote, project: clone(p.root, p.remote, name) });

export const tipOf = (remote) => { try { return ledgerTip(remote); } catch { return null; } };
export const events = (remote) => git(remote, 'show', `${ledgerTip(remote)}:optimisation.jsonl`).split('\n').filter(Boolean).map((l) => JSON.parse(l));
const withNow = (args) => (args.includes('--now') ? args : [...args, '--now', NOW]);
export const optimise = (p, args, { as = 'claude:coord', env } = {}) => task(p.project, ['optimise', ...withNow(args)], { as, env });
// Reads reuse the fetch window: the writes above fetch and move the tip, so the list sees each one.
export const list = (p, now = NOW) => task(p.project, ['optimise', 'list', '--json', '--now', now], { env: { HB_FETCH_WINDOW: '30' } });

// Runs an optimise command that must be refused: exit 1, its message returned, and the ledger tip unchanged.
// as: '' runs it without --as.
export function refused(p, args, { as = 'claude:coord', env } = {}) {
  const before = tipOf(p.remote);
  const res = run(p.project, ['optimise', ...withNow(args)], { as, env });
  assert.equal(res.status, 1, `expected a refusal of optimise ${args.join(' ')}; got ${res.status}: ${res.stdout}`);
  assert.equal(tipOf(p.remote), before, `the refused optimise ${args[0]} moved the ledger`);
  return res.stderr;
}

const pathToUrl = (file) => new URL(`file:///${file.replaceAll('\\', '/')}`).href;

// Makes the next ledger push from `loser` lose a race: its pre-push hook first runs `winnerArgs` in `winner`,
// once, so the loser's push is rejected and it retries on the new tip. Deterministic: no timing involved.
export function armRace(winner, loser, winnerArgs) {
  const flag = path.join(loser.project, '.git', 'race-armed');
  fs.writeFileSync(flag, '');
  const hook = path.join(TEST_TMP, `race-${path.basename(loser.project)}.mjs`);
  const taskUrl = pathToUrl(path.join(repoRoot, 'components/backlog/task.mjs'));
  fs.writeFileSync(hook, [
    "import fs from 'node:fs';",
    `import { runSync } from '${taskUrl}';`,
    `const flag = ${JSON.stringify(flag.replaceAll('\\', '/'))};`,
    'if (!fs.existsSync(flag)) process.exit(0);',
    'fs.rmSync(flag);',
    `const res = runSync(${JSON.stringify(winnerArgs)}, { project: ${JSON.stringify(winner.project.replaceAll('\\', '/'))}, cwd: ${JSON.stringify(winner.project.replaceAll('\\', '/'))}, env: { ...process.env, HB_ACTOR: '', HB_FETCH_WINDOW: '0' } });`,
    'if (res.status) { process.stderr.write(res.stderr); process.exit(1); }',
  ].join('\n'));
  const node = process.execPath.replaceAll('\\', '/');
  fs.writeFileSync(path.join(loser.project, '.git/hooks/pre-push'), `#!/bin/sh\nexec "${node}" "${hook.replaceAll('\\', '/')}"\n`);
  fs.chmodSync(path.join(loser.project, '.git/hooks/pre-push'), 0o755);
}
