// DH-2570: where the process table cannot be read (Windows, macOS), hb knows a chat by a hash of the id its program gives
// its commands (src/agent-session.mjs): hb start marks it, the reminder stops, and nothing is refused.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { agentSession, liveSessions, markOriented, orientation, personNameRefusal } from '../src/session.mjs';
import { importHost } from '../src/host.mjs';
import { COORD, fixture, ROOT, useArchon } from './integrate-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, `hb-chat-id-${name}-`));
const IDS = ['CLAUDE_CODE_SESSION_ID', 'CODEX_SESSION_ID', 'CODEX_THREAD_ID'];
const REMINDER = /this hb cannot tell which agent session calls it here/g;
const reminders = (text) => (text.match(REMINDER) ?? []).length;
// A computer without a process table: the fake table's folder does not exist.
const noTable = (home, ids = {}) => ({ NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: path.join(TEST_TMP, 'no-process-table'), HB_HOME: home, ...ids });
const RELEASE = 'p-1.0.1', HB = '1.0.0 (aaa)';

// One chat's commands: ask() is a writing command's reminder lines (never a refusal), start() is its hb start.
function chat(home, ids) {
  const env = noTable(home, ids);
  const session = agentSession({ env, isTty: () => false });
  return {
    env, session,
    ask({ release = RELEASE, by = HB, reads = false, activated = null } = {}) {
      const check = orientation({ project: '/p', release, hb: by, reads, activated, env, session });
      assert.equal(check.refuse, undefined, 'never refused');
      return reminders(check.lines.join('\n'));
    },
    start({ release = RELEASE, by = HB, now } = {}) {
      assert.equal(markOriented(session, { project: '/p', hb: by, release, actor: 'claude:coord', env, now }).error, null);
    },
  };
}
const store = (home) => path.join(home, '.hornbook', 'sessions');

for (const name of IDS) {
  test(`${name}: the reminder is read once, and hb start ends it`, () => {
    const c = chat(tmp('one'), { [name]: 'id-1' });
    assert.equal(c.ask(), 1);
    c.start();
    assert.deepEqual([c.ask(), c.ask(), c.ask({ reads: true })], [0, 0, 0]);
  });
}

test('a new release, a new hb and a release made active again each ask once more', () => {
  const c = chat(tmp('change'), { CLAUDE_CODE_SESSION_ID: 'id-1' });
  c.start({ now: '2026-12-01T00:00:00.000Z' });
  for (const change of [{ release: 'p-1.0.2' }, { by: '1.1.0 (bbb)' }, { activated: '2026-12-02T00:00:00.000Z' }]) {
    assert.equal(c.ask(change), 1, JSON.stringify(change));
    c.start({ ...change, now: '2026-12-03T00:00:00.000Z' });
    assert.equal(c.ask(change), 0, JSON.stringify(change));
  }
});

test('a second chat has its own mark', () => {
  const home = tmp('second');
  chat(home, { CLAUDE_CODE_SESSION_ID: 'id-1' }).start();
  const second = chat(home, { CLAUDE_CODE_SESSION_ID: 'id-2' });
  assert.equal(second.ask(), 1);
  // The same id from the other program is another chat.
  assert.equal(chat(home, { CODEX_SESSION_ID: 'id-1' }).ask(), 1);
  second.start();
  assert.equal(second.ask(), 0);
  assert.equal(chat(home, { CLAUDE_CODE_SESSION_ID: 'id-1' }).ask(), 0);
});

test('a child agent that shares the chat id is not asked again, whatever its thread id', () => {
  const home = tmp('child');
  chat(home, { CODEX_SESSION_ID: 'id-1', CODEX_THREAD_ID: 'id-1' }).start();
  assert.equal(chat(home, { CODEX_SESSION_ID: 'id-1', CODEX_THREAD_ID: 'thread-2' }).ask(), 0);
  // Without the shared id only the thread is left, and each has its own mark.
  assert.equal(chat(home, { CODEX_THREAD_ID: 'thread-2' }).ask(), 1);
});

test('an agent started from another program\'s chat has its own mark', () => {
  const home = tmp('both');
  const outer = chat(home, { CLAUDE_CODE_SESSION_ID: 'id-1' }), inner = chat(home, { CLAUDE_CODE_SESSION_ID: 'id-1', CODEX_SESSION_ID: 'id-2' });
  outer.start();
  assert.equal(inner.ask(), 1);
  inner.start();
  assert.deepEqual([inner.ask(), outer.ask(), chat(home, { CODEX_SESSION_ID: 'id-2' }).ask()], [0, 0, 1]);
});

test('a chat known by its id is no recognised process: a name rule and the live list stay as they were', () => {
  const home = tmp('unknown');
  const c = chat(home, { CLAUDE_CODE_SESSION_ID: 'id-1' });
  c.start();
  assert.equal(c.session.unknown, true);
  assert.equal(personNameRefusal({ command: ['pump', '--as', 'human:x'], name: 'pump', session: c.session, project: '/p', env: c.env }), null);
  assert.deepEqual(liveSessions({ project: '/p', actor: 'claude:coord', env: c.env }), []);
  // The same store read where there is a process table.
  assert.deepEqual(liveSessions({ project: '/p', actor: 'claude:coord', env: { ...c.env, HB_PROC_ROOT: tmp('table') } }), []);
});

test('where the process table can be read the ids change nothing', () => {
  const table = tmp('linux');
  for (const [pid, ppid, program, start] of [[300, 200, 'bash', 9], [200, 1, 'claude', 777]]) {
    fs.mkdirSync(path.join(table, String(pid)));
    fs.writeFileSync(path.join(table, String(pid), 'cmdline'), `${program}\0`);
    fs.writeFileSync(path.join(table, String(pid), 'stat'), `${pid} (${program}) ${['S', String(ppid), ...Array(17).fill('0'), String(start)].join(' ')} 0 0\n`);
  }
  const at = (pid) => agentSession({ env: { ...noTable(tmp('home'), { CLAUDE_CODE_SESSION_ID: 'id-1' }), HB_PROC_ROOT: table, HB_PROC_START: pid }, isTty: () => false });
  assert.deepEqual(at('300'), { pid: 200, start: '777' });
  assert.deepEqual(at('404'), { unknown: true });
});

test('a mark older than 30 days is removed when a new one is written; younger marks and process records stay', () => {
  const home = tmp('old');
  const now = Date.now(), day = 24 * 3600 * 1000;
  const aged = (id, days) => {
    const before = new Set(fs.existsSync(store(home)) ? fs.readdirSync(store(home)) : []);
    chat(home, { CLAUDE_CODE_SESSION_ID: id }).start();
    const added = fs.readdirSync(store(home)).find((f) => !before.has(f));
    assert.ok(added, 'hb start stored a mark');
    const file = path.join(store(home), added);
    fs.utimesSync(file, new Date(now - days * day), new Date(now - days * day));
    return file;
  };
  const young = aged('young', 29), old = aged('old', 31), linux = path.join(store(home), '200-777.json');
  fs.writeFileSync(linux, '{}');
  fs.utimesSync(linux, new Date(now - 90 * day), new Date(now - 90 * day));
  chat(home, { CLAUDE_CODE_SESSION_ID: 'new' }).start();
  assert.deepEqual([young, old, linux].map((f) => fs.existsSync(f)), [true, false, true]);
});

test('an agent without any id is reminded at each writing command and never refused', () => {
  const c = chat(tmp('none'), {});
  assert.deepEqual([c.ask(), c.ask(), c.ask({ reads: true })], [1, 1, 0]);
});

// The commands themselves, in the project of the lane tests, whose release has its own copy of hb (the host).
const p = fixture();
useArchon(p);
const cleanEnv = Object.fromEntries([...IDS, 'HB_ACTOR', 'HB_READONLY', 'HB_PASS_OLD_RELEASE'].map((name) => [name, undefined]));
const envOf = (ids) => ({ ...cleanEnv, ...noTable(process.env.HB_HOME, ids) });

// Another hb than the release's own copy, so it passes the command on to that copy.
function otherHb() {
  const root = tmp('other-hb');
  for (const dir of ['bin', 'src', 'components/backlog/lib']) fs.cpSync(path.join(ROOT, dir), path.join(root, dir), { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ ...pkg, version: '99.0.0' }));
  return (args, ids) => {
    const env = { ...process.env, ...envOf(ids) };
    for (const name of Object.keys(env)) if (env[name] === undefined) delete env[name];
    return spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), ...args, '--project', p.project], { encoding: 'utf8', env, windowsHide: true });
  };
}

test('one command passed on to the release\'s own copy prints the reminder once, and not at all after hb start', () => {
  importHost(ROOT, JSON.parse(fs.readFileSync(path.join(p.project, '.harness/active.json'), 'utf8')).builder);
  const other = otherHb();
  const command = ['lane', 'prep', 'DH-1'];
  const unknown = other(command, {});
  assert.equal(unknown.status, 0, unknown.stderr + unknown.stdout);
  assert.equal(reminders(unknown.stderr), 1, unknown.stderr);
  // The next command says it again.
  assert.equal(reminders(other(command, {}).stderr), 1);

  const id = 'raw-chat-id-7f3a';
  const ids = { CLAUDE_CODE_SESSION_ID: id };
  assert.equal(reminders(other(command, ids).stderr), 1);
  const started = other(['start', '--as', COORD], ids);
  assert.equal(started.status, 0, started.stderr);
  assert.match(started.stdout, /this agent session now knows hb 99\.0\.0/);
  const after = other(command, ids);
  assert.equal(reminders(after.stderr), 0, after.stderr);
  const [file, ...more] = fs.readdirSync(path.join(process.env.HB_HOME, '.dev-harness/sessions'));
  assert.deepEqual(more, [], 'only the chat\'s own mark is written');
  const stored = file + fs.readFileSync(path.join(process.env.HB_HOME, '.dev-harness/sessions', file), 'utf8');
  for (const text of [stored, started.stdout, started.stderr, after.stdout, after.stderr]) assert.ok(!text.includes(id), text);
});

test('the sign that the reminder was said counts only for the process it was handed to', () => {
  // This test process's own parent stands for the hb that passed the command on.
  const said = (pid) => orientation({ project: '/p', release: RELEASE, hb: HB, reads: false, env: { ...noTable(tmp('sign')), HB_REMINDED_BY: String(pid) }, session: { unknown: true } }).lines.length;
  assert.deepEqual([said(process.ppid), said(process.pid)], [0, 1]);
});
