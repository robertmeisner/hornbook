// DH-820: an unknown hb command names itself in one line, and a reader that closes stdout early ends hb quietly.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { git, makeReady, setup } from './backlog-helpers.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const env = { ...process.env, HB_HOME: path.join(TEST_TMP, 'home') };
delete env.HB_ACTOR;
delete env.HB_PROJECT;

test('an unknown command prints one line on stderr, no usage on stdout, and exits 2; a near match is named', () => {
  for (const [word, hint] of [['zzzz', ''], ['constructor', ''], ['toString', ''], ['hasOwnProperty', ''], ['tsk', '; did you mean task?'], ['brif', '; did you mean brief?']]) {
    const r = spawnSync(process.execPath, [HB, word], { cwd: TEST_TMP, encoding: 'utf8', env, windowsHide: true });
    assert.equal(r.status, 2, word);
    assert.equal(r.stdout, '', word);
    assert.equal(r.stderr, `hb: unknown command '${word}'${hint}; run: hb --help\n`);
  }
});

// The reader is a real pipe whose far end `true` has closed before hb writes, so the first write fails with EPIPE.
// (A child's piped stdout in Node is a socket pair, which does not raise it.) The status is hb's own.
const closedEarly = (args, script = HB) => {
  const r = spawnSync('bash', ['-c', '"$@" | true; exit ${PIPESTATUS[0]}', '_', process.execPath, script, ...args], { cwd: TEST_TMP, env, encoding: 'utf8', windowsHide: true });
  return { status: r.status, stderr: r.stderr };
};

// Start the source backlog script directly, as hb task does (stdout inherited).
const TASK = path.resolve(import.meta.dirname, '../components/backlog/task.mjs');
for (const [name, args, script] of [
  ['hb --help', ['--help']],
  ['the backlog script behind hb task', ['help'], TASK],
]) {
  test(`${name} with stdout closed early exits without a stack trace`, { skip: process.platform === 'win32' && 'needs bash' }, () => {
    const { status, stderr } = closedEarly(args, script);
    assert.doesNotMatch(stderr, /EPIPE|^\s+at\s|Unhandled 'error'/m, stderr);
    assert.equal(status, 0, stderr);
  });
}

// DH-2937: the script of one project, started directly in another folder.
test('the backlog script started in a folder that is no project refuses as hb task does, and writes nothing', () => {
  const { project } = setup(1);
  const ledger = () => git(project, 'ls-remote', 'origin', 'refs/heads/hb/backlog') + git(project, 'for-each-ref', '--format=%(refname) %(objectname)');
  const start = (cwd, args, more) => spawnSync(process.execPath, [statePath(project, 'bin/task.mjs'), ...args], { cwd, encoding: 'utf8', env: { ...env, ...more }, windowsHide: true });
  const NEW = ['new', 'Written by mistake', '--as', 'claude:coord'];
  const folder = (name) => { const dir = path.join(TEST_TMP, name); fs.mkdirSync(dir); return dir; };
  const empty = folder('no project'), before = ledger();
  const refused = start(empty, NEW);
  assert.equal(refused.status, 1, refused.stdout);
  assert.equal(ledger(), before, 'the ledger of the project the script lies in is unchanged');
  const forwarded = spawnSync(process.execPath, [HB, 'task', ...NEW], { cwd: empty, encoding: 'utf8', env, windowsHide: true });
  assert.match(forwarded.stderr, /^hb: this project has no harness yet; /);
  assert.deepEqual([refused.stdout, refused.stderr], [forwarded.stdout, forwarded.stderr]);
  assert.deepEqual(fs.readdirSync(empty), []);
  const [read] = JSON.parse(start(empty, ['reads', '--json', '--', 'list']).stdout).results;
  assert.deepEqual([read.status, read.stderr], [1, forwarded.stderr], 'a batch of reads says so too');

  // Another project's folder is that project's, never the one the script lies in.
  const other = folder('other');
  fs.writeFileSync(path.join(other, 'hornbook.json'), '{}');
  assert.notEqual(start(other, NEW).status, 0);
  assert.equal(ledger(), before);

  const inside = path.join(project, 'src');
  fs.mkdirSync(inside, { recursive: true });
  for (const [cwd, more] of [[project], [inside], [empty, { HB_PROJECT: project }]]) {
    const res = start(cwd, ['show', 'DH-1', '--json'], more);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(JSON.parse(res.stdout).id, 'DH-1');
  }
});

let briefProject;
const briefFixture = () => {
  if (!briefProject) {
    briefProject = setup(1).project;
    makeReady(briefProject, 'DH-1');
  }
  return briefProject;
};

test('hb brief reads the READY task from the disposable backlog', () => {
  const r = spawnSync(process.execPath, [HB, 'brief', '--no-fetch', '--json', '--project', briefFixture()], {
    cwd: TEST_TMP, env, encoding: 'utf8', windowsHide: true,
  });
  assert.equal(r.status, 0, r.stderr);
  const backlog = JSON.parse(r.stdout).backlog;
  assert.equal(backlog.stages.READY, 1);
  assert.ok(backlog.next.some((item) => item.id === 'DH-1' && item.stage === 'READY'));
});

test('hb brief with stdout closed early exits without a stack trace', { skip: process.platform === 'win32' && 'needs bash' }, () => {
  const { status, stderr } = closedEarly(['brief', '--no-fetch', '--project', briefFixture()]);
  assert.doesNotMatch(stderr, /EPIPE|^\s+at\s|Unhandled 'error'/m, stderr);
  assert.equal(status, 0, stderr);
});

test('a closed stdout pipe preserves an already set failure status', { skip: process.platform === 'win32' && 'needs bash' }, () => {
  const script = `await import(${JSON.stringify(HB)}); process.exitCode = 7; process.stdout.write('more output');`;
  const r = spawnSync('bash', ['-c', '"$@" | true; exit ${PIPESTATUS[0]}', '_', process.execPath, '--input-type=module', '-e', script], { cwd: TEST_TMP, env, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 7, r.stderr);
  assert.doesNotMatch(r.stderr, /EPIPE|^\s+at\s|Unhandled 'error'/m);
});

// Under Bun hb exits 0 on /dev/full: making hb see the error is a change to hb, not to this test.
const fullSkip = process.platform !== 'linux' ? 'needs /dev/full'
  : process.versions.bun ? "Bun's console.log raises no stdout 'error' event on a write error, so hb cannot see it" : false;
test('a stdout write error reports one line and fails', { skip: fullSkip }, () => {
  const r = spawnSync('bash', ['-c', '"$@" > /dev/full', '_', process.execPath, HB, '--help'], { cwd: TEST_TMP, env, encoding: 'utf8', windowsHide: true });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /^hb: stdout: .*ENOSPC.*\n$/);
});
