// DH-1405 (split from DH-1398): next --parallel names the path entries that held READY tasks back, and brief lists the
// entries many READY tasks name, so a shared file that keeps builds running one at a time is visible.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { git, makeReady, refine, setup, snapshot, task, writeJsonFile } from './backlog-helpers.mjs';

process.env.HB_FETCH_WINDOW = '0';
const COORD = 'claude:coord';
const NOW = '2000-01-01T00:00:00.000Z';
// The keys of next --parallel and of the backlog brief before DH-1405, for a backlog with nothing claimed.
const NEXT_KEYS = ['free', 'inFlight', 'ledger', 'max', 'reason', 'skipped', 'tasks'];
const BRIEF_KEYS = ['ledger', 'now', 'settings', 'stages', 'closed', 'claims', 'next', 'plan', 'decisions', 'waiting', 'delegations', 'runs', 'text', 'short'];

// A project whose READY tasks name these path lists, one task each; built once per fixture name.
const fixture = (name, lists) => snapshot(name, () => {
  const p = setup(0);
  for (const paths of lists) {
    const { id } = task(p.project, ['new', `T ${paths.join(' ')}`, '--json'], { as: COORD });
    refine(p.project, id, COORD, { path: paths.join('\n  - ') });
    makeReady(p.project, id);
  }
  return p;
});
// src/hot.mjs is named by 4 READY tasks, src/warm.mjs by 3 of them.
const hot = () => fixture('dh-1405 hot', [['src/hot.mjs', 'src/warm.mjs'], ['src/hot.mjs', 'src/warm.mjs'], ['src/hot.mjs', 'src/warm.mjs'], ['src/hot.mjs']]);
// Main lets the coordinator land, so the brief has no landing gap to name (DH-2564).
const letLand = (project) => {
  writeJsonFile(project, 'hornbook.json', { integration: { allow: [{ target: 'main', actors: [COORD] }] } });
  git(project, 'add', 'hornbook.json');
  git(project, 'commit', '-qm', 'manifest');
  git(project, 'push', '-q', 'origin', 'main');
};
const brief = (project) => task(project, ['brief', '--json', '--no-fetch', '--now', NOW]);

test('next --parallel names each path that held READY tasks back and how many READY tasks share it', () => {
  const { project } = hot();
  const p = task(project, ['next', '--parallel', '3', '--json']);
  assert.equal(p.tasks.length, 1);
  // The smaller task, on src/hot.mjs alone, is proposed first, so only src/hot.mjs blocks the others.
  assert.deepEqual(p.heldBack, [{ path: 'src/hot.mjs', tasks: 4 }]);
  const text = task(project, ['next', '--parallel', '3']);
  assert.match(text, /^src\/hot\.mjs: 4 READY tasks share it$/m);
  assert.doesNotMatch(text, /warm\.mjs: /);
});

test('brief lists the paths more than three READY tasks name, with counts', () => {
  const { project } = hot();
  const b = brief(project);
  assert.deepEqual(b.hotFiles, [{ path: 'src/hot.mjs', tasks: 4 }]);
  assert.match(b.text, /^hot files\n {2}src\/hot\.mjs: 4 READY tasks share it$/m);
  assert.doesNotMatch(b.text, /warm/);
});

test('with no path named by two READY tasks, next --parallel and brief keep their keys and add no lines', () => {
  const { project } = fixture('dh-1405 apart', [['src/a.mjs'], ['src/b.mjs']]);
  letLand(project);
  const p = task(project, ['next', '--parallel', '3', '--json']);
  assert.equal(p.tasks.length, 2);
  assert.deepEqual(Object.keys(p).sort(), NEXT_KEYS);
  assert.doesNotMatch(task(project, ['next', '--parallel', '3']), /READY tasks share/);
  const b = brief(project);
  assert.deepEqual(Object.keys(b), BRIEF_KEYS);
  assert.doesNotMatch(b.text, /hot files|READY tasks share/);
});
