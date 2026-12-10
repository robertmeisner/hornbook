// DH-1620: hb diff takes a release id under the project's releases folder as well as a release directory path,
// and an argument that is neither is named in the error.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';

const hb = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
const project = path.join(TEST_TMP, 'project');
const releases = path.join(project, '.hornbook/releases');
for (const [id, guide] of [['r1', 'Read old guide\n'], ['r2', 'Read updated guide\n']]) {
  const dir = path.join(releases, id);
  fs.mkdirSync(path.join(dir, 'skills/hb-guide'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'skills/hb-delivery'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skills/hb-guide/SKILL.md'), guide);
  fs.writeFileSync(path.join(dir, 'skills/hb-delivery/coordinator-playbook.md'), 'Handoff\n');
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id, archon: {} }));
  fs.writeFileSync(path.join(dir, 'harness.lock.json'), JSON.stringify({ components: {} }));
  fs.writeFileSync(path.join(dir, 'policy.md'), 'policy');
}
fs.writeFileSync(path.join(project, '.hornbook/active.json'), JSON.stringify({ release: 'r2', history: [{ from: null, release: 'r1' }, { from: 'r1', release: 'r2' }] }));
// Run from a folder outside the project, so a bare id cannot resolve against the working directory.
const elsewhere = path.join(TEST_TMP, 'elsewhere');
fs.mkdirSync(elsewhere, { recursive: true });
const diff = (...args) => spawnSync(process.execPath, [hb, 'diff', ...args, '--project', project], { cwd: elsewhere, encoding: 'utf8', windowsHide: true });

test('release ids resolve under the project releases folder', () => {
  const byId = diff('r1', 'r2', '--json');
  assert.equal(byId.status, 0, byId.stderr);
  const byPath = diff(path.join(releases, 'r1'), path.join(releases, 'r2'), '--json');
  assert.equal(byPath.status, 0, byPath.stderr);
  assert.deepEqual(JSON.parse(byId.stdout), JSON.parse(byPath.stdout));
});

const missing = () => diff('r1', 'nope');

test('an argument that is neither a path nor a release id is named', () => {
  const result = missing();
  assert.equal(result.status, 1);
  const lines = result.stderr.split('\n').filter(Boolean);
  assert.equal(lines.length, 1, result.stderr);
  assert.match(lines[0], /^hb: /);
  assert.ok(lines[0].includes('nope'), lines[0]);
  assert.ok(lines[0].includes('release id'), lines[0]);
  assert.ok(lines[0].includes('.hornbook/releases/<old> .hornbook/releases/<new>'), lines[0]);
});

test('the old message is gone', () => {
  assert.doesNotMatch(missing().stderr, /release history unavailable/);
});
