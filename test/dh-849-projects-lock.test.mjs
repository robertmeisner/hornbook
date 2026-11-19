// DH-1008: the machine's list of projects is read, changed and written under one lock beside it, so hb commands in
// different projects that run at the same moment do not drop each other's entry. A held lock is waited for a bounded
// few seconds and then refused; a lock of a process that has gone is recovered at once.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { forgetProject, projectsFile, touchProject } from '../src/changes.mjs';
import { TEST_TMP } from './temp-root.mjs';

const CHANGES = pathToFileURL(path.join(path.resolve(import.meta.dirname, '..'), 'src/changes.mjs')).href;
const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, `hb-projects-lock-${name}-`));
const me = { version: '2.0.0', fingerprint: 'f'.repeat(64) };
const project = (root, name) => {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.harness/active.json'), JSON.stringify({ release: `${name}-1` }));
  return dir;
};
// A lock file the helper reads as held by this live process.
const holdLock = (file) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.lock`, JSON.stringify({ pid: process.pid, host: os.hostname(), at: new Date().toISOString() }));
};
const entries = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).projects;

test('six processes that record six projects at the same moment leave an entry for each', async () => {
  const home = tmp('home');
  const roots = tmp('projects');
  const barrier = tmp('barrier');
  const script = path.join(tmp('script'), 'touch.mjs');
  // Each child announces it has loaded the module, then waits for the others, so all six enter touchProject together.
  // Its first read of the list pauses after the read: without the lock all six have read before any of them writes.
  fs.writeFileSync(script, `import fs from 'node:fs';
import path from 'node:path';
const [project, home, barrier, i, changes] = process.argv.slice(2);
const read = fs.readFileSync;
fs.readFileSync = (...args) => {
  const data = read(...args);
  if (String(args[0]).endsWith('projects.json')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  return data;
};
const { touchProject } = await import(changes);
fs.writeFileSync(path.join(barrier, 'ready-' + i), '');
while (!fs.existsSync(path.join(barrier, 'go')));
const error = touchProject(project, { env: { HB_HOME: home } });
if (error) { console.error(error); process.exit(1); }
`);
  const projects = Array.from({ length: 6 }, (_, i) => project(roots, `p${i}`));
  const children = projects.map((dir, i) => {
    const child = spawn(process.execPath, [script, dir, home, barrier, String(i), CHANGES], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    return new Promise((resolve) => child.on('exit', (code) => resolve({ code, stderr })));
  });
  const deadline = Date.now() + 60000;
  while (projects.some((_, i) => !fs.existsSync(path.join(barrier, `ready-${i}`)))) {
    assert.ok(Date.now() < deadline, 'every child process started');
    await new Promise((r) => setTimeout(r, 10));
  }
  fs.writeFileSync(path.join(barrier, 'go'), '');
  const results = await Promise.all(children);
  assert.deepEqual(results.map((r) => r.code), [0, 0, 0, 0, 0, 0], results.map((r) => r.stderr).join(''));
  assert.deepEqual(entries(projectsFile({ HB_HOME: home })).map((p) => path.resolve(p.path)).sort(), projects.map((p) => path.resolve(p)).sort());
});

test('a lock held by a live process past the wait makes touchProject refuse and leaves the list unchanged', () => {
  const home = tmp('held-home');
  const dir = project(tmp('held-projects'), 'p');
  const file = projectsFile({ HB_HOME: home });
  const before = `${JSON.stringify({ projects: [{ identity: 'elsewhere', path: path.resolve('/elsewhere') }] }, null, 2)}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, before);
  holdLock(file);
  assert.match(touchProject(dir, { env: { HB_HOME: home }, me }), /^cannot record this project in /);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('a lock left by a process that no longer exists is recovered and the entry recorded', () => {
  const home = tmp('stale-home');
  const dir = project(tmp('stale-projects'), 'p');
  const file = projectsFile({ HB_HOME: home });
  const dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.lock`, JSON.stringify({ pid: dead, host: os.hostname(), at: new Date().toISOString() }));
  assert.equal(touchProject(dir, { env: { HB_HOME: home }, me }), null);
  assert.deepEqual(entries(file).map((p) => p.path), [path.resolve(dir)]);
  assert.equal(fs.existsSync(`${file}.lock`), false);
});

test('a lock held by a live process past the wait makes forgetProject throw and leaves the list unchanged', () => {
  const home = tmp('forget-home');
  const dir = project(tmp('forget-projects'), 'p');
  const file = projectsFile({ HB_HOME: home });
  const before = `${JSON.stringify({ projects: [{ identity: path.resolve(dir), path: path.resolve(dir) }] }, null, 2)}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, before);
  holdLock(file);
  assert.throws(() => forgetProject(dir, { env: { HB_HOME: home } }), (e) => e.code === 'lock-held');
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});
