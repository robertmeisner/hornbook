import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

// hb build --dry-run (DH-2398): the real build into a scratch folder under TMPDIR, which these cases point at a root of their own.
const HB = path.join(import.meta.dirname, '../bin/hb.mjs');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/models');
const GOLDEN = path.join(FIXTURE, 'golden');
const home = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));
const scratch = fs.mkdtempSync(path.join(TEST_TMP, 'scratch-'));

// A copy of the models fixture with a model mapping, so the build applies its provider rule to every node.
function project() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'dry-'));
  fs.cpSync(FIXTURE, dir, { recursive: true, filter: (src) => path.resolve(src) !== GOLDEN });
  fs.renameSync(path.join(dir, 'harness.json'), path.join(dir, 'hornbook.json'));
  fs.writeFileSync(path.join(dir, 'workflow-models.yaml'), 'default: claude/opus high\n');
  return dir;
}

// Every path under the project with its content (null for a folder), so any write shows as a difference.
const snapshot = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true }).sort().map((rel) => {
  const file = path.join(dir, rel);
  return [rel, fs.statSync(file).isDirectory() ? null : fs.readFileSync(file, 'utf8')];
}));

function hb(dir, ...args) {
  const before = snapshot(dir);
  const r = spawnSync(process.execPath, [HB, 'build', ...args, '--project', dir], { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: home, TMPDIR: scratch, TMP: scratch, TEMP: scratch } });
  assert.ifError(r.error);
  assert.deepEqual(snapshot(dir), before, `the project changed; stderr: ${r.stderr}`);
  assert.deepEqual(fs.readdirSync(scratch), [], 'the scratch folder was left behind');
  return r;
}

test('node provider: a dry run refuses a step with its own provider line and names the workflow, step, line and advice', () => {
  const dir = project();
  const file = path.join(dir, 'workflows/fixture-flow/fixture-flow.yaml');
  const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  assert.ok(text.includes('  - id: plan\n'));
  const edited = text.replace('  - id: plan\n', '  - id: plan\n    provider: codex\n');
  fs.writeFileSync(file, edited);
  const line = edited.split('\n').indexOf('    provider: codex') + 1;
  const r = hb(dir, '--dry-run');
  assert.equal(r.status, 1, r.stderr);
  assert.ok(r.stderr.includes(`fixture-flow: node plan declares provider: on line ${line}`), r.stderr);
  assert.match(r.stderr, /workflow-models\.yaml/);
});

test('clean: a dry run of a clean project prints dryRun, the release and the setup list and leaves the project as it was', () => {
  const dir = project();
  const r = hb(dir, '--dry-run');
  assert.equal(r.status, 0, r.stderr);
  const { setup, ...answer } = JSON.parse(r.stdout);
  assert.deepEqual(answer, { dryRun: true, release: 'models-fixture-1.0.0' });
  assert.match(setup.join('\n'), /^Workflows \(\.archon\/workflows\): add \d+ files \([\d,]+ bytes\); Git saves them$/m);
  assert.ok(!fs.existsSync(path.join(dir, 'hornbook.lock.json')) && !fs.existsSync(path.join(dir, '.hornbook')));
});

test('bump: a dry run takes no --bump and leaves the version as it was', () => {
  const dir = project();
  const r = hb(dir, '--dry-run', '--bump', 'patch');
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /--dry-run takes no --bump/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'hornbook.json'), 'utf8')).version, '1.0.0');
});
