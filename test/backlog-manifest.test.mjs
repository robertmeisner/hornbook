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
  b.sections.acceptance[0].checked = true;
  b.sections.dod[0].checked = true;
  b.sections.summary = 'Original accepted summary';
  b.pausedReason = 'claim owner unknown';
  migrate(p, [a, b]);
  const show = task(p, ['show', 'WP-0002', '--json']);
  assert.deepEqual(show.meta.dependencies, ['WP-0001']);
  assert.equal(show.sections.notes, 'Original context');
  const history = task(p, ['history', '--task', 'WP-0002', '--json']).history;
  const migrated = JSON.parse(fs.readFileSync(path.join(p, 'backlog', history.find(r => r.type === 'migrated').receipt), 'utf8'));
  assert.equal(migrated.taskVersion, show.version);
  assert.equal(migrated.history, b.history);
  assert.deepEqual(migrated.legacyView, { acceptance: b.sections.acceptance, dod: b.sections.dod, summary: b.sections.summary });
  assert.equal(show.sections.acceptance[0].checked, false);
  assert.equal(show.sections.dod[0].checked, false);
  assert.equal(show.sections.summary, '');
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
    ...['foo..bar', '/foo', 'foo.lock', '@{x}', '-bad'].map(branch => [{ ...item('WP-0001'), legacyStage: 'IMPLEMENTING', claim: { implementer: 'claude:worker', branch, baseline: 'a'.repeat(40) } }]),
    ...['constructor', 'toString', '__proto__'].map(legacyStage => [{ ...item('WP-0001'), legacyStage }]),
    [{ ...item('WP-0001'), legacyStage: 'IMPLEMENTING', claim: { implementer: 'claude:worker', branch: 'hb/task/WP-0001', baseline: 'a'.repeat(41) } }],
    [{ ...item('WP-0001'), claim: { implementer: 'claude:worker', branch: 'hb/task/WP-0001', baseline: 'a'.repeat(40) } }],
    [{ ...item('WP-0001'), meta: { ...item('WP-0001').meta, parent_task_id: 'WP-0002' } }],
    [{ ...item('WP-0001'), meta: { ...item('WP-0001').meta, parent_task_id: 'WP-0002' } }, { ...item('WP-0002'), meta: { ...item('WP-0002').meta, parent_task_id: 'WP-0001' } }],
    [],
  ];
  for (const items of cases) {
    const p = setup(), before = git(p, 'rev-parse', 'refs/remotes/origin/hb/backlog');
    migrate(p, items, { fail: true });
    assert.equal(git(p, 'rev-parse', 'refs/remotes/origin/hb/backlog'), before);
  }
});

test('a valid parent and legacy claim are retained', () => {
  const p = setup(), parent = item('WP-0001'), child = item('WP-0002');
  child.meta.parent_task_id = parent.meta.id;
  child.legacyStage = 'IMPLEMENTING';
  child.claim = { implementer: 'claude:worker', branch: 'hb/task/WP-0002', baseline: 'a'.repeat(40) };
  migrate(p, [parent, child]);
  assert.equal(task(p, ['show', 'WP-0002', '--json']).meta.parent_task_id, 'WP-0001');
  assert.equal(task(p, ['status', 'WP-0002', '--json']).claim.actor.id, 'claude:worker');
});
