// DH-2273: a chat that starts as a coordinator another live chat already acts as is told about that chat, at hb start
// and in hb brief, from the session records hb start writes; reading the brief changes no record.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { thisHb } from '../src/changes.mjs';
import { liveSessions, markOriented, projectKey } from '../src/session.mjs';
import { hashFile, walk } from '../src/util.mjs';
import { fixtures } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.join(path.resolve(import.meta.dirname, '..'), 'bin/hb.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, `hb-live-${name}-`));
const AT = '2026-12-16T23:12:00.000Z';

// A process tree under a fake /proc: each entry [pid, ppid, argv, start time, cwd]; start time is stat field 22, and
// cwd, when given, is the process's current directory link.
function fakeProc(chain) {
  const root = tmp('proc');
  for (const [pid, ppid, argv, start, cwd] of chain) {
    const dir = path.join(root, String(pid));
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'cmdline'), `${argv.join('\0')}\0`);
    fs.writeFileSync(path.join(dir, 'stat'), `${pid} (${path.basename(argv[0])}) ${['S', String(ppid), ...Array(17).fill('0'), String(start)].join(' ')} 0 0\n`);
    if (cwd) fs.symlinkSync(cwd, path.join(dir, 'cwd'));
  }
  return root;
}

// The environment without the hb variables a workflow run or a shell may have set; the seams count under the test runner.
function seamEnv(root, extra) {
  const env = { ...process.env };
  for (const name of ['HB_INTEGRATION_BRANCH', 'HB_ACTOR', 'HB_READONLY', 'HB_PASS_OLD_RELEASE', 'HB_PROJECT', 'HB_PROC_ROOT', 'HB_PROC_START']) delete env[name];
  return { ...env, NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: root, ARCHON_HOME: tmp('archon'), ...extra };
}

// The fixture project at a release this hb built and activated, so both gates pass after hb start.
function releasedProject() {
  const { project } = fixtures.ready();
  const me = thisHb();
  fs.mkdirSync(path.join(project, '.harness/releases/fx-1.0.0'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'fx-1.0.0', builder: me, activatedBy: me }));
  const files = Object.fromEntries(walk(path.join(project, '.harness/bin')).map((f) => [`.harness/bin/${f}`, hashFile(path.join(project, '.harness/bin', f))]));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'fx-1.0.0', files, preexisting: {}, reused: {} }));
  return project;
}

test('a second chat as the same coordinator is named at hb start and in hb brief on both sides; the brief writes no record', () => {
  const project = releasedProject();
  const first = tmp('first'), second = tmp('second');
  // Two Claude Code chats, each running hb through bash: the first in one folder, the second in another.
  const root = fakeProc([[300, 200, ['bash'], 9], [200, 1, ['claude'], 777, first], [310, 210, ['bash'], 9], [210, 1, ['claude'], 888, second]]);
  const home = tmp('home');
  const firstEnv = seamEnv(root, { HB_HOME: home, HB_PROC_START: '300' });
  const secondEnv = seamEnv(root, { HB_HOME: home, HB_PROC_START: '310' });
  // The first chat's hb start mark on the fixture project.
  assert.equal(markOriented({ pid: 200, start: '777' }, { project, hb: 'h', release: 'fx-1.0.0', actor: 'claude:coord', env: firstEnv, now: AT }).error, null);
  const hb = (env, ...args) => spawnSync(process.execPath, [HB, ...args, '--project', project], { encoding: 'utf8', env, windowsHide: true, timeout: 60000 });
  const named = new RegExp(`another live agent session acts as claude:coord on this project: process 200, folder ${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, hb start at ${AT}\nto hand over: ask the person which chat goes on; the other chat writes nothing more and stops the watches it started`);

  const start = hb(secondEnv, 'start', '--as', 'claude:coord');
  assert.equal(start.status, 0, start.stderr);
  assert.match(start.stdout, named);
  assert.match(start.stdout, /this agent session now knows hb/);
  const json = hb(secondEnv, 'start', '--as', 'claude:coord', '--json');
  assert.equal(json.status, 0, json.stderr);
  assert.match(json.stderr, named);

  const records = path.join(home, '.hornbook', 'sessions');
  const bytes = () => Object.fromEntries(fs.readdirSync(records).sort().map((f) => [f, fs.readFileSync(path.join(records, f), 'utf8')]));
  const before = bytes();
  const brief = hb(secondEnv, 'brief', '--as', 'claude:coord', '--no-fetch');
  assert.equal(brief.status, 0, brief.stderr);
  assert.match(brief.stdout, /^sessions\n {2}another live agent session acts as claude:coord on this project: process 200, /m);
  assert.match(brief.stdout, /^sessions\n(?: {2}.*\n){2}you\n/m, 'the sessions section sits right before you');
  const briefJson = hb(secondEnv, 'brief', '--as', 'claude:coord', '--no-fetch', '--json');
  assert.equal(briefJson.status, 0, briefJson.stderr);
  assert.deepEqual(JSON.parse(briefJson.stdout).sessions.map((s) => [s.pid, s.folder]), [[200, first]]);
  assert.deepEqual(bytes(), before, 'hb brief changed no session record');

  // The first chat's next brief names the second; a brief for another actor, or without one, names nobody.
  assert.match(hb(firstEnv, 'brief', '--as', 'claude:coord', '--no-fetch').stdout, new RegExp(`process 210, folder ${second.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, hb start at `));
  assert.equal(JSON.parse(hb(firstEnv, 'brief', '--as', 'claude:other', '--no-fetch', '--json').stdout).sessions, undefined);
  assert.equal(JSON.parse(hb({ ...firstEnv, HB_ACTOR: '' }, 'brief', '--no-fetch', '--json').stdout).sessions, undefined);
});

test('only a live session of the same actor on the same project is listed, never the caller, a relay record or another chat', () => {
  const live = tmp('live');
  // 200 and 210: live agents; 410 runs again with another start time; 420 and 430 live; 400 has ended.
  const root = fakeProc([[200, 1, ['claude'], 777, live], [210, 1, ['claude'], 888], [410, 1, ['claude'], 6], [420, 1, ['claude'], 7], [430, 1, ['claude'], 8]]);
  const home = tmp('home');
  const env = seamEnv(root, { HB_HOME: home });
  const dir = path.join(home, '.hornbook', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const record = (name, project, actor, at = AT) => fs.writeFileSync(path.join(dir, name), JSON.stringify({ projects: { [projectKey(project)]: { 'r-1': { hb: 'h', actor, at } } } }));
  // The project's relay (pseudo) record, which several callers share; written first, since its sweep removes dead records.
  markOriented({ pseudo: true }, { project: '/p', hb: 'h', release: 'r-1', actor: 'claude:coord', env, now: AT });
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('pseudo-')));
  const cases = [
    ['400-1.json', '/p', 'claude:coord'], // its process has ended
    ['410-5.json', '/p', 'claude:coord'], // its pid runs again with another start time
    ['420-7.json', '/p', 'claude:other'], // a mark naming another actor
    ['430-8.json', '/q', 'claude:coord'], // a mark on another project
    ['210-888.json', '/p', 'claude:coord'], // the caller's own session
    ['200-777.json', '/p', 'claude:coord'], // a live session of the actor
  ];
  for (const [name, project, actor] of cases) record(name, project, actor);
  // A second, newer mark of the actor on another release: the newest is shown.
  const mine = JSON.parse(fs.readFileSync(path.join(dir, '200-777.json'), 'utf8'));
  mine.projects[projectKey('/p')]['r-2'] = { hb: 'h', actor: 'claude:coord', at: '2026-12-17T01:00:00.000Z' };
  fs.writeFileSync(path.join(dir, '200-777.json'), JSON.stringify(mine));
  // The dead and restarted records are still there, so only the lister's liveness test leaves them out.
  assert.ok(['400-1.json', '410-5.json', '200-777.json'].every((f) => fs.existsSync(path.join(dir, f))));

  const listed = (own) => liveSessions({ project: '/p', actor: 'claude:coord', own, env });
  assert.deepEqual(listed({ pid: 210, start: '888' }), [{ pid: 200, actor: 'claude:coord', folder: live, at: '2026-12-17T01:00:00.000Z' }]);
  // A caller with no agent session of its own (a person at a terminal, a script) gets every live session of the actor.
  assert.deepEqual(listed(null).map((s) => [s.pid, s.folder]), [[200, live], [210, null]]);
  // No actor, or no readable process table: nothing.
  assert.deepEqual(liveSessions({ project: '/p', actor: null, env }), []);
  assert.deepEqual(liveSessions({ project: '/p', actor: 'claude:coord', env: { ...env, HB_PROC_ROOT: path.join(root, 'missing') } }), []);
});
