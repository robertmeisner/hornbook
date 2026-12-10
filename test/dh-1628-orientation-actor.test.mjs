// DH-1628 (issue #169): the orientation refusal and notice name the caller's own actor in hb start --as <who> (the
// command's --as, else HB_ACTOR, else <host>:<name>), never the actor of an earlier mark in the shared session.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { thisHb } from '../src/changes.mjs';
import { markOriented, orientation } from '../src/session.mjs';
import { hashFile, walk } from '../src/util.mjs';
import { fixtures } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.join(path.resolve(import.meta.dirname, '..'), 'bin/hb.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, `hb-dh1628-${name}-`));
// An agent (claude, pid 200) running hb through bash (pid 300), under a fake /proc the test runner's seams read.
function agentEnv() {
  const proc = tmp('proc');
  for (const [pid, ppid, argv, start] of [[300, 200, ['bash', '-c', 'hb x'], 9], [200, 1, ['claude'], 777]]) {
    fs.mkdirSync(path.join(proc, String(pid)));
    fs.writeFileSync(path.join(proc, String(pid), 'cmdline'), `${argv.join('\0')}\0`);
    fs.writeFileSync(path.join(proc, String(pid), 'stat'), `${pid} (${argv[0]}) ${['S', String(ppid), ...Array(17).fill('0'), String(start)].join(' ')} 0 0\n`);
  }
  return { NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: proc, HB_PROC_START: '300', HB_HOME: tmp('home') };
}
const S = { pid: 200, start: '777' };

// A session marked by claude:old on p-1.0.1; each call runs on p-1.0.2.
function marked() {
  const env = agentEnv();
  assert.equal(markOriented(S, { project: '/p', hb: 'h', release: 'p-1.0.1', actor: 'claude:old', env }).error, null);
  return (opts) => orientation({ project: '/p', release: 'p-1.0.2', hb: 'h', reads: false, session: S, ...opts, env: { ...env, ...opts?.env } });
}
const noOld = (lines) => assert.ok(lines.every((l) => !l.includes('claude:old')), lines.join('\n'));

test('an explicit actor wins over the earlier mark', () => {
  const r = marked()({ as: 'claude:new' });
  assert.equal(r.refuse, true);
  assert.match(r.lines[0], /Run hb start --as claude:new first/);
  noOld(r.lines);
});

test('no well-formed actor gives the placeholder, never the earlier mark', () => {
  const check = marked();
  for (const as of [undefined, 'not-an-actor']) {
    const r = check({ as });
    assert.equal(r.refuse, true, String(as));
    assert.match(r.lines[0], /Run hb start --as <host>:<name> first/, String(as));
    noOld(r.lines);
  }
});

test('HB_ACTOR names the actor when there is no --as, and a read notice names the --as', () => {
  const check = marked();
  const env = check({ env: { HB_ACTOR: 'claude:env' } });
  assert.match(env.lines[0], /Run hb start --as claude:env first/);
  noOld(env.lines);
  const read = check({ reads: true, as: 'claude:new' });
  assert.equal(read.refuse, undefined);
  assert.ok(read.lines.some((l) => l.startsWith('  1. hb start --as claude:new:')), read.lines.join('\n'));
  noOld(read.lines);
});

test('through the CLI: hb task new --as claude:new names claude:new, not the earlier claude:old', () => {
  const { project } = fixtures.ready();
  fs.mkdirSync(path.join(project, '.harness/releases/fx-1.0.0'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'fx-1.0.0', builder: thisHb(), activatedBy: thisHb() }));
  const files = Object.fromEntries(walk(path.join(project, '.harness/bin')).map((f) => [`.harness/bin/${f}`, hashFile(path.join(project, '.harness/bin', f))]));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'fx-1.0.0', files, preexisting: {}, reused: {} }));
  const env = { ...process.env, ...agentEnv() };
  for (const name of ['HB_INTEGRATION_BRANCH', 'HB_ACTOR', 'HB_READONLY', 'HB_PASS_OLD_RELEASE', 'HB_PROJECT']) delete env[name];
  assert.equal(markOriented(S, { project, hb: 'h', release: 'fx-0.9.0', actor: 'claude:old', env }).error, null);
  const r = spawnSync(process.execPath, [HB, 'task', 'new', 'X', '--as', 'claude:new', '--project', project], { encoding: 'utf8', env, windowsHide: true, timeout: 60000 });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Run hb start --as claude:new first/);
  assert.doesNotMatch(r.stderr, /claude:old/);
});
