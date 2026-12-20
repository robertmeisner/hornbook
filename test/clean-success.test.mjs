import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './backlog-helpers.mjs';
import { hb, inProcess, outcomeFixture, project, runId, writeRuns } from './clean-fixture.mjs';
import { walk } from '../src/util.mjs';
import { cleanRemove } from '../src/clean.mjs';

const narrow = '--completed-worktrees-only';
test('ordinary estimates count each eligible checkout once and narrow confirmation removes just successes', () => {
  const f = outcomeFixture();
  fs.appendFileSync(path.join(f.project, '.git/info/exclude'), '\n/size.bin\n');
  for (const [w, length] of [['ok', 11], ['mixed', 23], ['failure', 47]]) {
    fs.writeFileSync(path.join(f.wt(w), 'size.bin'), Buffer.alloc(length));
  }
  const preview = hb(f, ['--json']);
  assert.equal(preview.status, 0, preview.stderr);
  const bytes = w => {
    const dir = f.wt(w);
    const total = walk(dir, new Set(['.git'])).reduce((sum, file) => sum + fs.lstatSync(path.join(dir, file)).size, 0);
    assert.deepEqual(preview.out.remove.filter(i => i.path === dir).map(i => i.bytes), [total]);
    return total;
  };
  const expected = { successful: { count: 1, bytes: bytes('ok') }, failed: { count: 2, bytes: bytes('mixed') + bytes('failure') } };
  assert.deepEqual(preview.out.estimates, expected);
  const text = hb(f, []);
  assert.equal(text.status, 0, text.stderr);
  for (const [name, group] of Object.entries(expected)) assert.ok(text.stdout.includes(name + ': ' + group.count + ' worktrees (' + group.bytes + ' bytes)'));
  for (const confirm of [false, true]) {
    const r = hb(f, [narrow, '--json', ...(confirm ? ['--yes'] : [])]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.out.estimates, expected);
    assert.deepEqual(r.out.remove.map(i => i.path), [f.wt('ok')]);
    assert.deepEqual(r.out.removed, confirm ? r.out.remove : []);
    assert.equal(fs.existsSync(f.wt('ok')), !confirm);
    const heads = git(f.project, 'branch', '--format=%(refname:short)').split('\n');
    assert.equal(heads.includes('hb/hornbook-task-1'), !confirm);
    for (const n of [3, 5, 6, 7, 8, 9, 99]) assert.ok(heads.includes('hb/hornbook-task-' + n));
    for (const [w] of f.rows.slice(2)) assert.ok(fs.existsSync(f.wt(w)));
  }
});

test('empty narrow preview reports both estimates without removing anything', () => {
  const r = hb(project(), [narrow, '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.out.estimates, { successful: { count: 0, bytes: 0 }, failed: { count: 0, bytes: 0 } });
  assert.deepEqual(r.out.removed, []);
  assert.deepEqual(r.out.remove, []);
});

test('reject incompatible modes and paths before cleanup', () => {
  const f = outcomeFixture();
  for (const args of [[narrow, '--archive'], [narrow, '--records', '--older-than', '1'], [narrow, 'path'], [narrow, '--worktree', 'path'], ['--save-preview'], [narrow, '--save-preview', '--yes']]) {
    const r = hb(f, args);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /usage: hb clean/);
  }
});

test('recheck sharing, verdicts and dirty work after planning', () => {
  const f = outcomeFixture();
  for (const change of [
    () => writeRuns(f, [...f.rows, ['ok', 10, 'completed', 'passed']]),
    () => writeRuns(f, f.rows.map(row => row[1] === 2 ? ['ok', 2, 'completed', 'blocked'] : row)),
    () => writeRuns(f, [...f.rows, ['ok', 10, 'running']]),
    () => writeRuns(f, [...f.rows, ['missing', 1, 'running']]),
    () => fs.appendFileSync(path.join(f.project, '.harness/runs.jsonl'), JSON.stringify({ run: runId(2), verdict: 'paused' })),
    () => fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify({ runs: [], total: 1 })),
    () => fs.writeFileSync(path.join(f.wt('ok'), 'new'), 'keep'),
  ]) {
    writeRuns(f, f.rows);
    const r = inProcess(f, () => cleanRemove(f.project, { completedWorktreesOnly: true, beforeRemove: change }));
    assert.deepEqual(r.remove.map(i => i.path), [f.wt('ok')]);
    assert.equal(r.failed.length, 1);
    assert.deepEqual(r.removed, []);
    assert.equal(git(f.wt('ok'), 'branch', '--show-current'), 'hb/hornbook-task-1');
  }
});
