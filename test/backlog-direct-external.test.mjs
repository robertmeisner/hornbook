// hb task direct --repo (DH-1817): a task whose every path lies in a sibling repository is recorded as delivered with
// the sibling's commits, read on the sibling's freshly fetched origin branch, and its owner accepts it like any other task.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runSync } from '../components/backlog/task.mjs';
import { git, setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const OWNER = 'human:robert';
const REVIEWER = 'claude:reviewer';
const SECRET_URL = 'https://x-access-token:s3cret-token@example.invalid/org/sibling.git';
const ENV = { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_FETCH_WINDOW: '0' };

// Three READY tasks in one migrate write: DH-1 and DH-2 change only the sibling, DH-3 changes this repository. The
// sibling is a clone of its own bare origin beside the project, holding a base commit and a pushed head that changes
// schema.sql, and an unpushed commit after it. Its origin URL carries a token, which git rewrites to the bare origin.
function fixture() {
  const { root, project } = setup(0);
  const origin = path.join(root, 'sibling-origin.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'clone', '-q', origin, 'sibling');
  const sibling = path.join(root, 'sibling');
  for (const [k, v] of [['user.name', 'tester'], ['user.email', 'tester@example.com'], ['maintenance.auto', 'false'], ['remote.origin.url', SECRET_URL], [`url.${origin}.insteadOf`, SECRET_URL]]) git(sibling, 'config', k, v);
  const commit = (file, text) => { fs.writeFileSync(path.join(sibling, file), text); git(sibling, 'add', file); git(sibling, 'commit', '-qm', file); return git(sibling, 'rev-parse', 'HEAD'); };
  const base = commit('README', 'sibling\n');
  const head = commit('schema.sql', 'create table t (id int);\n');
  git(sibling, 'push', '-q', 'origin', 'main');
  const unpushed = commit('schema.sql', 'create table t (id int, name text);\n');
  const tasks = Object.entries({ 'DH-1': ['../sibling/schema.sql'], 'DH-2': ['../sibling/other.sql'], 'DH-3': ['src/a.mjs'] }).map(([id, paths], i) => ({
    meta: {
      id, title: id, labels: [], dependencies: [], ordinal: i + 1,
      po: OWNER, owner: OWNER, coordinator: 'claude:coord', implementer: 'pool:agents',
      baseline: 'main', integration: 'main', environment: 'local', paths, permissions: 'none',
    },
    sections: {
      description: `Do ${id}.`, scope: 'The change.', excluded: 'Everything else.',
      acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: 'Build it',
    },
    legacyStage: 'READY', history: `migrated test fixture ${id}`,
  }));
  const dir = tmp();
  task(project, ['migrate', '--manifest', writeJsonFile(dir, 'ready.json', { schema: 1, tasks }), '--json'], { as: 'claude:coord' });
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(dir, 'review.json', { base, head, verdict: 'approve', findings: [] })], { as: REVIEWER });
  const checks = writeJsonFile(dir, 'checks.json', { commit: head, checks: [{ name: 'schema tests', command: 'npm test', exitCode: 0 }] });
  return { project, base, head, unpushed, checks };
}
const p = fixture();
// Through runSync, as hb task direct runs it in its own process: `live` is the tasks of the runs that have not ended.
const direct = (id, from, to) => runSync(['direct', id, '--repo', '../sibling', '--branch', 'main', '--range', `${from}..${to}`, '--implementer', 'codex:w1',
  '--checks', p.checks, '--channel', 'chat 2026-12-10: "record the sibling delivery"', '--as', OWNER], { project: p.project, cwd: p.project, env: ENV, live: [] });
const status = (id, json = true) => task(p.project, ['status', id, ...(json ? ['--json'] : [])], { env: { HB_FETCH_WINDOW: '0' } });

describe('a task delivered in a sibling repository', () => {
  test('a head committed in the sibling but not pushed to its origin is refused', () => {
    const res = direct('DH-1', p.base, p.unpushed);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /not on origin\/main of \.\.\/sibling/);
  });

  test('a task with a path in this repository is refused as not external', () => {
    const res = direct('DH-3', p.base, p.head);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /DH-3: .*is not external/);
  });

  test('the pushed sibling range with its review and checks is recorded and waits for its owner', () => {
    const res = direct('DH-1', p.base, p.head);
    assert.equal(res.status, 0, res.stderr);
    const s = status('DH-1');
    assert.equal(s.stage, 'ACCEPTANCE');
    // The origin's token stays out of the ledger receipt and the status output; the rest of the URL is kept.
    git(p.project, 'fetch', '-q', 'origin');
    const receipt = JSON.parse(git(p.project, 'show', `origin/hb/backlog:${s.direct.receipt}`));
    assert.deepEqual(receipt.repository, { path: '../sibling', url: 'https://example.invalid/org/sibling.git' });
    assert.doesNotMatch(JSON.stringify(s) + status('DH-1', false), /s3cret-token|x-access-token/);
  });

  test('the owner accepts it and its status names the sibling and its branch', () => {
    const s = status('DH-1');
    assert.ok(s.direct, 'DH-1 has no direct record to accept');
    task(p.project, ['accept', 'DH-1', '--expect-version', s.version, '--expect-verify', s.direct.receipt, '--channel', 'chat: accepted'], { as: OWNER });
    assert.equal(status('DH-1').stage, 'DONE');
    assert.match(status('DH-1', false), /in \.\.\/sibling \(main\)/);
  });

  test('a claim of an external task names the sibling route', () => {
    assert.match(task(p.project, ['claim', 'DH-2'], { as: 'codex:w1', fail: true }), /hb task direct DH-2 --repo/);
  });
});
