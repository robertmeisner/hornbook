import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeProject, task, tmp, writeJsonFile, git } from './backlog-helpers.mjs';

const item = (id, dependencies = []) => ({
  meta: { id, title: `Work ${id}`, po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none', dependencies, paths: ['src'] },
  sections: { description: 'Outcome', scope: 'Scope', excluded: 'Excluded', plan: '1. Build', acceptance: [{ checked: false, text: 'Works' }], dod: [{ checked: false, text: 'Checked' }], notes: 'Original context' },
  legacyStage: 'IDEA', history: 'archive/backlog.md sha256:0123456789',
});
const setup = () => { const p = makeProject().project; task(p, ['init'], { as: 'claude:coord' }); return p; };
const migrate = (p, tasks, options = {}) => task(p, ['migrate', '--manifest', writeJsonFile(tmp(), 'manifest.json', { schema: 1, tasks }), ...options.args ?? []], { as: 'claude:coord', fail: options.fail });

test('manifest preserves final task values, version and history, and enforces pause', () => {
  const p = setup(), a = item('WP-0001'), b = item('WP-0002', ['WP-0001']);
  a.legacyStage = 'DONE'; b.legacyStage = 'READY';
  b.pausedReason = 'claim owner unknown';
  migrate(p, [a, b]);
  const show = task(p, ['show', 'WP-0002', '--json']);
  assert.deepEqual(show.meta.dependencies, ['WP-0001']);
  assert.equal(show.sections.notes, 'Original context');
  const history = task(p, ['history', '--task', 'WP-0002', '--json']).history;
  const migrated = JSON.parse(fs.readFileSync(path.join(p, 'backlog', history.find(r => r.type === 'migrated').receipt), 'utf8'));
  assert.equal(migrated.taskVersion, show.version);
  assert.equal(migrated.history, b.history);
  const status = task(p, ['status', 'WP-0002', '--json']);
  assert.equal(status.condition, 'PAUSED');
  assert.match(task(p, ['claim', 'WP-0002'], { as: 'claude:coord', fail: true }), /paus/i);
});

test('invalid manifests refuse the entire write', () => {
  const cases = [
    [item('WP-0001'), item('WP-0001')],
    [item('WP-0001', ['WP-0002'])],
    [item('WP-0001', ['WP-0002']), item('WP-0002', ['WP-0001'])],
    [{ ...item('WP-0001'), claim: { implementer: 'bad', branch: 'x', baseline: 'bad' } }],
    [],
  ];
  for (const items of cases) {
    const p = setup(), before = git(p, 'rev-parse', 'refs/remotes/origin/hb/backlog');
    migrate(p, items, { fail: true });
    assert.equal(git(p, 'rev-parse', 'refs/remotes/origin/hb/backlog'), before);
  }
});
