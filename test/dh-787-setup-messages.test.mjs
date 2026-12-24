// DH-817: hb apply and hb task init name the fix: empty checks, and the integration branch they recorded.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject } from '../src/apply.mjs';
import { run, makeProject, git } from './backlog-helpers.mjs';

const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();

// A repository with an origin and a manifest that has no checks; apply refuses it before it writes anything.
function noChecksProject(name, packageJson) {
  const dir = path.join(TEST_TMP, `setup-${name}`);
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'remote', 'add', 'origin', path.join(TEST_TMP, 'nowhere.git'));
  fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ name, version: '1.0.0', agents: [], components: {}, checks: {} }));
  if (packageJson) fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(packageJson));
  return dir;
}

test('apply with no checks says what to write, shows an example, and writes nothing', async () => {
  const dir = noChecksProject('plain');
  const before = fs.readdirSync(dir).sort();
  let message;
  await assert.rejects(applyProject(dir, { actor: 'human:t' }), (err) => { message = err.message; return true; });
  assert.match(message, /no checks were found at the project root/);
  assert.ok(message.includes('"checks": { "test": "<command>" }'), message);
  assert.ok(message.includes('"checks": "none"'), message);
  assert.match(message, /finished work cannot land without a check: add a check .*for texts a link check is enough/);
  assert.match(message, /Checks judged outside the harness/);
  assert.match(message, /harness\.json/);
  assert.doesNotMatch(message, /workspaces/);
  assert.deepEqual(fs.readdirSync(dir).sort(), before);
});

test('apply with no checks in a project with workspaces also says so', async () => {
  const dir = noChecksProject('mono', { name: 'mono', workspaces: ['packages/*'] });
  await assert.rejects(applyProject(dir, { actor: 'human:t' }), /no checks were found at the project root.*"checks": \{ "test": "<command>" \}.*workspaces field in package\.json/s);
  assert.equal(fs.existsSync(path.join(dir, '.harness')), false);
});

test('hb task init names the branch it recorded as integration, in text and in --json', () => {
  const { project } = makeProject();
  git(project, 'checkout', '-q', '-b', 'trunk');
  git(project, 'push', '-q', 'origin', 'trunk');
  const text = run(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^integration branch recorded: trunk;/m);
  // An existing ledger reports the same data on a rerun.
  const json = run(project, ['init', '--json'], { as: 'claude:coord' });
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).integration, 'trunk');
});
